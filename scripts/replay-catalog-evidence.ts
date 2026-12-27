import { writeFileSync } from "node:fs";
import { resolve } from "node:path";
import { isDeepStrictEqual } from "node:util";
import { fileURLToPath } from "node:url";
import { readRepairReceipt } from "../src/catalog/repair-receipt.ts";
import { z } from "zod";
import { parseSource } from "../src/catalog/adapters.ts";
import { auditSourcePrices } from "../src/catalog/pricing-audit.ts";
import { retailMeterKeys, azureRetailSourceId } from "../src/catalog/azure-retail-publication.ts";
import {
  pricingReplaySourceSchema,
  type PricingReplaySource,
} from "../src/catalog/pricing-compilation.ts";
import { fetchSource } from "../src/catalog/fetch.ts";
import { collectProvider } from "../src/catalog/collector.ts";
import {
  assemblyFingerprint,
  providerReplayId,
  providerReplaySchema,
  providerReplaySources,
} from "../src/catalog/transport/provider-replay.ts";
import {
  AcquisitionReplayUnavailable,
  replayAcquisition,
} from "../src/catalog/transport/repair-replay.ts";
import { sha256, stableJson } from "../src/catalog/io.ts";
import { manifests, type SourceManifest } from "../src/catalog/manifests.ts";
import { sourcePriceFactSchema, parsedPricingStateSchema } from "../src/catalog/pricing-source.ts";
import { isPricingDependencySource } from "../src/catalog/pricing-adapter.ts";
import { providerModelSchema } from "../src/catalog/schema.ts";
import { publicRegionalInventorySchema } from "../src/catalog/mistral-regional-pricing.ts";
import {
  contractEvidence,
  createContractFindingCollector,
} from "../src/catalog/source-contract.ts";
import {
  acquisitionDependencyFindings,
  sourceErrorFingerprint,
  sourceErrorMessage,
} from "../src/catalog/source-failure.ts";
import {
  sourcePricingReconciliation,
  type PricingReconciliationItem,
} from "../src/catalog/pricing-reconciliation.ts";

const evidenceSchema = z.object({
  source_id: z.string(),
  scope: z.enum(["source", "acquisition"]),
  source_url: z.url(),
  observed_at: z.iso.datetime({ offset: true }),
  source_hash: z.string().regex(/^[a-f0-9]{64}$/),
  body: z.string(),
});
const providerEvidenceSchema = evidenceSchema.extend({ scope: z.literal("provider") });

export function verifiedProviderEvidence(id: string, input: unknown) {
  const evidence = providerEvidenceSchema.parse(input);
  const manifest = manifests.find(({ provider }) => providerReplayId(provider.id) === id);
  if (
    manifest === undefined ||
    evidence.source_id !== id ||
    evidence.source_url !== manifest.provider.homepage ||
    sha256(evidence.body) !== evidence.source_hash
  )
    throw new Error("Provider replay identity or body hash does not match its evidence");
  const replay = providerReplaySchema.parse(JSON.parse(evidence.body));
  return {
    evidence,
    manifest,
    previous: replay.previous,
    consumer: replay.consumer,
    sources: providerReplaySources(manifest, replay),
  };
}

export async function assembleProviderEvidence(id: string, input: unknown) {
  const { evidence, manifest, previous, sources, consumer } = verifiedProviderEvidence(id, input);
  const result = await collectProvider(
    manifest,
    previous,
    { sources: {} },
    evidence.observed_at,
    undefined,
    undefined,
    sources,
  );
  const { attempt, models } = result;
  const issue = attempt.validation_issue;
  const pricing = attempt.pricing;
  const report = {
    schema_version: 1,
    stage: "parse",
    source_id: id,
    source_hash: evidence.source_hash,
    models: models.map(({ uid }) => ({ uid })),
    assembly: {
      ...(consumer
        ? {
            consumer: (await import("./replay-consumer.ts")).checkAssembledConsumer(
              result,
              evidence.observed_at,
              consumer,
            ),
          }
        : {}),
      outcome: attempt.outcome,
      pricing: pricing?.outcome ?? "not_observed",
      failure: attempt.failure?.message ?? pricing?.message,
      failed_sources: attempt.sources.flatMap(({ source_id, outcome }) =>
        outcome === "fetch_failed" || outcome === "parse_failed" ? [source_id] : [],
      ),
      issues: {
        ...(issue === undefined
          ? {}
          : {
              provider_validation: assemblyFingerprint(issue.code, issue.message),
            }),
        ...(pricing?.failure_code === "pricing_validation_failed" && pricing.message !== undefined
          ? {
              pricing_validation: assemblyFingerprint(pricing.failure_code, pricing.message),
            }
          : {}),
      },
    },
  };
  return { result, report, manifest, previous };
}

export async function replayProviderAssembly(id: string, input: unknown) {
  return (await assembleProviderEvidence(id, input)).report;
}

export const replayContextModelsSchema = z.array(
  providerModelSchema
    .extend({
      pricing_state: parsedPricingStateSchema.optional(),
      price_facts: z.array(sourcePriceFactSchema).optional(),
    })
    .transform(({ price_facts, pricing_state, ...model }) => ({
      ...model,
      ...(price_facts === undefined ? {} : { price_facts }),
      ...(pricing_state === undefined ? {} : { pricing_state }),
    })),
);
export const replayStructuredContextSchema = z.strictObject({
  catalog_models: replayContextModelsSchema.optional(),
  previous_catalog_models: replayContextModelsSchema.optional(),
  previous_retail_meters: z.array(z.string().min(1)).optional(),
  previous_retail: pricingReplaySourceSchema.optional(),
  inventory_models: publicRegionalInventorySchema.optional(),
});
export const replayContextSchema = z.union([
  replayContextModelsSchema,
  replayStructuredContextSchema,
]);

export interface ParsedReplayContext {
  kind: "catalog_models" | "azure_retail" | "catalog_inventory";
  catalogModels?: z.infer<typeof replayContextModelsSchema>;
  previousCatalogModels?: z.infer<typeof replayContextModelsSchema>;
  previousRetailMeters?: Set<string>;
  previousRetail?: PricingReplaySource;
  inventoryModels?: z.infer<typeof publicRegionalInventorySchema>;
}

/**
 * Single authoritative parser for offline replay context files, shared by both
 * `triage.ts` evidence discovery and `replay-catalog-evidence.ts` execution.
 */
export function parseReplayContext(
  context: unknown,
  expectedProviderId?: string,
): ParsedReplayContext {
  const parsed = replayContextSchema.parse(context);
  const {
    catalog_models: catalogModels,
    previous_catalog_models: previousCatalogModels,
    previous_retail_meters: legacyMeters,
    previous_retail: previousRetail,
    inventory_models: inventoryModels,
  } = Array.isArray(parsed) ? { catalog_models: parsed } : parsed;
  if (inventoryModels !== undefined) {
    const publicIds = new Set(catalogModels?.map(({ model_id }) => model_id));
    if (
      catalogModels === undefined ||
      (expectedProviderId !== undefined && expectedProviderId !== "mistral") ||
      inventoryModels.some(({ model_id }) => !publicIds.has(model_id))
    ) {
      throw new Error("Inventory evidence must bind to exact public Mistral catalog models");
    }
  }
  if (
    expectedProviderId !== undefined &&
    (catalogModels?.some(({ provider_id }) => provider_id !== expectedProviderId) ||
      previousCatalogModels?.some(({ provider_id }) => provider_id !== expectedProviderId))
  ) {
    throw new Error("Replay catalog context has another provider's models");
  }
  // Historical packets carried only meter keys. Full receipts already contain every key.
  const previousRetailMeters = previousRetail
    ? retailMeterKeys(previousRetail)
    : legacyMeters && new Set(legacyMeters);
  const isAzureRetail =
    catalogModels !== undefined &&
    previousCatalogModels !== undefined &&
    previousRetailMeters !== undefined;
  if (previousRetail) {
    if (
      !isAzureRetail ||
      previousRetail.source_id !== azureRetailSourceId ||
      (expectedProviderId && expectedProviderId !== "azure") ||
      previousRetail.models.some((m) => m.provider_id !== "azure") ||
      !previousRetailMeters.size ||
      (legacyMeters && !isDeepStrictEqual(new Set(legacyMeters), previousRetailMeters))
    )
      throw new Error("Retail replay must match the accepted native meters and model owners");
  }
  return {
    ...(previousRetail && { previousRetail }),
    kind: isAzureRetail
      ? "azure_retail"
      : inventoryModels === undefined
        ? "catalog_models"
        : "catalog_inventory",
    ...(catalogModels === undefined ? {} : { catalogModels }),
    ...(previousCatalogModels === undefined ? {} : { previousCatalogModels }),
    ...(previousRetailMeters === undefined ? {} : { previousRetailMeters }),
    ...(inventoryModels === undefined ? {} : { inventoryModels }),
  };
}

export function verifiedCatalogEvidence(sourceId: string, input: unknown) {
  const evidence = evidenceSchema.parse(input);
  if (evidence.source_id !== sourceId || sha256(evidence.body) !== evidence.source_hash)
    throw new Error("Replay source identity or body hash does not match its evidence");
  const manifest = manifests.find(({ sources }) => sources.some(({ id }) => id === sourceId));
  const source: SourceManifest | undefined = manifest?.sources.find(({ id }) => id === sourceId);
  if (manifest === undefined || source === undefined || source.access !== "public" || source.auth)
    throw new Error("Replay requires an exact reviewed public source ID");
  if (evidence.source_url !== source.url)
    throw new Error("Replay full-source URL does not match its reviewed source");
  return { manifest, source, evidence };
}

export type ReplayFailureStage = "input_error" | "evidence_error" | "context_error" | "parse_error";

type VerifiedEvidence = ReturnType<typeof verifiedCatalogEvidence>;

export function parseEvidence(
  sourceId: string,
  input: unknown,
  context?: unknown,
  onStage?: (stage: ReplayFailureStage) => void,
  findings = createContractFindingCollector(),
) {
  onStage?.("evidence_error");
  const verified = verifiedCatalogEvidence(sourceId, input);
  if (verified.evidence.scope !== "source")
    throw new Error("Acquisition evidence must replay source discovery before extraction");
  return parseVerifiedEvidence(verified, verified.evidence.body, context, onStage, findings);
}

function parseVerifiedEvidence(
  { manifest, source, evidence }: VerifiedEvidence,
  body: string,
  context: unknown,
  onStage: ((stage: ReplayFailureStage) => void) | undefined,
  findings: ReturnType<typeof createContractFindingCollector>,
) {
  onStage?.("context_error");
  const parsedContext =
    context === undefined ? undefined : parseReplayContext(context, manifest.provider.id);
  const catalogModels = parsedContext?.catalogModels;
  const previousCatalogModels = parsedContext?.previousCatalogModels;
  const previousRetailMeters = parsedContext?.previousRetailMeters;
  const previousRetail = parsedContext?.previousRetail;
  if (previousRetail && source.id !== azureRetailSourceId)
    throw new Error("Unexpected Retail replay source");
  const inventoryModels = parsedContext?.inventoryModels;
  if (source.extractor.kind === "mistral-pricing" && inventoryModels === undefined)
    throw new Error("Mistral pricing replay requires its public regional inventory projection");
  onStage?.("parse_error");
  const reconciliation: PricingReconciliationItem[] = [];
  const rejectedPricingDocuments = new Set<string>();
  const result = parseSource({
    provider: { ...manifest.provider, source_ids: manifest.sources.map(({ id }) => id) },
    source,
    body,
    observedAt: evidence.observed_at,
    ...(catalogModels === undefined ? {} : { catalogModels }),
    ...(previousCatalogModels === undefined ? {} : { previousCatalogModels }),
    ...(previousRetailMeters === undefined ? {} : { previousRetailMeters }),
    ...(inventoryModels === undefined ? {} : { inventoryModels }),
    onContractFinding: findings.add,
    onPricingReconciliation: (item) => reconciliation.push(item),
    onPricingDependencyFailure: (url) => rejectedPricingDocuments.add(url),
  });
  const audit = auditSourcePrices(
    result,
    findings.add,
    evidence.observed_at,
    catalogModels,
    previousRetail,
    { id: source.id, body },
  );
  return {
    audit,
    result,
    evidence,
    source,
    catalogModels,
    previousCatalogModels,
    previousRetailMeters,
    previousRetail,
    inventoryModels,
    findings,
    reconciliation,
    rejectedPricingDocuments,
  };
}

export function replayCatalogEvidence(
  sourceId: string,
  input: unknown,
  context?: unknown,
  onStage?: (stage: ReplayFailureStage) => void,
  findings = createContractFindingCollector(),
) {
  return replaySummary(sourceId, parseEvidence(sourceId, input, context, onStage, findings));
}

export async function replayRepairEvidence(
  sourceId: string,
  input: unknown,
  context?: unknown,
  onStage?: (stage: ReplayFailureStage) => void,
  findings = createContractFindingCollector(),
) {
  onStage?.("evidence_error");
  if (typeof input === "object" && input !== null && "scope" in input && input.scope === "provider")
    return replayProviderAssembly(sourceId, input);
  const verified = verifiedCatalogEvidence(sourceId, input);
  const { source, evidence } = verified;
  let body = evidence.body;
  let discovery;
  if (evidence.scope === "acquisition") {
    try {
      const fetched = await replayAcquisition(source, body, (previousModelIds) => {
        onStage?.("parse_error");
        return fetchSource(source, undefined, previousModelIds);
      });
      body = fetched.body;
      if (fetched.discoveryRepair)
        discovery = { receipt: fetched.discoveryRepair, body_hash: fetched.contentHash };
      if (fetched.dependencyFailures?.some(({ outcome }) => outcome !== "parse_failed"))
        throw new AcquisitionReplayUnavailable("Replay produced an unavailable dependency");
      const dependencyFindings = acquisitionDependencyFindings(fetched.dependencyFailures ?? []);
      if (dependencyFindings !== undefined) findings.add(dependencyFindings);
    } catch (error) {
      if (error instanceof AcquisitionReplayUnavailable) onStage?.("evidence_error");
      throw error;
    }
  }
  return {
    ...replaySummary(sourceId, parseVerifiedEvidence(verified, body, context, onStage, findings)),
    ...(discovery ? { discovery } : {}),
  };
}

function replaySummary(sourceId: string, parsed: ReturnType<typeof parseVerifiedEvidence>) {
  const {
    result,
    evidence,
    source,
    catalogModels,
    previousCatalogModels,
    previousRetailMeters,
    previousRetail,
    inventoryModels,
    findings,
    reconciliation,
  } = parsed;
  const hasStructuredContext =
    previousCatalogModels !== undefined ||
    previousRetailMeters !== undefined ||
    inventoryModels !== undefined;
  const contextHashPayload = hasStructuredContext
    ? {
        catalog_models: catalogModels ?? [],
        previous_catalog_models: previousCatalogModels ?? [],
        ...(previousRetail
          ? { previous_retail: previousRetail }
          : { previous_retail_meters: [...(previousRetailMeters ?? [])].sort() }),
        ...(inventoryModels === undefined ? {} : { inventory_models: inventoryModels }),
      }
    : catalogModels;
  const replayCounts = findings.replayCounts();
  return {
    schema_version: 1,
    stage: "parse",
    source_id: sourceId,
    source_url: evidence.source_url,
    source_hash: evidence.source_hash,
    extractor_version: source.extractorVersion,
    observed_at: evidence.observed_at,
    context:
      contextHashPayload === undefined
        ? null
        : {
            model_count: catalogModels?.length ?? 0,
            ...(previousCatalogModels === undefined
              ? {}
              : { previous_model_count: previousCatalogModels.length }),
            ...(previousRetailMeters === undefined
              ? {}
              : { previous_retail_meter_count: previousRetailMeters.size }),
            sha256: sha256(stableJson(contextHashPayload)),
          },
    models: result.models.map(
      ({ uid, release_date, updated_date, price_facts, raw_price_facts }) => ({
        uid,
        release_date,
        updated_date,
        prices: price_facts.length,
        raw_prices: raw_price_facts.length,
      }),
    ),
    pricing_inputs: result.pricing_inputs?.length ?? 0,
    normalized_durations: parsed.audit.normalized,
    web_requests_verified: parsed.audit.web,
    ...parsed.audit.summary,
    commercial_facts: result.commercial_facts?.length ?? 0,
    rejected_pricing_documents: parsed.rejectedPricingDocuments.size,
    ...findings.summary(),
    ...(replayCounts.total_findings === 0
      ? {}
      : {
          contract_findings_total: replayCounts.total_findings,
          contract_reject_findings: replayCounts.reject_findings,
          contract_diagnostic_counts: replayCounts.diagnostic_counts,
          contract_reject_diagnostic_counts: replayCounts.reject_diagnostic_counts,
        }),
    reconciliation: isPricingDependencySource(source)
      ? sourcePricingReconciliation(result.models, reconciliation, true)
      : null,
  };
}

export async function readBoundedJson(path: string): Promise<unknown> {
  return (await readRepairReceipt(path)).value;
}

if (process.argv[1] !== undefined && resolve(process.argv[1]) === fileURLToPath(import.meta.url)) {
  const [sourceId, path, context, extra] = process.argv.slice(2);
  if (sourceId === undefined || path === undefined || extra !== undefined)
    throw new Error("Expected SOURCE_ID EVIDENCE_JSON [PARSED_CATALOG_MODELS_JSON]");
  // Let parse failures terminate with a nonzero status while emitting exact stage, fingerprint,
  // and BOTH pre-throw accumulated diagnostics and final exception diagnostics on stderr.
  let failureStage: ReplayFailureStage = "input_error";
  let verifiedSourceHash: string | undefined;
  const findings = createContractFindingCollector();
  try {
    const rawEvidence = await readBoundedJson(path);
    const rawContext = context === undefined ? undefined : await readBoundedJson(context);
    if (
      typeof rawEvidence === "object" &&
      rawEvidence !== null &&
      "source_hash" in rawEvidence &&
      typeof rawEvidence.source_hash === "string" &&
      /^[a-f0-9]{64}$/.test(rawEvidence.source_hash)
    ) {
      verifiedSourceHash = rawEvidence.source_hash;
    }
    const summary = await replayRepairEvidence(
      sourceId,
      rawEvidence,
      rawContext,
      (stage) => {
        failureStage = stage;
      },
      findings,
    );
    writeFileSync(1, `${JSON.stringify(summary, null, 2)}\n`);
  } catch (error) {
    const contract = contractEvidence(error);
    if (contract !== undefined) findings.add(contract);
    const replayCounts = findings.replayCounts();
    writeFileSync(
      2,
      `${JSON.stringify({
        schema_version: 1,
        stage: failureStage,
        source_id: sourceId,
        ...(verifiedSourceHash === undefined ? {} : { source_hash: verifiedSourceHash }),
        error_name: error instanceof Error ? error.name : "Error",
        error_fingerprint: sourceErrorFingerprint(error),
        message: sourceErrorMessage(error),
        ...(contract === undefined ? {} : { contract_finding: contract }),
        ...findings.summary(),
        ...(replayCounts.total_findings === 0
          ? {}
          : {
              contract_findings_total: replayCounts.total_findings,
              contract_diagnostic_counts: replayCounts.diagnostic_counts,
            }),
      })}\n`,
    );
    process.exitCode = 1;
  }
}
