import { readFile } from "node:fs/promises";
import { gunzipSync } from "node:zlib";
import { load, type CheerioAPI } from "cheerio";
import { z } from "zod";
import { beforeAll, expect, it, vi } from "vite-plus/test";
import { linkedBundleSchema, type LinkedBundle } from "../src/catalog/bundle.ts";
import { parseSource } from "../src/catalog/adapters.ts";
import { collectProvider } from "../src/catalog/collector.ts";
import { fetchSource } from "../src/catalog/fetch.ts";
import { manifests, type ProviderManifest } from "../src/catalog/manifests.ts";
import { sha256 } from "../src/catalog/io.ts";
import { composeCatalogPair, coreCatalogVersion } from "../src/catalog/pricing-pair-transition.ts";
import {
  prepareCatalogPair,
  type CatalogPairCandidate,
} from "../src/catalog/pricing-publication.ts";
import { compileInferencePriceMapping } from "../src/catalog/inference-pricing-compilation.ts";
import { emptyPricingCatalog } from "../src/catalog/pricing-schema.ts";
import { priceDataExport } from "../src/catalog/pricing-lookup-export.ts";
import { createInferencePriceLookup } from "../src/pricing/inference.ts";
import { projectCatalogPair } from "../src/catalog/projections.ts";
import { compressedAsset } from "../src/catalog/asset-pack.ts";
import { websiteDetailChunkSchema } from "../src/catalog/website-schema.ts";
import { queryWebsiteInferencePrice } from "../src/catalog/inference-price-presentation.ts";
import { restoreWebsiteInferenceDetail } from "./website-inference-detail.ts";
import type { Catalog } from "../src/catalog/schema.ts";
import { catalogExportAssets } from "../src/catalog/endpoints.ts";
import { modelConsumer, confirmProducerGuide } from "../scripts/audit-publication.ts";
import { corroborate, identityGaps } from "../scripts/corroboration.ts";
import {
  discoverWitnesses,
  pairedCatalog,
  pairedPricing,
} from "../scripts/independent-evidence.ts";
import { publicRows } from "../scripts/semantic-contract.ts";

vi.mock("../src/catalog/fetch.ts", async (importOriginal) => ({
  ...(await importOriginal<typeof import("../src/catalog/fetch.ts")>()),
  fetchSource: vi.fn(),
}));
const at = "2026-10-30T19:00:00.000Z";
const configured = manifests.find(({ provider }) => provider.id === "meta");
const source = configured?.sources.find(({ id }) => id === "meta-model-api");
if (!configured || !source) throw new Error("Missing Meta Model API source");
const manifest: ProviderManifest = configured;
const modelPricingSections = z.object({ models: z.string(), pricing: z.string() });
function landMarked($: CheerioAPI) {
  $("div[role='main']").each((_, node) => {
    const main = $("<main></main>");
    main.append($(node).contents());
    $(node).replaceWith(main);
  });
  return $;
}
function contributorFirst($: CheerioAPI) {
  $("table").each((_, table) => {
    const rows = $(table)
      .find("tr")
      .toArray()
      .map((row) => $(row).find("th,td").toArray());
    const header = (rows[0] ?? []).map((cell) => $(cell).text().trim());
    const standard = header.indexOf("Standard mode (per 1M tokens)");
    const contributor = header.indexOf("Contributor mode (per 1M tokens)");
    if (standard < 0 || contributor < 0 || standard > contributor) return;
    for (const row of rows) {
      const first = row[standard];
      const second = row[contributor];
      if (!first || !second) continue;
      const standardCell = $(first).clone();
      const contributorCell = $(second).clone();
      $(first).replaceWith(contributorCell);
      $(second).replaceWith(standardCell);
    }
  });
  return $;
}
async function fixture(): Promise<LinkedBundle> {
  const bundle = linkedBundleSchema.parse(
    JSON.parse(
      await readFile(new URL("./fixtures/meta/model-api-current.json", import.meta.url), "utf8"),
    ),
  );
  const ember = modelPricingSections.parse(
    JSON.parse(
      await readFile(new URL("./fixtures/meta/muse-ember-current.json", import.meta.url), "utf8"),
    ),
  );
  const $ = landMarked(load(bundle.index.body));
  for (const family of ["muse-wonder", "muse-spark"]) {
    const table = $(`main #${family}-availability`).nextUntil("h2,h3");
    bundle.documents.push({
      url: `https://dev.meta.ai/docs/${family}`,
      body: `<main><h2 id="availability">Availability</h2>${table
        .toArray()
        .map((node) => $.html(node))
        .join("")}</main>`,
    });
    table.remove();
    $(`main #${family}-availability`).remove();
  }
  $("main").append(ember.models);
  bundle.index.body = $.html();
  const pricing = bundle.documents[0];
  if (!pricing) throw new Error("Missing Meta pricing fixture");
  const pricingPage = contributorFirst(landMarked(load(pricing.body)));
  pricingPage("main").append(ember.pricing);
  pricing.body = pricingPage.html();
  const companions = linkedBundleSchema.shape.documents.parse(
    JSON.parse(
      await readFile(
        new URL("./fixtures/meta/model-metadata-accounting.json", import.meta.url),
        "utf8",
      ),
    ),
  );
  for (const companion of companions) {
    const existing = bundle.documents.find(({ url }) => url === companion.url);
    if (existing === undefined) bundle.documents.push(companion);
    else {
      const page = load(existing.body);
      page("main").append(load(companion.body)("main").html() ?? "");
      existing.body = page.html();
    }
  }
  return bundle;
}
async function versionedEmber(bundle: LinkedBundle, changePricing = (html: string) => html) {
  const ember = modelPricingSections
    .extend({ specs: z.string() })
    .parse(
      JSON.parse(
        await readFile(
          new URL("./fixtures/meta/muse-ember-versions.json", import.meta.url),
          "utf8",
        ),
      ),
    );
  const pricing = bundle.documents.find(({ url }) => url.endsWith("/pricing-rate-limits"));
  const specs = bundle.documents.find(({ url }) => url.endsWith("/muse-ember"));
  if (!pricing || !specs) throw new Error("Missing Meta Ember companion fixture");
  for (const [page, heading, html] of [
    [bundle.index, "muse-ember", ember.models],
    [pricing, "muse-ember-pricing", changePricing(ember.pricing)],
    [specs, "at-a-glance", ember.specs],
  ] as const) {
    const $ = load(page.body);
    const section = $(`#${heading}`);
    section.nextUntil("h2,h3").remove();
    section.replaceWith(html);
    page.body = $.html();
  }
}
async function versionedImage(bundle: LinkedBundle, changePricing = (html: string) => html) {
  const image = modelPricingSections.parse(
    JSON.parse(
      await readFile(new URL("./fixtures/meta/muse-image-versions.json", import.meta.url), "utf8"),
    ),
  );
  const pricing = bundle.documents.find(({ url }) => url.endsWith("/pricing-rate-limits"));
  if (!pricing) throw new Error("Missing Meta pricing fixture");
  for (const [page, id, html] of [
    [bundle.index, "muse-image", image.models],
    [pricing, "image-generation", changePricing(image.pricing)],
  ] as const) {
    const $ = load(page.body);
    const heading = $(`#${id}`);
    heading.nextUntil("h2,h3").remove();
    heading.replaceWith(html);
    page.body = $.html();
  }
}
async function standardOnlyFixture() {
  const capture = z
    .object({ observed_at: z.iso.datetime(), documents: linkedBundleSchema.shape.documents })
    .parse(
      JSON.parse(
        await readFile(new URL("./fixtures/meta/standard-only.json", import.meta.url), "utf8"),
      ),
    );
  const apply = async (bundle: LinkedBundle) => {
    await versionedEmber(bundle);
    for (const excerpt of capture.documents) {
      const document = bundle.documents.find(({ url }) => url === excerpt.url);
      if (!document) throw new Error(`Missing Meta fixture document ${excerpt.url}`);
      const $ = load(document.body);
      const captured = load(excerpt.body);
      captured("h2[id],h3[id]").each((_, node) => {
        const heading = $(`#${captured(node).attr("id")}`);
        heading.nextUntil("h2,h3").remove();
        heading.remove();
      });
      $("main").append(excerpt.body);
      document.body = $.html();
    }
  };
  return { apply, observedAt: capture.observed_at };
}

async function museVideoFixture() {
  const capture = modelPricingSections
    .extend({ observed_at: z.iso.datetime(), rate_limit_row: z.string() })
    .parse(
      JSON.parse(
        await readFile(new URL("./fixtures/meta/muse-video-2.json", import.meta.url), "utf8"),
      ),
    );
  const standard = await standardOnlyFixture();
  const apply = async (
    bundle: LinkedBundle,
    changePricing = (html: string) => html,
    rateLimitRow = capture.rate_limit_row,
  ) => {
    await standard.apply(bundle);
    const pricing = bundle.documents.find(({ url }) => url.endsWith("/pricing-rate-limits"));
    if (!pricing) throw new Error("Missing Meta pricing fixture");
    const models = load(bundle.index.body);
    models("main").append(capture.models);
    bundle.index.body = models.html();
    const rates = load(pricing.body);
    rates("#rate-limits").nextUntil("h2,h3").find("tbody").append(rateLimitRow);
    rates("main").append(changePricing(capture.pricing));
    pricing.body = rates.html();
  };
  return { apply, observedAt: capture.observed_at };
}

async function collect(
  change?: (bundle: LinkedBundle) => void | Promise<void>,
  previous?: CatalogPairCandidate,
  observedAt = at,
  providerManifest = manifest,
) {
  const bundle = await fixture();
  await change?.(bundle);
  const body = JSON.stringify(bundle);
  vi.mocked(fetchSource).mockResolvedValue({
    body,
    contentHash: sha256(body),
    etag: undefined,
    lastModified: undefined,
    dependencies: [],
  });
  const result = await collectProvider(
    providerManifest,
    previous?.catalog,
    { sources: {} },
    observedAt,
  );
  if (!result.pricing) throw new Error(JSON.stringify(result.attempt));
  const core: Catalog = {
    catalog_version: coreCatalogVersion([result.provider]),
    generated_at: observedAt,
    providers: [result.provider],
    models: result.models,
    sources: result.sources,
    coverage: [result.coverage],
    warnings: result.warnings,
  };
  const pair = composeCatalogPair(
    previous?.catalog,
    core,
    previous?.pricing.data ?? emptyPricingCatalog(),
    [{ kind: "fresh", partition: result.pricing }],
  );
  return compileInferencePriceMapping(
    prepareCatalogPair(pair.catalog, pair.pricing),
    result.inferencePriceSources ?? [],
    previous,
  );
}
let baseline: CatalogPairCandidate;
beforeAll(async () => {
  baseline = await collect();
});
function lookup(candidate = baseline) {
  return createInferencePriceLookup(
    priceDataExport(candidate.catalog, candidate.pricing),
    candidate.inference?.mapping,
  );
}
function prices(model_id: string, meter: string, candidate = baseline) {
  return lookup(candidate)({ provider_id: "meta", model_id }).candidates.flatMap(({ offer }) =>
    offer.terms.flatMap((term) =>
      term.kind === "rate" && term.meter.value === meter
        ? term.variants.map(({ price }) => price.value)
        : [],
    ),
  );
}

function bindings(model_id: string, meter: string, candidate = baseline) {
  const matchedOfferIds = new Set(
    lookup(candidate)({ provider_id: "meta", model_id }).candidates.map(({ offer }) => offer.id),
  );
  return candidate.pricing.data.books
    .flatMap(({ offers }) => offers)
    .filter(({ id }) => matchedOfferIds.has(id))
    .flatMap((offer) =>
      offer.terms.flatMap((term) =>
        term.kind === "rate" && term.meter.value === meter
          ? term.variants.flatMap(({ charge_binding }) =>
              charge_binding === undefined ? [] : [charge_binding],
            )
          : [],
      ),
    );
}

it("collects owned model specifications without copying version-specific effort to older models", () => {
  const model = (id: string) => baseline.catalog.models.find(({ model_id }) => model_id === id);
  expect(model("muse-wonder-1.0")).toMatchObject({
    tasks: ["text_generation"],
    modalities: { input: ["text", "image", "video", "audio", "pdf"], output: ["text"] },
    limits: { context_tokens: 1048576 },
    capabilities: {
      reasoning: true,
      effort_control: true,
      tool_call: true,
      structured_output: true,
      streaming: true,
      prompt_cache: true,
    },
  });
  expect(model("muse-ember-1.0")).toMatchObject({
    limits: { context_tokens: 1048576, max_output_tokens: 524288 },
    capabilities: { reasoning: true, effort_control: true },
  });
  expect(model("muse-spark-1.3")?.capabilities.effort_control).toBe(true);
  expect(model("muse-spark-1.2")?.capabilities.effort_control).toBe("unknown");
  expect(model("muse-spark-1.3-contributor")?.capabilities.effort_control).toBe("unknown");
  expect(model("sam-3.1")).toMatchObject({
    tasks: ["segmentation"],
    modalities: { input: ["text", "image", "video"] },
    api_endpoints: [{ name: "Responses", path: "/v1/responses" }],
  });
  expect(baseline.catalog.models.every(({ release_date }) => release_date === undefined)).toBe(
    true,
  );
});

it("binds cached subsets and complete terminal usage without using usage totals for the context tier", () => {
  const input = bindings("muse-spark-1.3", "input_text");
  expect(input[0]?.quantity_methods).toHaveLength(2);
  expect(
    input[0]?.quantity_methods?.every(({ calculation }) =>
      calculation?.nodes.some(({ op }) => op === "subtract_floor_zero"),
    ),
  ).toBe(true);
  const paths = input.flatMap(
    ({ quantity_methods }) =>
      quantity_methods?.flatMap(
        ({ input_sources }) => input_sources?.map(({ locator }) => locator.value) ?? [],
      ) ?? [],
  );
  expect(paths).toEqual(
    expect.arrayContaining([
      "/usage/input_tokens",
      "/usage/prompt_tokens",
      "/response/usage/input_tokens",
      "/usage/prompt_tokens_details/cached_tokens",
    ]),
  );
  expect(
    input
      .flatMap(
        ({ quantity_methods }) =>
          quantity_methods?.flatMap(({ input_sources }) => input_sources ?? []) ?? [],
      )
      .every(({ absent_value }) => absent_value === undefined),
  ).toBe(true);
  const ember = lookup()({ provider_id: "meta", model_id: "muse-ember-1.0" });
  expect(ember.missing_conditions).toContainEqual({
    namespace: "kmodels",
    value: "context_tokens",
  });
  const emberOfferIds = new Set(ember.candidates.map(({ offer }) => offer.id));
  expect(
    baseline.pricing.data.books
      .flatMap(({ offers }) => offers)
      .filter(({ id }) => emberOfferIds.has(id))
      .flatMap((offer) =>
        offer.terms.flatMap((term) =>
          term.kind === "rate"
            ? term.variants.flatMap(({ selector_sources }) => selector_sources ?? [])
            : [],
        ),
      )
      .filter(
        ({ dimension }) =>
          dimension.namespace === "kmodels" && dimension.value === "context_tokens",
      ),
  ).toEqual([]);
});

it("reads SAM billed counters and returned image arrays while leaving floored audio seconds caller-owned", () => {
  for (const [meter, pointer] of [
    ["input_image", "images_processed"],
    ["input_video", "video_frames_processed"],
  ]) {
    const methods = bindings("sam-3.1", meter ?? "")[0]?.quantity_methods;
    expect(methods?.flatMap(({ input_sources }) => input_sources ?? [])).toEqual(
      expect.arrayContaining([
        expect.objectContaining({
          channel: "response",
          locator: { kind: "json_pointer", value: `/usage/${pointer}` },
        }),
        expect.objectContaining({
          channel: "stream_event",
          availability: "terminal_only",
          locator: { kind: "json_pointer", value: `/response/usage/${pointer}` },
        }),
      ]),
    );
    expect(methods?.every(({ calculation }) => calculation === undefined)).toBe(true);
  }
  expect(
    bindings("muse-image-1.0", "image_generation")[0]?.quantity_methods?.flatMap(
      ({ input_sources }) => input_sources ?? [],
    ),
  ).toEqual([
    expect.objectContaining({
      channel: "response",
      locator: { kind: "json_pointer", value: "/data" },
      reduction: { kind: "array_length" },
    }),
  ]);
  expect(bindings("muse-voice-transcribe-1.0", "input_audio")[0]?.quantity_methods).toBeUndefined();
  expect(prices("muse-image-1.0", "output_text")).toEqual([]);
});

it.each([
  ["absent", "pricing_input_contract_bound", "16/16 Meta pricing inputs"],
  ["malformed", "pricing_input_contract_partial", "16/17 Meta pricing inputs"],
])(
  "keeps the image rate and withholds its counter when the operation is %s",
  async (operation, reason_code, sample) => {
    const bundle = await fixture();
    const provider = baseline.catalog.providers[0];
    const schema = bundle.documents.find(({ url }) => url.endsWith("/images/schemas.md"));
    const generation = bundle.documents.find(({ url }) => url.endsWith("/images/create-image.md"));
    if (!provider || !schema || !generation) throw new Error("Missing Images fixture");
    schema.body = await readFile(
      new URL("./fixtures/meta/images-response-schema.md", import.meta.url),
      "utf8",
    );
    bundle.documents = bundle.documents.filter(
      ({ url }) => !url.endsWith("/images/edit-image.md") && url !== generation.url,
    );
    if (operation === "malformed") {
      generation.body = generation.body.replace("## POST /images/generations", "## Generate");
      bundle.documents.push(generation);
    }
    const onPricingReconciliation = vi.fn();
    const result = parseSource({
      provider,
      source,
      body: JSON.stringify(bundle),
      observedAt: at,
      onPricingReconciliation,
    });
    expect(onPricingReconciliation).toHaveBeenCalledWith(
      expect.objectContaining({ reason_code, sample }),
    );
    expect(result.pricing_inputs).toHaveLength(16);
    expect(result.pricing_inputs).not.toContainEqual(
      expect.objectContaining({ key: "images.generated_images" }),
    );
    const imageRate = result.models
      .find(({ model_id }) => model_id === "muse-image-1.0")
      ?.price_facts.find(({ meter }) => meter === "image_generation");
    expect(imageRate).toMatchObject({ price: "0.01", unit: "image", currency: "USD" });
    expect(imageRate?.charge_binding?.quantity_methods).toBeUndefined();
  },
);

it.each([
  ["missing schemas", "pricing_input_contract_bound", "1/1 Meta pricing inputs"],
  ["missing operations", "pricing_input_contract_bound", "1/1 Meta pricing inputs"],
  ["duplicate schemas", "pricing_input_contract_partial", "1/17 Meta pricing inputs"],
])("reconciles supplied usage contracts with %s", async (companion, reason_code, sample) => {
  const bundle = await fixture();
  const provider = baseline.catalog.providers[0];
  if (!provider) throw new Error("Missing Meta provider");
  const schemas = /\/(responses|chat-completions)\/schemas\.md$/;
  const operations = /\/(create-response|create-chat-completion)\.md$/;
  if (companion === "duplicate schemas")
    bundle.documents.push(...bundle.documents.filter(({ url }) => schemas.test(url)));
  else {
    const missing = companion === "missing schemas" ? schemas : operations;
    bundle.documents = bundle.documents.filter(({ url }) => !missing.test(url));
  }

  const onPricingReconciliation = vi.fn();
  const result = parseSource({
    provider,
    source,
    body: JSON.stringify(bundle),
    observedAt: at,
    onPricingReconciliation,
  });
  expect(onPricingReconciliation).toHaveBeenCalledExactlyOnceWith({
    disposition: companion === "duplicate schemas" ? "unbound" : "normalized",
    reason_code,
    sample,
  });
  expect(result.pricing_inputs).toEqual([
    expect.objectContaining({
      key: "images.generated_images",
      channel: "response",
      availability: "success_only",
      locator: { kind: "json_pointer", value: "/data" },
      reduction: { kind: "array_length" },
    }),
  ]);
  const samRates = result.models.find(({ model_id }) => model_id === "sam-3.1")?.price_facts;
  expect(samRates).toMatchObject([
    { meter: "input_image", price: "0.0025", currency: "USD", unit: "image" },
    { meter: "input_video", price: "0.0002", currency: "USD", unit: "frame" },
  ]);
  expect(samRates?.map(({ charge_binding }) => charge_binding?.quantity_methods)).toEqual([
    undefined,
    undefined,
  ]);
});

it("withholds only a malformed native counter and keeps prices and independent protocols", async () => {
  const candidate = await collect((bundle) => {
    const doc = bundle.documents.find(({ url }) => url.endsWith("responses/schemas.md"));
    if (!doc) throw Error("Missing response schema");
    doc.body = doc.body.replace(
      /(\| `input_tokens_details.cached_tokens`\s*\|\s*)`integer`/,
      "$1`string`",
    );
  });
  const paths = bindings("muse-spark-1.3", "input_text", candidate)[0]?.quantity_methods?.flatMap(
    ({ input_sources }) => input_sources?.map(({ locator }) => locator.value) ?? [],
  );
  expect(paths).toContain("/usage/prompt_tokens");
  expect(paths).toContain("/usage/input_tokens");
  expect(paths).not.toContain("/usage/input_tokens_details/cached_tokens");
  expect(paths).not.toContain("/response/usage/input_tokens_details/cached_tokens");
  expect(prices("muse-spark-1.3", "input_text", candidate)).toEqual(
    prices("muse-spark-1.3", "input_text"),
  );
  expect(bindings("sam-3.1", "input_video", candidate)[0]?.quantity_methods).toBeDefined();
});

it("requires the owned SSE union rather than an unrelated terminal event definition", async () => {
  const candidate = await collect((bundle) => {
    const doc = bundle.documents.find(({ url }) => url.endsWith("responses/schemas.md"));
    if (!doc) throw Error("Missing response schema");
    doc.body = doc.body.replace(
      /(### Response Stream Wire Event[\s\S]*?)\[`ResponseCompletedEvent`\]\([^)]*\)/,
      "$1`UnsupportedEvent`",
    );
  });
  const sources = bindings(
    "muse-spark-1.3",
    "output_text",
    candidate,
  )[0]?.quantity_methods?.flatMap(({ input_sources }) => input_sources ?? []);
  expect(sources?.some(({ locator }) => locator.value.startsWith("/response/"))).toBe(false);
  expect(
    sources?.some(
      ({ channel, locator }) => channel === "response" && locator.value === "/usage/output_tokens",
    ),
  ).toBe(true);
});

it("isolates missing and duplicate optional metadata while retaining exact identity and prices", async () => {
  const candidate = await collect((bundle) => {
    bundle.documents = bundle.documents.filter(({ url }) => !url.endsWith("/muse-ember"));
    const cache = bundle.documents.find(({ url }) => url.endsWith("/prompt-caching.md"));
    if (!cache) throw Error("Missing cache guide");
    bundle.documents.push(cache);
    const wonder = bundle.documents.find(({ url }) => url.endsWith("/muse-wonder"));
    if (!wonder) throw Error("Missing Wonder");
    const page = load(wonder.body);
    const cell = page("#at-a-glance")
      .nextUntil("h2,h3")
      .find("tr")
      .filter((_, node) => page(node).find("th,td").first().text() === "Endpoints")
      .find("td")
      .last();
    cell.prepend("Unsupported ");
    wonder.body = page.html();
  });
  expect(
    candidate.catalog.models.find(({ model_id }) => model_id === "muse-ember-1.0")?.limits,
  ).toEqual({});
  expect(bindings("muse-spark-1.3", "input_text", candidate)[0]?.quantity_methods).toBeUndefined();
  expect(bindings("muse-spark-1.3", "output_text", candidate)[0]?.quantity_methods).toBeDefined();
  expect(
    candidate.catalog.models
      .find(({ model_id }) => model_id === "muse-wonder-1.0")
      ?.api_endpoints?.some(({ path }) => path === "/v1/responses"),
  ).toBe(false);
  expect(prices("muse-ember-1.0", "input_text", candidate)).toEqual(
    prices("muse-ember-1.0", "input_text"),
  );
});

it("uses exact Standard and Contributor IDs without asking for a redundant pricing mode", () => {
  expect(baseline.catalog.providers).toMatchObject([
    { id: "meta", name: "Meta", kind: "hosted", source_ids: ["meta-model-api"] },
  ]);
  expect(baseline.catalog.models.map(({ model_id }) => model_id).sort()).toEqual([
    "muse-ember-1.0",
    "muse-image-1.0",
    "muse-spark-1.1",
    "muse-spark-1.2",
    "muse-spark-1.2-contributor",
    "muse-spark-1.3",
    "muse-spark-1.3-contributor",
    "muse-voice-transcribe-1.0",
    "muse-wonder-1.0",
    "sam-3.1",
  ]);
  expect(baseline.inference?.mapping.rules).toHaveLength(10);
  for (const model_id of ["muse-spark-1.3", "muse-spark-1.3-contributor", "muse-wonder-1.0"]) {
    const result = lookup()({ provider_id: "meta", model_id });
    expect(result.status).toBe("matched");
    expect(result.missing_conditions).toEqual([]);
  }
  expect(prices("muse-spark-1.3", "input_text")).toEqual([
    { numerator: "1", denominator: "800000" },
  ]);
  expect(prices("muse-spark-1.3-contributor", "input_text")).toEqual([
    { numerator: "1", denominator: "10000000" },
  ]);
  expect(prices("muse-wonder-1.0", "output_text")).toEqual([
    { numerator: "1", denominator: "50000" },
  ]);
  expect(prices("muse-spark-1.2-contributor", "cache_read_text")).toEqual([
    { numerator: "1", denominator: "500000000" },
  ]);
});

it("withdraws retired Contributor IDs and retains the published Standard rates", async () => {
  if (!source) throw new Error("Missing Meta Model API source");
  const { apply, observedAt } = await standardOnlyFixture();
  const prior = await collect(undefined, undefined, at, {
    ...manifest,
    sources: [{ ...source, extractorVersion: "meta-model-api-v8" }],
  });
  const candidate = await collect(apply, prior, observedAt);
  const current = lookup(candidate);
  for (const model_id of ["muse-spark-1.3-contributor", "muse-spark-1.2-contributor"]) {
    expect(lookup(prior)({ provider_id: "meta", model_id }).status).toBe("matched");
    expect(candidate.catalog.models.some((model) => model.model_id === model_id)).toBe(false);
    expect(current({ provider_id: "meta", model_id })).toMatchObject({
      reason: "unreviewed_id",
      candidates: [],
    });
  }
  for (const [model_id, cached, input, output] of [
    ["muse-wonder-1.0", ["1", "5000000"], ["1", "250000"], ["1", "50000"]],
    ["muse-spark-1.3", ["3", "20000000"], ["1", "800000"], ["17", "4000000"]],
    ["muse-spark-1.2", ["3", "20000000"], ["1", "800000"], ["17", "4000000"]],
    ["muse-spark-1.1", ["3", "20000000"], ["1", "800000"], ["17", "4000000"]],
  ] as const) {
    expect(current({ provider_id: "meta", model_id })).toMatchObject({
      status: "matched",
      missing_conditions: [],
    });
    for (const [meter, [numerator, denominator]] of [
      ["cache_read_text", cached],
      ["input_text", input],
      ["output_text", output],
    ] as const) {
      expect(prices(model_id, meter, candidate)).toEqual([{ numerator, denominator }]);
    }
  }
});

it.each([
  [
    "/pricing-rate-limits",
    "Contributor mode is available only in",
    "Contributor mode is also available in",
    /Meta commercial rule changed/,
  ],
  [
    "/muse-spark",
    "<td>Standard mode</td>",
    "<td>Contributor mode</td>",
    /Meta pricing mode changed/,
  ],
  [
    "/pricing-rate-limits",
    "<code>muse-spark-1.1</code>, in Standard mode.",
    "<code>muse-spark-1.3-contributor</code>, in Standard mode.",
    /Meta Standard-only price declaration names an unavailable model/,
  ],
])("rejects contradictory Standard-only evidence in %s: %s", async (path, from, to, error) => {
  const bundle = await fixture();
  const { apply, observedAt } = await standardOnlyFixture();
  await apply(bundle);
  const provider = baseline.catalog.providers[0];
  const document = bundle.documents.find(({ url }) => url.endsWith(path));
  if (!provider || !source || !document) throw new Error("Missing Meta fixture");
  expect(document.body.includes(from), `Missing fixture quote: ${from}`).toBe(true);
  document.body = document.body.replace(from, to);
  expect(() => parseSource({ provider, source, body: JSON.stringify(bundle), observedAt })).toThrow(
    error,
  );
});

it("prices Muse Ember by the documented 200K input-token tiers in Standard mode only", () => {
  const tiers: { tokens: string; input: string; cached: string; output: string }[] = [
    { tokens: "200000", input: "1/10000000", cached: "1/250000000", output: "1/2000000" },
    { tokens: "200001", input: "3/10000000", cached: "3/250000000", output: "3/2000000" },
  ];
  for (const { tokens, input, cached, output } of tiers) {
    for (const [meter, value] of [
      ["input_text", input],
      ["cache_read_text", cached],
      ["output_text", output],
    ] as const) {
      const [numerator, denominator] = value.split("/");
      const result = lookup()({
        provider_id: "meta",
        model_id: "muse-ember-1.0",
        meter: { namespace: "kmodels", value: meter },
        selectors: [
          {
            kind: "decimal",
            dimension: { namespace: "kmodels", value: "context_tokens" },
            value: tokens,
            unit: { factors: [{ unit: { namespace: "kmodels", value: "token" }, power: 1 }] },
          },
        ],
      });
      expect(result.missing_conditions).toEqual([]);
      const terms = result.candidates.flatMap(({ offer }) => offer.terms);
      expect(terms).toHaveLength(1);
      expect(terms[0]).toMatchObject({
        kind: "rate",
        variants: [{ price: { value: { numerator, denominator } } }],
      });
    }
  }
  expect(prices("muse-ember-1.0", "input_text")).toEqual([
    { numerator: "1", denominator: "10000000" },
    { numerator: "3", denominator: "10000000" },
  ]);
});

it("keeps both Muse Ember versions and applies 1.1's free and paid token rates at the published times", async () => {
  const candidate = await collect(versionedEmber);
  expect(
    candidate.catalog.models
      .filter(({ model_id }) => model_id.startsWith("muse-ember"))
      .map(({ model_id }) => model_id)
      .sort(),
  ).toEqual(["muse-ember-1.0", "muse-ember-1.1"]);
  for (const id of ["muse-ember-1.0", "muse-ember-1.1"]) {
    expect(candidate.catalog.models.find(({ model_id }) => model_id === id)).toMatchObject({
      limits: { context_tokens: 1048576, max_output_tokens: 524288 },
      capabilities: { reasoning: true, effort_control: true },
    });
  }

  const query = lookup(candidate);
  for (const [meter, paid] of [
    ["input_text", { numerator: "7", denominator: "100000000" }],
    ["cache_read_text", { numerator: "1", denominator: "500000000" }],
    ["output_text", { numerator: "7", denominator: "20000000" }],
  ] as const) {
    expect(prices("muse-ember-1.0", meter, candidate)).toEqual(prices("muse-ember-1.0", meter));
    const atTime = (evaluated_at: string) =>
      query({
        provider_id: "meta",
        model_id: "muse-ember-1.1",
        meter: { namespace: "kmodels", value: meter },
        evaluated_at,
      });
    expect(atTime("2026-12-06T00:00:00Z").candidates.flatMap(({ offer }) => offer.terms)).toEqual(
      [],
    );
    const launchDay = atTime("2026-12-08T00:00:00Z");
    expect(launchDay.status).toBe("candidates");
    expect(launchDay.candidates.flatMap(({ gaps }) => gaps)).toContainEqual(
      expect.objectContaining({ code: "unresolved_validity" }),
    );
    for (const [instant, price] of [
      ["2026-12-16T07:58:59Z", { numerator: "0", denominator: "1" }],
      ["2026-12-16T07:59:00Z", paid],
      ["2026-12-17T00:00:00Z", paid],
    ] as const) {
      const result = atTime(instant);
      expect(result.status).toBe("matched");
      expect(result.missing_conditions).toEqual([]);
      expect(result.candidates.flatMap(({ offer }) => offer.terms)).toMatchObject([
        { kind: "rate", variants: [{ price: { value: price } }] },
      ]);
    }
  }
});

it("uses only the current Muse Ember 1.1 list rates when the launch notice is absent", async () => {
  const candidate = await collect((bundle) =>
    versionedEmber(bundle, (html) => {
      const $ = load(html);
      const callout = $("#muse-ember-pricing").next().next();
      expect(callout.text()).toContain("Muse Ember 1.1 is free through December 15");
      callout.remove();
      return $("body").html() ?? "";
    }),
  );
  expect(lookup(candidate)({ provider_id: "meta", model_id: "muse-ember-1.1" })).toMatchObject({
    status: "matched",
    missing_conditions: [],
  });
  for (const [meter, numerator, denominator] of [
    ["cache_read_text", "1", "500000000"],
    ["input_text", "7", "100000000"],
    ["output_text", "7", "20000000"],
  ] as const) {
    expect(prices("muse-ember-1.1", meter, candidate)).toEqual([{ numerator, denominator }]);
    expect(prices("muse-ember-1.0", meter, candidate)).toEqual(prices("muse-ember-1.0", meter));
  }
});

it.each([
  [
    "and <code>muse-ember-1.0</code>,",
    "and <code>muse-ember-1.2</code>,",
    /Standard-mode declaration changed/,
  ],
  ["in Standard mode only.", "in Contributor mode only.", /Standard-mode declaration changed/],
  [
    "Muse Ember 1.1 (<code>muse-ember-1.1</code>) rates:",
    "Muse Ember 1.0 rates:",
    /flat-rate rule changed/,
  ],
  ["11:59pm Pacific Time", "sometime in the evening", /launch pricing changed/],
  ["$0.07", "—", /USD price changed/],
])("rejects unreviewed Ember pricing changes to %s", async (from, to, error) => {
  const bundle = await fixture();
  const provider = baseline.catalog.providers[0];
  if (!provider || !source) throw new Error("Missing provider");
  await versionedEmber(bundle, (html) => {
    expect(html).toContain(from);
    return html.replace(from, to);
  });
  expect(() =>
    parseSource({ provider, source, body: JSON.stringify(bundle), observedAt: at }),
  ).toThrow(error);
});

it("accepts the current main landmark and Contributor-first pricing columns", async () => {
  const bundle = await fixture();
  expect(bundle.index.body).toContain("<main>");
  expect(bundle.index.body).not.toContain('role="main"');
  expect(bundle.documents[0]?.body).not.toContain('role="main"');
});

it("publishes a separate per-returned-image quote for each Muse Image version", async () => {
  const candidate = await collect(versionedImage);
  for (const model_id of ["muse-image-2.0", "muse-image-1.0"]) {
    const result = lookup(candidate)({ provider_id: "meta", model_id });
    expect(result).toMatchObject({ status: "matched", missing_conditions: [] });
    const offerId = result.candidates[0]?.offer.id;
    const canonicalOffer = candidate.pricing.data.books
      .flatMap(({ offers }) => offers)
      .find(({ id }) => id === offerId);
    expect(canonicalOffer?.terms).toMatchObject([
      {
        kind: "rate",
        variants: [
          {
            applicability: { any_of: [{ all_of: [] }] },
            observations: [{ raw: { amount: "$0.01 per image", denomination: "USD" } }],
          },
        ],
      },
    ]);
    expect(result.candidates.flatMap(({ offer }) => offer.terms)).toMatchObject([
      {
        kind: "rate",
        meter: { namespace: "kmodels", value: "image_generation" },
        variants: [
          {
            price: {
              denomination: { kind: "fiat", currency: "USD" },
              value: { numerator: "1", denominator: "100" },
              per: {
                factors: [{ unit: { namespace: "kmodels", value: "image" }, power: 1 }],
              },
            },
          },
        ],
      },
    ]);
  }
  expect(
    bindings("muse-image-2.0", "image_generation", candidate)[0]?.quantity_methods,
  ).toBeUndefined();
  expect(
    bindings("muse-image-1.0", "image_generation", candidate)[0]?.quantity_methods,
  ).toHaveLength(1);
});

it("does not infer a missing Muse Image quote from the other version or the parity statement", async () => {
  const candidate = await collect((bundle) =>
    versionedImage(bundle, (html) =>
      html.replace(
        "<tr><td>muse-image-2.0</td><td>Generated image</td><td>$0.01 per image</td></tr>",
        "",
      ),
    ),
  );
  expect(
    candidate.catalog.models.find(({ model_id }) => model_id === "muse-image-2.0")?.status,
  ).toBe("active");
  expect(prices("muse-image-2.0", "image_generation", candidate)).toEqual([]);
  expect(prices("muse-image-1.0", "image_generation", candidate)).toEqual([
    { numerator: "1", denominator: "100" },
  ]);
});

it.each([
  ["$0.01 per image", "$0.02 per image", /parity statement conflicts/],
  ["muse-image-2.0", "muse-image-1.0", /tariff scope changed/],
])("rejects a contradictory Muse Image tariff change from %s to %s", async (from, to, error) => {
  const bundle = await fixture();
  const provider = baseline.catalog.providers[0];
  if (!provider) throw new Error("Missing Meta provider");
  await versionedImage(bundle, (html) => html.replace(from, to));
  expect(() =>
    parseSource({ provider, source, body: JSON.stringify(bundle), observedAt: at }),
  ).toThrow(error);
});

it("replays the green Meta omission and checks the WebSocket identity and clock independently", async () => {
  const previous = await museVideoFixture();
  const capture = modelPricingSections
    .extend({ protocol: z.string() })
    .parse(
      JSON.parse(
        await readFile(new URL("./fixtures/meta/realtime-voice.json", import.meta.url), "utf8"),
      ),
    );
  const id = "muse-realtime-voice-1.0";
  const kind = "catalog_meta";
  const at = "2026-12-22T12:03:06.241Z";
  const prior = await collect(previous.apply, undefined, at);
  async function apply(
    bundle: LinkedBundle,
    pricing = capture.pricing,
    protocol = capture.protocol,
  ) {
    await previous.apply(bundle);
    const rates = bundle.documents.find((d) => d.url.endsWith("/pricing-rate-limits"));
    if (!rates) throw Error("Missing tariff");
    bundle.index.body = bundle.index.body.replace("</main>", capture.models + "</main>");
    rates.body = rates.body.replace("</main>", pricing + "</main>");
    if (protocol)
      bundle.documents.push({
        url: "https://dev.meta.ai/docs/muse-realtime-voice.md",
        body: protocol,
      });
  }
  const bundle = await fixture();
  await apply(bundle);
  const guide = bundle.index.body;
  const witnesses = await discoverWitnesses(
    kind,
    guide,
    async (s) => bundle.documents.find((d) => d.url === s.url)?.body ?? "",
  );
  const evidence = JSON.stringify({ guide, witnesses });
  const rules = [pairedCatalog, pairedPricing];
  const claims = corroborate(kind, guide, witnesses);
  expect(claims.session).toMatchObject({ id, amount: "0.02" });
  confirmProducerGuide(kind, source, JSON.stringify(bundle), evidence, rules);
  expect(() =>
    confirmProducerGuide(
      kind,
      source,
      JSON.stringify(bundle).replaceAll("$0.02 per minute", "$0.20 per minute"),
      evidence,
      rules,
    ),
  ).toThrow(/changed/);
  function check(candidate: CatalogPairCandidate) {
    const assets = catalogExportAssets(candidate.catalog);
    const asset = (path: string): unknown =>
      JSON.parse(assets.find((a) => a.fileName === "providers/meta/" + path)?.source ?? "null");
    const index = asset("models/index.json");
    const models = publicRows.parse(index).models;
    const actual = modelConsumer(
      kind,
      evidence,
      index,
      asset("index.json"),
      at,
      candidate.catalog.catalog_version,
      rules,
      lookup(candidate),
    );
    expect(actual.complete).toBe(true);
    return { models, failed: actual.checks.filter((c) => !c.ok).map((c) => c.path) };
  }
  const before = check(prior);
  const identity = "/corroborated/" + id + "/model_id/" + id;
  const clock = "/corroborated/" + id + "/session_runtime/realtime";
  expect(before.failed).toEqual([identity, clock]);
  expect(identityGaps(claims, before.models)).toContainEqual({ id, status: "corroborated" });
  expect(
    identityGaps(claims, [
      ...before.models,
      { model_id: "meta/" + id, variants: [{ id_kind: "api_id", status: "active" }] },
      { model_id: id, variants: [{ id_kind: "alias", status: "active" }] },
    ]),
  ).toContainEqual({ id, status: "corroborated" });
  expect(identityGaps(corroborate(kind, guide, []), before.models)).toContainEqual({
    id,
    status: "needs_evidence",
  });
  const unpriced = await collect((bundle) => apply(bundle, ""), undefined, at);
  expect(check(unpriced).failed).toEqual([clock]);
  const noProtocol = await collect((bundle) => apply(bundle, capture.pricing, ""), undefined, at);
  expect(check(noProtocol).failed).toEqual([clock]);
  const wrong = await collect(
    (bundle) => apply(bundle, capture.pricing.replace("$0.02", "$0.20")),
    undefined,
    at,
  );
  expect(check(wrong).failed).toEqual([clock]);
  const candidate = await collect(apply, undefined, at);
  const after = check(candidate);
  expect(after.failed).toEqual([]);
  expect(identityGaps(claims, after.models)).toEqual([]);
  expect(candidate.catalog.models.find((m) => m.model_id === id)).toMatchObject({
    tasks: ["speech_to_speech"],
    modalities: { input: ["audio"], output: ["text", "audio"] },
    api_endpoints: [{ path: "/v1/voice/realtime" }],
    delivery_modes: ["streaming", "realtime"],
  });
  expect(prices(id, "session_runtime", candidate)).toEqual([
    { numerator: "1", denominator: "3000" },
  ]);
  expect(bindings(id, "session_runtime", candidate)).toMatchObject([
    {
      aggregation: "session",
      signal: { namespace: "provider", provider_id: "meta", value: "connected_seconds" },
    },
  ]);
  expect(prices(id, "input_audio", candidate)).toEqual([]);
  expect(prices("muse-voice-transcribe-1.0", "session_runtime", candidate)).toEqual([]);
  expect(
    lookup(candidate)({ provider_id: "meta", model_id: id, execution_mode: "request" }).status,
  ).not.toBe("matched");
  expect(lookup(candidate)({ provider_id: "meta", model_id: "meta/" + id }).status).toBe("unknown");
  await expect(
    collect((bundle) => apply(bundle, capture.pricing.replace("Session time", "Audio processed"))),
  ).rejects.toThrow(/session tariff/);
});

it("publishes the two separately billed Muse Video 2 durations from the exact Standard tariff", async () => {
  const capture = await museVideoFixture();
  const candidate = await collect(capture.apply, undefined, capture.observedAt);
  const model_id = "muse-video-2.0";
  expect(candidate.catalog.models.find((model) => model.model_id === model_id)).toMatchObject({
    status: "active",
    tasks: ["video_generation"],
    modalities: { input: ["text", "image", "video", "audio"], output: ["video", "audio"] },
  });
  const result = lookup(candidate)({ provider_id: "meta", model_id });
  expect(result).toMatchObject({ status: "matched", missing_conditions: [] });
  expect(result.candidates).toHaveLength(1);
  const canonicalOffer = candidate.pricing.data.books
    .flatMap(({ offers }) => offers)
    .find(({ id }) => id === result.candidates[0]?.offer.id);
  const price = {
    value: { numerator: "2", denominator: "25" },
    denomination: { kind: "fiat", currency: "USD" },
    per: { factors: [{ unit: { namespace: "kmodels", value: "second" }, power: 1 }] },
  };
  const quotes = [
    {
      meter: "input_video",
      unit: "Input video (reference_videos or previous_video); per second",
      signal: { namespace: "provider", provider_id: "meta", value: "input_video_seconds" },
    },
    {
      meter: "video_generation",
      unit: "Generated video; per second (audio track and reference images included)",
      signal: { namespace: "kmodels", value: "generated_seconds" },
    },
  ];
  expect(result.candidates[0]?.offer.terms).toMatchObject(
    quotes.map(({ meter }) => ({ kind: "rate", meter: { value: meter }, variants: [{ price }] })),
  );
  expect(canonicalOffer?.terms).toMatchObject(
    quotes.map(({ meter, unit, signal }) => ({
      kind: "rate",
      meter: { value: meter },
      variants: [
        {
          applicability: { any_of: [{ all_of: [] }] },
          observations: [
            {
              raw: { amount: "$0.08 per second", denomination: "USD", unit },
              locator: {
                kind: "fragment",
                value: "https://dev.meta.ai/docs/pricing-rate-limits#muse-video-pricing",
              },
            },
          ],
          charge_binding: { signal, aggregation: "job" },
        },
      ],
    })),
  );
  for (const { meter } of quotes) {
    expect(bindings(model_id, meter, candidate)[0]?.quantity_methods).toBeUndefined();
  }
});

it("does not infer a missing Muse Video input rate from the generated-video quote", async () => {
  const capture = await museVideoFixture();
  const candidate = await collect((bundle) =>
    capture.apply(bundle, (html) =>
      html.replace("<tr><td>Input video</td><td>$0.08 per second</td></tr>", ""),
    ),
  );
  expect(prices("muse-video-2.0", "input_video", candidate)).toEqual([]);
  expect(prices("muse-video-2.0", "video_generation", candidate)).toEqual([
    { numerator: "2", denominator: "25" },
  ]);
});

it.each([
  ["Model: muse-video-2.0.", "Model: muse-video-3.0.", /tariff scope changed/],
  ["$0.08 per second", "$0.08 per minute", /tariff row changed/],
])("rejects a contradictory Muse Video tariff change from %s to %s", async (from, to, error) => {
  const bundle = await fixture();
  const provider = baseline.catalog.providers[0];
  if (!provider) throw new Error("Missing Meta provider");
  const capture = await museVideoFixture();
  await capture.apply(bundle, (html) => html.replace(from, to));
  expect(() =>
    parseSource({ provider, source, body: JSON.stringify(bundle), observedAt: capture.observedAt }),
  ).toThrow(error);
});

it("still rejects an unreviewed hosted ID in the rate-limits table", async () => {
  const bundle = await fixture();
  const provider = baseline.catalog.providers[0];
  if (!provider) throw new Error("Missing Meta provider");
  const capture = await museVideoFixture();
  await capture.apply(
    bundle,
    undefined,
    "<tr><td>muse-video-3.0</td><td>20</td><td>None</td><td></td></tr>",
  );
  expect(() =>
    parseSource({ provider, source, body: JSON.stringify(bundle), observedAt: capture.observedAt }),
  ).toThrow("Unreviewed Meta hosted model");
});

it("preserves media units and binds billable quantities, including the frame minimum", () => {
  expect(prices("muse-image-1.0", "image_generation")).toEqual([
    { numerator: "1", denominator: "100" },
  ]);
  expect(prices("muse-voice-transcribe-1.0", "input_audio")).toEqual([
    { numerator: "1", denominator: "20000" },
  ]);
  expect(prices("sam-3.1", "input_image")).toEqual([{ numerator: "1", denominator: "400" }]);
  expect(prices("sam-3.1", "input_video")).toEqual([{ numerator: "1", denominator: "5000" }]);
  const terms = baseline.pricing.data.books.flatMap(({ offers }) =>
    offers.flatMap(({ terms }) => terms),
  );
  const frames = terms.find((term) => term.kind === "rate" && term.meter.value === "input_video");
  if (frames?.kind !== "rate") throw new Error("Missing frame rate");
  expect(frames.variants[0]?.charge_binding?.signal).toEqual({
    namespace: "provider",
    provider_id: "meta",
    value: "billed_video_frames",
  });
  expect(JSON.stringify(frames)).toContain("minimum 50");
  expect(
    baseline.catalog.models.find(({ model_id }) => model_id === "sam-3.1")?.description,
  ).toContain("at least 50 frames");
});

it("keeps text search independent of base model rates and image generation", () => {
  const search = baseline.pricing.data.books.find(({ book_key }) => book_key === "web-search");
  expect(search?.scope.kind).toBe("provider_resource");
  for (const model_id of ["muse-spark-1.3", "muse-image-1.0"])
    expect(prices(model_id, "web_search")).toEqual([]);
});

it("does not borrow hosted prices for artifacts, partners, private names or guessed suffixes", () => {
  for (const model_id of [
    "Llama-3.3-70B-Instruct",
    "muse-spark-open",
    "muse-glimmer",
    "muse-wonder-1.0-contributor",
    "muse-spark-1.1-contributor",
    "us.muse-spark-1.3",
    "my-deployment",
  ])
    expect(lookup()({ provider_id: "meta", model_id }).reason).toBe("unreviewed_id");
  const other = lookup()({ provider_id: "meta", model_id: "muse-image-1.0" }).candidates[0]?.offer
    .id;
  expect(other).toBeDefined();
  expect(
    lookup()({ provider_id: "meta", model_id: "muse-spark-1.3", offer_ref: other }).reason,
  ).toBe("no_applicable_price");
});

it("withdraws a price association when the current price declaration drops that ID", async () => {
  const candidate = await collect((bundle) => {
    const document = bundle.documents[0];
    if (!document) throw new Error("Missing pricing fixture");
    const $ = load(document.body);
    $("#muse-spark-pricing")
      .next("p")
      .find("code")
      .filter((_, node) => $(node).text() === "muse-spark-1.1")
      .remove();
    document.body = $.html();
  }, baseline);
  expect(candidate.catalog.models.some(({ model_id }) => model_id === "muse-spark-1.1")).toBe(true);
  expect(lookup(candidate)({ provider_id: "meta", model_id: "muse-spark-1.1" }).reason).toBe(
    "unreviewed_id",
  );
  expect(lookup(candidate)({ provider_id: "meta", model_id: "muse-spark-1.3" }).status).toBe(
    "matched",
  );
});

it("detects commercial drift instead of silently swapping modes or losing media accounting", async () => {
  const provider = baseline.catalog.providers[0];
  if (!provider || !source) throw new Error("Missing provider");
  for (const [from, to] of [
    ["in Standard mode;", "in Contributor mode;"],
    ["rounded down to whole seconds", "rounded up to whole minutes"],
    ["at least 50 frames", "at least 100 frames"],
    ["Video segmentation</td>", "Image segmentation</td>"],
    ["per 1M tokens", "per 1K tokens"],
    ["Over 200K input tokens (per 1M tokens)", "Over 500K input tokens (per 1M tokens)"],
    [
      "Model: <code>muse-ember-1.0</code>, in Standard mode only.",
      "Model: <code>muse-ember-1.0</code>, in Contributor mode only.",
    ],
  ]) {
    const bundle = await fixture();
    const document = bundle.documents[0];
    if (!document || !from || !to) throw new Error("Missing fixture");
    expect(document.body).toContain(from);
    document.body = document.body.replaceAll(from, to);
    expect(() =>
      parseSource({ provider, source, body: JSON.stringify(bundle), observedAt: at }),
    ).toThrow();
  }
});

it("requires each model page to establish its exact hosted availability", async () => {
  const bundle = await fixture();
  const provider = baseline.catalog.providers[0];
  if (!provider || !source) throw new Error("Missing provider");
  bundle.documents = bundle.documents.filter(({ url }) => !url.endsWith("/muse-spark"));
  expect(() =>
    parseSource({ provider, source, body: JSON.stringify(bundle), observedAt: at }),
  ).toThrow("Missing Meta model page /docs/muse-spark");
});

it("exports the same direct ID lookup to the website without protocol or audit payloads", async () => {
  const projected = await projectCatalogPair(baseline);
  const details = projected.ui.manifest.assets
    .filter(({ file_name }) => file_name.includes("/details/"))
    .flatMap((asset) =>
      websiteDetailChunkSchema
        .parse(JSON.parse(gunzipSync(compressedAsset(projected.ui.pack, asset)).toString()))
        .details.map(restoreWebsiteInferenceDetail),
    );
  const price = details.find(({ model_ref }) => model_ref === "meta/muse-spark-1.3-contributor")
    ?.inference_prices?.[0];
  if (!price) throw new Error("Missing Meta website price");
  expect(price.model_id).toBe("muse-spark-1.3-contributor");
  expect(queryWebsiteInferencePrice(price, [], at).status).toBe("matched");
  expect(price.pricing_options ?? []).toEqual([]);
  expect(JSON.stringify(price)).not.toMatch(/content_hash|invocation_target|api\.meta\.ai/);
});

it("does not carry a version-specific SAM tariff to a new hosted model version", async () => {
  const bundle = await fixture();
  const provider = baseline.catalog.providers[0];
  if (!provider || !source) throw new Error("Missing provider");
  bundle.index.body = bundle.index.body.replaceAll("sam-3.1", "sam-3.2");
  for (const document of bundle.documents)
    document.body = document.body.replaceAll("sam-3.1", "sam-3.2");
  expect(() =>
    parseSource({ provider, source, body: JSON.stringify(bundle), observedAt: at }),
  ).toThrow("tariff version changed");
});
