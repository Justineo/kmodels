import { readFile } from "node:fs/promises";
import { z } from "zod";
import { expect, it } from "vite-plus/test";
import { parseSource } from "../src/catalog/adapters.ts";
import { manifests } from "../src/catalog/manifests.ts";

it.each(["matching scopes", "wrong branch", "unlisted branch"])(
  "binds optional China OpenAPI routes and usage to their discriminated request models (%s)",
  async (witness) => {
    const manifest = manifests.find(({ provider }) => provider.id === "kimi");
    const source = manifest?.sources.find(({ id }) => id === "kimi-china-openapi");
    if (!manifest || !source) throw Error("Missing source");
    const record = z.record(z.string(), z.unknown());
    const spec = z
      .looseObject({ paths: record, components: z.object({ schemas: record }) })
      .parse(
        JSON.parse(
          await readFile(new URL("./fixtures/kimi/openapi-k3-1.json", import.meta.url), "utf8"),
        ),
      );
    const modelIds = ["kimi-k3", "kimi-k3.1-pro", "kimi-k3.1-pro-highspeed"];
    for (const [path, protocol] of [
      ["/v1/responses", "Responses"],
      ["/anthropic/v1/messages", "Messages"],
    ] as const) {
      const base = `${protocol}RequestBase`;
      const k3 = `#/components/schemas/KimiK3${protocol}Request`;
      const pro = `#/components/schemas/KimiK31Pro${protocol}Request`;
      spec.components.schemas[base] = { properties: { stream: { type: "boolean" } } };
      for (const [name, ids] of [
        [`KimiK3${protocol}Request`, modelIds.slice(0, 1)],
        [`KimiK31Pro${protocol}Request`, modelIds.slice(1)],
      ] as const) {
        spec.components.schemas[name] = {
          allOf: [
            { $ref: `#/components/schemas/${base}` },
            { properties: { model: { type: "string", enum: ids, default: ids[0] } } },
          ],
        };
      }
      const operation = z.object({ post: record }).parse(spec.paths[path]);
      operation.post.requestBody = {
        content: {
          "application/json": {
            schema: {
              oneOf: (protocol === "Messages" && witness === "unlisted branch"
                ? [k3]
                : [k3, pro]
              ).map(($ref) => ({ $ref })),
              discriminator: {
                propertyName: "model",
                mapping: {
                  "kimi-k3": k3,
                  "kimi-k3.1-pro": pro,
                  "kimi-k3.1-pro-highspeed":
                    protocol === "Messages" && witness === "wrong branch" ? k3 : pro,
                },
              },
            },
          },
        },
      };
      spec.paths[path] = operation;
    }
    const findings: unknown[] = [];
    const result = parseSource({
      provider: { ...manifest.provider, source_ids: [source.id] },
      source,
      observedAt: "2026-12-28T11:03:01.562Z",
      body: JSON.stringify({ ...spec, servers: [{ url: "https://api.moonshot.cn" }] }),
      onContractFinding: (finding) => findings.push(finding),
    });
    const expectedModelRefs = modelIds.map((id) => `kimi/${id}`);
    const messagesValid = witness === "matching scopes";
    for (const [path, admitted] of [
      ["/v1/responses", true],
      ["/anthropic/v1/messages", messagesValid],
    ] as const) {
      expect(
        result.models
          .filter(({ api_endpoints }) => api_endpoints?.some((endpoint) => endpoint.path === path))
          .map(({ model_id }) => model_id)
          .sort(),
      ).toEqual(admitted ? modelIds : []);
    }
    expect(result.models.some(({ model_id }) => model_id === "kimi-k2.6")).toBe(true);
    expect(
      result.pricing_inputs?.find(({ key }) => key === "responses.cached_input_tokens"),
    ).toMatchObject({
      locator: { kind: "json_pointer", value: "/usage/input_tokens_details/cached_tokens" },
      model_refs: expectedModelRefs,
      source_ref: source.id,
    });
    expect(result.pricing_inputs?.some(({ key }) => key.startsWith("responses.stream."))).toBe(
      false,
    );
    const messages = result.pricing_inputs?.filter(({ key }) => key.startsWith("messages."));
    if (messagesValid) {
      expect(messages).toContainEqual(
        expect.objectContaining({
          key: "messages.stream.uncached_input_tokens.excludes_cache_writes",
          locator: { kind: "json_pointer", value: "/usage/input_tokens" },
          availability: "terminal_only",
          model_refs: expectedModelRefs,
          source_ref: source.id,
        }),
      );
      expect(findings).toEqual([]);
    } else {
      expect(messages).toEqual([]);
      expect(findings).toContainEqual(
        expect.objectContaining({
          diagnostics: [expect.objectContaining({ path: "/paths/messages_endpoint_contract" })],
        }),
      );
    }
  },
);

it.each(["owned", "wrong-region", "duplicate", "wrong-index"])(
  "keeps the supplemental cache contract owned by its regional OpenAPI source (%s)",
  async (witness) => {
    const manifest = manifests.find(({ provider }) => provider.id === "kimi");
    const source = manifest?.sources.find(({ id }) => id === "kimi-openapi");
    if (!manifest || !source) throw Error("Missing source");
    const spec = await readFile(new URL("./fixtures/kimi/openapi.json", import.meta.url), "utf8");
    const cache = await readFile(
      new URL("./fixtures/kimi/cache-partition-en.txt", import.meta.url),
      "utf8",
    );
    const doc = {
      url: `https://platform.kimi.${witness === "wrong-region" ? "com" : "ai"}/docs/guide/context-caching.md`,
      body: cache,
    };
    const run = () =>
      parseSource({
        provider: { ...manifest.provider, source_ids: [source.id] },
        source,
        observedAt: "2026-11-15T00:00:00.000Z",
        body: JSON.stringify({
          index: {
            url: witness === "wrong-index" ? "https://example.test/openapi.json" : source.url,
            body: spec,
          },
          documents: witness === "duplicate" ? [doc, doc] : [doc],
        }),
      });

    if (witness === "wrong-index") {
      expect(run).toThrow("identity");
      return;
    }
    const result = run();
    expect(result.models.length).toBeGreaterThan(0);
    expect(
      result.pricing_inputs?.some(
        ({ key }) => key === "responses.input_tokens.cache_write_partition",
      ),
    ).toBe(witness === "owned");
  },
);

it("keeps documented API limits independent of unused SDK metadata", async () => {
  const manifest = manifests.find(({ provider }) => provider.id === "kimi");
  const source = manifest?.sources.find(({ id }) => id === "kimi-api");
  if (!manifest || !source) throw Error("Missing source");
  const root = z
    .object({ object: z.literal("list"), data: z.array(z.record(z.string(), z.unknown())) })
    .parse(
      JSON.parse(await readFile(new URL("./fixtures/kimi/api.json", import.meta.url), "utf8")),
    );
  for (const row of root.data)
    Object.assign(row, {
      permission: "SDK metadata",
      root: null,
      parent: null,
      limit: { context: 1048576 },
      modalities: { input: "SDK presentation" },
      tools: { dynamic_load: true },
      supports_dynamic_tools: true,
      think_efforts: { valid_efforts: ["low", "high", "max"] },
      reasoning_efforts: "SDK metadata",
      supports_thinking_type: null,
      reasoning: {},
    });
  const findings: unknown[] = [];
  const parsed = parseSource({
    provider: { ...manifest.provider, source_ids: [source.id] },
    source,
    body: JSON.stringify(root),
    observedAt: "2026-11-15T00:00:00.000Z",
    onContractFinding: (f) => findings.push(f),
  });
  expect(findings).toEqual([]);
  for (const model of parsed.models)
    expect(model.limits.context_tokens).toBe(
      root.data.find((row) => row.id === model.model_id)?.context_length,
    );
});
