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

function dimensionId(dimension: PriceDimension): string {
  return dimension.namespace === "provider"
    ? `${dimension.provider_id}:${dimension.value}`
    : dimension.value;
}

function activeValidity(
  validity: PublishedValidity | undefined,
  observedAt: string | undefined,
): boolean {
  return (
    validity === undefined ||
    (validity.until === undefined &&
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

function referenceContext(offer: PricingOffer, model: PricingModel, base: PricingSelection[]) {
  const context = [...base];
  const labels = new Map<string, PricingReferenceCondition>();
  // Each step retains entire compatible clauses, preserving correlations between
  // dimensions. An unrelated unconditional meter cannot establish a preference.
  let clauses = offer.terms
    .filter(isRateTerm)
    .flatMap((term) =>
      term.variants.flatMap((variant) =>
        variant.applicability.any_of.filter(
          (clause) => evaluateApplicability({ any_of: [clause] }, context).state !== "false",
        ),
      ),
    );

  function narrow(
    selection: PricingSelection,
    label: string,
    source: PricingReferenceSource = "reference",
  ) {
    const key = dimensionId(selection.dimension);
    const retained = clauses.filter((clause) =>
      clause.all_of.every(
        (condition) =>
          dimensionId(condition.dimension) !== key ||
          evaluatePricingCondition(condition, selection) === "true",
      ),
    );
    if (retained.length === clauses.length) return;
    clauses = retained;
    context.push(selection);
    labels.set(label, { label, source });
  }

  function conditions(key: string) {
    return clauses.flatMap((clause) =>
      clause.all_of.filter((condition) => dimensionId(condition.dimension) === key),
    );
  }

  function prefer(
    { dimension: key, value, label, provider }: Preference,
    source?: PricingReferenceSource,
  ) {
    if (provider !== undefined && provider !== model.provider_id) return;
    if (context.some((s) => dimensionId(s.dimension) === key)) return;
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
  return { context, conditions: [...labels.values()] };
}

export function projectPricingTableSummary(
  data: PricingCatalog,
  model: PricingModel,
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
  model: PricingModel,
): PricingTableSummary {
  if (view.outcome !== "offers") return empty;
  const selected = tableOffer(view, model);
  if (!selected) return empty;
  const { offer, base } = selected;
  const multiple = view.modelMechanisms.length > 1;
  const exact = multiple ? undefined : evaluateOfferTableProjection(offer, model, base);
  if (exact) {
    const columns = priceColumns.map(({ key }) => exact[key]);
    if (exact.single || (columns.some(Boolean) && !columns.some((slot) => slot?.kind === "varies")))
      return summarize(exact, undefined, []);
  }

  const { context, conditions } = referenceContext(offer, model, base);
  if (multiple) conditions.unshift({ source: "reference", label: "Paid tier" });
  const reference = evaluateOfferTableProjection(offer, model, context, {
    allowValidity: (validity) => activeValidity(validity, view.snapshot?.observed_at),
    restrictScopeToContext: context.length > base.length,
  });
  return summarize(exact, reference, reference ? conditions : []);
}

function summarize(
  exact: OfferTableProjection | undefined,
  reference: OfferTableProjection | undefined,
  conditions: PricingReferenceCondition[],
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
