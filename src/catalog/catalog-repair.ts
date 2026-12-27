import { z } from "zod";
import { pricingObligationsSchema } from "./pricing-audit.ts";
import { azureRetailSourceId } from "./azure-retail-publication.ts";
import { manifests, type SourceManifest } from "./manifests.ts";
import {
  repairableReconciliationReasons,
  repairSubjectsDigestSchema,
} from "./pricing-reconciliation.ts";
import { assemblyFingerprint, providerReplayId } from "./transport/provider-replay.ts";
import { contractFindings, isContractDrift, maxContractFindings } from "./source-contract.ts";
import {
  acquisitionDependencyFindings,
  acquisitionFailureSchema,
  acquisitionIssue,
  type AcquisitionIssue,
  type DependencyFailure,
  dependencyFailureSchema,
  maxDependencyFailures,
} from "./source-failure.ts";

const diagnosticSchema = z.object({
  kind: z.string(),
  path: z.string(),
  expected: z.string().optional(),
  observed: z.string().optional(),
  affected_items: z.number().int().nonnegative(),
  disposition: z.enum(["reject", "accept_with_signal"]).optional(),
});

const contractFindingSchema = z.object({
  disposition: z.enum(["reject", "accept_with_signal"]),
  diagnostic_count: z.number().int().positive().optional(),
  diagnostics: z.array(diagnosticSchema),
});

const sourceAttemptSchema = z.object({
  source_id: z.string(),
  pricing_obligations: pricingObligationsSchema.optional(),
  outcome: z.enum([
    "changed",
    "unchanged",
    "fetch_failed",
    "parse_failed",
    "skipped_not_configured",
  ]),
  content_changed: z.boolean().optional(),
  content_hash: z
    .string()
    .regex(/^[0-9a-f]{64}$/u)
    .optional(),
  acquisition_evidence_hash: z
    .string()
    .regex(/^[0-9a-f]{64}$/u)
    .optional(),
  ...acquisitionFailureSchema.shape,
  dependency_failures: z.array(dependencyFailureSchema).max(maxDependencyFailures).optional(),
  dependency_failures_omitted: z.number().int().positive().optional(),
  message: z.string().optional(),
  error_fingerprint: z
    .string()
    .regex(/^[0-9a-f]{16}$/u)
    .optional(),
  consecutive_failures: z.number().int().nonnegative().optional(),
  last_success_at: z.iso.datetime({ offset: true }).optional(),
  pricing_reconciliation: z
    .object({
      reason_counts: z.record(z.string(), z.number().int().nonnegative()).optional(),
      repair_subjects_sha256: repairSubjectsDigestSchema.optional(),
      diagnostics: z
        .array(z.object({ reason_code: z.string(), sample: z.string().optional() }))
        .optional(),
    })
    .optional(),
  contract_finding: contractFindingSchema.optional(),
  contract_findings: z.array(contractFindingSchema).min(1).max(maxContractFindings).optional(),
  contract_findings_omitted: z.number().int().positive().optional(),
  contract_findings_extensions_only: z.boolean().optional(),
});

const providerSummarySchema = z.object({
  provider_id: z.string(),
  signals: z.array(z.string()),
  attempt: z
    .object({
      outcome: z.enum(["accepted", "rejected", "not_configured"]),
      assembly_evidence_hash: z
        .string()
        .regex(/^[0-9a-f]{64}$/u)
        .optional(),
      sources: z.array(sourceAttemptSchema),
      validation_issue: z
        .object({
          code: z.string(),
          message: z.string(),
        })
        .optional(),
      pricing: z
        .object({
          outcome: z.enum(["accepted", "failed", "not_observed"]),
          failure_code: z.string().optional(),
          message: z.string().optional(),
        })
        .optional(),
    })
    .optional(),
});

const refreshSummarySchema = z.object({
  schema_version: z.literal(2),
  generated_at: z.string(),
  providers: z.array(providerSummarySchema),
});

type SourceAttempt = z.infer<typeof sourceAttemptSchema>;

export interface CatalogRepairCandidate {
  acquisition_issue?: AcquisitionIssue;
  limited_dependencies?: string[];
  unavailable_dependencies?: string[];
  provider_id: string;
  scope: "source" | "provider";
  subject_id: string;
  source_id?: string;
  source_url?: string;
  source_access?: SourceManifest["access"];
  extractor?: string;
  trigger:
    | "source_parse_failure"
    | "source_location_change"
    | "source_acquisition_failure"
    | "source_response_limit"
    | "source_contract_change"
    | "source_pricing_structure"
    | "provider_validation"
    | "pricing_validation"
    | "published_consumer_audit";
  /** All distinct triggers merged into this candidate when multiple obligations co-occur on the same subject. */
  triggers?: CatalogRepairCandidate["trigger"][];
  /** Individual dependency parse failures recorded alongside this source candidate. */
  dependency_parse_failures?: Array<{ dependency_id: string; message: string }>;
  /** Count of additional dependency failures omitted from the bounded 16-item summary. */
  dependency_failures_omitted?: number;
  /** Redaction-safe SHA-256 prefix of the unredacted failure error recorded at collection time. */
  error_fingerprint?: string;
  /** Content SHA-256 of the source body observed when the failure occurred. */
  source_hash?: string;
  message: string;
  diagnostics: z.infer<typeof diagnosticSchema>[];
  reconciliation_reasons?: Record<string, number>;
  repair_subjects_sha256?: string;
  pricing_obligations?: z.infer<typeof pricingObligationsSchema>;
}

export function repairEvidenceId(candidate: CatalogRepairCandidate): string | undefined {
  return (
    candidate.source_id ??
    (candidate.scope === "provider" &&
    candidate.source_hash !== undefined &&
    candidate.error_fingerprint !== undefined
      ? providerReplayId(candidate.provider_id)
      : undefined)
  );
}

function sourceIndex(): ReadonlyMap<string, ReadonlyMap<string, SourceManifest>> {
  return new Map(
    manifests.map(({ provider, sources }) => [
      provider.id,
      new Map(sources.map((source) => [source.id, source])),
    ]),
  );
}

function reviewedSource(
  sources: ReadonlyMap<string, ReadonlyMap<string, SourceManifest>>,
  providerId: string,
  sourceId: string,
): SourceManifest | undefined {
  return sources.get(providerId)?.get(sourceId);
}

function sourceCandidate(
  providerId: string,
  source: SourceManifest,
  attempt: SourceAttempt,
  trigger: CatalogRepairCandidate["trigger"],
  message: string,
): CatalogRepairCandidate {
  const evidenceHash =
    trigger === "source_parse_failure"
      ? (attempt.acquisition_evidence_hash ?? attempt.content_hash)
      : attempt.content_hash;
  return {
    provider_id: providerId,
    scope: "source",
    subject_id: source.id,
    source_id: source.id,
    source_url: source.url,
    source_access: source.access,
    extractor: source.extractor.kind,
    trigger,
    ...(attempt.error_fingerprint === undefined
      ? {}
      : { error_fingerprint: attempt.error_fingerprint }),
    ...(evidenceHash === undefined ? {} : { source_hash: evidenceHash }),
    message,
    ...(attempt.pricing_obligations && { pricing_obligations: attempt.pricing_obligations }),
    diagnostics: [
      ...contractFindings(attempt),
      ...(attempt.dependency_failures ?? []).flatMap((failure) => failure.contract_findings ?? []),
    ].flatMap((finding) =>
      finding.diagnostics.map((diagnostic) => ({
        ...diagnostic,
        ...(finding.disposition === "reject" ? { disposition: "reject" as const } : {}),
      })),
    ),
  };
}

function providerCandidate(
  providerId: string,
  trigger: "provider_validation" | "pricing_validation",
  message: string,
  proof?: { hash: string; code: string; detail: string },
): CatalogRepairCandidate {
  return {
    provider_id: providerId,
    scope: "provider",
    subject_id: trigger,
    trigger,
    message,
    diagnostics: [],
    ...(proof === undefined
      ? {}
      : {
          source_hash: proof.hash,
          error_fingerprint: assemblyFingerprint(proof.code, proof.detail),
        }),
  };
}

function mergeTriggers(
  existing: CatalogRepairCandidate,
  nextTrigger: CatalogRepairCandidate["trigger"],
): CatalogRepairCandidate["trigger"][] {
  return [...new Set([...(existing.triggers ?? [existing.trigger]), nextTrigger])];
}

// An incomplete accounting contract can be a consequence of a missing guide.
// Require positive ownership of every failed field before deferring its repair.
function unavailableInputs(source: SourceManifest, attempt: SourceAttempt) {
  if (
    !attempt.dependency_failures?.length ||
    attempt.dependency_failures_omitted ||
    attempt.contract_findings_omitted
  )
    return;
  const findings = contractFindings(attempt);
  if (
    !findings.length ||
    findings.some(
      (f) =>
        f.disposition === "reject" ||
        f.diagnostics.some((d) => d.kind !== "unknown_value") ||
        (f.diagnostic_count ?? f.diagnostics.length) !== f.diagnostics.length,
    )
  )
    return;
  const paths = new Set(findings.flatMap((f) => f.diagnostics.map((d) => d.path)));
  if (!paths.size) return;
  const covered = new Set<string>();
  const missing: string[] = [];
  for (const failure of attempt.dependency_failures) {
    if (failure.outcome !== "fetch_failed") continue;
    const doc = source.linkedDocuments?.documents?.find(
      (d) => failure.dependency_id === source.id + "/" + d.id,
    );
    if (!doc?.claimLocal || !doc.pricingInputKeys) continue;
    const owned = doc.pricingInputKeys
      .map((key) => "/pricing-inputs/" + key)
      .filter((path) => paths.has(path));
    if (owned.length) missing.push(failure.dependency_id);
    for (const path of owned) covered.add(path);
  }
  if (covered.size === paths.size) return missing.sort();
}

export function catalogRepairCandidates(input: unknown): CatalogRepairCandidate[] {
  const report = refreshSummarySchema.parse(input);
  const sources = sourceIndex();
  const candidates = new Map<string, CatalogRepairCandidate>();
  for (const provider of report.providers) {
    const attempt = provider.attempt;
    if (attempt === undefined) continue;
    const publicationFailed =
      attempt.outcome === "rejected" || attempt.pricing?.outcome === "failed";
    function acquisitionTrigger(failure: SourceAttempt | DependencyFailure) {
      if (responseLimitFailure(failure)) return;
      if (repeatedMissingSource(failure)) return "source_location_change";
      // A claim-local outage cannot explain a failed provider or pricing partition.
      if ("impact" in failure && failure.impact !== "bundle") return;
      const issue = acquisitionIssue(failure);
      const persistent =
        publicationFailed &&
        failure.outcome === "fetch_failed" &&
        (failure.consecutive_failures ?? 0) >= 3 &&
        (!failure.last_success_at ||
          Date.parse(report.generated_at) - Date.parse(failure.last_success_at) >= 86_400_000);
      if (!persistent && issue !== "pagination_limit") return;
      return issue === "location" ? "source_location_change" : "source_acquisition_failure";
    }
    for (const sourceAttempt of attempt.sources) {
      const source = reviewedSource(sources, provider.provider_id, sourceAttempt.source_id);
      if (source === undefined) continue;
      const dependencies = sourceAttempt.dependency_failures ?? [];
      const limited = [
        { id: source.id, failure: sourceAttempt },
        ...dependencies.map((failure) => ({ id: failure.dependency_id, failure })),
      ].filter(({ failure }) => responseLimitFailure(failure));
      if (source.access === "public" && limited.length > 0) {
        const value = sourceCandidate(
          provider.provider_id,
          source,
          sourceAttempt,
          "source_response_limit",
          limited
            .map(({ id, failure }) =>
              failure.response_byte_limit === undefined
                ? id
                : `${id} (${failure.message ?? `${failure.response_byte_limit} bytes`})`,
            )
            .join(", "),
        );
        if (limited.length === 1 && limited[0]?.id === source.id)
          value.acquisition_issue = "response_limit";
        else if (limited.every(({ id }) => id.startsWith(source.id + "/"))) {
          if (sourceAttempt.dependency_failures_omitted)
            value.message += " (incomplete dependency list)";
          else value.limited_dependencies = limited.map(({ id }) => id).sort();
        }
        candidates.set(`${value.provider_id}\0${value.subject_id}\0response_limit`, value);
      }
      const trigger =
        source.access === "public" && sourceAttempt.outcome === "fetch_failed"
          ? acquisitionTrigger(sourceAttempt)
          : undefined;
      if (trigger) {
        const value = sourceCandidate(
          provider.provider_id,
          source,
          sourceAttempt,
          trigger,
          sourceAttempt.message ?? "The reviewed source could not be acquired.",
        );
        const issue = acquisitionIssue(sourceAttempt);
        if (issue) value.acquisition_issue = issue;
        candidates.set(`${value.provider_id}\0${value.subject_id}`, value);
        continue;
      }
      const structural = dependencies.filter(({ outcome }) => outcome === "parse_failed");
      const unavailable: DependencyFailure[] = [];
      const additionalTriggers = new Set<CatalogRepairCandidate["trigger"]>();
      if (source.access === "public") {
        for (const failure of dependencies) {
          const reason = acquisitionTrigger(failure);
          if (!reason) continue;
          unavailable.push(failure);
          additionalTriggers.add(reason);
        }
      }
      const omittedDeps = sourceAttempt.dependency_failures_omitted ?? 0;
      if (omittedDeps) additionalTriggers.add("source_contract_change");
      const dependencyParseFailures = structural.map(({ dependency_id, message }) => ({
        dependency_id,
        message,
      }));
      const dependencySuffix =
        structural.length > 0 || unavailable.length > 0 || omittedDeps > 0
          ? `Dependency evidence requires investigation: ${[...structural, ...unavailable].map(({ dependency_id, message }) => `${dependency_id}: ${message}`).join("; ")}${omittedDeps > 0 ? "; additional failures omitted" : ""}`
          : undefined;
      if (sourceAttempt.outcome === "parse_failed") {
        const mergedTriggers: CatalogRepairCandidate["trigger"][] = [
          "source_parse_failure",
          ...additionalTriggers,
        ];
        const baseMessage =
          sourceAttempt.message ?? "The reviewed source no longer satisfies its parser contract.";
        const value: CatalogRepairCandidate = {
          ...sourceCandidate(
            provider.provider_id,
            source,
            sourceAttempt,
            "source_parse_failure",
            dependencySuffix === undefined ? baseMessage : `${baseMessage} ${dependencySuffix}`,
          ),
          ...(mergedTriggers.length > 1 ? { triggers: mergedTriggers } : {}),
          ...(dependencyParseFailures.length > 0
            ? { dependency_parse_failures: dependencyParseFailures }
            : {}),
          ...(omittedDeps > 0 ? { dependency_failures_omitted: omittedDeps } : {}),
        };
        candidates.set(`${value.provider_id}\0${value.subject_id}`, value);
        continue;
      }
      if (
        ["changed", "unchanged"].includes(sourceAttempt.outcome) &&
        dependencySuffix !== undefined
      ) {
        const acquisitionHash = sourceAttempt.acquisition_evidence_hash;
        const findings =
          acquisitionHash !== undefined && !additionalTriggers.size
            ? acquisitionDependencyFindings(structural)
            : undefined;
        const dependencyTriggers = [...additionalTriggers];
        if (structural.length)
          dependencyTriggers.unshift(
            findings === undefined ? "source_parse_failure" : "source_contract_change",
          );
        const base = sourceCandidate(
          provider.provider_id,
          source,
          sourceAttempt,
          dependencyTriggers[0] ?? "source_contract_change",
          findings === undefined
            ? dependencySuffix
            : `Captured acquisition diagnostics: ${structural.map(({ dependency_id, message }) => `${dependency_id}: ${message}`).join("; ")}`,
        );
        const value: CatalogRepairCandidate = {
          ...base,
          ...(dependencyTriggers.length > 1 ? { triggers: dependencyTriggers } : {}),
          ...(acquisitionHash !== undefined && findings !== undefined
            ? {
                source_hash: acquisitionHash,
                diagnostics: [
                  ...contractFindings(sourceAttempt).flatMap(({ disposition, diagnostics }) =>
                    diagnostics.map((diagnostic) => ({ ...diagnostic, disposition })),
                  ),
                  ...findings.diagnostics,
                ],
              }
            : dependencyParseFailures.length > 0
              ? { dependency_parse_failures: dependencyParseFailures }
              : {}),
          ...(omittedDeps > 0 ? { dependency_failures_omitted: omittedDeps } : {}),
        };
        candidates.set(`${value.provider_id}\0${value.subject_id}`, value);
        // The reconciliation branch below may add independent native price evidence.
      }
      const reconciliation = sourceAttempt.pricing_reconciliation;
      const missingContracts = Object.entries(reconciliation?.reason_counts ?? {}).filter(
        ([reason, count]) => count > 0 && repairableReconciliationReasons.has(reason),
      );
      if (["changed", "unchanged"].includes(sourceAttempt.outcome) && missingContracts.length > 0) {
        const details =
          reconciliation?.diagnostics
            ?.filter(({ reason_code }) => repairableReconciliationReasons.has(reason_code))
            .flatMap(({ sample }) => (sample === undefined ? [] : [sample])) ?? [];
        const missingReasonMap = Object.fromEntries(missingContracts);
        const missingInputs =
          missingContracts.length === 1 &&
          missingReasonMap.pricing_input_contract_partial &&
          !dependencySuffix &&
          !sourceAttempt.pricing_obligations
            ? unavailableInputs(source, sourceAttempt)
            : undefined;
        const value: CatalogRepairCandidate = {
          ...sourceCandidate(
            provider.provider_id,
            source,
            sourceAttempt,
            "source_pricing_structure",
            `Missing reviewed source contracts: ${missingContracts.map(([reason, count]) => `${reason}: ${count}`).join(", ")}.${details.length === 0 ? "" : ` ${details.join("; ")}`}`,
          ),
          reconciliation_reasons: missingReasonMap,
          ...(missingInputs && { unavailable_dependencies: missingInputs }),
          ...(reconciliation?.repair_subjects_sha256 && {
            repair_subjects_sha256: reconciliation.repair_subjects_sha256,
          }),
        };
        upsertCandidate(candidates, value, value.message, {
          reconciliation_reasons: (existing) => ({
            ...existing.reconciliation_reasons,
            ...missingReasonMap,
          }),
        });
        continue;
      }
      const findings = contractFindings(sourceAttempt);
      const consumedContractDrift = findings.some(isContractDrift);
      const incompleteFindings =
        sourceAttempt.contract_findings_extensions_only !== true &&
        ((sourceAttempt.contract_findings_omitted ?? 0) > 0 ||
          findings.some(
            ({ diagnostic_count, diagnostics }) =>
              (diagnostic_count ?? diagnostics.length) > diagnostics.length,
          ));
      if (
        ["changed", "unchanged"].includes(sourceAttempt.outcome) &&
        (consumedContractDrift || incompleteFindings)
      ) {
        const value = sourceCandidate(
          provider.provider_id,
          source,
          sourceAttempt,
          "source_contract_change",
          sourceAttempt.message ??
            "The source contains unresolved contract evidence; investigate before deciding whether a code repair is needed.",
        );
        upsertCandidate(candidates, value, value.message);
      }
    }

    if (attempt.outcome === "rejected" && attempt.validation_issue !== undefined) {
      const changedSources =
        attempt.assembly_evidence_hash !== undefined
          ? []
          : attempt.sources.filter(
              ({ outcome, content_changed }) => outcome === "changed" && content_changed === true,
            );
      for (const sourceAttempt of changedSources) {
        const source = reviewedSource(sources, provider.provider_id, sourceAttempt.source_id);
        if (source === undefined) continue;
        const issueMessage = `${attempt.validation_issue.code}: ${attempt.validation_issue.message}`;
        const value = sourceCandidate(
          provider.provider_id,
          source,
          sourceAttempt,
          "provider_validation",
          issueMessage,
        );
        upsertCandidate(candidates, value, `Provider validation: ${issueMessage}`);
      }
      if (
        changedSources.length === 0 &&
        (attempt.sources.some(({ outcome }) => ["changed", "unchanged"].includes(outcome)) ||
          !attempt.sources.some(({ outcome }) =>
            ["fetch_failed", "skipped_not_configured"].includes(outcome),
          ))
      ) {
        const value = providerCandidate(
          provider.provider_id,
          "provider_validation",
          `${attempt.validation_issue.code}: ${attempt.validation_issue.message}`,
          attempt.assembly_evidence_hash === undefined
            ? undefined
            : {
                hash: attempt.assembly_evidence_hash,
                code: attempt.validation_issue.code,
                detail: attempt.validation_issue.message,
              },
        );
        candidates.set(`${value.provider_id}\0${value.subject_id}`, value);
      }
    }

    // Keep a separate assembly finding unless the scoped replay covers the same failure.
    const retail = candidates.get(provider.provider_id + "\0" + azureRetailSourceId);
    if (
      attempt.pricing?.outcome === "failed" &&
      attempt.pricing.failure_code !== "source_unavailable" &&
      !(
        retail?.source_hash &&
        retail.pricing_obligations?.retail.length &&
        retail.message === attempt.pricing.message
      )
    ) {
      const value = providerCandidate(
        provider.provider_id,
        "pricing_validation",
        attempt.pricing.message ??
          `${attempt.pricing.failure_code ?? "pricing_failed"}: pricing publication failed`,
        attempt.assembly_evidence_hash !== undefined &&
          attempt.pricing.failure_code === "pricing_validation_failed" &&
          attempt.pricing.message !== undefined
          ? {
              hash: attempt.assembly_evidence_hash,
              code: attempt.pricing.failure_code,
              detail: attempt.pricing.message,
            }
          : undefined,
      );
      candidates.set(`${value.provider_id}\0${value.subject_id}`, value);
    }
  }
  return [...candidates.values()].sort((left, right) =>
    `${left.provider_id}\0${left.subject_id}`.localeCompare(
      `${right.provider_id}\0${right.subject_id}`,
    ),
  );
}

function upsertCandidate(
  candidates: Map<string, CatalogRepairCandidate>,
  value: CatalogRepairCandidate,
  mergedSuffix: string,
  extra?: {
    reconciliation_reasons?: (existing: CatalogRepairCandidate) => Record<string, number>;
  },
): void {
  const key = `${value.provider_id}\0${value.subject_id}`;
  const existing = candidates.get(key);
  if (existing === undefined) {
    candidates.set(key, value);
    return;
  }
  candidates.set(key, {
    ...existing,
    triggers: mergeTriggers(existing, value.trigger),
    message: `${existing.message} ${mergedSuffix}`,
    ...(value.repair_subjects_sha256 && { repair_subjects_sha256: value.repair_subjects_sha256 }),
    ...(extra?.reconciliation_reasons === undefined
      ? {}
      : { reconciliation_reasons: extra.reconciliation_reasons(existing) }),
  });
}

function repeatedMissingSource(
  attempt: Pick<SourceAttempt, "outcome" | "http_status" | "consecutive_failures" | "message">,
): boolean {
  if (attempt.outcome !== "fetch_failed" || (attempt.consecutive_failures ?? 0) < 2) return false;
  return attempt.http_status === undefined
    ? /^HTTP (?:404|410)$/.test(attempt.message ?? "")
    : attempt.http_status === 404 || attempt.http_status === 410;
}

function responseLimitFailure(
  failure: Pick<SourceAttempt, "outcome" | "response_byte_limit" | "message">,
): boolean {
  // Older refresh archives only recorded the collector's fixed curl overflow diagnostic.
  return (
    failure.outcome === "fetch_failed" &&
    (failure.response_byte_limit !== undefined ||
      failure.message ===
        "Transient transport failure (curl ERR_CHILD_PROCESS_STDIO_MAXBUFFER: response exceeded byte limit)")
  );
}
