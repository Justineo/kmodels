import { readFile } from "node:fs/promises";
import { expect, it } from "vite-plus/test";
import { parseSource } from "../src/catalog/adapters.ts";
import { manifests } from "../src/catalog/manifests.ts";
import { xaiInferenceBundle } from "./xai-inference-fixture.ts";

async function parseFixture(edit: (excerpt: string) => string = (excerpt) => excerpt) {
  const manifest = manifests.find(({ provider }) => provider.id === "xai");
  const source = manifest?.sources.find(({ id }) => id === "xai-models");
  const bundle = await xaiInferenceBundle();
  const document = bundle.documents.find(({ url }) => url === "https://docs.x.ai/llms-full.txt");
  if (!manifest || !source || !document) throw new Error("Missing xAI capability source");
  const excerpt = await readFile(
    new URL("./fixtures/xai/scoped-capability-current.txt", import.meta.url),
    "utf8",
  );
  document.body += "\n\n" + edit(excerpt);
  const findings: string[] = [];
  const { models } = parseSource({
    provider: { ...manifest.provider, source_ids: [source.id] },
    source,
    body: JSON.stringify(bundle),
    observedAt: "2026-11-28T00:00:00Z",
    onContractFinding: (finding) => findings.push(...finding.diagnostics.map(({ path }) => path)),
  });
  return {
    details: (id: string) => models.find(({ model_id }) => model_id === id)?.capability_details,
    capabilityFindings: findings.filter((path) => path.startsWith("/capability_details/")),
  };
}

it.each([
  ["Grok API", "api.x.ai"],
  ["xAI API", "api.x.ai"],
  ["Grok API", "api.grok.com"],
])(
  "reads the fallback and cache contracts with %s branding and %s request examples",
  async (apiName, host) => {
    const { details, capabilityFindings } = await parseFixture((excerpt) =>
      excerpt
        .replace("The Grok API performs prompt caching", `The ${apiName} performs prompt caching`)
        .replaceAll("curl https://api.x.ai/", `curl https://${host}/`),
    );
    expect(capabilityFindings).toEqual([]);
    expect(
      details("grok-4.5")?.find(({ claim }) => claim === "responses_reasoning_effort")?.statements,
    ).toEqual([
      expect.objectContaining({
        kind: "reasoning_effort",
        supported_values: ["low", "medium", "high"],
        default_value: "high",
        scope: expect.stringContaining("xhigh is accepted as high"),
      }),
    ]);
    for (const [claim, api] of [
      ["chat_cache_modes", "Chat Completions"],
      ["responses_cache_modes", "Responses"],
    ]) {
      expect(details("grok-4.7")?.find((group) => group.claim === claim)?.statements).toEqual([
        expect.objectContaining({
          kind: "prompt_cache",
          mode: "implicit",
          scope: expect.stringContaining(`xAI ${api} API`),
        }),
      ]);
      expect(details("grok-4.6")?.some((group) => group.claim === claim)).toBe(false);
    }
  },
);

it("treats the parenthetical Grok 4.5 fallback as an alias for high, not a separate effort", async () => {
  const { details, capabilityFindings } = await parseFixture((excerpt) =>
    excerpt.replace(
      /^> .*On `grok-4\.5`.*$/m,
      '> `"xhigh"` is available on `grok-4.6` and `grok-4.7` (on `grok-4.5`, requests with `"xhigh"` are treated as `"high"`). `"max"` is available on `grok-5-beta` (limited to selected enterprise teams during the beta).',
    ),
  );
  expect(capabilityFindings).toEqual([]);
  const effort = (id: string) =>
    details(id)?.find(({ claim }) => claim === "responses_reasoning_effort");
  expect(effort("grok-4.5")?.statements).toEqual([
    {
      kind: "reasoning_effort",
      supported_values: ["low", "medium", "high"],
      default_value: "high",
      scope: "xAI Responses API. Reasoning cannot be disabled. xhigh is accepted as high.",
    },
  ]);
  expect(effort("grok-4.5")?.evidence).toContainEqual(
    expect.objectContaining({
      excerpt: expect.stringContaining(
        'on `grok-4.5`, requests with `"xhigh"` are treated as `"high"`).',
      ),
    }),
  );
  for (const id of ["grok-4.6", "grok-4.7"]) {
    expect(effort(id)?.statements).toEqual([
      expect.objectContaining({ supported_values: ["low", "medium", "high", "xhigh"] }),
    ]);
  }
});

it("does not infer automatic caching from the routing hints alone", async () => {
  const { details, capabilityFindings } = await parseFixture((excerpt) =>
    excerpt.replace("performs prompt caching **automatically**", "can perform prompt caching"),
  );
  expect(capabilityFindings).toEqual(["/capability_details/prompt_cache_modes"]);
  expect(details("grok-4.7")?.map(({ claim }) => claim)).toEqual(["responses_reasoning_effort"]);
});

it.each(["https://api.grok.com.example/v1/responses", "https://api.grok.com/v1/responses/compact"])(
  "does not bind the Responses cache claim to %s",
  async (url) => {
    const { details, capabilityFindings } = await parseFixture((excerpt) =>
      excerpt.replace("https://api.x.ai/v1/responses", url),
    );
    expect(capabilityFindings).toEqual(["/capability_details/responses_cache_modes"]);
    expect(details("grok-4.7")?.map(({ claim }) => claim)).toEqual([
      "responses_reasoning_effort",
      "chat_cache_modes",
    ]);
  },
);

it("keeps an unexplained xAI effort mismatch and a cache heading without its exact route unresolved", async () => {
  const { details, capabilityFindings } = await parseFixture((excerpt) =>
    excerpt
      .replace(/^> .*On `grok-4\.5`.*$/m, "")
      .replace("https://api.x.ai/v1/chat/completions", "https://api.x.ai/v1/responses"),
  );
  expect(capabilityFindings.sort()).toEqual([
    "/capability_details/chat_cache_modes",
    "/capability_details/responses_reasoning_effort/grok-4.5",
  ]);
  expect(details("grok-4.5")).toBeUndefined();
  expect(details("grok-4.7")?.map(({ claim }) => claim)).toEqual([
    "responses_reasoning_effort",
    "responses_cache_modes",
  ]);
});
