import { readFile, writeFile } from "node:fs/promises";
import { resolve } from "node:path";
import { fileURLToPath } from "node:url";
import { z } from "zod";
import { sha256, stableCompactJson } from "../../src/catalog/io.ts";
import { sourceErrorMessage } from "../../src/catalog/source-failure.ts";
import { audioModel, auditRegions } from "../../src/catalog/regional-price-audit.ts";
import { auditKind, auditCase, coveredAudit } from "../publication-audits.ts";
import { budgetOutcomeSchema } from "./budget.ts";
import { continuationIdentity, repairInputs } from "./incident-identity.ts";
import type { TriageResult } from "./triage.ts";

import { catalogKinds, isCatalogReview } from "../review-registry.ts";
import { activeRules, reviewEvent, evidenceFollowup } from "../semantic-contract.ts";
const hash = z.string().regex(/^[a-f0-9]{64}$/);
const iso = z.iso.datetime();
const run = z.string().regex(/^\d+$/);
const group = z.object({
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
  id: hash,
  observation: run,
  run: run,
  at: iso,
  source: z.string(),
  provider: z.string(),
  catalog_version: hash,
  source_hash: hash,
  assets: z.array(hash).min(4).max(4),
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
const event = z.discriminatedUnion("kind", [
  observation,
  attempt,
  audit,
  relocation,
  sourceRecovery,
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
  run,
  refresh: run.optional(),
  refresh_attempt: z.number().optional(),
  state: z.enum(["open", "awaiting_publication", "verified"]),
  proof: run.optional(),
  published_after: iso.optional(),
  audited_snapshot_at: iso.optional(),
  recovery: sourceRecovery.optional(),
});
export const incidentLedger = z
  .object({
    incidents: z.record(hash, record),
    declarations: z.record(z.string(), learned).optional(),
    reviews: z.record(z.string(), reviewEvent).optional(),
    attempts: z.record(hash, attempt.extend({ used: z.array(hash) })),
    audit: audit.optional(), // Migrate the first, single-audit ledger on read.
    audits: z.partialRecord(auditKind, audit).optional(),
  })
  .transform(({ audit: previous, audits, ...state }) => ({
    ...state,
    audits: Object.assign<Record<string, z.infer<typeof audit>>, typeof audits>(
      previous ? { [previous.kind]: previous } : {},
      audits,
    ),
  }));
type Ledger = z.infer<typeof incidentLedger>;
type Event = z.infer<typeof event>;

// A quarantine can repeat the same failed source assertion under provider and pricing validation.
export function recoveryTargets(ledger: Ledger, provider: string) {
  const open = Object.values(ledger.incidents).filter(
    (i) =>
      i.provider === provider && i.state === "open" && !i.audit && !i.published_after && i.refresh,
  );
  return open.flatMap((i) => {
    if (
      !i.source ||
      i.triggers.length !== 1 ||
      i.triggers[0] !== "source_parse_failure" ||
      i.findings?.length !== 1 ||
      !i.findings[0]?.message.includes("count_outside_bounds at / (") ||
      !i.evidence.length
    )
      return [];
    const source = i.source,
      message = i.findings[0].message;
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
            p.refresh === i.refresh &&
            p.run === i.run &&
            p.triggers.length &&
            p.triggers.every((t) => t === "provider_validation" || t === "pricing_validation") &&
            p.findings?.length &&
            p.findings.every((f) => f.message === message),
        );
    return [i, ...related].map((item) => ({ item, source, original: i.evidence }));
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

export const feedbackDigest = (patch: string, feedback: string) =>
  sha256(stableCompactJson([patch, feedback]));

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
    const findings = candidates.map((c) => ({
      subject: c.subject_id,
      message: sourceErrorMessage(new Error(c.message)),
      paths: c.diagnostics.map((d) => sourceErrorMessage(new Error(d.path))),
    }));
    const covered = coveredAudit(g.provider_id, g.source_id, findings, triggers);
    return {
      id: continuationIdentity({ ...g, candidates }),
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
          : g.reason === "acquisition_limit"
            ? "Review the measured response size and recapture within the approved limit."
            : (g.detail ?? "Inspect the bound refresh evidence."),
      ...(covered ? { audit: covered } : {}),
    };
  });
  return observation.parse({ kind: "triage", at, run, refresh, refresh_attempt, groups });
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
    if (item.findings?.some((f) => f.paths.some((p) => !paths.includes(p)))) continue;
    item.audit = kind;
    item.state = "verified";
    item.proof = proof.run;
    item.blocker = "none";
    item.next = "Reopen if the source or published query regresses.";
  }
}

export function applyEvent(state: Ledger, e: Event): Ledger {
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
      ((e.refuted || e.verified_input) && !e.document) ||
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
      if (e.verified_input) {
        finding.decision = "confirmed";
        finding.verified_input = e.verified_input;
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
  if (e.kind === "source_recovery") {
    const item = state.incidents[e.id];
    if (
      item?.state === "open" &&
      item.run === e.observation &&
      item.at < e.at &&
      item.provider === e.provider &&
      !item.published_after
    ) {
      item.state = "verified";
      item.proof = e.run;
      item.recovery = e;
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
        (previous.at > e.at || (previous.at === e.at && BigInt(previous.run) >= BigInt(e.run)))
      )
        continue;
      state.incidents[g.id] = {
        ...g,
        at: e.at,
        run: e.run,
        refresh: e.refresh,
        refresh_attempt: e.refresh_attempt,
        state: "open",
        ...(previous?.published_after ? { published_after: previous.published_after } : {}),
      };
    }
  } else if (e.kind === "attempt") {
    const prev = state.attempts[e.inputs];
    const used = [...new Set([...(prev?.used ?? []), ...(e.consumed ? [e.consumed] : [])])];
    state.attempts[e.inputs] = prev && prev.at > e.at ? { ...prev, used } : { ...e, used };
    const item = state.incidents[e.id];
    if (
      item &&
      e.outcome === "auto_push" &&
      (!item.published_after || e.at > item.published_after)
    ) {
      item.state = "awaiting_publication";
      item.published_after = e.at;
      delete item.proof;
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
    const receipt = verificationReceiptSchema
      .optional()
      .parse(await optional("/verify-out/verification-receipt.json"));
    const prior = continuationSchema
      .optional()
      .parse(await optional("/triage-packet/continuation/continuation.json"));
    const patch = process.env.REPAIR_PATCH || undefined;
    const feedback =
      receipt &&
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
      feedback: patch && feedback ? feedbackDigest(patch, feedback) : undefined,
      consumed: prior && feedbackDigest(prior.patch_sha256, prior.feedback),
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
