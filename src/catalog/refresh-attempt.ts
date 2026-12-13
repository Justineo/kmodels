import { z } from "zod";
import { pricingObligationsSchema } from "./pricing-audit.ts";
import { discoveryRepairSchema } from "./bundle.ts";
import { providerModelSchema } from "./schema.ts";
import { providerValidationIssueSchema } from "./validation.ts";
import { sourceContractEvidenceSchema, maxContractFindings } from "./source-contract.ts";
import {
  dependencyFailureSchema,
  maxDependencyFailures,
  sourceRetryFailureSchema,
} from "./source-failure.ts";
import {
  sourcePricingExtractionSchema,
  sourcePricingReconciliationSchema,
} from "./pricing-reconciliation.ts";

export const sourceRefreshAttemptSchema = z.object({
  source_id: z.string().min(1),
  outcome: z.enum([
    "changed",
    "unchanged",
    "fetch_failed",
    "parse_failed",
    "skipped_not_configured",
  ]),
  parsed_models: z.number().int().nonnegative().optional(),
  pricing_obligations: pricingObligationsSchema.optional(),
  discovery_repair: discoveryRepairSchema.optional(),
  content_changed: z.boolean().optional(),
  content_hash: z
    .string()
    .regex(/^[0-9a-f]{64}$/u)
    .optional(),
  acquisition_evidence_hash: z
    .string()
    .regex(/^[0-9a-f]{64}$/u)
    .optional(),
  extractor_changed: z.boolean().optional(),
  message: z.string().optional(),
  error_fingerprint: z
    .string()
    .regex(/^[0-9a-f]{16}$/u)
    .optional(),
  http_status: z.number().int().min(100).max(599).optional(),
  response_byte_limit: z.number().int().positive().optional(),
  retry_failure: sourceRetryFailureSchema.optional(),
  dependency_failures: z.array(dependencyFailureSchema).max(maxDependencyFailures).optional(),
  dependency_failures_omitted: z.number().int().positive().optional(),
  consecutive_failures: z.number().int().positive().optional(),
  last_success_at: z.iso.datetime({ offset: true }).optional(),
  contract_finding: sourceContractEvidenceSchema.optional(),
  contract_findings: z
    .array(sourceContractEvidenceSchema)
    .min(1)
    .max(maxContractFindings)
    .optional(),
  contract_findings_omitted: z.number().int().positive().optional(),
  contract_findings_extensions_only: z.boolean().optional(),
  pricing_extraction: sourcePricingExtractionSchema.optional(),
  pricing_reconciliation: sourcePricingReconciliationSchema.optional(),
});

export const providerRefreshAttemptSchema = z.object({
  provider_id: z.string().min(1),
  assembly_evidence_hash: z
    .string()
    .regex(/^[0-9a-f]{64}$/u)
    .optional(),
  outcome: z.enum(["accepted", "rejected", "not_configured"]),
  sources: z.array(sourceRefreshAttemptSchema),
  candidate_models: z.array(providerModelSchema).optional(),
  validation_issue: providerValidationIssueSchema.optional(),
  failure: z.object({ code: z.string(), message: z.string() }).optional(),
  pricing: z
    .object({
      outcome: z.enum(["accepted", "failed", "not_observed"]),
      failure_code: z.string().optional(),
      message: z.string().optional(),
    })
    .optional(),
});

export type SourceRefreshAttempt = z.infer<typeof sourceRefreshAttemptSchema>;
export type ProviderRefreshAttempt = z.infer<typeof providerRefreshAttemptSchema>;
