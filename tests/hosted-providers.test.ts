import { describe, expect, it, vi } from "vite-plus/test";
import { readFile } from "node:fs/promises";
import { gunzipSync } from "node:zlib";
import { linkedBundleSchema } from "../src/catalog/bundle.ts";
import { togetherCatalogIds, togetherPriceCardTargets } from "../src/catalog/together.ts";
import { projectCatalogPair } from "../src/catalog/projections.ts";
import { compressedAsset } from "../src/catalog/asset-pack.ts";
import { websiteDetailChunkSchema } from "../src/catalog/website-schema.ts";
import { websitePublication } from "../src/catalog/website-data.ts";
import { parseWebsiteCatalog } from "../src/catalog/website-runtime.ts";
import {
  sourcePricingReconciliation,
  type PricingReconciliationItem,
} from "../src/catalog/pricing-reconciliation.ts";
import { catalogRepairCandidates } from "../src/catalog/catalog-repair.ts";
import { queryWebsiteInferencePrice } from "../src/catalog/inference-price-presentation.ts";
import { restoreWebsiteInferenceDetail } from "./website-inference-detail.ts";
import { parseSource } from "../src/catalog/adapters.ts";
import { collectProvider } from "../src/catalog/collector.ts";
import { fetchSource, linkedDocumentUrls } from "../src/catalog/fetch.ts";
import { compileInferencePriceMapping } from "../src/catalog/inference-pricing-compilation.ts";
import { sha256 } from "../src/catalog/io.ts";
import { manifests, type ProviderManifest } from "../src/catalog/manifests.ts";
import { priceDataExport } from "../src/catalog/pricing-lookup-export.ts";
import { prepareCatalogPair } from "../src/catalog/pricing-publication.ts";
import { togetherNextLibraryPage } from "../src/catalog/together-metadata.ts";
import { fireworksConsoleModes } from "../src/catalog/fireworks-console.ts";
import { nextFlightRecords } from "../src/catalog/next-flight.ts";
import { createInferencePriceLookup } from "../src/pricing/inference.ts";
import {
  chatId,
  chatSlug,
  consoleFlightFrame,
  consoleLoginRecord,
  consoleMode,
  consoleProfile,
  decisionId,
  embeddingAlias,
  embeddingId,
  fireworksBundle,
  fireworksDocs,
  fireworksRoot,
  flexRouterId,
  index,
  rerankerAlias,
  rerankerId,
  routerId,
} from "./fireworks-fixture.ts";

vi.mock("../src/catalog/fetch.ts", async (importOriginal) => ({
  ...(await importOriginal<typeof import("../src/catalog/fetch.ts")>()),
  fetchSource: vi.fn(),
}));

const observedAt = "2026-10-20T00:00:00.000Z";

function providerManifest(id: string): ProviderManifest {
  const manifest = manifests.find(({ provider }) => provider.id === id);
  if (manifest === undefined) throw new Error(`Missing provider ${id}`);
  return manifest;
}

function parse(id: string, body: string) {
  const manifest = providerManifest(id);
  const source = manifest.sources[0];
  if (source === undefined) throw new Error(`Missing source for ${id}`);
  return parseSource({
    provider: { ...manifest.provider, source_ids: [source.id] },
    source,
    body,
    observedAt,
  });
}

const togetherCatalog = [
  "## Chat models",
  "| Model name | API model string | Context length | Input pricing (per 1M tokens) | Cached input pricing (per 1M tokens) | Output pricing (per 1M tokens) | Function calling |",
  "| - | - | - | - | - | - | - |",
  "| Vision Chat | Example/Vision-Chat | 4096 | $1 | $0.2 | $3 | Yes |",
  "| Text Chat | Example/Text-Chat | - | Free | - | $2 | - |",
  "## US-only inference",
  "| Model | Input | Cached input | Output |",
  "| - | - | - | - |",
  "| Vision Chat (US-only) | $1.25 | $0.25 | $3.75 |",
  "## Vision models",
  "| Model name | API model string | Context length | Input pricing (per 1M tokens) | Output pricing (per 1M tokens) |",
  "| - | - | - | - | - |",
  "| Vision Chat | Example/Vision-Chat | 4096 | $1 | $3 |",
  "## Image models",
  "| Model name | Model string for API | Unit | Price |",
  "| - | - | - | - |",
  "| Example Image | Example/Image | image | $0.03+ |",
  "## Video models",
  "| Model name | Model string for API | Price per video | Resolution / duration |",
  "| - | - | - | - |",
  "| Example Video | Example/Video | $0.20 | 720p / 5s |",
  "## Audio models",
  "| Model name | Model string for API | Modality | Pricing |",
  "| - | - | - | - |",
  "| Example Audio | Example/ASR | Speech-to-Text | $0.01 per audio min |",
  "## Embedding models",
  "There are currently no embedding models offered via serverless.",
  "## Rerank models",
  "There are currently no rerank models offered via serverless.",
  "## Moderation models",
  "There are currently no moderation models offered via serverless.",
].join("\n");

function togetherBundle(body = togetherCatalog, standardBatch = false) {
  const docs = "https://docs.together.ai/docs";
  return JSON.stringify({
    index: { url: `${docs}/serverless/models.md`, body },
    documents: [
      {
        url: `${docs}/deprecations.md`,
        body: [
          "## Active model redirects",
          "| Original model | Redirects to |",
          "| - | - |",
          "| `Example/Old-Chat` | `Example/Text-Chat` |",
          "## Scheduled deprecations",
          "| Removal date | Model | Recommended replacement |",
          "| - | - | - |",
          "| 2026-10-28 | `Example/Text-Chat` | `Example/Vision-Chat` |",
          "## Deprecation history",
          "### Inference",
          "| Removal date | Model |",
          "| - | - |",
          "| 2026-10-01 | `Example/Image` |",
          "### Fine-tuning",
          "| Removal date | Model |",
          "| - | - |",
          "| 2026-10-01 | `Example/Vision-Chat` |",
        ].join("\n"),
      },
      {
        url: `${docs}/inference/batch/overview.md`,
        body: [
          "## Supported models",
          "Audio models like `Example/ASR` run through `/v1/audio/transcriptions` and `/v1/audio/translations`.",
          "### Discounted models",
          "Selected serverless models run at 50% off batch rates:",
          "| Model ID |",
          "| - |",
          "| `Example/ASR` |",
          ...(standardBatch
            ? [
                "Most [serverless models](https://docs.together.ai/docs/serverless/models.md) support batch processing through the `/v1/chat/completions` endpoint.",
                "Models not listed run at standard rates.",
              ]
            : []),
        ].join("\n"),
      },
      {
        url: `${docs}/inference/messages-api.md`,
        body: "## Supported models\n| API model string | Serverless inference |\n| - | - |\n| `Example/Vision-Chat` | ✓ |\n| `Example/Text-Chat` | - |",
      },
    ],
  });
}

function payload(body: string) {
  return {
    body,
    contentHash: sha256(body),
    etag: undefined,
    lastModified: undefined,
    dependencies: [],
  };
}

describe("Together AI Serverless", () => {
  it("isolates media estimates and sends changed quote formats to repair", () => {
    const manifest = providerManifest("together");
    const source = manifest.sources[0];
    if (!source) throw Error("Missing source");
    const findings: PricingReconciliationItem[] = [];
    const { models } = parseSource({
      provider: { ...manifest.provider, source_ids: [source.id] },
      source,
      observedAt,
      body: togetherBundle(
        togetherCatalog
          .replace("Example/Image", "Example/Active")
          .replace("$0.03+", "\\$0.134 at 1K or 2K")
          .replace("$0.20", "$0.20 per frame"),
      ),
      onPricingReconciliation: (item) => findings.push(item),
    });
    const image = models.find((m) => m.model_id === "Example/Active");
    expect(image?.price_facts).toEqual([]);
    expect(image?.raw_price_facts[0]).toMatchObject({
      term_key: "image_generation:estimate",
      raw: { amount: "0.134", unit: "image", label: "1K or 2K" },
    });
    expect(
      catalogRepairCandidates({
        schema_version: 2,
        generated_at: observedAt,
        providers: [
          {
            provider_id: "together",
            signals: [],
            attempt: {
              outcome: "accepted",
              sources: [
                {
                  source_id: source.id,
                  outcome: "unchanged",
                  content_changed: false,
                  pricing_reconciliation: sourcePricingReconciliation(models, findings, true),
                },
              ],
            },
          },
        ],
      }),
    ).toContainEqual(
      expect.objectContaining({
        trigger: "source_pricing_structure",
        message: expect.stringContaining("Example/Video"),
        reconciliation_reasons: expect.objectContaining({ public_price_label_unsupported: 1 }),
      }),
    );
  });
  it("keeps listed models and prices when the catalog omits the three legacy sections", async () => {
    const body = await readFile(
      new URL("./fixtures/together/serverless-models-excerpt.txt", import.meta.url),
      "utf8",
    );
    const { models } = parse("together", togetherBundle(body));
    const ids = new Set([
      "deepseek-ai/DeepSeek-V4.1-Flash",
      "black-forest-labs/FLUX.1-kontext-max",
      "moonshotai/Kimi-K3",
      "alibaba/happyhorse-1.0-i2v",
      "canopylabs/orpheus-3b-0.1-ft",
    ]);
    expect(togetherCatalogIds(body)).toEqual(ids);
    expect(new Set(models.map(({ model_id }) => model_id))).toEqual(ids);
    const image = models.find((m) => m.tasks.includes("image_generation"));
    expect(image?.price_facts).toMatchObject([
      { meter: "image_generation", price: "0.08", unit: "step_adjusted_megapixel" },
    ]);
    expect(image?.raw_price_facts).toEqual([]);
    const qualified = parse("together", togetherBundle(body.replace("$0.08", "$0.07 at 50 steps")));
    expect(qualified.models.find((m) => m.uid === image?.uid)?.price_facts).toMatchObject([
      { price: "0.07", raw_price: "\\$0.07 at 50 steps", unit: "step_adjusted_megapixel" },
    ]);
    for (const changed of [
      body.replace("above the default", "below the default"),
      body.replace("Steps ÷ Default Steps", "Default Steps ÷ Steps"),
      body.replace("$0.08", "$0.08+"),
    ]) {
      const other = parse("together", togetherBundle(changed)).models.find(
        (m) => m.uid === image?.uid,
      );
      expect(other?.price_facts).toEqual([]);
      expect(other?.raw_price_facts).toHaveLength(1);
    }
    const kimi = models.find(({ model_id }) => model_id === "moonshotai/Kimi-K3");
    expect(kimi?.price_facts).toEqual(
      expect.arrayContaining([
        expect.objectContaining({
          meter: "input_text",
          price: "3.00",
          conditions: { endpoint: "api.together.ai" },
        }),
        expect.objectContaining({
          meter: "input_text",
          price: "3.75",
          conditions: { endpoint: "us-api.together.ai" },
        }),
      ]),
    );
  });

  it("still admits a listed embedding model without inventing its prices", () => {
    const body = togetherCatalog.replace(
      "There are currently no embedding models offered via serverless.",
      "| Model name | API model string |\n| - | - |\n| Example Embedding | Example/Embedding |",
    );
    expect(parse("together", togetherBundle(body)).models).toContainEqual(
      expect.objectContaining({
        model_id: "Example/Embedding",
        tasks: ["embeddings"],
        api_endpoints: [{ name: "Embeddings", path: "/v1/embeddings" }],
        price_facts: [],
      }),
    );
  });

  it("rejects malformed or ambiguous optional tables and missing required tables", () => {
    for (const [from, to, error] of [
      ["## Image models", "## Images", /omitted Image models/],
      [
        "## Embedding models",
        "## Embedding models\n## Embedding models",
        /omitted Embedding models/,
      ],
      [
        "There are currently no embedding models offered via serverless.",
        "Unrecognized",
        /Expected a Markdown table/,
      ],
    ] as const) {
      expect(() => parse("together", togetherBundle(togetherCatalog.replace(from, to)))).toThrow(
        error,
      );
    }
  });

  it("keeps the Batch default-rate rule independent of discounts, model access and media estimates", () => {
    const current = parse("together", togetherBundle(togetherCatalog, true));
    const chat = current.models.find(({ model_id }) => model_id === "Example/Vision-Chat");
    expect(
      chat?.price_facts.filter(({ conditions }) => conditions.operation === "batch"),
    ).toHaveLength(6);
    expect(chat?.capabilities.batch).toBe("unknown");
    for (const changed of [
      togetherBundle(togetherCatalog, true).replace(
        "Models not listed run at standard rates.",
        "Models not listed require a quote.",
      ),
      togetherBundle(togetherCatalog, true).replace(
        "support batch processing through the",
        "support interactive processing through the",
      ),
    ]) {
      const parsed = parse("together", changed);
      expect(
        parsed.models
          .find(({ model_id }) => model_id === "Example/Vision-Chat")
          ?.price_facts.some(({ conditions }) => conditions.operation === "batch"),
      ).toBe(false);
      expect(
        parsed.models.find(({ model_id }) => model_id === "Example/ASR")?.price_facts,
      ).toContainEqual(
        expect.objectContaining({ price: "0.005", conditions: { operation: "batch" } }),
      );
    }
    expect(
      current.models.find(({ model_id }) => model_id === "Example/Video")?.price_facts,
    ).toEqual([]);
  });
  async function cacheBundle() {
    const body = togetherCatalog.replace(
      "| Text Chat | Example/Text-Chat | - | Free | - | $2 | - |",
      "| Ripple | ricursive-ai/Ripple-65B-Preview | 131072 | $0.20 | - | $0.60 | Yes |",
    );
    const bundle = linkedBundleSchema.parse(JSON.parse(togetherBundle(body)));
    bundle.documents.push(
      {
        url: "https://www.together.ai/models",
        body: await readFile(
          new URL("./fixtures/together/cache-library.html", import.meta.url),
          "utf8",
        ),
      },
      {
        url: "https://www.together.ai/models/ripple-65b-preview",
        body: await readFile(
          new URL("./fixtures/together/cache-card.html", import.meta.url),
          "utf8",
        ),
      },
    );
    return bundle;
  }

  it("binds a US-only directory row to one named Serverless chat card and keeps endpoint tariffs separate", async () => {
    const bundle = await cacheBundle();
    const id = "ricursive-ai/Ripple-65B-Preview";
    bundle.index.body = bundle.index.body
      .replace(/^\| Ripple \|.*\n/mu, "")
      .replace(
        "## Vision models",
        "| Ripple (US-only) | $0.25 | $0.025 | $0.75 |\n## Vision models",
      );
    const lifecycle = bundle.documents.find(({ url }) => url.endsWith("/deprecations.md"));
    const library = bundle.documents.find(({ url }) => url === "https://www.together.ai/models");
    if (!lifecycle || !library) throw new Error("Missing Together fixture");
    lifecycle.body = lifecycle.body.replace(
      "2026-10-28 | `Example/Text-Chat`",
      `2026-10-28 | \`${id}\``,
    );
    const read = () =>
      parse("together", JSON.stringify(bundle)).models.find((model) => model.model_id === id);
    const model = read();
    expect(model).toMatchObject({
      status: "deprecated",
      replacement_model_ids: ["Example/Vision-Chat"],
      limits: {},
    });
    expect(
      model?.price_facts.map(({ meter, price, conditions }) => [meter, price, conditions.endpoint]),
    ).toEqual([
      ["input_text", "0.25", "us-api.together.ai"],
      ["cache_read_text", "0.025", "us-api.together.ai"],
      ["output_text", "0.75", "us-api.together.ai"],
      ["input_text", "0.20", "api.together.ai"],
      ["cache_read_text", "0.02", "api.together.ai"],
      ["output_text", "0.60", "api.together.ai"],
    ]);
    bundle.documents = bundle.documents.filter(
      ({ url }) => !url.endsWith("/models/ripple-65b-preview"),
    );
    expect(read()?.price_facts.map(({ conditions }) => conditions.endpoint)).toEqual(
      Array(3).fill("us-api.together.ai"),
    );
    const original = library.body;
    for (const wrong of [
      original.replace("Serverless", "Dedicated"),
      original.replace(">Chat<", ">Embeddings<"),
      original.replace(">Ripple<", ">Other<"),
      original.replace("</main>", original.replace(id, "Example/Different") + "</main>"),
    ]) {
      library.body = wrong;
      expect(read).toThrow(/did not match a unique Serverless chat model/);
    }
  });

  it("collects exact model-card cache prices and excludes cached tokens from ordinary input", async () => {
    const bundle = await cacheBundle();
    expect([...togetherPriceCardTargets(bundle.index.body).ids]).toEqual([
      "ricursive-ai/Ripple-65B-Preview",
    ]);
    const parsed = parse("together", JSON.stringify(bundle));
    const ripple = parsed.models.find(
      ({ model_id }) => model_id === "ricursive-ai/Ripple-65B-Preview",
    );
    expect(ripple).toMatchObject({
      capabilities: { prompt_cache: true },
      price_facts: expect.arrayContaining([
        expect.objectContaining({
          meter: "input_text",
          price: "0.20",
          charge_binding: expect.objectContaining({
            signal: { namespace: "kmodels", value: "uncached_input_tokens" },
          }),
        }),
        expect.objectContaining({
          meter: "cache_read_text",
          price: "0.02",
          charge_binding: expect.objectContaining({
            signal: { namespace: "kmodels", value: "cached_input_tokens" },
          }),
        }),
      ]),
    });
    const manifest = providerManifest("together");
    if (manifest.notConfiguredReason !== undefined) throw new Error("Together is not configured");
    const source = manifest.sources[0];
    if (!source) throw new Error("Missing source");
    vi.mocked(fetchSource).mockResolvedValue(payload(JSON.stringify(bundle)));
    const result = await collectProvider(
      { ...manifest, sources: [source] },
      undefined,
      { sources: {} },
      observedAt,
    );
    const pricing = result.pricing;
    if (!pricing) throw new Error(JSON.stringify(result.attempt));
    const candidate = compileInferencePriceMapping(
      prepareCatalogPair(
        {
          catalog_version: "1".repeat(64),
          generated_at: observedAt,
          providers: [result.provider],
          models: result.models,
          sources: result.sources,
          coverage: [result.coverage],
          warnings: result.warnings,
        },
        {
          provider_vocabularies: [pricing.vocabulary],
          provider_snapshots: [pricing.snapshot],
          model_dispositions: pricing.model_dispositions,
          books: pricing.books,
        },
      ),
      result.inferencePriceSources ?? [],
    );
    const lookup = createInferencePriceLookup(
      priceDataExport(candidate.catalog, candidate.pricing),
      candidate.inference?.mapping,
    );
    const answer = lookup({ provider_id: "together", model_id: "ricursive-ai/Ripple-65B-Preview" });
    expect(answer.status).toBe("matched");
    expect(
      answer.candidates
        .flatMap(({ offer }) => offer.terms)
        .flatMap((term) =>
          term.kind === "rate" && term.meter.value === "cache_read_text"
            ? term.variants.map(({ price }) => price.value)
            : [],
        ),
    ).toEqual([{ numerator: "1", denominator: "50000000" }]);
    const projection = await projectCatalogPair(candidate);
    const detail = projection.ui.manifest.assets
      .filter(({ file_name }) => file_name.includes("/details/"))
      .flatMap((asset) =>
        websiteDetailChunkSchema
          .parse(
            JSON.parse(gunzipSync(compressedAsset(projection.ui.pack, asset)).toString("utf8")),
          )
          .details.map(restoreWebsiteInferenceDetail),
      )
      .find(({ model_ref }) => model_ref === "together/ricursive-ai/Ripple-65B-Preview");
    const price = detail?.inference_prices?.find(
      ({ model_id }) => model_id === "ricursive-ai/Ripple-65B-Preview",
    );
    if (!price) throw new Error("Missing cache price in website");
    expect(queryWebsiteInferencePrice(price, [], observedAt).status).toBe("matched");
  });

  it.each([
    "foreign ID",
    "dedicated only",
    "wrong endpoint",
    "unknown unit",
    "different base quote",
  ])("does not copy a cache quote with %s", async (scenario) => {
    const bundle = await cacheBundle();
    const card = bundle.documents.find(({ url }) => url.endsWith("ripple-65b-preview"));
    const library = bundle.documents.find(({ url }) => url === "https://www.together.ai/models");
    if (!card || !library) throw new Error("Missing card fixture");
    if (scenario === "foreign ID")
      card.body = card.body.replace(
        "data-copy-target>ricursive-ai/Ripple-65B-Preview",
        "data-copy-target>Example/Other",
      );
    if (scenario === "dedicated only")
      library.body = library.body.replace("Serverless", "Dedicated");
    if (scenario === "wrong endpoint")
      card.body = card.body.replace("api.together.ai", "us-api.together.ai");
    if (scenario === "unknown unit") card.body = card.body.replaceAll("1M", "1B");
    if (scenario === "different base quote") card.body = card.body.replace("$0.20", "$0.21");
    const model = parse("together", JSON.stringify(bundle)).models.find(
      ({ model_id }) => model_id === "ricursive-ai/Ripple-65B-Preview",
    );
    if (!model) throw new Error("Missing catalog model");
    expect(model.price_facts.some(({ meter }) => meter === "cache_read_text")).toBe(false);
    if (scenario === "different base quote")
      expect(model.raw_price_facts).toContainEqual(
        expect.objectContaining({
          reason: "unknown_applicability",
          raw: expect.objectContaining({ amount: "0.02", denomination: "USD" }),
        }),
      );
    expect(
      model.price_facts.find(({ meter }) => meter === "input_text")?.charge_binding?.signal.value,
    ).toBe("input_tokens");
  });

  it.each(["both serverless inference and", "only dedicated model inference;", "fenced claim"])(
    "qualifies compact protocol tables with %s evidence",
    (scope) => {
      const bundle = linkedBundleSchema.parse(JSON.parse(togetherBundle()));
      const guide = bundle.documents.find(({ url }) => url.endsWith("messages-api.md"));
      if (!guide) throw new Error("Missing protocol fixture");
      guide.body = [
        "## Supported models",
        ...(scope === "fenced claim"
          ? [
              "```text",
              "These models support the Messages API on both serverless inference and dedicated model inference:",
              "```",
            ]
          : [`These models support the Messages API on ${scope} dedicated model inference:`]),
        "| Model | API model string |",
        "| - | - |",
        "| Vision | `Example/Vision-Chat` |",
      ].join("\n");
      const model = parse("together", JSON.stringify(bundle)).models.find(
        ({ model_id }) => model_id === "Example/Vision-Chat",
      );
      if (!model) throw new Error("Missing model");
      expect(model.api_endpoints?.some(({ path }) => path === "/v1/messages")).toBe(
        scope === "both serverless inference and",
      );
      expect(model.price_facts.length).toBeGreaterThan(0);
    },
  );
  it("keeps exact public IDs, cache accounting, and endpoint-specific prices", () => {
    const result = parse("together", togetherBundle());
    expect(result.models).toHaveLength(5);
    const model = result.models.find(({ model_id }) => model_id === "Example/Vision-Chat");
    expect(model?.modalities).toEqual({ input: ["text", "image"], output: ["text"] });
    expect(model?.price_facts).toEqual(
      expect.arrayContaining([
        expect.objectContaining({
          price: "1",
          conditions: { endpoint: "api.together.ai" },
          charge_binding: expect.objectContaining({
            signal: { namespace: "kmodels", value: "uncached_input_tokens" },
          }),
        }),
        expect.objectContaining({
          price: "0.25",
          meter: "cache_read_text",
          conditions: { endpoint: "us-api.together.ai" },
        }),
      ]),
    );
    const video = result.models.find(({ model_id }) => model_id === "Example/Video");
    expect(video?.api_endpoints).toEqual([{ name: "Video generation", path: "/v2/videos" }]);
    expect(video?.raw_price_facts).toHaveLength(1);
    expect(video?.price_facts).toEqual([]);
    expect(() =>
      parse(
        "together",
        togetherBundle(togetherCatalog.replace("Vision Chat (US-only)", "Unbound (US-only)")),
      ),
    ).toThrow(/did not match/);
  });

  it("keeps Serverless lifecycle and batch terms scoped to their exact model and operation", () => {
    const { models, inference_prices } = parse("together", togetherBundle());
    const byId = new Map(models.map((model) => [model.model_id, model]));
    expect(byId.get("Example/Image")).toMatchObject({
      status: "retired",
      retired_at: "2026-10-01",
      price_facts: [],
      raw_price_facts: [],
    });
    expect(byId.get("Example/Image")?.api_endpoints).toBeUndefined();
    expect(inference_prices?.some(({ model_id }) => model_id === "Example/Image")).toBe(false);
    expect(byId.get("Example/Text-Chat")).toMatchObject({
      status: "deprecated",
      retired_at: "2026-10-28",
      replacement_model_ids: ["Example/Vision-Chat"],
      aliases: ["Example/Old-Chat"],
      api_endpoints: [{ path: "/v1/chat/completions" }],
    });
    expect(byId.get("Example/Vision-Chat")).toMatchObject({
      status: "active",
      api_endpoints: expect.arrayContaining([{ name: "Messages", path: "/v1/messages" }]),
    });
    expect(byId.get("Example/ASR")).toMatchObject({
      capabilities: { batch: true },
      api_endpoints: expect.arrayContaining([
        { name: "Translations", path: "/v1/audio/translations" },
      ]),
      price_facts: [
        { price: "0.01", unit: "minute", conditions: { operation: "standard" } },
        { price: "0.005", unit: "minute", conditions: { operation: "batch" }, derived: true },
      ],
    });
  });

  it("rejects a discounted transcription row without an unambiguous standard minute rate", () => {
    for (const price of [
      "$0.0035 per audio min (realtime only)",
      "$0.0015 per audio min (standard), $0.0035 per audio min (standard)",
      "$0.0015 per audio hour (standard), $0.0035 per audio min (realtime)",
    ]) {
      const body = togetherCatalog.replace("$0.01 per audio min", price);
      expect(() => parse("together", togetherBundle(body))).toThrow(
        /discounted audio model lacks a standard audio-minute rate/,
      );
    }
  });

  it("enriches exact public rows and compiles prices without admitting private inventory", async () => {
    vi.stubEnv("TOGETHER_API_KEY", "fixture");
    try {
      const api = JSON.stringify([
        { id: "Example/Text-Chat", type: "chat", context_length: 8192, license: "Apache-2.0" },
        { id: "Example/Vision-Chat", type: "chat", context_length: 2048 },
        { id: "Example/ASR", type: "transcribe", context_length: 1 },
        { id: "Example/Inventory-Only", type: "chat", context_length: 65536 },
      ]);
      const catalog = togetherCatalog.replace(
        "$0.01 per audio min |",
        [
          "\\$0.0015 per audio min (standard), \\$0.0035 per audio min (realtime) |",
          "| Realtime only | Example/Realtime | Speech-to-Text | \\$0.0045 per audio min (realtime only) |",
        ].join("\n"),
      );
      vi.mocked(fetchSource).mockImplementation(async ({ id }) =>
        payload(
          id === "together-api"
            ? api
            : togetherBundle(
                catalog.replace(
                  "## Video models",
                  "| Active | Example/Active | image | $0.03+ |\n## Video models",
                ),
                true,
              ),
        ),
      );
      const result = await collectProvider(
        providerManifest("together"),
        undefined,
        { sources: {} },
        observedAt,
      );
      expect(result.coverage.status).toBe("fresh");
      expect(
        result.models.find(({ model_id }) => model_id === "Example/Text-Chat")?.limits
          .context_tokens,
      ).toBe(8192);
      expect(
        result.models.find(({ model_id }) => model_id === "Example/Vision-Chat")?.limits
          .context_tokens,
      ).toBe(4096);
      expect(
        result.models.find(({ model_id }) => model_id === "Example/Text-Chat")?.model_card?.license,
      ).toBe("Apache-2.0");
      expect(result.models.find(({ model_id }) => model_id === "Example/ASR")?.limits).toEqual({});
      expect(result.models.some(({ model_id }) => model_id === "Example/Inventory-Only")).toBe(
        false,
      );
      const pricing = result.pricing;
      if (pricing === undefined) throw new Error(JSON.stringify(result.attempt.pricing));
      const candidate = prepareCatalogPair(
        {
          catalog_version: "1".repeat(64),
          generated_at: observedAt,
          providers: [result.provider],
          models: result.models,
          sources: result.sources,
          coverage: [result.coverage],
          warnings: result.warnings,
        },
        {
          provider_vocabularies: [pricing.vocabulary],
          provider_snapshots: [pricing.snapshot],
          model_dispositions: pricing.model_dispositions,
          books: pricing.books,
        },
      );
      const inference = compileInferencePriceMapping(
        candidate,
        result.inferencePriceSources ?? [],
      ).inference;
      expect(inference?.mapping.rules).toEqual(
        expect.arrayContaining([expect.objectContaining({ model_id: "Example/Vision-Chat" })]),
      );
      const lookup = createInferencePriceLookup(
        priceDataExport(candidate.catalog, candidate.pricing),
        inference?.mapping,
      );
      const whisper = { provider_id: "together", model_id: "Example/ASR" };
      const published = websitePublication(
        candidate.catalog,
        candidate.pricing.data,
        "1".repeat(64),
      );
      const rows = parseWebsiteCatalog(published.catalog, published.pricing).models;
      expect(rows.find((m) => m.model_id === "Example/Video")?.pricing.status).toMatchObject({
        label: "Est. $0.20/video",
        description: expect.stringContaining("720p / 5s"),
      });
      expect(rows.find((m) => m.model_id === "Example/Image")?.pricing.status?.label).toBe(
        "Unknown",
      );
      expect(rows.find((m) => m.model_id === "Example/Active")?.pricing.status?.label).toBe(
        "Est. $0.03+/image",
      );
      expect(lookup({ provider_id: "together", model_id: "Example/Video" }).status).not.toBe(
        "matched",
      );
      for (const execution_mode of ["request", "batch"] as const) {
        const selected = lookup({
          provider_id: "together",
          model_id: "Example/Vision-Chat",
          execution_mode,
          meter: { namespace: "kmodels", value: "input_text" },
          selectors: [
            {
              kind: "categorical",
              dimension: { namespace: "kmodels", value: "endpoint" },
              value: { namespace: "provider", provider_id: "together", value: "api.together.ai" },
            },
          ],
        });
        expect(selected.status).toBe("matched");
        expect(
          selected.candidates.flatMap(({ offer }) =>
            offer.terms.flatMap((term) =>
              term.kind === "rate" ? term.variants.map(({ price }) => price.value) : [],
            ),
          ),
        ).toEqual([{ numerator: "1", denominator: "1000000" }]);
        if (execution_mode === "batch") {
          const matchedIds = new Set(selected.candidates.map(({ offer }) => offer.id));
          expect(
            candidate.pricing.data.books
              .flatMap(({ offers }) => offers)
              .filter(({ id }) => matchedIds.has(id))
              .flatMap(({ terms }) => terms)
              .filter((term) => term.kind === "rate" && term.meter.value === "input_text")
              .flatMap((term) =>
                term.kind === "rate"
                  ? term.variants.map(({ charge_binding }) => charge_binding)
                  : [],
              ),
          ).toContainEqual(expect.objectContaining({ aggregation: "result_item" }));
        }
      }
      expect(
        lookup({ provider_id: "together", model_id: "Example/Video", execution_mode: "batch" })
          .reason,
      ).toBe("no_applicable_price");
      expect(lookup(whisper)).toMatchObject({
        execution_modes: ["batch", "realtime", "request"],
        requires_execution_mode_choice: true,
        missing_conditions: [{ namespace: "kmodels", value: "execution" }],
      });
      for (const [execution_mode, numerator, denominator] of [
        ["request", "1", "40000"],
        ["batch", "1", "80000"],
        ["realtime", "7", "120000"],
      ] as const) {
        const selected = lookup({ ...whisper, execution_mode });
        expect(selected.status).toBe("matched");
        expect(selected.missing_conditions).toEqual([]);
        expect(selected.candidates.every(({ offer }) => offer.offer_key === "public")).toBe(true);
        expect(
          selected.candidates.flatMap(({ offer }) =>
            offer.terms.flatMap((term) =>
              term.kind === "rate" ? term.variants.map(({ price }) => price.value) : [],
            ),
          ),
        ).toEqual([{ numerator, denominator }]);
      }
      const realtime = { provider_id: "together", model_id: "Example/Realtime" };
      expect(result.models.find(({ model_id }) => model_id === realtime.model_id)).toMatchObject({
        api_endpoints: [{ name: "Realtime transcription", path: "/v1/realtime" }],
        delivery_modes: ["realtime"],
      });
      expect(lookup({ ...realtime, execution_mode: "realtime" }).status).toBe("matched");
      for (const execution_mode of ["request", "batch"] as const)
        expect(lookup({ ...realtime, execution_mode }).reason).toBe("no_applicable_price");
    } finally {
      vi.unstubAllEnvs();
    }
  });

  it("adds descriptions and launch dates for exact current IDs without changing price authority", async () => {
    const indexUrl = "https://www.together.ai/models";
    const visionUrl = `${indexUrl}/example-vision`;
    const textUrl = `${indexUrl}/example-text`;
    const index = `<main>
      <div class="models_link"><a href="/models/example-vision"></a><span fs-list-field="endpoint">Example/Vision-Chat</span><span data-model-features>Serverless</span><span fs-list-field="category">Reasoning</span></div>
      <div class="models_link"><a href="/models/example-text"></a><span fs-list-field="endpoint">Example/Text-Chat</span><span data-model-features>Serverless</span></div>
    </main>`;
    const cards = JSON.stringify({
      index: { url: indexUrl, body: index },
      documents: [
        {
          url: visionUrl,
          body: '<meta name="description" content="Vision description"><main><p data-copy-target>Example/Vision-Chat</p><div class="models-d-content_box-item-inner"><div>Input modalities</div><div role="list"><div role="listitem">Video</div></div></div></main>',
        },
        {
          url: textUrl,
          body: '<meta name="description" content="Wrong identity"><main><p data-copy-target>Example/Other</p></main>',
        },
      ],
    });
    const releases = [
      "**October 10, 2026**",
      "## New serverless models",
      "* `Example/Vision-Chat`: Published for shared inference.",
      "## New dedicated endpoint models",
      "* `Example/Text-Chat`.",
      "**October 9, 2026**",
      "## New serverless models",
      "* `Example/Other`.",
    ].join("\n");
    vi.stubEnv("TOGETHER_API_KEY", "");
    try {
      const bodies = new Map([
        ["together-serverless", togetherBundle()],
        ["together-model-cards", cards],
        ["together-releases", releases],
      ]);
      vi.mocked(fetchSource).mockImplementation(async ({ id }) => {
        const body = bodies.get(id);
        if (body === undefined) throw new Error("Unconfigured fixture source");
        return payload(body);
      });
      const result = await collectProvider(
        providerManifest("together"),
        undefined,
        { sources: {} },
        observedAt,
      );
      expect(result.coverage.status).toBe("fresh");
      expect(result.models).toHaveLength(5);
      expect(
        result.models.find(({ model_id }) => model_id === "Example/Vision-Chat"),
      ).toMatchObject({
        description: "Vision description",
        release_date: "2026-10-10",
        capabilities: { reasoning: true },
        modalities: { input: expect.arrayContaining(["text", "image", "video"]) },
      });
      const text = result.models.find(({ model_id }) => model_id === "Example/Text-Chat");
      expect(text).toBeDefined();
      expect(text?.description).toBeUndefined();
      expect(text?.release_date).toBeUndefined();
      expect(result.attempt.pricing).toEqual({ outcome: "accepted" });
    } finally {
      vi.unstubAllEnvs();
    }
  });

  it("keeps Model Library pagination on the reviewed next page", () => {
    const root = new URL("https://www.together.ai/models");
    const next = togetherNextLibraryPage("?dac2a22c_page=2", root);
    expect(togetherNextLibraryPage("?dac2a22c_page=3", next).search).toBe("?dac2a22c_page=3");
    for (const target of [
      "?dac2a22c_page=4",
      "?dac2a22c_page=2",
      "?ba456789_page=3",
      "https://example.com/models?dac2a22c_page=3",
    ])
      expect(() => togetherNextLibraryPage(target, next)).toThrow(/reviewed sequence/);
  });
});

describe("Fireworks AI Serverless", () => {
  it("reads the native console price widget without interpreting Flight text as records", async () => {
    const id = "accounts/fireworks/models/minimax-m3p1-flash";
    const body = await readFile(
      new URL("./fixtures/fireworks/minimax-console.html.txt", import.meta.url),
      "utf8",
    );
    expect(fireworksConsoleModes(body, id)[0]).toMatchObject({
      serviceTier: "priority",
      skuInfos: [
        { amount: { units: "$n0", nanos: 225000000 } },
        { amount: { units: "$n0", nanos: 900000000 } },
        { amount: { units: "$n0", nanos: 22500000 } },
      ],
    });
    const fake = '\n55:["$","$L57",null,{"model":"$25:1","serverlessModes":[]}]\n中文';
    const text = `a:T${Buffer.byteLength(fake).toString(16)},${fake}`;
    const frames = [text.slice(0, 28), text.slice(28)]
      .map((chunk) => `<script>self.__next_f.push(${JSON.stringify([1, chunk])})</script>`)
      .join("");
    expect(nextFlightRecords(frames, "Fireworks")).toEqual({ records: [], errors: [] });
    expect(() => fireworksConsoleModes(frames, id)).toThrow(/unique price widget/);
    expect(() => nextFlightRecords(frames.replace("a:T", "a:Tffff"), "Fireworks")).toThrow(
      /truncated/,
    );
  });

  it("allows only a typed login redirect for the exact profile to replace an absent widget", () => {
    const valid = consoleFlightFrame(consoleLoginRecord(chatId));
    expect(fireworksConsoleModes(valid, chatId)).toEqual([]);
    for (const body of [
      consoleFlightFrame(consoleLoginRecord(decisionId)),
      valid.replace(";307;", ";308;"),
      valid.replace("4d:E", "4d:"),
      valid.replace("%2Fmodels", "https%3A%2F%2Fother.example%2Fmodels"),
    ])
      expect(() => fireworksConsoleModes(body, chatId)).toThrow(/unique price widget/);
    const profile = consoleProfile(chatId);
    expect(() => fireworksConsoleModes(profile.body.repeat(2) + valid, chatId)).toThrow(
      /unique price widget/,
    );
    expect(() =>
      fireworksConsoleModes(consoleProfile(chatId, [{}]).body + valid, chatId),
    ).toThrow();
  });

  function consoleBundle() {
    const spot = "accounts/fireworks/routers/example-spot";
    const decision = "accounts/fireworks/routers/decide";
    const bundle = structuredClone(fireworksBundle);
    bundle.documents = bundle.documents.map((document) => {
      if (document.url === consoleProfile(chatId).url)
        return consoleProfile(chatId, [
          consoleMode(chatId, "priority", "", "priority", [225000000, 22500000, 900000000]),
          consoleMode(chatId, "spot", spot, "", [700000000, 140000000, 210000000]),
        ]);
      if (document.url === consoleProfile(decisionId).url)
        return consoleProfile(decisionId, [
          consoleMode(decisionId, "default", decision, "", [42000000, 8400000, 0]),
        ]);
      return { ...document, body: document.body.replace(/^\| \[Example\]\([^\n]+\n/mu, "") };
    });
    return { bundle, spot, decision };
  }

  it("collects exact console modes through canonical lookup and website projection", async () => {
    const { bundle, spot, decision } = consoleBundle();
    const parsed = parse("fireworks", JSON.stringify(bundle));
    expect(parsed.models.find(({ model_id }) => model_id === chatId)?.price_facts).toContainEqual(
      expect.objectContaining({ price: "0.225", conditions: { service_tier: "priority" } }),
    );
    expect(parsed.models.find(({ model_id }) => model_id === `${chatId}-spot`)).toBeDefined();
    expect(parsed.models.find(({ model_id }) => model_id === decision)).toMatchObject({
      service_families: ["System One"],
      api_endpoints: [{ path: "/inference/v1/systemone" }],
      price_facts: [
        { meter: "input_text", price: "0.042" },
        { meter: "cache_read_text", price: "0.0084" },
      ],
    });
    const manifest = providerManifest("fireworks");
    if (manifest.notConfiguredReason !== undefined)
      throw new Error("Missing Fireworks configuration");
    vi.mocked(fetchSource).mockResolvedValue(payload(JSON.stringify(bundle)));
    const result = await collectProvider(manifest, undefined, { sources: {} }, observedAt);
    const pricing = result.pricing;
    if (!pricing) throw new Error(JSON.stringify(result.attempt));
    const candidate = compileInferencePriceMapping(
      prepareCatalogPair(
        {
          catalog_version: "1".repeat(64),
          generated_at: observedAt,
          providers: [result.provider],
          models: result.models,
          sources: result.sources,
          coverage: [result.coverage],
          warnings: result.warnings,
        },
        {
          provider_vocabularies: [pricing.vocabulary],
          provider_snapshots: [pricing.snapshot],
          model_dispositions: pricing.model_dispositions,
          books: pricing.books,
        },
      ),
      result.inferencePriceSources ?? [],
    );
    const lookup = createInferencePriceLookup(
      priceDataExport(candidate.catalog, candidate.pricing),
      candidate.inference?.mapping,
    );
    expect(lookup({ provider_id: "fireworks", model_id: spot }).status).toBe("matched");
    const answer = lookup({
      provider_id: "fireworks",
      model_id: chatId,
      choices: [
        {
          dimension: "service_tier",
          value: { namespace: "kmodels", value: "priority" },
        },
      ],
    });
    expect(answer.status).toBe("matched");
    expect(
      answer.candidates
        .flatMap(({ offer }) => offer.terms)
        .flatMap((term) =>
          term.kind === "rate" && term.meter.value === "input_text"
            ? term.variants.map(({ price }) => price.value)
            : [],
        ),
    ).toEqual([{ numerator: "9", denominator: "40000000" }]);
    const projection = await projectCatalogPair(candidate);
    const details = projection.ui.manifest.assets
      .filter(({ file_name }) => file_name.includes("/details/"))
      .flatMap((asset) =>
        websiteDetailChunkSchema
          .parse(
            JSON.parse(gunzipSync(compressedAsset(projection.ui.pack, asset)).toString("utf8")),
          )
          .details.map(restoreWebsiteInferenceDetail),
      );
    const price = details
      .find(({ model_ref }) => model_ref === `fireworks/${spot}`)
      ?.inference_prices?.find(({ model_id }) => model_id === spot);
    if (!price) throw new Error("Missing console router in website");
    expect(queryWebsiteInferencePrice(price, [], observedAt).status).toBe("matched");
    expect(
      lookup({ provider_id: "fireworks", model_id: "accounts/fireworks/models/dedicated-only" })
        .status,
    ).toBe("unknown");
  });

  it("honors an explicit Priority exclusion even when the console lists a Priority SKU", () => {
    const { bundle } = consoleBundle();
    bundle.documents = bundle.documents.map((doc) =>
      doc.url.endsWith("/serverless/pricing.md")
        ? {
            ...doc,
            body: doc.body.replace(
              "| [Example Fast]",
              "| [Example](https://app.fireworks.ai/models/fireworks/example) | $1 / $0.2 / $3 | — |\n| [Example Fast]",
            ),
          }
        : doc,
    );
    const model = parse("fireworks", JSON.stringify(bundle)).models.find(
      (m) => m.model_id === chatId,
    );
    expect(model?.price_facts.map((f) => f.conditions.service_tier)).toEqual([
      "standard",
      "standard",
      "standard",
    ]);
  });

  it.each([
    "foreign owner",
    "wrong request ID",
    "duplicate recipe",
    "unknown unit",
    "unknown SKU",
    "empty prices",
    "conflicting price",
    "omitted profile",
  ])("preserves the price boundary for %s", (scenario) => {
    const { bundle } = consoleBundle();
    const profile = bundle.documents.find(({ url }) => url === consoleProfile(chatId).url);
    if (!profile) throw new Error("Missing fixture profile");
    if (scenario === "omitted profile")
      bundle.documents = bundle.documents.filter((document) => document !== profile);
    else {
      const modes = fireworksConsoleModes(profile.body, chatId);
      const mode = modes[0];
      if (!mode) throw new Error("Missing mode");
      if (scenario === "foreign owner") mode.name = mode.name.replace(chatId, decisionId);
      if (scenario === "wrong request ID") mode.usageIdentifier = "guessed-model";
      if (scenario === "duplicate recipe") modes.push(mode);
      if (scenario === "empty prices") {
        mode.usageIdentifier = "accounts/fireworks/routers/unpriced";
        mode.skuInfos = [];
      }
      if (scenario === "unknown unit") for (const sku of mode.skuInfos) sku.unit = "GPU hour";
      if (scenario === "unknown SKU")
        for (const sku of mode.skuInfos) sku.sku = `Unreviewed ${sku.sku}`;
      if (scenario === "conflicting price") {
        mode.serviceTier = "";
        mode.name = `${chatId}/serverlessModes/default`;
      }
      Object.assign(profile, consoleProfile(chatId, modes));
    }
    if (
      ["foreign owner", "wrong request ID", "duplicate recipe", "omitted profile"].includes(
        scenario,
      )
    )
      expect(() => parse("fireworks", JSON.stringify(bundle))).toThrow();
    else {
      const models = parse("fireworks", JSON.stringify(bundle)).models;
      const model = models.find(
        ({ model_id }) =>
          model_id ===
          (scenario === "empty prices" ? "accounts/fireworks/routers/unpriced" : chatId),
      );
      if (scenario === "conflicting price")
        expect(
          model?.price_facts
            .filter(({ meter }) => meter === "input_text")
            .map(({ price }) => price),
        ).toEqual(["1", "0.225"]);
      else expect(model?.raw_price_facts.length).toBeGreaterThan(0);
    }
  });

  it("discovers eligible cards and preserves published model and router identities", () => {
    const source = providerManifest("fireworks").sources[0];
    if (source === undefined) throw new Error("Missing Fireworks source");
    expect(linkedDocumentUrls(index.body, source).map(({ href }) => href)).toEqual([
      `${fireworksRoot}/fireworks/decide/`,
      `${fireworksRoot}/${embeddingAlias}/`,
      `${fireworksRoot}/${rerankerAlias}/`,
      `${fireworksRoot}/${chatSlug}/`,
    ]);
    const { models, inference_prices } = parse("fireworks", JSON.stringify(fireworksBundle));
    expect(models.map(({ model_id }) => model_id)).toEqual([
      chatId,
      decisionId,
      embeddingId,
      rerankerId,
      routerId,
      "accounts/fireworks/routers/another-ultrafast",
      flexRouterId,
      "accounts/fireworks/routers/another-us",
      `${chatId}-spot`,
      "Example/Small-Embed",
      "Example/Large-Embed",
    ]);
    expect(models[4]?.pricing_state).toBe("numeric");
    expect(models[5]?.price_facts).toEqual([]);
    expect(models[5]?.pricing_state).toBe("unknown");
    expect(models[6]?.model_id).toBe(flexRouterId);
    expect(models[6]?.price_facts.map(({ meter, price }) => [meter, price])).toEqual([
      ["input_text", "0.5"],
      ["cache_read_text", "0.1"],
      ["output_text", "1.5"],
    ]);
    expect(models[6]?.pricing_state).toBe("numeric");
    expect(models[0]?.price_facts).toContainEqual(
      expect.objectContaining({
        meter: "input_text",
        price: "2",
        conditions: { service_tier: "priority" },
      }),
    );
    expect(models[1]?.tasks).toEqual([]);
    expect(models[1]?.price_facts.map(({ meter }) => meter)).toEqual([
      "input_text",
      "cache_read_text",
    ]);
    expect(models[3]?.price_facts).toEqual([
      expect.objectContaining({ meter: "input_text", price: "0.2" }),
    ]);
    expect(models[3]?.pricing_state).toBe("numeric");
    expect(inference_prices).toContainEqual(
      expect.objectContaining({ model_id: routerId, model_ref: `fireworks/${routerId}` }),
    );
    expect(inference_prices).toContainEqual(
      expect.objectContaining({ model_id: embeddingAlias, model_ref: `fireworks/${embeddingId}` }),
    );
    expect(inference_prices).toContainEqual(
      expect.objectContaining({ model_id: rerankerAlias, model_ref: `fireworks/${rerankerId}` }),
    );
    expect(models[0]?.modalities.input).toEqual(["text", "image", "video"]);
    expect(models[8]?.price_facts.map(({ price }) => price)).toEqual(["0.7", "0.14", "2.1"]);
    expect(models[10]).toMatchObject({
      status: "legacy",
      limits: { embedding_dimensions: [1024] },
      price_facts: [{ price: "0.016" }],
      pricing_state: "numeric",
    });
  });

  it("binds Flex price rows to the exact Flex router instead of the base card", () => {
    const manifest = providerManifest("fireworks");
    const source = manifest.sources[0];
    if (source === undefined) throw new Error("Missing Fireworks source");
    const collect = (body: string) => {
      const reconciliations: string[] = [];
      const parsed = parseSource({
        provider: { ...manifest.provider, source_ids: [source.id] },
        source,
        body,
        observedAt,
        onPricingReconciliation: ({ disposition, reason_code, sample }) =>
          reconciliations.push(`${disposition}:${reason_code}:${sample}`),
      });
      return { ...parsed, reconciliations };
    };
    const bound = collect(JSON.stringify(fireworksBundle));
    const flex = bound.models.find(({ model_id }) => model_id === flexRouterId);
    const base = bound.models.find(({ model_id }) => model_id === chatId);
    expect(flex?.price_facts.map(({ price }) => price)).toEqual(["0.5", "0.1", "1.5"]);
    expect(bound.reconciliations).not.toContain(
      `unbound:fireworks_price_without_exact_router:${chatId}`,
    );
    expect(base?.price_facts).toHaveLength(6);

    const repeated = {
      ...fireworksBundle,
      documents: fireworksBundle.documents.map((doc) => ({
        ...doc,
        body: doc.body.replace(/^(\| \[Example Flex\].*)$/mu, "$1\n$1"),
      })),
    };
    expect(() => collect(JSON.stringify(repeated))).toThrow("repeated a standard rate");

    const modesUrl = `${fireworksDocs}/serverless-modes.md`;
    const withoutFlexRoute = collect(
      JSON.stringify({
        ...fireworksBundle,
        documents: fireworksBundle.documents.map((document) =>
          document.url === modesUrl
            ? {
                ...document,
                body: document.body.replace(
                  /^## Flex$[\s\S]*$/mu,
                  "## Flex\n| Model | `model` ID |\n| - | - |\n| Unrelated Model | `accounts/fireworks/routers/unrelated-flex` |",
                ),
              }
            : document,
        ),
      }),
    );
    expect(
      withoutFlexRoute.models.find(({ model_id }) => model_id === flexRouterId),
    ).toBeUndefined();
    expect(
      withoutFlexRoute.models.find(({ model_id }) => model_id === chatId)?.price_facts,
    ).toHaveLength(6);
    expect(withoutFlexRoute.reconciliations).toContain(
      `unbound:fireworks_price_without_exact_router:${chatId}`,
    );
  });

  it("matches the preview route heading without case sensitivity", () => {
    const modesUrl = `${fireworksDocs}/serverless-modes.md`;
    for (const heading of [
      "## Ultra-fast (preview)",
      "## Ultra-fast (Preview)",
      "## ULTRA-FAST (PREVIEW)",
    ]) {
      const bundle = {
        ...fireworksBundle,
        documents: fireworksBundle.documents.map((document) =>
          document.url === modesUrl
            ? {
                ...document,
                body: document.body.replace(/^## Ultra-fast \(preview\)$/mu, heading),
              }
            : document,
        ),
      };
      const { models } = parse("fireworks", JSON.stringify(bundle));
      expect(models).toContainEqual(
        expect.objectContaining({
          model_id: "accounts/fireworks/routers/another-ultrafast",
          release_stage: "preview",
        }),
      );
    }
  });

  it("rejects an incomplete card crawl", () => {
    const incomplete = {
      ...fireworksBundle,
      documents: fireworksBundle.documents.filter(
        ({ url }) => url !== `${fireworksRoot}/${chatSlug}/`,
      ),
    };
    expect(() => parse("fireworks", JSON.stringify(incomplete))).toThrow(
      /omitted a serverless model card/,
    );
  });
});

describe("NVIDIA hosted NIM", () => {
  it("reads exact hosted identifiers with unknown lifecycle and pricing", () => {
    const entry = { id: "vendor/nim-model", object: "model", created: 1234 };
    const { models } = parse("nvidia", JSON.stringify({ object: "list", data: [entry] }));
    expect(models).toEqual([
      expect.objectContaining({
        model_id: "vendor/nim-model",
        status: "unknown",
        pricing_state: "unknown",
        price_facts: [],
      }),
    ]);
    expect(models[0]?.release_date).toBeUndefined();
    expect(() => parse("nvidia", JSON.stringify({ object: "list", data: [entry, entry] }))).toThrow(
      /repeated a model ID/,
    );
  });
});
