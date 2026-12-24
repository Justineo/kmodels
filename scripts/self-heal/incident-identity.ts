import { sha256, stableCompactJson } from "../../src/catalog/io.ts";
import { sourceErrorMessage } from "../../src/catalog/source-failure.ts";
import { manifests } from "../../src/catalog/manifests.ts";
import type { SelfHealTarget } from "./triage.ts";
import type { incidentLedger } from "./incidents.ts";
import type { z } from "zod";

type Attempt = z.infer<typeof incidentLedger>["attempts"][string];

export function supersededObservation(
  previous: z.infer<typeof incidentLedger>["incidents"][string],
  at: string,
): boolean {
  return (
    previous.at > at ||
    (previous.last_failed_at !== undefined && previous.last_failed_at >= at) ||
    (previous.published_after !== undefined && previous.published_after >= at) ||
    (previous.recovery !== undefined && previous.recovery.at >= at) ||
    (previous.state === "verified" && previous.at === at)
  );
}

const REDACTION_PLACEHOLDER_PATTERN = /\[(?:source|resource|account|identity|credential)\]/;
export const feedbackDigest = (patch: string, feedback: string) =>
  sha256(stableCompactJson([patch, feedback]));

export function nextFeedback(
  patch: string | undefined,
  feedback: string | undefined,
  previous?: string,
) {
  return patch && feedback && feedback !== previous ? feedbackDigest(patch, feedback) : undefined;
}

// A session that produced no proposal cannot yield verifier feedback. Allow
// one independent reproduction per repair input, never one per refresh.
export const reproductionDigest = (inputs: string) => sha256("reproduction/" + inputs);

export function canReproduce(last: Attempt, observed: string, windowHours: number) {
  return (
    (last.outcome === "no_patch" || last.outcome === "generate_failed") &&
    !last.patch &&
    !last.feedback &&
    !last.used.includes(reproductionDigest(last.inputs)) &&
    Date.parse(observed) >= Date.parse(last.at) + windowHours * 3_600_000
  );
}

// A retry may keep the same diagnostic while the exact evidence or context changes.
export const targetDigest = (target: SelfHealTarget) => sha256(stableCompactJson(target));
/**
 * Inspect raw (pre-whitespace-collapse) message text so 1,024-char truncation by `sourceErrorMessage`
 * or redaction placeholders (`[source]`, etc.) are detected identically across triage, generate, and verify.
 */
export function mayBeRedactedOrTruncatedMessage(raw: string): boolean {
  const sanitized = sourceErrorMessage(new Error(raw));
  return (
    raw.length >= 1024 ||
    sanitized.length >= 1024 ||
    REDACTION_PLACEHOLDER_PATTERN.test(raw) ||
    REDACTION_PLACEHOLDER_PATTERN.test(sanitized)
  );
}

export function primaryCandidateMessage(message: string): string {
  let primary = message;
  for (const marker of [
    " Missing reviewed source contracts:",
    " The source contains unresolved contract evidence",
    " Provider validation:",
  ]) {
    const idx = primary.indexOf(marker);
    if (idx >= 0) primary = primary.slice(0, idx);
  }
  return primary;
}

// Capture bytes, sample order, affected counts and checkout revision can change while the
// same failed source contract still needs repair. The current packet owns the final replay.
export function continuationIdentity(
  target: Pick<SelfHealTarget, "provider_id" | "source_id" | "candidates">,
): string {
  const obligations = target.candidates
    .map((candidate) => {
      const triggers = [...(candidate.triggers ?? [candidate.trigger])].sort();
      const reasons = Object.keys(candidate.reconciliation_reasons ?? {}).sort();
      const diagnostics = [
        ...new Set(
          candidate.diagnostics.map((d) =>
            stableCompactJson([
              d.kind,
              d.path,
              d.disposition ?? null,
              d.expected ?? null,
              d.observed ?? null,
            ]),
          ),
        ),
      ].sort();
      const primary = primaryCandidateMessage(candidate.message);
      const message =
        triggers.includes("source_parse_failure") || (!reasons.length && !diagnostics.length)
          ? (candidate.error_fingerprint ??
            (mayBeRedactedOrTruncatedMessage(primary) ? [primary, candidate.source_hash] : primary))
          : undefined;
      return stableCompactJson([
        candidate.subject_id,
        triggers,
        reasons,
        diagnostics,
        ...(candidate.repair_subjects_sha256
          ? [{ repair_subjects_sha256: candidate.repair_subjects_sha256 }]
          : []),
        ...(candidate.pricing_obligations
          ? [sha256(stableCompactJson(candidate.pricing_obligations))]
          : []),
        // Retry counters and page numbers identify observations, not separate outages.
        candidate.acquisition_issue ?? message ?? null,
      ]);
    })
    .sort();
  return sha256(stableCompactJson([target.provider_id, target.source_id, obligations]));
}

export function activeAttempt(last: Attempt | undefined, observed: string | undefined) {
  if (
    last?.outcome === "auto_push" &&
    last.resolved_snapshot_at &&
    observed &&
    Date.parse(observed) > Date.parse(last.resolved_snapshot_at)
  )
    return undefined;
  return last;
}

// Unrelated repository changes cannot fund another attempt for the same extractor and defect.
export function repairInputs(
  target: Pick<SelfHealTarget, "provider_id" | "source_id" | "candidates">,
) {
  const sources = manifests.find((m) => m.provider.id === target.provider_id)?.sources ?? [];
  const versions = sources
    .filter((s) => !target.source_id || s.id === target.source_id)
    .map((s) => [s.id, s.extractorVersion]);
  return sha256(stableCompactJson([continuationIdentity(target), versions]));
}
