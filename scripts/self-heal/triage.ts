import { readdir, readFile, writeFile } from "node:fs/promises";
import { dirname, join, posix, relative, resolve, sep } from "node:path";
import { fileURLToPath } from "node:url";
import { gzipSync } from "node:zlib";
import { readRepairReceipt } from "../../src/catalog/repair-receipt.ts";
import { z } from "zod";
import {
  catalogRepairCandidates,
  repairEvidenceId,
  type CatalogRepairCandidate,
} from "../../src/catalog/catalog-repair.ts";
import { manifests } from "../../src/catalog/manifests.ts";
import { azureRetailSourceId } from "../../src/catalog/azure-retail-publication.ts";
import { sha256, stableCompactJson } from "../../src/catalog/io.ts";
import { providerModelSchema } from "../../src/catalog/schema.ts";
import {
  continuationIdentity,
  activeAttempt,
  canReproduce,
  repairInputs,
  mayBeRedactedOrTruncatedMessage,
  primaryCandidateMessage,
  supersededObservation,
} from "./incident-identity.ts";
export { mayBeRedactedOrTruncatedMessage, primaryCandidateMessage } from "./incident-identity.ts";
import {
  parseReplayContext,
  verifiedCatalogEvidence,
  verifiedProviderEvidence,
} from "../replay-catalog-evidence.ts";
import { providerReplayId } from "../../src/catalog/transport/provider-replay.ts";
import {
  defaultBudgetLimits,
  evaluateBudget,
  findRecentIncompleteRepairRun,
  interruptedProposal,
  pendingReservation,
  parseBudgetLimitsFromEnv,
  readBudgetLedger,
  type BudgetLedger,
  type BudgetLimits,
} from "./budget.ts";
import { parseCliFlag, runGit } from "./runtime.ts";
import type { incidentLedger } from "./incidents.ts";
import { auditCase, consumerFingerprint, reproducedAudit } from "../publication-audits.ts";

/**
 * Only source-level parse/contract/pricing-structure triggers can be verified offline via
 * single-source `replay-catalog-evidence.ts`. Provider assembly/validation (`provider_validation`,
 * `pricing_validation`) and dead-URL/404 location changes (`source_location_change`) cannot be
 * verified by replaying an existing source body alone.
 */
export const REPLAY_VERIFIABLE_TRIGGERS: ReadonlySet<string> = new Set([
  "source_parse_failure",
  "source_pricing_structure",
  "source_contract_change",
]);

/**
 * Public extractors whose live parse reads authenticated `inventoryModels` (which cannot
 * enter public repair artifacts). Offline replay without those inputs would diverge from
 * live collection, so self-heal treats them as non-replayable (`missing_evidence`).
 */
/** Public extractors whose parser requires paired `catalogModels` context for faithful replay. */
const CATALOG_CONTEXT_REQUIRED_EXTRACTORS: ReadonlySet<string> = new Set([
  "anthropic-model-cards",
  "azure-claude-pricing",
  "azure-portal-catalog",
  "azure-public-pricing",
  "azure-retail-prices",
  "cohere-pricing",
  "gemini-pricing",
  "nvidia-nim-cards",
  "openai-changelog",
  "openai-data-residency",
  "openai-deprecations",
  "openai-model-pricing",
  "openai-pricing",
  "together-cards",
  "together-releases",
  "vertex-pricing",
]);

const sourceById = new Map(
  manifests.flatMap(({ sources }) => sources.map((source) => [source.id, source] as const)),
);
const providerIdBySourceId = new Map(
  manifests.flatMap(({ provider, sources }) =>
    sources.map((source) => [source.id, provider.id] as const),
  ),
);
const providerOwnedSources = new Map(
  manifests.map(({ provider, sources }) => [
    provider.id,
    new Set([...sources.map(({ id }) => id), providerReplayId(provider.id)]),
  ]),
);

export function replayContextRequirementError(
  sourceId: string,
  entry: BoundEvidenceFile | undefined,
): string | undefined {
  const source = sourceById.get(sourceId);
  if (source === undefined) return undefined;
  if (
    source.extractor.kind === "mistral-pricing" &&
    (entry?.context_relative_path === undefined || entry.context_kind !== "catalog_inventory")
  ) {
    return `${sourceId} requires the public projection of authenticated inventory context`;
  }
  if (source.extractor.kind === "azure-retail-prices") {
    if (entry?.context_relative_path === undefined || entry.context_kind !== "azure_retail") {
      return `${sourceId} requires structured replay context (catalog_models, previous_catalog_models, previous_retail_meters)`;
    }
    return undefined;
  }
  if (
    CATALOG_CONTEXT_REQUIRED_EXTRACTORS.has(source.extractor.kind) &&
    entry?.context_relative_path === undefined
  ) {
    return `${sourceId} requires paired public catalog context file for faithful replay`;
  }
  return undefined;
}

export function filterEvidenceForTargetCandidates(
  candidates: readonly CatalogRepairCandidate[],
  evidenceFiles: readonly BoundEvidenceFile[],
  ownedSources?: ReadonlySet<string>,
): BoundEvidenceFile[] {
  const candidateSourceIds = new Set(
    candidates.map(repairEvidenceId).filter((id): id is string => id !== undefined),
  );
  // Provider-level assembly/validation failures (no source_id) must NEVER borrow unrelated
  // same-provider source evidence for source-only replay.
  if (candidateSourceIds.size === 0) return [];
  const expectedHashesBySource = new Map<string, Set<string>>();
  for (const candidate of candidates) {
    const id = repairEvidenceId(candidate);
    if (id === undefined || candidate.source_hash === undefined) continue;
    const set = expectedHashesBySource.get(id) ?? new Set<string>();
    set.add(candidate.source_hash);
    expectedHashesBySource.set(id, set);
  }
  return evidenceFiles.filter((entry) => {
    if (ownedSources !== undefined && !ownedSources.has(entry.source_id)) return false;
    if (!candidateSourceIds.has(entry.source_id)) return false;
    const expectedHashes = expectedHashesBySource.get(entry.source_id);
    if (expectedHashes !== undefined && !expectedHashes.has(entry.source_hash)) return false;
    return true;
  });
}

const GENERIC_PARSE_FAILURE_MESSAGES = new Set([
  "the reviewed source no longer satisfies its parser contract",
  "the source contains unresolved contract evidence; investigate before deciding whether a code repair is needed",
]);

export function isGenericParseFailureMessage(normalizedMessage: string): boolean {
  return GENERIC_PARSE_FAILURE_MESSAGES.has(normalizedMessage.toLowerCase());
}

export function hasOmittedDependencyFailure(candidate: CatalogRepairCandidate): boolean {
  return (
    (candidate.dependency_failures_omitted ?? 0) > 0 ||
    candidate.message.includes("additional failures omitted")
  );
}

export interface TargetReplayReadiness {
  readonly targetSourceIds: string[];
  readonly hasUnboundProviderCandidate: boolean;
  readonly unsupportedTriggers: string[];
  readonly evidenceBySource: Map<string, BoundEvidenceFile>;
  readonly missingSourceIds: string[];
  readonly contextErrors: string[];
  readonly evidenceCount: number;
}

export function inspectTargetReplayReadiness(
  candidates: readonly CatalogRepairCandidate[],
  evidenceFiles: readonly BoundEvidenceFile[],
): TargetReplayReadiness {
  const targetSourceIds = [
    ...new Set(candidates.map(repairEvidenceId).filter((id): id is string => id !== undefined)),
  ];
  const hasUnboundProviderCandidate = candidates.some(
    (c) => c.scope === "provider" && repairEvidenceId(c) === undefined,
  );
  const unsupportedTriggers = nonReplayVerifiableTriggers(candidates);
  const evidenceBySource = new Map(evidenceFiles.map((e) => [e.source_id, e]));
  const missingSourceIds = targetSourceIds.filter((id) => !evidenceBySource.has(id));
  const contextErrors = targetSourceIds
    .map((id) => replayContextRequirementError(id, evidenceBySource.get(id)))
    .filter((msg): msg is string => msg !== undefined);
  for (const { diagnostics, pricing_obligations: proof } of candidates) {
    if (
      diagnostics.some((d) => d.path === "/pricing/accepted_retail_scopes") &&
      (!proof?.retail.length || !evidenceBySource.get("azure-retail-prices")?.retail_baseline)
    )
      contextErrors.push(
        "The accepted Retail pricing observations must accompany the public source",
      );
    if (diagnostics.some((d) => d.path === "/pricing/explicit_duration") && !proof?.duration.length)
      contextErrors.push("Missing scoped duration prices");
    if (diagnostics.some((d) => d.path === "/pricing/web_requests") && !proof?.web_requests)
      contextErrors.push("Missing standalone web request pricing evidence");
  }
  return {
    targetSourceIds,
    hasUnboundProviderCandidate,
    unsupportedTriggers,
    evidenceBySource,
    missingSourceIds,
    contextErrors,
    evidenceCount: evidenceFiles.length,
  };
}

export function nonReplayVerifiableTriggers(
  candidates: readonly CatalogRepairCandidate[],
): string[] {
  const unsupported: string[] = [];
  for (const candidate of candidates) {
    const subject = candidate.source_id ?? candidate.subject_id;
    const allTriggers = candidate.triggers ?? [candidate.trigger];
    for (const trigger of allTriggers) {
      const assembly =
        candidate.scope === "provider" &&
        repairEvidenceId(candidate) !== undefined &&
        (trigger === "provider_validation" ||
          trigger === "pricing_validation" ||
          trigger === "published_consumer_audit");
      if (!assembly && !REPLAY_VERIFIABLE_TRIGGERS.has(trigger)) {
        unsupported.push(
          `${trigger}(${trigger === "source_response_limit" ? candidate.message : subject})`,
        );
      }
    }
    if (hasOmittedDependencyFailure(candidate)) {
      unsupported.push(`omitted_dependency_failures(${subject})`);
    }
    const depParseCount = candidate.dependency_parse_failures?.length ?? 0;
    // Transport-layer dependency parse failures (e.g. Ollama `/index` substituted with `{}`)
    // do not preserve the raw failed dependency body in the assembled source bundle, so single-source
    // replay cannot faithfully reproduce them.
    if (
      depParseCount > 0 ||
      (allTriggers.includes("source_parse_failure") &&
        candidate.message.includes("Dependency evidence requires investigation:"))
    ) {
      unsupported.push(`dependency_parse_failure(${subject})`);
    }
    // Reject source_parse_failure targets whose failure message is generic/unidentifiable OR
    // redacted/truncated without an error_fingerprint or source_hash binding — verify will
    // deterministically reject them, so triage & generate must never spend paid calls on them.
    if (allTriggers.includes("source_parse_failure")) {
      const primary = primaryCandidateMessage(candidate.message);
      const trimmed = primary.trim().replace(/\s+/g, " ").replace(/\.+$/, "");
      if (trimmed.length === 0 || isGenericParseFailureMessage(trimmed)) {
        unsupported.push(`unidentifiable_parse_failure(${subject})`);
      } else if (
        mayBeRedactedOrTruncatedMessage(primary) &&
        candidate.error_fingerprint === undefined &&
        candidate.source_hash === undefined
      ) {
        unsupported.push(`unbound_redacted_parse_failure(${subject})`);
      }
    }
  }
  return [...new Set(unsupported)];
}

const upstreamEvidenceManifestSchema = z.object({
  version: z.literal(1),
  report_attempt: z.number().int().positive(),
  shards: z.array(
    z.object({
      shard: z.string().min(1),
      attempt: z.number().int().positive(),
      artifact_id: z.string(),
      artifact_name: z.string(),
    }),
  ),
});

/**
 * Select the exact upstream Refresh report artifact and its matching public evidence shards
 * from a `gh api --paginate --slurp` response. When `manifest` (bundled by `assemble`) is present,
 * verifies report attempt, shard identity, shard attempt <= report attempt, and exact GitHub
 * artifact ID + name linkage before returning ONLY the consumed shards; otherwise fallback shards
 * are strictly capped at `attempt <= selectedReport.attempt`.
 */
export function selectUpstreamRefreshArtifacts(
  slurpedPages: unknown,
  runId: string,
  maxAttempt: number,
  manifest?: unknown,
): {
  report: string;
  report_attempt: number | null;
  reports: Array<{ name: string; attempt: number }>;
  shards: string[];
} {
  const pages = Array.isArray(slurpedPages) ? slurpedPages : [slurpedPages];
  const artifacts: Array<{ id?: string; name: string }> = [];
  for (const page of pages) {
    if (typeof page !== "object" || page === null || !("artifacts" in page)) continue;
    const list = (page as { artifacts?: unknown }).artifacts;
    if (!Array.isArray(list)) continue;
    for (const item of list) {
      if (
        typeof item === "object" &&
        item !== null &&
        "name" in item &&
        typeof item.name === "string"
      ) {
        if ("expired" in item && item.expired === true) continue;
        const rawId = "id" in item ? item.id : undefined;
        const id =
          typeof rawId === "number" && Number.isFinite(rawId)
            ? String(rawId)
            : typeof rawId === "string" && rawId.trim().length > 0
              ? rawId.trim()
              : undefined;
        artifacts.push({ ...(id === undefined ? {} : { id }), name: item.name });
      }
    }
  }

  const reportRe = new RegExp(`^catalog-refresh-${runId}-attempt-(\\d+)$`);
  const reportsByAttempt = new Map<number, { attempt: number; name: string }>();
  for (const artifact of artifacts) {
    const match = artifact.name.match(reportRe);
    if (match?.[1] === undefined) continue;
    const attempt = Number(match[1]);
    if (attempt <= maxAttempt && !reportsByAttempt.has(attempt)) {
      reportsByAttempt.set(attempt, { attempt, name: artifact.name });
    }
  }
  const reports = [...reportsByAttempt.values()].sort((a, b) => b.attempt - a.attempt);
  const bestReport = reports[0];
  if (bestReport === undefined) {
    return { report: "", report_attempt: null, reports: [], shards: [] };
  }

  if (manifest !== undefined) {
    const parsed = upstreamEvidenceManifestSchema.parse(manifest);
    if (parsed.report_attempt !== bestReport.attempt) {
      throw new Error(
        `Evidence manifest report_attempt (${parsed.report_attempt}) does not match selected report attempt (${bestReport.attempt})`,
      );
    }
    const seenShards = new Set<string>();
    const selectedShards: string[] = [];
    for (const receipt of parsed.shards) {
      if (seenShards.has(receipt.shard)) {
        throw new Error(`Evidence manifest contains duplicate shard receipt for ${receipt.shard}`);
      }
      seenShards.add(receipt.shard);
      if (receipt.attempt > bestReport.attempt) {
        throw new Error(
          `Evidence manifest shard ${receipt.shard} attempt (${receipt.attempt}) exceeds selected report attempt (${bestReport.attempt})`,
        );
      }
      const trimmedName = receipt.artifact_name.trim();
      const trimmedId = receipt.artifact_id.trim();
      if (trimmedName.length === 0 && trimmedId.length === 0) {
        continue;
      }
      if (trimmedName.length === 0 || trimmedId.length === 0) {
        throw new Error(
          `Evidence manifest shard ${receipt.shard} must specify both artifact_id and artifact_name or neither`,
        );
      }
      const expectedName = `catalog-public-evidence-${runId}-attempt-${receipt.attempt}-${receipt.shard}`;
      if (trimmedName !== expectedName) {
        throw new Error(
          `Evidence manifest shard ${receipt.shard} artifact_name (${trimmedName}) does not match expected ${expectedName}`,
        );
      }
      const matched = artifacts.find(
        (artifact) => artifact.name === trimmedName && artifact.id === trimmedId,
      );
      if (matched === undefined) {
        throw new Error(
          `Evidence manifest shard ${receipt.shard} artifact ${trimmedName} (id=${trimmedId}) does not match any non-expired GitHub API artifact`,
        );
      }
      selectedShards.push(matched.name);
    }
    return {
      report: bestReport.name,
      report_attempt: bestReport.attempt,
      reports,
      shards: [...new Set(selectedShards)].sort(),
    };
  }

  // Fallback for legacy reports without refresh-evidence-manifest.json:
  // strictly cap shard attempts at `bestReport.attempt` (never pair attempt-1 report with attempt-2 shards).
  const shardRe = new RegExp(`^catalog-public-evidence-${runId}-attempt-(\\d+)-(.+)$`);
  const bestShards = new Map<string, { attempt: number; name: string }>();
  for (const artifact of artifacts) {
    const match = artifact.name.match(shardRe);
    if (match?.[1] === undefined || match[2] === undefined) continue;
    const attempt = Number(match[1]);
    const shardKey = match[2];
    const prev = bestShards.get(shardKey);
    if (attempt <= bestReport.attempt && (prev === undefined || attempt > prev.attempt)) {
      bestShards.set(shardKey, { attempt, name: artifact.name });
    }
  }
  return {
    report: bestReport.name,
    report_attempt: bestReport.attempt,
    reports,
    shards: [...bestShards.values()].map((s) => s.name).sort(),
  };
}

const quarantineSchema = z.array(
  z.object({
    provider_id: z.string().min(1),
    checked_at: z.string().min(1),
    reason: z.string().min(1),
  }),
);

export const boundEvidenceFileSchema = z.strictObject({
  source_id: z.string().min(1),
  acquisition: z.literal(true).optional(),
  /** Portable POSIX relative path inside the evidence directory (survives cross-job artifact moves). */
  relative_path: z.string().min(1),
  source_hash: z.string().regex(/^[0-9a-f]{64}$/),
  sha256: z.string().regex(/^[0-9a-f]{64}$/),
  context_relative_path: z.string().min(1).optional(),
  context_sha256: z
    .string()
    .regex(/^[0-9a-f]{64}$/)
    .optional(),
  context_kind: z.enum(["catalog_models", "azure_retail", "catalog_inventory"]).optional(),
  retail_baseline: z.literal(true).optional(),
  absent_retail_scopes: z
    .string()
    .regex(/^[0-9a-f]{64}$/)
    .optional(),
});

export type BoundEvidenceFile = z.infer<typeof boundEvidenceFileSchema>;

export interface SelfHealTarget {
  required_feedback?: string;
  reproduce_run?: string;
  retry_only?: true;
  provider_id: string;
  source_id?: string;
  quarantined: boolean;
  quarantine_reason?: string;
  trigger_run_id?: string;
  trigger_run_attempt?: number;
  incident_fingerprint?: string;
  candidates: CatalogRepairCandidate[];
  evidence_files: BoundEvidenceFile[];
}

export interface SkippedProvider {
  provider_id: string;
  source_id?: string;
  reason:
    | "budget_exhausted"
    | "queued"
    | "superseded"
    | "recent_incomplete_repair"
    | "missing_evidence"
    | "acquisition_limit"
    | "acquisition_failure"
    | "rate_limit"
    | "access"
    | "transport"
    | "discovery_review";
  evidence_files?: BoundEvidenceFile[];
  candidates?: CatalogRepairCandidate[];
  detail?: string;
}

export interface TriageResult {
  status: "idle" | "actionable";
  idle_reason?: "no_candidates" | "all_deferred" | "budget_exhausted" | "missing_evidence";
  budget_reasons?: string[];
  target?: SelfHealTarget;
  total_candidates: number;
  skipped_providers: SkippedProvider[];
}

const triggerPriority: Readonly<Record<string, number>> = {
  published_consumer_audit: 0,
  provider_validation: 0,
  source_parse_failure: 1,
  source_contract_change: 2,
  pricing_validation: 3,
  source_location_change: 4,
  source_acquisition_failure: 4,
  source_response_limit: 4,
  source_pricing_structure: 5,
};

function candidatePriority(candidate: CatalogRepairCandidate): number {
  return triggerPriority[candidate.trigger] ?? 10;
}

function acquisitionDeferral(
  issue: CatalogRepairCandidate["acquisition_issue"],
): Pick<SkippedProvider, "reason" | "detail"> {
  switch (issue) {
    case "pagination_limit":
      return {
        reason: "acquisition_limit",
        detail:
          "Pagination reached its safety bound. Check the continuation and complete capture before accepting the source.",
      };
    case "rate_limit":
      return {
        reason: issue,
        detail: "Respect provider cooldown and retry on the next scheduled collection.",
      };
    case "access":
      return {
        reason: issue,
        detail:
          "Verify source access and permissions before retrying. Keep credentials out of repair inputs.",
      };
    case "transport":
      return {
        reason: issue,
        detail:
          "Check the next bounded network attempt and verify the deployed source after recovery.",
      };
    default:
      return {
        reason: "acquisition_failure",
        detail: "Inspect the failed acquisition and require a complete fresh capture.",
      };
  }
}

function normalizeRefreshTelemetry(input: unknown): unknown {
  if (typeof input !== "object" || input === null || Array.isArray(input)) return input;
  if ("schema_version" in input) return input;
  return { schema_version: 2, ...input };
}

/**
 * Select one independently replayable source. Keep a source's obligations together while
 * reporting unsupported provider-wide and sibling-source failures as separate candidates.
 */
export function selectSelfHealTarget(
  refreshTelemetry: unknown,
  quarantineInput: unknown,
  options: {
    providerFilter?: string;
    evidenceFiles?: readonly BoundEvidenceFile[];
    requireSourceEvidence?: boolean;
    probePublicEvidence?: boolean;
    nowMs?: number;
    budgetLedger?: BudgetLedger;
    budgetLimits?: BudgetLimits;
    repairRevision?: string;
    unavailableRetries?: ReadonlySet<string>;
    history?: z.infer<typeof incidentLedger>["attempts"];
    incidents?: z.infer<typeof incidentLedger>["incidents"];
    reproducedAudits?: readonly z.infer<typeof reproducedAudit>[];
    triggerRunId?: string;
    triggerRunAttempt?: number;
  } = {},
): TriageResult {
  const nowMs = options.nowMs ?? Date.now();
  const { generated_at } = z.object({ generated_at: z.string() }).parse(refreshTelemetry);

  const candidates = catalogRepairCandidates(normalizeRefreshTelemetry(refreshTelemetry));
  const quarantined = new Map(
    quarantineSchema.parse(quarantineInput).map((entry) => [entry.provider_id, entry.reason]),
  );

  const byTarget = new Map<string, [CatalogRepairCandidate, ...CatalogRepairCandidate[]]>();
  function addCandidate(candidate: CatalogRepairCandidate): void {
    if (options.providerFilter !== undefined && candidate.provider_id !== options.providerFilter) {
      return;
    }
    const key = JSON.stringify([
      candidate.provider_id,
      repairEvidenceId(candidate),
      candidate.scope === "provider" ? candidate.source_hash : undefined,
    ]);
    const group = byTarget.get(key);
    if (group === undefined) byTarget.set(key, [candidate]);
    else group.push(candidate);
  }
  candidates.forEach(addCandidate);
  for (const audit of options.reproducedAudits ?? []) {
    addCandidate({
      provider_id: auditCase(audit.kind).provider,
      scope: "provider",
      subject_id: audit.kind,
      trigger: "published_consumer_audit",
      message: "Published consumer mismatch: " + audit.failed.join(", "),
      diagnostics: audit.failed.map((path) => ({
        kind: "consumer_mismatch",
        path,
        affected_items: 1,
      })),
      source_hash: audit.source_hash,
      error_fingerprint: consumerFingerprint(audit),
    });
  }
  for (const [providerId, reason] of quarantined) {
    if (
      !candidates.some(
        (c) => c.provider_id === providerId && c.subject_id === "provider_quarantined",
      )
    ) {
      addCandidate({
        provider_id: providerId,
        scope: "provider",
        subject_id: "provider_quarantined",
        trigger: "provider_validation",
        message: reason,
        diagnostics: [],
      });
    }
  }

  if (byTarget.size === 0) {
    return {
      status: "idle",
      idle_reason: "no_candidates",
      total_candidates: 0,
      skipped_providers: [],
    };
  }

  const ranked = [...byTarget.values()]
    .map((findings) => ({
      providerId: findings[0].provider_id,
      sourceId: findings[0].source_id,
      quarantineRank: quarantined.has(findings[0].provider_id) ? 0 : 1,
      priority: Math.min(...findings.map(candidatePriority)),
      evidenceFiles: filterEvidenceForTargetCandidates(
        findings,
        options.evidenceFiles ?? [],
        providerOwnedSources.get(findings[0].provider_id) ?? new Set<string>(),
      ),
      findings,
    }))
    .sort(
      (left, right) =>
        left.quarantineRank - right.quarantineRank ||
        left.priority - right.priority ||
        left.providerId.localeCompare(right.providerId) ||
        (left.sourceId ?? "").localeCompare(right.sourceId ?? ""),
    );

  const skipped: SkippedProvider[] = [];
  const eligible = ranked.filter(({ providerId, sourceId, findings, evidenceFiles }) => {
    if (!sourceId) return true;
    // The linked-document count is checked before any discovered card is fetched.
    // An extractor-only change cannot recover those responses from this capture.
    const review = findings.some(
      (candidate) =>
        candidate.trigger === "source_parse_failure" &&
        primaryCandidateMessage(candidate.message).startsWith(
          "Linked documents contract mismatch: count_outside_bounds at / (",
        ) &&
        candidate.diagnostics.some((d) => d.kind === "count_outside_bounds" && d.path === "/") &&
        evidenceFiles.some(
          (file) => file.acquisition && file.source_hash === candidate.source_hash,
        ),
    );
    if (!review) return true;
    skipped.push({
      provider_id: providerId,
      source_id: sourceId,
      reason: "discovery_review",
      detail:
        "Review the index and discovery policy, then capture current provider inputs and verify assembly and pricing.",
      candidates: findings,
      evidence_files: evidenceFiles,
    });
    return false;
  });
  const budget =
    options.budgetLedger === undefined
      ? undefined
      : evaluateBudget(options.budgetLedger, {
          nowMs,
          ...(options.budgetLimits === undefined ? {} : { limits: options.budgetLimits }),
        });
  const ready: { target: SelfHealTarget; lastRetry?: number }[] = [];
  for (const { providerId, sourceId, findings: targetCandidates, evidenceFiles } of eligible) {
    const scope = {
      provider_id: providerId,
      ...(sourceId === undefined ? {} : { source_id: sourceId }),
      candidates: targetCandidates,
      evidence_files: evidenceFiles,
    };
    const identity = continuationIdentity(scope);
    const prior = options.incidents?.[identity];
    // A queued refresh may predate a repair on the checkout, even when an extractor
    // version bump gives it a new paid-attempt key. Live consumer checks have their own clock.
    if (sourceId && prior && supersededObservation(prior, generated_at)) {
      skipped.push({
        ...scope,
        reason: "superseded",
        detail: "A newer observation, publication or recovery supersedes this report.",
      });
      continue;
    }
    const [candidate] = targetCandidates;
    if (
      candidate?.unavailable_dependencies &&
      targetCandidates.length === 1 &&
      !candidate.triggers
    ) {
      skipped.push({
        ...scope,
        reason: "acquisition_failure",
        detail:
          "Recapture the missing usage evidence before repairing input mappings: " +
          candidate.unavailable_dependencies.join(", "),
      });
      continue;
    }
    const retail = candidate?.pricing_obligations?.retail;
    if (
      sourceId === azureRetailSourceId &&
      targetCandidates.length === 1 &&
      candidate?.trigger === "source_contract_change" &&
      candidate.diagnostics.every((d) => d.path === "/pricing/accepted_retail_scopes") &&
      retail?.length &&
      evidenceFiles.some(
        (file) =>
          file.source_id === sourceId &&
          file.source_hash === candidate.source_hash &&
          file.absent_retail_scopes === sha256(stableCompactJson(retail)),
      )
    ) {
      skipped.push({
        ...scope,
        reason: "acquisition_failure",
        detail: `All ${retail.length} affected Retail meters are absent from the captured response. Recapture and verify their published prices.`,
      });
      continue;
    }
    // A failed acquisition has no complete body to replay. Its next independent
    // observation is the next bounded fetch, not a paid parser change.
    const failure = targetCandidates.find((c) =>
      (c.triggers ?? [c.trigger]).includes("source_acquisition_failure"),
    );
    if (failure) {
      skipped.push({ ...scope, ...acquisitionDeferral(failure.acquisition_issue) });
      continue;
    }
    if (options.requireSourceEvidence === true || options.probePublicEvidence === true) {
      const readiness = inspectTargetReplayReadiness(targetCandidates, evidenceFiles);
      if (readiness.hasUnboundProviderCandidate || readiness.unsupportedTriggers.length > 0) {
        skipped.push({
          ...scope,
          reason: targetCandidates.some(({ trigger }) => trigger === "source_response_limit")
            ? "acquisition_limit"
            : "missing_evidence",
          detail:
            readiness.unsupportedTriggers.length > 0
              ? `Trigger(s) cannot be verified via single-source offline replay: ${readiness.unsupportedTriggers.join(", ")}`
              : "Provider-level assembly or quarantine failure has no reproducible provider verification target",
        });
        continue;
      }
      if (options.probePublicEvidence === true && options.requireSourceEvidence !== true) {
        if (targetCandidates.some(({ source_access }) => source_access !== "public")) {
          skipped.push({
            ...scope,
            reason: "missing_evidence",
            detail: "Source has no public replay evidence",
          });
          continue;
        }
      } else if (
        readiness.missingSourceIds.length > 0 ||
        readiness.evidenceCount === 0 ||
        readiness.contextErrors.length > 0
      ) {
        skipped.push({
          ...scope,
          reason: "missing_evidence",
          detail:
            readiness.contextErrors.length > 0
              ? readiness.contextErrors.join("; ")
              : readiness.missingSourceIds.length > 0
                ? `Missing bound evidence for source(s): ${readiness.missingSourceIds.join(", ")}`
                : "No bound evidence for reproducible verification",
        });
        continue;
      }
    }
    // A new capture can change unrelated bytes without changing the failure. Preserve exact
    // evidence hashes in the target for replay, and key paid retries on the diagnostic itself.
    const incidentFingerprint =
      options.repairRevision === undefined || evidenceFiles.length === 0
        ? undefined
        : sha256(
            JSON.stringify([
              options.repairRevision,
              providerId,
              targetCandidates
                .map(({ source_hash: _sourceHash, ...candidate }) => stableCompactJson(candidate))
                .sort(),
            ]),
          );
    const previousRun =
      options.providerFilter !== undefined
        ? undefined
        : findRecentIncompleteRepairRun(
            options.budgetLedger,
            incidentFingerprint,
            nowMs,
            (options.budgetLimits ?? defaultBudgetLimits).windowHours,
          );
    const inputs = repairInputs(scope);
    const last = activeAttempt(options.history?.[inputs], generated_at);
    const reservation = pendingReservation(
      options.budgetLedger,
      identity,
      nowMs - (options.budgetLimits ?? defaultBudgetLimits).windowHours * 3600000,
    );
    if (reservation) {
      skipped.push({
        ...scope,
        reason: "recent_incomplete_repair",
        detail: `Run ${reservation.run_id} still has unsettled usage. Check its receipts before retrying.`,
      });
      continue;
    }
    const saved = interruptedProposal(options.budgetLedger, incidentFingerprint, identity);
    const interrupted =
      saved &&
      options.budgetLimits?.maxRunUsd !== 0 &&
      !options.unavailableRetries?.has(inputs) &&
      (!last || (last.run === saved.run_id && last.outcome === saved.outcome))
        ? saved
        : undefined;
    const feedback =
      last && last.feedback && !last.used.includes(last.feedback) ? last.feedback : undefined;
    const reproduce =
      last &&
      !interrupted &&
      !previousRun &&
      sourceId &&
      options.requireSourceEvidence &&
      options.triggerRunId &&
      options.triggerRunAttempt &&
      last.id === identity &&
      last.inputs === inputs &&
      targetCandidates.every(
        (c) =>
          c.trigger === "source_parse_failure" &&
          (c.triggers ?? [c.trigger]).every((t) => t === "source_parse_failure") &&
          c.error_fingerprint &&
          c.source_hash,
      ) &&
      canReproduce(last, generated_at, (options.budgetLimits ?? defaultBudgetLimits).windowHours);
    if (!interrupted && !feedback && !reproduce && (last || previousRun !== undefined)) {
      skipped.push({
        ...scope,
        reason: "recent_incomplete_repair",
        detail: `Inspect run ${last ? last.run : previousRun}. Check provider ownership and replay the bound evidence before changing the extractor. No eligible automatic retry on this observation.`,
      });
      continue;
    }
    if (budget?.allowed === false && !interrupted) {
      skipped.push({
        ...scope,
        reason: "budget_exhausted",
        detail: "Resume verified repair when spend is available.",
      });
      continue;
    }
    const quarantineReason = quarantined.get(providerId);
    const target: SelfHealTarget = {
      ...(reproduce ? { reproduce_run: last.run } : {}),
      ...(feedback ? { required_feedback: feedback } : {}),
      ...(interrupted && (last || budget?.allowed === false) ? { retry_only: true as const } : {}),
      ...scope,
      quarantined: quarantineReason !== undefined,
      ...(quarantineReason === undefined ? {} : { quarantine_reason: quarantineReason }),
      ...(options.triggerRunId === undefined ? {} : { trigger_run_id: options.triggerRunId }),
      ...(options.triggerRunAttempt === undefined
        ? {}
        : { trigger_run_attempt: options.triggerRunAttempt }),
      ...(incidentFingerprint === undefined ? {} : { incident_fingerprint: incidentFingerprint }),
    };
    ready.push(
      reproduce
        ? { target, lastRetry: Date.parse(last.at) }
        : interrupted?.usage_known && interrupted.estimated_usd === 0
          ? { target, lastRetry: Date.parse(interrupted.recorded_at) }
          : { target },
    );
  }

  // Keep priority order for fresh work, then retry the oldest interrupted delivery.
  ready.sort((a, b) => (a.lastRetry ?? 0) - (b.lastRetry ?? 0));
  const selected = ready.shift()?.target;
  for (const { target } of ready) {
    skipped.push({
      ...target,
      reason: "queued",
      detail: "Reconsider this source after the selected repair.",
    });
  }
  const total_candidates = ranked.reduce((n, group) => n + group.findings.length, 0);
  if (selected)
    return { status: "actionable", total_candidates, skipped_providers: skipped, target: selected };
  if (budget?.allowed === false)
    return {
      status: "idle",
      idle_reason: "budget_exhausted",
      budget_reasons: budget.reasons,
      total_candidates,
      skipped_providers: skipped,
    };
  const onlyMissingEvidence =
    skipped.length > 0 && skipped.every((item) => item.reason === "missing_evidence");
  return {
    status: "idle",
    idle_reason: onlyMissingEvidence ? "missing_evidence" : "all_deferred",
    total_candidates,
    skipped_providers: skipped,
  };
}

async function discoverCompanionContext(
  rootDir: string,
  evidencePath: string,
  stem: string,
  expectedProviderId: string | undefined,
): Promise<
  | {
      context_relative_path: string;
      context_sha256: string;
      context_kind: "catalog_models" | "azure_retail" | "catalog_inventory";
      retail_baseline?: true;
    }
  | undefined
> {
  for (const candidateName of [`${stem}.context.json.gz`, `${stem}.context.json`]) {
    const candidatePath = join(dirname(evidencePath), candidateName);
    try {
      const { raw: contextRaw, value: parsedCtx } = await readRepairReceipt(candidatePath);
      const validated = parseReplayContext(parsedCtx, expectedProviderId);
      if (validated.catalogModels !== undefined) {
        return {
          context_relative_path: relative(rootDir, candidatePath).split(sep).join(posix.sep),
          context_sha256: sha256(contextRaw),
          context_kind: validated.kind,
          ...(validated.previousRetail && { retail_baseline: true }),
        };
      }
    } catch {
      // Ignore missing or invalid companion context file.
    }
  }
  return undefined;
}

const IGNORED_EVIDENCE_FILES = new Set([
  "refresh-report.json",
  "refresh-summary.json",
  "quarantine.json",
  "manifest.json",
  "target.json",
]);

// Compare the sealed input directly. A parser that drops a present meter must
// still be investigated, even if another missing meter is absent upstream.
export function absentRetailScopes(body: string, keys: readonly string[]) {
  if (!keys.length) return;
  const key = z.tuple([z.string().startsWith("azure/"), z.string().min(1), z.string()]);
  try {
    const rows = z
      .object({ prices: z.array(z.object({ meterId: z.string().min(1) })).min(1) })
      .parse(JSON.parse(body));
    const present = new Set(rows.prices.map((row) => row.meterId.toLowerCase()));
    if (keys.every((k) => !present.has(key.parse(JSON.parse(k))[1].toLowerCase())))
      return sha256(stableCompactJson(keys));
  } catch {
    // A changed envelope or malformed key cannot prove absence.
  }
}

/**
 * Discover captured public source evidence files (`*.json.gz` from `captureRepairSource` and
 * `*.json` from `fetch-catalog-evidence.ts`) and emit portable relative paths + content hashes.
 */
export async function discoverEvidenceFiles(
  directory: string | undefined,
  refresh?: unknown,
): Promise<BoundEvidenceFile[]> {
  if (directory === undefined) return [];
  const rootDir = resolve(directory);
  const results: BoundEvidenceFile[] = [];

  async function walk(current: string): Promise<void> {
    let entries;
    try {
      entries = await readdir(current, { withFileTypes: true });
    } catch {
      return;
    }
    for (const entry of entries) {
      const fullPath = join(current, entry.name);
      if (entry.isDirectory()) {
        await walk(fullPath);
        continue;
      }
      if (!entry.isFile()) continue;
      const isGzip = entry.name.endsWith(".json.gz");
      const isJson = entry.name.endsWith(".json");
      if (!isGzip && !isJson) continue;
      if (entry.name.endsWith(".context.json.gz") || entry.name.endsWith(".context.json")) continue;
      if (IGNORED_EVIDENCE_FILES.has(entry.name)) continue;
      try {
        const { raw, value: parsed } = await readRepairReceipt(fullPath);
        if (
          typeof parsed !== "object" ||
          parsed === null ||
          !("source_id" in parsed) ||
          typeof parsed.source_id !== "string" ||
          "omitted" in parsed
        ) {
          continue;
        }
        // Reuse replay-catalog-evidence's exact body/hash/URL/public-source verification BEFORE paid generation.
        const { evidence } =
          "scope" in parsed && parsed.scope === "provider"
            ? verifiedProviderEvidence(parsed.source_id, parsed)
            : verifiedCatalogEvidence(parsed.source_id, parsed);
        const relPath = relative(rootDir, fullPath).split(sep).join(posix.sep);
        const stem = isGzip
          ? entry.name.slice(0, -".json.gz".length)
          : entry.name.slice(0, -".json".length);
        const contextInfo = await discoverCompanionContext(
          rootDir,
          fullPath,
          stem,
          providerIdBySourceId.get(evidence.source_id),
        );
        const retail =
          evidence.source_id === azureRetailSourceId &&
          contextInfo?.retail_baseline &&
          refresh !== undefined
            ? catalogRepairCandidates(normalizeRefreshTelemetry(refresh)).find(
                (c) =>
                  c.source_id === azureRetailSourceId && c.source_hash === evidence.source_hash,
              )?.pricing_obligations?.retail
            : undefined;
        results.push(
          boundEvidenceFileSchema.parse({
            source_id: evidence.source_id,
            ...(retail?.length && {
              absent_retail_scopes: absentRetailScopes(evidence.body, retail),
            }),
            ...(evidence.scope === "acquisition" ? { acquisition: true } : {}),
            relative_path: relPath,
            source_hash: evidence.source_hash,
            sha256: sha256(raw),
            ...contextInfo,
          }),
        );
      } catch {
        // Ignore malformed or non-capture JSON files in evidence directory.
      }
    }
  }
  await walk(rootDir);
  return results.sort(
    (a, b) =>
      a.source_id.localeCompare(b.source_id) || a.relative_path.localeCompare(b.relative_path),
  );
}

export async function readActionableTriage(triageFile: string): Promise<SelfHealTarget> {
  const triage = JSON.parse(await readFile(resolve(triageFile), "utf8")) as {
    status?: unknown;
    target?: SelfHealTarget;
  };
  if (triage.status !== "actionable" || triage.target === undefined) {
    throw new Error("Triage file does not contain an actionable target");
  }
  return triage.target;
}

async function readTelemetry(dataDir: string, requireRefreshReport: boolean): Promise<unknown> {
  const reportPath = join(dataDir, "refresh-report.json");
  try {
    return JSON.parse(await readFile(reportPath, "utf8"));
  } catch (error) {
    if (
      requireRefreshReport ||
      !(error instanceof Error && "code" in error && error.code === "ENOENT")
    ) {
      throw error;
    }
  }
  return JSON.parse(await readFile(join(dataDir, "refresh-summary.json"), "utf8"));
}

/**
 * Materialize a price-stripped public catalog context file for non-catalog replay sources
 * (such as `openai-pricing`) from a hydrated `catalog.json`, so manual dispatch can replay
 * overlay/pricing sources with the same public model context shape as live collection.
 */
export async function writeReplayContextFromCatalog(
  catalogPath: string,
  providerId: string,
  outputPath: string,
): Promise<number> {
  const catalog = z
    .object({ models: z.array(z.unknown()) })
    .parse(JSON.parse(await readFile(resolve(catalogPath), "utf8")));
  const publicSourceIds = new Set(
    manifests
      .find(({ provider }) => provider.id === providerId)
      ?.sources.filter((s) => s.access === "public" && !("auth" in s && s.auth !== undefined))
      .map((s) => s.id) ?? [],
  );
  const models = [];
  for (const rawModel of catalog.models) {
    const parsed = providerModelSchema.safeParse(rawModel);
    if (!parsed.success) continue;
    if (parsed.data.provider_id !== providerId) continue;
    if (!parsed.data.source_refs.some((ref) => publicSourceIds.has(ref))) continue;
    models.push(parsed.data);
  }
  const encoded = outputPath.endsWith(".gz")
    ? gzipSync(JSON.stringify(models))
    : Buffer.from(JSON.stringify(models), "utf8");
  await writeFile(resolve(outputPath), encoded);
  return models.length;
}

// Consumer investigations supply their own captures. Unbound quarantine rows cannot
// use source shards either. Use the same admission rules as final target selection.
export function needsRefreshEvidence(report: unknown, provider?: string) {
  return catalogRepairCandidates(normalizeRefreshTelemetry(report)).some(
    (candidate) =>
      (!provider || candidate.provider_id === provider) &&
      !(candidate.unavailable_dependencies && !candidate.triggers) &&
      !["source_acquisition_failure", "source_location_change", "source_response_limit"].includes(
        candidate.trigger,
      ) &&
      repairEvidenceId(candidate) !== undefined,
  );
}

async function main(): Promise<void> {
  const args = process.argv.slice(2);
  if (args[0] === "--needs-refresh-evidence" && args[1]) {
    console.log(needsRefreshEvidence(JSON.parse(await readFile(args[1], "utf8")), args[2]));
    return;
  }
  if (args[0] === "--select-upstream-artifacts") {
    const [, runId, maxAttemptRaw, manifestPath] = args;
    if (!runId || !maxAttemptRaw || !Number.isInteger(Number(maxAttemptRaw))) {
      throw new Error(
        "Usage: triage.ts --select-upstream-artifacts <run-id> <max-attempt> [manifest.json]",
      );
    }
    const chunks: Buffer[] = [];
    for await (const chunk of process.stdin) {
      chunks.push(
        typeof chunk === "string" ? Buffer.from(chunk) : Buffer.from(chunk as Uint8Array),
      );
    }
    const stdinText = Buffer.concat(chunks).toString("utf8");
    const slurped: unknown = stdinText.trim().length === 0 ? [] : JSON.parse(stdinText);
    const manifest: unknown =
      manifestPath === undefined
        ? undefined
        : JSON.parse(await readFile(resolve(manifestPath), "utf8"));
    const selected = selectUpstreamRefreshArtifacts(
      slurped,
      runId,
      Number(maxAttemptRaw),
      manifest,
    );
    console.log(JSON.stringify(selected));
    return;
  }
  if (args[0] === "--write-context") {
    const [, catalogPath, providerId, outputPath] = args;
    if (!catalogPath || !providerId || !outputPath) {
      throw new Error(
        "Usage: triage.ts --write-context <catalog.json> <provider-id> <output.context.json.gz>",
      );
    }
    const count = await writeReplayContextFromCatalog(catalogPath, providerId, outputPath);
    console.log(JSON.stringify({ provider_id: providerId, model_count: count }, null, 2));
    return;
  }
  const flag = (name: string): string | undefined => parseCliFlag(args, name);
  const dataDir = resolve(flag("--data-dir") ?? "data");
  const evidenceDir = flag("--evidence-dir");
  const providerFilter = flag("--provider");
  const budgetLedgerPath = flag("--budget-ledger");
  const triggerRunId = flag("--trigger-run-id");
  const triggerRunAttemptRaw = flag("--trigger-run-attempt");
  const requireRefreshReport = args.includes("--require-refresh-report");
  const requireSourceEvidence = args.includes("--require-source-evidence");

  const refreshTelemetry = await readTelemetry(dataDir, requireRefreshReport);
  const [quarantineRaw, archivedFiles, budgetLedger] = await Promise.all([
    readFile(join(dataDir, "quarantine.json"), "utf8").catch(() => "[]"),
    discoverEvidenceFiles(evidenceDir, refreshTelemetry),
    budgetLedgerPath === undefined ? undefined : readBudgetLedger(resolve(budgetLedgerPath)),
  ]);

  const triggerRunAttempt =
    triggerRunAttemptRaw !== undefined && Number.isInteger(Number(triggerRunAttemptRaw))
      ? Number(triggerRunAttemptRaw)
      : undefined;
  const repairRevision =
    triggerRunId === undefined || budgetLedger === undefined
      ? undefined
      : sha256(
          runGit(
            [
              "ls-tree",
              "HEAD",
              "--",
              "src/catalog",
              "scripts/self-heal",
              "scripts/replay-catalog-evidence.ts",
              ".node-version",
              "package.json",
              "pnpm-lock.yaml",
              "pnpm-workspace.yaml",
            ],
            process.cwd(),
          ),
        );

  const {
    incidentLedger: ledgerSchema,
    observations,
    collectedRelocations,
  } = await import("./incidents.ts");
  const historyPath = flag("--incident-history");
  const { attempts: history, incidents } = historyPath
    ? ledgerSchema.parse(JSON.parse(await readFile(historyPath, "utf8")))
    : ledgerSchema.parse({ attempts: {}, incidents: {} });
  const investigated = flag("--investigations");
  const investigations = investigated
    ? z
        .object({ reproduced: z.array(reproducedAudit), events: z.array(z.unknown()) })
        .parse(JSON.parse(await readFile(investigated, "utf8")))
    : undefined;
  const quarantine: unknown = JSON.parse(quarantineRaw);
  let evidenceFiles = archivedFiles;
  const unavailableRetries = new Set<string>();
  const select = () =>
    selectSelfHealTarget(refreshTelemetry, quarantine, {
      reproducedAudits: investigations?.reproduced ?? [],
      history,
      incidents,
      unavailableRetries,
      ...(providerFilter === undefined ? {} : { providerFilter }),
      evidenceFiles,
      ...(requireSourceEvidence ? { requireSourceEvidence: true } : {}),
      probePublicEvidence: args.includes("--probe-public-evidence"),
      ...(budgetLedger === undefined
        ? {}
        : { budgetLedger, budgetLimits: parseBudgetLimitsFromEnv() }),
      ...(triggerRunId === undefined ? {} : { triggerRunId }),
      ...(triggerRunAttempt === undefined ? {} : { triggerRunAttempt }),
      ...(repairRevision === undefined ? {} : { repairRevision }),
    });

  const incidentPath = flag("--incident-report");
  let result = select();
  const recoveryDir = flag("--recover-public-evidence");
  if (recoveryDir && evidenceDir && requireSourceEvidence && incidentPath) {
    const { recoverSourceEvidence } = await import("./recover-evidence.ts");
    const captures = await recoverSourceEvidence(
      result.skipped_providers,
      evidenceDir,
      recoveryDir,
    );
    if (captures.length)
      await writeFile(
        join(dirname(incidentPath), "source-investigations.json"),
        JSON.stringify(captures),
      );
    if (captures.some((c) => c.outcome === "recovered")) {
      evidenceFiles = await discoverEvidenceFiles(evidenceDir, refreshTelemetry);
      result = select();
    }
  }
  while (
    (result.target?.required_feedback || result.target?.retry_only) &&
    incidentPath &&
    budgetLedgerPath
  ) {
    const { restorePriorProposal, MissingVerifiedFeedback } = await import("./restore-proposal.ts");
    const packet = dirname(incidentPath);
    await writeFile(join(packet, "target.json"), JSON.stringify(result));
    try {
      await restorePriorProposal(packet, budgetLedgerPath);
      break;
    } catch (error) {
      if (!(error instanceof MissingVerifiedFeedback)) throw error;
      if (result.target.retry_only) {
        unavailableRetries.add(repairInputs(result.target));
        result = select();
        continue;
      }
      const last = history[repairInputs(result.target)];
      if (!last || !result.target.required_feedback) throw error;
      // Keep the historical record unchanged. Only skip this unavailable continuation in this pass.
      last.used.push(result.target.required_feedback);
      result = select();
    }
  }
  if (incidentPath) {
    const { generated_at } = z.object({ generated_at: z.iso.datetime() }).parse(refreshTelemetry);
    const moves = collectedRelocations(
      refreshTelemetry,
      process.env.GITHUB_RUN_ID ?? "0",
      triggerRunId,
    );
    const triage = observations(
      result,
      generated_at,
      process.env.GITHUB_RUN_ID ?? "0",
      triggerRunId,
      triggerRunAttempt,
    );
    const events = [...moves, ...(investigations?.events ?? [])];
    await writeFile(incidentPath, JSON.stringify(events.length ? [triage, ...events] : triage));
  }
  console.log(JSON.stringify(result, null, 2));
}

if (process.argv[1] !== undefined && resolve(process.argv[1]) === fileURLToPath(import.meta.url)) {
  void main().catch((error: unknown) => {
    console.error(error);
    process.exitCode = 1;
  });
}
