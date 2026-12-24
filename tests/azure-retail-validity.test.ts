import { readFile } from "node:fs/promises";
import { expect, it } from "vite-plus/test";
import {
  missingRetailScopes,
  publishedDurations,
  publishedRetailScopes,
} from "../scripts/self-heal/price-proof.ts";
import { parseReplayContext } from "../scripts/replay-catalog-evidence.ts";
import { absentRetailScopes, selectSelfHealTarget } from "../scripts/self-heal/triage.ts";
import {
  applyEvent,
  incidentLedger,
  observations,
  recoveryTargets,
} from "../scripts/self-heal/incidents.ts";
import { auditSourcePrices, durationCoverage } from "../src/catalog/pricing-audit.ts";
import { parsedPricingModel } from "../src/catalog/pricing-source.ts";
import { createContractFindingCollector } from "../src/catalog/source-contract.ts";
import { z } from "zod";
import { parseSource } from "../src/catalog/adapters.ts";
import {
  azureRetailMeterKey,
  azureRetailPricingLoss,
} from "../src/catalog/azure-retail-publication.ts";
import { manifests, type ProviderManifest, type SourceManifest } from "../src/catalog/manifests.ts";
import { baseModel } from "../src/catalog/model.ts";
import { assembleParsedProviderPricing } from "../src/catalog/pricing-adapter.ts";
import type { PricingReplaySource } from "../src/catalog/pricing-compilation.ts";
import { priceDataExport } from "../src/catalog/pricing-lookup-export.ts";
import { prepareCatalogPair } from "../src/catalog/pricing-publication.ts";
import type { ProviderPricingSnapshot } from "../src/catalog/pricing-schema.ts";
import type { SourcePriceFact } from "../src/catalog/pricing-source.ts";
import { providerModelSchema } from "../src/catalog/schema.ts";
import { createInferencePriceLookup } from "../src/pricing/inference.ts";
import type { Selector } from "../src/pricing/schema.ts";

function configuration() {
  const manifest: ProviderManifest | undefined = manifests.find((m) => m.provider.id === "azure");
  const retail: SourceManifest | undefined = manifest?.sources.find(
    (s) => s.id === "azure-retail-prices",
  );
  const api: SourceManifest | undefined = manifest?.sources.find((s) => s.id === "azure-api");
  if (!manifest || !retail || !api || retail.extractor.kind !== "azure-retail-prices")
    throw new Error("Missing Azure sources");
  return {
    manifest,
    api,
    source: {
      ...retail,
      extractor: { ...retail.extractor, minModels: 1, maxModels: 1 },
    },
  };
}
const { manifest, api, source } = configuration();
const provider = { ...manifest.provider, source_ids: manifest.sources.map((s) => s.id) };
const at = "2026-11-17T15:13:45.344Z";
// Reduced public Retail meter captured on 2026-11-17; model release and source observation differ.
const fixture = z
  .object({ prices: z.array(z.record(z.string(), z.unknown())) })
  .parse(
    JSON.parse(
      await readFile(
        new URL("./fixtures/azure/retail-effective-start.json", import.meta.url),
        "utf8",
      ),
    ),
  );
const native = fixture.prices[0];
if (!native) throw new Error("Missing Retail meter fixture");
const withoutStart = Object.fromEntries(
  Object.entries(native).filter(([key]) => key !== "effectiveStartDate"),
);
const model = {
  ...baseModel({
    providerId: "azure",
    id: "gpt-5.4-pro",
    version: "2026-03-05",
    name: "GPT-5.4 Pro",
    sourceId: source.id,
    observedAt: at,
  }),
  tasks: ["text_generation" as const],
  service_families: ["Azure OpenAI"],
  release_date: "2026-03-05",
};
function parse(prices: unknown[]) {
  return parseSource({
    provider,
    source,
    observedAt: at,
    catalogModels: [model],
    body: JSON.stringify({ prices }),
  });
}
function assemble(prices: unknown[]) {
  return exportParsed(parse(prices));
}
function exportParsed(parsed: ReturnType<typeof parse>) {
  const partition = assembleParsedProviderPricing(
    "azure",
    at,
    [{ source, ...parsed }],
    [model],
    manifest.pricingCategoricalLabels,
  );
  if (!partition) throw new Error("Missing Azure price partition");
  const core = {
    catalog_version: "a".repeat(64),
    generated_at: at,
    providers: [provider],
    models: [providerModelSchema.parse(model)],
    coverage: [],
    warnings: [],
    sources: [
      {
        id: source.id,
        provider_id: "azure",
        url: source.url,
        source: [source.type],
        stability: source.stability,
        scope: "global" as const,
        exhaustive: false,
        role: "overlay" as const,
        field_paths: source.fields,
        observed_at: at,
        content_hash: "1".repeat(64),
        extractor_version: source.extractorVersion,
        ...(source.pricingEvidence === undefined
          ? {}
          : { pricing_evidence: source.pricingEvidence }),
      },
    ],
  };
  const pair = prepareCatalogPair(core, {
    books: partition.books,
    provider_vocabularies: [partition.vocabulary],
    provider_snapshots: [partition.snapshot],
    model_dispositions: partition.model_dispositions,
  });
  const data = priceDataExport(pair.catalog, pair.pricing);
  const book = data.providers[0]?.books.find((b) => b.book_key === `model:${model.uid}`);
  if (!book) throw new Error("Missing Azure model book");
  // A synthetic caller-configured deployment exercises the actual public temporal matcher.
  // This fixture establishes no public Azure deployment alias; the producer still emits no mapping.
  const lookup = createInferencePriceLookup(data, {
    pricing_data_version: pair.pricing.pricing_data_version,
    core_catalog_version: core.catalog_version,
    sources: [],
    rules: [
      {
        provider_id: "azure",
        model_id: "configured-deployment",
        model_ref: model.uid,
        offer_refs: book.offers.map((o) => o.id),
        fixed_selectors: [],
        evidence: [
          {
            source_ref: source.id,
            locator: {
              kind: "provider_key",
              value: "Synthetic caller-configured deployment fixture",
            },
          },
        ],
      },
    ],
  });
  return { parsed, partition, data, lookup };
}
function selector(
  dimension: "region" | "deployment_scope" | "context_tier" | "served_service_tier",
  value: string,
): Selector {
  return {
    kind: "categorical",
    dimension: { namespace: "kmodels", value: dimension },
    value: { namespace: "provider", provider_id: "azure", value },
  };
}
const selections: Selector[] = [
  selector("region", "centralus"),
  selector("deployment_scope", "GlobalStandard"),
  selector("context_tier", "long_context"),
  selector("served_service_tier", "standard"),
];
function query(
  lookup: ReturnType<typeof createInferencePriceLookup>,
  evaluated_at: string,
  region = "centralus",
) {
  return lookup({
    provider_id: "azure",
    model_id: "configured-deployment",
    meter: { namespace: "kmodels", value: "output_text" },
    evaluated_at,
    selectors: selections.map((s) =>
      s.dimension.value === "region" ? selector("region", region) : s,
    ),
  });
}
const rates = (data: ReturnType<typeof priceDataExport>) =>
  data.providers.flatMap((p) =>
    p.books.flatMap((b) =>
      b.offers.flatMap((o) => o.terms.flatMap((t) => (t.kind === "rate" ? t.variants : []))),
    ),
  );

function retailLoss(
  oldRows: unknown[],
  currentRows: unknown[],
  options: {
    retired?: boolean;
    legacy?: boolean;
    unmatchedMeters?: string[];
    currentOwner?: string;
  } = {},
) {
  const prior: PricingReplaySource = {
    source_id: source.id,
    content_hash: "a".repeat(64),
    extractor_version: options.legacy ? "azure-retail-prices-v10" : source.extractorVersion,
    models: parse(oldRows).models,
  };
  const snapshot: ProviderPricingSnapshot = {
    provider_id: "azure",
    observed_at: at,
    publication: "fresh",
    source_records: [
      {
        id: source.id,
        url: source.url,
        content_hash: prior.content_hash,
        extractor_version: prior.extractor_version,
        observed_at: at,
      },
    ],
  };
  const result = {
    models: [
      { ...model, ...(options.retired ? { status: "retired" as const } : {}) },
      ...(options.currentOwner
        ? [{ ...model, uid: "azure/" + options.currentOwner, model_id: options.currentOwner }]
        : []),
    ],
    pricingReplaySources: [
      {
        ...prior,
        models: parse(currentRows).models.map((row) =>
          options.currentOwner
            ? { ...row, uid: "azure/" + options.currentOwner, model_id: options.currentOwner }
            : row,
        ),
      },
    ],
    coverage: {
      provider_id: "azure",
      status: "fresh" as const,
      model_count: 1,
      pricing_term_count: 1,
      checked_at: at,
    },
    ...(options.unmatchedMeters === undefined
      ? {}
      : { azureRetailUnmatchedVersionMeters: options.unmatchedMeters }),
  };
  return azureRetailPricingLoss(result, snapshot, prior, undefined);
}

it("routes a lost native scope through source replay and requires that exact deployed meter", () => {
  const current = parse([native]);
  const prior = {
    source_id: source.id,
    content_hash: "a".repeat(64),
    extractor_version: source.extractorVersion,
    models: current.models.map(parsedPricingModel),
  };
  const findings = createContractFindingCollector();
  const { summary } = auditSourcePrices({ models: [] }, findings.add, at, [model], prior);
  const keys = summary.pricing_obligations?.retail;
  if (!keys?.length || !summary.message) throw Error("Missing scoped loss");
  const context = {
    catalog_models: [model],
    previous_catalog_models: [model],
    previous_retail: prior,
  };
  const replay = parseReplayContext(context, "azure");
  expect(replay.previousRetailMeters).toEqual(new Set(keys));
  expect(() => parseReplayContext({ ...context, previous_retail_meters: [] }, "azure")).toThrow();
  const clean = createContractFindingCollector();
  auditSourcePrices(current, clean.add, at, replay.catalogModels, replay.previousRetail);
  expect(clean.replayCounts().total_findings).toBe(0);
  const report = {
    schema_version: 2,
    generated_at: at,
    providers: [
      {
        provider_id: "azure",
        signals: [],
        attempt: {
          outcome: "accepted",
          pricing: {
            outcome: "failed",
            failure_code: "pricing_validation_failed",
            message: summary.message,
          },
          sources: [
            {
              source_id: source.id,
              content_hash: prior.content_hash,
              outcome: "unchanged",
              ...summary,
              ...findings.summary(),
            },
          ],
        },
      },
    ],
  };
  const file = {
    source_id: source.id,
    source_hash: prior.content_hash,
    sha256: "b".repeat(64),
    relative_path: "source.json.gz",
    context_relative_path: "source.context.json.gz",
    context_sha256: "c".repeat(64),
    context_kind: "azure_retail" as const,
  };
  const options = { requireSourceEvidence: true, evidenceFiles: [file] };
  expect(selectSelfHealTarget(report, [], options).idle_reason).toBe("missing_evidence");
  const missing = JSON.stringify({ prices: [{ meterId: "other" }] });
  const absent = absentRetailScopes(missing, keys);
  expect(absent).toBeDefined();
  const defer = selectSelfHealTarget(report, [], {
    ...options,
    evidenceFiles: [{ ...file, retail_baseline: true, absent_retail_scopes: absent }],
  });
  expect(defer.skipped_providers[0]?.reason).toBe("acquisition_failure");
  const waiting = incidentLedger.parse({ incidents: {}, attempts: {} });
  applyEvent(waiting, observations(defer, at, "42", "41", 1));
  expect(recoveryTargets(waiting, "azure")[0]?.item.pricing_obligations?.retail).toEqual(keys);
  expect(
    absentRetailScopes(missing, [...keys, azureRetailMeterKey(model.uid, "OTHER", "centralus")]),
  ).toBeUndefined();
  expect(absentRetailScopes(JSON.stringify({ prices: [native] }), keys)).toBeUndefined();
  expect(absentRetailScopes('{"prices":[{}]}', keys)).toBeUndefined();
  expect(absentRetailScopes(missing, ["broken"])).toBeUndefined();
  const selected = selectSelfHealTarget(report, [], {
    ...options,
    evidenceFiles: [{ ...file, retail_baseline: true }],
  });
  expect(selected).toMatchObject({
    status: "actionable",
    total_candidates: 1,
    target: { source_id: source.id },
  });
  const ledger = incidentLedger.parse({ incidents: {}, attempts: {} });
  applyEvent(ledger, observations(selected, at, "42", "41", 1));
  expect(recoveryTargets(ledger, "azure").map((t) => t.item.pricing_obligations?.retail)).toEqual([
    keys,
  ]);
  const { data } = assemble([native]);
  const published = publishedRetailScopes(data);
  expect(missingRetailScopes(published, keys)).toEqual([]);
  expect(missingRetailScopes(published, [...keys, ...keys])).toEqual(keys);
  for (const missing of [
    azureRetailMeterKey(model.uid, "missing", "centralus"),
    azureRetailMeterKey(model.uid, String(native.meterId), "eastus"),
    azureRetailMeterKey("azure/other", String(native.meterId), "centralus"),
  ])
    expect(missingRetailScopes(published, [missing])).toEqual([missing]);
});

it("checks the source locator and exact converted duration rate in the published lookup", () => {
  const parsed = parse([native]);
  const fact = parsed.models[0]?.price_facts[0];
  if (!fact) throw Error("Missing source rate");
  fact.unit = "hour";
  fact.raw_unit = "$270/hour";
  fact.meter = "inference";
  const { data } = exportParsed(parsed);
  const sourceInput = {
    source_id: source.id,
    extractor_version: source.extractorVersion,
    content_hash: "1".repeat(64),
    models: parsed.models.map(parsedPricingModel),
  };
  const expected = durationCoverage(sourceInput.models).normalized;
  expect(publishedDurations(data, sourceInput, expected)).toBe(true);
  fact.price = "271";
  expect(publishedDurations(exportParsed(parsed).data, sourceInput, expected)).toBe(false);
  fact.price = "270";
  fact.source_locator = { kind: "meter", value: "another" };
  expect(publishedDurations(exportParsed(parsed).data, sourceInput, expected)).toBe(false);
});

it("publishes a later effective amount in the same scoped Retail meter once it is in force", () => {
  const updated = { ...native, effectiveStartDate: "2026-10-01T00:00:00Z", retailPrice: 250 };
  expect(retailLoss([native], [updated])).toBeUndefined();
  expect(
    retailLoss([native], [{ ...updated, effectiveStartDate: "2026-03-01T01:00:00+01:00" }]),
  ).toBeUndefined();
  const { data, lookup } = assemble([updated]);
  expect(query(lookup, at).status).toBe("matched");
  expect(rates(data)[0]?.price.value).toEqual({ numerator: "1", denominator: "4000" });
});

it("keeps the accepted price when the same native meter moves to a disjoint active model", () => {
  expect(retailLoss([native], [native], { currentOwner: "unrelated-model" })).toContain(
    "lost 1 previously supported scoped quotes",
  );
});

it.each([
  {
    id: "Cohere-embed-v5-Fast",
    version: "1",
    sku: "Embed V5 Fast Img Glbl",
    extractor: "azure-retail-prices-v12",
  },
  {
    id: "gpt-realtime-whisper",
    version: "2026-05-06",
    sku: "gpt-realtime-whisper Opt Gl",
    extractor: "azure-retail-prices-v14",
  },
  {
    id: "gpt-transcribe",
    version: "2026-07-28",
    sku: "gpt-transcribe Dz",
    extractor: "azure-retail-prices-v15",
  },
])(
  "recognizes the historical $id label only for the same scoped native meter",
  ({ id, version, sku, extractor }) => {
    const embedding = id === "Cohere-embed-v5-Fast";
    const owner = {
      ...baseModel({
        providerId: "azure",
        id,
        version,
        name: id,
        sourceId: source.id,
        observedAt: at,
      }),
      service_families: [embedding ? "Foundry Models sold by Azure" : "Azure OpenAI"],
      tasks: embedding ? ["embeddings" as const] : [],
    };
    const row = {
      ...native,
      productName: embedding ? "Cohere Models" : "Azure OpenAI Media",
      skuName: sku,
      meterName: sku + (embedding ? " Tokens" : " Unit"),
      unitOfMeasure: embedding ? "1K" : "1 Hour",
    };
    const [priced] = parseSource({
      provider,
      source,
      observedAt: at,
      catalogModels: [owner],
      body: JSON.stringify({ prices: [row] }),
    }).models;
    const fact = priced?.price_facts[0];
    if (!priced || !fact) throw new Error("Missing Retail meter");
    if (embedding)
      expect(fact).toMatchObject({ meter: "embedding", conditions: { modality: "image" } });
    const { modality: _modality, ...conditions } = fact.conditions;
    const historical: SourcePriceFact = embedding
      ? { ...fact, meter: "image_generation", conditions }
      : {
          ...fact,
          unit: "unit_hour",
          meter: id === "gpt-transcribe" ? "input_audio" : "output_text",
        };
    const current = {
      source_id: source.id,
      content_hash: "a".repeat(64),
      extractor_version: source.extractorVersion,
      models: [priced],
    };
    const prior = {
      ...current,
      extractor_version: extractor,
      models: [{ ...priced, price_facts: [historical] }],
    };
    const snapshot: ProviderPricingSnapshot = {
      provider_id: "azure",
      observed_at: at,
      publication: "fresh",
      source_records: [
        {
          id: source.id,
          url: source.url,
          observed_at: at,
          content_hash: prior.content_hash,
          extractor_version: prior.extractor_version,
        },
      ],
    };
    const loss = (candidate: typeof fact, baseline = prior) =>
      azureRetailPricingLoss(
        {
          models: [owner],
          pricingReplaySources: [{ ...current, models: [{ ...priced, price_facts: [candidate] }] }],
          coverage: {
            provider_id: "azure",
            status: "fresh",
            model_count: 1,
            pricing_term_count: 1,
            checked_at: at,
          },
        },
        snapshot,
        baseline,
        undefined,
      );
    expect(loss(fact)).toBeUndefined();
    expect(loss({ ...fact, conditions: { ...fact.conditions, modality: "text" } })).toContain(
      "lost 1",
    );
    expect(
      loss({ ...fact, conditions: { ...fact.conditions, region: "another-region" } }),
    ).toContain("lost 1");
    expect(loss({ ...fact, source_locator: { kind: "meter", value: "another-meter" } })).toContain(
      "lost 1",
    );
    expect(loss(fact, { ...prior, extractor_version: source.extractorVersion })).toContain(
      "lost 1",
    );
  },
);

it("withholds a candidate missing a current region, a previously announced future rate or an exact tier", () => {
  const sibling = { ...native, armRegionName: "eastus", meterId: "eastus-output" };
  const future = { ...native, effectiveStartDate: "2027-01-01T00:00:00Z" };
  const changedTier = { ...native, skuName: `${String(native.skuName)} PP` };
  expect(retailLoss([native], [future])).toContain("lost 1 previously supported");
  expect(retailLoss([native, sibling], [native])).toContain("eastus-output");
  expect(retailLoss([native, future], [native])).toContain("lost 1 previously supported");
  expect(retailLoss([native], [changedTier])).toContain("lost 1 previously supported");
  expect(
    retailLoss([native], [{ ...withoutStart, effectiveEndDate: native.effectiveStartDate }]),
  ).toContain("lost 1 previously supported");
  expect(retailLoss([native, sibling], [native], { retired: true })).toBeUndefined();
});

it("admits a newly announced future end only on the same active scoped quote", () => {
  const ending = { ...native, effectiveEndDate: "2026-12-31T23:59:00Z" };
  expect(retailLoss([native], [ending])).toBeUndefined();
  expect(retailLoss([ending], [ending])).toBeUndefined();
  expect(parse([ending]).models[0]?.price_facts[0]?.raw_validity).toBe(
    "2026-03-01T00:00:00Z – 2026-12-31T23:59:00Z",
  );
  expect(rates(assemble([ending]).data)[0]?.validity?.until).toBeUndefined();
  for (const change of [
    { effectiveEndDate: at },
    { effectiveEndDate: "2026-11-17T15:13:45.343Z" },
    { effectiveEndDate: "2026-12-31" },
    { effectiveEndDate: "not a date" },
    { effectiveStartDate: "2026-03-02T00:00:00Z" },
    { retailPrice: 280 },
    { armRegionName: "eastus" },
    { meterId: "other-meter" },
    { unitOfMeasure: "1K" },
  ])
    expect(retailLoss([native], [{ ...ending, ...change }])).toContain("lost 1");
  const future = { ...native, effectiveStartDate: "2026-12-01T00:00:00Z" };
  expect(
    retailLoss([future], [{ ...future, effectiveEndDate: ending.effectiveEndDate }]),
  ).toContain("lost 1");
  expect(retailLoss([withoutStart], [ending])).toContain("lost 1");
  expect(retailLoss([ending], [native])).toContain("lost 1");
  expect(retailLoss([ending], [{ ...ending, effectiveEndDate: "2027-01-01T00:00:00Z" }])).toContain(
    "lost 1",
  );
  const expired = { ...native, effectiveEndDate: "2026-10-01T00:00:00Z" };
  const other = { ...native, meterId: "other-meter" };
  expect(retailLoss([expired], [other])).toContain("lost 1");
});

it("requires exact current evidence to remove a legacy unmatched-version binding", () => {
  const sibling = { ...native, armRegionName: "eastus", meterId: "eastus-output" };
  const witness = azureRetailMeterKey(model.uid, String(native.meterId), "centralus");
  expect(retailLoss([native, sibling], [sibling])).toContain("lost 1 previously supported");
  expect(retailLoss([native, sibling], [sibling], { unmatchedMeters: [witness] })).toContain(
    "lost 1 previously supported",
  );
  expect(
    retailLoss([native, sibling], [sibling], { legacy: true, unmatchedMeters: [witness] }),
  ).toBeUndefined();
});

it("preserves the owned native start independently of release and observation clocks", () => {
  const { parsed, data, lookup } = assemble([native]);
  expect(parsed.models[0]?.price_facts[0]?.conditions.effective_from).toBe("2026-03-01T00:00:00Z");
  expect(parsed.models[0]?.price_facts[0]?.raw_validity).toBe("2026-03-01T00:00:00Z");
  expect(parsed.inference_prices).toEqual([]);
  expect(rates(data).map((v) => v.validity)).toEqual([
    { from: { value: "2026-03-01T00:00:00.000Z", precision: "datetime" } },
  ]);
  expect(lookup({ provider_id: "azure", model_id: "gpt-5.4-pro" }).reason).toBe("unreviewed_id");
});

it.each([
  ["2027-03-01T00:00:00Z", "datetime", "2027-03-01T00:00:00.000Z"],
  ["2027-03-01T08:30:00.123400+08:30", "datetime", "2027-03-01T00:00:00.1234Z"],
  ["2027-03-01", "date", "2027-03-01"],
])("retains native precision and exact UTC normalization (%s)", (start, precision, expected) => {
  const { parsed, data } = assemble([{ ...native, effectiveStartDate: start }]);
  expect(parsed.models[0]?.price_facts[0]?.conditions.effective_from).toBe(start);
  expect(parsed.models[0]?.price_facts[0]?.raw_validity).toBe(start);
  expect(rates(data).map((v) => v.validity)).toEqual([{ from: { value: expected, precision } }]);
});

it("uses exact future starts for public selection without fabricating an end", () => {
  const { data, partition, lookup } = assemble([
    {
      ...native,
      effectiveStartDate: "2027-03-01T08:30:00+08:30",
      effectiveEndDate: "2027-03-02T00:00:00Z",
    },
  ]);
  expect(query(lookup, "2027-02-28T23:59:59.999Z").reason).toBe("no_applicable_price");
  expect(query(lookup, "2027-03-01T00:00:00Z").status).toBe("matched");
  expect(query(lookup, "2027-03-04T00:00:00Z").status).toBe("matched");
  expect(rates(data).every((v) => v.validity?.until === undefined)).toBe(true);
  expect(rates(data)[0]?.evidence).toContainEqual(
    expect.objectContaining({ locator: { kind: "meter", value: native.meterId } }),
  );
  expect(
    partition.books.flatMap((b) =>
      b.offers.flatMap((o) =>
        o.terms.flatMap((t) =>
          t.kind === "rate" ? t.variants.flatMap((v) => v.observations) : [],
        ),
      ),
    ),
  ).toContainEqual(
    expect.objectContaining({
      raw: expect.objectContaining({
        validity: "2027-03-01T08:30:00+08:30 – 2027-03-02T00:00:00Z",
      }),
    }),
  );
});

it("keeps date-only start uncertainty instead of inventing midnight", () => {
  const { lookup } = assemble([{ ...native, effectiveStartDate: "2027-03-01" }]);
  expect(query(lookup, "2027-02-27T00:00:00Z").reason).toBe("no_applicable_price");
  for (const evaluated_at of [
    "2027-02-28T00:00:00Z",
    "2027-03-01T12:00:00Z",
    "2027-03-02T23:59:00Z",
  ]) {
    const result = query(lookup, evaluated_at);
    expect(result.status).toBe("candidates");
    expect(result.candidates.flatMap((c) => c.gaps)).toContainEqual(
      expect.objectContaining({ code: "unresolved_validity" }),
    );
  }
  expect(query(lookup, "2027-03-03T00:00:00Z").status).toBe("matched");
});

it("keeps missing starts undated and never uses the end or model clocks as a substitute", () => {
  const { parsed, data, lookup } = assemble([{ ...withoutStart, effectiveEndDate: "2027-01-01" }]);
  expect(parsed.models[0]?.price_facts[0]?.conditions.effective_from).toBeUndefined();
  expect(parsed.models[0]?.price_facts[0]?.conditions.effective_until).toBeUndefined();
  expect(rates(data).every((v) => v.validity === undefined)).toBe(true);
  expect(query(lookup, "2027-03-03T00:00:00Z").status).toBe("matched");
});

it.each(["Pending", "2027-02-30", "2027-03-01T00:00:00", "2027-03-01T00:00:00-00:00"])(
  "retains an invalid start as bounded raw evidence while a disjoint region remains usable (%s)",
  (start) => {
    const { parsed, data, lookup } = assemble([
      { ...native, effectiveStartDate: start },
      {
        ...native,
        meterId: "valid-sibling",
        armRegionName: "eastus",
        effectiveStartDate: "2027-01-01T00:00:00Z",
      },
    ]);
    expect(
      parsed.models[0]?.price_facts.find((f) => f.source_locator?.value === native.meterId)
        ?.conditions.effective_from,
    ).toBe(start);
    const term = data.providers[0]?.books
      .flatMap((b) => b.offers.flatMap((o) => o.terms))
      .find((t) => t.kind === "rate");
    if (!term || term.kind !== "rate") throw new Error("Missing output tariff");
    expect(term.raw_variants).toHaveLength(1);
    expect(term.raw_variants[0]?.reason).toBe("unsupported_structure");
    expect(query(lookup, "2027-03-03T00:00:00Z").reason).toBe("unresolved_price");
    expect(query(lookup, "2027-03-03T00:00:00Z", "eastus").status).toBe("matched");
  },
);

it("preserves repeated start schedules without inferring an end or choosing the latest quote", () => {
  const { parsed, data } = assemble([
    { ...native, effectiveStartDate: "2027-01-01T00:00:00Z" },
    { ...native, effectiveStartDate: "2028-01-01T00:00:00Z" },
  ]);
  expect(parsed.models[0]?.price_facts).toHaveLength(2);
  expect(rates(data)).toHaveLength(2);
  expect(rates(data).every((v) => v.validity?.until === undefined)).toBe(true);
});

it("keeps overlapping unequal dated quotes conflicting instead of treating the next start as an end", () => {
  const { data, lookup } = assemble([
    { ...native, effectiveStartDate: "2027-01-01T00:00:00Z" },
    { ...native, retailPrice: 271, effectiveStartDate: "2028-01-01T00:00:00Z" },
  ]);
  expect(rates(data)).toEqual([]);
  const raw = data.providers.flatMap((p) =>
    p.books.flatMap((b) =>
      b.offers.flatMap((o) => o.terms.flatMap((t) => (t.kind === "rate" ? t.raw_variants : []))),
    ),
  );
  expect(raw).toHaveLength(2);
  expect(
    raw.every((v) => v.reason === "conflicting_values" && v.validity?.until === undefined),
  ).toBe(true);
  expect(query(lookup, "2028-03-03T00:00:00Z").reason).toBe("unresolved_price");
});

it.each(["", 17, null])(
  "keeps structural date failures distinct from omitted starts (%j)",
  (start) => {
    const findings: unknown[] = [];
    const parsed = parseSource({
      provider,
      source,
      observedAt: at,
      catalogModels: [model],
      body: JSON.stringify({
        prices: [
          { ...native, effectiveStartDate: start },
          { ...withoutStart, meterId: "valid-sibling" },
        ],
      }),
      onContractFinding: (finding) => findings.push(finding),
    });
    expect(parsed.models[0]?.price_facts).toHaveLength(1);
    expect(parsed.models[0]?.price_facts[0]?.source_locator?.value).toBe("valid-sibling");
    expect(parsed.models[0]?.price_facts[0]?.conditions.effective_from).toBeUndefined();
    expect(findings.length).toBeGreaterThan(0);
  },
);

it.each([undefined, "Pending", "2027-02-30", "2027-03-01", "2027-03-01T08:30:00+08:30"])(
  "preserves the same native start on the historical exact ARM meter join (%s)",
  (start) => {
    const row = start === undefined ? withoutStart : { ...native, effectiveStartDate: start };
    const body = JSON.stringify({
      regions: [
        {
          location: "centralus",
          models: [
            {
              model: {
                name: model.model_id,
                version: model.version,
                capabilities: { chatCompletion: "true" },
                skus: [
                  {
                    name: "GlobalStandard",
                    costs: [{ name: "Output Tokens", meterId: native.meterId, unit: "1M" }],
                  },
                ],
              },
            },
          ],
        },
      ],
      prices: [row],
    });
    const parsed = parseSource({ provider, source: api, observedAt: at, body });
    expect(parsed.models[0]?.price_facts[0]?.conditions.effective_from).toBe(start);
    expect(parsed.models[0]?.uid).toBe(model.uid);
    expect(parsed.models[0]?.scope).toBe("runtime_observation");
    expect(
      assembleParsedProviderPricing("azure", at, [{ source: api, ...parsed }], [model]),
    ).toBeUndefined();
  },
);

it("does not attach a start or price when the historical meter identity is unbound", () => {
  const parsed = parseSource({
    provider,
    source: api,
    observedAt: at,
    body: JSON.stringify({
      regions: [
        {
          location: "centralus",
          models: [
            {
              model: {
                name: model.model_id,
                version: model.version,
                capabilities: { chatCompletion: "true" },
                skus: [
                  {
                    name: "GlobalStandard",
                    costs: [{ name: "Output Tokens", meterId: "different-meter", unit: "1M" }],
                  },
                ],
              },
            },
          ],
        },
      ],
      prices: [native],
    }),
  });
  expect(parsed.models[0]?.uid).toBe(model.uid);
  expect(parsed.models[0]?.price_facts).toEqual([]);
});
