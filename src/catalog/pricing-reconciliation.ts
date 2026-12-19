import { z } from "zod";
import { sha256, stableCompactJson } from "./io.ts";
import type { ParsedProviderModel } from "./pricing-source.ts";

// These report missing contracts owned by an extractor, not ordinary unknown prices.
export const repairableReconciliationReasons: ReadonlySet<string> = new Set([
  "unknown_public_pricing_card",
  "public_price_shape_unsupported",
  "public_price_label_unsupported",
  "pricing_billing_item_unsupported",
  "unsupported_pricing_cell_preserved",
  "retail_meter_or_unit_unsupported",
  "optional_catalog_source_drifted",
  "pricing_input_contract_partial",
  "pricing_input_contract_drift",
  "pricing_policy_unavailable",
  "pricing_context_scope_unresolved",
  "pricing_location_scope_unresolved",
  "pricing_model_scope_unresolved",
  "served_tier_contract_unavailable",
  "endpoint_reference_drift",
  "endpoint_model_list_drift",
  "model_card_identity_drift",
  "model_card_price_scope_unresolved",
  "model_card_price_cell_unreadable",
  "model_card_input_price_drift",
  "model_card_output_price_drift",
  "public_price_claim_drift",
  "cache_pricing_policy_drift",
  "cache_multiplier_drift",
  "model_card_service_tier_scope_unresolved",
  "inference_geo_contract_drift",
  "inference_geo_multiplier_drift",
  "inference_geo_eligibility_conflict",
  "open_model_pricing_rejected",
  "partner_model_pricing_rejected",
]);

export const pricingReconciliationDispositions = [
  "normalized",
  "raw",
  "explicit_non_numeric",
  "excluded",
  "unbound",
  "ambiguous",
  "unsupported",
  "unresolved",
] as const;

const pricingReconciliationProblemSchema = z.enum([
  "unbound",
  "ambiguous",
  "unsupported",
  "unresolved",
]);
const diagnosticLimit = 8;
const pricingReconciliationReasonCodeSchema = z.string().regex(/^[a-z][a-z0-9_]{0,63}$/);

export const pricingReconciliationItemSchema = z.strictObject({
  disposition: z.enum(pricingReconciliationDispositions),
  reason_code: pricingReconciliationReasonCodeSchema,
  sample: z.string().min(1).max(256).optional(),
  // Native identity and billing conditions only. Display samples may include prices and counts.
  repair_subject: z
    .array(
      z.union([
        z.string(),
        z.record(z.string(), z.union([z.string(), z.number(), z.boolean()]).optional()),
      ]),
    )
    .min(1)
    .optional(),
});

export const repairSubjectsDigestSchema = z.string().regex(/^[0-9a-f]{64}$/);

const dispositionCountsSchema = z.strictObject({
  normalized: z.number().int().nonnegative(),
  raw: z.number().int().nonnegative(),
  explicit_non_numeric: z.number().int().nonnegative(),
  excluded: z.number().int().nonnegative(),
  unbound: z.number().int().nonnegative(),
  ambiguous: z.number().int().nonnegative(),
  unsupported: z.number().int().nonnegative(),
  unresolved: z.number().int().nonnegative(),
});

const reasonCountsSchema = z
  .record(pricingReconciliationReasonCodeSchema, z.number().int().positive())
  .refine((counts) => Object.keys(counts).length <= 64, {
    message: "Pricing reconciliation has too many reason codes",
  });

export const sourcePricingReconciliationSchema = z
  .strictObject({
    basis: z.enum(["source_item", "model_output"]),
    unit: z.string().min(1).max(96),
    observed_items: z.number().int().nonnegative(),
    disposition_counts: dispositionCountsSchema,
    reason_counts: reasonCountsSchema.optional(),
    repair_subjects_sha256: repairSubjectsDigestSchema.optional(),
    diagnostic_count: z.number().int().nonnegative(),
    diagnostics: z
      .array(
        z.strictObject({
          disposition: pricingReconciliationProblemSchema,
          reason_code: pricingReconciliationReasonCodeSchema,
          sample: z.string().min(1).max(256).optional(),
        }),
      )
      .max(diagnosticLimit),
  })
  .superRefine((value, context) => {
    const total = Object.values(value.disposition_counts).reduce((sum, count) => sum + count, 0);
    if (total !== value.observed_items)
      context.addIssue({
        code: "custom",
        path: ["observed_items"],
        message: "Pricing reconciliation dispositions must partition observed items",
      });
    if (
      value.reason_counts !== undefined &&
      Object.values(value.reason_counts).reduce((sum, count) => sum + count, 0) !==
        value.observed_items
    )
      context.addIssue({
        code: "custom",
        path: ["reason_counts"],
        message: "Pricing reconciliation reasons must partition observed items",
      });
    const problemCount =
      value.disposition_counts.unbound +
      value.disposition_counts.ambiguous +
      value.disposition_counts.unsupported +
      value.disposition_counts.unresolved;
    if (problemCount !== value.diagnostic_count)
      context.addIssue({
        code: "custom",
        path: ["diagnostic_count"],
        message: "Pricing reconciliation diagnostic count must equal unresolved dispositions",
      });
  });

export type PricingReconciliationItem = z.infer<typeof pricingReconciliationItemSchema>;
export type SourcePricingReconciliation = z.infer<typeof sourcePricingReconciliationSchema>;

export const sourcePricingExtractionSchema = z.strictObject({
  model_records: z.number().int().nonnegative(),
  numeric_models: z.number().int().nonnegative(),
  raw_models: z.number().int().nonnegative(),
  free_models: z.number().int().nonnegative(),
  custom_quote_models: z.number().int().nonnegative(),
  not_published_models: z.number().int().nonnegative(),
  not_applicable_models: z.number().int().nonnegative(),
  unknown_models: z.number().int().nonnegative(),
  normalized_facts: z.number().int().nonnegative(),
  raw_facts: z.number().int().nonnegative(),
});

export type SourcePricingExtraction = z.infer<typeof sourcePricingExtractionSchema>;

function emptyDispositionCounts(): SourcePricingReconciliation["disposition_counts"] {
  return {
    normalized: 0,
    raw: 0,
    explicit_non_numeric: 0,
    excluded: 0,
    unbound: 0,
    ambiguous: 0,
    unsupported: 0,
    unresolved: 0,
  };
}

function modelOutputItem(model: ParsedProviderModel): PricingReconciliationItem {
  if (model.price_facts.length > 0)
    return { disposition: "normalized", reason_code: "normalized_price_facts" };
  if (model.raw_price_facts.length > 0)
    return { disposition: "raw", reason_code: "preserved_raw_facts" };
  if (model.pricing_state !== "unknown")
    return { disposition: "explicit_non_numeric", reason_code: model.pricing_state };
  return {
    disposition: "unresolved",
    reason_code: "parser_output_unknown",
    sample: model.model_id,
  };
}

export function sourcePricingReconciliation(
  models: readonly ParsedProviderModel[],
  sourceItems: readonly PricingReconciliationItem[],
  allowSamples: boolean,
): SourcePricingReconciliation {
  const basis = sourceItems.length > 0 ? "source_item" : "model_output";
  const items = sourceItems.length > 0 ? sourceItems : models.map(modelOutputItem);
  const dispositionCounts = emptyDispositionCounts();
  const reasonCounts: Record<string, number> = {};
  const subjects = new Set<string>();
  const first: PricingReconciliationItem[] = [];
  const examples = new Map<string, PricingReconciliationItem>();
  let diagnosticCount = 0;
  for (const item of items) {
    const parsed = pricingReconciliationItemSchema.parse(item);
    const { reason_code, repair_subject } = parsed;
    // Retaining a quote preserves evidence without completing its owned price mapping.
    if (parsed.disposition === "raw" && reason_code === "unsupported_pricing_cell_preserved")
      parsed.disposition = "unsupported";
    const { disposition } = parsed;
    dispositionCounts[disposition] += 1;
    reasonCounts[reason_code] = (reasonCounts[reason_code] ?? 0) + 1;
    const actionable = allowSamples && repairableReconciliationReasons.has(reason_code);
    if (actionable && repair_subject)
      subjects.add(stableCompactJson([reason_code, repair_subject]));
    if (!Object.hasOwn(pricingReconciliationProblemSchema.enum, disposition)) continue;
    diagnosticCount++;
    if (first.length < diagnosticLimit) first.push(parsed);
    if (actionable && parsed.sample && !examples.has(reason_code))
      examples.set(reason_code, parsed);
  }
  // Prioritize one example per actionable reason only when diagnostics would be truncated.
  const visible =
    diagnosticCount <= diagnosticLimit
      ? first
      : [...new Set([...examples.values(), ...first])].slice(0, diagnosticLimit);
  return sourcePricingReconciliationSchema.parse({
    basis,
    unit: basis === "source_item" ? "reviewed source pricing item" : "parsed model record",
    observed_items: items.length,
    disposition_counts: dispositionCounts,
    reason_counts: reasonCounts,
    // Cover the entire obligation set before truncating display diagnostics.
    ...(subjects.size && { repair_subjects_sha256: sha256(JSON.stringify([...subjects].sort())) }),
    diagnostic_count: diagnosticCount,
    diagnostics: visible.map(({ disposition, reason_code, sample }) => ({
      disposition,
      reason_code,
      ...(allowSamples && sample !== undefined ? { sample } : {}),
    })),
  });
}

export function sourcePricingExtraction(
  models: readonly ParsedProviderModel[],
): SourcePricingExtraction {
  const stateCount = (state: ParsedProviderModel["pricing_state"]): number =>
    models.filter(({ pricing_state: value }) => value === state).length;
  return sourcePricingExtractionSchema.parse({
    model_records: models.length,
    numeric_models: stateCount("numeric"),
    raw_models: models.filter(({ raw_price_facts }) => raw_price_facts.length > 0).length,
    free_models: stateCount("free"),
    custom_quote_models: stateCount("custom_quote"),
    not_published_models: stateCount("not_published"),
    not_applicable_models: stateCount("not_applicable"),
    unknown_models: stateCount("unknown"),
    normalized_facts: models.reduce((count, { price_facts }) => count + price_facts.length, 0),
    raw_facts: models.reduce((count, { raw_price_facts }) => count + raw_price_facts.length, 0),
  });
}
