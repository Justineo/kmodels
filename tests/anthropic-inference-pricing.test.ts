import { readFile } from "node:fs/promises";
import { gunzipSync } from "node:zlib";
import { expect, it, vi } from "vite-plus/test";
import { checkPrices, confirmProducerGuide } from "../scripts/audit-publication.ts";
import { reviewedPublicSource } from "../src/catalog/public-evidence.ts";
import * as priceRows from "../src/catalog/anthropic-price-row.ts";
import { anthropicBundle, anthropicCardsBundle } from "./anthropic-fixture.ts";
import { collectProvider } from "../src/catalog/collector.ts";
import { fetchSource } from "../src/catalog/fetch.ts";
import { manifests } from "../src/catalog/manifests.ts";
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
import type { Selector } from "../src/pricing/schema.ts";
import { projectCatalogPair } from "../src/catalog/projections.ts";
import { compressedAsset } from "../src/catalog/asset-pack.ts";
import {
  websiteDetailChunkSchema,
  websiteOfferChunkSchema,
} from "../src/catalog/website-schema.ts";
import { queryWebsiteInferencePrice } from "../src/catalog/inference-price-presentation.ts";
import { restoreWebsiteInferenceDetail } from "./website-inference-detail.ts";
import { renderComponent } from "./render-component.ts";
import InferencePrices from "../src/components/InferencePrices.vue";
import type { Catalog } from "../src/catalog/schema.ts";

vi.mock("../src/catalog/fetch.ts", async (importOriginal) => ({
  ...(await importOriginal<typeof import("../src/catalog/fetch.ts")>()),
  fetchSource: vi.fn(),
}));
const at = "2026-07-21T00:00:00.000Z";
type Bundle = Awaited<ReturnType<typeof anthropicBundle>>;
async function collect(
  change?: (bundle: Bundle) => void,
  previous?: CatalogPairCandidate,
  cards?: Awaited<ReturnType<typeof anthropicCardsBundle>>,
) {
  const manifest = manifests.find(({ provider }) => provider.id === "anthropic");
  const source = manifest?.sources.find(({ id }) => id === "anthropic-models");
  if (!manifest || !source) throw new Error("Missing Anthropic source");
  const bundle = await anthropicBundle();
  for (const doc of bundle.documents) {
    const file = doc.url.endsWith("/model-ids-and-versions.md")
      ? "invocation-model-ids.md"
      : doc.url.endsWith("/batch-processing.md")
        ? "inference-batch-ids.md"
        : undefined;
    if (file)
      doc.body = await readFile(new URL(`./fixtures/anthropic/${file}`, import.meta.url), "utf8");
  }
  change?.(bundle);
  const body = JSON.stringify(bundle);
  const cardSource = manifest.sources.find(({ id }) => id === "anthropic-model-cards");
  vi.mocked(fetchSource).mockImplementation(async (source) => ({
    body: source.id === "anthropic-model-cards" ? JSON.stringify(cards) : body,
    contentHash: sha256(source.id === "anthropic-model-cards" ? JSON.stringify(cards) : body),
    etag: undefined,
    lastModified: undefined,
    dependencies: [],
  }));
  const result = await collectProvider(
    { ...manifest, sources: cards && cardSource ? [source, cardSource] : [source] },
    previous?.catalog,
    { sources: {} },
    at,
  );
  if (!result.pricing) throw new Error(JSON.stringify(result.attempt));
  const core: Catalog = {
    catalog_version: coreCatalogVersion([result.provider]),
    generated_at: at,
    providers: [result.provider],
    models: result.models,
    sources: result.sources,
    coverage: [result.coverage],
    warnings: result.warnings,
  };
  const composed = composeCatalogPair(
    previous?.catalog,
    core,
    previous?.pricing.data ?? emptyPricingCatalog(),
    [{ kind: "fresh", partition: result.pricing }],
  );
  return compileInferencePriceMapping(
    prepareCatalogPair(composed.catalog, composed.pricing),
    result.inferencePriceSources ?? [],
    previous,
  );
}
function select(key: "speed" | "inference_geo", value: string): Selector {
  return {
    kind: "categorical",
    dimension: { namespace: "kmodels", value: key },
    value: { namespace: "provider", provider_id: "anthropic", value },
  };
}
const selectors: Selector[] = [
  select("speed", "standard"),
  select("inference_geo", "global"),
  {
    kind: "decimal",
    dimension: { namespace: "kmodels", value: "cache_ttl_seconds" },
    value: "300",
    unit: { factors: [{ unit: { namespace: "kmodels", value: "second" }, power: 1 }] },
  },
];
function lookup(candidate: CatalogPairCandidate) {
  return createInferencePriceLookup(
    priceDataExport(candidate.catalog, candidate.pricing),
    candidate.inference?.mapping,
  );
}
function offer(candidate: CatalogPairCandidate, key: string) {
  const found = candidate.pricing.data.books.flatMap((book) =>
    book.offers.filter(
      (offer) =>
        offer.source_contexts?.some((context) => context.key === key) &&
        (offer.model_refs ?? book.scope.model_refs).includes("anthropic/claude-opus-4-7"),
    ),
  )[0];
  if (!found) throw new Error(`Missing ${key} offer`);
  return found.id;
}
const kind = "anthropic_token_rates";
const source = reviewedPublicSource("anthropic-models");
const guide = JSON.stringify({
  index: {
    url: source.url,
    body: [
      "## Latest models",
      "| Feature | Claude Opus 4.7 | Claude Future 6 |",
      "|---|---|---|",
      "| Claude API ID | `claude-opus-4-7` | `claude-future-6` |",
      "| [Pricing](https://platform.claude.com/docs/en/about-claude/pricing) | $5 / input MTok, $25 / output MTok | From $1 / input MTok, $2 / output MTok |",
      "Base price per million tokens. Batch API requests are 50% off.",
    ].join("\n"),
  },
  documents: [
    {
      url: "https://platform.claude.com/docs/en/about-claude/pricing.md",
      body: [
        "All prices are in USD.",
        "## Model pricing",
        "| Model | Output tokens | New field | Base input tokens |",
        "|---|---|---|---|",
        "| Claude Opus 4.7 | $25 / MTok | $99 / MTok | $5.00 / MTok |",
        "| Claude Future 6 | $2 / MTok | $99 / MTok | $1 / MTok |",
        "### Data residency pricing",
        "For Claude 4.6 and later models, Global routing (the default) uses standard pricing.",
        "### Batch processing",
        "| Model | Batch input | Batch output |",
        "|---|---|---|",
        "| Claude Opus 4.7 | $2.50 / MTok | $12.50 / MTok |",
      ].join("\n"),
    },
  ],
});
function failures(result: ReturnType<typeof checkPrices>) {
  return result.checks.filter((c) => !c.ok).map((c) => c.path);
}

it("checks new direct prices and withholds conflicting, conditional or ambiguous evidence", async () => {
  const original = lookup(await collect());
  const check = (body: string) => checkPrices(kind, original, body);
  const control = check(guide);
  expect(control.checks).toHaveLength(4);
  expect(control.checks.every((c) => c.ok)).toBe(true);
  expect(failures(check(guide.replace("From $1", "$1")))).toEqual([
    "/public_token_rates/claude-future-6/request/input_text",
    "/public_token_rates/claude-future-6/request/output_text",
  ]);
  const conflict = guide.replace("$5.00", "$99");
  expect(check(conflict).checks.map((c) => c.path)).toEqual([
    "/public_token_rates/claude-opus-4-7/request/output_text",
    "/public_token_rates/claude-opus-4-7/batch/output_text",
  ]);
  expect(() => confirmProducerGuide(kind, source, conflict, guide)).toThrow("changed");
  expect(check(guide.replace("Claude API ID", "Amazon Bedrock ID")).complete).toBe(false);
  expect(check(guide.replace("in USD", "in EUR")).complete).toBe(false);
  expect(check(guide.replace("4.6 and later", "4.8 and later")).complete).toBe(false);
  expect(check(guide.replace("claude-future-6", "claude-opus-4-7")).complete).toBe(false);
});

it("detects a missing speed condition even when the published price is unchanged", async () => {
  const original = lookup(await collect());
  const missingScope = checkPrices(
    kind,
    (query) => {
      const result = structuredClone(original(query));
      if (query.meter?.value === "input_text" && query.execution_mode === "request") {
        for (const term of result.candidates[0]?.offer.terms ?? []) {
          if (term.kind !== "rate") continue;
          for (const rate of term.variants)
            for (const scope of rate.applicability.any_of)
              scope.all_of = scope.all_of.filter((c) => c.dimension.value !== "speed");
        }
      }
      return result;
    },
    guide,
  );
  expect(failures(missingScope)).toEqual([
    "/public_token_rates/claude-opus-4-7/request/input_text",
  ]);
});

it("finds a first-publication rate inversion without relying on the production parser", async () => {
  const parse = priceRows.anthropicPriceRow;
  const fault = vi.spyOn(priceRows, "anthropicPriceRow").mockImplementation((...args) => {
    const row = parse(...args);
    if (args[0] === "base")
      for (const rate of row.rates) {
        if (rate.meter === "input_text") rate.meter = "output_text";
        else if (rate.meter === "output_text") rate.meter = "input_text";
      }
    return row;
  });
  try {
    const broken = lookup(await collect());
    expect(failures(checkPrices(kind, broken, guide))).toEqual([
      "/public_token_rates/claude-opus-4-7/request/input_text",
      "/public_token_rates/claude-opus-4-7/request/output_text",
    ]);
  } finally {
    fault.mockRestore();
  }
});

it("publishes direct ID/alias prices and distinguishes Messages from Batch without assuming a plan", async () => {
  const candidate = await collect();
  const query = lookup(candidate);
  const ambiguousPlan = query({
    provider_id: "anthropic",
    model_id: "claude-opus-legacy",
    selectors,
  });
  expect(ambiguousPlan.status).toBe("candidates");
  expect(ambiguousPlan.requires_offer_choice).toBe(false);
  expect(ambiguousPlan.execution_modes).toEqual(["batch", "request"]);
  expect(ambiguousPlan.requires_execution_mode_choice).toBe(true);
  expect(new Set(ambiguousPlan.candidates.map(({ offer }) => offer.offer_key))).toEqual(
    new Set(["public"]),
  );
  for (const [key, denominator] of [
    ["sync", "200000"],
    ["batch", "400000"],
  ]) {
    const result = query({
      provider_id: "anthropic",
      model_id: "claude-opus-legacy",
      selectors,
      execution_mode: key === "batch" ? "batch" : "request",
    });
    expect(result.status).toBe("matched");
    expect(result.requires_offer_choice).toBe(false);
    expect(
      result.candidates.flatMap(({ offer }) =>
        offer.terms.flatMap((term) =>
          term.kind === "rate" && term.meter.value === "input_text"
            ? term.variants.map(({ price }) => price.value)
            : [],
        ),
      ),
    ).toEqual([{ numerator: "1", denominator }]);
  }
  const result = query({
    provider_id: "anthropic",
    model_id: "claude-opus-4-7",
    selectors,
    offer_ref: offer(candidate, "sync"),
    execution_mode: "request" as const,
  });
  expect(result.candidates[0]?.model_ref).toBe("anthropic/claude-opus-4-7");
  expect(
    candidate.inference?.mapping.rules.every(({ fixed_selectors }) =>
      fixed_selectors.every((selector) => selector.dimension.value === "execution"),
    ),
  ).toBe(true);
  expect(query({ provider_id: "anthropic", model_id: "us.claude-opus-4-7" }).reason).toBe(
    "unreviewed_id",
  );
  expect(
    query({ provider_id: "anthropic", model_id: "claude-opus-4-7", offer_ref: "0".repeat(64) })
      .reason,
  ).toBe("no_applicable_price");
});
it("joins an independently collected reference-card alias to its existing public tariff", async () => {
  const cards = await anthropicCardsBundle();
  const candidate = await collect(
    (bundle) => {
      bundle.index.body +=
        "\n| Feature | Claude Opus 4.5 |\n| --- | --- |\n| Claude API ID | claude-opus-4-5-20251101 |\n";
      const pricing = bundle.documents.find(({ url }) => url.endsWith("/pricing.md"));
      if (!pricing) throw new Error("Missing pricing fixture");
      pricing.body +=
        "\n| Model | Base Input Tokens | 5m Cache Writes | 1h Cache Writes | Cache Hits & Refreshes | Output Tokens |\n| --- | --- | --- | --- | --- | --- |\n| Claude Opus 4.5 | $5 / MTok | $6.25 / MTok | $10 / MTok | $0.50 / MTok | $25 / MTok |\n";
    },
    undefined,
    cards,
  );
  const result = lookup(candidate)({
    provider_id: "anthropic",
    model_id: "claude-opus-4-5",
    execution_mode: "request",
    selectors,
  });
  expect(result.status).toBe("matched");
  expect(result.candidates[0]?.model_ref).toBe("anthropic/claude-opus-4-5-20251101");
  expect(result.candidates[0]?.evidence).toContainEqual(
    expect.objectContaining({ source_ref: "anthropic-model-cards" }),
  );
  expect(
    candidate.catalog.models.find(({ model_id }) => model_id === "claude-opus-4-5-20251101")
      ?.limits,
  ).toMatchObject({ context_tokens: 200000, max_output_tokens: 64000 });
  const projected = await projectCatalogPair(candidate);
  const detail = projected.ui.manifest.assets
    .filter(({ file_name }) => file_name.includes("/details/"))
    .flatMap((asset) =>
      websiteDetailChunkSchema
        .parse(JSON.parse(gunzipSync(compressedAsset(projected.ui.pack, asset)).toString()))
        .details.map(restoreWebsiteInferenceDetail),
    )
    .find(({ model_ref }) => model_ref === "anthropic/claude-opus-4-5-20251101");
  const price = detail?.inference_prices?.find(({ model_id }) => model_id === "claude-opus-4-5");
  if (!price) throw new Error("Missing card alias projection");
  expect(queryWebsiteInferencePrice(price, selectors, at, undefined, "request").status).toBe(
    "matched",
  );
});
it("selects model-scoped cache-hit multipliers through portable and website consumers", async () => {
  const native = await readFile(
    new URL("./fixtures/anthropic/cache-hit-multipliers.md", import.meta.url),
    "utf8",
  );
  const candidate = await collect((bundle) => {
    const pricing = bundle.documents.find(({ url }) => url.endsWith("/pricing.md"));
    if (!pricing) throw new Error("Missing pricing fixture");
    pricing.body =
      pricing.body.replace("0.1x base input price", "0.1x base input price on most models") +
      "\n" +
      native.replaceAll("Claude Opus 5.5", "Claude Opus 4.7");
  });
  const ttl = selectors[2];
  if (!ttl) throw new Error("Missing TTL selector");
  const selected = [select("speed", "fast"), select("inference_geo", "us"), ttl];
  const result = lookup(candidate)({
    provider_id: "anthropic",
    model_id: "claude-opus-4-7",
    execution_mode: "request",
    selectors: selected,
  });
  expect(result.status).toBe("matched");
  expect(
    result.candidates.flatMap(({ offer }) =>
      offer.terms.flatMap((term) =>
        term.kind === "rate" && term.meter.value === "cache_read_text"
          ? term.variants.map(({ price }) => price.value)
          : [],
      ),
    ),
  ).toEqual([{ numerator: "11", denominator: "20000000" }]);
  const projected = await projectCatalogPair(candidate);
  const detail = projected.ui.manifest.assets
    .filter(({ file_name }) => file_name.includes("/details/"))
    .flatMap((asset) =>
      websiteDetailChunkSchema
        .parse(JSON.parse(gunzipSync(compressedAsset(projected.ui.pack, asset)).toString()))
        .details.map(restoreWebsiteInferenceDetail),
    )
    .find(({ model_ref }) => model_ref === "anthropic/claude-opus-4-7");
  const price = detail?.inference_prices?.find(({ model_id }) => model_id === "claude-opus-4-7");
  if (!price) throw new Error("Missing website tariff");
  expect(queryWebsiteInferencePrice(price, selected, at, undefined, "request").status).toBe(
    "matched",
  );
});
it("uses the same selected offer in public static output and the interactive UI", async () => {
  const candidate = await collect();
  const projected = await projectCatalogPair(candidate);
  const parseAsset = (asset: (typeof projected.ui.manifest.assets)[number]) =>
    JSON.parse(gunzipSync(compressedAsset(projected.ui.pack, asset)).toString("utf8"));
  const details = projected.ui.manifest.assets
    .filter(({ file_name }) => file_name.includes("/details/"))
    .flatMap((asset) => websiteDetailChunkSchema.parse(parseAsset(asset)).details)
    .map(restoreWebsiteInferenceDetail);
  const offers = projected.ui.manifest.assets
    .filter(({ file_name }) => file_name.includes("/offers/"))
    .flatMap((asset) => websiteOfferChunkSchema.parse(parseAsset(asset)).offers);
  const detail = details.find(({ model_ref }) => model_ref === "anthropic/claude-opus-4-7");
  const id = detail?.inference_prices?.find(({ model_id }) => model_id === "claude-opus-legacy");
  if (!id) throw new Error("Missing alias projection");
  for (const key of ["sync", "batch"]) {
    const publicResult = lookup(candidate)({
      provider_id: "anthropic",
      model_id: id.model_id,
      selectors,
      offer_ref: offer(candidate, key),
      execution_mode: key === "batch" ? "batch" : "request",
    });
    const ui = queryWebsiteInferencePrice(
      id,
      selectors,
      at,
      undefined,
      key === "batch" ? "batch" : "request",
    );
    expect(ui.status).toBe(publicResult.status);
    expect(ui.candidates.map(({ offer_ref }) => offer_ref)).toEqual(
      publicResult.candidates.map(({ offer }) => offer.id),
    );
  }
  const html = await renderComponent(InferencePrices, {
    modelRef: detail?.model_ref,
    prices: detail?.inference_prices,
    offers,
  });
  expect(html).toMatch(/<label\b[^>]*>Request mode<\/label>/);
  const usageGroups = [...html.matchAll(/<fieldset\b[^>]*>[\s\S]*?<\/fieldset>/g)].filter(
    ([group]) => /<legend\b[^>]*>Usage conditions<\/legend>/.test(group),
  );
  expect(usageGroups).toHaveLength(1);
  expect(usageGroups[0]?.[0]).toContain("Request mode");
  expect(usageGroups[0]?.[0]).toContain("inference-price-selector-");
  expect(html).toMatch(/<span\b[^>]*>Request<\/span>/);
  expect(html).toContain("Batch");
  expect(html).toContain("Speed");
  expect(html).toContain('role="radiogroup"');
  expect(html).not.toMatch(/type="radio"[^>]*checked/);
  expect(html).toContain("Cache TTL");
  expect(html).not.toContain("Message Batches");
  expect(html).not.toContain("Inspect target");
  expect(JSON.stringify(id)).not.toContain("content_hash");
});

it("keeps TTL selectable after geography and resolves unit prices without quantities", async () => {
  const candidate = await collect();
  const query = lookup(candidate);
  const base = {
    provider_id: "anthropic",
    model_id: "claude-opus-4-7",
    evaluated_at: at,
    execution_mode: "request" as const,
  };
  const ttlDimension = { namespace: "kmodels", value: "cache_ttl_seconds" };
  const pending = query({ ...base, selectors: [select("speed", "standard")] });
  expect(pending.missing_conditions).toEqual(
    expect.arrayContaining([ttlDimension, { namespace: "kmodels", value: "inference_geo" }]),
  );
  for (const geo of ["global", "us"]) {
    const scoped = [select("speed", "standard"), select("inference_geo", geo)];
    expect(query({ ...base, selectors: scoped }).missing_conditions).toEqual([ttlDimension]);
    const input = query({
      ...base,
      selectors: scoped,
      meter: { namespace: "kmodels", value: "input_text" },
    });
    expect(input.status).toBe("matched");
    expect(input.missing_conditions).toEqual([]);
    expect(
      input.candidates
        .flatMap(({ offer }) => offer.terms)
        .every((term) => term.kind === "rate" && term.meter.value === "input_text"),
    ).toBe(true);
    for (const [ttl, denominator] of [
      ["300", "160000"],
      ["3600", "100000"],
    ] as const) {
      const selected: Selector[] = [
        ...scoped,
        {
          kind: "decimal",
          dimension: { namespace: "kmodels", value: "cache_ttl_seconds" },
          value: ttl,
          unit: { factors: [{ unit: { namespace: "kmodels", value: "second" }, power: 1 }] },
        },
      ];
      const result = query({
        ...base,
        selectors: selected,
        meter: { namespace: "kmodels", value: "cache_write_text" },
      });
      expect(result.status).toBe("matched");
      expect(result.missing_conditions).toEqual([]);
      const terms = result.candidates.flatMap(({ offer }) => offer.terms);
      expect(terms).toHaveLength(1);
      expect(terms[0]).toMatchObject({
        kind: "rate",
        variants: [
          {
            price: {
              value:
                geo === "global"
                  ? { numerator: "1", denominator }
                  : { numerator: "11", denominator: String(Number(denominator) * 10) },
            },
          },
        ],
      });
      expect(
        query({
          ...base,
          selectors: selected.toReversed(),
          meter: { namespace: "kmodels", value: "cache_write_text" },
        }),
      ).toMatchObject({
        status: result.status,
        missing_conditions: [],
        candidates: result.candidates.map(({ offer }) => ({ offer })),
      });
    }
  }
});
it("moves or withdraws explicit aliases independently of equal prices or retained display aliases", async () => {
  const previous = await collect();
  const moved = await collect((bundle) => {
    bundle.index.body = bundle.index.body
      .split("\n")
      .map((line) =>
        !line.includes("**Claude API alias**")
          ? line
          : line.includes("claude-fable-5")
            ? line.replace("claude-opus-4-8", "claude-opus-legacy")
            : line.replace("claude-opus-legacy", "claude-opus-4-7"),
      )
      .join("\n");
  }, previous);
  expect(
    lookup(moved)({ provider_id: "anthropic", model_id: "claude-opus-legacy" }).candidates[0]
      ?.model_ref,
  ).toBe("anthropic/claude-opus-4-8");
  const withdrawn = await collect((bundle) => {
    bundle.index.body = bundle.index.body.replaceAll(
      "**Claude API alias**",
      "**Historical label**",
    );
  }, moved);
  expect(
    lookup(withdrawn)({ provider_id: "anthropic", model_id: "claude-opus-legacy" }).reason,
  ).toBe("unreviewed_id");
});
it.each(["identity", "batch"])(
  "withdraws only associations whose %s meaning is no longer evidenced",
  async (kind) => {
    const previous = await collect();
    const candidate = await collect((bundle) => {
      for (const doc of bundle.documents)
        doc.body =
          kind === "identity"
            ? doc.body.replace(
                "When you use a model ID in an API request, the underlying model remains constant for the lifetime of that ID.",
                "The identifier meaning has changed.",
              )
            : doc.body.replace("object with the standard", "object with different");
    }, previous);
    const result = lookup(candidate)({
      provider_id: "anthropic",
      model_id: "claude-opus-4-7",
      selectors,
    });
    if (kind === "identity") expect(result.reason).toBe("unreviewed_id");
    else {
      expect(result.status).toBe("matched");
      expect(result.candidates.map(({ offer }) => offer.offer_key)).toEqual(["public"]);
    }
    expect(candidate.pricing.data.books.length).toBeGreaterThan(0);
  },
);

it("requires served speed rather than deriving it from a requested mode or model ID", async () => {
  const candidate = await collect();
  const query = lookup(candidate);
  const scope = {
    provider_id: "anthropic",
    model_id: "claude-opus-4-7",
    offer_ref: offer(candidate, "sync"),
    execution_mode: "request" as const,
  };
  expect(
    query({ ...scope, selectors: selectors.filter(({ dimension }) => dimension.value !== "speed") })
      .missing_conditions,
  ).toContainEqual({ namespace: "kmodels", value: "speed" });
  const fast = query({
    ...scope,
    selectors: selectors.map((value) =>
      value.dimension.value === "speed" ? select("speed", "fast") : value,
    ),
  });
  expect(fast.status).toBe("matched");
  expect(
    fast.candidates.flatMap(({ offer }) =>
      offer.terms.flatMap((term) =>
        term.kind === "rate" && term.meter.value === "input_text"
          ? term.variants.map(({ price }) => price.value)
          : [],
      ),
    ),
  ).toEqual([{ numerator: "1", denominator: "100000" }]);
});

it("retains conflicting alias owners and excludes placeholder aliases", async () => {
  const candidate = await collect((bundle) => {
    bundle.index.body = bundle.index.body
      .split("\n")
      .map((line) =>
        line.includes("**Claude API alias**") && line.includes("claude-fable-5")
          ? line.replace("claude-opus-4-8", "claude-opus-legacy").replace("claude-fable-5", "N/A")
          : line,
      )
      .join("\n");
  });
  expect(
    lookup(candidate)({
      provider_id: "anthropic",
      model_id: "claude-opus-legacy",
      offer_ref: offer(candidate, "sync"),
      execution_mode: "request" as const,
    }).reason,
  ).toBe("ambiguous_identity");
  expect(lookup(candidate)({ provider_id: "anthropic", model_id: "N/A" }).reason).toBe(
    "unreviewed_id",
  );
});
