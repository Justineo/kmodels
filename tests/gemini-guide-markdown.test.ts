import { readFile } from "node:fs/promises";
import { expect, it } from "vite-plus/test";
import { parseSource } from "../src/catalog/adapters.ts";
import type { LinkedBundle } from "../src/catalog/bundle.ts";
import { sha256 } from "../src/catalog/io.ts";
import { manifests } from "../src/catalog/manifests.ts";
import { geminiInferenceFixtures } from "./gemini-inference-fixture.ts";

const studio = "https://aistudio.google.com";
const query = "?generate-content=true";
const carbon = "gemini-4-carbon";
const flash = "gemini-3.8-flash";
const fixture = (name: string) =>
  readFile(new URL(`./fixtures/gemini/${name}.txt`, import.meta.url), "utf8");

async function catalog() {
  const { catalog: bundle } = await geminiInferenceFixtures();
  const card = await fixture("unified-context");
  for (const [id, name] of [
    [carbon, "Gemini 4 Carbon"],
    [flash, "Gemini 3.8 Flash"],
  ] as const) {
    bundle.documents = bundle.documents.filter(({ url }) => !url.endsWith(`/${id}`));
    bundle.documents.push({
      url: `${studio}/docs/models/${id}`,
      body: card.replace("Unified context probe", name).replace("limit-probe", id),
    });
  }
  return bundle;
}

function parse(
  bundle: LinkedBundle,
  onContractFinding?: Parameters<typeof parseSource>[0]["onContractFinding"],
) {
  const manifest = manifests.find(({ provider }) => provider.id === "gemini");
  const source = manifest?.sources.find(({ id }) => id === "gemini-models");
  if (!manifest || !source) throw new Error("Missing Gemini catalog source");
  return parseSource({
    provider: { ...manifest.provider, source_ids: manifest.sources.map(({ id }) => id) },
    source,
    body: JSON.stringify(bundle),
    observedAt: "2026-12-16T19:01:57.301Z",
    ...(onContractFinding && { onContractFinding }),
  }).models;
}

function guide(path: string, markdown: string) {
  const native = markdown.replace(/^(#+ .+?)[ \t]+\{% id="([^"]+)" %\}$/gm, "$1 {#$2}");
  return {
    url: `${studio}/docs/${path}`,
    body: `<body><noscript><pre>${native.replaceAll("&", "&amp;").replaceAll("<", "&lt;")}</pre></noscript></body>`,
  };
}

it("reads the native GenerateContent HTML effort table without changing the Interactions binding", async () => {
  const bundle = await catalog();
  const html = await fixture("scoped-thinking-generate-html");
  const generate = guide(`thinking${query}`, html);
  bundle.documents.push(generate, guide("thinking", await fixture("scoped-thinking-interactions")));
  const groups = () =>
    parse(bundle).find(({ model_id }) => model_id === carbon)?.capability_details;
  expect(groups()?.find(({ claim }) => claim === "generate_content_thinking_levels")).toMatchObject(
    {
      statements: [
        {
          supported_values: ["low", "medium", "high"],
          default_value: "medium",
          applicability: {
            endpoint: "/v1beta/models/gemini-4-carbon:generateContent",
            parameter: "thinkingLevel",
          },
        },
      ],
      evidence: [
        {
          document_url: generate.url,
          content_hash: sha256(generate.body),
          excerpt: "gemini-4-carbon | On (medium) | low, medium, high",
        },
      ],
    },
  );

  generate.body = guide(`thinking${query}`, html + "\n<table>\n</table>\n").body;
  const remaining = groups();
  expect(remaining?.map(({ claim }) => claim)).toEqual(["interactions_thinking_levels"]);
  expect(remaining?.[0]?.statements[0]?.applicability).toMatchObject({
    endpoint: "/v1beta/interactions",
    parameter: "thinking_level",
  });
});

it("keeps both API cache claims alongside automatic Live rows without assigning them to ordinary routes", async () => {
  const bundle = await catalog();
  const liveId = "gemini-live-1";
  const overview = bundle.documents.find(({ url }) => url.endsWith("/interactions-overview"));
  if (!overview) throw new Error("Missing Gemini Interactions overview");
  overview.body = overview.body.replace(
    "</tbody>",
    `<tr><td>Gemini Live 1</td><td>Model (Live Interactions)</td><td><code>${liveId}</code></td></tr></tbody>`,
  );
  // A text-capable Live member must still not inherit the ordinary route.
  bundle.documents.push({
    url: `${studio}/docs/models/${liveId}`,
    body: (await fixture("unified-context"))
      .replace("Unified context probe", "Gemini Live 1")
      .replace("limit-probe", liveId),
  });
  const withLiveRow = (body: string) =>
    body.replace(
      "| Gemini 3.8 Flash",
      "| Gemini Live 1 (`gemini-live-1`) | Automatic (session prefix) | 95% (Standard; implicit only) | None |\n| Gemini 3.8 Flash",
    );
  const interactions = (await fixture("scoped-cache-interactions-model-ids"))
    .replace(/\{% callout[\s\S]+?\{% \/callout %\}\n/, "")
    .concat(
      "\n## Limitations {#limitations}\n\n" +
        "* No explicit caches on Gemini 4 or the Interactions API: To create explicit cache objects with custom TTLs, use Gemini 3 or Gemini 2.5 models on `generateContent`.\n",
    );
  const generate = (await fixture("scoped-cache-generate-model-ids")).replace(
    /\{% callout[\s\S]+?\{% \/callout %\}/,
    "> Explicit context caching is currently in Beta. Endpoints and SDK methods are\n" +
      "> available under `v1beta`. Explicit caching is not supported for Gemini 4 models; Gemini 4 models use\n" +
      "> [implicit caching](/docs/caching#implicit-caching) by default.",
  );
  const interactionGuide = guide("caching", withLiveRow(interactions));
  const generateGuide = guide(`caching${query}`, withLiveRow(generate));
  bundle.documents.push(interactionGuide, generateGuide);
  const findings: string[] = [];
  const read = () => {
    findings.length = 0;
    return parse(bundle, (finding) =>
      findings.push(...finding.diagnostics.map(({ path }) => path)),
    );
  };
  const models = read();
  const modes = (id: string, claim: string) =>
    models
      .find(({ model_id }) => model_id === id)
      ?.capability_details?.find((group) => group.claim === claim)
      ?.statements.map((statement) => (statement.kind === "prompt_cache" ? statement.mode : ""));
  expect(modes(flash, "interactions_cache_modes")).toEqual(["implicit"]);
  expect(modes(flash, "generate_content_cache_modes")).toEqual(["implicit", "explicit"]);
  expect(modes(carbon, "generate_content_cache_modes")).toEqual(["implicit"]);
  expect(models.find(({ model_id }) => model_id === liveId)?.tasks).toContain("text_generation");
  expect(modes(liveId, "interactions_cache_modes")).toBeUndefined();
  expect(modes(liveId, "generate_content_cache_modes")).toBeUndefined();
  expect(findings.filter((path) => path.endsWith("_cache_modes"))).toEqual([]);

  // Neither an unreviewed minimum nor a Live-only minimum on a non-Live ID is valid.
  for (const changed of [
    withLiveRow(interactions).replace("Automatic (session prefix)", "Automatic (other)"),
    withLiveRow(interactions).replace(
      "`gemini-3.8-flash`) | 4,096 |",
      "`gemini-3.8-flash`) | Automatic (session prefix) |",
    ),
  ]) {
    interactionGuide.body = guide("caching", changed).body;
    const remaining = read().find(({ model_id }) => model_id === flash)?.capability_details;
    expect(findings.filter((path) => path.endsWith("_cache_modes"))).toEqual([
      "/capability_details/interactions_cache_modes",
    ]);
    expect(remaining?.map(({ claim }) => claim)).toEqual(["generate_content_cache_modes"]);
  }
});

it("reads both anchored long-decode matrices without promoting a hop to a scalar bound", async () => {
  const bundle = await catalog();
  const interactions = guide("long-decode", await fixture("long-decode-interactions"));
  const generate = guide(`long-decode${query}`, await fixture("long-decode-generate-content"));
  bundle.documents.push(interactions, generate);
  const model = parse(bundle).find(({ model_id }) => model_id === carbon);
  expect(model?.limits).toEqual({ context_tokens: 1_048_576 });
  expect(model?.limit_details).toMatchObject([
    {
      claim: "long_decode_interactions",
      evidence: [{ document_url: interactions.url, content_hash: sha256(interactions.body) }],
      statements: expect.arrayContaining([
        expect.objectContaining({
          kind: "default",
          tokens: 65_536,
          measurement: "per_interaction",
        }),
        expect.objectContaining({ kind: "maximum", tokens: 32_768, measurement: "per_hop" }),
      ]),
    },
    {
      claim: "long_decode_generate_content",
      evidence: [{ document_url: generate.url, content_hash: sha256(generate.body) }],
      statements: expect.arrayContaining([
        expect.objectContaining({ kind: "default", tokens: 32_768, measurement: "per_response" }),
        expect.objectContaining({
          kind: "maximum",
          tokens: 1_048_576,
          measurement: "shared_context",
        }),
      ]),
    },
  ]);
});
