import { generateKeyPairSync } from "node:crypto";
import { execFile } from "node:child_process";
import { promisify } from "node:util";
import { readSpoolingText, type PublicTransfer } from "../src/catalog/transport/streamed-curl.ts";
import { mkdtemp, readFile, rm } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { afterEach, describe, expect, it, vi } from "vite-plus/test";
import { z } from "zod";
import {
  fetchSource,
  linkedDocumentUrls,
  type SagemakerDiscoveryCache,
} from "../src/catalog/fetch.ts";
import { sha256 } from "../src/catalog/io.ts";
import { manifests, type SourceManifest } from "../src/catalog/manifests.ts";
import { linkedPublicSource, reviewedPublicSource } from "../src/catalog/public-evidence.ts";
import { acquisitionIssue, sourceFailure } from "../src/catalog/source-failure.ts";
import { maxPagedRows } from "../src/catalog/acquisition-budget.ts";
import { fireworksBundle } from "./fireworks-fixture.ts";
import { nvidiaBuildUrl, qaMetadata, qaOperation } from "../src/catalog/nvidia-build.ts";
import { linkedBundleSchema } from "../src/catalog/bundle.ts";
import { parseSource } from "../src/catalog/adapters.ts";
import { collectProvider } from "../src/catalog/collector.ts";
import {
  readBoundedJson,
  replayCatalogEvidence,
  replayRepairEvidence,
} from "../scripts/replay-catalog-evidence.ts";
import { discoverEvidenceFiles, selectSelfHealTarget } from "../scripts/self-heal/triage.ts";
import { captureAcquisition, replayAcquisition } from "../src/catalog/transport/repair-replay.ts";
import { xaiInferenceBundle } from "./xai-inference-fixture.ts";
import { ollamaInferenceFixtures } from "./ollama-inference-fixture.ts";

const transport = vi.hoisted(() => {
  const failures = new Map<string, { code: number | string; stderr: string; message?: string }>();
  const responses = new Map<string, string[]>();
  const calls: string[] = [];
  return { failures, responses, calls };
});

it.each([
  ["model_card_4", "https://gemma.ai/models/gemma-4/model-card/"],
  ["gemma_on_gemini_api", "https://gemma.ai/deployment/gemini-api/"],
])(
  "follows the reviewed Gemma companion redirect for %s and rejects other hosts",
  async (path, target) => {
    const original = `https://ai.google.dev/gemma/docs/core/${path}`;
    const source = reviewedPublicSource("gemini-models", original);
    transport.responses.set(original, [
      `HTTP/1.1 301 Moved Permanently\r\nLocation: ${target}\r\n\r\n`,
    ]);
    transport.responses.set(target, ["HTTP/1.1 200 OK\r\n\r\nGemma document"]);
    expect((await fetchSource(source)).body).toBe("Gemma document");
    transport.responses.set(original, [
      "HTTP/1.1 301 Moved Permanently\r\nLocation: https://unreviewed.test/gemma\r\n\r\n",
    ]);
    await expect(fetchSource(source)).rejects.toThrow("reviewed host allowlist");
    expect(transport.calls).not.toContain("https://unreviewed.test/gemma");
  },
);

it.each([
  ["404", "embed-qa-4", "false", true],
  ["410", "embed-qa-4", "false", true],
  ["403", "embed-qa-4", "false", false],
  ["404", "other", "false", false],
  ["404", "embed-qa-4", "true", false],
] as const)(
  "accounts only for the documented retired NVIDIA operation (%s, %s, %s)",
  async (status, name, available, accepted) => {
    const source = reviewedPublicSource("nvidia-nim-retrieval");
    const row =
      "| [nvidia / " +
      name +
      "](https://docs.api.nvidia.com/nim/reference/nvidia-embed-qa-4) | [Create embedding vector (embed-qa-4)](" +
      qaOperation +
      ") |";
    const sibling = "https://docs.api.nvidia.com/nim/reference/other-infer";
    const ok = (s: string) => "HTTP/1.1 200 OK\r\n\r\n" + s;
    transport.responses.set(source.url, [ok("## Models\n" + row + "\n[Other](" + sibling + ")")]);
    transport.responses.set(qaOperation + ".md", ["HTTP/1.1 " + status + " Error\r\n\r\nmissing"]);
    transport.responses.set(sibling + ".md", ["HTTP/1.1 404 Not Found\r\n\r\nmissing"]);
    const metadata = JSON.stringify({
      requestStatus: { requestId: "volatile-request-id" },
      artifact: {
        name: "embed-qa-4",
        artifactType: "ENDPOINT",
        orgName: "qc69jvmznzxy",
        publisher: "nvidia",
        isPublic: true,
        attributes: [
          { key: "AVAILABLE", value: available },
          { key: "DEPRECATION", value: "07/30/2025" },
        ],
      },
    });
    transport.responses.set(qaMetadata, [ok(metadata)]);
    const result = await fetchSource(source);
    expect(result.body).not.toContain("volatile-request-id");
    expect(result.body.includes("DEPRECATION")).toBe(accepted);
    const failures = result.dependencyFailures?.map((f) => f.dependency_id);
    expect(failures).toContain(source.id + "/other-infer");
    expect(failures?.includes(source.id + "/nvidia-embedding-2b-infer")).toBe(!accepted);
    expect(transport.calls.includes(qaMetadata)).toBe(name === "embed-qa-4" && status !== "403");
    expect(
      result.dependencies.find((d) => d.key.endsWith("/embed-qa-4-lifecycle"))?.contentHash,
    ).toBe(accepted ? sha256(metadata) : undefined);
  },
);

it.each([2, 43])(
  "keeps xAI card discovery optional after %i additional registry rows",
  async (extra) => {
    const manifest = manifests.find(({ provider }) => provider.id === "xai");
    const configured = reviewedPublicSource("xai-models");
    if (!manifest || configured.extractor.kind !== "xai-catalog")
      throw new Error("Missing xAI manifest");
    const source = { ...configured, extractor: { ...configured.extractor, maxModels: 100 } };
    const bundle = await xaiInferenceBundle();
    const registry = z.looseObject({
      clusterConfigs: z.array(
        z.looseObject({
          languageModels: z.array(z.record(z.string(), z.unknown())).optional(),
        }),
      ),
    });
    bundle.index.body = bundle.index.body.replace(
      /(?<=globalThis\.__XAI_PUBLIC_MODELS__=)\{.*?\}(?=;\s*<\/script>)/s,
      (value) => {
        const models = registry.parse(JSON.parse(value));
        const language = models.clusterConfigs.find(
          ({ languageModels }) => languageModels?.length,
        )?.languageModels;
        const model = language?.[0];
        if (!language || !model) throw new Error("Missing xAI language registry");
        language.push(
          ...Array.from({ length: extra }, (_, index) => ({
            ...model,
            name: ["llms", "index"][index] ?? `grok-card-test-${index}`,
            aliases: [],
            version: "1",
          })),
        );
        language.push({});
        return JSON.stringify(models);
      },
    );
    transport.responses.set(source.url, [`HTTP/1.1 200 OK\r\n\r\n${bundle.index.body}`]);
    for (const { url, body } of bundle.documents)
      transport.responses.set(url, [`HTTP/1.1 200 OK\r\n\r\n${body}`]);
    if (extra === 2)
      for (const { href } of linkedDocumentUrls(bundle.index.body, source))
        transport.responses.set(href, ["HTTP/1.1 404 Not Found\r\n\r\nmissing"]);

    const fetched = await fetchSource(source);
    const requestedCards = transport.calls.filter((url) => url.endsWith(".md"));
    expect(requestedCards).toHaveLength(extra === 2 ? 10 : 0);
    expect(fetched.dependencies.map(({ key }) => key)).toEqual([
      "xai-models/index",
      "xai-models/llms",
    ]);
    expect(fetched.dependencyFailures).toContainEqual(
      extra === 2
        ? {
            dependency_id: "xai-models/model-card/llms",
            impact: "claim",
            outcome: "fetch_failed",
            http_status: 404,
            message: "HTTP 404",
          }
        : {
            dependency_id: "xai-models/model-cards",
            impact: "claim",
            outcome: "fetch_failed",
            message: "xAI language model cards exceeded discovery limit (51 > 50)",
          },
    );
    if (extra === 2)
      expect(fetched.dependencyFailures).toContainEqual({
        dependency_id: "xai-models/model-card/index",
        impact: "claim",
        outcome: "fetch_failed",
        http_status: 404,
        message: "HTTP 404",
      });
    const result = parseSource({
      provider: { ...manifest.provider, source_ids: [source.id] },
      source,
      observedAt: "2026-11-17T00:00:00.000Z",
      body: fetched.body,
    });
    expect(
      result.models.find(({ model_id }) => model_id === "grok-4.5")?.price_facts.length,
    ).toBeGreaterThan(0);
  },
);

it.each([false, true])(
  "fetches a native JSON OpenAPI index with a claim-local cache companion (failed=%s)",
  async (failed) => {
    const source = reviewedPublicSource("kimi-openapi");
    const spec = await readFile(new URL("./fixtures/kimi/openapi.json", import.meta.url), "utf8");
    const guide = await readFile(
      new URL("./fixtures/kimi/cache-partition-en.txt", import.meta.url),
      "utf8",
    );
    transport.responses.set(source.url, [`HTTP/1.1 200 OK\r\n\r\n${spec}`]);
    transport.responses.set("https://platform.kimi.ai/docs/guide/context-caching.md", [
      failed ? "HTTP/1.1 404 Not Found\r\n\r\nmissing" : `HTTP/1.1 200 OK\r\n\r\n${guide}`,
    ]);
    const fetched = await fetchSource(source);
    const bundle = linkedBundleSchema.parse(JSON.parse(fetched.body));
    expect(JSON.parse(bundle.index.body)).toEqual(JSON.parse(spec));
    expect(bundle.documents.map(({ url }) => url)).toEqual(
      failed ? [] : ["https://platform.kimi.ai/docs/guide/context-caching.md"],
    );
    expect(fetched.dependencyFailures?.map(({ impact }) => impact) ?? []).toEqual(
      failed ? ["claim"] : [],
    );
    expect(
      parseSource({
        provider: {
          id: "kimi",
          name: "Kimi",
          kind: "hosted",
          homepage: "https://platform.kimi.ai",
          catalog_scope: "global",
          source_ids: [source.id],
        },
        source,
        observedAt: "2026-11-15T00:00:00.000Z",
        body: fetched.body,
      }).models.length,
    ).toBeGreaterThan(0);
  },
);

it.each(["native", "aggregate limit", "sibling heading", "fenced example"])(
  "fetches xAI cards independently of pricing with %s evidence",
  async (scenario) => {
    const manifest = manifests.find(({ provider }) => provider.id === "xai");
    if (!manifest) throw new Error("Missing xAI manifest");
    const bundle = await xaiInferenceBundle();
    bundle.index.body += `<!--${" ".repeat(64 * 1024)}-->`;
    if (scenario === "fenced example") {
      const document = bundle.documents.find(({ url }) => url.endsWith("/llms-full.txt"));
      if (!document) throw new Error("Missing xAI release notes");
      document.body = document.body.replace(
        /^### Grok 4\.6\n\n[^\n]+/m,
        (launch) => `~~~markdown\n## May 2026\n\n${launch}\n~~~`,
      );
    }
    const limited = scenario === "aggregate limit";
    const configured = reviewedPublicSource("xai-models");
    const source = limited
      ? { ...configured, maxResponseBytes: Buffer.byteLength(JSON.stringify(bundle)) }
      : configured;
    transport.responses.set(source.url, [`HTTP/1.1 200 OK\r\n\r\n${bundle.index.body}`]);
    for (const { url, body } of bundle.documents)
      transport.responses.set(url, [`HTTP/1.1 200 OK\r\n\r\n${body}`]);
    const cards = linkedDocumentUrls(bundle.index.body, source);
    const pathFor = (id: string) => `https://docs.x.ai/developers/models/${id}.md`;
    const card = (id: string, title: string, description: string) =>
      `HTTP/1.1 200 OK\r\n\r\n# ${title}\n\n${description}\n\n## At a glance\n\n- **Model name:** \`${id}\`\n`;
    expect(cards.map(({ href }) => href)).toEqual(
      [
        "grok-4.20-0309-non-reasoning",
        "grok-4.20-0309-reasoning",
        "grok-4.20-multi-agent-0309",
        "grok-4.3",
        "grok-4.5",
        "grok-4.6",
        "grok-4.7",
        "grok-build-0.1",
      ].map(pathFor),
    );
    for (const { href } of cards)
      transport.responses.set(href, ["HTTP/1.1 404 Not Found\r\n\r\nmissing"]);
    transport.responses.set(pathFor("grok-4.5"), [card("grok-4.5", "Grok 4.5", "Coding model.")]);
    transport.responses.set(pathFor("grok-4.6"), [
      card("grok-4.6", scenario === "sibling heading" ? "Grok 4.5" : "Grok 4.6", "Frontier model."),
    ]);
    transport.responses.set(pathFor("grok-4.3"), [card("grok-4.6", "Grok 4.6", "Sibling card.")]);

    const fetched = await fetchSource(source);
    if (limited) {
      expect(JSON.parse(fetched.body)).toEqual(bundle);
      expect(fetched.dependencyFailures).toContainEqual({
        dependency_id: "xai-models/model-cards",
        impact: "claim",
        outcome: "fetch_failed",
        message: "xAI language model cards exceeded aggregate byte limit",
      });
      return;
    }
    const parse = (body: string) =>
      parseSource({
        provider: { ...manifest.provider, source_ids: [source.id] },
        source,
        observedAt: "2026-11-17T00:00:00.000Z",
        body,
      });
    const prior = parse(JSON.stringify(bundle));
    const result = parse(fetched.body);
    const selected = (id: string) => result.models.find(({ model_id }) => model_id === id);
    expect(selected("grok-4.5")).toMatchObject({
      description: "Coding model.",
      release_date: "2026-07",
    });
    expect(selected("grok-4.6")?.description).toBe(
      scenario === "sibling heading" ? undefined : "Frontier model.",
    );
    expect(selected("grok-4.6")?.release_date).toBe(scenario === "native" ? "2026-08" : undefined);
    expect(selected("grok-4.3")).toEqual(
      prior.models.find(({ model_id }) => model_id === "grok-4.3"),
    );
    expect(selected("grok-4.7")).toEqual(
      prior.models.find(({ model_id }) => model_id === "grok-4.7"),
    );
    expect(result.models.map(({ price_facts }) => price_facts)).toEqual(
      prior.models.map(({ price_facts }) => price_facts),
    );
    expect(result.commercial_facts).toEqual(prior.commercial_facts);
    expect(fetched.dependencyFailures).toHaveLength(5);
    expect(fetched.dependencyFailures?.every(({ impact }) => impact === "claim")).toBe(true);
  },
);

it.each(["native", "web fallback", "failed companion", "repeated page"])(
  "collects NVIDIA endpoint APIs with %s evidence",
  async (scenario) => {
    const source = reviewedPublicSource("nvidia-nim-cards");
    const body = JSON.stringify({
      object: "list",
      data: [{ object: "model", id: "nvidia/body-pose" }],
    });
    transport.responses.set("integrate.api.nvidia.com", [`HTTP/1.1 200 OK\r\n\r\n${body}`]);
    const labels = [
      { key: "publisher", values: ["nvidia"], unresolvedValues: ["nvidia"] },
      { key: "nimType", values: ["Free Endpoint"], unresolvedValues: ["nim_type_preview"] },
    ];
    const resource = (name: string) => ({
      resourceType: "ENDPOINT",
      resourceId: `qc69jvmznzxy/${name}`,
      name,
      labels: name === "body-pose" ? labels : [],
    });
    const first = [
      resource("body-pose"),
      ...Array.from({ length: 99 }, (_value, index) => resource(`download-${index}`)),
    ];
    const page = (index: number, resources: ReturnType<typeof resource>[]) =>
      JSON.stringify({
        params: { page: index, pageSize: 100 },
        resultPageTotal: 2,
        resultTotal: 101,
        results: [{ groupValue: "ENDPOINT", resources }],
      });
    const fixture = JSON.parse(
      await readFile(new URL("./fixtures/nvidia/build-endpoints.json", import.meta.url), "utf8"),
    );
    const endpoint = fixture[1];
    transport.responses.set(
      "api.ngc.nvidia.com",
      [
        page(0, first),
        page(scenario === "repeated page" ? 0 : 1, [resource("last-download")]),
        scenario === "native" ? JSON.stringify(endpoint.metadata) : undefined,
        JSON.stringify({ ...endpoint.spec, unconsumedPadding: "x".repeat(3 * 1024 * 1024) }),
      ].map((value) =>
        value === undefined
          ? "HTTP/1.1 404 Not Found\r\n\r\nmissing"
          : `HTTP/1.1 200 OK\r\n\r\n${value}`,
      ),
    );
    transport.responses.set("build.nvidia.com", [
      scenario === "failed companion"
        ? "HTTP/1.1 404 Not Found\r\n\r\nmissing"
        : "HTTP/1.1 200 OK\r\n\r\n<html>Reviewed card</html>",
    ]);
    const result = fetchSource(source);
    if (scenario === "repeated page") await expect(result).rejects.toThrow(/pagination/);
    else {
      const fetched = await result;
      expect(transport.calls.slice(1, 3)).toEqual([nvidiaBuildUrl().href, nvidiaBuildUrl(1).href]);
      if (scenario === "native") {
        expect(transport.calls.some((url) => new URL(url).hostname === "build.nvidia.com")).toBe(
          false,
        );
        expect(JSON.parse(fetched.body).documents).toContainEqual(
          expect.objectContaining({
            url: "https://api.ngc.nvidia.com/v2/endpoints/qc69jvmznzxy/body-pose/spec",
          }),
        );
      } else if (scenario === "web fallback")
        expect(JSON.parse(fetched.body).documents).toContainEqual({
          url: "https://build.nvidia.com/nvidia/body-pose",
          body: "<html>Reviewed card</html>",
        });
      else
        expect(fetched.dependencyFailures).toEqual([expect.objectContaining({ impact: "claim" })]);
    }
  },
);

it.each(["complete", "profile failure"])(
  "requires bounded Fireworks console evidence: %s",
  async (scenario) => {
    const source = reviewedPublicSource("fireworks-serverless");
    transport.responses.set(
      "fireworks.ai",
      [
        fireworksBundle.index,
        ...fireworksBundle.documents.filter(({ url }) => new URL(url).hostname === "fireworks.ai"),
      ].map(({ body }) => `HTTP/1.1 200 OK\r\n\r\n${body}`),
    );
    transport.responses.set(
      "app.fireworks.ai",
      fireworksBundle.documents
        .filter(({ url }) => new URL(url).hostname === "app.fireworks.ai")
        .map(({ body }) =>
          scenario === "complete"
            ? `HTTP/1.1 200 OK\r\n\r\n${body}`
            : "HTTP/1.1 404 Not Found\r\n\r\nmissing",
        ),
    );
    const result = fetchSource({
      ...source,
      linkedDocuments: {
        path: /^\/models\/[a-z0-9._-]+\/[a-z0-9._-]+\/$/u,
        minDocuments: 1,
        maxDocuments: 100,
        concurrency: 1,
      },
    });
    if (scenario === "profile failure") await expect(result).rejects.toThrow();
    else {
      const fetched = await result;
      const bundle = JSON.parse(fetched.body);
      expect(
        bundle.documents.filter(
          (document: { url: string }) => new URL(document.url).hostname === "app.fireworks.ai",
        ),
      ).toHaveLength(4);
      expect(fetched.dependencies.filter(({ key }) => key.includes("/console/"))).toHaveLength(4);
      expect(transport.calls.some((url) => url.includes("dedicated-only"))).toBe(false);
    }
  },
);

it.each(["complete", "card failure", "US row only", "large card", "oversized card"])(
  "acquires Together price cards with %s evidence",
  async (scenario) => {
    const source = reviewedPublicSource("together-serverless");
    const library = await readFile(
      new URL("./fixtures/together/cache-library.html", import.meta.url),
      "utf8",
    );
    let card = await readFile(
      new URL("./fixtures/together/cache-card.html", import.meta.url),
      "utf8",
    );
    if (scenario === "large card") card = card.padEnd(1_067_520);
    if (scenario === "oversized card") card = card.padEnd(2 * 1024 * 1024 + 1);
    const body = [
      "## Chat models",
      "| Model name | API model string | Cached input pricing (per 1M tokens) |",
      "| - | - | - |",
      ...(scenario === "US row only"
        ? [
            "| Unrelated | Example/Other-Chat | $0.1 |",
            "## US-only inference",
            "| Model | Input | Cached input | Output |",
            "| - | - | - | - |",
            "| Ripple (US-only) | $0.25 | $0.025 | $0.75 |",
          ]
        : ["| Ripple | ricursive-ai/Ripple-65B-Preview | - |"]),
      "## Vision models",
      "| Model name | API model string | Cached input pricing (per 1M tokens) |",
      "| - | - | - |",
      "| Other | Example/Other | $0.1 |",
    ].join("\n");
    transport.responses.set("docs.together.ai", [`HTTP/1.1 200 OK\r\n\r\n${body}`]);
    transport.responses.set("www.together.ai", [
      `HTTP/1.1 200 OK\r\n\r\n${library.replace("</main>", '<a class="w-pagination-next" href="?dac2a22c_page=2">Next</a></main>')}`,
      `HTTP/1.1 200 OK\r\n\r\n${library}`,
      scenario !== "card failure"
        ? `HTTP/1.1 200 OK\r\n\r\n${card}`
        : "HTTP/1.1 404 Not Found\r\n\r\nmissing",
    ]);
    const result = fetchSource({
      ...source,
      linkedDocuments: { path: /$a/, minDocuments: 0, maxDocuments: 0, concurrency: 1 },
    });
    if (scenario === "oversized card") {
      await expect(result).rejects.toThrow(/byte limit/);
    } else if (scenario === "card failure") {
      await expect(result).rejects.toThrow("failed");
    } else {
      const fetched = await result;
      expect(JSON.parse(fetched.body)).toMatchObject({
        index: { body },
        documents: expect.arrayContaining([
          { url: "https://www.together.ai/models/ripple-65b-preview", body: card },
        ]),
      });
      expect(transport.calls).toEqual([
        source.url,
        "https://www.together.ai/models",
        "https://www.together.ai/models?dac2a22c_page=2",
        "https://www.together.ai/models/ripple-65b-preview",
      ]);
      expect(fetched.dependencies.some(({ key }) => key.includes("/price-cards"))).toBe(true);
    }
  },
);

it.each(["complete", "changed filter", "repeated cursor"])(
  "validates HF Inference pagination with a %s response",
  async (scenario) => {
    const source = reviewedPublicSource("huggingface-hf-inference");
    const next = new URL(source.url);
    next.searchParams.set("cursor", "next-page");
    if (scenario === "changed filter") next.searchParams.append("inference_provider", "all");
    const link = `link: <${next.href}>; rel="next"\r\n`;
    transport.responses.set("huggingface.co", [
      `HTTP/1.1 200 OK\r\n${link}\r\n[{"id":"org/first"}]`,
      `HTTP/1.1 200 OK\r\n${scenario === "repeated cursor" ? link : ""}\r\n[{"id":"org/second"}]`,
    ]);
    const result = fetchSource(source);
    if (scenario === "changed filter") {
      await expect(result).rejects.toThrow("left the reviewed query");
      expect(transport.calls).toEqual([source.url]);
    } else if (scenario === "repeated cursor") {
      await expect(result).rejects.toThrow("repeated a pagination cursor");
    } else {
      const fetched = await result;
      expect(JSON.parse(fetched.body)).toEqual({
        models: [{ id: "org/first" }, { id: "org/second" }],
      });
      expect(fetched.dependencies).toHaveLength(2);
    }
  },
);

it.each(["huggingface-hf-inference", "huggingface-router-chat"])(
  "rejects same-host redirects before accepting an exhaustive %s response",
  async (id) => {
    const source = reviewedPublicSource(id);
    transport.responses.set(new URL(source.url).hostname, [
      "HTTP/1.1 302 Found\r\nlocation: /api/models\r\n\r\n",
    ]);
    await expect(fetchSource(source)).rejects.toThrow("redirected the reviewed query");
    expect(transport.calls).toEqual([source.url]);
  },
);

it.each([301, 308, 404, 410, 302])(
  "uses a reviewed equivalent public successor only for permanent redirects or gone responses (%i)",
  async (status) => {
    const reviewed = reviewedPublicSource("typesafe-models", "--index");
    const successorHost = "docs-successor.test";
    const successor = new URL(reviewed.url);
    const source = {
      ...reviewed,
      successor: {
        fromHost: new URL(reviewed.url).hostname,
        host: successorHost,
        pathsAfterGone: [successor.pathname],
      },
    };
    successor.hostname = successorHost;
    const location = status < 400 ? `Location: ${successor.href}\r\n` : "";
    transport.responses.set(source.url, [`HTTP/1.1 ${status} Fixture\r\n${location}\r\n`]);
    transport.responses.set(successor.href, ["HTTP/1.1 200 OK\r\n\r\nCurrent documentation"]);
    if (status === 302) {
      await expect(fetchSource(source)).rejects.toThrow("reviewed host allowlist");
      expect(transport.calls).toEqual([source.url]);
      return;
    }
    expect((await fetchSource(source)).body).toBe("Current documentation");
    expect(transport.calls).toEqual([source.url, successor.href]);
  },
);

it("rejects a permanent redirect to an unreviewed successor path", async () => {
  const reviewed = reviewedPublicSource("typesafe-models", "--index");
  const source = {
    ...reviewed,
    successor: { fromHost: new URL(reviewed.url).hostname, host: "docs-successor.test" },
  };
  transport.responses.set(source.url, [
    "HTTP/1.1 301 Moved Permanently\r\nLocation: https://docs-successor.test/other.md\r\n\r\n",
  ]);
  await expect(fetchSource(source)).rejects.toThrow("reviewed host allowlist");
  expect(transport.calls).toEqual([source.url]);
});

it.each(["malformed page", "repeated cursor"])(
  "binds a pre-bundle %s to public responses and replays it with network disabled",
  async (scenario) => {
    const source = reviewedPublicSource("huggingface-hf-inference");
    const manifest = manifests.find(({ provider }) => provider.id === "huggingface");
    if (manifest === undefined) throw new Error("Missing Hugging Face manifest");
    const captureDir = await mkdtemp(join(tmpdir(), "kmodels-huggingface-acquisition-"));
    vi.stubEnv("KMODELS_REPAIR_CAPTURE_DIRECTORY", captureDir);
    const observedAt = "2026-12-04T08:00:00.000Z";
    const next = new URL(source.url);
    next.searchParams.set("cursor", "fixture");
    const link = `Link: <${next.href}>; rel="next"\r\n`;
    const page = `HTTP/1.1 200 OK\r\n${link}\r\n[{"id":"org/model"}]`;
    const expectedCalls = [source.url];
    if (scenario === "repeated cursor") {
      transport.responses.set(source.url, [page]);
      transport.responses.set(next.href, [page]);
      expectedCalls.push(next.href);
    } else {
      transport.responses.set(source.url, ['HTTP/1.1 200 OK\r\n\r\n{"unexpected":"models"}']);
    }
    try {
      const { attempt } = await collectProvider(
        { ...manifest, sources: [source] },
        undefined,
        { sources: {} },
        observedAt,
      );
      const failure = attempt.sources[0];
      const evidenceFiles = await discoverEvidenceFiles(captureDir);
      const entry = evidenceFiles[0];
      if (entry === undefined || failure?.message === undefined)
        throw new Error("Missing bound acquisition failure");
      expect(failure).toMatchObject({
        outcome: "parse_failed",
        acquisition_evidence_hash: entry.source_hash,
        error_fingerprint: expect.any(String),
      });
      const triage = selectSelfHealTarget(
        {
          generated_at: observedAt,
          providers: [{ provider_id: manifest.provider.id, signals: [], attempt }],
        },
        [],
        { evidenceFiles, requireSourceEvidence: true },
      );
      expect(triage.target?.evidence_files).toEqual([entry]);
      const evidence = z
        .object({ scope: z.literal("acquisition"), body: z.string() })
        .passthrough()
        .parse(await readBoundedJson(join(captureDir, entry.relative_path)));
      const stages: string[] = [];
      await expect(
        replayRepairEvidence(source.id, evidence, undefined, (stage) => stages.push(stage)),
      ).rejects.toThrow(failure.message);
      expect(stages.at(-1)).toBe("parse_error");
      await expect(
        replayAcquisition(source, evidence.body, async () => "bypassed"),
      ).rejects.toThrow("captured request coverage");
      await expect(
        replayAcquisition(source, evidence.body, async () => {
          try {
            await fetchSource({ ...source, maxResponseBytes: source.maxResponseBytes + 1 });
          } catch {
            return "degraded result";
          }
        }),
      ).rejects.toThrow("captured request coverage");
      expect(transport.calls).toEqual(expectedCalls);
    } finally {
      await rm(captureDir, { recursive: true, force: true });
    }
  },
);

afterEach(() => {
  vi.unstubAllEnvs();
  vi.restoreAllMocks();
  vi.useRealTimers();
  transport.failures.clear();
  transport.responses.clear();
  transport.calls.length = 0;
});

it("shares SageMaker discovery within one attempt and checks each source's host policy on cache hits", async () => {
  const source = reviewedPublicSource("sagemaker-models");
  const cache: SagemakerDiscoveryCache = new Map();
  transport.responses.set("docs.aws.amazon.com", [
    "HTTP/1.1 200 OK\r\n\r\nfirst",
    "HTTP/1.1 200 OK\r\n\r\nexceeds smaller limit",
    "HTTP/1.1 200 OK\r\n\r\nnext attempt",
  ]);
  const [first, shared] = await Promise.all([
    fetchSource(source, cache),
    fetchSource(source, cache),
  ]);
  expect(first.body).toBe("first");
  expect(shared.contentHash).toBe(first.contentHash);
  expect(transport.calls).toHaveLength(1);
  await expect(fetchSource({ ...source, allowedHosts: ["unrelated.test"] }, cache)).rejects.toThrow(
    "reviewed host allowlist",
  );
  await expect(fetchSource({ ...source, maxResponseBytes: 2 }, cache)).rejects.toThrow(
    "Response exceeded byte limit",
  );
  expect((await fetchSource(source, new Map())).body).toBe("next attempt");
});

it("applies a linked-document request suffix once and deduplicates both public spellings", () => {
  const source = manifests
    .find(({ provider }) => provider.id === "cerebras")
    ?.sources.find(({ id }) => id === "cerebras-catalog");
  if (source === undefined) throw new Error("Missing Cerebras source");
  expect(
    linkedDocumentUrls(
      [
        "[Native](/models/qwen-3.8-27b.md)",
        "[HTML](/models/qwen-3.8-27b)",
        "[Other](/models/gpt-oss-120b)",
        "[Untrusted](https://example.test/models/qwen-3.8-27b.md)",
      ].join("\n"),
      source,
    ).map(({ href }) => href),
  ).toEqual([
    "https://inference-docs.cerebras.ai/models/gpt-oss-120b.md",
    "https://inference-docs.cerebras.ai/models/qwen-3.8-27b.md",
  ]);
});

it("retains distinct Anthropic reference paths sharing the overview filename", async () => {
  const source = reviewedPublicSource("anthropic-model-cards");
  if (!source.linkedDocuments) throw new Error("Missing card discovery");
  const paths = ["/docs/en/models/mythos-5-2/overview", "/docs/en/models/opus-4-5/overview"];
  transport.responses.set(
    "platform.claude.com",
    [paths.map((path) => `[Model](${path})`).join("\n"), "First card", "Second card"].map(
      (body) => `HTTP/1.1 200 OK\r\n\r\n${body}`,
    ),
  );
  const result = await fetchSource({
    ...source,
    linkedDocuments: { ...source.linkedDocuments, documents: [] },
  });
  expect(new Set(result.dependencies.map(({ key }) => key)).size).toBe(3);
  expect(result.dependencies.map(({ key }) => key)).toEqual(
    expect.arrayContaining(paths.map((path) => `${source.id}${path}.md`)),
  );
  expect(transport.calls.filter((url) => url.endsWith("/overview.md"))).toHaveLength(3);
});

it("keeps Mistral pricing discovery within the quoted rows and reviewed runtime", async () => {
  const source = reviewedPublicSource("mistral-pricing");
  const crawl = source.linkedDocuments;
  const priority = crawl?.documents?.find(({ id }) => id === "priority-tier");
  if (!crawl || !priority) throw new Error("Missing Mistral pricing guide");
  const ok = (body: string) => `HTTP/1.1 200 OK\r\n\r\n${body}`;
  const model = "https://docs.mistral.ai/models/quoted-model";
  const script = "https://docs.mistral.ai/_next/static/chunks/pricing.js";
  transport.responses.set(source.url, [
    ok(
      [
        ...Array.from({ length: 81 }, (_, index) => `<a href="/models/sidebar-${index}">Model</a>`),
        "<table><tr><th>Model</th><th>Input</th><th>Cached input</th><th>Output</th></tr>",
        '<tr><td><a href="/models/quoted-model">Quoted Model</a></td><td>$1</td><td>—</td><td>$2</td></tr></table>',
        '<script src="/_next/static/chunks/pricing.js"></script>',
      ].join(""),
    ),
  ]);
  transport.responses.set(model, [ok("Model card")]);
  transport.responses.set(script, [ok("Pricing runtime")]);
  transport.responses.set(priority.url, [ok("# Current Priority guide")]);
  const result = await fetchSource({
    ...source,
    linkedDocuments: { ...crawl, documents: [priority] },
  });
  expect(transport.calls).toHaveLength(4);
  expect(linkedBundleSchema.parse(JSON.parse(result.body)).documents).toEqual(
    expect.arrayContaining([
      { url: priority.url, body: "# Current Priority guide" },
      { url: model, body: "Model card" },
      { url: script, body: "Pricing runtime" },
    ]),
  );
  expect(result.dependencyFailures).toBeUndefined();
});

it("keeps the Anthropic root when an optional commercial companion fails", async () => {
  const source = reviewedPublicSource("anthropic-models");
  const crawl = source.linkedDocuments;
  const pricing = crawl?.documents?.find(({ id }) => id === "pricing");
  if (!crawl || !pricing) throw new Error("Missing pricing companion");
  transport.responses.set("platform.claude.com", [
    "HTTP/1.1 404 Not Found\r\n\r\nMissing pricing",
    "HTTP/1.1 200 OK\r\n\r\n# Models overview",
  ]);
  const result = await fetchSource({
    ...source,
    linkedDocuments: { ...crawl, documents: [pricing] },
  });
  expect(result.body).toContain("# Models overview");
  expect(result.dependencyFailures).toContainEqual(
    expect.objectContaining({ dependency_id: `${source.id}/pricing`, impact: "bundle" }),
  );
});

it.each(["html", "mixed"] as const)(
  "strips embedded Google Cloud browser keys before hashing %s evidence",
  async (format) => {
    const source = reviewedPublicSource("vertex-pricing", "--index");
    const key = "AIzaSy" + "A".repeat(33);
    const html = `<script>const key = "${key}";</script><p>Input: $1</p>`;
    transport.responses.set("cloud.google.com", [
      `HTTP/1.1 200 OK\r\ncontent-type: text/html\r\n\r\n${html}`,
    ]);
    const result = await fetchSource({ ...source, format });
    expect(result.body).toBe(html.replace(key, "[redacted browser API key]"));
    expect(result.contentHash).toBe(sha256(result.body));
  },
);

vi.mock("node:timers/promises", () => ({
  setTimeout: (delay: number) => new Promise<void>((resolve) => setTimeout(resolve, delay)),
}));

vi.mock("../src/catalog/transport/streamed-curl.ts", async (original) => ({
  ...(await original<typeof import("../src/catalog/transport/streamed-curl.ts")>()),
  async streamedCurl(args: string[], transfer: PublicTransfer, limit: number) {
    const { stdout } = await promisify(execFile)("curl", args, { encoding: "utf8" });
    return readSpoolingText(
      (async function* () {
        yield Buffer.from(stdout);
      })(),
      transfer.bufferBytes,
      limit,
      transfer.consume,
    );
  },
}));

vi.mock("node:child_process", () => ({
  execFile: (...arguments_: unknown[]) => {
    const requestArguments = arguments_[1];
    const callback = arguments_.at(-1);
    if (!Array.isArray(requestArguments) || typeof callback !== "function")
      throw new Error("Unexpected curl invocation");
    const url = requestArguments.at(-1);
    if (typeof url !== "string") throw new Error("Curl invocation omitted its URL");
    transport.calls.push(url);
    const response =
      transport.responses.get(url)?.shift() ??
      transport.responses.get(new URL(url).hostname)?.shift();
    if (response !== undefined) {
      callback(null, { stdout: response, stderr: "" });
      return;
    }
    const failure = transport.failures.get(new URL(url).hostname);
    if (failure !== undefined) {
      callback(
        Object.assign(new Error("Command failed: Authorization: Bearer private-token"), failure),
      );
      return;
    }
    const bodies = new Map([
      [
        "https://example.test/index.md",
        "[Available](https://example.test/available.md)\n[Missing](https://example.test/missing.md)",
      ],
      ["https://example.test/available.md", "# Available"],
    ]);
    if (url === "https://oauth2.googleapis.com/token") {
      callback(null, {
        stdout:
          'HTTP/1.1 400 Bad Request\r\ncontent-type: application/json\r\n\r\n{"error":"invalid_grant","error_description":"Invalid JWT Signature."}',
        stderr: "",
      });
      return;
    }
    const body = bodies.get(url) ?? "Not found";
    const status = bodies.has(url) ? "200 OK" : "404 Not Found";
    callback(null, {
      stdout: `HTTP/1.1 ${status}\r\ncontent-type: text/plain\r\n\r\n${body}`,
      stderr: "",
    });
  },
}));

function retailSource(): SourceManifest {
  const source = manifests
    .find(({ provider }) => provider.id === "azure")
    ?.sources.find(({ id }) => id === "azure-retail-prices");
  if (source === undefined) throw new Error("Missing Azure retail source");
  return source;
}

it.each(["not JSON", '{"Items":"wrong shape"}'])(
  "classifies a successful catalog response contract separately from network failure: %s",
  async (body) => {
    transport.responses.set("prices.azure.com", [`HTTP/1.1 200 OK\r\n\r\n${body}`]);
    try {
      await fetchSource(retailSource());
      expect.unreachable("Expected the catalog response to be rejected");
    } catch (error) {
      expect(sourceFailure(error)).toMatchObject({
        outcome: "parse_failed",
        contract_findings: [{ disposition: "reject" }],
      });
    }
  },
);

it("keeps endpoint response-contract failures visible beside a usable Vercel model index", async () => {
  const source: SourceManifest | undefined = manifests
    .find(({ provider }) => provider.id === "vercel")
    ?.sources.find((source: SourceManifest) => source.transport?.kind === "vercel-models");
  if (source === undefined || source.extractor.kind !== "vercel-catalog")
    throw new Error("Missing Vercel transport");
  const count = source.extractor.minModels;
  const data = Array.from({ length: count }, (_, index) => ({
    id: `test/model-${index}`,
    pricing: { input: "0.1" },
  }));
  transport.responses.set("ai-gateway.vercel.sh", [
    `HTTP/1.1 200 OK\r\n\r\n${JSON.stringify({ object: "list", data })}`,
    ...Array.from({ length: count }, () => 'HTTP/1.1 200 OK\r\n\r\n{"wrong":"endpoint envelope"}'),
  ]);
  const result = await fetchSource(source);
  expect(JSON.parse(result.body).index.body).toBe(JSON.stringify({ object: "list", data }));
  const failures = result.dependencyFailures?.filter(({ dependency_id }) =>
    dependency_id.startsWith(`${source.id}/endpoints/`),
  );
  expect(failures).toHaveLength(count);
  expect(
    failures?.every(({ outcome, impact }) => outcome === "parse_failed" && impact === "claim"),
  ).toBe(true);
});

it("uses exact acquisition evidence to admit and reproduce a claim-local dependency failure", async () => {
  const { source, minModels } = vercelModelsSource();
  const manifest = manifests.find(({ provider }) => provider.id === "vercel");
  if (manifest === undefined || source.linkedDocuments === undefined)
    throw new Error("Missing Vercel manifest");
  const data = Array.from({ length: minModels }, (_, index) => ({
    id: `test/model-${index}`,
    name: `Model ${index}`,
    owned_by: "test",
    object: "model",
    type: "language",
    created: 1,
    released: 1,
    description: "",
    supported_specifications: ["v3"],
    modalities: { input: ["text"], output: ["text"] },
    pricing: { input: "0.000001", output: "0.000002" },
  }));
  transport.responses.set(source.url, [
    `HTTP/1.1 200 OK\r\n\r\n${JSON.stringify({ object: "list", data })}`,
  ]);
  for (const document of source.linkedDocuments.documents ?? [])
    transport.responses.set(document.url, ["HTTP/1.1 200 OK\r\n\r\nFixture documentation"]);
  for (const [index, { id, name }] of data.entries()) {
    const endpoint = {
      name: `test | ${id}`,
      provider_name: "test",
      model_name: name,
      supports_implicit_caching: false,
      pricing: {
        prompt: "0.000001",
        completion: "0.000002",
        image: "0",
        image_output: "0",
        web_search: "0",
        internal_reasoning: "0",
        discount: 0,
      },
    };
    const body =
      index === 0
        ? '{"unexpected":"endpoint"}'
        : JSON.stringify({
            data: {
              id,
              name,
              created: 1,
              released: 1,
              description: "",
              architecture: null,
              endpoints: [endpoint],
            },
          });
    transport.responses.set(`${source.url}/${id}/endpoints`, [`HTTP/1.1 200 OK\r\n\r\n${body}`]);
  }
  const captureDir = await mkdtemp(join(tmpdir(), "kmodels-dependency-acquisition-"));
  vi.stubEnv("KMODELS_REPAIR_CAPTURE_DIRECTORY", captureDir);
  const observedAt = "2026-12-04T09:00:00.000Z";
  try {
    const { attempt } = await collectProvider(
      { ...manifest, sources: [source] },
      undefined,
      { sources: {} },
      observedAt,
    );
    const failure = attempt.sources[0];
    expect(failure?.dependency_failures).toHaveLength(1);
    const evidenceFiles = await discoverEvidenceFiles(captureDir);
    const entry = evidenceFiles.find(
      ({ source_hash }) => source_hash === failure?.acquisition_evidence_hash,
    );
    if (entry === undefined) throw new Error("Missing dependency acquisition evidence");
    const result = selectSelfHealTarget(
      {
        generated_at: observedAt,
        providers: [{ provider_id: manifest.provider.id, signals: [], attempt }],
      },
      [],
      { evidenceFiles, requireSourceEvidence: true },
    );
    expect(result).toMatchObject({
      status: "actionable",
      target: { evidence_files: [entry], candidates: [{ trigger: "source_contract_change" }] },
    });
    const calls = transport.calls.length;
    const evidence = await readBoundedJson(join(captureDir, entry.relative_path));
    const replay = await replayRepairEvidence(source.id, evidence);
    expect(replay.models).toHaveLength(minModels);
    expect("contract_findings" in replay && replay.contract_findings).toContainEqual(
      expect.objectContaining({
        disposition: "accept_with_signal",
        diagnostics: expect.arrayContaining([
          expect.objectContaining({ path: expect.stringContaining("/acquisition_dependencies/") }),
        ]),
      }),
    );
    expect(transport.calls).toHaveLength(calls);
  } finally {
    await rm(captureDir, { recursive: true, force: true });
  }
});

function vercelModelsSource() {
  const source: SourceManifest | undefined = manifests
    .find(({ provider }) => provider.id === "vercel")
    ?.sources.find((source: SourceManifest) => source.transport?.kind === "vercel-models");
  if (source === undefined || source.extractor.kind !== "vercel-catalog")
    throw new Error("Missing Vercel transport");
  return { source, minModels: source.extractor.minModels };
}

const vercelBatchGuide = [
  "# AI Gateway Batch Processing",
  "",
  "Each batch-capable model has a `<model>-batch` entry in `GET /v1/models`.",
  "",
  "The IDs that end in `-batch` are the complete list of batch-capable models.",
  "",
  "Synchronous requests don't accept `-batch` IDs.",
  "",
].join("\n");

it("fetches endpoints but no supplemental price page for the Auto router", async () => {
  const { source } = vercelModelsSource();
  const data = [
    { id: "vercel/auto", kind: "router" },
    { id: "other/auto", pricing: {} },
  ];
  transport.responses.set("ai-gateway.vercel.sh", [
    "HTTP/1.1 200 OK\r\n\r\n" + JSON.stringify({ object: "list", data }),
    ...data.map(() => 'HTTP/1.1 200 OK\r\n\r\n{"wrong":"endpoint envelope"}'),
  ]);
  transport.responses.set("vercel.com", ["HTTP/1.1 404 Not Found\r\n\r\nmissing"]);
  await fetchSource({
    ...source,
    linkedDocuments: {
      path: /$^/,
      minDocuments: 0,
      maxDocuments: 0,
      concurrency: 1,
      documents: [],
    },
    extractor: { kind: "vercel-catalog", minModels: 2, maxModels: 2 },
  });
  expect(transport.calls).toContain(source.url + "/vercel/auto/endpoints");
  expect(
    transport.calls.filter((url) => url.startsWith("https://vercel.com/ai-gateway/models/")),
  ).toEqual(["https://vercel.com/ai-gateway/models/other/auto"]);
});

it("binds supplemental Vercel prices to exact model pages when model slugs collide", async () => {
  const { source } = vercelModelsSource();
  const row = z
    .looseObject({ id: z.string() })
    .parse(
      JSON.parse(
        await readFile(new URL("./fixtures/vercel/zero-request.json", import.meta.url), "utf8"),
      ),
    );
  const otherId = "other/parallel-decisions-fast";
  const data = [row, { ...row, id: otherId, owned_by: "other" }];
  const modelPage = `https://vercel.com/ai-gateway/models/${row.id}`;
  const otherPage = `https://vercel.com/ai-gateway/models/${otherId}`;
  const barePage = "https://vercel.com/ai-gateway/models/parallel-decisions-fast";
  transport.responses.set("ai-gateway.vercel.sh", [
    `HTTP/1.1 200 OK\r\n\r\n${JSON.stringify({ object: "list", data })}`,
    ...data.map(() => 'HTTP/1.1 200 OK\r\n\r\n{"wrong":"endpoint envelope"}'),
  ]);
  const html = `<link rel="canonical" href="${modelPage}"><h1>Decisions Fast</h1><table><tr><th>Provider</th></tr></table><table><tr><th>Input</th><th>Output</th></tr></table><table><tr><td><a href="/ai-gateway/models/providers/parallel">Parallel AI</a></td><td>Free</td><td>Free</td></tr></table>`;
  transport.responses.set(modelPage, [`HTTP/1.1 200 OK\r\n\r\n${html}`]);
  transport.responses.set(otherPage, [`HTTP/1.1 200 OK\r\n\r\n${html}`]);
  const configured = {
    ...source,
    linkedDocuments: {
      path: /$^/,
      minDocuments: 0,
      maxDocuments: 0,
      concurrency: 1,
      documents: [],
    },
    extractor: { kind: "vercel-catalog" as const, minModels: 2, maxModels: 2 },
  };
  const result = await fetchSource(configured);
  expect(transport.calls).toEqual(
    expect.arrayContaining([
      modelPage,
      otherPage,
      ...data.map(({ id }) => `${source.url}/${id}/endpoints`),
    ]),
  );
  expect(transport.calls).not.toContain(barePage);
  expect(result.dependencyFailures).toContainEqual(
    expect.objectContaining({
      dependency_id: `${source.id}/model-page/${sha256(otherId)}`,
      impact: "claim",
      outcome: "parse_failed",
      message: expect.stringContaining("canonical URL disagreed"),
    }),
  );
  const bundle = linkedBundleSchema.parse(JSON.parse(result.body));
  expect(bundle.documents).toEqual([
    {
      url: modelPage,
      body: expect.stringContaining('"Free"'),
    },
  ]);
  const provider = manifests.find(({ provider }) => provider.id === "vercel")?.provider;
  if (provider === undefined) throw new Error("Missing Vercel provider");
  const parse = (body: string) =>
    parseSource({
      provider: { ...provider, source_ids: [source.id] },
      source: configured,
      body,
      observedAt: "2026-11-15T00:00:00Z",
    }).models.map(({ model_id, pricing_state }) => [model_id, pricing_state]);
  expect(parse(result.body)).toEqual([
    [row.id, "free"],
    [otherId, "unknown"],
  ]);
  for (const document of bundle.documents) document.url = barePage;
  expect(parse(JSON.stringify(bundle))).toEqual([
    [row.id, "unknown"],
    [otherId, "unknown"],
  ]);
});

it.each([
  ["malformed", () => "not JSON", "invalid_json"],
  ["truncated", () => '{"object":"list","data":[]}', "Vercel model index"],
  [
    "duplicate full IDs",
    (count: number) =>
      JSON.stringify({
        object: "list",
        data: Array.from({ length: count }, () => ({ id: "openai/tts-1", pricing: {} })),
      }),
    "Vercel model IDs were not unique",
  ],
] as const)(
  "captures a %s Vercel discovery response for exact self-heal replay",
  async (_name, index, reason) => {
    const { source, minModels } = vercelModelsSource();
    const manifest = manifests.find(({ provider }) => provider.id === "vercel");
    if (manifest === undefined || source.linkedDocuments === undefined)
      throw new Error("Missing Vercel manifest");
    const body = index(minModels);
    const configured = { ...source, linkedDocuments: { ...source.linkedDocuments, documents: [] } };
    transport.responses.set(source.url, [`HTTP/1.1 200 OK\r\n\r\n${body}`]);
    const captureDir = await mkdtemp(join(tmpdir(), "kmodels-vercel-discovery-"));
    vi.stubEnv("KMODELS_REPAIR_CAPTURE_DIRECTORY", captureDir);
    const at = "2026-12-04T08:00:00.000Z";
    try {
      const { attempt } = await collectProvider(
        { ...manifest, sources: [configured] },
        undefined,
        { sources: {} },
        at,
      );
      expect(transport.calls).toEqual([source.url]);
      expect(attempt.outcome).toBe("rejected");
      const failure = attempt.sources[0];
      expect(failure).toMatchObject({
        outcome: "parse_failed",
        message: expect.stringContaining(reason),
        error_fingerprint: expect.any(String),
      });
      const evidenceFiles = await discoverEvidenceFiles(captureDir);
      const evidenceFile = evidenceFiles[0];
      if (evidenceFile === undefined || failure?.message === undefined)
        throw new Error("Missing bound Vercel failure");
      expect(evidenceFile.source_hash).toBe(failure.content_hash);
      const triage = selectSelfHealTarget(
        {
          generated_at: at,
          catalog_version: "a".repeat(64),
          providers: [{ provider_id: "vercel", signals: [], attempt }],
        },
        [],
        { evidenceFiles, requireSourceEvidence: true },
      );
      expect(triage).toMatchObject({
        status: "actionable",
        target: { source_id: source.id, evidence_files: [evidenceFile] },
      });
      const evidence = await readBoundedJson(join(captureDir, evidenceFile.relative_path));
      expect(evidence).toMatchObject({
        body: JSON.stringify({ index: { url: source.url, body }, documents: [] }),
      });
      const stages: string[] = [];
      expect(() =>
        replayCatalogEvidence(source.id, evidence, undefined, (stage) => stages.push(stage)),
      ).toThrow(failure.message);
      expect(stages.at(-1)).toBe("parse_error");
    } finally {
      await rm(captureDir, { recursive: true, force: true });
    }
  },
);

it("skips synchronous endpoint discovery for reviewed batch-only Vercel IDs", async () => {
  const { source, minModels: count } = vercelModelsSource();
  const batchCount = 3;
  const data = Array.from({ length: count }, (_, index) => ({
    id: index < batchCount ? `test/model-${index}-batch` : `test/model-${index}`,
    pricing: { input: "0.1" },
  }));
  transport.responses.set(
    "vercel.com",
    Array.from({ length: 11 }, () => `HTTP/1.1 200 OK\r\n\r\n${vercelBatchGuide}`),
  );
  transport.responses.set("ai-gateway.vercel.sh", [
    `HTTP/1.1 200 OK\r\n\r\n${JSON.stringify({ object: "list", data })}`,
    ...Array.from({ length: count }, () => 'HTTP/1.1 200 OK\r\n\r\n{"wrong":"endpoint envelope"}'),
  ]);
  const result = await fetchSource(source);
  const endpointCalls = transport.calls.filter((url) => url.endsWith("/endpoints"));
  expect(endpointCalls).toHaveLength(count - batchCount);
  const batchUrls = data.slice(0, batchCount).map(({ id }) => `/v1/models/${id}/endpoints`);
  expect(endpointCalls.filter((url) => batchUrls.some((path) => url.endsWith(path)))).toEqual([]);
  const failures = result.dependencyFailures?.filter(({ dependency_id }) =>
    dependency_id.startsWith(`${source.id}/endpoints/`),
  );
  expect(failures).toHaveLength(count - batchCount);
  expect(
    failures?.every(({ outcome, impact }) => outcome === "parse_failed" && impact === "claim"),
  ).toBe(true);
});

it("keeps endpoint discovery for batch IDs when the Vercel batch guide is unavailable", async () => {
  const { source, minModels: count } = vercelModelsSource();
  const batchId = "test/model-0-batch";
  const data = Array.from({ length: count }, (_, index) => ({
    id: index === 0 ? batchId : `test/model-${index}`,
    pricing: { input: "0.1" },
  }));
  transport.responses.set("ai-gateway.vercel.sh", [
    `HTTP/1.1 200 OK\r\n\r\n${JSON.stringify({ object: "list", data })}`,
    ...Array.from({ length: count }, () => 'HTTP/1.1 200 OK\r\n\r\n{"wrong":"endpoint envelope"}'),
  ]);
  const result = await fetchSource(source);
  expect(transport.calls.filter((url) => url.endsWith("/endpoints"))).toHaveLength(count);
  expect(
    result.dependencyFailures?.some(
      ({ dependency_id }) => dependency_id === `${source.id}/endpoints/${sha256(batchId)}`,
    ),
  ).toBe(true);
});

function respondOk(url: string, body: string) {
  transport.responses.set(url, [`HTTP/1.1 200 OK\r\n\r\n${body}`]);
}

it.each(["python-sdk-readme", "accounting", "prompt-caching"])(
  "limits a Cerebras %s outage to the claims that need it",
  async (missing) => {
    const manifest = manifests.find(({ provider }) => provider.id === "cerebras");
    const source = manifest?.sources.find(({ id }) => id === "cerebras-catalog");
    if (!manifest || !source) throw new Error("Missing Cerebras catalog");
    const fixture = (file: string) =>
      readFile(new URL(`./fixtures/cerebras/${file}`, import.meta.url), "utf8");
    const catalog = linkedBundleSchema.parse(
      JSON.parse(await fixture("inference-current-catalog.json")),
    );
    respondOk(source.url, catalog.index.body);
    for (const { url, body } of catalog.documents) respondOk(url, body);
    const docs = "https://inference-docs.cerebras.ai";
    if (missing !== "prompt-caching")
      respondOk(`${docs}/capabilities/prompt-caching.md`, await fixture("cache.md"));
    if (missing === "python-sdk-readme") {
      respondOk(`${docs}/api-reference/chat-completions.md`, await fixture("chat-completions.md"));
      respondOk(`${docs}/api-reference/completions`, await fixture("completions-rendered.html"));
      respondOk(`${docs}/capabilities/batch.md`, await fixture("batch.md"));
    }
    const result = await collectProvider(
      { ...manifest, sources: [source] },
      undefined,
      { sources: {} },
      "2026-10-30T18:50:00.000Z",
    );
    if (missing === "prompt-caching") {
      expect(result.attempt.pricing).toMatchObject({
        failure_code: "source_unavailable",
        message: expect.stringContaining("cerebras-catalog/prompt-caching"),
      });
      return;
    }
    expect(result.attempt.pricing).toEqual({ outcome: "accepted" });
    const inputs = result.pricingReplaySources?.flatMap((s) => s.pricing_inputs ?? []);
    expect(inputs).toHaveLength(missing === "python-sdk-readme" ? 8 : 0);
    expect(inputs?.some((input) => input.channel === "stream_event")).toBe(false);
    expect(
      result.pricing?.books.some((book) =>
        book.scope.model_refs?.includes("cerebras/gpt-oss-120b"),
      ),
    ).toBe(true);
  },
);

it.each(["accounting", "pricing", "lifecycle"])(
  "isolates missing Ollama accounting documents from commercial dependencies (%s)",
  async (missing) => {
    const manifest = manifests.find(({ provider }) => provider.id === "ollama");
    if (!manifest) throw new Error("Missing Ollama manifest");
    const { cloud, library } = await ollamaInferenceFixtures();
    respondOk("https://ollama.com/library", library);
    respondOk("https://ollama.com/api/tags", JSON.stringify(cloud.list));
    respondOk(cloud.catalog.url, cloud.catalog.body);
    for (const { url, body } of cloud.documents)
      if (missing !== "pricing" || url !== "https://ollama.com/pricing") respondOk(url, body);
    if (missing !== "lifecycle")
      respondOk(
        "https://docs.ollama.com/cloud/model-lifecycle.md",
        await readFile(new URL("./fixtures/ollama/lifecycle-current.txt", import.meta.url), "utf8"),
      );
    const result = await collectProvider(
      manifest,
      undefined,
      { sources: {} },
      "2026-10-30T18:50:00.000Z",
    );
    expect(result.attempt.outcome).toBe("accepted");
    if (missing !== "accounting") {
      expect(result.attempt.pricing).toMatchObject({
        outcome: "failed",
        failure_code: "source_unavailable",
        message: expect.stringContaining(`ollama-cloud-models/${missing}`),
      });
      return;
    }
    expect(result.attempt.pricing).toEqual({ outcome: "accepted" });
    expect(
      result.pricing?.books.some((book) => book.scope.model_refs?.includes("ollama/kimi-k3")),
    ).toBe(true);
    expect(result.warnings).toContainEqual(expect.objectContaining({ code: "source_partial" }));
  },
);

it("keeps a malformed Ollama list visible when the independent HTML inventory succeeds", async () => {
  const source: SourceManifest | undefined = manifests
    .find(({ provider }) => provider.id === "ollama")
    ?.sources.find((source: SourceManifest) => source.transport?.kind === "ollama-cloud");
  if (source === undefined || source.transport?.kind !== "ollama-cloud")
    throw new Error("Missing Ollama transport");
  const cards = Array.from(
    { length: source.transport.minModels },
    (_, index) =>
      `<a href="/library/model-${index}"><span class="bg-cyan-100">cloud</span>Model ${index}</a>`,
  ).join("");
  transport.responses.set("ollama.com", [
    'HTTP/1.1 200 OK\r\n\r\n{"unexpected":"model list"}',
    `HTTP/1.1 200 OK\r\n\r\n${cards}`,
  ]);
  const result = await fetchSource(source);
  expect(JSON.parse(result.body).catalog.body).toBe(cards);
  expect(result.dependencyFailures).toEqual(
    expect.arrayContaining([
      expect.objectContaining({
        dependency_id: `${source.id}/index`,
        impact: "claim",
        outcome: "parse_failed",
      }),
    ]),
  );
  const failedQueries = result.dependencyFailures?.filter(({ dependency_id }) =>
    dependency_id.startsWith(`${source.id}/show/`),
  );
  expect(failedQueries).toHaveLength(source.transport.minModels);
  expect(
    failedQueries?.every(
      ({ outcome, http_status }) => outcome === "fetch_failed" && http_status === 404,
    ),
  ).toBe(true);
});

it("retrieves a rejected discovery index for repair while collection still rejects it", async () => {
  const body = "# Models\n[Model](https://docs.cohere.com/v2/docs/model.md)";
  const source = reviewedPublicSource("cohere-models");
  expect(() => linkedDocumentUrls(body, source)).toThrow("count_outside_bounds");
  transport.responses.set("docs.cohere.com", [`HTTP/1.1 200 OK\r\n\r\n${body}`]);
  const result = await fetchSource(reviewedPublicSource(source.id, "--index"));
  expect(result.body).toBe(body);
  expect(result.dependencies).toEqual([]);
  expect(transport.calls).toEqual([source.url]);
  expect(() => linkedDocumentUrls(body, source)).toThrow("count_outside_bounds");
});

it("keeps raw repair indexes within the redirect and response byte limits", async () => {
  const source = reviewedPublicSource("cohere-models", "--index");
  transport.responses.set("docs.cohere.com", [
    "HTTP/1.1 302 Found\r\nlocation: https://unreviewed.test/index.md\r\n\r\n",
  ]);
  await expect(fetchSource(source)).rejects.toThrow("allowlist");
  transport.responses.set("docs.cohere.com", [
    `HTTP/1.1 200 OK\r\ncontent-length: ${source.maxResponseBytes + 1}\r\n\r\nx`,
  ]);
  await expect(fetchSource(source)).rejects.toThrow("byte limit");
  expect(transport.calls).toEqual([source.url, source.url]);
});

it("keeps successor research within the existing transport and redirect budget", async () => {
  const parent = reviewedPublicSource("vertex-pricing", "--index");
  const target = "https://docs.cloud.google.com/linked-parameters";
  transport.responses.set("cloud.google.com", [
    `HTTP/1.1 200 OK\r\n\r\n<a href="${target}">Parameters</a>`,
  ]);
  const origin = await fetchSource(parent);
  const successor = linkedPublicSource(parent, origin.body, target);
  transport.responses.set("docs.cloud.google.com", [
    "HTTP/1.1 302 Found\r\nlocation: https://unreviewed.test/parameters\r\n\r\n",
  ]);
  await expect(fetchSource(successor)).rejects.toThrow("allowlist");
  expect(transport.calls).toEqual([parent.url, target]);
  transport.responses.set("docs.cloud.google.com", [
    `HTTP/1.1 200 OK\r\ncontent-length: ${successor.maxResponseBytes + 1}\r\n\r\nx`,
  ]);
  await expect(fetchSource(successor)).rejects.toThrow("byte limit");
});

function retailResponse(status: number, headers = ""): string {
  return `HTTP/1.1 ${status} Test\r\ncontent-type: application/json\r\n${headers}\r\n${
    status === 200 ? '{"Count":1,"Items":[{"meterId":"test-meter"}],"NextPageLink":null}' : "{}"
  }`;
}

function retailContinuation(skip: number): string {
  return `https://prices.azure.com/api/retail/prices?api-version=2023-01-01-preview&currencyCode=USD&$filter=serviceName%20eq%20%27Foundry%20Models%27%20and%20priceType%20eq%20%27Consumption%27&$skip=${skip}`;
}

function retailPage(items: unknown[], offset?: number, headers = ""): string {
  return (
    `HTTP/1.1 200 OK\r\n${headers}\r\n` +
    JSON.stringify({
      Count: items.length,
      Items: items,
      NextPageLink: offset === undefined ? null : retailContinuation(offset),
    })
  );
}

it("walks and replays the whole public price feed past 50,000 rows without a network fallback", async () => {
  const source = retailSource();
  const pages = Array.from({ length: 50 }, (_, n) =>
    retailPage(
      Array.from({ length: 1000 }, (_, i) => n * 1000 + i),
      (n + 1) * 1000,
    ),
  );
  transport.responses.set("prices.azure.com", [...pages, retailPage([50_000, 50_001])]);
  let trace = "";
  const captured = await captureAcquisition(
    source,
    [],
    () => fetchSource(source),
    (value) => {
      trace = value;
    },
    () => true,
  );
  expect(transport.calls).toHaveLength(51);
  expect(transport.calls.at(-1)).toBe(retailContinuation(50_000));
  expect(JSON.parse(captured.body).prices).toHaveLength(50_002);
  expect(captured.body.endsWith("49999,50000,50001]}")).toBe(true);
  await expect(replayAcquisition(source, trace, () => fetchSource(source))).resolves.toEqual(
    captured,
  );
  const partial = z
    .object({
      version: z.number(),
      previous_model_ids: z.array(z.string()),
      responses: z.record(z.string(), z.string()),
    })
    .parse(JSON.parse(trace));
  partial.responses = Object.fromEntries(Object.entries(partial.responses).slice(1));
  await expect(
    replayAcquisition(source, JSON.stringify(partial), () => fetchSource(source)),
  ).rejects.toThrow("outside its evidence");
  expect(transport.calls).toHaveLength(51);
});

it("keeps the per-response limit independent of the complete replay budget", async () => {
  const source = { ...retailSource(), maxResponseBytes: 600 };
  const item = "x".repeat(250);
  transport.responses.set("prices.azure.com", [
    retailPage([item], 1),
    retailPage([item], 2),
    retailPage([item]),
  ]);
  const result = await fetchSource(source);
  expect(Buffer.byteLength(result.body)).toBeGreaterThan(source.maxResponseBytes);
  expect(JSON.parse(result.body)).toEqual({ prices: [item, item, item] });

  transport.responses.set("prices.azure.com", [
    retailPage([item], 1),
    retailPage([item.repeat(3)]),
  ]);
  const error: unknown = await fetchSource(source).catch((cause: unknown) => cause);
  expect(sourceFailure(error)).toMatchObject({ outcome: "fetch_failed", response_byte_limit: 600 });
});

it("stops a growing feed before it exceeds the parser work budget", async () => {
  const pages = Math.ceil(maxPagedRows / 1000);
  transport.responses.set(
    "prices.azure.com",
    Array.from({ length: pages + 1 }, (_, n) =>
      retailPage(
        Array.from({ length: 1000 }, () => 0),
        (n + 1) * 1000,
      ),
    ),
  );
  const error: unknown = await fetchSource(retailSource()).catch((cause: unknown) => cause);
  expect(acquisitionIssue(sourceFailure(error))).toBe("pagination_limit");
  expect(transport.calls).toHaveLength(pages);
});

it.each([
  { Count: 1, Items: [1] },
  { Count: 2, Items: [1], NextPageLink: null },
  { Count: 0, Items: [], NextPageLink: null },
  { Count: 1, Items: [1], NextPageLink: retailContinuation(0) },
  { Count: 1, Items: [1], NextPageLink: retailContinuation(2) },
  { Count: 1, Items: [1], NextPageLink: retailContinuation(1).replace("USD", "EUR") },
  {
    Count: 1,
    Items: [1],
    NextPageLink: retailContinuation(1).replace("prices.azure.com", "other.test"),
  },
])("rejects an incomplete or out-of-scope Retail Prices page without advancing", async (page) => {
  transport.responses.set("prices.azure.com", [`HTTP/1.1 200 OK\r\n\r\n${JSON.stringify(page)}`]);
  const error: unknown = await fetchSource(retailSource()).catch((failure: unknown) => failure);
  expect(sourceFailure(error)).toMatchObject({ outcome: "parse_failed" });
  expect(transport.calls).toHaveLength(1);
});

describe("source retry cooldown", () => {
  it("stops at the shared walk budget even if each individual cooldown fits", async () => {
    vi.useFakeTimers();
    transport.responses.set(
      "prices.azure.com",
      Array.from({ length: 7 }, (_, i) =>
        retailPage(
          [i],
          i + 1,
          "Retry-After: 300\r\nx-ms-ratelimit-remaining-retailprices-requests: 0\r\n",
        ),
      ),
    );
    const failure = fetchSource(retailSource()).catch((error: unknown) => sourceFailure(error));
    await vi.advanceTimersByTimeAsync(30 * 60_000);
    expect(await failure).toMatchObject({
      outcome: "fetch_failed",
      acquisition_issue: "rate_limit",
    });
    expect(transport.calls).toHaveLength(6);
    expect(vi.getTimerCount()).toBe(0);
  });

  it("retries request timeouts on the same page without appending it twice", async () => {
    vi.useFakeTimers();
    transport.responses.set("prices.azure.com", [
      retailPage([1], 1),
      retailResponse(408, "Retry-After: 1\r\n"),
      retailPage([2]),
    ]);
    const result = fetchSource(retailSource());
    await vi.advanceTimersByTimeAsync(1000);
    expect(JSON.parse((await result).body)).toEqual({ prices: [1, 2] });
    expect(transport.calls.slice(1)).toEqual([retailContinuation(1), retailContinuation(1)]);
  });

  it("waits for the reported Retail Prices quota reset before requesting the next page", async () => {
    vi.useFakeTimers();
    const second = retailContinuation(1);
    const third = retailContinuation(2);
    transport.responses.set("prices.azure.com", [
      retailPage(
        [1],
        1,
        "x-ms-ratelimit-remaining-retailprices-requests: 1\r\nx-ms-ratelimit-retailprices-retry-after: 60\r\n",
      ),
      retailPage(
        [2],
        2,
        "x-ms-ratelimit-remaining-retailprices-requests: 0\r\nx-ms-ratelimit-retailprices-retry-after: 60\r\nRetry-After: 90\r\n",
      ),
      retailPage([3], undefined, "x-ms-ratelimit-remaining-retailprices-requests: 0\r\n"),
    ]);
    const result = fetchSource(retailSource());
    await vi.advanceTimersByTimeAsync(89_999);
    expect(transport.calls.slice(1)).toEqual([second]);
    await vi.advanceTimersByTimeAsync(1);
    expect(JSON.parse((await result).body)).toEqual({ prices: [1, 2, 3] });
    expect(transport.calls.slice(1)).toEqual([second, third]);
    expect(vi.getTimerCount()).toBe(0);
  });

  it("reports the throttled page without returning prices from an incomplete crawl", async () => {
    transport.responses.set("prices.azure.com", [
      retailPage([1], 1),
      retailResponse(429, "Retry-After: 301\r\n"),
    ]);
    const source = retailSource();
    const capture = vi.fn();
    const error: unknown = await captureAcquisition(
      source,
      [],
      () => fetchSource(source),
      capture,
    ).catch((failure: unknown) => failure);
    expect(sourceFailure(error)).toMatchObject({
      outcome: "fetch_failed",
      message: "Azure Retail Prices HTTP 429 on page 2",
      http_status: 429,
      retry_failure: {
        request: "azure-retail-prices/page-2",
        attempts: 1,
        delay_ms: 301000,
        reason: "retry_after_exceeds_budget",
      },
    });
    expect(acquisitionIssue(sourceFailure(error))).toBe("rate_limit");
    expect(capture).not.toHaveBeenCalled();
    expect(transport.calls).toHaveLength(2);
  });

  it("recognizes a throttling payload without inventing an HTTP error status", async () => {
    transport.responses.set("prices.azure.com", [
      "HTTP/1.1 200 OK\r\nRetry-After: 301\r\n\r\nToo many requests",
    ]);
    const error: unknown = await fetchSource(retailSource()).catch((cause: unknown) => cause);
    const failure = sourceFailure(error);
    expect(failure.http_status).toBeUndefined();
    expect(acquisitionIssue(failure)).toBe("rate_limit");
  });

  it.each([
    { headers: "Retry-After: 60\r\n", delay: 60_000 },
    { headers: "Retry-After: 60, 60\r\n", delay: 60_000 },
    { headers: "Retry-After: 30, 90\r\n", delay: 90_000 },
    { headers: "Retry-After: Tue, 29 Sep 2026 00:01:30 GMT\r\n", delay: 90_000 },
    { headers: "x-ms-ratelimit-retailPrices-retry-after: 60\r\n", delay: 60_000 },
    { headers: "x-ms-ratelimit-remaining-retailprices-requests: 0\r\n", delay: 60_000 },
    {
      headers: "Retry-After: 30\r\nx-ms-ratelimit-retailPrices-retry-after: 90\r\n",
      delay: 90_000,
    },
    {
      headers: "Retry-After: 90\r\nx-ms-ratelimit-retailPrices-retry-after: 30\r\n",
      delay: 90_000,
    },
  ])("waits the full $delay ms before retrying a retail page", async ({ headers, delay }) => {
    vi.useFakeTimers();
    vi.setSystemTime(new Date("2026-09-29T00:00:00Z"));
    transport.responses.set("prices.azure.com", [
      retailResponse(429, headers),
      retailResponse(200),
    ]);
    const result = fetchSource(retailSource());

    await vi.advanceTimersByTimeAsync(delay - 1);
    expect(transport.calls).toHaveLength(1);
    await vi.advanceTimersByTimeAsync(1);
    expect(JSON.parse((await result).body)).toEqual({ prices: [{ meterId: "test-meter" }] });
    expect(transport.calls).toEqual([transport.calls[0], transport.calls[0]]);
  });

  it("honors Retry-After for ordinary public sources as well as cloud transports", async () => {
    vi.useFakeTimers();
    const { transport: _transport, ...publicSource } = retailSource();
    const source: SourceManifest = {
      ...publicSource,
      url: "https://example.test/prices.json",
      allowedHosts: ["example.test"],
    };
    transport.responses.set("example.test", [
      retailResponse(503, "Retry-After: 60\r\n"),
      retailResponse(200),
    ]);
    const result = fetchSource(source);

    await vi.advanceTimersByTimeAsync(59_999);
    expect(transport.calls).toHaveLength(1);
    await vi.advanceTimersByTimeAsync(1);
    await result;
    expect(transport.calls).toEqual([source.url, source.url]);
  });

  it("honors cooldowns on reviewed throttling bodies returned with HTTP 200", async () => {
    vi.useFakeTimers();
    transport.responses.set("prices.azure.com", [
      "HTTP/1.1 200 OK\r\nx-ms-ratelimit-retailPrices-retry-after: 60\r\n\r\nToo many requests",
      retailResponse(200),
    ]);
    const result = fetchSource(retailSource());
    await vi.advanceTimersByTimeAsync(59_999);
    expect(transport.calls).toHaveLength(1);
    await vi.advanceTimersByTimeAsync(1);
    await result;
    expect(transport.calls).toHaveLength(2);
  });

  it.each(["301", "2147484", "9".repeat(400)])(
    "fails without an early retry when the cooldown exceeds the budget: %s",
    async (seconds) => {
      vi.useFakeTimers();
      transport.responses.set("prices.azure.com", [
        retailResponse(429, `Retry-After: ${seconds}\r\n`),
        retailResponse(200),
      ]);
      await expect(fetchSource(retailSource())).rejects.toThrow("Azure Retail Prices HTTP 429");
      expect(transport.calls).toHaveLength(1);
      expect(vi.getTimerCount()).toBe(0);
    },
  );

  it("does not shorten a later cooldown to fit the remaining retry budget", async () => {
    vi.useFakeTimers();
    transport.responses.set("prices.azure.com", [
      retailResponse(429, "Retry-After: 180\r\n"),
      retailResponse(429, "Retry-After: 180\r\n"),
      retailResponse(200),
    ]);
    const rejected = expect(fetchSource(retailSource())).rejects.toThrow(
      "Azure Retail Prices HTTP 429",
    );
    await vi.advanceTimersByTimeAsync(180_000);
    await rejected;
    expect(transport.calls).toHaveLength(2);
    expect(vi.getTimerCount()).toBe(0);
  });

  it.each(["", "-60", "invalid", "Tue, 29 Sep 2026 00:00:00 GMT"])(
    "uses bounded backoff for an unusable or expired cooldown: %s",
    async (header) => {
      vi.useFakeTimers();
      vi.setSystemTime(new Date("2026-09-29T00:01:00Z"));
      vi.spyOn(Math, "random").mockReturnValue(0.5);
      transport.responses.set("prices.azure.com", [
        retailResponse(429, `Retry-After: ${header}\r\n`),
        retailResponse(200),
      ]);
      const result = fetchSource(retailSource());
      await vi.advanceTimersByTimeAsync(249);
      expect(transport.calls).toHaveLength(1);
      await vi.advanceTimersByTimeAsync(1);
      await result;
      expect(transport.calls).toHaveLength(2);
    },
  );
});

it("fetches ARM model inventory without spending the public Retail Prices quota", async () => {
  const source = manifests
    .find(({ provider }) => provider.id === "azure")
    ?.sources.find(({ id }) => id === "azure-api");
  if (source === undefined) throw new Error("Missing Azure account inventory");
  const id = "00000000-0000-0000-0000-000000000001";
  for (const name of ["AZURE_TENANT_ID", "AZURE_CLIENT_ID", "AZURE_SUBSCRIPTION_ID"])
    vi.stubEnv(name, id);
  vi.stubEnv("AZURE_CLIENT_SECRET", "test-secret");
  const model = {
    model: { name: "test-model", skus: [{ name: "Standard", costs: [{ meterId: id }] }] },
  };
  const json = (body: unknown) => `HTTP/1.1 200 OK\r\n\r\n${JSON.stringify(body)}`;
  transport.responses.set("login.microsoftonline.com", [json({ access_token: "test-token" })]);
  transport.responses.set("management.azure.com", [
    json({ value: [{ name: "eastus2", displayName: "East US 2", type: "Region" }] }),
    json({ value: [{ resourceType: "accounts", locations: ["East US 2"] }] }),
    json({ value: [model] }),
  ]);
  const result = await fetchSource(source);
  expect(JSON.parse(result.body)).toEqual({ regions: [{ location: "eastus2", models: [model] }] });
  expect(transport.calls.map((url) => new URL(url).hostname)).toEqual([
    "login.microsoftonline.com",
    "management.azure.com",
    "management.azure.com",
    "management.azure.com",
  ]);
});

describe("linked source fetch", () => {
  it.each([
    "repair",
    "temporary index",
    "foreign index",
    "wrong index canonical",
    "spoofed card",
    "redirected sibling",
    "missing card",
    "unconfirmed index",
    "old canonical",
    "wrong leaf",
    "extra card",
  ] as const)("verifies provider-owned directory recovery: %s", async (scenario) => {
    const configured = reviewedPublicSource("vertex-google-models");
    const origin = "https://docs.cloud.google.com",
      old = origin + "/original/models/",
      next = origin + "/new-layout/models/";
    const source: SourceManifest = {
      ...configured,
      url: old + "index",
      linkedDocuments: {
        path: /^\/original\/models\/family\/[a-z-]+$/,
        followIndexDirectory: true,
        indexFormat: "html",
        minDocuments: 1,
        maxDocuments: 1,
        concurrency: 1,
      },
    };
    const target =
      (scenario === "foreign index" ? "https://cloud.google.com/new-layout/models/" : next) +
      (scenario === "wrong leaf" ? "different" : "index");
    const card = next + "family/one",
      oldCard = old + "family/one";
    const page = (url: string) => '<head><link rel="canonical" href="' + url + '"></head>';
    const ok = (body: string) => "HTTP/1.1 200 OK\r\n\r\n" + body;
    const moved = (url: string, status = 301) =>
      "HTTP/1.1 " + status + " Moved\r\nLocation: " + url + "\r\n\r\n";
    const index =
      page(scenario === "wrong index canonical" ? source.url : target) +
      '<a href="' +
      (scenario === "unconfirmed index" ? card : "family/one") +
      '">one</a><a href="' +
      next +
      'guide/other">guide</a><a href="https://foreign.test/family/x">external</a><a href="' +
      next +
      'family/one?private=true">query</a>' +
      (scenario === "extra card" ? '<a href="family/two">two</a>' : "");
    transport.responses.set(source.url, [
      scenario === "unconfirmed index"
        ? ok(index)
        : moved(target, scenario === "temporary index" ? 302 : 301),
    ]);
    transport.responses.set(target, [ok(index)]);
    const sibling = next + "family/two";
    transport.responses.set(card, [
      scenario === "missing card"
        ? "HTTP/1.1 404 Missing\r\n\r\n"
        : scenario === "old canonical"
          ? moved(oldCard)
          : scenario === "redirected sibling"
            ? moved(sibling)
            : ok(page(scenario === "spoofed card" ? sibling : card)),
    ]);
    transport.responses.set(oldCard, [ok(page(oldCard))]);
    transport.responses.set(sibling, [ok(page(sibling))]);
    if (scenario === "repair" || scenario === "old canonical") {
      const result = await fetchSource(source);
      expect(result.discoveryRepair).toMatchObject({
        from: source.url,
        to: target,
        original_count: 1,
        accepted_count: 1,
        documents: [{ key: source.id + "/one", url: card }],
      });
    } else await expect(fetchSource(source)).rejects.toThrow();
    expect(transport.calls).not.toContain("https://foreign.test/family/x");
    expect(transport.calls).not.toContain(next + "guide/other");
    if (scenario === "extra card") expect(transport.calls).not.toContain(card);
  });
  it("keeps old-only Vertex cards and prefers a discovered relocated alias in either order", () => {
    const source = reviewedPublicSource("vertex-google-models");
    if (!source?.linkedDocuments) throw new Error("Missing Vertex discovery policy");
    const old = "/gemini-enterprise-agent-platform/models/";
    const current = "/gemini/platform/models/";
    const links = [
      old + "lyria/lyria-3",
      old + "lyria/lyria-002",
      current + "lyria/lyria-002",
      current + "gemini/embedding-2",
      current + "gemini/embedding-2?private=1",
      current + "video/generate-videos-from-text",
    ];
    for (const order of [links, links.toReversed()]) {
      const canonical = "https://docs.cloud.google.com" + current + "google-models";
      const urls = linkedDocumentUrls(
        '<link rel="canonical" href="' +
          canonical +
          '">' +
          order.map((path) => `<a href="${path}"></a>`).join(""),
        {
          ...source,
          linkedDocuments: { ...source.linkedDocuments, minDocuments: 3, maxDocuments: 3 },
        },
        canonical,
      );
      expect(urls.map((url) => url.pathname).sort()).toEqual(
        [old + "lyria/lyria-3", current + "gemini/embedding-2", current + "lyria/lyria-002"].sort(),
      );
    }
  });

  it.each([true, false])(
    "captures page-owned Bedrock unit maps and their failures (available: %s)",
    async (available) => {
      const configured = reviewedPublicSource("bedrock-models");
      const pageUrl = "https://aws.amazon.com/bedrock/pricing/";
      const mapUrl =
        "https://b0.p.awsstatic.com/pricing/2.0/meteredUnitMaps/bedrockfoundationmodels/USD/current/reviewed-map.json";
      const body = `<li role="tabpanel"><h2 id="Anthropic">Anthropic</h2><div data-pricing-markup='<h2>Geo and In-region Cross-region Inference</h2>{priceOf!bedrockfoundationmodels/reviewed-map!token}{priceOf!bedrockfoundationmodels/reviewed-map!other}'></div></li>`;
      const source: SourceManifest = {
        ...configured,
        linkedDocuments: {
          path: /$^/,
          minDocuments: 0,
          maxDocuments: 0,
          concurrency: 2,
          documents: [
            { id: "pricing-page", url: pageUrl, format: "html", maxResponseBytes: 10000 },
          ],
        },
      };
      transport.responses.set("docs.aws.amazon.com", ["HTTP/1.1 200 OK\r\n\r\n# Models"]);
      transport.responses.set("aws.amazon.com", [`HTTP/1.1 200 OK\r\n\r\n${body}`]);
      transport.responses.set("b0.p.awsstatic.com", [
        available
          ? 'HTTP/1.1 200 OK\r\n\r\n{"regions":{}}'
          : "HTTP/1.1 404 Not Found\r\n\r\nmissing",
      ]);
      vi.spyOn(globalThis, "fetch").mockImplementation(async (input) => {
        const url = input instanceof Request ? input.url : input.toString();
        if (url === mapUrl)
          return available
            ? Response.json({ regions: {} })
            : new Response("missing", { status: 404 });
        return new Response(url === pageUrl ? body : "# Models");
      });
      const result = await fetchSource(source);
      const documents = JSON.parse(result.body).documents;
      if (available) {
        expect(documents.filter((d: { url: string }) => d.url === mapUrl)).toHaveLength(1);
        expect(result.dependencies.some((d) => d.key.includes("geo-map/"))).toBe(true);
      } else {
        expect(result.dependencyFailures).toContainEqual(
          expect.objectContaining({
            dependency_id: expect.stringContaining("geo-map/"),
            impact: "bundle",
          }),
        );
      }
    },
  );
  it.each(["recover", "recover_fresh_connection", "exhaust", "oversize"])(
    "handles SageMaker body-stream failures with bounded retries: %s",
    async (scenario) => {
      vi.spyOn(Math, "random").mockReturnValue(0);
      const source = manifests
        .find(({ provider }) => provider.id === "amazon-sagemaker")
        ?.sources.find(({ id }) => id === "sagemaker-sdk");
      if (source === undefined) throw new Error("Missing SageMaker source");
      transport.responses.set("docs.aws.amazon.com", [
        'HTTP/1.1 200 OK\r\n\r\n<dd tab-id="open-weight-models-(1)"><table><tr><th>Model ID</th><th>Model Name</th><th>Task</th><th>Fine-tunable</th></tr><tr><td>fixture-model</td><td>Model</td><td>Text Generation</td><td>No</td></tr></table></dd><dd tab-id="proprietary-models-(0)"><table><tr><th>Model ID</th><th>Model Name</th><th>Task</th><th>Fine-tunable</th></tr></table></dd>',
      ]);
      let specAttempts = 0;
      const responses: Response[] = [];
      const cacheHost = "jumpstart-cache-prod-us-west-2.s3.us-west-2.amazonaws.com";
      transport.responses.set(cacheHost, [
        scenario === "recover_fresh_connection"
          ? 'HTTP/1.1 200 OK\r\n\r\n{"model_id":"fixture-model","version":"1.0","provider":"Publisher"}'
          : "HTTP/1.1 503 Service Unavailable\r\n\r\nunavailable",
      ]);
      vi.spyOn(globalThis, "fetch").mockImplementation(async (input) => {
        const url = input instanceof Request ? input.url : input.toString();
        if (url.endsWith("/models_manifest.json"))
          return Response.json([
            {
              model_id: "fixture-model",
              version: "1.0",
              spec_key: "models/fixture-model/specs_v1.0.json",
            },
          ]);
        if (url.endsWith("/proprietary-sdk-manifest.json")) return Response.json([]);
        specAttempts += 1;
        const response =
          scenario === "recover" && specAttempts > 1
            ? Response.json({ model_id: "fixture-model", version: "1.0", provider: "Publisher" })
            : new Response(
                new ReadableStream<Uint8Array>({
                  start(controller) {
                    controller.enqueue(new TextEncoder().encode('{"partial":'));
                  },
                  pull(controller) {
                    if (scenario === "oversize")
                      controller.enqueue(new Uint8Array(4 * 1024 * 1024));
                    else controller.error(new DOMException("private source URL", "TimeoutError"));
                  },
                }),
              );
        responses.push(response);
        return response;
      });
      if (scenario === "recover" || scenario === "recover_fresh_connection") {
        const result = await fetchSource(source);
        expect(JSON.parse(result.body)).toMatchObject([
          { id: "fixture-model", model_card: { publisher: "Publisher" } },
        ]);
        expect(result.dependencies).toHaveLength(4);
        expect(specAttempts).toBe(2);
      } else {
        await expect(fetchSource(source)).rejects.toThrow(
          scenario === "oversize" ? "Response exceeded byte limit" : "Transient HTTP 503",
        );
        expect(specAttempts).toBe(scenario === "oversize" ? 1 : 2);
      }
      expect(responses.every(({ body }) => body?.locked === false)).toBe(true);
    },
  );

  it("keeps pooled public SageMaker requests inside the reviewed host boundary", async () => {
    const configured = manifests
      .find((manifest) => manifest.provider.id === "amazon-sagemaker")
      ?.sources.find((source) => source.id === "sagemaker-sdk");
    if (configured === undefined) throw new Error("Missing SageMaker source");
    const host = "jumpstart-cache-prod-us-west-2.s3.us-west-2.amazonaws.com";
    const source = { ...configured, url: `https://${host}/catalog.html`, allowedHosts: [host] };
    const calls: string[] = [];
    vi.spyOn(globalThis, "fetch").mockImplementation(async (input, init) => {
      const url = input instanceof Request ? input.url : input.toString();
      calls.push(url);
      expect(init?.redirect).toBe("manual");
      expect(init?.signal).toBeInstanceOf(AbortSignal);
      return url === source.url
        ? new Response(null, {
            status: 302,
            headers: { Location: "https://unreviewed.test/models" },
          })
        : new Response("[]");
    });
    await expect(fetchSource(source)).rejects.toThrow("reviewed host allowlist");
    expect(calls.every((url) => new URL(url).hostname === host)).toBe(true);
    expect(transport.calls).toEqual([]);
  });

  it.each([
    ["bedrock-models", "pricing-foundation-models"],
    ["databricks-models", "release-feed"],
  ])("fits the growing %s feed within the complete bundle budget", async (sourceId, feedId) => {
    const parent = reviewedPublicSource(sourceId);
    const feed = parent.linkedDocuments?.documents?.find(({ id }) => id === feedId);
    if (!feed) throw new Error("Missing reviewed feed");
    expect(reviewedPublicSource(sourceId, feed.url).bufferResponseBytes).toBe(
      feed.maxResponseBytes,
    );
    const source = {
      ...parent,
      maxResponseBytes: 1024,
      linkedDocuments: {
        path: /^$/,
        minDocuments: 0,
        maxDocuments: 0,
        concurrency: 1,
        documents: [{ ...feed, maxResponseBytes: 600 }],
      },
    };
    for (const bytes of [500, 1000, 1500]) {
      transport.responses.set(source.url, ["HTTP/1.1 200 OK\r\n\r\nindex"]);
      transport.responses.set(feed.url, [`HTTP/1.1 200 OK\r\n\r\n${"x".repeat(bytes)}`]);
      const result = await fetchSource(source);
      const bundle = linkedBundleSchema.parse(JSON.parse(result.body));
      expect(bundle.documents.map(({ body }) => body)).toEqual(["x".repeat(bytes)]);
      expect(result.dependencyFailures).toBeUndefined();
    }
  });

  it("preserves split UTF-8 through spill and rejects an exhausted hard budget", async () => {
    const raw = Buffer.from("a世b");
    const stream = async function* () {
      yield raw.subarray(0, 2);
      yield raw.subarray(2);
    };
    expect(await readSpoolingText(stream(), 1, raw.length)).toBe("a世b");
    await expect(readSpoolingText(stream(), 1, raw.length - 1)).rejects.toThrow("byte limit");
  });

  it("separates missing discovered documents from missing fixed dependencies", async () => {
    const source: SourceManifest = {
      id: "test",
      url: "https://example.test/index.md",
      type: "website",
      source: ["website"],
      access: "public",
      format: "markdown",
      stability: "documented",
      extractor: { kind: "openai-catalog" },
      extractorVersion: "test-v1",
      fields: ["model_id", "pricing"],
      allowedHosts: ["example.test"],
      maxResponseBytes: 64 * 1024,
      linkedDocuments: {
        path: /^\/(?:available|missing)$/,
        minDocuments: 2,
        maxDocuments: 2,
        concurrency: 2,
        discoverySuffix: ".md",
        requestSuffix: ".md",
        optionalDocuments: true,
        documents: [
          {
            id: "fixed-missing",
            url: "https://example.test/fixed-missing.md",
            maxResponseBytes: 1024,
            optional: true,
          },
          {
            id: "claim-local-missing",
            url: "https://example.test/claim-local-missing.md",
            maxResponseBytes: 1024,
            optional: true,
            claimLocal: true,
          },
        ],
      },
    };

    const result = await fetchSource(source);

    expect(result).toHaveProperty("dependencyFailures", [
      {
        dependency_id: "test/missing",
        impact: "claim",
        outcome: "fetch_failed",
        http_status: 404,
        message: "HTTP 404",
      },
      {
        dependency_id: "test/fixed-missing",
        impact: "bundle",
        outcome: "fetch_failed",
        http_status: 404,
        message: "HTTP 404",
      },
      {
        dependency_id: "test/claim-local-missing",
        impact: "claim",
        outcome: "fetch_failed",
        http_status: 404,
        message: "HTTP 404",
      },
    ]);
    expect(result.dependencies.map(({ key }) => key)).toEqual(["test/index", "test/available"]);
  });
});

describe("authenticated cloud fetch", () => {
  it.each(["public", "cloud"])(
    "reports a %s curl overflow once without retrying",
    async (route) => {
      const source =
        route === "cloud" ? retailSource() : reviewedPublicSource("bedrock-models", "--index");
      transport.failures.set(new URL(source.url).hostname, {
        code: "ERR_CHILD_PROCESS_STDIO_MAXBUFFER",
        message: "stdout maxBuffer length exceeded",
        stderr: "",
      });
      const error: unknown = await fetchSource(source).catch((failure: unknown) => failure);
      expect(sourceFailure(error)).toMatchObject({
        outcome: "fetch_failed",
        response_byte_limit: source.maxResponseBytes,
      });
      expect(transport.calls).toHaveLength(1);
    },
  );
  it.each([
    { code: 28, stderr: "curl: (28) SSL connection timeout", reason: "TLS handshake timed out" },
    { code: 28, stderr: "curl: (28) Operation timed out", reason: "request timed out" },
    { code: 6, stderr: "curl: (6) Could not resolve host", reason: "DNS resolution failed" },
    {
      code: 60,
      stderr: "curl: (60) SSL certificate problem",
      reason: "TLS certificate validation failed",
    },
  ])(
    "retains bounded cloud transport diagnostics for $reason across three attempts",
    async ({ code, stderr, reason }) => {
      vi.spyOn(Math, "random").mockReturnValue(0);
      transport.failures.set("prices.azure.com", {
        code,
        stderr: `${stderr}\nprivate-token https://private.example/account`,
      });
      const source = manifests
        .find(({ provider }) => provider.id === "azure")
        ?.sources.find(({ id }) => id === "azure-retail-prices");
      if (source === undefined) throw new Error("Missing Azure retail source");
      const failure: unknown = await fetchSource(source).catch((error: unknown) => error);
      expect(failure).toMatchObject({
        message: `Azure Retail Prices transport failure (curl ${code}: ${reason})`,
      });
      expect(acquisitionIssue(sourceFailure(failure))).toBe("transport");
      expect(sourceFailure(failure).retry_failure).toEqual({
        request: "azure-retail-prices/page-1",
        attempts: 3,
        reason: "attempt_limit",
      });
      expect(transport.calls).toHaveLength(3);
    },
  );

  it("reports a bounded Google OAuth error code", async () => {
    const { privateKey } = generateKeyPairSync("rsa", { modulusLength: 2048 });
    vi.stubEnv(
      "GOOGLE_SERVICE_ACCOUNT_JSON",
      JSON.stringify({
        type: "service_account",
        project_id: "test-project",
        private_key: privateKey.export({ type: "pkcs8", format: "pem" }).toString(),
        client_email: "collector@test-project.iam.gserviceaccount.com",
        token_uri: "https://oauth2.googleapis.com/token",
      }),
    );
    const source = manifests
      .find(({ provider }) => provider.id === "vertex")
      ?.sources.find(({ id }) => id === "vertex-model-garden-api");
    if (source === undefined) throw new Error("Missing Vertex Model Garden source");

    await expect(fetchSource(source)).rejects.toThrow("Google OAuth HTTP 400 (invalid_grant)");
  });
});
