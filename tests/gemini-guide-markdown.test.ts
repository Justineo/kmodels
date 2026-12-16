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

function parse(bundle: LinkedBundle) {
  const manifest = manifests.find(({ provider }) => provider.id === "gemini");
  const source = manifest?.sources.find(({ id }) => id === "gemini-models");
  if (!manifest || !source) throw new Error("Missing Gemini catalog source");
  return parseSource({
    provider: { ...manifest.provider, source_ids: manifest.sources.map(({ id }) => id) },
    source,
    body: JSON.stringify(bundle),
    observedAt: "2026-12-16T19:01:57.301Z",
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

it("binds the wrapped cache declaration and the Interactions Limitations to their own APIs", async () => {
  const bundle = await catalog();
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
  bundle.documents.push(guide("caching", interactions), guide(`caching${query}`, generate));
  const models = parse(bundle);
  const modes = (id: string, claim: string) =>
    models
      .find(({ model_id }) => model_id === id)
      ?.capability_details?.find((group) => group.claim === claim)
      ?.statements.map((statement) => (statement.kind === "prompt_cache" ? statement.mode : ""));
  expect(modes(flash, "interactions_cache_modes")).toEqual(["implicit"]);
  expect(modes(flash, "generate_content_cache_modes")).toEqual(["implicit", "explicit"]);
  expect(modes(carbon, "generate_content_cache_modes")).toEqual(["implicit"]);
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
