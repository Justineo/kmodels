import { canonicalJsonHash } from "./canonical-json.ts";
import { publishedValidityStatus } from "./pricing-time.ts";
import { integerLower, integerUpper, isWholeNumberDimension } from "./pricing-dimension-kind.ts";
import { serviceOfferTitle } from "../pricing/condition-presentation.ts";
import { storeInferencePrices } from "./website-inference-storage.ts";
import { canonicalJsonKey, compareUtf8, uniqueCanonicalValues } from "./canonical-value.ts";
import { modelLifecycles, modelReleaseStages, modelTasks } from "./catalog-vocabulary.ts";
import { manifests, type ProviderManifest } from "./manifests.ts";
import { websiteClaimStatements } from "./model-claim-details.ts";
import { formatDecimal, formatSentenceCase } from "./presentation.ts";
import { compareRationals, rationalFromDecimal } from "./pricing-rational.ts";
import {
  applicableRateCount,
  displayUnitPrice,
  formatAllowanceBenefit,
  formatCategoricalValue,
  formatDimension,
  formatUnitExpression,
  isModelDimension,
  modelPricingView,
  modelPricingViewFromIndex,
  offerConditions,
  offerRawVariants,
  pricingViewIndex,
  rateMeterRank,
  type ModelPricingView,
} from "./pricing-presentation.ts";
import {
  projectPricingTableSummaryFromView,
  type PricingTableSlot,
  type PricingTableSummary,
} from "./pricing-reference.ts";
import { evaluateApplicability, evaluateModelApplicability } from "./pricing-applicability.ts";
import type {
  AllowanceReset,
  BillingMode,
  ChargeBinding,
  PriceAllowanceTarget,
  PriceCategoricalValue,
  PriceCondition,
  PriceDimension,
  PriceRateTerm,
  PricingBook,
  PricingCatalog,
  PricingOffer,
  PricingRefreshFailureCode,
  ProviderAtomRegistryEntry,
  ProviderPricingSnapshot,
  RawPriceFact,
  UsageSignal,
} from "./pricing-schema.ts";
import { standardUsageSignalDetails } from "./pricing-vocabulary.ts";
import { standardUsageSignalUnit } from "./pricing-signal-unit.ts";
import type { RecurringTimeSchedule } from "./pricing-temporal.ts";
import type { Catalog, ProviderModel } from "./schema.ts";
import {
  WEBSITE_DETAIL_CHUNK_MAX_BYTES,
  websiteCatalogIndexSchema,
  websiteDetailChunkSchema,
  requiresWebsiteDetail13,
  websiteOfferChunkSchema,
  websiteProviderPricingChunkSchema,
  websitePricingDetailSchema,
  websitePricingSummariesSchema,
  type WebsiteCatalogIndex,
  type WebsiteDetailChunk,
  type WebsiteModelDetail,
  type WebsiteOfferChunk,
  type WebsiteOfferReference,
  type WebsiteProviderPricingChunk,
  type WebsitePricingDetail,
  type WebsitePricingOffer,
  type WebsitePricingSelector,
  type WebsitePricingSummary,
  type WebsitePricingSummaries,
  type WebsiteStoredModelDetail,
  type WebsiteInferencePrice,
} from "./website-schema.ts";

export { WEBSITE_DETAIL_CHUNK_MAX_BYTES } from "./website-schema.ts";
export const PROVIDER_UNNORMALIZED_PREVIEW_LIMIT = 20;
export const WEBSITE_APPLICABILITY_LABEL_MAX_LENGTH = 180;
const WEBSITE_DETAIL_CHUNK_PAYLOAD_BYTES = WEBSITE_DETAIL_CHUNK_MAX_BYTES - 1024;
interface CategoricalMetadata {
  label?: string;
  schedule?: RecurringTimeSchedule;
}
type CategoricalMetadataIndex = ReadonlyMap<string, CategoricalMetadata>;
type ProviderAtomIndex = ReadonlyMap<string, ProviderAtomRegistryEntry>;
const selectorCache = new WeakMap<
  PricingOffer,
  WeakMap<CategoricalMetadataIndex, WebsitePricingSelector[]>
>();

export interface WebsitePublication {
  catalog: WebsiteCatalogIndex;
  pricing: WebsitePricingSummaries;
  details: WebsiteDetailChunk[];
  offers: WebsiteOfferChunk[];
  providerPricing: WebsiteProviderPricingChunk[];
}

export function websitePublication(
  catalog: Catalog,
  pricing: PricingCatalog,
  dataVersion: string,
  inferencePrices?: ReadonlyMap<string, WebsiteInferencePrice[]>,
): WebsitePublication {
  const index = pricingViewIndex(pricing);
  const labels = categoricalMetadataIndex(pricing);
  const atoms = providerAtomIndex(pricing);
  const pricingViews = new Map(
    catalog.models.map((model) => [model.uid, modelPricingViewFromIndex(index, model)]),
  );
  const view = (model: ProviderModel): ModelPricingView => {
    const result = pricingViews.get(model.uid);
    if (result === undefined) throw new Error(`Missing pricing view for ${model.uid}`);
    return result;
  };
  const summaries = catalog.models.map((model) => pricingSummary(view(model), model, labels));
  const deferred = websiteDeferredAssets(
    catalog,
    pricing,
    dataVersion,
    view,
    labels,
    atoms,
    inferencePrices,
  );
  const providerPricingChunks = new Map<string, number>();
  for (const { provider_id } of deferred.providerPricing)
    providerPricingChunks.set(provider_id, (providerPricingChunks.get(provider_id) ?? 0) + 1);
  const detailChunkByModel = new Map(
    deferred.details.flatMap(({ chunk, details: chunkDetails }) =>
      chunkDetails.map((detail): [string, number] => [detail.model_ref, chunk]),
    ),
  );
  const providerIndexes = new Map(catalog.providers.map(({ id }, index) => [id, index]));

  return {
    catalog: websiteCatalogIndexSchema.parse({
      schema_version: 4,
      data_version: dataVersion,
      generated_at: catalog.generated_at,
      providers: catalog.providers.map(({ id, name }) => ({
        id,
        name,
        pricing_coverage: providerPricingCoverage(
          catalog,
          pricing,
          summaries,
          id,
          providerPricingChunks.get(id) ?? 0,
        ),
      })),
      models: catalog.models.map((model) => {
        const providerIndex = providerIndexes.get(model.provider_id);
        if (providerIndex === undefined)
          throw new Error(`Missing website provider ${model.provider_id}`);
        const detailChunk = detailChunkByModel.get(model.uid);
        if (detailChunk === undefined)
          throw new Error(`Missing website detail chunk for ${model.uid}`);
        return [
          providerIndex,
          model.model_id,
          model.version ?? null,
          model.name === model.model_id ? null : model.name,
          model.tasks.map((task) => enumIndex(modelTasks, task, "model task")),
          model.release_date ?? null,
          enumIndex(modelLifecycles, model.status, "model lifecycle"),
          enumIndex(modelReleaseStages, model.release_stage, "model release stage"),
          model.limits.context_tokens ?? null,
          detailChunk === 0 ? null : detailChunk,
          model.aliases,
        ];
      }),
    }),
    pricing: compactPricingSummaries(summaries, dataVersion),
    details: deferred.details,
    offers: deferred.offers,
    providerPricing: deferred.providerPricing,
  };
}

function enumIndex<Value>(values: readonly Value[], value: Value, label: string): number {
  const index = values.indexOf(value);
  if (index === -1) throw new Error(`Unknown ${label}`);
  return index;
}

function compactPricingSummaries(
  summaries: readonly WebsitePricingSummary[],
  dataVersion: string,
): WebsitePricingSummaries {
  type Status = NonNullable<WebsitePricingSummary["status"]>;
  type Cell = NonNullable<WebsitePricingSummary["input"]>;
  const statuses: Status[] = [];
  const cells: Cell[] = [];
  const statusIndexes = new Map<string, number>();
  const cellIndexes = new Map<string, number>();

  function intern<Value extends object>(
    value: Value | undefined,
    values: Value[],
    indexes: Map<string, number>,
  ): number | null {
    if (value === undefined) return null;
    const key = canonicalJsonKey(value);
    const existing = indexes.get(key);
    if (existing !== undefined) return existing;
    const index = values.length;
    values.push(value);
    indexes.set(key, index);
    return index;
  }

  const pricing = summaries.map((summary) => [
    pricingOutcomeCode(summary.outcome),
    intern(summary.status, statuses, statusIndexes),
    intern(summary.input, cells, cellIndexes),
    intern(summary.cache, cells, cellIndexes),
    intern(summary.output, cells, cellIndexes),
  ]);
  const encodedCells = cells.map((cell) => {
    if ("varies" in cell) return ["Varies", cell.description] as const;
    return cell.basis === undefined
      ? ([cell.amount, cell.displayUnit, cell.accessibleText] as const)
      : ([cell.amount, cell.displayUnit, cell.accessibleText, cell.basis] as const);
  });
  const requiresV4 = encodedCells.some((cell) => cell.length !== 3);
  return websitePricingSummariesSchema.parse({
    schema_version: requiresV4 ? 4 : 3,
    data_version: dataVersion,
    statuses: statuses.map(({ label, description }) => [label, description]),
    cells: encodedCells,
    pricing,
  });
}

function pricingOutcomeCode(outcome: WebsitePricingSummary["outcome"]): 0 | 1 | 2 {
  switch (outcome) {
    case "not_applicable":
      return 0;
    case "unknown":
      return 1;
    case "offers":
      return 2;
  }
}

function providerPricingCoverage(
  catalog: Catalog,
  pricing: PricingCatalog,
  summaries: readonly ReturnType<typeof pricingSummary>[],
  providerId: string,
  detailChunks: number,
) {
  const providerModels = catalog.models.flatMap((model, index) =>
    model.provider_id === providerId && summaries[index] !== undefined ? [summaries[index]] : [],
  );
  return {
    representative_models: providerModels.filter((summary) => summary.representative).length,
    offer_models: providerModels.filter(({ outcome }) => outcome === "offers").length,
    unknown_models: providerModels.filter(({ outcome }) => outcome === "unknown").length,
    not_applicable_models: providerModels.filter(({ outcome }) => outcome === "not_applicable")
      .length,
    standalone_resources: pricing.books.filter(
      ({ provider_id, scope }) =>
        provider_id === providerId &&
        scope.kind === "provider_resource" &&
        scope.model_refs.length === 0,
    ).length,
    detail_chunks: detailChunks,
  };
}

function websiteDeferredAssets(
  catalog: Catalog,
  pricing: PricingCatalog,
  dataVersion: string,
  view: (model: ProviderModel) => ModelPricingView,
  labels: CategoricalMetadataIndex,
  atoms: ProviderAtomIndex,
  inferencePrices?: ReadonlyMap<string, WebsiteInferencePrice[]>,
): Pick<WebsitePublication, "details" | "offers" | "providerPricing"> {
  const details: WebsiteDetailChunk[] = [];
  const offers: WebsiteOfferChunk[] = [];
  const providerPricing: WebsiteProviderPricingChunk[] = [];

  for (const provider of catalog.providers) {
    const snapshot = websiteSnapshot(
      pricing.provider_snapshots.find(({ provider_id }) => provider_id === provider.id),
    );
    const offerIndexes = new Map<string, number>();
    const uniqueOffers: WebsitePricingOffer[] = [];
    function indexOffer(offer: WebsitePricingOffer): number {
      const source = JSON.stringify(offer);
      const current = offerIndexes.get(source);
      if (current !== undefined) return current;
      const index = uniqueOffers.length;
      offerIndexes.set(source, index);
      uniqueOffers.push(offer);
      return index;
    }

    const providerDetails = catalog.models
      .filter((model) => model.provider_id === provider.id)
      .map((model) => {
        const {
          pricing,
          inference_prices: _inferencePrices,
          ...detail
        } = websiteModelDetailFromView(view(model), model, labels, atoms);
        return {
          detail: {
            ...detail,
            ...(inferencePrices?.get(model.uid) === undefined
              ? {}
              : { inference_prices: storeInferencePrices(inferencePrices.get(model.uid) ?? []) }),
          },
          ...(pricing === undefined
            ? {}
            : {
                pricing: {
                  offerIndexes: pricing.offers.map(indexOffer),
                },
              }),
        };
      });
    const providerResources = websiteProviderPricingResources(
      pricing,
      provider.id,
      labels,
      atoms,
    ).map(({ offers: resourceOffers, ...resource }) => ({
      resource,
      offers: resourceOffers.map((offer) => ({
        offer,
        indexes: websiteOfferFragments(offer).map(indexOffer),
      })),
    }));
    offerIndexes.clear();
    const providerOffers = boundedChunks(
      uniqueOffers,
      (values, chunk) =>
        websiteOfferChunkSchema.parse({
          schema_version: 3,
          data_version: dataVersion,
          provider_id: provider.id,
          chunk,
          offers: values,
        }),
      `Website offers for ${provider.id}`,
    );
    offers.push(...providerOffers);
    const references: WebsiteOfferReference[] = providerOffers.flatMap(({ chunk, offers }) =>
      offers.map((_, index): WebsiteOfferReference => [chunk, index]),
    );

    const storedDetails = providerDetails.map(({ pricing, detail }): WebsiteStoredModelDetail => {
      if (pricing === undefined) return detail;
      return {
        ...detail,
        pricing: {
          offer_refs: pricing.offerIndexes.map((index) =>
            offerReference(references, index, detail.model_ref),
          ),
        },
      };
    });
    details.push(
      ...boundedChunks(
        storedDetails,
        (values, chunk) =>
          websiteDetailChunkSchema.parse({
            schema_version: values.some(requiresWebsiteDetail13)
              ? 13
              : values.some(
                    ({ limit_details, capability_details, inference_prices }) =>
                      limit_details?.length ||
                      capability_details?.length ||
                      inference_prices?.length,
                  )
                ? 12
                : 7,
            data_version: dataVersion,
            provider_id: provider.id,
            chunk,
            ...(snapshot === undefined ? {} : { snapshot }),
            details: values,
          }),
        `Website model details for ${provider.id}`,
      ),
    );

    const storedResources: WebsiteProviderPricingChunk["resources"] = providerResources.map(
      ({ resource, offers: resourceOffers }) => ({
        ...resource,
        offers: resourceOffers.map(({ offer, indexes }) => ({
          id: offer.id,
          title: offer.title,
          billing_mode: offer.billing_mode,
          state_summary: offer.state_summary,
          offer_refs: indexes.map((index) => offerReference(references, index, resource.id)),
        })),
      }),
    );
    providerPricing.push(
      ...boundedChunks(
        storedResources,
        (values, chunk) =>
          websiteProviderPricingChunkSchema.parse({
            schema_version: 3,
            data_version: dataVersion,
            provider_id: provider.id,
            chunk,
            ...(snapshot === undefined ? {} : { snapshot }),
            resources: values,
          }),
        `Website provider pricing for ${provider.id}`,
      ),
    );
  }

  return { details, offers, providerPricing };
}

function offerReference(
  references: readonly WebsiteOfferReference[],
  index: number,
  owner: string,
): WebsiteOfferReference {
  const reference = references[index];
  if (reference === undefined) throw new Error(`Missing website offer reference for ${owner}`);
  return reference;
}

const offerRows = [
  "selectors",
  "states",
  "rates",
  "allowances",
  "contributions",
  "enrollment",
  "settlement",
  "unnormalized",
] as const satisfies readonly (keyof WebsitePricingOffer)[];

function websiteOfferFragments(offer: WebsitePricingOffer): WebsitePricingOffer[] {
  const empty = (): WebsitePricingOffer => ({
    ...offer,
    selectors: [],
    states: [],
    rates: [],
    allowances: [],
    contributions: [],
    enrollment: [],
    settlement: [],
    unnormalized_count: offer.unnormalized_count,
    unnormalized: [],
  });
  const fragments: WebsitePricingOffer[] = [];
  let current = empty();
  let rowCount = 0;
  for (const field of offerRows)
    for (const row of offer[field]) {
      const candidate = { ...current, [field]: [...current[field], row] };
      if (
        rowCount > 0 &&
        Buffer.byteLength(JSON.stringify(candidate)) > WEBSITE_DETAIL_CHUNK_PAYLOAD_BYTES
      ) {
        fragments.push(current);
        current = { ...empty(), [field]: [row] };
        rowCount = 1;
      } else {
        current = candidate;
        rowCount += 1;
      }
    }
  return fragments.length === 0 && rowCount === 0 ? [offer] : [...fragments, current];
}

function boundedChunks<Value, Chunk>(
  values: readonly Value[],
  makeChunk: (values: Value[], chunk: number) => Chunk,
  label: string,
): Chunk[] {
  const chunks: Chunk[] = [];
  let current: Value[] = [];
  let payloadBytes = 0;

  function emit(): void {
    if (current.length === 0) return;
    const chunk = makeChunk(current, chunks.length);
    if (Buffer.byteLength(JSON.stringify(chunk)) > WEBSITE_DETAIL_CHUNK_MAX_BYTES)
      throw new Error(
        `${label} chunk ${chunks.length} exceeds ${WEBSITE_DETAIL_CHUNK_MAX_BYTES} bytes`,
      );
    chunks.push(chunk);
    current = [];
    payloadBytes = 0;
  }

  for (const value of values) {
    const bytes = Buffer.byteLength(JSON.stringify(value));
    if (current.length > 0 && payloadBytes + 1 + bytes > WEBSITE_DETAIL_CHUNK_PAYLOAD_BYTES) emit();
    current.push(value);
    payloadBytes += (current.length === 1 ? 0 : 1) + bytes;
  }
  emit();
  return chunks;
}

function pricingSummary(
  view: ModelPricingView,
  model: ProviderModel,
  labels: CategoricalMetadataIndex,
) {
  const summary = projectPricingTableSummaryFromView(view, model);
  const input = websitePricingCell(summary.input);
  const cache = websitePricingCell(summary.cache);
  const output = websitePricingCell(summary.output);
  return {
    representative: summary.representative,
    outcome: view.outcome,
    ...(input || cache || output
      ? {}
      : { status: pricingStatus(view, model, labels, summary.single) }),
    ...(input && { input }),
    ...(cache && { cache }),
    ...(output && { output }),
  };
}

function websitePricingCell(slot: PricingTableSlot | undefined): WebsitePricingSummary["input"] {
  if (slot === undefined) return undefined;
  if (slot.kind === "varies") return { varies: true, description: slot.description };
  return slot.kind === "reference" ? { ...slot.cell, basis: slot.basis } : slot.cell;
}

// An indicative quote stays outside exact rate columns and the calculator.
function mediaEstimate(offer: PricingOffer) {
  if (offer.states.length) return;
  const [term, other] = offer.terms.filter((t) => t.term_key.endsWith(":estimate"));
  if (other || term?.kind !== "raw" || term.variants.length !== 1) return;
  const variant = term.variants[0];
  if (
    !variant ||
    variant.reason !== "unknown_applicability" ||
    variant.validity ||
    variant.observations.length !== 1
  )
    return;
  const raw = variant.observations[0]?.raw;
  if (raw?.denomination !== "USD" || !raw.amount) return;
  if (term.term_key === "transcription:estimate") {
    const tokens = offer.terms.filter((t) => t !== term);
    if (
      variant.impact !== "informational" ||
      raw.unit !== "minute" ||
      !/^\d+(?:\.\d+)?$/.test(raw.amount) ||
      tokens.length !== 2 ||
      !tokens.every(
        (t) =>
          t.kind === "raw" &&
          t.variants.length === 1 &&
          t.variants[0]?.reason === "unknown_meter" &&
          !t.variants[0].validity &&
          t.variants[0].observations.every(
            (o) => o.raw.unit === "per 1M tokens" && /^\$\d+(?:\.\d+)?$/.test(o.raw.amount ?? ""),
          ),
      )
    )
      return;
    return {
      label: `Est. $${raw.amount}/min`,
      description:
        "Provider estimate per minute of transcription at Standard pricing. Billing is token-based. The provider does not specify the token modalities.",
    };
  }
  if (
    offer.terms.length !== 1 ||
    variant.impact !== "base_price" ||
    variant.possible_scope?.any_of.some((clause) => clause.all_of.length > 0) ||
    (raw.unit !== "image" && raw.unit !== "video") ||
    term.term_key !== `${raw.unit}_generation:estimate` ||
    !/^\d+(?:\.\d+)?\+?$/.test(raw.amount)
  )
    return;
  const spec = raw.label ? ` at ${raw.label}` : "";
  return {
    label: `Est. $${raw.amount}/${raw.unit}`,
    description: `Provider estimate of USD ${raw.amount} per ${raw.unit}${spec}. Actual charges depend on the request. No exact unit rate is available.`,
  };
}

// A credit-adjusted quote is indicative only. Both directions must come from one scope.
function creditEstimate(offer: PricingOffer, observedAt: string | undefined) {
  if (!observedAt || offer.states.length) return;
  const [credit, duplicate] = offer.terms.filter((term) =>
    /^(?:sync\/)?credit_adjusted_per_million_tokens$/.test(term.term_key),
  );
  if (duplicate || credit?.kind !== "raw") return;
  const matches = credit.variants.filter(
    ({ possible_scope, validity }) =>
      possible_scope?.any_of.every(({ all_of }) =>
        ["deployment_scope", "served_service_tier"].every((key) =>
          all_of.some((c) => c.dimension.namespace === "kmodels" && c.dimension.value === key),
        ),
      ) &&
      validity?.until &&
      publishedValidityStatus(validity, observedAt) === "current" &&
      evaluateApplicability(possible_scope, [
        {
          kind: "categorical",
          dimension: { namespace: "kmodels", value: "execution" },
          value: { namespace: "kmodels", value: "request" },
        },
        {
          kind: "categorical",
          dimension: { namespace: "provider", provider_id: "vertex", value: "invocation_mode" },
          value: { namespace: "provider", provider_id: "vertex", value: "sync" },
        },
        {
          kind: "categorical",
          dimension: { namespace: "kmodels", value: "deployment_scope" },
          value: { namespace: "provider", provider_id: "vertex", value: "global" },
        },
        {
          kind: "categorical",
          dimension: { namespace: "kmodels", value: "served_service_tier" },
          value: { namespace: "provider", provider_id: "vertex", value: "standard" },
        },
        {
          kind: "decimal",
          dimension: { namespace: "kmodels", value: "context_tokens" },
          value: "1",
          unit: { factors: [{ unit: { namespace: "kmodels", value: "token" }, power: 1 }] },
        },
      ]).state === "true",
  );
  const [match, other] = matches;
  if (!match || other) return;
  const amount = (meter: string) => {
    const rows = match.observations.filter(({ raw }) => raw.meter === meter);
    const value = rows[0]?.raw.amount;
    if (
      value &&
      /^\d+(?:\.\d+)?$/.test(value) &&
      rows.every(({ raw }) => raw.denomination === "USD" && raw.amount === value)
    )
      return value;
  };
  const input = amount("input_text");
  const output = amount("output_text");
  if (input && output)
    return {
      label: `After credits $${input} in · $${output} out`,
      description: `Standard global pricing per million text tokens at short context through ${match.validity?.until?.value}, assuming eligibility for account credits. This quote excludes the gross request rate.`,
    };
}

// A delegated quote can be compared in its published currency, without
// choosing a settlement method or turning overlapping DBU rates into USD.
function passThroughReference(offer: PricingOffer) {
  if (offer.states.length || offer.terms.length !== 4) return;
  const amounts = new Map<string, string>();
  for (const term of offer.terms) {
    if (term.kind !== "rate" || term.variants.length || term.meter.namespace !== "kmodels") return;
    const rows = term.raw_variants;
    if (
      !rows.every((v) => v.reason === "conflicting_values") ||
      !rows.some((v) => v.observations.some((o) => o.raw.denomination === "DBU"))
    )
      return;
    const [quote, other] = rows.flatMap((v) =>
      v.observations
        .filter((o) => o.raw.denomination !== "DBU")
        .map((o) => ({ raw: o.raw, validity: v.validity })),
    );
    if (!quote || other || quote.validity) return;
    const { raw } = quote;
    if (
      raw.unit !== "Google pass-through price per 1M tokens" ||
      raw.denomination !== "USD" ||
      raw.meter !== term.meter.value ||
      !raw.amount ||
      !/^\$\d+(?:\.\d+)?$/.test(raw.amount) ||
      raw.conditions?.length !== 2 ||
      !raw.conditions.some((c) => c.dimension === "endpoint" && c.value === "global") ||
      !raw.conditions.some((c) => c.dimension === "service_tier" && c.value === "standard")
    )
      return;
    amounts.set(raw.meter, raw.amount);
  }
  const input = amounts.get("input_text"),
    output = amounts.get("output_text"),
    image = amounts.get("output_image");
  if (input && input === amounts.get("input_image") && output && image)
    return {
      label: `USD ref. ${input} in · ${output} out`,
      description: `Google pass-through reference per million tokens, Standard global endpoint. Text or image input ${input}, text output ${output}, image output ${image}. Databricks also lists DBU rates. Which tariff applies is unresolved.`,
    };
}

function pricingStatus(
  view: ModelPricingView,
  model: ProviderModel,
  labels: CategoricalMetadataIndex,
  singleRate: PricingTableSummary["single"],
) {
  if (view.outcome === "not_applicable")
    return {
      label: "No offer",
      description: "No public hosted pricing offer applies to this model.",
    };
  if (view.outcome === "unknown") {
    const service = manifests.find(
      ({ provider }) => provider.id === model.provider_id,
    )?.unpricedService;
    return {
      label: "Unknown",
      description:
        service && model.service_families?.includes(service.family)
          ? service.description
          : "Available sources do not establish whether pricing applies.",
    };
  }
  const modelRef = model.uid;
  if (view.modelMechanisms.length === 0) {
    const resourceOffers = [
      ...view.optionalServices,
      ...view.automaticComponents,
      ...view.capacity,
      ...view.plans,
      ...view.standaloneOffers,
    ];
    if (
      resourceOffers.some((offer) =>
        offer.states.some(
          ({ state, applicability }) =>
            state === "externally_billed" &&
            evaluateModelApplicability(applicability, modelRef).state !== "false",
        ),
      )
    )
      return {
        label: "External cost",
        description:
          "A self-hosted or externally billed execution path exists; infrastructure cost is set outside this provider price book.",
      };
    if (view.capacity.length > 0)
      return {
        label: "Capacity",
        description:
          "A published capacity rate applies to this model. Open model details to select the resource and Region; request usage charges may be separate.",
      };
    if (view.optionalServices.length === 0 && view.automaticComponents.length === 0)
      return {
        label: "Related offers",
        description: "Open model details to see the related pricing offers.",
      };
    return {
      label: "Service charges",
      description:
        "Separate service prices relate to this model, but no model inference or hosting rate is established.",
    };
  }
  if (singleRate !== undefined) {
    const offerName = view.modelMechanisms.length === 1 ? view.modelMechanisms[0]!.name : undefined;
    const capacity = view.capacity.length > 0 ? " Capacity charges are separate." : "";
    const suffix =
      singleRate.kind === "reference"
        ? ` ${singleRate.basis}.${capacity}`
        : `${capacity} Open model details for applicable services and pricing notes.`;
    return {
      label: `${singleRate.cell.amount} / ${singleRate.cell.displayUnit}`,
      description: `${offerName ?? "Model rate"}: ${singleRate.cell.accessibleText}.${suffix}`,
    };
  }
  if (view.modelMechanisms.length > 1)
    return {
      label: `${view.modelMechanisms.length} offers`,
      description: "Open model details to compare the available model offers.",
    };

  const offer = view.modelMechanisms[0]!;
  const estimate =
    mediaEstimate(offer) ??
    creditEstimate(offer, view.snapshot?.observed_at) ??
    passThroughReference(offer);
  if (estimate) return estimate;
  const summary = offerStateSummary(offer, modelRef);
  if (summary === "Free")
    return {
      label: "0",
      description: "The provider publishes this model offer as free.",
    };
  if (summary === "Custom quote")
    return {
      label: "Quote",
      description: "The provider publishes this offer without a standard public price.",
    };
  if (summary === "Price not published")
    return {
      label: "Unpublished",
      description: "A hosted offer exists, but its price is not publicly available.",
    };
  if (summary === "Incomplete")
    return {
      label: "Incomplete",
      description: "Some official pricing facts cannot yet be expressed as exact rates.",
    };
  if (pricingSelectors(offer, labels).some((selector) => !hasFixedValue(selector)))
    return {
      label: "Varies",
      description: "Price varies by request context. Open model details to choose the options.",
    };
  const rateCount = applicableRateCount(offer, modelRef);
  if (rateCount === 1)
    return {
      label: "1 rate",
      description:
        "This model has one base rate with conditions that require model details to interpret.",
    };
  if (rateCount > 1)
    return {
      label: `${rateCount} rates`,
      description: `This model has ${rateCount} simultaneous base rates, so one Input, Cache, or Output number would omit part of the cost. Open model details to see them.`,
    };
  return {
    label: "Pricing",
    description:
      "Exact pricing is available but cannot be represented by the Input, Cache, and Output summary. Open model details to see it.",
  };
}

export function websiteModelDetail(
  pricing: PricingCatalog,
  model: ProviderModel,
): WebsiteModelDetail {
  return websiteModelDetailFromView(
    modelPricingView(pricing, model),
    model,
    categoricalMetadataIndex(pricing),
    providerAtomIndex(pricing),
  );
}

function websiteModelDetailFromView(
  view: ModelPricingView,
  model: ProviderModel,
  labels: CategoricalMetadataIndex,
  atoms: ProviderAtomIndex,
): WebsiteModelDetail {
  const pricingDetail = websitePricingDetail(view, model.uid, labels, atoms);
  const deploymentAvailability = groupedDeploymentAvailability(model);
  const limitDetails = websiteClaimStatements(model.limit_details ?? []);
  const capabilityDetails = websiteClaimStatements(model.capability_details ?? []);
  return {
    model_ref: model.uid,
    ...(model.updated_date === undefined ? {} : { updated_date: model.updated_date }),
    ...(model.description === undefined ? {} : { description: model.description }),
    ...(model.model_card === undefined ? {} : { model_card: model.model_card }),
    ...(model.deployment === undefined ? {} : { deployment: model.deployment }),
    ...(model.delivery_modes === undefined ? {} : { delivery_modes: model.delivery_modes }),
    ...(model.api_endpoints === undefined ? {} : { api_endpoints: model.api_endpoints }),
    modalities: model.modalities,
    capabilities: model.capabilities,
    ...(limitDetails.length ? { limit_details: limitDetails } : {}),
    ...(capabilityDetails.length ? { capability_details: capabilityDetails } : {}),
    ...(model.limits.max_output_tokens === undefined
      ? {}
      : { max_output_tokens: model.limits.max_output_tokens }),
    scope: model.scope,
    ...(model.access_conditions?.length
      ? {
          access_conditions: model.access_conditions.map(({ kind, market, month_day }) => ({
            kind,
            market,
            month_day,
          })),
        }
      : {}),
    ...(model.availability === undefined
      ? {}
      : { deployment_availability: deploymentAvailability }),
    ...(pricingDetail === undefined ? {} : { pricing: pricingDetail }),
  };
}

function groupedDeploymentAvailability(
  model: ProviderModel,
): NonNullable<WebsiteModelDetail["deployment_availability"]> {
  const regionsByDeployment = new Map<string, Set<string>>();
  for (const { deployment_type, region } of model.availability ?? []) {
    const regions = regionsByDeployment.get(deployment_type) ?? new Set<string>();
    regions.add(region);
    regionsByDeployment.set(deployment_type, regions);
  }
  return [...regionsByDeployment]
    .sort(([left], [right]) => compareUtf8(left, right))
    .map(([deployment_type, regions]) => ({
      deployment_type,
      regions: [...regions].sort(compareUtf8),
    }));
}

function websitePricingDetail(
  view: ModelPricingView,
  modelRef: string,
  labels: CategoricalMetadataIndex,
  atoms: ProviderAtomIndex,
): WebsitePricingDetail | undefined {
  const snapshot = websiteSnapshot(view.snapshot);
  if (view.outcome !== "offers")
    return snapshot === undefined
      ? undefined
      : websitePricingDetailSchema.parse({ snapshot, offers: [] });
  const offers = [
    ...view.modelMechanisms.map((offer) => ({
      offer,
      group: "model_mechanism" as const,
      mechanismRefs: undefined,
    })),
    ...view.optionalServices.map((offer) => ({
      offer,
      group: "optional_service" as const,
      mechanismRefs: view.mechanismRefsByRelatedOffer.get(offer.id),
    })),
    ...view.automaticComponents.map((offer) => ({
      offer,
      group: "automatic_component" as const,
      mechanismRefs: view.mechanismRefsByRelatedOffer.get(offer.id),
    })),
    ...view.capacity.map((offer) => ({
      offer,
      group: "capacity" as const,
      mechanismRefs: view.mechanismRefsByRelatedOffer.get(offer.id),
    })),
    ...view.plans.map((offer) => ({
      offer,
      group: "plan" as const,
      mechanismRefs: view.mechanismRefsByRelatedOffer.get(offer.id),
    })),
    ...view.standaloneOffers.map((offer) => ({
      offer,
      group: "standalone" as const,
      mechanismRefs: view.mechanismRefsByRelatedOffer.get(offer.id),
    })),
  ].map(({ offer, group, mechanismRefs }) => {
    const projected = websiteOffer(view.books, offer, group, modelRef, labels, atoms, {
      ...(mechanismRefs === undefined || mechanismRefs.length === 0 ? {} : { mechanismRefs }),
      observedAt: view.snapshot?.observed_at,
    });
    const resource =
      group === "optional_service" || group === "automatic_component" || group === "standalone"
        ? view.books.find((book) => book.offers.includes(offer))
        : undefined;
    const links =
      mechanismRefs === undefined ? [] : websiteMechanismLinks(view, offer, projected.selectors);
    const choice = group === "capacity" ? capacityChoice(offer, projected) : undefined;
    return {
      ...projected,
      title: serviceOfferTitle(
        resource?.scope.kind === "provider_resource"
          ? resourceTitle(resource.name, resource.scope.resource_key)
          : undefined,
        projected.title,
      ),
      ...(links.length === 0 ? {} : { mechanism_links: links }),
      ...(choice === undefined ? {} : { capacity_choice: choice }),
    };
  });
  return websitePricingDetailSchema.parse({
    ...(snapshot === undefined ? {} : { snapshot }),
    offers,
  });
}

function websiteMechanismLinks(
  view: ModelPricingView,
  service: PricingOffer,
  selectors: readonly WebsitePricingSelector[],
): NonNullable<WebsitePricingOffer["mechanism_links"]> {
  const account = { namespace: "kmodels", value: "account_eligibility" } as const;
  const accountKey = canonicalJsonKey(account);
  const isGeminiGrounding =
    selectors.some(({ key }) => key === accountKey) &&
    view.books.some(
      (book) =>
        book.provider_id === "gemini" &&
        book.scope.kind === "provider_resource" &&
        ["google-search", "google-maps"].includes(book.scope.resource_key) &&
        book.offers.some(({ id }) => id === service.id),
    );
  return uniqueCanonicalValues(
    view.modelMechanisms.flatMap((mechanism) =>
      [
        ...service.relations.filter(({ target }) => target.offer_refs.includes(mechanism.id)),
        ...mechanism.relations.filter(({ target }) => target.offer_refs.includes(service.id)),
      ].map(({ kind, applicability, validity }) => ({
        offer_ref: mechanism.id,
        kind,
        applicability,
        ...(validity === undefined ? {} : { validity }),
        ...(isGeminiGrounding &&
        kind === "compatible_with" &&
        [...offerConditions(mechanism)].some(
          ({ dimension }) => canonicalJsonKey(dimension) === accountKey,
        )
          ? { shared_dimensions: [account] }
          : {}),
      })),
    ),
  );
}

function capacityChoice(
  offer: PricingOffer,
  projected: WebsitePricingOffer,
): WebsitePricingOffer["capacity_choice"] {
  const selector = projected.selectors.find(
    ({ dimension }) => dimension.namespace === "kmodels" && dimension.value === "capacity",
  );
  if (selector?.kind !== "categorical" || selector.values.length !== 1) return;
  const option = selector.values[0];
  if (option === undefined) return;
  const rates = offer.terms.flatMap((term) => (term.kind === "rate" ? term.variants : []));
  if (rates.length === 0 || rates.some(({ charge_binding }) => charge_binding === undefined))
    return;
  const optionKey = canonicalJsonKey(option.value);
  if (
    rates.some(({ applicability }) =>
      applicability.any_of.some(
        ({ all_of }) =>
          !all_of.some(
            (condition) =>
              condition.kind === "categorical" &&
              condition.dimension.namespace === "kmodels" &&
              condition.dimension.value === "capacity" &&
              condition.values.length === 1 &&
              condition.values.some((value) => canonicalJsonKey(value) === optionKey),
          ),
      ),
    )
  )
    return;
  const signals = uniqueCanonicalValues(rates.map(({ charge_binding }) => charge_binding?.signal));
  if (signals.length !== 1) return;
  return {
    group_key: canonicalJsonHash([offer.offer_key, offer.name, signals[0]]),
    label: option.label,
  };
}

function resourceTitle(name: string | undefined, key: string): string {
  return name ?? formatSentenceCase(key.replaceAll("-", "_"));
}

function websiteProviderPricingResources(
  pricing: PricingCatalog,
  providerId: string,
  labels: CategoricalMetadataIndex,
  atoms: ProviderAtomIndex,
): Array<{
  id: string;
  title: string;
  kind: string;
  raw_only: boolean;
  offers: WebsitePricingOffer[];
}> {
  const books = pricing.books.filter(({ provider_id }) => provider_id === providerId);
  return books
    .filter(({ scope }) => scope.kind === "provider_resource" && scope.model_refs.length === 0)
    .map((book) => {
      if (book.scope.kind !== "provider_resource")
        throw new Error(`Provider resource ${book.book_key} lost its scope`);
      return {
        id: book.id,
        title: resourceTitle(book.name, book.scope.resource_key),
        kind:
          book.scope.resource_kind.namespace === "kmodels"
            ? formatSentenceCase(book.scope.resource_kind.value)
            : formatSentenceCase(book.scope.resource_kind.value.replaceAll("-", "_")),
        raw_only: isRawOnlyResource(book),
        offers: book.offers.map((offer) =>
          websiteOffer(books, offer, "standalone", undefined, labels, atoms, {
            unnormalizedLimit: PROVIDER_UNNORMALIZED_PREVIEW_LIMIT,
            observedAt: pricing.provider_snapshots.find(
              ({ provider_id }) => provider_id === providerId,
            )?.observed_at,
          }),
        ),
      };
    })
    .sort(
      (left, right) =>
        Number(left.raw_only) - Number(right.raw_only) ||
        compareUtf8(left.title, right.title) ||
        compareUtf8(left.id, right.id),
    );
}

function isRawOnlyResource(book: PricingBook): boolean {
  return book.offers.every(
    (offer) =>
      offer.terms.length > 0 &&
      offer.terms.every(({ kind }) => kind === "raw") &&
      offer.states.every(({ state }) => state === "not_published") &&
      offer.relations.length === 0 &&
      offer.enrollment.length === 0 &&
      offer.settlement.length === 0,
  );
}

function websiteSnapshot(snapshot: ProviderPricingSnapshot | undefined) {
  if (snapshot === undefined) return;
  return snapshot.publication === "retained"
    ? {
        observed_at: snapshot.observed_at,
        publication: snapshot.publication,
        refresh_failure: {
          attempted_at: snapshot.refresh_failure.attempted_at,
          message: refreshFailureMessage(snapshot.refresh_failure.code),
        },
      }
    : {
        observed_at: snapshot.observed_at,
        publication: snapshot.publication,
      };
}

function refreshFailureMessage(code: PricingRefreshFailureCode): string {
  switch (code) {
    case "source_unavailable":
      return "A public pricing source could not be refreshed.";
    case "source_schema_changed":
      return "A public pricing source no longer matched its reviewed format.";
    case "pricing_validation_failed":
      return "The refreshed pricing data did not pass validation.";
    case "provider_refresh_failed":
      return "The provider refresh did not complete.";
    case "pricing_not_observed":
      return "The refresh did not produce a complete public pricing snapshot.";
  }
}

function websiteOffer(
  books: PricingBook[],
  offer: PricingOffer,
  group: WebsitePricingOffer["group"],
  modelRef: string | undefined,
  labels: CategoricalMetadataIndex,
  atoms: ProviderAtomIndex,
  options: {
    unnormalizedLimit?: number;
    mechanismRefs?: readonly string[];
    observedAt?: string | undefined;
  } = {},
): WebsitePricingOffer {
  const states = offer.states.map((state, index) => ({
    key: `state:${index}`,
    state: state.state,
    label: stateLabel(state.state),
    ...scopeFields(state, labels),
  }));
  const rateTerms: { rank: number; label: string; rows: WebsitePricingOffer["rates"] }[] = [];
  const allowances: WebsitePricingOffer["allowances"] = [];
  const contributions: WebsitePricingOffer["contributions"] = [];
  const unnormalized: WebsitePricingOffer["unnormalized"] = [];

  for (const term of offer.terms) {
    const label =
      term.kind === "rate"
        ? rateTermLabel(term, atoms)
        : term.kind === "allowance"
          ? "Allowance"
          : formatSentenceCase(term.term_key.replaceAll("-", "_"));
    if (term.kind === "rate") {
      const rows = term.variants.map((variant, index) => {
        const price = displayUnitPrice(variant.price, variant.observations, {
          tokenDisplay: "source",
        });
        const key = `${term.id}:rate:${index}`;
        return {
          key,
          term_ref: term.id,
          label,
          amount: price.amount,
          unit: `per ${price.displayUnit}`,
          accessible_text: price.accessibleText,
          ...(variant.charge_binding === undefined
            ? {}
            : { driver: chargeDriver(variant.charge_binding, atoms) }),
          ...scopeFields(variant, labels),
        };
      });
      rateTerms.push({ rank: rateMeterRank(term.meter), label, rows });
    } else if (term.kind === "allowance") {
      term.variants.forEach((variant, index) => {
        const terms = [...new Set(variant.observations.flatMap(({ raw }) => raw.fragment ?? []))];
        allowances.push({
          key: `${term.id}:allowance:${index}`,
          value: formatAllowanceBenefit(variant.benefit),
          target: allowanceTarget(variant.target, offer, atoms),
          reset: resetLabel(variant.reset),
          ...(terms.length ? { published_terms: terms } : {}),
          ...scopeFields(variant, labels),
        });
      });
    } else if (term.kind === "contribution") {
      term.variants.forEach((variant, index) => {
        contributions.push({
          key: `${term.id}:contribution:${index}`,
          label,
          target: contributionTarget(books, variant.target_rate_refs, atoms),
          drivers: variant.charge_bindings.map((binding) => chargeDriver(binding, atoms)),
          ...scopeFields(variant, labels),
        });
      });
    }

    const variants = term.kind === "raw" ? term.variants : term.raw_variants;
    variants.forEach((variant, index) => {
      const details = [...new Set(variant.observations.flatMap(({ raw }) => rawFactDetails(raw)))];
      unnormalized.push({
        key: `${term.id}:raw:${index}`,
        label,
        impact: variant.impact,
        reason: formatSentenceCase(variant.reason),
        ...(details.length === 0 ? {} : { details }),
        ...(variant.possible_scope === undefined ? {} : { possible_scope: variant.possible_scope }),
        ...(variant.validity === undefined ? {} : { validity: variant.validity }),
      });
    });
  }

  rateTerms.sort((left, right) => left.rank - right.rank || compareUtf8(left.label, right.label));

  return {
    id: offer.id,
    ...(offer.selection === undefined || options.observedAt === undefined
      ? {}
      : {
          commercial_selection: {
            observed_at: options.observedAt,
            claims: offer.selection.map(({ observations: _observations, ...claim }) => claim),
          },
        }),
    title: offer.name ?? formatSentenceCase(offer.offer_key),
    group,
    ...(options.mechanismRefs === undefined ? {} : { mechanism_refs: [...options.mechanismRefs] }),
    billing_mode: billingMode(offer.billing_mode, atoms),
    ...(offer.relations.length === 0 ? {} : { composition: relationLabel(books, offer) }),
    state_summary: mediaEstimate(offer) ? "Estimated" : offerStateSummary(offer, modelRef),
    selectors: pricingSelectors(offer, labels),
    states,
    rates: rateTerms.flatMap(({ rows }) => rows),
    allowances,
    contributions,
    enrollment: offer.enrollment.map((variant, index) => ({
      key: `enrollment:${index}`,
      label: enrollmentLabel(variant.state),
      ...scopeFields(variant, labels),
    })),
    settlement: offer.settlement.map((variant, index) => ({
      key: `settlement:${index}`,
      channel: formatSentenceCase(variant.channel),
      biller: variant.biller,
      payment_sources: variant.payment_sources.map((source) => formatSentenceCase(source)),
      ...scopeFields(variant, labels),
    })),
    unnormalized_count: unnormalized.length,
    unnormalized:
      options.unnormalizedLimit === undefined
        ? unnormalized
        : unnormalized.slice(0, options.unnormalizedLimit),
  };
}

function scopeFields(
  value: Pick<PricingOffer["states"][number], "applicability" | "validity">,
  labels: CategoricalMetadataIndex,
) {
  return {
    applicability: value.applicability,
    applicability_label: applicabilityLabel(value.applicability, labels),
    ...(value.validity === undefined ? {} : { validity: value.validity }),
  };
}

function rawFactDetails(raw: RawPriceFact): string[] {
  const price = [raw.amount, raw.denomination].filter((value) => value !== undefined).join(" ");
  const details = [
    raw.label,
    price === "" ? undefined : price,
    raw.unit === undefined ? undefined : `Unit: ${raw.unit}`,
    raw.meter === undefined ? undefined : `Meter: ${raw.meter}`,
    raw.formula === undefined ? undefined : `Formula: ${raw.formula}`,
    raw.validity === undefined ? undefined : `Validity: ${raw.validity}`,
    raw.conditions?.map(({ dimension, value }) => `${dimension}: ${value}`).join(", "),
  ].filter((value): value is string => value !== undefined);
  return details;
}

function pricingSelectors(
  offer: PricingOffer,
  labels: CategoricalMetadataIndex,
): WebsitePricingSelector[] {
  const cache = selectorCache.get(offer);
  const cached = cache?.get(labels);
  if (cached !== undefined) return cached;
  const byDimension = conditionsByDimension(offerConditions(offer));
  const selectors = [...byDimension.entries()]
    .map(([key, conditions]) => pricingSelector(key, conditions, labels))
    .sort((left, right) => compareUtf8(left.label, right.label));
  const created = cache ?? new WeakMap<CategoricalMetadataIndex, WebsitePricingSelector[]>();
  created.set(labels, selectors);
  if (cache === undefined) selectorCache.set(offer, created);
  return selectors;
}

export function inferencePricingOptions(
  conditions: Iterable<PriceCondition>,
  pricing: PricingCatalog,
): WebsitePricingSelector[] {
  const labels = categoricalMetadataIndex(pricing);
  return [...conditionsByDimension(conditions)]
    .map(([key, values]) => pricingSelector(key, values, labels))
    .sort((left, right) => compareUtf8(left.label, right.label));
}

function conditionsByDimension(
  conditions: Iterable<PriceCondition>,
): Map<string, PriceCondition[]> {
  const grouped = new Map<string, PriceCondition[]>();
  for (const condition of conditions) {
    if (isModelDimension(condition.dimension)) continue;
    const key = canonicalJsonKey(condition.dimension);
    const current = grouped.get(key);
    if (current === undefined) grouped.set(key, [condition]);
    else current.push(condition);
  }
  return grouped;
}

function pricingSelector(
  key: string,
  conditions: PriceCondition[],
  labels: CategoricalMetadataIndex,
): WebsitePricingSelector {
  const first = conditions[0];
  if (first === undefined) throw new Error(`Pricing selector ${key} has no conditions`);
  const base = {
    key,
    label: formatDimension(first.dimension),
    dimension: first.dimension,
  };
  if (first.kind === "categorical") {
    const values = new Map(
      conditions.flatMap((condition) => {
        if (condition.kind !== "categorical") return [];
        return condition.values.map((value) => {
          const valueKey = canonicalJsonKey(value);
          const metadata = categoricalMetadata(labels, first.dimension, value);
          return [
            valueKey,
            {
              key: valueKey,
              label: metadata.label,
              value,
              ...(metadata.schedule === undefined ? {} : { schedule: metadata.schedule }),
            },
          ] as const;
        });
      }),
    );
    return {
      ...base,
      kind: "categorical",
      values: [...values.values()].sort((left, right) => compareUtf8(left.label, right.label)),
    };
  }
  if (first.kind === "boolean") return { ...base, kind: "boolean" };

  const ranges = [
    ...new Map(
      conditions.flatMap((condition) => {
        if (condition.kind !== "decimal_range") return [];
        const range = {
          ...(condition.lower === undefined ? {} : { lower: condition.lower }),
          ...(condition.upper === undefined ? {} : { upper: condition.upper }),
        };
        return [[canonicalJsonKey(range), range] as const];
      }),
    ).values(),
  ];
  const exactValues = ranges.flatMap(({ lower, upper }) =>
    lower !== undefined &&
    upper !== undefined &&
    lower.inclusive &&
    upper.inclusive &&
    lower.value === upper.value
      ? [lower.value]
      : [],
  );
  if (exactValues.length === ranges.length)
    return {
      ...base,
      kind: "decimal_values",
      unit: first.unit,
      values: exactValues.sort((left, right) =>
        compareRationals(rationalFromDecimal(left), rationalFromDecimal(right)),
      ),
    };
  const buckets = decimalBuckets(first.dimension, ranges);
  if (buckets !== undefined)
    return { ...base, kind: "decimal_buckets", unit: first.unit, values: buckets };
  return { ...base, kind: "decimal_range", unit: first.unit, ranges };
}

function categoricalMetadataIndex(pricing: PricingCatalog): CategoricalMetadataIndex {
  const labels = new Map<string, CategoricalMetadata>();
  for (const vocabulary of pricing.provider_vocabularies)
    for (const atom of vocabulary.atoms)
      if (
        atom.kind === "categorical_value" &&
        (atom.label !== undefined || atom.schedule !== undefined)
      )
        addCategoricalMetadata(
          labels,
          categoricalLabelIdentity(vocabulary.provider_id, atom.dimension, atom.key),
          {
            ...(atom.label === undefined ? {} : { label: atom.label }),
            ...(atom.schedule === undefined ? {} : { schedule: atom.schedule }),
          },
        );
  const providerManifests: readonly ProviderManifest[] = manifests;
  for (const manifest of providerManifests)
    for (const label of manifest.pricingCategoricalLabels ?? [])
      addCategoricalMetadata(
        labels,
        categoricalLabelIdentity(manifest.provider.id, label.dimension, label.value),
        { label: label.label },
      );
  return labels;
}

function providerAtomIndex(pricing: PricingCatalog): ProviderAtomIndex {
  const atoms = new Map<string, ProviderAtomRegistryEntry>();
  for (const vocabulary of pricing.provider_vocabularies)
    for (const atom of vocabulary.atoms) {
      if (atom.kind === "categorical_value") continue;
      const key = providerAtomIdentity(vocabulary.provider_id, atom.kind, atom.key);
      if (atoms.has(key)) throw new Error(`Duplicate provider pricing atom ${key}`);
      atoms.set(key, atom);
    }
  return atoms;
}

function providerAtomIdentity(providerId: string, kind: string, key: string): string {
  return canonicalJsonKey([providerId, kind, key]);
}

function providerAtom(
  atoms: ProviderAtomIndex,
  providerId: string,
  kind: Exclude<ProviderAtomRegistryEntry["kind"], "categorical_value" | "dimension">,
  key: string,
): ProviderAtomRegistryEntry {
  const atom = atoms.get(providerAtomIdentity(providerId, kind, key));
  if (atom === undefined || atom.kind !== kind)
    throw new Error(`Missing ${providerId} ${kind} atom ${key}`);
  return atom;
}

function addCategoricalMetadata(
  labels: Map<string, CategoricalMetadata>,
  identity: string,
  metadata: CategoricalMetadata,
): void {
  const current = labels.get(identity);
  if (
    current !== undefined &&
    ((current.label !== undefined &&
      metadata.label !== undefined &&
      current.label !== metadata.label) ||
      (current.schedule !== undefined &&
        metadata.schedule !== undefined &&
        !sameSchedule(current.schedule, metadata.schedule)))
  )
    throw new Error(`Provider categorical metadata conflicts with its canonical vocabulary`);
  labels.set(identity, {
    ...(current?.label === undefined ? {} : { label: current.label }),
    ...(current?.schedule === undefined ? {} : { schedule: current.schedule }),
    ...metadata,
  });
}

function sameSchedule(
  left: RecurringTimeSchedule | undefined,
  right: RecurringTimeSchedule | undefined,
): boolean {
  if (left === undefined || right === undefined) return left === right;
  return canonicalJsonKey(left) === canonicalJsonKey(right);
}

function categoricalMetadata(
  labels: CategoricalMetadataIndex,
  dimension: PriceDimension,
  value: PriceCategoricalValue,
): { label: string; schedule?: RecurringTimeSchedule } {
  if (value.namespace === "provider") {
    const metadata = labels.get(
      categoricalLabelIdentity(value.provider_id, dimension, value.value),
    );
    if (metadata !== undefined)
      return {
        label: metadata.label ?? formatCategoricalValue(value),
        ...(metadata.schedule === undefined ? {} : { schedule: metadata.schedule }),
      };
  }
  return { label: formatCategoricalValue(value) };
}

function categoricalLabel(
  labels: CategoricalMetadataIndex,
  dimension: PriceDimension,
  value: PriceCategoricalValue,
): string {
  return categoricalMetadata(labels, dimension, value).label;
}

export function applicabilityLabel(
  applicability: PricingOffer["states"][number]["applicability"],
  labels: CategoricalMetadataIndex,
): string {
  const clauses = applicability.any_of.map(({ all_of }) =>
    all_of.filter(({ dimension }) => !isModelDimension(dimension)),
  );
  const first = clauses[0];
  if (first === undefined || clauses.some((conditions) => conditions.length === 0))
    return "All contexts";

  const exact = clauses
    .map((conditions) =>
      conditions.map((condition) => conditionLabel(condition, labels)).join(" · "),
    )
    .join(" or ");
  if (exact.length <= WEBSITE_APPLICABILITY_LABEL_MAX_LENGTH) return exact;

  const common = new Set(first.map(canonicalJsonKey));
  for (const conditions of clauses.slice(1)) {
    const keys = new Set(conditions.map(canonicalJsonKey));
    for (const key of common) if (!keys.has(key)) common.delete(key);
  }
  const commonConditions = first.filter((condition) => common.has(canonicalJsonKey(condition)));
  const byDimension = conditionsByDimension(
    clauses.flatMap((conditions) =>
      conditions.filter((condition) => !common.has(canonicalJsonKey(condition))),
    ),
  );
  const variable = [...byDimension.values()]
    .map((conditions) => dimensionConditionSummary(conditions, labels))
    .sort(compareUtf8);
  const summary = [
    ...commonConditions.map((condition) => conditionLabel(condition, labels)),
    ...variable,
    ...(clauses.length === 1 ? [] : [`${clauses.length} combinations`]),
  ].join(" · ");
  if (summary.length <= WEBSITE_APPLICABILITY_LABEL_MAX_LENGTH) return summary;

  const dimensions = new Set(
    clauses.flatMap((conditions) => conditions.map(({ dimension }) => canonicalJsonKey(dimension))),
  ).size;
  return `Conditional pricing · ${clauses.length} combination${clauses.length === 1 ? "" : "s"} across ${dimensions} dimension${dimensions === 1 ? "" : "s"}`;
}

function conditionLabel(condition: PriceCondition, labels: CategoricalMetadataIndex): string {
  const label = formatDimension(condition.dimension);
  if (condition.kind === "categorical")
    return `${label}: ${condition.values
      .map((value) => categoricalLabel(labels, condition.dimension, value))
      .join(", ")}`;
  if (condition.kind === "boolean") return condition.value ? label : `No ${label.toLowerCase()}`;
  const bounds = [
    condition.lower === undefined
      ? undefined
      : `${condition.lower.inclusive ? "≥" : ">"} ${condition.lower.value}`,
    condition.upper === undefined
      ? undefined
      : `${condition.upper.inclusive ? "≤" : "<"} ${condition.upper.value}`,
  ].filter((value): value is string => value !== undefined);
  return `${label}: ${bounds.join(" · ")} ${formatUnitExpression(condition.unit)}`;
}

function dimensionConditionSummary(
  conditions: PriceCondition[],
  labels: CategoricalMetadataIndex,
): string {
  const first = conditions[0];
  if (first === undefined) throw new Error("Cannot summarize an empty pricing dimension");
  const label = formatDimension(first.dimension);
  if (conditions.every((condition) => condition.kind === "categorical")) {
    const values = [
      ...new Map(
        conditions.flatMap((condition) =>
          condition.kind === "categorical"
            ? condition.values.map((value) => [canonicalJsonKey(value), value] as const)
            : [],
        ),
      ).values(),
    ];
    return values.length <= 3
      ? `${label}: ${values
          .map((value) => categoricalLabel(labels, first.dimension, value))
          .join(", ")}`
      : `${label}: ${values.length} values`;
  }
  if (conditions.every((condition) => condition.kind === "boolean")) return `${label}: yes or no`;
  const variants = new Set(conditions.map(canonicalJsonKey)).size;
  return `${label}: ${variants} ${conditions.every((condition) => condition.kind === "decimal_range") ? "ranges" : "conditions"}`;
}

function categoricalLabelIdentity(
  providerId: string,
  dimension: PriceDimension,
  value: string,
): string {
  return canonicalJsonKey([providerId, dimension, value]);
}

type WebsiteDecimalRange = Extract<
  WebsitePricingSelector,
  { kind: "decimal_range" }
>["ranges"][number];
type WebsiteDecimalBucket = Extract<
  WebsitePricingSelector,
  { kind: "decimal_buckets" }
>["values"][number];

function decimalBuckets(
  dimension: PriceCondition["dimension"],
  ranges: WebsiteDecimalRange[],
): WebsiteDecimalBucket[] | undefined {
  const partition = isWholeNumberDimension(dimension)
    ? integerPartition(ranges)
    : continuousPartition(ranges);
  if (partition === undefined || partition.length === 0) return undefined;
  return partition.map((range) => ({
    key: canonicalJsonKey(range),
    label: decimalBucketLabel(range, dimension),
    ...range,
  }));
}

function integerPartition(ranges: WebsiteDecimalRange[]): WebsiteDecimalRange[] | undefined {
  const normalized = ranges.map((range) => ({
    lower: integerLower(range.lower),
    upper: integerUpper(range.upper),
  }));
  if (normalized.some(({ lower, upper }) => upper !== undefined && upper < lower)) return undefined;
  if (ranges.length === 1) return ranges;
  // Split at every predicate boundary, including boundaries inside wider regional
  // bands. Each choice is then wholly contained in or disjoint from every rule.
  const boundaries = [
    ...new Set(
      normalized.flatMap(({ lower, upper }) =>
        upper === undefined ? [lower] : [lower, upper + 1n],
      ),
    ),
  ].sort((left, right) => (left < right ? -1 : left > right ? 1 : 0));
  const partition: WebsiteDecimalRange[] = [];
  for (const [index, lower] of boundaries.entries()) {
    const next = boundaries[index + 1];
    const covered = normalized.some(
      (range) => range.lower <= lower && (range.upper === undefined || lower <= range.upper),
    );
    if (!covered) {
      if (next !== undefined) return undefined;
      continue;
    }
    partition.push({
      lower: { value: String(lower), inclusive: true },
      ...(next === undefined ? {} : { upper: { value: String(next - 1n), inclusive: true } }),
    });
  }
  return partition;
}

function continuousPartition(ranges: WebsiteDecimalRange[]): WebsiteDecimalRange[] | undefined {
  const sorted = [...ranges].sort(compareRangeLower);
  if (sorted.length === 0) return undefined;
  for (let index = 1; index < sorted.length; index++) {
    const previousUpper = sorted[index - 1]?.upper;
    const lower = sorted[index]?.lower;
    if (
      previousUpper === undefined ||
      lower === undefined ||
      compareRationals(
        rationalFromDecimal(previousUpper.value),
        rationalFromDecimal(lower.value),
      ) !== 0 ||
      previousUpper.inclusive === lower.inclusive
    )
      return undefined;
  }
  return sorted.map((range) =>
    range.lower === undefined
      ? {
          lower: { value: "0", inclusive: true },
          ...(range.upper === undefined ? {} : { upper: range.upper }),
        }
      : range,
  );
}

function compareRangeLower(left: WebsiteDecimalRange, right: WebsiteDecimalRange): number {
  if (left.lower === undefined) return right.lower === undefined ? 0 : -1;
  if (right.lower === undefined) return 1;
  return compareRationals(
    rationalFromDecimal(left.lower.value),
    rationalFromDecimal(right.lower.value),
  );
}

function decimalBucketLabel(
  { lower, upper }: WebsiteDecimalRange,
  dimension: PriceCondition["dimension"],
): string {
  if (lower === undefined && upper === undefined) return "≥ 0";
  const context = dimension.namespace === "kmodels" && dimension.value === "context_tokens";
  const format = (value: string) => {
    // Pricing boundaries must stay exact; the model-limit formatter rounds compact numbers.
    if (context && /^\d+000$/.test(value)) {
      const places = value.length > 6 ? 6 : 3;
      const fraction = value.slice(-places).replace(/0+$/, "");
      return `${value.slice(0, -places)}${fraction === "" ? "" : `.${fraction}`}${places === 6 ? "M" : "K"}`;
    }
    return formatDecimal(value);
  };
  if (
    lower !== undefined &&
    upper !== undefined &&
    lower.value === upper.value &&
    lower.inclusive &&
    upper.inclusive
  )
    return format(lower.value);
  if (
    upper !== undefined &&
    (lower === undefined ||
      (lower.value === "0" && (lower.inclusive || context)) ||
      (context && lower.value === "1" && lower.inclusive))
  )
    return `${upper.inclusive ? "≤" : "<"} ${format(upper.value)}`;
  if (lower !== undefined && upper === undefined)
    return `${lower.inclusive ? "≥" : ">"} ${format(lower.value)}`;
  if (lower === undefined || upper === undefined) throw new Error("Incomplete decimal bucket");
  return `${lower.inclusive ? "≥" : ">"} ${format(lower.value)} and ${
    upper.inclusive ? "≤" : "<"
  } ${format(upper.value)}`;
}

function offerStateSummary(offer: PricingOffer, modelRef: string | undefined): string {
  if (
    offerRawVariants(offer).some(
      (variant) =>
        variant.impact === "base_price" &&
        (variant.possible_scope === undefined ||
          applicabilityPossible(variant.possible_scope, modelRef)),
    )
  )
    return "Incomplete";
  const states = [
    ...new Set([
      ...offer.states
        .filter(({ applicability }) => applicabilityPossible(applicability, modelRef))
        .map(({ state }) => stateLabel(state)),
      ...(offer.terms.some(
        (term) =>
          term.kind === "rate" &&
          term.variants.some(({ applicability }) => applicabilityPossible(applicability, modelRef)),
      )
        ? [stateLabel("numeric")]
        : []),
    ]),
  ];
  if (states.length === 0) return "No matching state";
  return states.length === 1 ? states[0]! : `${states.length} pricing states`;
}

function applicabilityPossible(
  applicability: PricingOffer["states"][number]["applicability"],
  modelRef: string | undefined,
): boolean {
  return (
    (modelRef === undefined
      ? evaluateApplicability(applicability, [])
      : evaluateModelApplicability(applicability, modelRef)
    ).state !== "false"
  );
}

function allowanceTarget(
  target: PriceAllowanceTarget,
  offer: PricingOffer,
  atoms: ProviderAtomIndex,
): string {
  if (target.kind === "offers") return `${target.offer_refs.length} offer target`;
  const labels = target.term_refs.map((ref) => {
    const term = offer.terms.find(({ id }) => id === ref);
    return term?.kind === "rate" ? rateTermLabel(term, atoms) : "Rate term";
  });
  return `Applies to ${[...new Set(labels)].join(", ")}`;
}

function contributionTarget(
  books: PricingBook[],
  termRefs: string[],
  atoms: ProviderAtomIndex,
): string {
  const labels = books.flatMap(({ offers }) =>
    offers.flatMap((offer) =>
      offer.terms.flatMap((term) =>
        term.kind === "rate" && termRefs.includes(term.id)
          ? [`${offer.name ?? formatSentenceCase(offer.offer_key)} · ${rateTermLabel(term, atoms)}`]
          : [],
      ),
    ),
  );
  return `Priced by ${[...new Set(labels)].join(", ") || "referenced rate"}`;
}

function relationLabel(books: PricingBook[], offer: PricingOffer): string {
  const offerNames = new Map(
    books.flatMap(({ offers }) =>
      offers.map((candidate) => [
        candidate.id,
        candidate.name ?? formatSentenceCase(candidate.offer_key),
      ]),
    ),
  );
  return offer.relations
    .map((relation) => {
      const names = relation.target.offer_refs.map((ref) => offerNames.get(ref));
      const target =
        names.length <= 3 && names.every((name) => name !== undefined)
          ? names.join(", ")
          : `${names.length} ${names.length === 1 ? "offer" : "offers"}`;
      const prefix =
        relation.kind === "requires"
          ? "Requires one of"
          : relation.kind === "incurs"
            ? "Automatically incurs"
            : relation.kind === "compatible_with"
              ? "Compatible with"
              : "Mutually exclusive with";
      return `${prefix} ${target}`;
    })
    .join("; ");
}

function chargeDriver(
  binding: ChargeBinding,
  atoms: ProviderAtomIndex,
): NonNullable<WebsitePricingOffer["rates"][number]["driver"]> {
  const signal = usageSignalDetails(binding.signal, atoms);
  const aggregation = aggregationDetails(binding.aggregation, atoms);
  const quantityKey = quantitySemanticsKey(binding);
  const methods = binding.quantity_methods;
  const calculation = methods?.length === 1 ? methods[0]?.calculation : undefined;
  const minimum = calculation?.nodes[1];
  const simpleMinimum =
    calculation?.nodes.length === 2 &&
    calculation.result === 1 &&
    calculation.nodes[0]?.op === "signal" &&
    minimum?.op === "minimum" &&
    minimum.input === 0
      ? formatAllowanceBenefit({
          kind: "quantity",
          quantity: { value: minimum.value, unit: signal.unit },
        })
      : undefined;
  return {
    label: signal.label,
    definition: signal.definition,
    ...(simpleMinimum
      ? { minimum: `${simpleMinimum} per ${aggregation.label.toLowerCase()}` }
      : {}),
    aggregation: aggregation.label,
    ...(aggregation.definition === undefined
      ? {}
      : { aggregation_definition: aggregation.definition }),
    resolution_phase: signal.resolution_phase,
    ...(quantityKey === undefined ? {} : { quantity_key: quantityKey }),
  };
}

function quantitySemanticsKey(binding: ChargeBinding): string | undefined {
  const scale =
    binding.scale?.numerator === "1" && binding.scale.denominator === "1"
      ? undefined
      : binding.scale;
  const calculations = uniqueCanonicalValues(
    binding.quantity_methods?.flatMap(({ calculation }) => {
      if (calculation === undefined) return [];
      const onlyNode = calculation.nodes.length === 1 ? calculation.nodes[0] : undefined;
      if (
        onlyNode?.op === "signal" &&
        canonicalJsonKey(onlyNode.signal) === canonicalJsonKey(binding.signal)
      )
        return [];
      return [calculation];
    }) ?? [],
  );
  if (scale === undefined && calculations.length === 0) return;
  return canonicalJsonHash({ ...(scale === undefined ? {} : { scale }), calculations });
}

function usageSignalDetails(signal: UsageSignal, atoms: ProviderAtomIndex) {
  if (signal.namespace === "kmodels")
    return { ...standardUsageSignalDetails[signal.value], unit: standardUsageSignalUnit(signal) };
  const atom = providerAtom(atoms, signal.provider_id, "usage_signal", signal.value);
  if (atom.kind !== "usage_signal") throw new Error(`Invalid usage signal ${signal.value}`);
  return {
    label: atom.label ?? formatSentenceCase(signal.value),
    definition: atom.definition,
    unit: atom.unit,
    resolution_phase: atom.resolution_phase,
  };
}

function aggregationDetails(
  aggregation: ChargeBinding["aggregation"],
  atoms: ProviderAtomIndex,
): { label: string; definition?: string } {
  if (typeof aggregation === "string")
    return {
      label:
        aggregation === "result_item"
          ? "Result item"
          : aggregation === "billing_period"
            ? "Billing period"
            : formatSentenceCase(aggregation),
    };
  const atom = providerAtom(atoms, aggregation.provider_id, "aggregation", aggregation.value);
  return { label: formatSentenceCase(aggregation.value), definition: atom.definition };
}

function billingMode(
  mode: BillingMode,
  atoms: ProviderAtomIndex,
): WebsitePricingOffer["billing_mode"] {
  if (mode.namespace === "kmodels")
    return {
      label:
        mode.value === "usage"
          ? "Usage-based"
          : mode.value === "one_time"
            ? "One-time purchase"
            : formatSentenceCase(mode.value),
    };
  const atom = providerAtom(atoms, mode.provider_id, "billing_mode", mode.value);
  return { label: formatSentenceCase(mode.value), description: atom.definition };
}

function enrollmentLabel(state: PricingOffer["enrollment"][number]["state"]): string {
  switch (state) {
    case "open":
      return "Open enrollment";
    case "waitlist":
      return "Waitlist";
    case "closed_to_new":
      return "Closed to new customers";
    case "private_preview":
      return "Private preview";
    case "account_scoped":
      return "Account-scoped enrollment";
  }
}

function stateLabel(state: PricingOffer["states"][number]["state"]): string {
  switch (state) {
    case "not_supported":
      return "Not supported";
    case "numeric":
      return "Metered pricing";
    case "free":
      return "Free";
    case "included":
      return "Included";
    case "externally_billed":
      return "Externally billed";
    case "custom_quote":
      return "Custom quote";
    case "not_published":
      return "Price not published";
  }
}

function resetLabel(reset: AllowanceReset): string {
  return reset.namespace === "kmodels"
    ? reset.value === "none"
      ? "No reset"
      : `Resets ${reset.value}`
    : `${reset.provider_id} · ${reset.value}`;
}

function rateTermLabel({ label, meter }: PriceRateTerm, atoms: ProviderAtomIndex): string {
  if (meter.namespace === "provider") providerAtom(atoms, meter.provider_id, "meter", meter.value);
  return label ?? formatSentenceCase(meter.value);
}

function hasFixedValue(selector: WebsitePricingSelector): boolean {
  return selector.kind === "categorical" && selector.values.length === 1;
}
