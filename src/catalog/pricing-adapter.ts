import {
  assembleProviderPricing,
  type AtomicModelDisposition,
  type AtomicAllowanceTerm,
  type AtomicContributionTerm,
  type AtomicPricingTerm,
  type AtomicPricingOffer,
  type AtomicPriceState,
  type AtomicProviderPricing,
  type AtomicRateTerm,
  type AtomicRawTerm,
  type AtomicRawVariant,
  type ProviderPricingPartition,
} from "./pricing-assembly.ts";
import { canonicalJson } from "./canonical-json.ts";
import { stableCompactJson } from "./io.ts";
import { pricingBookId, pricingOfferId, pricingTermId } from "./pricing-identifiers.ts";
import { pricingAtomIdentity } from "./pricing-commercial-assembly.ts";
import { unconditionalApplicability } from "./pricing-canonical.ts";
import { rationalFromDecimal } from "./pricing-rational.ts";
import { parsePublishedBoundary } from "./pricing-time.ts";
import {
  canonicalizeSourceUnit,
  canonicalizeUnitPrice,
  type CanonicalSourceUnit,
  type FixedUnitScale,
} from "./pricing-units.ts";
import type {
  PriceApplicability,
  NormalizedPriceObservation,
  PriceCondition,
  PriceDenomination,
  PriceDimension,
  PriceMeter,
  PriceSourceLocator,
  ProviderAtomRegistryEntry,
  PublishedValidity,
  RawPriceFact,
  UnitExpression,
  UnitPrice,
} from "./pricing-schema.ts";
import type { PricingCategoricalLabel, SourceManifest } from "./manifests.ts";
import { applyAnthropicCommercialTopology } from "./anthropic-commercial.ts";
import { applyAzureCommercialTopology, azureContextMatches } from "./azure-pricing-commercial.ts";
import { applyBedrockCommercialTopology } from "./bedrock-commercial.ts";
import { applyCerebrasCommercialTopology } from "./cerebras-commercial.ts";
import { applyCohereCommercialTopology } from "./cohere-commercial.ts";
import { applyDatabricksCommercialTopology } from "./databricks-commercial.ts";
import { applyDashscopeCommercialTopology } from "./dashscope-commercial.ts";
import { applySagemakerCommercialTopology } from "./sagemaker-commercial.ts";
import { applyDeepseekCommercialTopology } from "./deepseek-commercial.ts";
import { applyGeminiCommercialTopology } from "./gemini-commercial.ts";
import { applyHuggingFaceCommercialTopology } from "./huggingface-commercial.ts";
import { applyKimiCommercialTopology } from "./kimi-commercial.ts";
import { applyMetaCommercialTopology } from "./meta-model-api.ts";
import { applyMistralCommercialTopology } from "./mistral-commercial.ts";
import { applyOpenAiCommercialTopology } from "./openai-commercial.ts";
import { applyOllamaCommercialTopology } from "./ollama-commercial.ts";
import { applyVercelCommercialTopology } from "./vercel-commercial.ts";
import { applyVertexCommercialTopology } from "./vertex-commercial.ts";
import { applyXaiCommercialTopology } from "./xai-commercial.ts";
import { applyTypesafeCommercialTopology } from "./typesafe-commercial.ts";
import { applyCommercialSelections } from "./commercial-selection.ts";
import { canonicalizeOfferBoundaries } from "./account-offers.ts";
import { commercialSelectionPolicies } from "./commercial-selection-policies.ts";
import { splitBatchModelOffers } from "./batch-model-offers.ts";
import {
  sourcePriceFactSchema,
  categoricalPriceDimensions,
  sourcePricingFacts,
  commercialFactSourceRefs,
  type ParsedPricingModel,
  type ParsedProviderModel,
  type SourcePriceFact,
  type SourceRawPricingFact,
  type SourcePriceStateFact,
  type SourceCommercialPricingFact,
  type SourcePricingInputFact,
  type SourcePricingFacts,
} from "./pricing-source.ts";

export interface ParsedPricingSource extends SourcePricingFacts {
  source: SourceManifest;
  models: ParsedPricingModel[];
}

export type PublishedPricingModel = Pick<
  ParsedProviderModel,
  | "api_endpoints"
  | "capabilities"
  | "deployment"
  | "modalities"
  | "model_id"
  | "name"
  | "service_families"
  | "status"
  | "tasks"
  | "uid"
  | "version"
>;

export function isPricingSource(source: SourceManifest): boolean {
  const declaresPricing = source.fields.includes("pricing");
  if (declaresPricing !== (source.pricingEvidence !== undefined))
    throw new Error(`Pricing source policy mismatch for ${source.id}`);
  return declaresPricing && !["account", "workspace", "runtime"].includes(source.scope ?? "global");
}

export function isPricingInputSource(source: SourceManifest): boolean {
  return (
    source.fields.includes("pricing_inputs") &&
    !["account", "workspace", "runtime"].includes(source.scope ?? "global")
  );
}

export function isPricingDependencySource(source: SourceManifest): boolean {
  return isPricingSource(source) || isPricingInputSource(source);
}

export function isRequiredPricingSource(source: SourceManifest): boolean {
  return (!source.optional || source.pricingRequired === true) && isPricingDependencySource(source);
}

interface OfferBuilder {
  offerKey: string;
  name: string;
  billingMode: "usage" | "capacity" | "subscription" | "one_time" | "hybrid";
  states: AtomicPriceState[];
  terms: Map<string, AtomicPricingTerm>;
  modelRefs: Set<string>;
  sourceRefs: Set<string>;
}

interface AdapterContext {
  providerId: string;
  bookKey: string;
  bookName: string;
  atoms: Map<string, ProviderAtomRegistryEntry>;
  categoricalLabels: ReadonlyMap<string, string>;
  scopeBySource: Map<string, Set<string>>;
  offers: Map<string, OfferBuilder>;
}

interface PricingBinding {
  bookKey: string;
  bookName: string;
  model: ParsedPricingModel;
  modelRefs: string[];
}

export function assembleParsedProviderPricing(
  providerId: string,
  observedAt: string,
  sources: readonly ParsedPricingSource[],
  publishedModels: readonly PublishedPricingModel[],
  categoricalLabels: readonly PricingCategoricalLabel[] = [],
): ProviderPricingPartition | undefined {
  const publishedByUid = new Map(publishedModels.map((model) => [model.uid, model]));
  const publishedGroups = groupModelsById(publishedModels);
  const pricingSources = sources.filter(({ source }) => isPricingSource(source));
  const contextMatches =
    providerId === "azure" ? azureContextMatches(pricingSources, publishedGroups) : undefined;
  const numericAuthorityByModel = new Map<string, number>();
  const exactMeters = new Map<string, Set<SourcePriceFact["meter"]>>();
  for (const { source, models } of pricingSources) {
    for (const model of models) {
      if (!model.price_facts.length) continue;
      const binding = pricingBinding(source, model, publishedByUid, publishedGroups);
      if (binding === undefined) continue;
      if (source.pricingEvidence?.binding !== "base_model_id") {
        const uid = binding.model.uid;
        const meters = exactMeters.get(uid) ?? new Set<SourcePriceFact["meter"]>();
        for (const fact of model.price_facts) meters.add(fact.meter);
        exactMeters.set(uid, meters);
      }
      if (!model.price_facts.some((rate) => rateMode(rate) === "usage")) continue;
      const authority = pricingEvidencePriority(source);
      for (const modelRef of binding.modelRefs)
        numericAuthorityByModel.set(
          modelRef,
          Math.max(numericAuthorityByModel.get(modelRef) ?? 0, authority),
        );
    }
  }
  const atoms = new Map<string, ProviderAtomRegistryEntry>();
  const labelIndex = categoricalLabelIndex(categoricalLabels);
  const contexts = new Map<string, AdapterContext>();
  const dispositions: AtomicModelDisposition[] = [];
  for (const { source, models } of pricingSources) {
    for (const model of models) {
      const binding = pricingBinding(source, model, publishedByUid, publishedGroups);
      if (binding === undefined) continue;
      const { bookKey, bookName, model: bound } = binding;
      let candidateModelRefs = binding.modelRefs;
      let pricing = bound;
      if (source.pricingEvidence?.binding === "base_model_id") {
        const [only] = binding.modelRefs;
        const exact =
          only && publishedGroups.get(bound.model_id)?.length === 1
            ? exactMeters.get(only)
            : undefined;
        if (exact) {
          // A unique version can inherit an absent text direction, not a missing tier.
          if (
            bound.pricing_state !== "numeric" ||
            bound.state_facts?.length ||
            bound.raw_price_facts.length ||
            !(exact.has("cache_read_text") || exact.has("input_text") || exact.has("output_text"))
          )
            continue;
          const missing = bound.price_facts.filter(
            ({ meter }) => (meter === "input_text" || meter === "output_text") && !exact.has(meter),
          );
          if (!missing.length) continue;
          pricing = { ...bound, price_facts: missing };
        } else candidateModelRefs = binding.modelRefs.filter((ref) => !exactMeters.has(ref));
      }
      const authority = pricingEvidencePriority(source);
      const modelRefs =
        bound.pricing_state === "not_published" && bound.price_facts.length === 0
          ? candidateModelRefs.filter(
              (modelRef) => (numericAuthorityByModel.get(modelRef) ?? 0) <= authority,
            )
          : candidateModelRefs;
      if (modelRefs.length === 0) continue;
      if (bound.pricing_state === "not_applicable") {
        for (const modelRef of modelRefs)
          dispositions.push({
            model_ref: modelRef,
            observation: {
              source_ref: source.id,
              locator: { kind: "provider_key", value: "pricing:model-state" },
              establishes_model_ref: modelRef,
              raw: { label: "No public hosted pricing offer" },
            },
          });
        continue;
      }
      const context = adapterContext(contexts, providerId, bookKey, bookName, atoms, labelIndex);
      addPricing(context, source.id, pricing, modelRefs, undefined, contextMatches);
    }
  }
  const commercialFacts = pricingSources.flatMap(
    (source) => sourcePricingFacts(source, source.models).commercial_facts ?? [],
  );
  const pricingInputs = sources
    .filter(({ source }) => isPricingInputSource(source))
    .flatMap((source) => sourcePricingFacts(source, source.models).pricing_inputs ?? []);
  const books = [
    ...[...contexts.values()].flatMap(pricingBooks),
    ...commercialPricingBooks(
      providerId,
      commercialFacts,
      new Set(publishedModels.map(({ uid }) => uid)),
      atoms,
      labelIndex,
    ),
  ];
  const declaredAtoms = new Map<string, ProviderAtomRegistryEntry>();
  for (const { vocabulary = [] } of pricingSources)
    for (const atom of vocabulary) {
      const key = pricingAtomIdentity(atom);
      const previous = declaredAtoms.get(key);
      if (previous !== undefined && canonicalJson(previous) !== canonicalJson(atom))
        throw new Error(`Source atom ${atom.key} has conflicting definitions`);
      declaredAtoms.set(key, atom);
    }
  if (books.length === 0 && dispositions.length === 0) return undefined;
  const input = {
    provider_id: providerId,
    observed_at: observedAt,
    vocabulary: {
      provider_id: providerId,
      atoms: [...new Map([...atoms, ...declaredAtoms]).values()],
    },
    dispositions,
    books,
  } satisfies AtomicProviderPricing;
  return canonicalizeOfferBoundaries(
    applyCommercialSelections(
      assembleProviderPricing(applyCommercialTopology(input, publishedModels, pricingInputs)),
      commercialSelectionPolicies[providerId],
    ),
  );
}

function applyCommercialTopology(
  input: AtomicProviderPricing,
  publishedModels: readonly PublishedPricingModel[],
  pricingInputs: readonly SourcePricingInputFact[],
): AtomicProviderPricing {
  switch (input.provider_id) {
    case "typesafe":
      return applyTypesafeCommercialTopology(input, pricingInputs);
    case "amazon-bedrock":
      return applyBedrockCommercialTopology(input, publishedModels, pricingInputs);
    case "anthropic":
      return applyAnthropicCommercialTopology(input, pricingInputs);
    case "azure":
      return applyAzureCommercialTopology(input, publishedModels, pricingInputs);
    case "cerebras":
      return applyCerebrasCommercialTopology(input, publishedModels, pricingInputs);
    case "cohere":
      return applyCohereCommercialTopology(input, publishedModels, pricingInputs);
    case "dashscope":
      return applyDashscopeCommercialTopology(input, publishedModels, pricingInputs);
    case "databricks":
      return applyDatabricksCommercialTopology(input, publishedModels, pricingInputs);
    case "deepseek":
      return applyDeepseekCommercialTopology(input, publishedModels, pricingInputs);
    case "gemini":
      return applyGeminiCommercialTopology(input, publishedModels, pricingInputs);
    case "huggingface":
      return applyHuggingFaceCommercialTopology(input, pricingInputs);
    case "kimi":
      return applyKimiCommercialTopology(input, publishedModels, pricingInputs);
    case "meta":
      return applyMetaCommercialTopology(input);
    case "mistral":
      return applyMistralCommercialTopology(input, publishedModels, pricingInputs);
    case "ollama":
      return applyOllamaCommercialTopology(input, publishedModels, pricingInputs);
    case "openai":
      return applyOpenAiCommercialTopology(input, publishedModels, pricingInputs);
    case "amazon-sagemaker":
      return applySagemakerCommercialTopology(input, publishedModels);
    case "vercel":
      return splitBatchModelOffers(applyVercelCommercialTopology(input, pricingInputs), "sync");
    case "together":
      return splitBatchModelOffers(input, "standard");
    case "vertex":
      return applyVertexCommercialTopology(input, publishedModels, pricingInputs);
    case "xai":
      return applyXaiCommercialTopology(input, publishedModels, pricingInputs);
    default:
      return input;
  }
}

function pricingEvidencePriority(source: SourceManifest): number {
  switch (source.pricingEvidence?.kind) {
    case "billing_catalog":
    case "scoped_meter_inventory":
      return 4;
    case "price_book":
      return 3;
    case "model_catalog":
      return 2;
    case "commercial_terms":
      return 1;
    case undefined:
      return 0;
  }
}

function groupModelsById(
  models: readonly PublishedPricingModel[],
): Map<string, PublishedPricingModel[]> {
  const groups = new Map<string, PublishedPricingModel[]>();
  for (const model of models) {
    const group = groups.get(model.model_id) ?? [];
    group.push(model);
    groups.set(model.model_id, group);
  }
  return groups;
}

function pricingBinding(
  source: SourceManifest,
  model: ParsedPricingModel,
  publishedByUid: ReadonlyMap<string, PublishedPricingModel>,
  publishedGroups: ReadonlyMap<string, PublishedPricingModel[]>,
): PricingBinding | undefined {
  if (source.pricingEvidence?.binding === "base_model_id" && model.version === undefined) {
    const published = publishedGroups
      .get(model.model_id)
      ?.filter(({ status }) => status !== "retired");
    if (published === undefined || published.length === 0) return;
    const modelRefs = published.map(({ uid }) => uid);
    return {
      bookKey: modelRefs.length === 1 ? `model:${modelRefs[0]}` : `base-model:${model.uid}`,
      bookName:
        modelRefs.length === 1
          ? `Pricing for ${modelRefs[0]}`
          : `Pricing for base model ${model.uid}`,
      model,
      modelRefs,
    };
  }

  const published = resolvePublishedModel(model, publishedByUid, publishedGroups);
  if (published === undefined) return;
  const bound =
    published.uid === model.uid
      ? model
      : {
          ...model,
          model_id: published.model_id,
          uid: published.uid,
          ...(published.version === undefined ? {} : { version: published.version }),
        };
  return {
    bookKey: `model:${bound.uid}`,
    bookName: `Pricing for ${bound.uid}`,
    model: bound,
    modelRefs: [bound.uid],
  };
}

function resolvePublishedModel(
  model: Pick<ParsedPricingModel, "model_id" | "uid" | "version">,
  byUid: ReadonlyMap<string, PublishedPricingModel>,
  groups: ReadonlyMap<string, PublishedPricingModel[]>,
): PublishedPricingModel | undefined {
  const exact = byUid.get(model.uid);
  if (exact !== undefined || model.version !== undefined) return exact;
  const matches = groups.get(model.model_id);
  return matches?.length === 1 ? matches[0] : undefined;
}

function adapterContext(
  contexts: Map<string, AdapterContext>,
  providerId: string,
  key: string,
  name: string,
  atoms: Map<string, ProviderAtomRegistryEntry>,
  categoricalLabels: ReadonlyMap<string, string>,
): AdapterContext {
  const current = contexts.get(key);
  if (current !== undefined) return current;
  const created: AdapterContext = {
    providerId,
    bookKey: key,
    bookName: name,
    atoms,
    categoricalLabels,
    scopeBySource: new Map(),
    offers: new Map(),
  };
  contexts.set(key, created);
  return created;
}

function addPricing(
  context: AdapterContext,
  sourceRef: string,
  pricing: Pick<
    ParsedPricingModel,
    "uid" | "pricing_state" | "price_facts" | "raw_price_facts" | "state_facts"
  >,
  modelRefs: readonly string[],
  forcedOffer?: {
    key: string;
    name: string;
    billingMode: OfferBuilder["billingMode"];
  },
  contextMatches?: ReadonlyMap<SourcePriceFact, SourcePriceFact>,
): void {
  const rates = pricing.price_facts;
  const hasUsageRate = rates.some((rate) => rateMode(rate) === "usage");
  const state = pricing.pricing_state;
  const publishesState =
    !hasUsageRate && (state === "free" || state === "custom_quote" || state === "not_published");
  const hasBaseRaw = pricing.raw_price_facts.some(({ impact }) => impact === "base_price");
  if (
    rates.length === 0 &&
    !hasBaseRaw &&
    !publishesState &&
    (pricing.state_facts?.length ?? 0) === 0
  )
    return;

  addScope(context, sourceRef, modelRefs);
  if (forcedOffer !== undefined) {
    const offer = forcedOfferBuilder(context, forcedOffer, "usage");
    for (const modelRef of modelRefs) offer.modelRefs.add(modelRef);
  }
  for (const fact of rates) {
    const rate = sourcePriceFactSchema.parse(fact);
    const match = contextMatches?.get(fact);
    if (!match) {
      addRate(context, sourceRef, pricing.uid, rate, forcedOffer);
      continue;
    }
    // Keep both original observations. Only the normalized tariff combines their scopes.
    const scoped = {
      ...rate,
      conditions: { ...match.conditions, effective_from: rate.conditions.effective_from },
    };
    addScope(context, match.source_ref, modelRefs);
    addRate(context, sourceRef, pricing.uid, scoped, forcedOffer, rate);
    addRate(context, match.source_ref, pricing.uid, scoped, forcedOffer, match);
  }
  for (const fact of pricing.raw_price_facts)
    addRaw(context, sourceRef, pricing.uid, fact, forcedOffer);
  for (const fact of pricing.state_facts ?? [])
    addStateFact(context, sourceRef, pricing.uid, fact, forcedOffer);
  if (publishesState) addState(context, sourceRef, state, forcedOffer);
}

function commercialPricingBooks(
  providerId: string,
  facts: readonly SourceCommercialPricingFact[],
  publishedModelRefs: ReadonlySet<string>,
  atoms: Map<string, ProviderAtomRegistryEntry>,
  categoricalLabels: ReadonlyMap<string, string>,
): AtomicProviderPricing["books"] {
  const groups = new Map<
    string,
    {
      context: AdapterContext;
      resourceKind: SourceCommercialPricingFact["resource_kind"];
      resourceKey: string;
    }
  >();
  for (const fact of facts) {
    if (commercialFactSourceRefs(fact).some((sourceRef) => sourceRef !== fact.source_ref))
      throw new Error(`Commercial fact ${fact.book_key} has mixed sources`);
    const sourceRef = fact.source_ref;
    const current = groups.get(fact.book_key);
    if (
      current !== undefined &&
      (current.resourceKind !== fact.resource_kind || current.resourceKey !== fact.resource_key)
    )
      throw new Error(`Commercial book ${fact.book_key} changes resource identity`);
    const context =
      current?.context ??
      adapterContext(
        new Map(),
        providerId,
        fact.book_key,
        fact.book_name,
        atoms,
        categoricalLabels,
      );
    if (current === undefined)
      groups.set(fact.book_key, {
        context,
        resourceKind: fact.resource_kind,
        resourceKey: fact.resource_key,
      });
    const modelRefs = fact.model_refs.filter((modelRef) => publishedModelRefs.has(modelRef));
    const pricing = {
      uid: `${providerId}/resource:${fact.resource_key}`,
      pricing_state:
        fact.pricing_state === "included" || fact.pricing_state === "externally_billed"
          ? ("unknown" as const)
          : fact.pricing_state,
      price_facts: fact.price_facts,
      raw_price_facts: fact.raw_price_facts,
      ...(fact.state_facts === undefined ? {} : { state_facts: fact.state_facts }),
    };
    const forcedOffer = {
      key: fact.offer_key,
      name: fact.offer_name,
      billingMode: fact.billing_mode,
    };
    addPricing(context, sourceRef, pricing, modelRefs, forcedOffer);
    for (const term of fact.terms ?? []) {
      addScope(context, sourceRef, modelRefs);
      const offer = forcedOfferBuilder(context, forcedOffer, "usage");
      for (const modelRef of modelRefs) offer.modelRefs.add(modelRef);
      addSourceTerm(context, offer, term);
    }
    if (fact.pricing_state === "included" || fact.pricing_state === "externally_billed") {
      addScope(context, sourceRef, modelRefs);
      const offer = forcedOfferBuilder(context, forcedOffer, "usage");
      for (const modelRef of modelRefs) offer.modelRefs.add(modelRef);
      addState(context, sourceRef, fact.pricing_state, forcedOffer);
    }
  }
  return [...groups.values()].flatMap(({ context, resourceKind, resourceKey }) => {
    const sourceRefs = [...context.scopeBySource.keys()];
    if (sourceRefs.length === 0) return [];
    const modelRefs = [
      ...new Set([...context.scopeBySource.values()].flatMap((refs) => [...refs])),
    ];
    return [
      {
        book_key: context.bookKey,
        name: context.bookName,
        scope: {
          kind: "provider_resource" as const,
          resource_kind: { namespace: "kmodels" as const, value: resourceKind },
          resource_key: resourceKey,
          model_refs: modelRefs,
        },
        scope_observations: [...context.scopeBySource].map(([sourceRef, refs]) => ({
          source_ref: sourceRef,
          locator: { kind: "provider_key" as const, value: `resource:${resourceKey}` },
          establishes: {
            kind: "provider_resource" as const,
            resource_kind: { namespace: "kmodels" as const, value: resourceKind },
            resource_key: resourceKey,
            model_refs: [...refs],
          },
          raw: { label: context.bookName },
        })),
        offers: [...context.offers.values()].map(pricingOffer),
        source_refs: sourceRefs,
      },
    ];
  });
}

function addSourceTerm(
  context: AdapterContext,
  offer: OfferBuilder,
  term: NonNullable<SourceCommercialPricingFact["terms"]>[number],
): void {
  const offerId = pricingOfferId(
    pricingBookId(context.providerId, context.bookKey),
    offer.offerKey,
  );
  if (term.id !== pricingTermId(offerId, term.kind, term.term_key))
    throw new Error(`Pricing term ${term.term_key} has a mismatched source identity`);
  const existing = offer.terms.get(term.term_key);
  if (existing !== undefined && existing.kind !== term.kind)
    throw new Error(`Pricing term ${term.term_key} changed kind`);
  let target: AtomicRateTerm | AtomicAllowanceTerm | AtomicContributionTerm;
  if (term.kind === "rate") {
    if (existing?.kind === "rate" && canonicalJson(existing.meter) !== canonicalJson(term.meter))
      throw new Error(`Pricing term ${term.term_key} changed meter`);
    const rate: AtomicRateTerm =
      existing?.kind === "rate"
        ? existing
        : {
            term_key: term.term_key,
            kind: "rate",
            meter: term.meter,
            variants: [],
            raw_variants: [],
            source_refs: [],
          };
    if (term.label !== undefined) {
      if (rate.label === undefined) rate.label = term.label;
      else if (rate.label !== term.label) rate.label = null;
    }
    const variants = atomicNormalizedVariants(term.variants).map(
      ({ charge_binding, selector_sources, ...variant }) => ({
        ...variant,
        ...(charge_binding === undefined ? {} : { charge_binding }),
        ...(selector_sources === undefined ? {} : { selector_sources }),
      }),
    );
    rate.variants.push(...variants);
    target = rate;
  } else if (term.kind === "allowance") {
    const allowance: AtomicAllowanceTerm =
      existing?.kind === "allowance"
        ? existing
        : {
            term_key: term.term_key,
            kind: "allowance",
            variants: [],
            raw_variants: [],
            source_refs: [],
          };
    allowance.variants.push(...atomicNormalizedVariants(term.variants));
    target = allowance;
  } else {
    const contribution: AtomicContributionTerm =
      existing?.kind === "contribution"
        ? existing
        : {
            term_key: term.term_key,
            kind: "contribution",
            variants: [],
            raw_variants: [],
            source_refs: [],
          };
    contribution.variants.push(...atomicNormalizedVariants(term.variants));
    target = contribution;
  }
  target.raw_variants.push(
    ...term.raw_variants.flatMap(
      ({ observations, validity, possible_scope, resolution_policy, ...variant }) =>
        observations.map((observation) => ({
          ...variant,
          ...(validity === undefined ? {} : { validity }),
          ...(possible_scope === undefined ? {} : { possible_scope }),
          ...(resolution_policy === undefined ? {} : { resolution_policy }),
          observation,
        })),
    ),
  );
  target.source_refs.push(...term.source_refs);
  for (const sourceRef of term.source_refs) offer.sourceRefs.add(sourceRef);
  offer.terms.set(term.term_key, target);
}

function atomicNormalizedVariants<
  T extends {
    observations: NormalizedPriceObservation[];
    validity?: PublishedValidity | undefined;
  },
>(variants: readonly T[]) {
  return variants.flatMap(({ observations, validity, ...variant }) =>
    observations.map((observation) => ({
      ...variant,
      ...(validity === undefined ? {} : { validity }),
      observation,
    })),
  );
}

function addRaw(
  context: AdapterContext,
  sourceRef: string,
  uid: string,
  fact: SourceRawPricingFact,
  forcedOffer?: Parameters<typeof addPricing>[4],
): void {
  const offer = forcedOfferBuilder(context, forcedOffer, "usage");
  const term = rawTerm(offer, fact.term_key);
  const validity = publishedValidity(fact.conditions);
  offer.sourceRefs.add(sourceRef);
  term.source_refs.push(sourceRef);
  term.variants.push({
    impact: fact.impact,
    reason: validity === false ? "unsupported_structure" : fact.reason,
    ...(fact.resolution_policy === undefined ? {} : { resolution_policy: fact.resolution_policy }),
    possible_scope: rateApplicability(context, fact.conditions),
    ...(validity === undefined || validity === false ? {} : { validity }),
    observation: {
      source_ref: sourceRef,
      locator: {
        kind: "provider_key",
        value: stableCompactJson([
          uid,
          fact.term_key,
          fact.impact,
          fact.reason,
          fact.resolution_policy,
          fact.conditions,
          fact.raw,
        ]),
      },
      raw: fact.raw,
    },
  });
}

function addStateFact(
  context: AdapterContext,
  sourceRef: string,
  uid: string,
  fact: SourcePriceStateFact,
  forcedOffer?: Parameters<typeof addPricing>[4],
): void {
  const validity = publishedValidity(fact.conditions);
  if (validity === false) {
    addRaw(
      context,
      sourceRef,
      uid,
      {
        term_key: `unparsed-state:${fact.state}`,
        impact: "base_price",
        reason: "unsupported_structure",
        conditions: fact.conditions,
        source_ref: sourceRef,
        raw: fact.raw,
      },
      forcedOffer,
    );
    return;
  }
  const offer = forcedOfferBuilder(context, forcedOffer, "usage");
  const applicability = rateApplicability(context, fact.conditions);
  offer.sourceRefs.add(sourceRef);
  offer.states.push({
    state: fact.state,
    applicability,
    ...(validity === undefined ? {} : { validity }),
    observation: normalizedObservation(
      sourceRef,
      fact.source_locator ?? {
        kind: "provider_key",
        value: stableCompactJson([uid, fact.state, fact.conditions]),
      },
      fact.raw,
      applicability,
    ),
  });
}

function addState(
  context: AdapterContext,
  sourceRef: string,
  state: "free" | "included" | "externally_billed" | "custom_quote" | "not_published",
  forcedOffer?: Parameters<typeof addPricing>[4],
): void {
  const offer = forcedOfferBuilder(context, forcedOffer, "usage");
  const applicability = unconditionalApplicability;
  offer.sourceRefs.add(sourceRef);
  offer.states.push({
    state,
    applicability,
    observation: normalizedObservation(
      sourceRef,
      { kind: "provider_key", value: "pricing:model-state" },
      {
        label:
          state === "free"
            ? "Free"
            : state === "included"
              ? "Included"
              : state === "externally_billed"
                ? "Externally billed"
                : state === "custom_quote"
                  ? "Custom quote"
                  : "Price not published",
      },
      applicability,
    ),
  });
}

function addRate(
  context: AdapterContext,
  sourceRef: string,
  uid: string,
  sourceRate: SourcePriceFact,
  forcedOffer?: Parameters<typeof addPricing>[4],
  observed = sourceRate,
): void {
  const mode = rateMode(sourceRate);
  for (const { dimension, value } of sourceRate.covered_categories ?? [])
    providerCategorical(context, { namespace: "kmodels", value: dimension }, value);
  const offer = forcedOfferBuilder(context, forcedOffer, mode);
  const fact = rawFact(observed);
  const locator = rateLocator(uid, observed);
  const meter = canonicalMeter(context, sourceRate);
  if (meter === undefined) {
    const term = rawTerm(
      offer,
      `${sourceRate.meter}${
        sourceRate.conditions.operation === undefined ? "" : `:${sourceRate.conditions.operation}`
      }`,
    );
    offer.sourceRefs.add(sourceRef);
    term.source_refs.push(sourceRef);
    term.variants.push({
      impact: "base_price",
      reason: "unknown_meter",
      possible_scope: rateApplicability(context, sourceRate.conditions),
      observation: { source_ref: sourceRef, locator, raw: fact },
    });
    return;
  }
  const term = rateTerm(offer, meterKey(meter), meter);
  const normalized = normalizeRate(context, sourceRate);
  offer.sourceRefs.add(sourceRef);
  term.source_refs.push(sourceRef);

  if (normalized.kind === "raw") {
    term.raw_variants.push({
      impact: "base_price",
      reason: normalized.reason,
      possible_scope: normalized.applicability,
      ...(normalized.validity === undefined ? {} : { validity: normalized.validity }),
      observation: { source_ref: sourceRef, locator, raw: fact },
    });
    return;
  }

  term.variants.push({
    price: normalized.price,
    applicability: normalized.applicability,
    ...(sourceRate.charge_binding === undefined
      ? {}
      : { charge_binding: sourceRate.charge_binding }),
    ...(sourceRate.resolution_policy === undefined
      ? {}
      : { resolution_policy: sourceRate.resolution_policy }),
    ...(normalized.validity === undefined ? {} : { validity: normalized.validity }),
    observation: normalizedObservation(sourceRef, locator, fact, normalized.applicability),
  });
}

function pricingBooks(context: AdapterContext): AtomicProviderPricing["books"] {
  const modelRefs = [...new Set([...context.scopeBySource.values()].flatMap((refs) => [...refs]))];
  if (modelRefs.length === 0) return [];
  const sourceRefs = [...context.scopeBySource.keys()];
  return [
    {
      book_key: context.bookKey,
      name: context.bookName,
      scope: { kind: "models", model_refs: modelRefs },
      scope_observations: [...context.scopeBySource].map(([sourceRef, refs]) => ({
        source_ref: sourceRef,
        locator: { kind: "provider_key", value: "pricing:model-scope" },
        establishes: { kind: "models", model_refs: [...refs] },
        raw: { label: "Models with public pricing facts" },
      })),
      offers: [...context.offers.values()].map(pricingOffer),
      source_refs: sourceRefs,
    },
  ];
}

function pricingOffer(value: OfferBuilder): AtomicPricingOffer {
  return {
    offer_key: value.offerKey,
    name: value.name,
    ...(value.modelRefs.size === 0 ? {} : { model_refs: [...value.modelRefs] }),
    billing_mode: { namespace: "kmodels", value: value.billingMode },
    states: value.states,
    terms: [...value.terms.values()],
    relations: [],
    source_refs: [...value.sourceRefs],
  };
}

function offerBuilder(
  context: AdapterContext,
  key: string,
  billingMode: OfferBuilder["billingMode"],
  name: string,
): OfferBuilder {
  const current = context.offers.get(key);
  if (current !== undefined) return current;
  const created: OfferBuilder = {
    offerKey: key,
    name,
    billingMode,
    states: [],
    terms: new Map(),
    modelRefs: new Set(),
    sourceRefs: new Set(),
  };
  context.offers.set(key, created);
  return created;
}

function forcedOfferBuilder(
  context: AdapterContext,
  forced: Parameters<typeof addPricing>[4],
  fallback: "usage" | "capacity",
): OfferBuilder {
  return forced === undefined
    ? offerBuilder(
        context,
        fallback,
        fallback,
        fallback === "usage" ? "Usage pricing" : "Capacity pricing",
      )
    : offerBuilder(context, forced.key, forced.billingMode, forced.name);
}

function rateTerm(offer: OfferBuilder, key: string, meter: PriceMeter): AtomicRateTerm {
  const current = offer.terms.get(key);
  if (current !== undefined) {
    if (current.kind !== "rate") throw new Error(`Pricing term ${key} changed kind`);
    return current;
  }
  const created: AtomicRateTerm = {
    term_key: key,
    kind: "rate",
    meter,
    variants: [],
    raw_variants: [],
    source_refs: [],
  };
  offer.terms.set(key, created);
  return created;
}

function rawTerm(offer: OfferBuilder, key: string): AtomicRawTerm {
  const current = offer.terms.get(key);
  if (current !== undefined) {
    if (current.kind !== "raw") throw new Error(`Pricing term ${key} changed kind`);
    return current;
  }
  const created: AtomicRawTerm = {
    term_key: key,
    kind: "raw",
    variants: [],
    source_refs: [],
  };
  offer.terms.set(key, created);
  return created;
}

type NormalizedRate =
  | {
      kind: "normalized";
      price: UnitPrice;
      applicability: PriceApplicability;
      validity?: PublishedValidity;
    }
  | {
      kind: "raw";
      reason: AtomicRawVariant["reason"];
      applicability: PriceApplicability;
      validity?: PublishedValidity;
    };

function normalizeRate(context: AdapterContext, rate: SourcePriceFact): NormalizedRate {
  const applicability = rateApplicability(context, rate.conditions);
  const validity = publishedValidity(rate.conditions);
  if (validity === false) return { kind: "raw", reason: "unsupported_structure", applicability };
  const unit = normalizedUnit(context, rate);
  if (unit === undefined)
    return {
      kind: "raw",
      reason: "unknown_unit",
      applicability,
      ...(validity === undefined ? {} : { validity }),
    };
  const denomination = priceDenomination(context, rate.currency);
  if (denomination === undefined)
    return {
      kind: "raw",
      reason: "unknown_denomination",
      applicability,
      ...(validity === undefined ? {} : { validity }),
    };
  try {
    return {
      kind: "normalized",
      price: canonicalizeUnitPrice(rationalFromDecimal(rate.price), denomination, unit),
      applicability,
      ...(validity === undefined ? {} : { validity }),
    };
  } catch {
    return {
      kind: "raw",
      reason: "unsupported_structure",
      applicability,
      ...(validity === undefined ? {} : { validity }),
    };
  }
}

function normalizedUnit(
  context: AdapterContext,
  rate: SourcePriceFact,
): CanonicalSourceUnit | undefined {
  const standard = (
    value:
      | "character"
      | "byte"
      | "event"
      | "frame"
      | "image"
      | "item"
      | "page"
      | "pixel"
      | "request"
      | "second"
      | "token",
  ) => ({
    namespace: "kmodels" as const,
    value,
  });
  const one = (value: Parameters<typeof standard>[0], scale?: FixedUnitScale) =>
    canonicalizeSourceUnit([
      {
        unit: standard(value),
        power: 1,
        ...(scale === undefined ? {} : { scale }),
      },
    ]);
  switch (rate.unit) {
    case "token":
      return one("token");
    case "thousand_tokens":
      return one("token", "thousand");
    case "million_tokens":
      return one("token", "million");
    case "million_pixels":
      return one("pixel", "million");
    case "step_adjusted_megapixel":
      return canonicalizeSourceUnit([
        {
          unit: providerUnit(
            context,
            rate.unit,
            "Output megapixels multiplied by the greater of one and the requested-to-default step ratio",
          ),
          power: 1,
        },
      ]);
    case "character":
      return one("character");
    case "thousand_characters":
      return one("character", "thousand");
    case "million_characters":
      return one("character", "million");
    case "request":
      return one("request");
    case "thousand_requests":
      return one("request", "thousand");
    case "thousand_items":
      return one("item", "thousand");
    case "event":
      return one("event");
    case "thousand_events":
      return one("event", "thousand");
    case "byte_day":
      return canonicalizeSourceUnit([
        { unit: standard("byte"), power: 1 },
        { unit: standard("second"), power: 1, scale: "day" },
      ]);
    case "gigabyte_day":
      return canonicalizeSourceUnit([
        { unit: standard("byte"), power: 1, scale: "gigabyte" },
        { unit: standard("second"), power: 1, scale: "day" },
      ]);
    case "gibibyte_day":
      return canonicalizeSourceUnit([
        { unit: standard("byte"), power: 1, scale: "gibibyte" },
        { unit: standard("second"), power: 1, scale: "day" },
      ]);
    case "gigabyte":
      return one("byte", "gigabyte");
    case "sagemaker_data_gb":
      return canonicalizeSourceUnit([
        {
          unit: providerUnit(
            context,
            "data_processing_gb",
            "One GB of endpoint data processing as metered by AWS; no byte conversion is asserted",
          ),
          power: 1,
        },
      ]);
    case "gibibyte":
      return one("byte", "gibibyte");
    case "container_session":
      return canonicalizeSourceUnit([
        {
          unit: providerUnit(
            context,
            "container_session",
            "One provider-published 20-minute container session block",
          ),
          power: 1,
        },
      ]);
    case "session":
      return canonicalizeSourceUnit([
        {
          unit: providerUnit(context, "session", "One provider-defined service session"),
          power: 1,
        },
      ]);
    case "unit":
      return canonicalizeSourceUnit([
        {
          unit: providerUnit(context, "unit", "One provider-defined commercial unit"),
          power: 1,
        },
      ]);
    case "image":
      return one("image");
    case "page":
      return one("page");
    case "thousand_pages":
      return one("page", "thousand");
    case "second":
      return one("second");
    case "hour":
      return one("second", "hour");
    case "minute":
      return one("second", "minute");
    case "frame":
      return one("frame");
    case "video":
      return canonicalizeSourceUnit([
        {
          unit: providerUnit(context, "video", "One provider-published video item"),
          power: 1,
        },
      ]);
    case "voice":
      return canonicalizeSourceUnit([
        { unit: providerUnit(context, "voice", "One provider-billed voice"), power: 1 },
      ]);
    case "thousand_search_units": {
      const providerUnit = searchUnit(context);
      return canonicalizeSourceUnit([{ unit: providerUnit, power: 1, scale: "thousand" }]);
    }
    case "search_unit":
      return canonicalizeSourceUnit([{ unit: searchUnit(context), power: 1 }]);
    case "million_tokens_per_hour":
      return canonicalizeSourceUnit([
        { unit: standard("token"), power: 1, scale: "million" },
        { unit: standard("second"), power: 1, scale: "hour" },
      ]);
    case "gpu_hour":
      return canonicalizeSourceUnit([
        { unit: { namespace: "kmodels", value: "accelerator" }, power: 1 },
        { unit: standard("second"), power: 1, scale: "hour" },
      ]);
    case "instance_hour":
      return canonicalizeSourceUnit([
        { unit: { namespace: "kmodels", value: "instance" }, power: 1 },
        { unit: standard("second"), power: 1, scale: "hour" },
      ]);
    case "unit_hour":
      return canonicalizeSourceUnit([
        {
          unit: providerUnit(
            context,
            "unit_hour",
            "One provider-published capacity or service unit sustained for one hour",
          ),
          power: 1,
        },
      ]);
    case "unit_week":
      return canonicalizeSourceUnit([
        {
          unit: providerUnit(
            context,
            "unit_week",
            "One provider-published capacity or service unit sustained for one week",
          ),
          power: 1,
        },
      ]);
    case "unit_month":
      return canonicalizeSourceUnit([
        {
          unit: providerUnit(
            context,
            "unit_month",
            "One provider-published capacity or service unit sustained for one month",
          ),
          power: 1,
        },
      ]);
    case "unit_year":
      return canonicalizeSourceUnit([
        {
          unit: providerUnit(
            context,
            "unit_year",
            "One provider-published capacity or service unit sustained for one year",
          ),
          power: 1,
        },
      ]);
    case "billing_month":
      return canonicalizeSourceUnit([
        { unit: { namespace: "kmodels", value: "billing_month" }, power: 1 },
      ]);
    case "billing_year":
      return canonicalizeSourceUnit([
        { unit: { namespace: "kmodels", value: "billing_year" }, power: 1 },
      ]);
    case "seat_month":
      return canonicalizeSourceUnit([
        { unit: { namespace: "kmodels", value: "seat" }, power: 1 },
        { unit: { namespace: "kmodels", value: "billing_month" }, power: 1 },
      ]);
    case "thousand_tokens_per_minute_hour":
      return canonicalizeSourceUnit([
        {
          unit: providerUnit(
            context,
            "1k_tpm_hour",
            "One 1,000-tokens-per-minute capacity unit sustained for one hour",
          ),
          power: 1,
        },
      ]);
  }
}

function searchUnit(context: AdapterContext) {
  return providerUnit(
    context,
    "search_unit",
    "One provider-published search or rerank billing unit",
  );
}

function providerUnit(context: AdapterContext, key: string, definition: string) {
  const unit = {
    namespace: "provider" as const,
    provider_id: context.providerId,
    value: key,
  };
  addAtom(context, {
    kind: "unit",
    key: unit.value,
    definition,
  });
  return unit;
}

function priceDenomination(
  context: AdapterContext,
  currency: string,
): PriceDenomination | undefined {
  if (currency === "DBU") {
    addAtom(context, {
      kind: "credit_denomination",
      key: currency,
      definition: "Databricks billing unit",
    });
    return { kind: "provider_credit", provider_id: context.providerId, code: currency };
  }
  return /^[A-Z]{3}$/.test(currency) ? { kind: "fiat", currency } : undefined;
}

function rateApplicability(
  context: AdapterContext,
  conditions: SourcePriceFact["conditions"],
): PriceApplicability {
  const predicates: PriceCondition[] = [];
  const providerDimensions = [
    {
      key: "session_state",
      definition:
        "Billable state of the measured session interval; WebRTC standby requires paused inference",
      resolution_phase: "outcome",
    },
    {
      key: "completion_window",
      definition:
        "Effective completion window for token pricing: ordinary processing or a discounted Standard background Responses request with the specified window and streaming disabled",
      resolution_phase: "request",
    },
    {
      key: "billing_unit",
      definition:
        "Applicable billing measure among explicitly published alternative denominations of the same output; select one, never add alternatives",
      resolution_phase: "outcome",
    },
    {
      key: "cache_retention",
      definition:
        "Published cache-write retention option; default does not imply an undocumented duration",
      resolution_phase: "request",
    },
    {
      key: "cache_mode",
      definition: "Published context-cache mode, independent of the inference operation",
      resolution_phase: "request",
    },
    {
      key: "format",
      definition: "Published response extraction format actually used by the service",
      resolution_phase: "outcome",
    },
  ] as const;
  for (const atom of providerDimensions) {
    const value = conditions[atom.key];
    if (value === undefined) continue;
    const dimension: PriceDimension = {
      namespace: "provider",
      provider_id: context.providerId,
      value: atom.key,
    };
    addAtom(context, { kind: "dimension", ...atom });
    predicates.push({
      kind: "categorical",
      dimension,
      values: [providerCategorical(context, dimension, value)],
    });
  }
  for (const key of categoricalPriceDimensions) {
    const value = conditions[key];
    if (value === undefined) continue;
    const dimension: PriceDimension = { namespace: "kmodels", value: key };
    const atom = providerCategorical(context, dimension, value);
    predicates.push({ kind: "categorical", dimension, values: [atom] });
  }
  if (conditions.service_tier !== undefined) {
    const dimension: PriceDimension = ["databricks", "openai", "vercel"].includes(
      context.providerId,
    )
      ? { namespace: "kmodels", value: "served_service_tier" }
      : { namespace: "kmodels", value: "service_tier" };
    predicates.push({
      kind: "categorical",
      dimension,
      values: [providerCategorical(context, dimension, conditions.service_tier)],
    });
  }
  for (const key of ["audio", "voice_control", "video_input", "promotion"] as const) {
    const value = conditions[key];
    if (value === undefined) continue;
    const dimension: PriceDimension = {
      namespace: "kmodels",
      value: key === "audio" ? "request_audio" : key,
    };
    predicates.push({ kind: "boolean", dimension, value });
  }
  if (conditions.eu_data_residency !== undefined) {
    addAtom(context, {
      kind: "dimension",
      key: "eu_data_residency",
      definition: "Whether the request uses OpenAI EU data residency",
      resolution_phase: "request",
    });
    predicates.push({
      kind: "boolean",
      dimension: {
        namespace: "provider",
        provider_id: context.providerId,
        value: "eu_data_residency",
      },
      value: conditions.eu_data_residency,
    });
  }
  if (conditions.proxies !== undefined) {
    addAtom(context, {
      kind: "dimension",
      key: "proxies",
      definition: "Whether the fetch service actually uses its proxy network",
      resolution_phase: "outcome",
    });
    predicates.push({
      kind: "boolean",
      dimension: { namespace: "provider", provider_id: context.providerId, value: "proxies" },
      value: conditions.proxies,
    });
  }
  const tokenRange = contextTokenRange(
    conditions.context_min_tokens,
    conditions.context_max_tokens,
  );
  if (tokenRange !== undefined) predicates.push(tokenRange);
  for (const dimension of ["cache_ttl_seconds", "duration_seconds"] as const) {
    if (conditions[dimension] === undefined) continue;
    const exact = String(conditions[dimension]);
    predicates.push({
      kind: "decimal_range",
      dimension: { namespace: "kmodels", value: dimension },
      unit: standardUnit("second"),
      lower: { value: exact, inclusive: true },
      upper: { value: exact, inclusive: true },
    });
  }
  if (
    conditions.duration_over_seconds !== undefined ||
    conditions.duration_max_seconds !== undefined
  )
    predicates.push({
      kind: "decimal_range",
      dimension: { namespace: "kmodels", value: "duration_seconds" },
      unit: standardUnit("second"),
      ...(conditions.duration_over_seconds === undefined
        ? {}
        : { lower: { value: conditions.duration_over_seconds, inclusive: false } }),
      ...(conditions.duration_max_seconds === undefined
        ? {}
        : { upper: { value: conditions.duration_max_seconds, inclusive: true } }),
    });
  return { any_of: [{ all_of: predicates }] };
}

function contextTokenRange(
  lower: number | undefined,
  upper: number | undefined,
): PriceCondition | undefined {
  if (lower === undefined && upper === undefined) return undefined;
  return {
    kind: "decimal_range",
    dimension: { namespace: "kmodels", value: "context_tokens" },
    unit: standardUnit("token"),
    ...(lower === undefined ? {} : { lower: { value: String(lower), inclusive: true } }),
    ...(upper === undefined ? {} : { upper: { value: String(upper), inclusive: true } }),
  };
}

export function publishedValidity(
  conditions: SourcePriceFact["conditions"],
): PublishedValidity | undefined | false {
  const from = parsePublishedBoundary(conditions.effective_from);
  const until = parsePublishedBoundary(
    conditions.effective_until,
    conditions.effective_until_exclusive,
  );
  if (from === false || until === false) return false;
  if (from === undefined) return until === undefined ? undefined : { until };
  return until === undefined ? { from } : { from, until };
}

function providerCategorical(context: AdapterContext, dimension: PriceDimension, rawValue: string) {
  const key = rawValue.normalize("NFC");
  const label = context.categoricalLabels.get(categoricalLabelIdentity(dimension, key));
  addAtom(context, {
    kind: "categorical_value",
    key,
    dimension,
    definition: `Provider-published ${dimension.value} value ${JSON.stringify(key)}`,
    ...(label === undefined ? {} : { label }),
  });
  return {
    namespace: "provider" as const,
    provider_id: context.providerId,
    value: key,
  };
}

function providerMeter(context: AdapterContext, key: string, definition: string): PriceMeter {
  addAtom(context, { kind: "meter", key, definition });
  return { namespace: "provider", provider_id: context.providerId, value: key };
}

function canonicalMeter(context: AdapterContext, rate: SourcePriceFact): PriceMeter | undefined {
  const standard = (value: Extract<PriceMeter, { namespace: "kmodels" }>["value"]): PriceMeter => ({
    namespace: "kmodels",
    value,
  });
  switch (rate.meter) {
    case "voice_enrollment":
      return providerMeter(context, rate.meter, "Voice enrollment or design");
    case "cache_read":
      return providerMeter(
        context,
        "cache_read",
        "Provider-published cached input in the tariff's native unit",
      );
    case "input_data":
    case "output_data":
    case "inference":
      return providerMeter(
        context,
        rate.meter,
        rate.meter === "inference"
          ? "Provider-metered billable inference units, which may differ from HTTP invocation count"
          : `Endpoint ${rate.meter === "input_data" ? "input" : "output"} data processing`,
      );
    case "cache_storage":
      return standard("storage");
    case "rerank_request":
      return standard("rerank");
    case "realtime_session_duration":
      return standard("session_runtime");
    case "gpu_hour":
      return standard("compute");
    case "instance_hour":
      return standard("provisioned_capacity");
    case "provisioned_throughput":
      return standard("provisioned_capacity");
    case "policy_enforcement":
      return providerMeter(
        context,
        "restriction_surcharge",
        "One Vercel team-wide model/provider restriction surcharge",
      );
    case "zero_data_retention":
      return providerMeter(
        context,
        "team_wide_zdr",
        "One Vercel team-wide zero-data-retention surcharge",
      );
    case "trace_delivery":
      return providerMeter(
        context,
        "trace_delivery",
        "One Vercel AI Gateway trace delivered to one configured drain",
      );
    case "tool_call":
      // A source operation name does not establish service ownership or a shared meter.
      // Provider migrations move exact operations into provider-resource books.
      return;
    case "batch_inference":
      return;
    case "realtime_client_message":
      return providerMeter(
        context,
        "realtime_client_message",
        "One provider-published realtime client message",
      );
    case "cache_read_audio":
    case "cache_write_audio":
    case "cache_read_image":
    case "cache_write_image":
    case "cache_read_video":
    case "cache_write_video":
      return providerMeter(
        context,
        rate.meter,
        `Provider-published ${rate.meter.replaceAll("_", " ")} usage`,
      );
    default:
      return standard(rate.meter);
  }
}

function meterKey(meter: PriceMeter): string {
  return meter.namespace === "kmodels" ? meter.value : `provider:${meter.value}`;
}

function categoricalLabelIndex(
  labels: readonly PricingCategoricalLabel[],
): ReadonlyMap<string, string> {
  const result = new Map<string, string>();
  for (const { dimension, value, label } of labels) {
    const identity = categoricalLabelIdentity(dimension, value.normalize("NFC"));
    const normalizedLabel = label.normalize("NFC");
    const current = result.get(identity);
    if (current !== undefined && current !== normalizedLabel)
      throw new Error(`Provider categorical value ${value} has conflicting labels`);
    result.set(identity, normalizedLabel);
  }
  return result;
}

function categoricalLabelIdentity(dimension: PriceDimension, value: string): string {
  return canonicalJson([dimension, value]);
}

function addAtom(context: AdapterContext, atom: ProviderAtomRegistryEntry): void {
  const identity = pricingAtomIdentity(atom);
  const current = context.atoms.get(identity);
  if (current !== undefined && canonicalJson(current) !== canonicalJson(atom))
    throw new Error(`Provider atom ${atom.key} has conflicting definitions`);
  context.atoms.set(identity, atom);
}

function standardUnit(value: "second" | "token"): UnitExpression {
  return {
    factors: [{ unit: { namespace: "kmodels", value }, power: 1 }],
  };
}

function normalizedObservation(
  sourceRef: string,
  locator: PriceSourceLocator,
  raw: RawPriceFact,
  applicability: PriceApplicability,
) {
  return {
    source_ref: sourceRef,
    locator,
    raw,
    establishes_applicability: applicability,
  };
}

function rawFact(rate: SourcePriceFact): RawPriceFact {
  const rawConditions = Object.entries(rate.conditions)
    .filter(
      ([key, value]) =>
        value !== undefined &&
        key !== "effective_from" &&
        key !== "effective_until" &&
        key !== "effective_until_exclusive",
    )
    .sort(([left], [right]) => left.localeCompare(right))
    .map(([dimension, value]) => ({ dimension, value: String(value) }));
  if (rate.covered_categories !== undefined) rawConditions.push(...rate.covered_categories);
  return {
    amount: rate.raw_price ?? rate.price,
    denomination: rate.currency,
    unit: rate.raw_unit ?? rate.unit,
    meter: rate.meter,
    ...(rate.derivation === undefined ? {} : { formula: rate.derivation }),
    ...(rate.raw_validity === undefined &&
    rate.conditions.effective_from === undefined &&
    rate.conditions.effective_until === undefined
      ? {}
      : {
          validity:
            rate.raw_validity ??
            [rate.conditions.effective_from, rate.conditions.effective_until]
              .filter((value) => value !== undefined)
              .join(" – "),
        }),
    ...(rawConditions.length === 0 ? {} : { conditions: rawConditions }),
  };
}

export function rateLocator(uid: string, rate: SourcePriceFact): PriceSourceLocator {
  if (rate.source_locator !== undefined) return rate.source_locator;
  return {
    kind: "provider_key",
    value: stableCompactJson([
      uid,
      rate.meter,
      rate.conditions,
      rate.raw_price ?? rate.price,
      rate.raw_unit ?? rate.unit,
      rate.raw_validity,
      ...(rate.covered_categories === undefined ? [] : [rate.covered_categories]),
    ]),
  };
}

function addScope(context: AdapterContext, sourceRef: string, modelRefs: readonly string[]): void {
  const refs = context.scopeBySource.get(sourceRef) ?? new Set<string>();
  for (const modelRef of modelRefs) refs.add(modelRef);
  context.scopeBySource.set(sourceRef, refs);
}

function rateMode(rate: SourcePriceFact): "usage" | "capacity" {
  if (rate.meter === "batch_inference") return "usage";
  return ["gpu_hour", "instance_hour", "provisioned_throughput"].includes(rate.meter) ||
    [
      "instance_hour",
      "unit_hour",
      "unit_week",
      "unit_month",
      "unit_year",
      "thousand_tokens_per_minute_hour",
    ].includes(rate.unit)
    ? "capacity"
    : "usage";
}
