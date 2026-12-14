import { readFile } from "node:fs/promises";
import { gunzipSync } from "node:zlib";
import { expect, it, vi } from "vite-plus/test";
import { linkedBundleSchema } from "../src/catalog/bundle.ts";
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
import type { Selector } from "../src/pricing/schema.ts";
import { projectCatalogPair } from "../src/catalog/projections.ts";
import { compressedAsset } from "../src/catalog/asset-pack.ts";
import { websiteDetailChunkSchema } from "../src/catalog/website-schema.ts";
import { queryWebsiteInferencePrice } from "../src/catalog/inference-price-presentation.ts";
import { restoreWebsiteInferenceDetail } from "./website-inference-detail.ts";
import type { Catalog } from "../src/catalog/schema.ts";

vi.mock("../src/catalog/fetch.ts", async (importOriginal) => ({
  ...(await importOriginal<typeof import("../src/catalog/fetch.ts")>()),
  fetchSource: vi.fn(),
}));
const at = "2026-07-21T00:00:00.000Z";
const fixture = (file: string) =>
  readFile(new URL(`./fixtures/openai/${file}`, import.meta.url), "utf8");
type Bundle = ReturnType<typeof linkedBundleSchema.parse>;
interface CollectionFixture {
  catalog: Bundle;
  pricing: string;
  observedAt: string;
  residency?: string;
  changelog?: string;
}
async function collect(
  change?: (input: CollectionFixture) => void,
  previous?: CatalogPairCandidate,
) {
  const manifest: ProviderManifest | undefined = manifests.find(
    ({ provider }) => provider.id === "openai",
  );
  if (!manifest) throw new Error("Missing OpenAI manifest");
  const input: CollectionFixture = {
    catalog: linkedBundleSchema.parse(JSON.parse(await fixture("catalog.json"))),
    pricing: (await fixture("pricing.md")) + "\n" + (await fixture("fixed-search.md")),
    observedAt: at,
  };
  change?.(input);
  const catalogSource = manifest.sources.find(({ id }) => id === "openai-models");
  const pricingSource = manifest.sources.find(({ id }) => id === "openai-pricing");
  if (!catalogSource || !pricingSource) throw new Error("Missing OpenAI sources");
  const additional = manifest.sources.filter(
    ({ id }) =>
      (id === "openai-data-residency" && input.residency !== undefined) ||
      (id === "openai-changelog" && input.changelog !== undefined),
  );
  vi.mocked(fetchSource).mockImplementation(async (source) => {
    const body =
      source.id === "openai-models"
        ? JSON.stringify(input.catalog)
        : source.id === "openai-data-residency"
          ? (input.residency ?? "")
          : source.id === "openai-changelog"
            ? (input.changelog ?? "")
            : input.pricing;
    return {
      body,
      contentHash: sha256(body),
      etag: undefined,
      lastModified: undefined,
      dependencies: [],
    };
  });
  const result = await collectProvider(
    { ...manifest, sources: [catalogSource, ...additional, pricingSource] },
    previous?.catalog,
    { sources: {} },
    input.observedAt,
  );
  if (!result.pricing) throw new Error(JSON.stringify(result.attempt));
  const core: Catalog = {
    catalog_version: coreCatalogVersion([result.provider]),
    generated_at: input.observedAt,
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
function lookup(candidate: CatalogPairCandidate) {
  return createInferencePriceLookup(
    priceDataExport(candidate.catalog, candidate.pricing),
    candidate.inference?.mapping,
  );
}
function offer(candidate: CatalogPairCandidate, key: string, model = "openai/gpt-5.4") {
  const found = candidate.pricing.data.books.flatMap((book) =>
    book.offers.filter(
      (offer) =>
        offer.source_contexts?.some((context) => context.key === key) &&
        (offer.model_refs ?? book.scope.model_refs).includes(model),
    ),
  )[0];
  if (!found) throw new Error(`Missing ${key} offer for ${model}`);
  return found.id;
}
const mode = (value: string): Selector => ({
  kind: "categorical",
  dimension: { namespace: "provider", provider_id: "openai", value: "invocation_mode" },
  value: { namespace: "provider", provider_id: "openai", value },
});
const selectors: Selector[] = [
  {
    kind: "categorical",
    dimension: { namespace: "kmodels", value: "served_service_tier" },
    value: { namespace: "provider", provider_id: "openai", value: "standard" },
  },
  {
    kind: "decimal",
    dimension: { namespace: "kmodels", value: "context_tokens" },
    value: "1000",
    unit: { factors: [{ unit: { namespace: "kmodels", value: "token" }, power: 1 }] },
  },
];

it("publishes Sol Ultrafast EU prices while excluding Astra EU and Luna non-Standard regional modes", async () => {
  const regional = await fixture("regional-modes.md");
  const ultrafast = await fixture("ultrafast-regions.md");
  const candidate = await collect((input) => {
    input.residency = regional;
    input.changelog = [
      "## March, 2026",
      "### Mar 5",
      ...["gpt-6-astra", "gpt-6.1-sol", "gpt-6-luna"].map((id) => `Feature · Model: ${id}`),
    ].join("\n");
    const template = input.catalog.documents[0];
    if (!template) throw new Error("Missing model card fixture");
    for (const id of ["gpt-6-astra", "gpt-6.1-sol", "gpt-6-luna"]) {
      input.catalog.index.body += `\n- [${id}](/api/docs/models/${id}.md): Reasoning model`;
      input.catalog.documents.push({
        url: template.url.replaceAll("gpt-5.4", id),
        body: template.body.replaceAll("gpt-5.4", id),
      });
    }
    const body = [
      "Flagship models",
      "Standard",
      "| Model | Short context input | Short context output |",
      "| --- | --- | --- |",
      "| gpt-6-astra | $10 | $50 |",
      "| gpt-6.1-sol | $2 | $10 |",
      "| gpt-6-luna | $0.10 | $0.50 |",
      "| gpt-5.6-sol | $4 | $20 |",
      "Fast",
      "| Model | Short context input | Short context output |",
      "| --- | --- | --- |",
      "| gpt-6-luna | $0.20 | $1 |",
      "Ultrafast",
      "| Model | Short context input | Short context output |",
      "| --- | --- | --- |",
      "| gpt-6-astra | $60 | $300 |",
      "| gpt-6.1-sol | $12 | $60 |",
      "Regional processing (data residency) endpoints are charged a 10% uplift.",
      "GPT-5.6 Sol’s promotional pricing is available until November 30, 2026.",
    ].join("\n");
    input.pricing = JSON.stringify({
      index: {
        url: "https://developers.openai.com/api/docs/pricing.md",
        body: body + "\n" + input.pricing,
      },
      documents: [
        { url: "https://developers.openai.com/api/docs/guides/ultrafast-mode.md", body: ultrafast },
        { url: "https://developers.openai.com/api/docs/guides/data-residency.md", body: regional },
        {
          url: "https://developers.openai.com/api/docs/guides/fast-mode.md",
          body: "Fast mode is not available with EU data residency for GPT-6 Astra or GPT-6 Sol.",
        },
      ],
    });
  });
  const query = lookup(candidate);
  const context = selectors[1];
  if (!context) throw new Error("Missing context selector");
  const categorical = (
    dimension: "served_service_tier" | "deployment_scope" | "region",
    value: string,
  ): Selector => ({
    kind: "categorical",
    dimension: { namespace: "kmodels", value: dimension },
    value: { namespace: "provider", provider_id: "openai", value },
  });
  const request = (model: string, tier: string, region: string) =>
    query({
      provider_id: "openai",
      model_id: model,
      selectors: [
        mode("sync"),
        context,
        categorical("served_service_tier", tier),
        categorical("deployment_scope", "regional_processing"),
        categorical("region", region),
      ],
    });
  const sol = request("gpt-6.1-sol", "ultrafast", "Europe (EEA + Switzerland)");
  expect(sol.status).toBe("matched");
  expect(
    sol.candidates.flatMap(({ offer }) =>
      offer.terms.flatMap((term) =>
        term.kind === "rate" && term.meter.value === "input_text"
          ? term.variants.map(({ price }) => price.value)
          : [],
      ),
    ),
  ).toEqual([{ numerator: "33", denominator: "2500000" }]);
  expect(request("gpt-6-astra", "ultrafast", "Europe (EEA + Switzerland)").reason).toBe(
    "no_applicable_price",
  );
  expect(request("gpt-6-luna", "standard", "Australia").status).toBe("matched");
  expect(request("gpt-6-luna", "fast", "Australia").reason).toBe("no_applicable_price");
  const promotional = query({
    provider_id: "openai",
    model_id: "gpt-5.6-sol",
    selectors: [...selectors, mode("sync")],
    evaluated_at: "2026-11-30T00:00:00Z",
  });
  expect(promotional.missing_conditions).toEqual([]);
  expect(promotional.status).toBe("candidates");
  expect(promotional.candidates.flatMap(({ gaps }) => gaps)).toContainEqual(
    expect.objectContaining({ code: "unresolved_validity" }),
  );
  expect(
    query({
      provider_id: "openai",
      model_id: "gpt-5.6-sol",
      selectors: [...selectors, mode("sync")],
      evaluated_at: "2026-12-01T00:00:00Z",
    }).status,
  ).toBe("candidates");
  const projected = await projectCatalogPair(candidate);
  const detail = projected.ui.manifest.assets
    .filter(({ file_name }) => file_name.includes("details"))
    .flatMap((asset) =>
      websiteDetailChunkSchema
        .parse(JSON.parse(gunzipSync(compressedAsset(projected.ui.pack, asset)).toString()))
        .details.map(restoreWebsiteInferenceDetail),
    )
    .find(({ model_ref }) => model_ref === "openai/gpt-6.1-sol");
  const price = detail?.inference_prices?.find(({ model_id }) => model_id === "gpt-6.1-sol");
  const selected = sol.candidates[0];
  if (!price || !selected) throw new Error("Missing Sol website tariff");
  expect(queryWebsiteInferencePrice(price, selected.selectors, at, selected.offer.id).status).toBe(
    "matched",
  );
});

it.each(["two tables", "combined"])(
  "exports both GPT-6.2 Ultrafast schedules at the Pacific cutover (%s)",
  async (layout) => {
    const modelIds = ["gpt-6.2-astra", "gpt-6.2-sol"];
    const body = await fixture(
      layout === "two tables" ? "ultrafast-dated-pricing.md" : "ultrafast-combined-pricing.md",
    );
    const regional = await fixture("regional-modes.md");
    const ultrafast = await fixture("ultrafast-regions.md");
    const candidate = await collect((input) => {
      input.observedAt = "2026-11-18T04:03:56.864Z";
      for (const id of [...modelIds, "gpt-6.1-sol"])
        input.catalog.index.body += `\n- [${id}](/api/docs/models/${id}.md): Reasoning model`;
      input.changelog = [
        "## September, 2026",
        "### Sep 29",
        "Feature · Model: gpt-6.1-sol",
        "## November, 2026",
        "### Nov 17",
        ...modelIds.map((id) => `Feature · Model: ${id}`),
      ].join("\n");
      input.residency = regional.replace(
        "`gpt-6-astra`,",
        "`gpt-6.2-astra`, `gpt-6.2-sol`, `gpt-6-astra`,",
      );
      input.pricing = JSON.stringify({
        index: {
          url: "https://developers.openai.com/api/docs/pricing.md",
          body: body + "\n" + input.pricing,
        },
        documents: [
          {
            url: "https://developers.openai.com/api/docs/guides/ultrafast-mode.md",
            body:
              ultrafast +
              "\nUltrafast data residency for GPT-6.2 Astra and GPT-6.2 Sol is limited to the US.",
          },
        ],
      });
    });
    const query = lookup(candidate);
    const before = "2027-03-01T07:59:59.999999Z";
    const after = "2027-03-01T08:00:00.000Z";
    const categorical = (
      dimension: "served_service_tier" | "deployment_scope" | "region",
      value: string,
    ): Selector => ({
      kind: "categorical",
      dimension: { namespace: "kmodels", value: dimension },
      value: { namespace: "provider", provider_id: "openai", value },
    });
    const amount = (
      dimension: "context_tokens" | "cache_ttl_seconds",
      value: string,
      unit: "token" | "second",
    ): Selector => ({
      kind: "decimal",
      dimension: { namespace: "kmodels", value: dimension },
      value,
      unit: { factors: [{ unit: { namespace: "kmodels", value: unit }, power: 1 }] },
    });
    const request = (
      modelId: string,
      meter: "input_text" | "output_text" | "cache_read_text" | "cache_write_text",
      evaluatedAt: string,
      context = "272000",
      tier = "ultrafast",
      region?: string,
      ttl?: string,
    ) =>
      query({
        provider_id: "openai",
        model_id: modelId,
        evaluated_at: evaluatedAt,
        meter: { namespace: "kmodels", value: meter },
        selectors: [
          mode("sync"),
          categorical("served_service_tier", tier),
          amount("context_tokens", context, "token"),
          categorical(
            "deployment_scope",
            region === undefined ? "global_processing" : "regional_processing",
          ),
          ...(region === undefined ? [] : [categorical("region", region)]),
          ...(ttl === undefined ? [] : [amount("cache_ttl_seconds", ttl, "second")]),
        ],
      });
    function expectUsd(result: ReturnType<typeof query>, cents: number) {
      expect(result.status, JSON.stringify(result)).toBe("matched");
      const prices = result.candidates.flatMap(({ offer }) =>
        offer.terms.flatMap((term) =>
          term.kind === "rate" ? term.variants.map(({ price }) => price) : [],
        ),
      );
      expect(prices).toHaveLength(1);
      const price = prices[0];
      if (price === undefined) throw new Error("Missing Ultrafast price");
      expect(price.denomination).toEqual({ kind: "fiat", currency: "USD" });
      expect(BigInt(price.value.numerator) * 100_000_000n).toBe(
        BigInt(cents) * BigInt(price.value.denominator),
      );
    }
    for (const [id, shortAmount, longOutput, cachedLong, cacheWrite, standard] of [
      ["gpt-6.2-astra", 2400, 18000, 240, 3000, 800],
      ["gpt-6.2-sol", 600, 4500, 60, 750, 200],
    ] as const) {
      expectUsd(request(id, "input_text", before), shortAmount);
      expectUsd(request(id, "input_text", after), 2 * shortAmount);
      expectUsd(request(id, "output_text", before, "272001"), longOutput);
      expectUsd(request(id, "cache_read_text", after, "272001"), 2 * cachedLong);
      expectUsd(
        request(id, "cache_write_text", before, "272000", "ultrafast", undefined, "1800"),
        cacheWrite,
      );
      expectUsd(
        request(id, "cache_write_text", after, "272000", "ultrafast", undefined, "43200"),
        4 * cacheWrite,
      );
      expectUsd(
        request(id, "input_text", before, "272000", "ultrafast", "United States"),
        (11 * shortAmount) / 10,
      );
      expectUsd(
        request(id, "input_text", after, "272000", "ultrafast", "United States"),
        (22 * shortAmount) / 10,
      );
      expect(
        request(id, "input_text", after, "272000", "ultrafast", "Europe (EEA + Switzerland)")
          .reason,
      ).toBe("no_applicable_price");
      expectUsd(request(id, "input_text", before, "272000", "standard"), standard);
      expectUsd(request(id, "input_text", after, "272000", "standard"), standard);
    }
    expectUsd(request("gpt-6.1-sol", "input_text", before), 1200);
    expectUsd(request("gpt-6.1-sol", "input_text", after), 1200);
    expect(request("gpt-6.2-sol-latest", "input_text", after).reason).toBe("unreviewed_id");

    const { ui } = await projectCatalogPair(candidate);
    const detail = ui.manifest.assets
      .filter(({ file_name }) => file_name.includes("details"))
      .flatMap((asset) =>
        websiteDetailChunkSchema
          .parse(JSON.parse(gunzipSync(compressedAsset(ui.pack, asset)).toString()))
          .details.map(restoreWebsiteInferenceDetail),
      );
    for (const id of modelIds) {
      const price = detail
        .find(({ model_ref }) => model_ref === `openai/${id}`)
        ?.inference_prices?.find(({ model_id }) => model_id === id);
      const offer = request(id, "input_text", before).candidates[0];
      if (price === undefined || offer === undefined)
        throw new Error(`Missing ${id} website tariff`);
      const chosen = [...offer.selectors, amount("cache_ttl_seconds", "1800", "second")];
      const early = queryWebsiteInferencePrice(price, chosen, before, offer.offer.id);
      const late = queryWebsiteInferencePrice(price, chosen, after, offer.offer.id);
      expect(early.status).toBe("matched");
      expect(late.status).toBe("matched");
      expect(early.candidates[0]?.row_keys).not.toEqual(late.candidates[0]?.row_keys);
    }
  },
);

it.each(["#### Priority Plus", "#### Economy"])(
  "does not inherit a tariff under the unknown heading %s",
  async (heading) => {
    const pricing = await fixture("flex-headings.md");
    const unknown = `${heading}\n\n| Model | Short context input | Short context output |\n| --- | --- | --- |\n| gpt-5.4 | $99.00 | $199.00 |\n\n`;
    const candidate = await collect((input) => {
      input.pricing =
        pricing.replace("#### Flex", unknown + "#### Flex") +
        input.pricing.slice(input.pricing.indexOf("Image generation models"));
    });
    const query = lookup(candidate);
    const context = selectors[1];
    if (!context) throw new Error("Missing context fixture");
    const batch = query({
      provider_id: "openai",
      model_id: "gpt-5.4",
      execution_mode: "batch",
      meter: { namespace: "kmodels", value: "input_text" },
      selectors: [context],
    });
    expect(batch.status).toBe("matched");
    expect(
      batch.candidates.flatMap(({ offer }) =>
        offer.terms.flatMap((term) =>
          term.kind === "rate" ? term.variants.map(({ price }) => price.value) : [],
        ),
      ),
    ).toEqual([{ numerator: "1", denominator: "800000" }]);
  },
);

it("exports Flex from nested Markdown tier headings independently of Batch", async () => {
  const pricing = await fixture("flex-headings.md");
  const candidate = await collect((input) => {
    input.pricing = pricing + input.pricing.slice(input.pricing.indexOf("Image generation models"));
  });
  const query = lookup(candidate);
  const flex: Selector = {
    kind: "categorical",
    dimension: { namespace: "kmodels", value: "served_service_tier" },
    value: { namespace: "provider", provider_id: "openai", value: "flex" },
  };
  const context = selectors[1];
  if (!context) throw new Error("Missing context fixture");
  const result = query({
    provider_id: "openai",
    model_id: "gpt-5.4",
    selectors: [flex, context, mode("sync")],
  });
  expect(result.status, JSON.stringify(result)).toBe("matched");
  const canonical = query({
    provider_id: "openai",
    model_id: "gpt-5.4",
    selectors: [context, mode("sync")],
    choices: [{ dimension: "served_service_tier", value: { namespace: "kmodels", value: "flex" } }],
  });
  expect(
    canonical.status,
    JSON.stringify({
      reason: canonical.reason,
      choices: canonical.available_choices,
      missing: canonical.missing_conditions,
    }),
  ).toBe("matched");
  expect(canonical.candidates.map(({ offer }) => offer)).toEqual(
    result.candidates.map(({ offer }) => offer),
  );
  const projected = await projectCatalogPair(candidate);
  const price = projected.ui.manifest.assets
    .filter(({ file_name }) => file_name.includes("details"))
    .flatMap((asset) =>
      websiteDetailChunkSchema
        .parse(JSON.parse(gunzipSync(compressedAsset(projected.ui.pack, asset)).toString()))
        .details.map(restoreWebsiteInferenceDetail),
    )
    .find(({ model_ref }) => model_ref === "openai/gpt-5.4")
    ?.inference_prices?.find(({ model_id }) => model_id === "gpt-5.4");
  if (!price) throw new Error("Missing Flex website tariff");
  expect(queryWebsiteInferencePrice(price, [flex, context, mode("sync")], at).status).toBe(
    "matched",
  );
  expect(
    result.candidates.flatMap(({ offer }) =>
      offer.terms.flatMap((term) =>
        term.kind === "rate" && term.meter.value === "input_text"
          ? term.variants.map(({ price }) => price.value)
          : [],
      ),
    ),
  ).toEqual([{ numerator: "1", denominator: "800000" }]);
  expect(
    query({
      provider_id: "openai",
      model_id: "gpt-5.4",
      execution_mode: "batch",
      selectors: [context],
    }).status,
  ).toBe("matched");
  const unsupported = await collect((input) => {
    input.pricing =
      pricing.replace("#### Flex", "#### Priority") +
      input.pricing.slice(input.pricing.indexOf("Image generation models"));
  });
  expect(() =>
    lookup(unsupported)({ provider_id: "openai", model_id: "gpt-5.4", selectors: [flex] }),
  ).toThrow();
});

it("joins exact request IDs to canonical synchronous and Batch prices without API wiring", async () => {
  const candidate = await collect();
  const query = lookup(candidate);
  const pending = query({ provider_id: "openai", model_id: "gpt-5.4" });
  expect(pending.status).toBe("candidates");
  expect(pending.requires_offer_choice).toBe(false);
  expect(new Set(pending.candidates.map(({ offer }) => offer.offer_key))).toEqual(
    new Set(["public"]),
  );
  for (const [key, denominator] of [
    ["sync", "400000"],
    ["batch", "800000"],
  ] as const) {
    const result = query({
      provider_id: "openai",
      model_id: "gpt-5.4",
      selectors: [...selectors, mode(key)],
      offer_ref: offer(candidate, key),
    });
    expect(result.status).toBe("matched");
    expect(result.candidates).toHaveLength(1);
    expect(new Set(result.candidates[0]?.evidence.map(({ source_ref }) => source_ref))).toEqual(
      new Set(["openai-models", "openai-pricing"]),
    );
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
  expect(
    candidate.inference?.mapping.rules.every(({ fixed_selectors }) =>
      fixed_selectors.every((selector) =>
        ["invocation_mode", "execution"].includes(selector.dimension.value),
      ),
    ),
  ).toBe(true);
  expect(query({ provider_id: "openai", model_id: "us.gpt-5.4" }).reason).toBe("unreviewed_id");
  expect(query({ provider_id: "openai", model_id: "ft:gpt-5.4:private:custom" }).reason).toBe(
    "unreviewed_id",
  );
  expect(
    query({ provider_id: "openai", model_id: "gpt-5.4", offer_ref: "0".repeat(64) }).reason,
  ).toBe("no_applicable_price");
});

it("keeps missing or excluded billing conditions distinct from an unknown ID", async () => {
  const candidate = await collect();
  const query = lookup(candidate);
  const args = { provider_id: "openai", model_id: "gpt-5.4", offer_ref: offer(candidate, "sync") };
  expect(query(args).status).toBe("candidates");
  expect(query(args).missing_conditions).toContainEqual({
    namespace: "kmodels",
    value: "served_service_tier",
  });
  expect(
    query({
      ...args,
      selectors: [
        mode("sync"),
        {
          kind: "categorical",
          dimension: { namespace: "kmodels", value: "served_service_tier" },
          value: { namespace: "provider", provider_id: "openai", value: "fast" },
        },
        {
          kind: "decimal",
          dimension: { namespace: "kmodels", value: "context_tokens" },
          value: "1000000",
          unit: { factors: [{ unit: { namespace: "kmodels", value: "token" }, power: 1 }] },
        },
      ],
    }).reason,
  ).toBe("no_applicable_price");
});

it("preserves independent snapshot identity without copying the series tariff", async () => {
  const parent = await fixture("invocation-gpt-4.1.md");
  const add = (catalog: Bundle) => {
    catalog.index.body += "\n- [GPT-4.1](/api/docs/models/gpt-4.1.md): Deprecated";
    catalog.documents.push({
      url: "https://developers.openai.com/api/docs/models/gpt-4.1.md",
      body: parent,
    });
  };
  const candidate = await collect(({ catalog }) => add(catalog));
  const snapshot = candidate.catalog.models.find(
    ({ model_id }) => model_id === "gpt-4.1-2025-04-14",
  );
  expect(snapshot).toMatchObject({ status: "deprecated", aliases: [] });
  expect(snapshot?.version).toBeUndefined();
  expect(lookup(candidate)({ provider_id: "openai", model_id: "gpt-4.1-2025-04-14" }).reason).toBe(
    "unreviewed_id",
  );
  const explicit = await collect((input) => {
    add(input.catalog);
    input.pricing = input.pricing.replaceAll("gpt-5.4", "gpt-4.1-2025-04-14");
  });
  expect(
    lookup(explicit)({
      provider_id: "openai",
      model_id: "gpt-4.1-2025-04-14",
      selectors: [...selectors, mode("sync")],
      offer_ref: offer(explicit, "sync", "openai/gpt-4.1-2025-04-14"),
    }).status,
  ).toBe("matched");
  expect(candidate.catalog.models.some(({ model_id }) => model_id === "gpt-5.4-2026-03-05")).toBe(
    false,
  );
});

it("does not treat routed aliases or snapshot list entries as evidence of identical pricing", async () => {
  const candidate = await collect(({ catalog }) => {
    const card = catalog.documents[0];
    if (!card) throw new Error("Missing card");
    card.body += "\nThe `controlled-alias` alias routes requests to GPT-5.4.\n";
  });
  const query = lookup(candidate);
  expect(query({ provider_id: "openai", model_id: "controlled-alias" }).reason).toBe(
    "unreviewed_id",
  );
  expect(query({ provider_id: "openai", model_id: "gpt-5.4-2026-03-05" }).reason).toBe(
    "unreviewed_id",
  );
});

it("preserves an independently indexed snapshot's own catalog facts", async () => {
  const parent = await fixture("invocation-gpt-4.1.md");
  const candidate = await collect(({ catalog }) => {
    catalog.index.body +=
      "\n- [GPT-4.1](/api/docs/models/gpt-4.1.md): Deprecated\n- [GPT-4.1 snapshot](/api/docs/models/gpt-4.1-2025-04-14.md): Deprecated";
    catalog.documents.push(
      { url: "https://developers.openai.com/api/docs/models/gpt-4.1.md", body: parent },
      {
        url: "https://developers.openai.com/api/docs/models/gpt-4.1-2025-04-14.md",
        body:
          parent
            .replace("Model ID: `gpt-4.1`", "Model ID: `gpt-4.1-2025-04-14`")
            .replace("1,047,576 context window", "123,456 context window")
            .split("## Snapshots")[0] ?? "",
      },
    );
  });
  expect(
    candidate.catalog.models.find(({ model_id }) => model_id === "gpt-4.1-2025-04-14")?.limits
      .context_tokens,
  ).toBe(123456);
});

it.each([
  { label: "Shut down", parent: "Shut down", status: "retired" },
  { label: "", parent: "Current model", status: "active" },
  { label: "", parent: "Deprecated", status: "unknown" },
  { label: "Unrecognized", parent: "Current model", status: "unknown" },
])(
  "uses exact snapshot lifecycle evidence ($label, $parent)",
  async ({ label, parent, status }) => {
    const id = "gpt-4.1-2025-04-14";
    const body = (await fixture("invocation-gpt-4.1.md")).replace(
      `- \`${id}\` — Deprecated`,
      `- \`${id}\`${label === "" ? "" : ` — ${label}`}`,
    );
    const candidate = await collect((input) => {
      const { catalog } = input;
      catalog.index.body += `\n- [GPT-4.1](/api/docs/models/gpt-4.1.md): ${parent}`;
      catalog.documents.push({
        url: "https://developers.openai.com/api/docs/models/gpt-4.1.md",
        body,
      });
      if (status === "retired") input.pricing = input.pricing.replaceAll("gpt-5.4", id);
    });
    expect(candidate.catalog.models.find(({ model_id }) => model_id === id)?.status).toBe(status);
    expect(lookup(candidate)({ provider_id: "openai", model_id: id }).reason).toBe("unreviewed_id");
    if (status === "retired")
      expect(
        candidate.pricing.data.books.some(({ scope }) => scope.model_refs.includes(`openai/${id}`)),
      ).toBe(false);
  },
);

it("rebuilds from independent current card and exact price-row evidence instead of retaining removed IDs", async () => {
  const previous = await collect();
  const missingCard = (catalog: Bundle) => {
    catalog.documents = [];
  };
  const pricesOnly = await collect(({ catalog }) => missingCard(catalog), previous);
  expect(
    lookup(pricesOnly)({
      provider_id: "openai",
      model_id: "gpt-5.4",
      selectors: [...selectors, mode("sync")],
      offer_ref: offer(pricesOnly, "sync"),
    }).status,
  ).toBe("matched");
  const withdrawn = await collect((input) => {
    missingCard(input.catalog);
    input.pricing = input.pricing.replaceAll("gpt-5.4", "controlled-price-model");
  }, previous);
  expect(lookup(withdrawn)({ provider_id: "openai", model_id: "gpt-5.4" }).reason).toBe(
    "unreviewed_id",
  );
  expect(
    lookup(withdrawn)({ provider_id: "openai", model_id: "controlled-price-model" }).status,
  ).toBe("candidates");
});

it("fills lifecycle from reviewed access-program listings and leaves other price-only IDs unknown", async () => {
  const candidate = await collect((input) => {
    input.pricing += `
Specialized models

Standard

| Category | Model | Input | Output | Cached input | 30m write | 12h write |
| --- | --- | --- | --- | --- | --- | --- |
| Life Sciences — Trusted Access: [Rosalind](https://help.openai.com/en/articles/20001193-gpt-rosalind-for-life-sciences-research) | gpt-research-fixture (short context) | $1 | $2 | $0.5 | - | - |
| Legal model configurations | gpt-6.2-astra-law (short context) | $1 | $2 | $0.5 | - | - |
| Legal model configurations | gpt-6-astra-law (short context) | $1 | $2 | $0.5 | - | - |
| Other | gpt-price-only-fixture (short context) | $1 | $2 | $0.5 | - | - |`;
  });
  const model = (id: string) => candidate.catalog.models.find(({ model_id }) => model_id === id);
  expect(model("gpt-research-fixture")?.status).toBe("active");
  expect(model("gpt-6.2-astra-law")?.status).toBe("active");
  expect(model("gpt-6-astra-law")?.status).toBe("unknown");
  expect(model("gpt-price-only-fixture")?.status).toBe("unknown");
});

it("projects the same ID, conditions and price selection to the website", async () => {
  const candidate = await collect();
  const projected = await projectCatalogPair(candidate);
  const details = projected.ui.manifest.assets.filter(({ file_name }) =>
    file_name.includes("details"),
  );
  const price = details
    .flatMap((asset) =>
      websiteDetailChunkSchema
        .parse(JSON.parse(gunzipSync(compressedAsset(projected.ui.pack, asset)).toString()))
        .details.map(restoreWebsiteInferenceDetail),
    )
    .find(({ model_ref }) => model_ref === "openai/gpt-5.4")
    ?.inference_prices?.find(({ model_id }) => model_id === "gpt-5.4");
  expect(price).toBeDefined();
  if (!price) throw new Error("Missing website ID price");
  const result = queryWebsiteInferencePrice(
    price,
    [...selectors, mode("sync")],
    at,
    offer(candidate, "sync"),
  );
  expect(result.status).toBe("matched");
  expect(result.missing_conditions).toEqual([]);
});
