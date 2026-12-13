import { canonicalValuesEqual } from "./canonical-value.ts";
import { priceColumns } from "./presentation.ts";
import {
  evaluateApplicability,
  evaluatePricingCondition,
  type PricingSelection,
} from "./pricing-applicability.ts";
import {
  evaluateOfferTableProjection,
  isRateTerm,
  modelPricingView,
  offerRawVariants,
  offerTableContext,
  type ModelPricingView,
  type OfferTableProjection,
  type PricingModel,
  type PricingTableCell,
} from "./pricing-presentation.ts";
import type {
  PriceDimension,
  PricingCatalog,
  PricingOffer,
  PublishedValidity,
} from "./pricing-schema.ts";
import { publishedValidityStatus } from "./pricing-time.ts";

export type PricingReferenceSource = "provider_default" | "reference";

export interface PricingReferenceCondition {
  source: PricingReferenceSource;
  label: string;
}

export type PricingTableSlot =
  | {
      kind: "exact";
      cell: PricingTableCell;
    }
  | {
      kind: "reference";
      cell: PricingTableCell;
      conditions: readonly PricingReferenceCondition[];
      basis: string;
    }
  | {
      kind: "varies";
      description: string;
    };

export interface PricingTableSummary {
  input?: PricingTableSlot;
  cache?: PricingTableSlot;
  output?: PricingTableSlot;
  single?: Extract<PricingTableSlot, { kind: "exact" | "reference" }>;
  representative: boolean;
  reference: boolean;
  appliedConditions: readonly PricingReferenceCondition[];
}

type ColumnSlot = (typeof priceColumns)[number]["key"];
type ReferenceModel = PricingModel & { model_id?: string };

// Only use a native alias within the provider contract that establishes its meaning.
interface Preference {
  dimension: string;
  value: string | boolean;
  label: string;
  provider?: string;
}

const preferences: readonly Preference[] = [
  { dimension: "execution", value: "request", label: "Request" },
  { dimension: "vercel:invocation_mode", value: "usage", label: "Usage" },
  { dimension: "amazon-bedrock:invocation_mode", value: "on-demand", label: "On-demand" },
  { dimension: "azure:invocation_mode", value: "sync", label: "Synchronous" },
  { dimension: "gemini:invocation_mode", value: "sync", label: "Synchronous" },
  { dimension: "vertex:invocation_mode", value: "sync", label: "Synchronous" },
  { dimension: "account_eligibility", value: "paid_tier", label: "Paid tier" },
  { dimension: "service_tier", value: "standard", label: "Standard tier" },
  { dimension: "served_service_tier", value: "standard", label: "Standard tier" },
  { dimension: "served_service_tier", provider: "xai", value: "default", label: "Standard tier" },
  { dimension: "requested_service_tier", value: "standard", label: "Standard tier requested" },
  { dimension: "speed", value: "standard", label: "Standard speed" },
  { dimension: "context_tier", value: "short", label: "Short context" },
  { dimension: "context_tier", value: "short_context", label: "Short context" },
  {
    dimension: "deployment_scope",
    provider: "azure",
    value: "GlobalStandard",
    label: "Global Standard",
  },
  {
    dimension: "deployment_scope",
    provider: "openai",
    value: "global_processing",
    label: "Global processing",
  },
  {
    dimension: "deployment_scope",
    provider: "databricks",
    value: "non_regional_processing",
    label: "Non-regional processing",
  },
  {
    dimension: "deployment_scope",
    provider: "amazon-bedrock",
    value: "global_cross_region",
    label: "Global cross-region",
  },
  { dimension: "deployment_scope", provider: "vertex", value: "global", label: "Global routing" },
  {
    dimension: "deployment_scope",
    provider: "dashscope",
    value: "Global",
    label: "Global deployment",
  },
  { dimension: "inference_geo", value: "global", label: "Global routing" },
  { dimension: "region", value: "global", label: "Global routing" },
  { dimension: "region", provider: "vercel", value: "default", label: "Default region" },
  {
    dimension: "endpoint",
    provider: "together",
    value: "api.together.ai",
    label: "api.together.ai",
  },
  { dimension: "billing_currency", value: "USD", label: "USD" },
  { dimension: "openai:completion_window", value: "ordinary", label: "Standard completion" },
  { dimension: "openai:session_state", value: "active", label: "Active session" },
  { dimension: "openai:eu_data_residency", value: false, label: "No EU residency" },
];

// Comparison markets, never inferred from prices or from the order of the quotes.
const comparisonRegions = new Map<string, string[]>([
  ["amazon-bedrock", ["us-east-1", "us-east-2", "us-west-2"]],
  ["azure", ["Global", "eastus", "eastus2", "westus2", "northcentralus"]],
  ["dashscope", ["Singapore", "US (Virginia)", "China (Beijing)"]],
  ["kimi", ["International"]],
  ["xai", ["us-east-1"]],
]);

function dimensionId(dimension: PriceDimension): string {
  return dimension.namespace === "provider"
    ? `${dimension.provider_id}:${dimension.value}`
    : dimension.value;
}

function activeValidity(
  validity: PublishedValidity | undefined,
  observedAt: string | undefined,
  allowTemporary = false,
): boolean {
  return (
    validity === undefined ||
    ((allowTemporary || validity.until === undefined) &&
      observedAt !== undefined &&
      publishedValidityStatus(validity, observedAt) === "current")
  );
}

// A conditional claim cannot silently select a region, route, or branch of a disjunction.
function accountPlan(
  offer: PricingOffer,
  context: readonly PricingSelection[],
  observedAt: string | undefined,
): string | undefined {
  let plan: string | undefined;
  for (const claim of offer.selection ?? []) {
    if (claim.dimension !== "account_plan") continue;
    const scope = evaluateApplicability(claim.applicability, context).state;
    if (scope === "false") continue;
    if (
      scope !== "true" ||
      claim.coverage !== "complete" ||
      !activeValidity(claim.validity, observedAt)
    )
      return;
    for (const { value, applicability } of claim.alternatives) {
      const match = evaluateApplicability(applicability, context).state;
      if (match === "false") continue;
      if (
        match !== "true" ||
        value.namespace !== "kmodels" ||
        claim.excluded_values?.some((excluded) => canonicalValuesEqual(excluded, value)) ||
        (plan !== undefined && plan !== value.value)
      )
        return;
      plan = value.value;
    }
  }
  return plan;
}

function tableOffer(view: ModelPricingView, model: PricingModel) {
  let paid: { offer: PricingOffer; base: PricingSelection[] } | undefined;
  for (const offer of view.modelMechanisms) {
    const base = offerTableContext(offer, model.uid);
    if (view.modelMechanisms.length === 1) return { offer, base };
    switch (accountPlan(offer, base, view.snapshot?.observed_at)) {
      case "paid_tier":
        if (paid) return;
        paid = { offer, base };
        break;
      case "free_tier":
      case "free_tier_contributor":
      case "paid_tier_contributor":
      case "free_trial":
        break;
      default:
        return;
    }
  }
  return paid;
}

// Apply the same snapshot date to rates and raw blockers. Ambiguous boundaries
// stay in scope, including raw variants attached to otherwise empty terms.
function ratesAtObservation(offer: PricingOffer, observedAt: string | undefined) {
  let asOf: string | undefined;
  if (!observedAt) return { offer, asOf };
  const inScope = ({ validity }: { validity?: PublishedValidity | undefined }) => {
    if (!validity) return true;
    const status = publishedValidityStatus(validity, observedAt);
    const inactive = status === "upcoming" || status === "expired";
    if (inactive || validity.until) asOf = observedAt;
    return !inactive;
  };
  const terms = offer.terms.map((term) => {
    if (term.kind === "raw") return { ...term, variants: term.variants.filter(inScope) };
    const raw_variants = term.raw_variants.filter(inScope);
    return isRateTerm(term)
      ? { ...term, variants: term.variants.filter(inScope), raw_variants }
      : { ...term, raw_variants };
  });
  return { offer: asOf ? { ...offer, terms } : offer, asOf };
}

function observationLabel(offer: PricingOffer, context: PricingSelection[], asOf: string) {
  // Include open-ended quotes in the comparison so a sibling's expiry cannot
  // be presented as the end date of the entire row.
  const ends = new Set<string | undefined>();
  for (const term of offer.terms) {
    if (!isRateTerm(term)) continue;
    for (const variant of term.variants) {
      if (evaluateApplicability(variant.applicability, context).state !== "false")
        ends.add(variant.validity?.until?.value);
    }
  }
  const [end] = ends;
  return ends.size === 1 && end ? `As of ${asOf} · Published end ${end}` : `As of ${asOf}`;
}

function referenceContext(
  offer: PricingOffer,
  model: ReferenceModel,
  base: PricingSelection[],
  mode: "ordinary" | "comparison" | "recovery" = "ordinary",
) {
  const comparison = mode !== "ordinary";
  const context = [...base];
  const labels = new Map<string, PricingReferenceCondition>();
  // Each step retains entire compatible clauses, preserving correlations between
  // dimensions. An unrelated unconditional meter cannot establish a preference.
  let byTerm = offer.terms
    .filter(isRateTerm)
    .map((term) =>
      term.variants.flatMap((variant) =>
        variant.applicability.any_of.filter(
          (clause) => evaluateApplicability({ any_of: [clause] }, context).state !== "false",
        ),
      ),
    );
  let clauses = byTerm.flat();

  function narrow(
    selection: PricingSelection,
    label: string,
    source: PricingReferenceSource = "reference",
  ) {
    const key = dimensionId(selection.dimension);
    const matches = (clause: (typeof clauses)[number]) =>
      clause.all_of.every(
        (condition) =>
          dimensionId(condition.dimension) !== key ||
          evaluatePricingCondition(condition, selection) === "true",
      );
    // Skip a comparison market if it would drop a quoted meter such as cache.
    const groups = byTerm.map((group) => group.filter(matches));
    if (
      comparison &&
      key === "region" &&
      groups.some((group, i) => !group.length && byTerm[i]?.length)
    )
      return;
    const retained = groups.flat();
    // A conditional meter (e.g. implicit cache reads) can coexist with flat
    // siblings. Binding its condition closes a coverage gap even without pruning.
    if (retained.length === clauses.length) {
      const constrained = (clause: (typeof clauses)[number]) =>
        clause.all_of.some((condition) => dimensionId(condition.dimension) === key);
      if (!comparison) return;
      if (clauses.every(constrained)) {
        // A common condition can still separate a numeric quote from raw evidence.
        if (mode !== "recovery") return;
        const next = [...context, selection];
        if (
          !offerRawVariants(offer).some(
            ({ impact, possible_scope: scope }) =>
              impact === "base_price" &&
              scope &&
              evaluateApplicability(scope, context).state !== "false" &&
              evaluateApplicability(scope, next).state === "false",
          )
        )
          return;
      }
    }
    byTerm = groups;
    clauses = retained;
    context.push(selection);
    labels.set(label, { label, source });
  }

  function conditions(key: string) {
    return clauses.flatMap((clause) =>
      clause.all_of.filter((condition) => dimensionId(condition.dimension) === key),
    );
  }

  function selected(key: string) {
    return context.some((s) => dimensionId(s.dimension) === key);
  }

  function prefer(
    { dimension: key, value, label, provider }: Preference,
    source?: PricingReferenceSource,
  ) {
    if (provider !== undefined && provider !== model.provider_id) return;
    if (selected(key)) return;
    for (const condition of conditions(key)) {
      const { dimension } = condition;
      if (condition.kind === "boolean" && condition.value === value) {
        narrow({ dimension, kind: "boolean", value }, label, source);
        return;
      }
      if (condition.kind !== "categorical") continue;
      const atom = condition.values.find(
        (v) =>
          v.value === value && (v.namespace === "kmodels" || v.provider_id === model.provider_id),
      );
      if (!atom) continue;
      narrow({ dimension, kind: "categorical", value: atom }, label, source);
      return;
    }
  }

  function values(key: string) {
    return new Set(
      conditions(key).flatMap((condition) =>
        condition.kind === "categorical" ? condition.values.map((v) => v.value) : [],
      ),
    );
  }

  if (comparison) {
    if (mode === "recovery" && !selected("deployment_scope")) {
      if (model.provider_id === "dashscope" && values("deployment_scope").has("International")) {
        prefer({
          dimension: "deployment_scope",
          value: "International",
          label: "International deployment",
        });
        prefer({ dimension: "dashscope:cache_mode", value: "implicit", label: "Implicit cache" });
      }
      if (model.provider_id === "amazon-bedrock" && values("inference_geo").has("us")) {
        prefer({
          dimension: "deployment_scope",
          value: "geo_cross_region",
          label: "Geographic cross-region",
        });
        prefer({ dimension: "inference_geo", value: "us", label: "US routing" });
      }
    }
    applyComparison(offer, model, prefer, values);
    if (model.provider_id === "vercel") {
      for (const range of conditions("duration_seconds")) {
        if (
          range.kind !== "decimal_range" ||
          range.lower?.value !== "5" ||
          range.upper?.value !== "5" ||
          !range.lower.inclusive ||
          !range.upper.inclusive
        )
          continue;
        narrow(
          { kind: "decimal", dimension: range.dimension, value: "5", unit: range.unit },
          "5 seconds",
        );
        break;
      }
    }
  } else {
    // Z-Image documents omission of prompt_extend. Other DashScope models may use
    // the same parameter with a different default.
    if (
      model.uid === "dashscope/z-image-turbo" &&
      conditions("operation").some(
        (c) => c.kind === "categorical" && c.values.some((v) => v.value === "prompt_extend=true"),
      )
    ) {
      prefer(
        {
          dimension: "operation",
          provider: "dashscope",
          value: "prompt_extend=false",
          label: "Prompt expansion off",
        },
        "provider_default",
      );
    }
    for (const rule of preferences) prefer(rule);
    if (
      model.provider_id === "dashscope" &&
      values("operation").size > 1 &&
      values("operation").has("world_experience")
    ) {
      prefer({ dimension: "operation", value: "world_experience", label: "World experience only" });
      prefer({ dimension: "resolution", value: "720P", label: "Resolution 720P" });
    }
  }
  // A single bounded token rate can still need a selection alongside a flat cache rate.
  if (!selected("context_tokens")) {
    for (const range of conditions("context_tokens")) {
      if (range.kind !== "decimal_range") continue;
      const probe: PricingSelection = {
        dimension: range.dimension,
        kind: "decimal",
        value: "1",
        unit: range.unit,
      };
      if (evaluatePricingCondition(range, probe) !== "true") continue;
      narrow(probe, "Short context");
      break;
    }
  }
  return { context, conditions: [...labels.values()] };
}

function applyComparison(
  offer: PricingOffer,
  model: ReferenceModel,
  prefer: (rule: Preference) => void,
  values: (dimension: string) => Set<string>,
) {
  const select = (dimension: string, value: string | boolean, label: string) =>
    prefer({ dimension, value, label });
  for (const region of comparisonRegions.get(model.provider_id) ?? [])
    select("region", region, `Region ${region}`);
  if (model.provider_id === "amazon-bedrock") {
    select("endpoint", "bedrock-runtime", "bedrock-runtime");
    select("deployment_scope", "in_region", "In-region");
  }
  if (model.provider_id === "vercel") {
    const routes = values("route_provider");
    const [owner, name] = model.model_id?.split("/") ?? [];
    const [only] = routes;
    const route = routes.size === 1 ? only : name && owner;
    if (route) select("route_provider", route, `Via ${route}`);
  }
  if (values("route_provider").size > 1) return;
  for (const rule of preferences) prefer(rule);
  select("billing_period", "peak", "Peak hours");
  if (model.tasks.includes("ocr")) select("operation", "ocr", "OCR");
  if (model.tasks.some((task) => ["text_generation", "embeddings", "reranking"].includes(task))) {
    select("modality", "text", "Text");
    if (model.provider_id === "dashscope") {
      select("request_audio", false, "No audio");
      select("modality", "text multimodal input", "Text multimodal input");
      select("operation", "non_thinking_mode", "Non-thinking mode");
      select("operation", "non_thinking_mode_only", "Non-thinking mode");
      if (values("operation").size === 1)
        select("operation", "thinking_mode_only", "Thinking mode");
    }
  } else if (model.tasks.includes("speech_to_speech")) {
    select("modality", "audio", "Audio");
  }
  select("dashscope:cache_mode", "implicit", "Implicit cache");
  select("dashscope:cache_mode", "explicit", "Explicit cache");
  const hasMeter = (meter: "video_generation" | "image_generation") =>
    offer.terms.some(
      (term) =>
        isRateTerm(term) && term.meter.namespace === "kmodels" && term.meter.value === meter,
    );
  const video = hasMeter("video_generation");
  if (!video && !hasMeter("image_generation")) return;
  if (video) {
    select("operation", "Video generation", "Video only");
    select("request_audio", false, "No audio");
    select("video_input", false, "No video input");
    select("quality", "text_to_video", "Text to video");
    select("quality", "Full render", "Full render");
  } else {
    select("operation", "T2I", "Text to image");
    select("operation", "Image generation", "Image generation");
  }
  select("quality", "standard", "Standard quality");
  select("quality", "std", "Standard quality");
  select("quality", "medium", "Medium quality");
  const sizes = video
    ? ["720p", "720P", "hd (720p)", "Standard", "768p", "1080p", "1080P", "Up to 1080p"]
    : ["1K", "1024x1024", "1024", "Up to 8 MP"];
  for (const size of sizes) select("resolution", size, `Resolution ${size}`);
  if (values("quality").size === 1) select("quality", "low", "Low quality");
  if (model.provider_id === "vercel") {
    // These selectors mean the quote omitted a field, not that the API
    // will choose a particular style, quality or pixel size.
    for (const field of ["style", "quality", "resolution"])
      select(field, "default", `Unspecified ${field}`);
  }
}

export function projectPricingTableSummary(
  data: PricingCatalog,
  model: ReferenceModel,
): PricingTableSummary {
  return projectPricingTableSummaryFromView(modelPricingView(data, model), model);
}

const empty: PricingTableSummary = {
  representative: false,
  reference: false,
  appliedConditions: [],
};

export function projectPricingTableSummaryFromView(
  view: ModelPricingView,
  model: ReferenceModel,
): PricingTableSummary {
  if (view.outcome !== "offers") return empty;
  const selected = tableOffer(view, model);
  if (!selected) return empty;
  const { base } = selected;
  const multiple = view.modelMechanisms.length > 1;
  const exact = multiple ? undefined : evaluateOfferTableProjection(selected.offer, model, base);
  if (exact) {
    const columns = priceColumns.map(({ key }) => exact[key]);
    if (exact.single || (columns.some(Boolean) && !columns.some((slot) => slot?.kind === "varies")))
      return summarize(exact, undefined, []);
  }

  const observedAt = view.snapshot?.observed_at;
  const { offer, asOf } = ratesAtObservation(selected.offer, observedAt);
  const { context, conditions } = referenceContext(offer, model, base);
  const project = (selections: PricingSelection[]) =>
    evaluateOfferTableProjection(offer, model, selections, {
      allowValidity: (validity) => activeValidity(validity, observedAt, asOf !== undefined),
      restrictScopeToContext: selections.length > base.length,
    });
  const ordinary = project(context);
  const finish = (
    result: OfferTableProjection | undefined,
    selections: PricingSelection[],
    labels: PricingReferenceCondition[],
  ) => {
    if (multiple) labels.unshift({ source: "reference", label: "Paid tier" });
    if (asOf)
      labels.push({ source: "reference", label: observationLabel(offer, selections, asOf) });
    return summarize(exact, result, labels, ordinary);
  };
  if (
    ordinary
      ? priceColumns.some(({ key }) => ordinary[key]?.kind === "varies")
      : offerRawVariants(offer).some((v) => v.impact === "base_price")
  ) {
    const extra = referenceContext(offer, model, context, ordinary ? "comparison" : "recovery");
    const candidate = extra.conditions.length ? project(extra.context) : undefined;
    if (candidate && (!ordinary || resolvesMoreColumns(ordinary, candidate)))
      return finish(candidate, extra.context, [...conditions, ...extra.conditions]);
    // A global preference may itself overlap the missing tariff. Retry only a named alternative.
    if (
      !ordinary &&
      context.length > base.length &&
      ["amazon-bedrock", "dashscope"].includes(model.provider_id)
    ) {
      const local = referenceContext(offer, model, base, "recovery");
      if (
        local.context.some(
          (s) =>
            dimensionId(s.dimension) === "deployment_scope" &&
            s.kind === "categorical" &&
            ["geo_cross_region", "in_region", "International"].includes(s.value.value),
        )
      )
        return finish(project(local.context), local.context, local.conditions);
    }
  }
  return finish(ordinary, context, conditions);
}

function resolvesMoreColumns(ordinary: OfferTableProjection, candidate: OfferTableProjection) {
  let improved = false;
  for (const { key } of priceColumns) {
    const before = ordinary[key]?.kind;
    const after = candidate[key]?.kind;
    if (before === "rate" && after !== "rate") return false;
    if (before === "varies" && after === "rate") improved = true;
  }
  return improved;
}

function summarize(
  exact: OfferTableProjection | undefined,
  reference: OfferTableProjection | undefined,
  conditions: PricingReferenceCondition[],
  ordinary?: OfferTableProjection,
): PricingTableSummary {
  const labels = conditions.map(({ label }) => label).join(" · ");
  const title = conditions.every(({ source }) => source === "provider_default")
    ? "Provider default"
    : "Reference price";
  const basis = labels ? `${title} (${labels})` : "Published effective rate with no end date";
  const rate = (cell: PricingTableCell) => ({
    kind: "reference" as const,
    cell,
    conditions,
    basis,
  });

  const columns: Partial<Record<ColumnSlot, PricingTableSlot>> = {};
  for (const { key, label } of priceColumns) {
    const invariant = exact?.[key];
    const result = (reference ?? exact)?.[key];
    if (invariant?.kind === "rate") columns[key] = { kind: "exact", cell: invariant.cell };
    else if (result?.kind === "rate") columns[key] = rate(result.cell);
    else if (result?.kind === "varies") {
      const description = labels
        ? `${label} price still varies under ${labels}.`
        : `${label} price varies by request context.`;
      columns[key] = { kind: "varies", description };
    } else if (ordinary?.[key]?.kind === "varies") {
      columns[key] = {
        kind: "varies",
        description: `No comparable ${label} price for ${labels}. Open pricing details for other rates.`,
      };
    }
  }
  const slots = Object.values(columns);
  const usedReference = slots.some((slot) => slot.kind === "reference");
  if (usedReference || slots.some((slot) => slot.kind === "exact"))
    return {
      ...columns,
      representative: true,
      reference: usedReference,
      appliedConditions: usedReference ? conditions : [],
    };
  if (exact?.single)
    return { ...empty, representative: true, single: { kind: "exact", cell: exact.single } };
  if (reference?.single)
    return {
      single: rate(reference.single),
      representative: true,
      reference: true,
      appliedConditions: conditions,
    };
  return empty;
}
