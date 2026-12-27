import { readFile, writeFile } from "node:fs/promises";
import { resolve } from "node:path";
import { fileURLToPath } from "node:url";
import { z } from "zod";
import { pricingObligationsSchema } from "../../src/catalog/pricing-audit.ts";
import { manifests } from "../../src/catalog/manifests.ts";
import { providerReplayId } from "../../src/catalog/transport/provider-replay.ts";
import { sha256, stableCompactJson } from "../../src/catalog/io.ts";
import {
  acquisitionIssueSchema,
  dependencyFailureSchema,
  maxDependencyFailures,
  sourceErrorMessage,
} from "../../src/catalog/source-failure.ts";
import { audioModel, auditRegions } from "../../src/catalog/regional-price-audit.ts";
import { auditKind, auditCase, autoRouterProof, coveredAudit } from "../publication-audits.ts";
import {
  updateRepairBudget,
  budgetLedgerSchema,
  budgetOutcomeSchema,
  budgetUsageEntrySchema,
  buildSettledBudgetEntry,
  evaluateBudget,
  parseBudgetLimitsFromEnv,
  readBudgetLedger,
} from "./budget.ts";
import {
  continuationIdentity,
  activeAttempt,
  canReproduce,
  reproductionDigest,
  feedbackDigest,
  nextFeedback,
  repairInputs,
  supersededObservation,
  targetDigest,
} from "./incident-identity.ts";
import type { TriageResult } from "./triage.ts";

import { catalogKinds, isCatalogReview } from "../review-registry.ts";
import { activeRules, reviewEvent, evidenceFollowup } from "../semantic-contract.ts";
const hash = z.string().regex(/^[a-f0-9]{64}$/);
const iso = z.iso.datetime();
const run = z.string().regex(/^\d+$/);
const dependencyKeys = z
  .array(dependencyFailureSchema.shape.dependency_id)
  .min(1)
  .max(maxDependencyFailures);
const group = z.object({
  assembly_hash: hash.optional(),
  acquisition_issue: acquisitionIssueSchema.optional(),
  limited_dependencies: dependencyKeys.optional(),
  unavailable_dependencies: dependencyKeys.optional(),
  pricing_obligations: pricingObligationsSchema.optional(),
  id: hash,
  provider: z.string(),
  source: z.string().optional(),
  triggers: z.array(z.string()),
  findings: z
    .array(z.object({ subject: z.string(), message: z.string(), paths: z.array(z.string()) }))
    .optional(),
  evidence: z.array(hash),
  blocker: z.string(),
  detail: z.string().optional(),
  budget: z.array(z.string()).optional(),
  next: z.string(),
  audit: auditKind.optional(),
});
const observation = z.object({
  kind: z.literal("triage"),
  at: iso,
  run,
  refresh: run.optional(),
  refresh_attempt: z.number().int().positive().optional(),
  groups: z.array(group),
});
const attempt = z.object({
  kind: z.literal("attempt"),
  at: iso,
  run,
  id: hash,
  inputs: hash,
  outcome: budgetOutcomeSchema,
  patch: hash.optional(),
  revision: z
    .string()
    .regex(/^[0-9a-f]{40}$/)
    .optional(),
  feedback: hash.optional(),
  consumed: hash.optional(),
});
const audit = z.object({
  kind: auditKind,
  paths: z.array(z.string()).optional(),
  failed_paths: z.array(z.string()).optional(),
  rules: z.array(z.string()).optional(),
  at: iso,
  run,
  generated_at: iso.optional(),
  catalog_version: hash.optional(),
  pricing_data_version: hash.optional(),
  status: z.enum(["verified", "mismatch", "inconclusive"]),
  evidence: z.array(hash),
});
const relocation = z.object({
  kind: z.literal("index_relocation"),
  stage: z.enum(["collected", "published"]),
  at: iso,
  run,
  refresh: run.optional(),
  provider: z.string(),
  source: z.string(),
  from: z.url(),
  to: z.url(),
  index: hash,
  acquisition: hash,
  catalog_version: hash,
});
const sourceRecovery = z.object({
  kind: z.literal("source_recovery"),
  verified_at: iso.optional(),
  id: hash,
  observation: run,
  run: run,
  at: iso,
  source: z.string(),
  provider: z.string(),
  catalog_version: hash,
  source_hash: hash,
  // A verified repair may reparse unchanged bytes. Bind it to the exact published attempt.
  repair: z.object({ run, revision: z.string().regex(/^[0-9a-f]{40}$/), patch: hash }).optional(),
  assets: z.union([z.array(hash).length(4), z.array(hash).length(2)]),
});
const assemblyRecovery = sourceRecovery.omit({ source: true, source_hash: true }).extend({
  kind: z.literal("assembly_recovery"),
  assembly_hash: hash,
  repair: sourceRecovery.shape.repair.unwrap(),
});
const learned = z.object({
  kind: z.literal("learned_declarations"),
  audit: z.enum(catalogKinds),
  at: iso,
  run,
  evidence_run: run,
  evidence: hash,
  bindings: z.array(z.string().max(350)).min(1).max(64),
});
const reservation = z.object({
  kind: z.literal("reserve_repair"),
  inputs: hash,
  reproduce_run: run.optional(),
  feedback: hash.optional(),
  entry: budgetUsageEntrySchema,
  limits: z.object({
    maxRunUsd: z.number().positive(),
    maxWindowUsd: z.number().positive(),
    windowHours: z.number().positive(),
  }),
});
const settlement = z.object({ kind: z.literal("settle_repair"), entry: budgetUsageEntrySchema });
const event = z.discriminatedUnion("kind", [
  z.object({ kind: z.literal("initialize_budget"), initial: budgetLedgerSchema }),
  reservation,
  settlement,
  observation,
  attempt,
  audit,
  relocation,
  sourceRecovery,
  assemblyRecovery,
  reviewEvent,
  evidenceFollowup,
  learned,
]);

export function collectedRelocations(raw: unknown, runId: string, refresh?: string) {
  const report = z
    .object({
      generated_at: iso,
      catalog_version: hash.optional(),
      providers: z
        .array(
          z.object({
            provider_id: z.string(),
            attempt: z
              .object({
                sources: z
                  .array(
                    z.object({
                      source_id: z.string(),
                      acquisition_evidence_hash: hash.optional(),
                      discovery_repair: z
                        .object({ from: z.url(), to: z.url(), index_sha256: hash })
                        .optional(),
                    }),
                  )
                  .optional(),
              })
              .nullish(),
          }),
        )
        .optional(),
    })
    .parse(raw);
  return (report.providers ?? []).flatMap((p) =>
    (p.attempt?.sources ?? []).flatMap((s) =>
      s.discovery_repair && s.acquisition_evidence_hash
        ? [
            relocation.parse({
              kind: "index_relocation",
              stage: "collected",
              at: report.generated_at,
              run: runId,
              refresh,
              provider: p.provider_id,
              source: s.source_id,
              from: s.discovery_repair.from,
              to: s.discovery_repair.to,
              index: s.discovery_repair.index_sha256,
              acquisition: s.acquisition_evidence_hash,
              catalog_version: report.catalog_version,
            }),
          ]
        : [],
    ),
  );
}
const record = group.extend({
  at: iso,
  first_seen_at: iso.optional(),
  recurrences: z.number().int().nonnegative().optional(),
  run,
  refresh: run.optional(),
  refresh_attempt: z.number().optional(),
  state: z.enum(["open", "awaiting_publication", "verified"]),
  proof: run.optional(),
  published_after: iso.optional(),
  audited_snapshot_at: iso.optional(),
  recovery: z.union([sourceRecovery, assemblyRecovery]).optional(),
  last_failed_at: iso.optional(),
});
export const incidentLedger = z
  .object({
    incidents: z.record(hash, record),
    budget: budgetLedgerSchema.optional(),
    declarations: z.record(z.string(), learned).optional(),
    reviews: z.record(z.string(), reviewEvent).optional(),
    attempts: z.record(
      hash,
      attempt.extend({
        used: z.array(hash),
        resolved_snapshot_at: iso.optional(),
        resolution_minutes: z.number().int().nonnegative().optional(),
      }),
    ),
    audit: audit.optional(), // Migrate the first, single-audit ledger on read.
    audits: z.partialRecord(auditKind, audit).optional(),
  })
  .transform(({ audit: previous, audits, ...state }) => {
    // Existing ledgers already bind published source recoveries to exact patch bytes.
    for (const entry of Object.values(state.attempts)) {
      const recovery = state.incidents[entry.id]?.recovery;
      if (
        entry.outcome === "auto_push" &&
        recovery?.repair?.run === entry.run &&
        recovery.id === entry.id &&
        recovery.repair.patch === entry.patch &&
        recovery.repair.revision === entry.revision &&
        recovery.at > entry.at
      )
        entry.resolved_snapshot_at ??= recovery.at;
    }
    return {
      ...state,
      audits: Object.assign<Record<string, z.infer<typeof audit>>, typeof audits>(
        previous ? { [previous.kind]: previous } : {},
        audits,
      ),
    };
  });
type Ledger = z.infer<typeof incidentLedger>;
type Incident = Ledger["incidents"][string];
type Event = z.infer<typeof event>;

export function catalogOnly(provider: string) {
  const manifest = manifests.find((m) => m.provider.id === provider);
  return !!manifest && manifest.sources.every((s) => !s.fields.some((f) => f === "pricing"));
}

function publishedAttempts(ledger: Ledger, item: Incident) {
  if (!item.published_after) return [];
  return Object.values(ledger.attempts).filter(
    (a) => a.id === item.id && a.outcome === "auto_push" && a.at === item.published_after,
  );
}

function publicationBinding(ledger: Ledger, item: Incident) {
  const [published] = publishedAttempts(ledger, item);
  return published?.revision && published.patch
    ? { run: published.run, revision: published.revision, patch: published.patch }
    : undefined;
}

// Provider assembly is a separate replay target. A quarantine with only a
// message must not acquire a repair receipt from a sibling source.
export function assemblyTargets(ledger: Ledger, provider: string) {
  return Object.values(ledger.incidents).flatMap((item) => {
    if (
      item.provider !== provider ||
      item.state !== "awaiting_publication" ||
      !item.published_after ||
      !item.refresh ||
      item.source ||
      item.audit ||
      !item.assembly_hash ||
      !item.evidence.includes(item.assembly_hash) ||
      !item.triggers.length ||
      !item.triggers.every((t) => t === "provider_validation" || t === "pricing_validation")
    )
      return [];
    const repair = publicationBinding(ledger, item);
    return repair ? [{ item, repair, after: item.last_failed_at ?? item.published_after }] : [];
  });
}

// Older Together observations only retained the exact card keys in the message.
function limitedDependencies(item: Incident, message: string) {
  if (item.limited_dependencies) return item.limited_dependencies;
  if (item.source !== "together-model-cards" || message.length >= 1024) return;
  const cards = message
    .split(", ")
    .map(
      (part) =>
        /^(together-model-cards\/models\/[a-z0-9-]+) \(Response exceeded byte limit \(\d+ bytes\)\)$/.exec(
          part,
        )?.[1],
    );
  if (cards.every((id) => id !== undefined)) return cards;
}

function hasReservation(ledger: Ledger, item: Incident) {
  return ledger.budget?.entries.some(
    (e) => e.run_id === item.run && e.continuation_identity === item.id && e.outcome === "reserved",
  );
}

// A quarantine can repeat the same failed source assertion under provider and pricing validation.
export function recoveryTargets(ledger: Ledger, provider: string) {
  const open = Object.values(ledger.incidents).filter(
    (i) => i.provider === provider && i.state !== "verified" && !i.audit && i.refresh,
  );
  return open.flatMap<{
    item: Incident;
    source: string;
    original: string[];
    after: string;
    parseOnly: boolean;
    dependencies: string[] | undefined;
    repair: z.infer<typeof sourceRecovery>["repair"];
  }>((i) => {
    if (!i.source || i.findings?.length !== 1 || !i.findings[0]) return [];
    const source = i.source;
    const { subject, message, paths } = i.findings[0];
    const trigger = i.triggers.length === 1 ? i.triggers[0] : undefined;
    // A failed root fetch cannot have a complete original body. A successful
    // source does not prove that a missing companion or field was recovered.
    const direct = subject === source && trigger !== undefined;
    const dependencies =
      trigger === "source_response_limit"
        ? limitedDependencies(i, message)
        : trigger === "source_pricing_structure" && i.blocker === "acquisition_failure"
          ? i.unavailable_dependencies
          : undefined;
    const rootFailure =
      i.acquisition_issue &&
      (trigger === "source_location_change" ||
        trigger === "source_response_limit" ||
        trigger === "source_acquisition_failure");
    const legacyPageFailure =
      trigger === "source_location_change" &&
      !i.evidence.length &&
      !message.includes("Dependency evidence") &&
      / (?:HTTP 429 on page \d+|API exceeded page limit)$/.test(message);
    const acquisition =
      direct &&
      !i.published_after &&
      !paths.length &&
      ((trigger === "source_response_limit" && dependencies?.length) ||
        rootFailure ||
        legacyPageFailure);
    if (!acquisition && !i.evidence.length) return [];
    const repair = publicationBinding(ledger, i);
    const proof = {
      source,
      original: i.evidence,
      dependencies,
      repair,
      after: i.last_failed_at ?? i.published_after ?? i.at,
      parseOnly: trigger === "source_parse_failure",
    };
    if (acquisition) return [{ item: i, ...proof }];
    if (direct && !i.published_after && trigger === "source_pricing_structure") {
      // Verifier feedback identifies a replayed failure. A later deployment
      // can prove source recovery independently of the rejected patch.
      const rejected =
        i.blocker === "rejected" &&
        Object.values(ledger.attempts).some(
          (a) =>
            a.id === i.id && a.run === i.run && a.outcome === "rejected" && a.patch && a.feedback,
        );
      if (
        rejected ||
        (i.blocker === "acquisition_failure" && dependencies?.length) ||
        ["queued", "recent_incomplete_repair"].includes(i.blocker)
      )
        return [{ item: i, ...proof }];
    }
    if (i.published_after) {
      if (
        !repair ||
        i.at >= i.published_after ||
        subject !== source ||
        !i.triggers.length ||
        !i.triggers.every((t) =>
          ["source_parse_failure", "source_contract_change", "source_pricing_structure"].includes(
            t,
          ),
        )
      )
        return [];
      if (!proof.parseOnly) return [{ item: i, ...proof }];
    }
    // A reconciliation reason can carry the same exact pricing checks as a
    // standalone contract signal. Older zero-spend deferrals stayed selected.
    const obligations = i.pricing_obligations;
    const deferred =
      trigger === "source_pricing_structure" &&
      (i.blocker === "deferred" ||
        (i.blocker === "selected" && hasReservation(ledger, i) === false));
    if (
      direct &&
      obligations &&
      (trigger === "source_contract_change" || deferred) &&
      paths.length &&
      paths.every(
        (path) =>
          (path === "/pricing/accepted_retail_scopes" && obligations.retail.length) ||
          (path === "/pricing/web_requests" && obligations.web_requests) ||
          (path === "/pricing/explicit_duration" && obligations.duration.length),
      )
    )
      return [{ item: i, ...proof }];
    if (!proof.parseOnly || subject !== source) return [];
    // An aggregate message shared by multiple source failures has no unique owner.
    const ambiguous = open.some(
      (other) =>
        other.source &&
        other.id !== i.id &&
        other.refresh === i.refresh &&
        other.run === i.run &&
        other.findings?.some((f) => f.message === message),
    );
    const related = ambiguous
      ? []
      : open.filter(
          (p) =>
            !p.source &&
            !p.published_after &&
            p.refresh === i.refresh &&
            p.run === i.run &&
            p.triggers.length &&
            p.triggers.every((t) => t === "provider_validation" || t === "pricing_validation") &&
            p.findings?.length &&
            p.findings.every((f) => f.message === message),
        );
    // Apply dependent quarantine receipts while their source observation is open.
    return [...related, i].map((item) => ({ item, ...proof }));
  });
}
export function ledgerRules(ledger: Ledger, kind: string) {
  return [
    ...new Set([
      ...activeRules(ledger.reviews, kind),
      ...Object.values(ledger.declarations ?? {})
        .filter((d) => d.audit === kind)
        .flatMap((d) => d.bindings),
    ]),
  ].sort();
}

export function observations(
  result: TriageResult,
  at: string,
  run: string,
  refresh?: string,
  refresh_attempt?: number,
): Event {
  const groups = [
    ...result.skipped_providers,
    ...(result.target
      ? [
          {
            ...result.target,
            reason: "selected",
            detail: "Run offline repair and verify the published consumer.",
          },
        ]
      : []),
  ].map((g) => {
    const candidates = g.candidates ?? [];
    const evidence = [
      ...new Set([
        ...(g.evidence_files ?? []).flatMap((f) => [
          f.source_hash,
          f.sha256,
          ...(f.context_sha256 ? [f.context_sha256] : []),
        ]),
        ...candidates.flatMap((c) => (c.source_hash ? [c.source_hash] : [])),
      ]),
    ];
    const triggers = [...new Set(candidates.flatMap((c) => c.triggers ?? [c.trigger]))];
    const single = candidates.length === 1 ? candidates[0] : undefined;
    const findings = candidates.map((c) => ({
      subject: c.subject_id,
      message: sourceErrorMessage(new Error(c.message)),
      paths: c.diagnostics.map((d) => sourceErrorMessage(new Error(d.path))),
    }));
    const covered = coveredAudit(g.provider_id, g.source_id, findings, triggers);
    const assembly = g.evidence_files?.find((f) => f.source_id === providerReplayId(g.provider_id));
    return {
      id: continuationIdentity({ ...g, candidates }),
      assembly_hash:
        assembly && candidates.every((c) => c.source_hash === assembly.source_hash)
          ? assembly.source_hash
          : undefined,
      acquisition_issue: single?.acquisition_issue,
      limited_dependencies: single?.limited_dependencies,
      unavailable_dependencies: single?.unavailable_dependencies,
      pricing_obligations: candidates.find((c) => c.pricing_obligations)?.pricing_obligations,
      provider: g.provider_id,
      source: g.source_id,
      triggers,
      findings,
      evidence,
      blocker: g.reason,
      detail: g.detail,
      budget: result.budget_reasons,
      next:
        g.reason === "missing_evidence"
          ? "Capture the missing reviewed input or provider context and replay it offline."
          : g.reason === "acquisition_limit" && triggers.includes("source_response_limit")
            ? "Review the measured response size and recapture within the approved limit."
            : (g.detail ?? "Inspect the bound refresh evidence."),
      ...(covered ? { audit: covered } : {}),
    };
  });
  return observation.parse({ kind: "triage", at, run, refresh, refresh_attempt, groups });
}

function observationHistory(previous: Incident | undefined, at: string) {
  const reopened = previous?.state === "verified";
  return {
    first_seen_at: !previous || reopened ? at : (previous.first_seen_at ?? previous.at),
    recurrences: (previous?.recurrences ?? 0) + Number(reopened),
  };
}

function recordResolution(state: Ledger, item: Incident, snapshot: string, verifiedAt?: string) {
  for (const entry of publishedAttempts(state, item)) {
    if (entry.at >= snapshot || entry.resolved_snapshot_at) continue;
    entry.resolved_snapshot_at = snapshot;
    if (verifiedAt && verifiedAt >= snapshot && item.first_seen_at)
      entry.resolution_minutes = Math.floor(
        (Date.parse(verifiedAt) - Date.parse(item.first_seen_at)) / 60_000,
      );
  }
}

function applyProof(state: Ledger) {
  for (const item of Object.values(state.incidents)) {
    const kind =
      item.audit ?? coveredAudit(item.provider, item.source, item.findings ?? [], item.triggers);
    const proof = kind && state.audits[kind];
    if (
      !kind ||
      !proof ||
      proof.status !== "verified" ||
      !proof.generated_at ||
      (item.last_failed_at && proof.generated_at <= item.last_failed_at) ||
      (item.triggers.includes("published_consumer_audit")
        ? proof.at <= item.at ||
          (!!item.audited_snapshot_at && proof.generated_at < item.audited_snapshot_at)
        : proof.generated_at <= item.at) ||
      (item.published_after && proof.generated_at <= item.published_after)
    )
      continue;
    const paths =
      proof.paths ??
      (kind === "regional_audio"
        ? auditRegions.flatMap((region) =>
            ["input_audio", "output_text"].map(
              (m) => "/regional_prices/" + audioModel + "/" + region + "/" + m,
            ),
          )
        : []);
    if (
      kind === "vercel_inventory" &&
      item.triggers.includes("source_location_change") &&
      !paths.includes(autoRouterProof)
    )
      continue;
    if (item.findings?.some((f) => f.paths.some((p) => !paths.includes(p)))) continue;
    item.audit = kind;
    recordResolution(state, item, proof.generated_at, proof.at);
    item.state = "verified";
    item.proof = proof.run;
    item.blocker = "none";
    item.next = "Reopen if the source or published query regresses.";
  }
}

export function applyEvent(state: Ledger, e: Event): Ledger {
  if (e.kind === "initialize_budget") {
    state.budget ??= e.initial;
    return state;
  }
  if (e.kind === "reserve_repair" || e.kind === "settle_repair") {
    if (!state.budget) throw Error("Missing repair budget");
    if (e.kind === "reserve_repair") {
      const prior = state.attempts[e.inputs];
      const selected = prior && state.incidents[prior.id];
      const fresh =
        selected &&
        selected.blocker === "selected" &&
        selected.run === e.entry.run_id &&
        selected.id === e.entry.continuation_identity &&
        selected.refresh &&
        selected.refresh_attempt &&
        selected.evidence.length > 0;
      const last = activeAttempt(prior, fresh ? selected.at : undefined);
      if (e.reproduce_run) {
        const item = last && state.incidents[last.id];
        if (
          !last ||
          e.feedback ||
          last.run !== e.reproduce_run ||
          last.inputs !== e.inputs ||
          e.entry.continuation_identity !== last.id ||
          !item?.source ||
          !item.refresh ||
          !item.refresh_attempt ||
          item.provider !== e.entry.provider_id ||
          item.run !== e.entry.run_id ||
          item.blocker !== "selected" ||
          item.triggers.length !== 1 ||
          item.triggers[0] !== "source_parse_failure" ||
          !item.evidence.length ||
          !canReproduce(last, item.at, e.limits.windowHours)
        )
          throw Error("No fresh source reproduction available");
      } else if (
        last
          ? !e.feedback || e.feedback !== last.feedback || last.used.includes(e.feedback)
          : e.feedback
      )
        throw Error("Repair inputs no longer have unused verifier feedback");
    }
    state.budget = updateRepairBudget(
      state.budget,
      e.entry,
      e.kind === "reserve_repair" ? e.limits : undefined,
    );
    // These settlements have no attempt event. Keep the previous proposal
    // and its unused feedback intact while retiring this selection.
    const { outcome, continuation_identity: id } = e.entry;
    if (id && (outcome === "deferred" || outcome === "dry_run")) {
      const item = state.incidents[id];
      if (
        item?.state === "open" &&
        item.blocker === "selected" &&
        item.run === e.entry.run_id &&
        item.provider === e.entry.provider_id &&
        !hasReservation(state, item)
      ) {
        item.blocker = outcome;
        item.next =
          outcome === "deferred"
            ? "Check the deferred run and reproduce the failure on fresh evidence."
            : "Review the dry run before scheduling publication.";
      }
    }
    return state;
  }
  if (e.kind === "learned_declarations") {
    const entries = (state.declarations ??= {});
    for (const binding of e.bindings) {
      const key = sha256(stableCompactJson([e.audit, binding]));
      entries[key] ??= { ...e, bindings: [binding] };
    }
    return state;
  }
  if (e.kind === "review_evidence") {
    const review = state.reviews?.[e.review],
      finding = review?.findings[e.index];
    if (
      review?.state !== "completed" ||
      review.sample !== e.sample ||
      !finding ||
      ((e.refuted || e.verified_input || e.verified_endpoints || e.binding) && !e.document) ||
      (e.verified_endpoints &&
        (e.refuted ||
          review.audit !== "nvidia_inventory" ||
          finding.source.replace(/^official\./, "") !== "supported_endpoints" ||
          !/^(?:published(?:\.0|\[0\])\.)?api_endpoints$/.test(finding.target))) ||
      (e.binding && (e.refuted || !isCatalogReview(review.audit))) ||
      (e.verified_input && (e.refuted || review.audit !== "nvidia_inventory"))
    )
      throw Error("Unbound review follow-up");
    if (
      finding.decision === "needs_evidence" &&
      (!finding.followup || finding.followup.at < e.at)
    ) {
      finding.followup = { run: e.run, at: e.at, ...(e.strategy && { strategy: e.strategy }) };
      if (e.discarded?.length && finding.research) {
        const removed = new Set(e.discarded);
        finding.research = finding.research.filter(
          (d) => !removed.has(d.url) && !removed.has(d.hash),
        );
      }
      if (
        e.research &&
        !(finding.research ?? []).some((d) => d.url === e.research?.url) &&
        (finding.research?.length ?? 0) < 2
      )
        (finding.research ??= []).push(e.research);
      if (e.document) finding.document = e.document;
      if (e.refuted) finding.decision = "refuted";
      if (e.verified_endpoints) finding.decision = "confirmed";
      if (e.verified_input) {
        finding.decision = "confirmed";
        finding.verified_input = e.verified_input;
      }
      if (e.binding) {
        finding.decision = "confirmed";
        finding.binding = e.binding;
      }
    }
    return state;
  }
  if (e.kind === "semantic_review") {
    const reviews = (state.reviews ??= {});
    const prior = reviews[e.run];
    if (!prior && e.state !== "reserved") throw Error("Missing review reservation");
    if (
      prior &&
      (prior.sample !== e.sample ||
        prior.audit !== e.audit ||
        prior.evidence !== e.evidence ||
        prior.at !== e.at ||
        prior.reserved_usd !== e.reserved_usd ||
        prior.evidence_origin !== e.evidence_origin ||
        prior.evidence_run !== e.evidence_run)
    )
      throw Error("Different review for this run");
    if (!prior || prior.state === "reserved") reviews[e.run] = e;
    return state;
  }
  if (e.kind === "source_recovery" || e.kind === "assembly_recovery") {
    const target =
      e.kind === "source_recovery"
        ? recoveryTargets(state, e.provider).find(
            (t) => t.item.id === e.id && t.source === e.source,
          )
        : assemblyTargets(state, e.provider).find(
            (t) => t.item.id === e.id && t.item.assembly_hash === e.assembly_hash,
          );
    const item = target?.item;
    if (
      target &&
      item &&
      item.run === e.observation &&
      target.after < e.at &&
      e.assets.length === (catalogOnly(e.provider) ? 2 : 4) &&
      e.repair?.run === target.repair?.run &&
      e.repair?.patch === target.repair?.patch &&
      e.repair?.revision === target.repair?.revision
    ) {
      item.state = "verified";
      item.proof = e.run;
      item.recovery = e;
      recordResolution(state, item, e.at, e.verified_at);
      item.blocker = "none";
      item.next = "The current source and its published exports recovered. Reopen on recurrence.";
    }
    return state;
  }
  if (e.kind === "index_relocation") {
    if (e.stage === "published" && !/^[1-9]\d*$/.test(e.run))
      throw Error("Missing deployment run for discovery proof");
    const id = sha256(stableCompactJson([e.kind, e.provider, e.source, e.from, e.to]));
    const previous = state.incidents[id];
    if (previous && previous.at > e.at) return state;
    const evidence = [e.index, e.acquisition, e.catalog_version];
    if (previous?.at === e.at) {
      if (previous.evidence.join() !== evidence.join())
        throw Error("Conflicting index recovery evidence for the same snapshot");
      if (previous.state === "verified") {
        if (e.refresh) previous.refresh = e.refresh;
        if (e.stage === "published" && (!previous.proof || previous.proof === "0")) {
          previous.proof = e.run;
          previous.run = e.run;
        }
        return state;
      }
    }
    const verified = e.stage === "published";
    state.incidents[id] = {
      id,
      provider: e.provider,
      source: e.source,
      triggers: [e.kind],
      evidence,
      detail: e.from + " -> " + e.to,
      at: e.at,
      run: e.run,
      refresh: e.refresh ?? (previous?.at === e.at ? previous.refresh : undefined),
      state: verified ? "verified" : "awaiting_publication",
      blocker: verified ? "none" : "published_consumer_unverified",
      next: verified
        ? "Reopen on a newer observation."
        : "Verify the recovered catalog and public exports.",
      ...(verified ? { proof: e.run } : {}),
    };
    return state;
  }
  if (e.kind === "triage") {
    for (const g of e.groups) {
      const previous = state.incidents[g.id];
      if (
        previous &&
        (supersededObservation(previous, e.at) ||
          (previous.at === e.at && BigInt(previous.run) >= BigInt(e.run)))
      )
        continue;
      if (previous?.state === "awaiting_publication" && g.blocker !== "selected") {
        // Preserve the original patch and observation across delayed refreshes.
        // A deployment older than the repeated failure can no longer settle it.
        previous.last_failed_at = e.at;
        continue;
      }
      state.incidents[g.id] = {
        ...g,
        ...observationHistory(previous, e.at),
        at: e.at,
        run: e.run,
        refresh: e.refresh,
        refresh_attempt: e.refresh_attempt,
        state: "open",
      };
    }
  } else if (e.kind === "attempt") {
    const prev = state.attempts[e.inputs];
    const used = [...new Set([...(prev?.used ?? []), ...(e.consumed ? [e.consumed] : [])])];
    state.attempts[e.inputs] = prev && prev.at > e.at ? { ...prev, used } : { ...e, used };
    const item = state.incidents[e.id];
    if (
      item?.state === "open" &&
      item.run === e.run &&
      item.blocker === "selected" &&
      e.at >= item.at
    ) {
      item.blocker = e.outcome;
      item.next =
        e.outcome === "verification_blocked" || e.outcome === "publish_failed"
          ? "Reverify the saved proposal without another model call."
          : e.feedback && !used.includes(e.feedback)
            ? "Resume from the verified patch and unused feedback."
            : "Inspect the recorded outcome before attempting the same repair.";
    }
    if (
      item &&
      e.outcome === "auto_push" &&
      item.at < e.at &&
      (!item.recovery || item.recovery.at < e.at) &&
      (!item.published_after || e.at > item.published_after)
    ) {
      item.state = "awaiting_publication";
      item.published_after = e.at;
      delete item.proof;
      delete item.recovery;
      item.blocker = "published_consumer_unverified";
      item.next = "Verify this obligation against fresh published data and its consumer.";
    }
  } else {
    const previous = state.audits[e.kind];
    if (previous && previous.at > e.at) return state;
    state.audits[e.kind] = e;
    const { provider, source } = auditCase(e.kind),
      auditId = sha256(source + "/" + e.kind);
    if (e.status !== "verified") {
      const prior = state.incidents[auditId];
      const outstanding =
        prior && prior.state !== "verified" ? (prior.findings?.flatMap((f) => f.paths) ?? []) : [];
      const paths = [...new Set([...outstanding, ...(e.failed_paths ?? [])])];
      state.incidents[auditId] = {
        id: auditId,
        provider,
        source,
        triggers: ["published_consumer_audit"],
        findings: [{ subject: source, message: "Published consumer audit", paths }],
        ...(prior?.published_after ? { published_after: prior.published_after } : {}),
        audited_snapshot_at:
          prior?.audited_snapshot_at &&
          (!e.generated_at || prior.audited_snapshot_at > e.generated_at)
            ? prior.audited_snapshot_at
            : e.generated_at,
        evidence: e.evidence,
        blocker: e.status,
        next: "Recapture official evidence and replay the published consumer check.",
        audit: e.kind,
        ...observationHistory(prior, e.at),
        at: e.at,
        run: e.run,
        state: "open",
      };
    }
  }
  applyProof(state);
  return state;
}

export function publicationEvent(input: unknown, runId: string | undefined) {
  const r = z
    .object({
      status: audit.shape.status,
      observed_at: iso,
      hashes: z.record(z.string(), hash),
      kind: auditKind,
      snapshot: z.object({
        generatedAt: iso,
        coreCatalogVersion: hash,
        pricingDataVersion: hash.optional(),
      }),
      checks: z.array(z.object({ path: z.string().optional(), ok: z.boolean() })),
      lifecycle_digest: hash.optional(),
      rules: audit.shape.rules,
    })
    .parse(input);
  return audit.parse({
    kind: r.kind,
    rules: r.rules,
    paths: r.checks.flatMap((c) => (c.path ? [c.path] : [])),
    failed_paths: r.checks.flatMap((c) => (!c.ok && c.path ? [c.path] : [])),
    at: r.observed_at,
    run: runId,
    status: r.status,
    generated_at: r.snapshot.generatedAt,
    catalog_version: r.snapshot.coreCatalogVersion,
    pricing_data_version: r.snapshot.pricingDataVersion,
    evidence: [...Object.values(r.hashes), ...(r.lifecycle_digest ? [r.lifecycle_digest] : [])],
  });
}

async function main() {
  const [mode, path, input] = process.argv.slice(2);
  if (!path || !input) throw new Error("Missing incident inputs");
  const json = async (p: string): Promise<unknown> => JSON.parse(await readFile(p, "utf8"));
  if (mode === "list") {
    const ledger = incidentLedger.parse(await json(path));
    console.log(
      auditKind.options
        .filter(
          (k) =>
            (k !== "nvidia_retrieval_inputs" && !isCatalogReview(k)) ||
            ledgerRules(ledger, k).length,
        )
        .join("\n"),
    );
  } else if (mode === "rules") {
    console.log(JSON.stringify(ledgerRules(incidentLedger.parse(await json(path)), input)));
  } else if (mode === "apply") {
    const ledger = incidentLedger.parse(await json(path));
    const events = await json(input);
    for (const e of z.array(event).parse(Array.isArray(events) ? events : [events]))
      applyEvent(ledger, e);
    await writeFile(path, JSON.stringify(ledger, null, 2) + "\n");
  } else if (mode === "audit") {
    const e = publicationEvent(await json(input), process.env.GITHUB_RUN_ID);
    await writeFile(path, JSON.stringify(e));
  } else if (mode === "reserve") {
    const { readActionableTriage } = await import("./triage.ts");
    const target = await readActionableTriage(input + "/target.json");
    const initial = await readBudgetLedger(input + "/budget-ledger.json");
    const limits = parseBudgetLimitsFromEnv();
    const check = evaluateBudget(initial, { limits });
    if (!check.allowed || target.retry_only) throw Error("Paid generation is not authorized");
    const entry = buildSettledBudgetEntry({
      run_id: run.parse(process.env.GITHUB_RUN_ID),
      run_attempt: z.coerce.number().int().positive().parse(process.env.GITHUB_RUN_ATTEMPT),
      provider_id: target.provider_id,
      continuation_identity: continuationIdentity(target),
      ...(target.incident_fingerprint && { incident_fingerprint: target.incident_fingerprint }),
      usage: {
        usage_known: false,
        input_tokens: null,
        output_tokens: null,
        estimated_usd: null,
        reserved_usd: check.available_run_usd,
      },
      outcome: "reserved",
    });
    await writeFile(
      path,
      JSON.stringify(
        reservation.parse({
          kind: "reserve_repair",
          inputs: repairInputs(target),
          reproduce_run: target.reproduce_run,
          feedback: target.required_feedback,
          entry,
          limits,
        }),
      ),
    );
  } else if (mode === "attempt") {
    const { verificationReceiptSchema } = await import("./verify.ts");
    const { continuationSchema } = await import("./continuation.ts");
    const { readActionableTriage } = await import("./triage.ts");
    const target = await readActionableTriage(input + "/triage-packet/target.json");
    const outcome = budgetOutcomeSchema.parse(process.env.REPAIR_OUTCOME);
    if (outcome === "deferred" || outcome === "dry_run") process.exit(0);
    async function optional(p: string) {
      try {
        return await json(input + p);
      } catch (error) {
        if (error instanceof Error && "code" in error && error.code === "ENOENT") return undefined;
        throw error;
      }
    }
    const receipt = verificationReceiptSchema.safeParse(
      await optional("/verify-out/verification-receipt.json").catch((error: unknown) => {
        if (error instanceof SyntaxError) return undefined;
        throw error;
      }),
    ).data;
    const prior = continuationSchema
      .optional()
      .parse(await optional("/triage-packet/continuation/continuation.json"));
    const patch = process.env.REPAIR_PATCH || undefined;
    const feedback =
      receipt &&
      receipt.target_sha256 === targetDigest(target) &&
      (outcome === "rejected" || outcome === "budget_rejected") &&
      receipt.patch_sha256 === patch &&
      !receipt.ok &&
      !receipt.verification_blocked &&
      (receipt.partial_replay || receipt.replayed_sources.includes(target.source_id ?? ""))
        ? receipt.partial_replay
          ? receipt.violations.join("\n")
          : receipt.validation_feedback
        : undefined;
    const e = attempt.parse({
      kind: "attempt",
      at: process.env.REPAIR_COMPLETED_AT,
      run: process.env.GITHUB_RUN_ID,
      id: continuationIdentity(target),
      inputs: repairInputs(target),
      outcome,
      patch,
      revision: process.env.REPAIR_REVISION || undefined,
      feedback: nextFeedback(patch, feedback, prior?.feedback),
      consumed: target.reproduce_run
        ? reproductionDigest(repairInputs(target))
        : prior && feedbackDigest(prior.patch_sha256, prior.feedback),
    });
    await writeFile(path, JSON.stringify(e));
  } else throw new Error("Unknown incident command");
}

if (process.argv[1] && resolve(process.argv[1]) === fileURLToPath(import.meta.url)) {
  void main().catch((error: unknown) => {
    console.error(error);
    process.exitCode = 1;
  });
}
