import { execFileSync } from "node:child_process";
import { mkdir, mkdtemp, rm, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join, resolve } from "node:path";
import { fileURLToPath } from "node:url";
import { stripVTControlCharacters } from "node:util";
import { z } from "zod";
import { sha256 } from "../../src/catalog/io.ts";
import { interruptedProposal, readBudgetLedger, type BudgetUsageEntry } from "./budget.ts";
import { continuationSchema } from "./continuation.ts";
import { proposalSchema, usageReportSchema } from "./generate.ts";
import {
  auditDiffSafety,
  classifyChangedPaths,
  extractorVersionFeedback,
  parsePatchPaths,
} from "./gate.ts";
import { runGit, SELF_HEAL_MAX_BUFFER } from "./runtime.ts";
import { continuationIdentity, feedbackDigest, targetDigest } from "./incident-identity.ts";
import { readActionableTriage, type SelfHealTarget } from "./triage.ts";
import { verificationReceiptSchema } from "./verify.ts";

const artifactSchema = z.object({
  id: z.number().int().positive(),
  name: z.string(),
  expired: z.boolean(),
});
function github(args: string[]) {
  return execFileSync("gh", ["api", ...args], { maxBuffer: SELF_HEAL_MAX_BUFFER });
}

// Fetch by immutable artifact ID. Extract only named members into caller-chosen paths.
async function archive(id: number, dir: string) {
  const path = join(dir, `${id}.zip`);
  await writeFile(path, github([`repos/{owner}/{repo}/actions/artifacts/${id}/zip`]));
  const members = execFileSync("unzip", ["-Z1", path], {
    encoding: "utf8",
    maxBuffer: SELF_HEAL_MAX_BUFFER,
  }).split("\n");
  return {
    members,
    read: (member: string) =>
      execFileSync("unzip", ["-p", path, member], { maxBuffer: SELF_HEAL_MAX_BUFFER }),
  };
}

function artifactsFor(artifacts: z.infer<typeof artifactSchema>[], kind: string, run: string) {
  const pattern = new RegExp(`^self-heal-${kind}-${run}-([1-9][0-9]*)$`);
  return artifacts
    .flatMap(({ name, id, expired }) => {
      const match = pattern.exec(name);
      return !expired && match ? [{ id, attempt: Number(match[1]) }] : [];
    })
    .sort((a, b) => b.attempt - a.attempt);
}

function listArtifacts(run: string) {
  return z
    .array(z.object({ artifacts: z.array(artifactSchema) }))
    .parse(
      JSON.parse(
        github([
          "--paginate",
          "--slurp",
          `repos/{owner}/{repo}/actions/runs/${run}/artifacts?per_page=100`,
        ]).toString(),
      ),
    )
    .flatMap((page) => page.artifacts);
}

// Prepare inputs for a new isolated verification. The old receipt never authorizes publication
// on the new base, even if the only intervening change was a catalog snapshot.
async function restoreInterruptedProposal(
  entry: BudgetUsageEntry,
  target: SelfHealTarget,
  packet: string,
  temp: string,
  cwd: string,
): Promise<boolean> {
  const run = entry.run_id;
  if (!/^\d+$/.test(run)) return false;
  const attempt = entry.run_attempt ?? 1;
  const artifacts = listArtifacts(run);
  const original = artifactsFor(artifacts, "proposal", run).find((a) => a.attempt === attempt);
  const triage = artifactsFor(artifacts, "triage", run).find((a) => a.attempt <= attempt);
  if (!original || !triage) return false;
  const priorFile = join(temp, "prior-target.json");
  await writeFile(priorFile, (await archive(triage.id, temp)).read("target.json"));
  const prior = await readActionableTriage(priorFile);
  if (
    prior.incident_fingerprint !== entry.incident_fingerprint ||
    prior.provider_id !== target.provider_id ||
    continuationIdentity(prior) !== continuationIdentity(target)
  )
    return false;
  const member = await archive(original.id, temp);
  const proposal = proposalSchema.parse(JSON.parse(member.read("proposal.json").toString()));
  const bytes = member.read("candidate.patch");
  const patch = bytes.toString("utf8");
  if (
    proposal.provider_id !== prior.provider_id ||
    proposal.trigger_run_id !== prior.trigger_run_id ||
    proposal.trigger_run_attempt !== prior.trigger_run_attempt ||
    sha256(bytes) !== proposal.patch_sha256 ||
    JSON.stringify(parsePatchPaths(patch)) !== JSON.stringify([...proposal.changed_files].sort())
  )
    throw new Error(`Misbound interrupted proposal for run ${run}`);
  if (
    classifyChangedPaths(proposal.changed_files, target.provider_id, { repoRoot: cwd }).mode ===
      "rejected" ||
    auditDiffSafety(patch).length
  )
    return false;
  const path = join(temp, "candidate.patch");
  await writeFile(path, bytes);
  try {
    runGit(["apply", "--check", path], cwd);
  } catch (error) {
    const feedback = error instanceof Error ? error.message : String(error);
    if (
      !/patch does not apply|patch failed|already exists|does not exist|No such file/i.test(
        feedback,
      )
    )
      throw error;
    if (target.retry_only) return false;
    const dir = join(packet, "continuation");
    await mkdir(dir, { recursive: true });
    const metadata = continuationSchema.parse({
      run_id: run,
      attempt,
      incident: continuationIdentity(target),
      patch_sha256: proposal.patch_sha256,
      changed_files: proposal.changed_files,
      feedback,
    });
    await writeFile(join(dir, "continuation.json"), JSON.stringify(metadata));
    await writeFile(join(dir, "candidate.patch"), bytes);
    console.error(`Retained interrupted proposal ${run} for porting onto current main`);
    return true;
  }
  const dest = join(packet, "retry-proposal");
  await mkdir(dest);
  const rebound = proposalSchema.parse({
    ...proposal,
    base_sha: runGit(["rev-parse", "HEAD"], cwd).trim(),
    trigger_run_id: target.trigger_run_id,
    trigger_run_attempt: target.trigger_run_attempt,
  });
  const usage = usageReportSchema.parse({
    status: "patch_ready",
    attempts: 0,
    usage_known: true,
    input_tokens: 0,
    output_tokens: 0,
    estimated_usd: 0,
  });
  await Promise.all([
    writeFile(join(dest, "candidate.patch"), bytes),
    writeFile(join(dest, "proposal.json"), JSON.stringify(rebound)),
    writeFile(join(dest, "usage.json"), JSON.stringify(usage)),
  ]);
  console.error(
    `Reusing candidate from run ${run}, attempt ${attempt} for verification on ${rebound.base_sha}`,
  );
  return true;
}

function verificationFeedback(run: string, attempt: number) {
  const route = `repos/{owner}/{repo}/actions/runs/${run}/attempts/${attempt}/jobs?per_page=100`;
  const pages = z
    .array(
      z.object({ jobs: z.array(z.object({ id: z.number().int().positive(), name: z.string() })) }),
    )
    .parse(JSON.parse(github(["--paginate", "--slurp", route]).toString()));
  const job = pages.flatMap((p) => p.jobs).find((j) => j.name === "verify");
  if (!job) throw new Error(`Missing verify job for run ${run} attempt ${attempt}`);
  const annotations = z
    .array(
      z.array(
        z.object({
          path: z.string(),
          start_line: z.number().nullable(),
          title: z.string().nullable(),
          message: z.string().nullable(),
          annotation_level: z.string(),
        }),
      ),
    )
    .parse(
      JSON.parse(
        github([
          "--paginate",
          "--slurp",
          `repos/{owner}/{repo}/check-runs/${job.id}/annotations?per_page=100`,
        ]).toString(),
      ),
    )
    .flat();
  const failures = annotations.filter(
    (a) => a.annotation_level === "failure" && a.path !== ".github",
  );
  if (failures.length) {
    // Show the identity of each failing assertion before any one large expected/received diff.
    return [
      ...failures.map((a) => `${a.path}:${a.start_line ?? 1} ${a.title ?? ""}`),
      ...failures.map((a) => `${a.path}: ${a.message?.slice(0, 2000) ?? ""}`),
    ]
      .join("\n")
      .slice(0, 12000);
  }
  // Validators other than Vitest may emit plain output without check annotations.
  const log = stripVTControlCharacters(
    github([
      "--allow-escape-sequences",
      `repos/{owner}/{repo}/actions/jobs/${job.id}/logs`,
    ]).toString(),
  );
  const end = log.lastIndexOf("validate-changes failed");
  return (
    (end < 0 ? log : log.slice(0, end))
      .split("\n")
      .filter((line) => /\b(?:error|failed|FAIL|expected)\b/i.test(line))
      .slice(-32)
      .join("\n")
      .slice(-8000) || `validate-changes failed in verify job ${job.id}`
  );
}

export class MissingVerifiedFeedback extends Error {}

export async function restorePriorProposal(
  packet: string,
  ledgerPath: string,
  cwd = process.cwd(),
): Promise<void> {
  const target = await readActionableTriage(join(packet, "target.json"));
  if (target.reproduce_run) return;
  const identity = continuationIdentity(target);
  const ledger = await readBudgetLedger(ledgerPath);
  // A published solution ends the search for edits to port, even if that incident recurs.
  const published = ledger.entries.reduce(
    (latest, entry) =>
      entry.outcome === "auto_push" && entry.continuation_identity === identity
        ? Math.max(latest, Date.parse(entry.recorded_at))
        : latest,
    0,
  );
  const scopedPricing = target.candidates.some((c) => c.repair_subjects_sha256);
  const entries = ledger.entries
    .filter(
      (entry) =>
        (entry.outcome === "rejected" || entry.outcome === "budget_rejected") &&
        Date.parse(entry.recorded_at) > published &&
        (entry.continuation_identity === identity ||
          (!entry.continuation_identity && !scopedPricing)) &&
        entry.provider_id === target.provider_id &&
        /^\d+$/.test(entry.run_id),
    )
    .sort((a, b) => Date.parse(b.recorded_at) - Date.parse(a.recorded_at));
  const temp = await mkdtemp(join(tmpdir(), "kmodels-prior-proposal-"));
  const dest = join(packet, "continuation");
  const excluded = new Set<string>();
  let retained: { metadata: z.infer<typeof continuationSchema>; bytes: Buffer } | undefined;
  try {
    await rm(join(packet, "retry-proposal"), { recursive: true, force: true });
    const interrupted = interruptedProposal(ledger, target.incident_fingerprint, identity);
    if (
      !target.required_feedback &&
      interrupted &&
      (await restoreInterruptedProposal(interrupted, target, packet, temp, cwd))
    )
      return;
    if (target.retry_only)
      throw new MissingVerifiedFeedback(
        "Interrupted proposal is unavailable for independent verification.",
      );
    history: for (const entry of entries) {
      const run = entry.run_id;
      const generation = entry.run_attempt ?? 1;
      const artifacts = listArtifacts(run);
      const proposalArtifact = artifactsFor(artifacts, "proposal", run).find(
        (a) => a.attempt === generation,
      );
      const triage = artifactsFor(artifacts, "triage", run).find((a) => a.attempt <= generation);
      const verifications = artifactsFor(artifacts, "verify", run).filter(
        (a) => a.attempt >= generation,
      );
      if (!proposalArtifact || !triage || !verifications.length) continue;
      const targetFile = join(temp, "target.json");
      await writeFile(targetFile, (await archive(triage.id, temp)).read("target.json"));
      const prior = await readActionableTriage(targetFile);
      if (identity !== continuationIdentity(prior)) continue;
      const member = await archive(proposalArtifact.id, temp);
      if (!member.members.includes("proposal.json") && !member.members.includes("candidate.patch"))
        continue;
      const proposal = proposalSchema.parse(JSON.parse(member.read("proposal.json").toString()));
      if (excluded.has(proposal.patch_sha256)) continue;
      if (
        proposal.provider_id !== prior.provider_id ||
        proposal.trigger_run_id !== prior.trigger_run_id ||
        proposal.trigger_run_attempt !== prior.trigger_run_attempt
      )
        throw new Error(`Misbound proposal for run ${run}`);
      for (const verification of verifications) {
        const receipt = verificationReceiptSchema.parse(
          JSON.parse(
            (await archive(verification.id, temp)).read("verification-receipt.json").toString(),
          ),
        );
        if (
          receipt.patch_sha256 !== proposal.patch_sha256 ||
          (receipt.target_sha256 !== undefined && receipt.target_sha256 !== targetDigest(prior)) ||
          receipt.base_sha !== proposal.base_sha ||
          receipt.provider_id !== proposal.provider_id ||
          receipt.trigger_run_id !== proposal.trigger_run_id ||
          receipt.trigger_run_attempt !== proposal.trigger_run_attempt ||
          receipt.verification_blocked
        )
          continue;
        // Only a complete replay can leave version or validation work for the next session.
        // Partial receipts explicitly attest improvement with no sibling regression.
        const [violation] = receipt.violations;
        const replayPassed =
          prior.source_id &&
          receipt.replayed_sources.includes(prior.source_id) &&
          receipt.violations.length === 1 &&
          (violation === "validate-changes failed" ||
            (violation === extractorVersionFeedback(prior.source_id) &&
              receipt.validation_feedback === violation));
        if (
          receipt.ok ||
          receipt.mode !== "rejected" ||
          !prior.source_id ||
          (!receipt.partial_replay && !replayPassed)
        ) {
          excluded.add(receipt.patch_sha256);
          break;
        }
        if (receipt.partial_replay && retained) break;
        const bytes = member.read("candidate.patch");
        if (
          sha256(bytes) !== receipt.patch_sha256 ||
          JSON.stringify([...receipt.changed_files].sort()) !==
            JSON.stringify([...proposal.changed_files].sort())
        )
          throw new Error(
            `Verification receipt does not bind candidate bytes and files for run ${run}`,
          );
        if (
          classifyChangedPaths(receipt.changed_files, prior.provider_id).mode === "rejected" ||
          auditDiffSafety(bytes.toString("utf8")).length
        ) {
          excluded.add(receipt.patch_sha256);
          break;
        }
        const metadata = continuationSchema.parse({
          run_id: run,
          attempt: generation,
          incident: identity,
          patch_sha256: receipt.patch_sha256,
          changed_files: receipt.changed_files,
          feedback: receipt.partial_replay
            ? receipt.violations.join("\n")
            : (receipt.validation_feedback ?? verificationFeedback(run, verification.attempt)),
        });
        if (
          target.required_feedback &&
          feedbackDigest(metadata.patch_sha256, metadata.feedback) !== target.required_feedback
        )
          continue;
        retained = { metadata, bytes };
        if (!receipt.partial_replay) break history;
        break;
      }
    }
    if (target.required_feedback && !retained) {
      throw new MissingVerifiedFeedback(
        "The exact verified continuation is unavailable. No paid retry is permitted.",
      );
    }
    if (retained) {
      await mkdir(dest, { recursive: true });
      await writeFile(join(dest, "candidate.patch"), retained.bytes);
      await writeFile(join(dest, "continuation.json"), JSON.stringify(retained.metadata));
      console.error(
        `Retained replay-proven patch from run ${retained.metadata.run_id}, generation ${retained.metadata.attempt}`,
      );
    } else {
      await rm(join(dest, "continuation.json"), { force: true });
      await rm(join(dest, "candidate.patch"), { force: true });
    }
  } finally {
    await rm(temp, { recursive: true, force: true });
  }
}

if (process.argv[1] && resolve(process.argv[1]) === fileURLToPath(import.meta.url)) {
  const [packet, ledger] = process.argv.slice(2);
  if (!packet || !ledger)
    throw new Error("Expected triage packet directory and budget ledger path");
  await restorePriorProposal(packet, ledger);
}
