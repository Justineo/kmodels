import { readFile, writeFile } from "node:fs/promises";
import { resolve } from "node:path";
import { fileURLToPath } from "node:url";
import { z } from "zod";
import { sha256, stableCompactJson } from "../../src/catalog/io.ts";
import { sourceErrorMessage } from "../../src/catalog/source-failure.ts";
import { audioModel } from "../../src/catalog/regional-price-audit.ts";
import { budgetOutcomeSchema } from "./budget.ts";
import { continuationIdentity, repairInputs } from "./incident-identity.ts";
import type { TriageResult } from "./triage.ts";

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
  audit: z.literal("regional_audio").optional(),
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
  kind: z.literal("regional_audio"),
  at: iso,
  run,
  generated_at: iso.optional(),
  catalog_version: hash.optional(),
  pricing_data_version: hash.optional(),
  status: z.enum(["verified", "mismatch", "inconclusive"]),
  evidence: z.array(hash),
});
const event = z.discriminatedUnion("kind", [observation, attempt, audit]);
const record = group.extend({
  at: iso,
  run,
  refresh: run.optional(),
  refresh_attempt: z.number().optional(),
  state: z.enum(["open", "awaiting_publication", "verified"]),
  proof: run.optional(),
  published_after: iso.optional(),
});
export const incidentLedger = z.object({
  incidents: z.record(hash, record),
  attempts: z.record(hash, attempt.extend({ used: z.array(hash) })),
  audit: audit.optional(),
});
type Ledger = z.infer<typeof incidentLedger>;
type Event = z.infer<typeof event>;
const auditId = sha256("dashscope-pricing/regional_audio");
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
    const covered =
      g.source_id === "dashscope-pricing" &&
      candidates.length > 0 &&
      candidates.every(
        (c) =>
          (c.triggers ?? [c.trigger]).every((t) => t === "source_parse_failure") &&
          c.diagnostics.length > 0 &&
          c.diagnostics.every((d) => d.path.startsWith("/regional_prices/" + audioModel + "/")),
      );
    return {
      id: continuationIdentity({ ...g, candidates }),
      provider: g.provider_id,
      source: g.source_id,
      triggers: [...new Set(candidates.flatMap((c) => c.triggers ?? [c.trigger]))],
      findings: candidates.map((c) => ({
        subject: c.subject_id,
        message: sourceErrorMessage(new Error(c.message)),
        paths: c.diagnostics.map((d) => sourceErrorMessage(new Error(d.path))),
      })),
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
      ...(covered ? { audit: "regional_audio" as const } : {}),
    };
  });
  return observation.parse({ kind: "triage", at, run, refresh, refresh_attempt, groups });
}

function applyProof(state: Ledger) {
  const proof = state.audit;
  if (!proof || proof.status !== "verified" || !proof.generated_at) return;
  for (const item of Object.values(state.incidents)) {
    if (
      item.audit !== "regional_audio" ||
      proof.generated_at <= item.at ||
      (item.published_after && proof.generated_at <= item.published_after)
    )
      continue;
    item.state = "verified";
    item.proof = proof.run;
    item.blocker = "none";
    item.next = "Reopen if the source or published query regresses.";
  }
}

export function applyEvent(state: Ledger, e: Event): Ledger {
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
  } else if (!state.audit || e.at >= state.audit.at) {
    state.audit = e;
    if (e.status !== "verified")
      state.incidents[auditId] = {
        id: auditId,
        provider: "dashscope",
        source: "dashscope-pricing",
        triggers: ["published_price_audit"],
        evidence: e.evidence,
        blocker: e.status,
        next: "Recapture the official rate table and replay the published query.",
        audit: "regional_audio",
        at: e.at,
        run: e.run,
        state: "open",
      };
  }
  applyProof(state);
  return state;
}

async function main() {
  const [mode, path, input] = process.argv.slice(2);
  if (!path || !input) throw new Error("Missing incident inputs");
  const json = async (p: string): Promise<unknown> => JSON.parse(await readFile(p, "utf8"));
  if (mode === "apply") {
    const ledger = incidentLedger.parse(await json(path));
    await writeFile(
      path,
      JSON.stringify(applyEvent(ledger, event.parse(await json(input))), null, 2) + "\n",
    );
  } else if (mode === "audit") {
    const r = z
      .object({
        status: audit.shape.status,
        observed_at: iso,
        hashes: z.record(z.string(), hash),
        checks: z.array(
          z.object({
            snapshot: z.object({
              generatedAt: iso,
              coreCatalogVersion: hash,
              pricingDataVersion: hash,
            }),
          }),
        ),
      })
      .parse(await json(input));
    const e = audit.parse({
      kind: "regional_audio",
      at: r.observed_at,
      run: process.env.GITHUB_RUN_ID,
      status: r.status,
      generated_at: r.checks[0]?.snapshot.generatedAt,
      catalog_version: r.checks[0]?.snapshot.coreCatalogVersion,
      pricing_data_version: r.checks[0]?.snapshot.pricingDataVersion,
      evidence: Object.values(r.hashes),
    });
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
      at: new Date().toISOString(),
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
