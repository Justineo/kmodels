import { readFile } from "node:fs/promises";
import { expect, it } from "vite-plus/test";
import { parseSource } from "../src/catalog/adapters.ts";
import { catalogRepairCandidates } from "../src/catalog/catalog-repair.ts";
import { collectProvider } from "../src/catalog/collector.ts";
import { queryWebsiteInferencePrice } from "../src/catalog/inference-price-presentation.ts";
import { compileInferencePriceMapping } from "../src/catalog/inference-pricing-compilation.ts";
import { sha256 } from "../src/catalog/io.ts";
import { manifests } from "../src/catalog/manifests.ts";
import { priceDataExport } from "../src/catalog/pricing-lookup-export.ts";
import { composeCatalogPair, coreCatalogVersion } from "../src/catalog/pricing-pair-transition.ts";
import {
  prepareCatalogPair,
  type CatalogPairCandidate,
} from "../src/catalog/pricing-publication.ts";
import { emptyPricingCatalog } from "../src/catalog/pricing-schema.ts";
import { websitePublication } from "../src/catalog/website-data.ts";
import { websiteInferencePrices } from "../src/catalog/website-inference-pricing.ts";
import { parseWebsiteCatalog } from "../src/catalog/website-runtime.ts";
import { createInferencePriceLookup, type InferencePriceResult } from "../src/pricing/inference.ts";
import type { Selector } from "../src/pricing/schema.ts";
import { restoreWebsiteInferenceDetail } from "./website-inference-detail.ts";

const provider_id = "huggingface";
const manifest = manifests.find((m) => m.provider.id === provider_id);
const source = manifest?.sources.find((s) => s.id === "huggingface-router-chat");
if (!manifest || !source) throw new Error("Missing Router Chat source");
const at = "2026-12-15T09:00:00.000Z";
const hub = await readFile(
  new URL("./fixtures/huggingface/hf-inference.json", import.meta.url),
  "utf8",
);
const chat = await readFile(
  new URL("./fixtures/huggingface/router-chat.json", import.meta.url),
  "utf8",
);
const model = "deepseek-ai/DeepSeek-V4-Pro";
const input = {
  source,
  provider: { ...manifest.provider, source_ids: [source.id] },
  observedAt: at,
};

function payload(body: string) {
  return {
    body,
    contentHash: sha256(body),
    etag: undefined,
    lastModified: undefined,
    dependencies: [],
  };
}

async function collect(body: string, previous?: CatalogPairCandidate) {
  if (!manifest) throw new Error("Missing Hugging Face provider");
  const sources = new Map([
    ["huggingface-hf-inference", payload(hub)],
    ["huggingface-router-chat", payload(body)],
  ]);
  return collectProvider(
    manifest,
    previous?.catalog,
    { sources: {} },
    at,
    undefined,
    undefined,
    sources,
  );
}

async function publish(body: string, previous?: CatalogPairCandidate) {
  const result = await collect(body, previous);
  const { provider, models, sources, coverage, warnings, pricing, attempt } = result;
  if (!pricing) throw new Error(JSON.stringify(attempt));
  const core = {
    catalog_version: coreCatalogVersion([provider]),
    generated_at: at,
    providers: [provider],
    models,
    sources,
    coverage: [coverage],
    warnings,
  };
  const pair = composeCatalogPair(
    previous?.catalog,
    core,
    previous?.pricing.data ?? emptyPricingCatalog(),
    [{ kind: "fresh", partition: pricing }],
  );
  const candidate = compileInferencePriceMapping(
    prepareCatalogPair(pair.catalog, pair.pricing),
    result.inferencePriceSources ?? [],
    previous,
  );
  const mapping = candidate.inference?.mapping;
  if (!mapping) throw new Error("Missing Router Chat inference mapping");
  const { catalog, pricing: envelope } = candidate;
  const prices = priceDataExport(catalog, envelope);
  const lookup = createInferencePriceLookup(prices, mapping);
  const query = (model_id: string, selectors: Selector[] = []) =>
    lookup({ provider_id, model_id, selectors });
  const website = () => {
    const inference = websiteInferencePrices(catalog, envelope, mapping);
    const web = websitePublication(catalog, envelope.data, "a".repeat(64), inference);
    return { rows: parseWebsiteCatalog(web.catalog, web.pricing).models, details: web.details };
  };
  return { candidate, query, website, attempt };
}

function chargeSignals({ pricing }: CatalogPairCandidate, meter?: string) {
  const terms = pricing.data.books.flatMap((book) => book.offers.flatMap((offer) => offer.terms));
  return new Set(
    terms.flatMap((term) =>
      term.kind === "rate" && (meter === undefined || term.meter.value === meter)
        ? term.variants.map((v) => v.charge_binding?.signal.value)
        : [],
    ),
  );
}

function condition(dimension: "route_provider" | "operation", value: string): Selector {
  return {
    kind: "categorical",
    dimension: { namespace: "kmodels", value: dimension },
    value: { namespace: "provider", provider_id, value },
  };
}

function amounts(result: InferencePriceResult) {
  return result.candidates.flatMap(({ offer }) =>
    offer.terms.flatMap((t) =>
      t.kind === "rate"
        ? t.variants.map((v) => [t.meter.value, v.price.value.numerator, v.price.value.denominator])
        : [],
    ),
  );
}

it("publishes chat routes and all four token meters without choosing the cheapest or first provider", async () => {
  const { candidate, query, website } = await publish(chat);
  const row = candidate.catalog.models.find((m) => m.model_id === model);
  expect(row).toMatchObject({
    service_families: ["Router Chat"],
    tasks: ["text_generation"],
    status: "active",
    api_endpoints: [{ path: "/v1/chat/completions" }],
    limits: { context_tokens: 1048576 },
    capabilities: { tool_call: true, structured_output: "unknown" },
  });
  expect(row?.limits.max_output_tokens).toBeUndefined();
  for (const id of [model, model + ":cheapest", model + ":fastest"]) {
    expect(query(id)).toMatchObject({
      status: "candidates",
      missing_conditions: [{ value: "route_provider" }],
    });
  }
  const pin = model + ":deepinfra";
  const selected = query(pin);
  expect(selected.status).toBe("matched");
  const rates = amounts(selected);
  expect(rates).toHaveLength(3);
  expect(rates).toEqual(
    expect.arrayContaining([
      ["cache_read_text", "1", "10000000"],
      ["input_text", "13", "10000000"],
      ["output_text", "13", "5000000"],
    ]),
  );
  expect(amounts(query(model, [condition("route_provider", "deepinfra")]))).toEqual(rates);
  expect(query(pin, [condition("route_provider", "azure")]).reason).toBe("incompatible_conditions");
  expect(query(pin, [condition("operation", "embeddings")]).reason).toBe("incompatible_conditions");
  expect(query(model + ":unlisted").reason).toBe("unreviewed_id");
  expect(query(model + ":preferred").reason).toBe("unreviewed_id");
  expect(amounts(query("moonshotai/Kimi-K3.1-Pro:amazon-bedrock"))).toContainEqual([
    "cache_write_text",
    "11",
    "2000000",
  ]);
  expect(chargeSignals(candidate)).toEqual(
    new Set([
      "uncached_input_tokens",
      "output_tokens",
      "cached_input_tokens",
      "cache_write_tokens",
    ]),
  );

  const { rows, details } = website();
  expect(rows.find((m) => m.model_id === model)?.pricing.outcome).toBe("offers");
  expect(rows.find((m) => m.model_id === "org/model-1")?.pricing).toMatchObject({
    outcome: "unknown",
    status: { label: "Unknown", description: expect.stringContaining("compute time") },
  });
  expect(query("org/model-1").reason).toBe("unreviewed_id");
  const uiPrice = details
    .flatMap((c) => c.details.map(restoreWebsiteInferenceDetail))
    .find((m) => m.model_ref === row?.uid)
    ?.inference_prices?.find((p) => p.model_id === pin);
  if (!uiPrice) throw new Error("Missing pinned UI price");
  expect(queryWebsiteInferencePrice(uiPrice, [], at).status).toBe("matched");
  expect(
    queryWebsiteInferencePrice(uiPrice, [condition("route_provider", "azure")], at).status,
  ).toBe("unknown");
});

function router(providers: unknown[]) {
  return JSON.stringify({
    object: "list",
    data: [{ id: "org/model-1", object: "model", providers }],
  });
}
const live = { provider: "new-backend", status: "live", pricing: { input: 2, output: 4 } };

it("keeps both sources on the same ID, removes withdrawn routes and never prices HF Inference from chat", async () => {
  const combined = await publish(router([live, { ...live, provider: "broken", status: "error" }]));
  const rows = combined.candidate.catalog.models.filter((m) => m.model_id === "org/model-1");
  expect(rows).toHaveLength(1);
  expect(rows[0]?.service_families).toEqual(["HF Inference", "Router Chat"]);
  expect(rows[0]?.updated_date).toBe("2026-07-20");
  expect(rows[0]?.routes?.map((r) => r.provider)).toEqual([
    "hf-inference",
    "hf-inference",
    "new-backend",
  ]);
  expect(combined.query("org/model-1:new-backend").status).toBe("matched");
  expect(combined.query("org/model-1:broken").reason).toBe("unreviewed_id");
  expect(combined.query("org/model-1:hf-inference").reason).toBe("unreviewed_id");
  expect(() =>
    combined.query("org/model-1", [condition("route_provider", "hf-inference")]),
  ).toThrow("Unregistered categorical value");
  const next = await publish(chat, combined.candidate);
  expect(
    next.candidate.catalog.models.find((m) => m.model_id === "org/model-1")?.service_families,
  ).toEqual(["HF Inference"]);
  expect(next.query("org/model-1:new-backend").reason).toBe("unreviewed_id");
  expect(next.query("org/model-1").reason).toBe("unreviewed_id");
  const failed = await collect(router([{ ...live, status: "error" }]), next.candidate);
  expect(failed.coverage.status).toBe("stale");
  expect(failed.models.map((m) => m.uid)).toEqual(next.candidate.catalog.models.map((m) => m.uid));
});

it("keeps partial and unfamiliar prices local to the affected backend and signals unsupported cells", async () => {
  const { query, attempt } = await publish(
    router([
      live,
      { provider: "other", status: "live", pricing: { input: "bad", output: 1, future_meter: 2 } },
      { provider: "missing", status: "live" },
      { ...live, provider: "changed", pricing: { ...live.pricing, currency: "EUR" } },
    ]),
  );
  expect(query("org/model-1:new-backend").status).toBe("matched");
  expect(amounts(query("org/model-1:other"))).toEqual([["output_text", "1", "1000000"]]);
  expect(amounts(query("org/model-1:missing"))).toEqual([]);
  expect(amounts(query("org/model-1:changed"))).toEqual([]);
  expect(
    catalogRepairCandidates({
      schema_version: 2,
      generated_at: at,
      providers: [{ provider_id, signals: [], attempt }],
    }),
  ).toContainEqual(
    expect.objectContaining({
      source_id: source.id,
      trigger: "source_pricing_structure",
      reconciliation_reasons: { unsupported_pricing_cell_preserved: 3 },
      repair_subjects_sha256: expect.stringMatching(/^[0-9a-f]{64}$/),
    }),
  );
});

it("keeps a live model without a tariff unknown and binds cached quantities only where quoted", async () => {
  const gap = {
    id: "org/unknown",
    object: "model",
    providers: [{ provider: "unpriced", status: "live" }],
  };
  const priced = {
    id: "org/served",
    object: "model",
    providers: [
      live,
      { ...live, provider: "cache", pricing: { ...live.pricing, input_cache_read: 0.5 } },
      { provider: "promo", status: "live", is_free: true },
    ],
  };
  const { candidate, query, website } = await publish(
    JSON.stringify({ object: "list", data: [gap, priced] }),
  );
  const { rows } = website();
  const unpriced = rows.find((r) => r.model_id === gap.id);
  expect(unpriced?.pricing.outcome).toBe("unknown");
  expect(unpriced?.pricing.status?.description).not.toContain("compute time");
  expect(query("org/unknown:unpriced").status).toBe("unknown");
  expect(chargeSignals(candidate, "input_text")).toEqual(
    new Set(["input_tokens", "uncached_input_tokens"]),
  );
  const promo = query("org/served:promo");
  expect(promo.status).toBe("matched");
  expect(amounts(promo)).toEqual([]);
});

it("keeps literal decimals and distinguishes promotional zero from conflicting or absent amounts", () => {
  const body = router([
    { ...live, pricing: { input: 1e-7, output: 12345 } },
    { ...live, provider: "free", is_free: true, pricing: { input: 0, output: 0 } },
    { ...live, provider: "conflict", is_free: true },
  ]).replace("12345", "1.234567890123456789");
  const row = parseSource({ ...input, body }).models[0];
  expect(row?.price_facts.map((p) => p.price)).toEqual([
    "0",
    "0",
    "0.0000001",
    "1.234567890123456789",
  ]);
  expect(row?.price_facts[0]?.raw_validity).toContain("is_free: true");
  expect(row?.raw_price_facts.map((p) => p.reason)).toEqual([
    "conflicting_values",
    "conflicting_values",
  ]);
  expect(() => parseSource({ ...input, body: router([live, live]) })).toThrow(
    "Ambiguous Router Chat provider",
  );
  expect(() =>
    parseSource({ ...input, body: router([{ ...live, provider: "cheapest" }]) }),
  ).toThrow("Ambiguous Router Chat provider");
});

it("distinguishes absent rates from malformed promotional pricing", () => {
  const body = router([
    { ...live, provider: "missing", pricing: null },
    { ...live, provider: "malformed", pricing: [], is_free: true },
    { ...live, provider: "promo", pricing: {}, is_free: true },
  ]);
  const row = parseSource({ ...input, body }).models[0];
  expect(row?.state_facts).toMatchObject([
    { state: "free", conditions: { route_provider: "promo" } },
  ]);
  expect(row?.raw_price_facts).toHaveLength(4);
  for (const fact of row?.raw_price_facts ?? []) {
    expect(fact.reason).toBe(
      fact.conditions.route_provider === "missing" ? "unknown_amount" : "unsupported_structure",
    );
  }
});
