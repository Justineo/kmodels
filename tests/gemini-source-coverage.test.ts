import { readFile } from "node:fs/promises";
import { expect, it } from "vite-plus/test";
import { parseSource } from "../src/catalog/adapters.ts";
import { retainSourceFacts } from "../src/catalog/collector.ts";
import { manifests, type ProviderManifest, type SourceManifest } from "../src/catalog/manifests.ts";
import { baseModel } from "../src/catalog/model.ts";
import { geminiInferenceFixtures } from "./gemini-inference-fixture.ts";
import { geminiGroundingOperation } from "../src/catalog/gemini-grounding-allowances.ts";

function configuration() {
  const manifest: ProviderManifest | undefined = manifests.find((m) => m.provider.id === "gemini");
  const catalog: SourceManifest | undefined = manifest?.sources.find(
    (s) => s.id === "gemini-models",
  );
  const pricing: SourceManifest | undefined = manifest?.sources.find(
    (s) => s.id === "gemini-pricing",
  );
  const api: SourceManifest | undefined = manifest?.sources.find((s) => s.id === "gemini-api");
  if (!manifest || !catalog || !pricing || !api) throw new Error("Missing Gemini sources");
  return { manifest, catalog, pricing, api };
}
const { manifest, catalog, pricing, api } = configuration();
const provider = { ...manifest.provider, source_ids: manifest.sources.map((s) => s.id) };
const at = "2026-11-15T00:00:00.000Z";
const fixture = (name: string, extension = "md") =>
  readFile(new URL(`./fixtures/gemini/${name}.${extension}`, import.meta.url), "utf8");

it("uses method observations positively without inventing absent streaming or Batch negatives", () => {
  const parse = (methods: string[]) =>
    parseSource({
      provider,
      source: api,
      observedAt: at,
      body: JSON.stringify({
        models: [
          { name: "models/gemini-4-hydrogen", version: "001", supportedGenerationMethods: methods },
        ],
      }),
    }).models[0];
  expect(parse(["generateContent", "countTokens"])?.capabilities).toMatchObject({
    streaming: "unknown",
    batch: "unknown",
  });
  expect(parse(["streamGenerateContent", "futureMethod"])?.capabilities).toMatchObject({
    streaming: true,
    batch: "unknown",
  });
  expect(parse(["bidiGenerateContent"])?.capabilities).toMatchObject({
    streaming: true,
    batch: "unknown",
  });
  expect(parse(["batchGenerateContent"])?.capabilities).toMatchObject({
    streaming: "unknown",
    batch: true,
  });
});

it("binds anchored Interactions tables to the declared beta POST outside examples", async () => {
  const { catalog: bundle } = await geminiInferenceFixtures();
  const liveId = "gemini-3.8-live";
  const liveRow = "|Gemini 3.8 Live|Model (Live Interactions)|`" + liveId + "`|\n";
  const ids = [
    "gemini-4-argon",
    "gemini-2.5-flash",
    "gemini-2.5-pro",
    "gemini-2.5-flash-lite",
    "gemini-3.5-flash",
  ];
  const header = "> ## AI Agent Context\n> https://aistudio.google.com/llms.txt\n";
  const overview =
    header +
    "## Supported models & agents {#supported-models-agents}\n\n|Model Name|Type|Model ID|\n|---|---|---|\n" +
    ids.map((id) => "|Model|Model|`" + id + "`|\n").join("") +
    liveRow;
  const post = "`POST` `https://generativelanguage.googleapis.com/v1beta/interactions`";
  const parse = (intro: string, table = overview) =>
    parseSource({
      provider,
      source: catalog,
      observedAt: at,
      body: JSON.stringify({
        ...bundle,
        documents: bundle.documents.map((d) =>
          d.url.endsWith("interactions-overview")
            ? { ...d, body: table }
            : d.url.endsWith("interactions-api")
              ? { ...d, body: header + "# Creating an interaction\n" + intro }
              : d,
        ),
      }),
    }).models;
  const models = parse(post);
  expect(models.find((m) => m.model_id === liveId)?.tasks).toContain("speech_to_speech");
  expect(
    models
      .filter((m) => m.api_endpoints?.some((e) => e.name === "interactions.create"))
      .map((m) => m.model_id)
      .sort(),
  ).toEqual(ids.toSorted());
  for (const invalid of [
    post.replace("v1beta", "v1"),
    "~~~\n" + post + "\n~~~",
    "## Examples\n" + post,
    post + "\n" + post,
  ])
    expect(() => parse(invalid)).toThrow(/create endpoint/);
  expect(() => parse(post, overview.replace("Supported", "Unsupported"))).toThrow(
    /supported-model table/,
  );
  expect(() => parse(post, overview.replace("Live Interactions", "Other API"))).toThrow(
    /supported-model row/,
  );
  expect(() => parse(post, overview + liveRow)).toThrow(/supported-model row/);
  expect(() => parse(post, overview.replace("|Model|Model|`gemini-4-argon`|\n", ""))).toThrow(
    /supported-model count/,
  );
  expect(() => parse(post, overview.replace(liveId, "unknown-live-id"))).toThrow(
    /references unknown model: unknown-live-id/,
  );
});

it("does not restore withdrawn Interactions membership from an unavailable account inventory", () => {
  const id = "gemini-4-argon";
  const current = baseModel({
    providerId: "gemini",
    id,
    name: id,
    sourceId: catalog.id,
    observedAt: at,
  });
  const interaction = { name: "interactions.create", path: "/v1beta/interactions" };
  const generate = { name: "generateContent", path: `/v1beta/models/${id}:generateContent` };
  const old = {
    ...current,
    source_refs: [catalog.id, api.id],
    api_endpoints: [interaction, generate],
    capabilities: { ...current.capabilities, streaming: true },
  };
  const fallback = retainSourceFacts([current], [old], api).models[0];
  expect(fallback?.api_endpoints).toEqual([generate]);
  expect(fallback?.capabilities.streaming).toBe("unknown");
  const stream = {
    name: "streamGenerateContent",
    path: `/v1beta/models/${id}:streamGenerateContent`,
  };
  const active = retainSourceFacts(
    [{ ...current, api_endpoints: [interaction] }],
    [{ ...old, api_endpoints: [stream] }],
    api,
  ).models[0];
  expect(active?.api_endpoints).toEqual(expect.arrayContaining([stream, interaction]));
  expect(active?.capabilities.streaming).toBe(true);
});

it("takes Interactions streaming only from agreeing typed request declarations", async () => {
  const fixtures = await geminiInferenceFixtures();
  const body = await fixture("interactions-streaming");
  const parse = (body: string) =>
    parseSource({
      provider,
      source: catalog,
      observedAt: at,
      body: JSON.stringify({
        ...fixtures.catalog,
        documents: [
          ...fixtures.catalog.documents.filter((d) => !d.url.includes("create-interaction")),
          {
            url: "https://aistudio.google.com/api-reference/interactions-api/create-interaction",
            body,
          },
        ],
      }),
    }).models;
  const positive = parse(body);
  expect(positive.find((m) => m.model_id === "gemini-4-argon")?.capabilities.streaming).toBe(true);
  const baseline = parse(
    body.replaceAll(
      "Input only. Whether the interaction will be streamed.",
      "Output only. Whether the interaction was streamed.",
    ),
  );
  expect(
    positive
      .filter((m) => !m.api_endpoints?.some((e) => e.path === "/v1beta/interactions"))
      .map((m) => [m.model_id, m.capabilities.streaming]),
  ).toEqual(
    baseline
      .filter((m) => !m.api_endpoints?.some((e) => e.path === "/v1beta/interactions"))
      .map((m) => [m.model_id, m.capabilities.streaming]),
  );
  for (const changed of [
    body.replace("**stream**: `boolean`", "**stream**: `integer`"),
    body.replaceAll(
      "Input only. Whether the interaction will be streamed.",
      "Output only. Whether the interaction was streamed.",
    ),
    body.replace("## Request Body", "## Response Body"),
  ])
    expect(
      parse(changed).find((m) => m.model_id === "gemini-4-argon")?.capabilities.streaming,
    ).toBe("unknown");
});

it("takes Interactions cache scope from its Limitations section, not the Gemini 4 intro", async () => {
  const { catalog: bundle } = await geminiInferenceFixtures();
  const studio = "https://aistudio.google.com/docs";
  const modelUrl = studio + "/models/gemini-3.8-flash";
  const card = (await fixture("unified-context", "txt"))
    .replace("Unified context probe", "Gemini 3.8 Flash")
    .replace("limit-probe", "gemini-3.8-flash");
  bundle.documents = bundle.documents.filter(({ url }) => !url.endsWith("/gemini-3.8-flash"));
  bundle.documents.push(
    { url: modelUrl, body: card },
    {
      url: studio + "/caching?generate-content=true",
      body: await fixture("scoped-cache-generate-model-ids", "txt"),
    },
  );
  const limitation =
    "* No explicit caches on Gemini 4 or the Interactions API: To create explicit cache objects with custom TTLs, use Gemini 3 or Gemini 2.5 models on `generateContent`.";
  const guide =
    (await fixture("scoped-cache-interactions-model-ids", "txt")).replace(
      /^  The Interactions API and all Gemini 4 models.*$/m,
      "  All Gemini 4 models support implicit caching only. For explicit caching on older models, see [Explicit caching](/docs/caching?generate-content=true#explicit-caching).",
    ) + `\n## Limitations  {% id="limitations" %}\n\n${limitation}\n`;
  const guideUrl = studio + "/caching";
  const claim = "interactions_cache_modes";
  const parse = (body: string) => {
    const findings: string[] = [];
    const { models } = parseSource({
      provider,
      source: catalog,
      observedAt: at,
      body: JSON.stringify({
        ...bundle,
        documents: [...bundle.documents, { url: guideUrl, body }],
      }),
      onContractFinding: (finding) => findings.push(...finding.diagnostics.map(({ path }) => path)),
    });
    const groups = models.find(
      ({ model_id }) => model_id === "gemini-3.8-flash",
    )?.capability_details;
    return {
      findings,
      interactions: groups?.find((g) => g.claim === claim),
      generate: groups?.find((g) => g.claim === "generate_content_cache_modes"),
    };
  };
  const reviewed = parse(guide);
  expect(reviewed.findings).not.toContain("/capability_details/" + claim);
  expect(reviewed.interactions?.statements).toEqual([
    expect.objectContaining({
      kind: "prompt_cache",
      mode: "implicit",
      applicability: { interface: "Gemini Interactions API", endpoint: "/v1beta/interactions" },
    }),
  ]);
  expect(reviewed.interactions?.evidence).toContainEqual(
    expect.objectContaining({
      document_url: guideUrl,
      excerpt: expect.stringContaining(limitation),
    }),
  );
  expect(reviewed.generate).toBeDefined();
  for (const changed of [
    guide.replace(limitation, ""),
    guide.replace("## Limitations", "## Best practices"),
    guide.replace(limitation, limitation + "\n" + limitation),
  ]) {
    const unproven = parse(changed);
    expect(unproven.findings).toContain("/capability_details/" + claim);
    expect(unproven.interactions).toBeUndefined();
    expect(unproven.generate).toEqual(reviewed.generate);
  }
});

it("normalizes native Contributor line wraps and footnoted grounding prices with their owned programs", async () => {
  const body = await fixture("pricing-current-programs", "txt");
  const catalogModels = ["gemini-4-argon", "gemini-4-hydrogen", "gemini-3-flash-preview"].map(
    (id) => ({
      ...baseModel({ providerId: "gemini", id, name: id, sourceId: catalog.id, observedAt: at }),
      tasks: ["text_generation" as const],
    }),
  );
  const parse = (body: string) =>
    parseSource({
      provider,
      source: pricing,
      observedAt: at,
      catalogModels,
      body: JSON.stringify({ index: { url: pricing.url, body }, documents: [] }),
    });
  const result = parse(body);
  for (const [id, price] of [
    ["gemini-4-argon", "1.00"],
    ["gemini-4-hydrogen", "0.75"],
  ])
    expect(result.models.find((m) => m.model_id === id)?.price_facts).toEqual(
      expect.arrayContaining([
        expect.objectContaining({
          meter: "input_text",
          price,
          conditions: expect.objectContaining({ account_eligibility: "paid_tier_contributor" }),
        }),
      ]),
    );
  expect(
    result.models
      .flatMap((m) => m.raw_price_facts)
      .filter((r) => r.reason === "unsupported_structure"),
  ).toEqual([]);
  expect(
    result.commercial_facts
      ?.filter((f) => f.resource_key === "google-search")
      .flatMap((f) => f.price_facts),
  ).toEqual(
    expect.arrayContaining([
      expect.objectContaining({ price: "14", unit: "thousand_search_units" }),
    ]),
  );
  const changed = parse(body.replaceAll(/invite-only\s+basis/g, "unreviewed access basis"));
  expect(
    changed.models
      .find((m) => m.model_id === "gemini-4-hydrogen")
      ?.raw_price_facts.some((r) => r.conditions.account_eligibility === "paid_tier_contributor"),
  ).toBe(true);
  expect(
    changed.models
      .find((m) => m.model_id === "gemini-4-hydrogen")
      ?.price_facts.some((r) => r.conditions.account_eligibility === "paid_tier_contributor"),
  ).toBe(false);
});

it("accepts only an explicit grounding footnote suffix", () => {
  expect(geminiGroundingOperation("Grounding with Google Search ***")).toBe("google_search");
  expect(geminiGroundingOperation("Grounding with Google Web and Image Search **")).toBe(
    "google_search",
  );
  expect(geminiGroundingOperation("Grounding with Google Maps *")).toBe("google_maps");
  for (const label of [
    "Grounding with Google Search experimental",
    "Example: Grounding with Google Search *",
    "Grounding with Google Search * additional fee",
  ])
    expect(geminiGroundingOperation(label)).toBeUndefined();
});

it("binds pricing inputs to the owned AI Studio usage and response-file declarations", async () => {
  const [index, discovery, interactions, batch, embeddings] = await Promise.all([
    fixture("pricing", "html"),
    fixture("discovery", "json"),
    fixture("interactions-usage-resource"),
    fixture("batch-file-resource"),
    fixture("embedding-batch-file-resource"),
  ]);
  const parse = (usage: string, embeddingBatch: string) =>
    parseSource({
      provider,
      source: pricing,
      observedAt: at,
      catalogModels: [
        {
          ...baseModel({
            providerId: "gemini",
            id: "gemini-test-preview",
            name: "Gemini Test",
            sourceId: catalog.id,
            observedAt: at,
          }),
          tasks: ["text_generation"],
        },
      ],
      body: JSON.stringify({
        index: { url: pricing.url, body: index },
        documents: [
          {
            url: "https://generativelanguage.googleapis.com/$discovery/rest?version=v1beta",
            body: discovery,
          },
          { url: "https://ai.google.dev/api/interactions-api", body: usage },
          { url: "https://ai.google.dev/api/batch-api", body: batch },
          { url: "https://ai.google.dev/api/embeddings", body: embeddingBatch },
        ],
      }),
    });
  const reviewed = parse(interactions, embeddings);
  const inputs = reviewed.pricing_inputs ?? [];
  const interactionInputs = inputs.filter(({ key }) => key.startsWith("interaction."));
  expect(interactionInputs).toHaveLength(21);
  expect(interactionInputs).toEqual(
    expect.arrayContaining([
      expect.objectContaining({
        key: "interaction.prompt.total",
        locator: { kind: "json_pointer", value: "/usage/total_input_tokens" },
        availability: "terminal_only",
      }),
      expect.objectContaining({
        key: "interaction.prompt.audio",
        locator: {
          kind: "provider_field",
          value: "Interaction.usage.input_tokens_by_modality[modality=audio].tokens",
        },
        availability: "terminal_only",
      }),
      expect.objectContaining({
        key: "interaction.grounding.google_search",
        locator: {
          kind: "provider_field",
          value: "Interaction.usage.grounding_tool_count[type=google_search].count",
        },
        availability: "terminal_only",
      }),
    ]),
  );
  const fileInputs = (inputs: NonNullable<typeof reviewed.pricing_inputs>) =>
    inputs.filter(({ locator }) => locator.value.includes("responsesFile JSONL"));
  expect(fileInputs(inputs).map(({ locator }) => locator.value)).toEqual(
    expect.arrayContaining([
      "GenerateContentBatch.output.responsesFile JSONL[*].usageMetadata.promptTokenCount",
      "EmbedContentBatch.output.responsesFile JSONL[*].usageMetadata.promptTokenCount",
    ]),
  );

  // Sibling arrays still list audio, but cannot supply that selector for the input array.
  // A counter after response_format or a linked label with the wrong target is not evidence.
  const drifted = parse(
    interactions
      .replace(/^- `audio`:.*\n/m, "")
      .replace(/^\*\*total_input_tokens\*\*:.*\n/m, "")
      .replace(/^(\*\*response_format\*\*:.*)$/m, "$1\n\n**total_input_tokens**: `integer`")
      .replace("**count**: `integer`", "**count**: `string`"),
    embeddings.replace("#Resource:EmbedContentResponse)", "#Resource:ContentEmbedding)"),
  );
  const remaining = drifted.pricing_inputs ?? [];
  expect(remaining.filter(({ key }) => key.startsWith("interaction."))).toEqual(
    interactionInputs.filter(
      ({ key }) =>
        key !== "interaction.prompt.audio" &&
        key !== "interaction.prompt.total" &&
        !key.startsWith("interaction.grounding."),
    ),
  );
  expect(fileInputs(remaining)).toEqual(
    fileInputs(inputs).filter(({ key }) => key.startsWith("generate.")),
  );
  expect(remaining.filter(({ locator }) => locator.value.includes("inlinedResponses"))).toEqual(
    inputs.filter(({ locator }) => locator.value.includes("inlinedResponses")),
  );
  expect(
    drifted.models.map(({ price_facts, raw_price_facts }) => [price_facts, raw_price_facts]),
  ).toEqual(
    reviewed.models.map(({ price_facts, raw_price_facts }) => [price_facts, raw_price_facts]),
  );
});
