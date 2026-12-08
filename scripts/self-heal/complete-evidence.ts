import { writeFile } from "node:fs/promises";
import { join, resolve } from "node:path";
import { fileURLToPath } from "node:url";
import { z } from "zod";
import { repairEvidenceId } from "../../src/catalog/catalog-repair.ts";
import { fetchSource } from "../../src/catalog/fetch.ts";
import { sha256 } from "../../src/catalog/io.ts";
import { readRepairReceipt, receiptBody } from "../../src/catalog/repair-receipt.ts";
import {
  assertAcquisitionExtension,
  completeAcquisition,
  replayAcquisition,
} from "../../src/catalog/transport/repair-replay.ts";
import { verifiedCatalogEvidence } from "../replay-catalog-evidence.ts";
import { boundReplayArgs, evaluateBeforeAfterReplay, runReplay } from "./gate.ts";
import { assertOutsideRepo, runGit } from "./runtime.ts";
import {
  boundEvidenceFileSchema,
  readActionableTriage,
  replayContextRequirementError,
} from "./triage.ts";

const digest = z.string().regex(/^[0-9a-f]{64}$/);
const completionSchema = z.object({
  completed_from: z.strictObject({
    evidence_sha256: digest,
    source_hash: digest,
    completed_at: z.iso.datetime({ offset: true }),
  }),
});

async function boundAcquisition(sourceId: string, packetDir: string) {
  const target = await readActionableTriage(join(packetDir, "target.json"));
  const candidates = target.candidates.filter((item) => repairEvidenceId(item) === sourceId);
  const entries = target.evidence_files
    .map((entry) => boundEvidenceFileSchema.parse(entry))
    .filter(
      (entry) =>
        entry.source_id === sourceId &&
        candidates.some(
          (candidate) =>
            (candidate.triggers ?? [candidate.trigger]).includes("source_parse_failure") &&
            candidate.source_hash === entry.source_hash,
        ),
    );
  const entry = entries[0];
  if (entries.length !== 1 || entry === undefined)
    throw new Error("Expected one exact acquisition capture bound to a source parse failure");
  const requirement = replayContextRequirementError(sourceId, entry);
  if (requirement !== undefined) throw new Error(requirement);
  const bound = boundReplayArgs(entry, join(packetDir, "evidence"));
  if (!bound.ok) throw new Error(bound.violation);
  const path = bound.args[2];
  if (path === undefined) throw new Error("Missing bound evidence path");
  const original = await readRepairReceipt(path);
  if (
    sha256(original.raw) !== entry.sha256 ||
    (typeof original.value === "object" &&
      original.value !== null &&
      "completed_from" in original.value)
  )
    throw new Error("Expected the immutable original refresh capture");
  const { manifest, source, evidence } = verifiedCatalogEvidence(sourceId, original.value);
  if (
    manifest.provider.id !== target.provider_id ||
    evidence.scope !== "acquisition" ||
    evidence.source_hash !== entry.source_hash
  )
    throw new Error("Original acquisition does not match triage");
  return { entry, bound, candidates, source, evidence };
}

/** Run only on a maintainer-reviewed checkout, not in the agent or publication jobs. */
export async function completeReviewedEvidence(sourceId: string, packetDir: string, output: string) {
  assertOutsideRepo(process.cwd(), output, "Completed evidence");
  if (!output.endsWith(".json")) throw new Error("Completed evidence requires a .json output");
  const { entry, source, evidence } = await boundAcquisition(sourceId, packetDir);
  const acquire = (ids: readonly string[]) => fetchSource(source, undefined, ids);
  const { result, trace } = await completeAcquisition(source, evidence.body, acquire);
  const offline = await replayAcquisition(source, trace, acquire);
  if (
    result.contentHash !== offline.contentHash ||
    result.dependencyFailures?.length ||
    offline.dependencyFailures?.length
  )
    throw new Error("Completed acquisition is not fully reproducible");
  const { body: _body, ...metadata } = evidence;
  const receipt = JSON.stringify({
    ...metadata,
    source_hash: sha256(trace),
    completed_from: {
      evidence_sha256: entry.sha256,
      source_hash: entry.source_hash,
      completed_at: new Date().toISOString(),
    },
    ...receiptBody(trace),
  });
  await writeFile(output, receipt, { flag: "wx" });
  return { path: resolve(output), sha256: sha256(receipt) };
}

/** Reuse the ordinary comparison policy; a completion is never an auto-push receipt. */
export async function verifyReviewedCompletion(
  sourceId: string,
  packetDir: string,
  completedPath: string,
  completedSha256: string,
  baselineDir: string,
  baselineSha: string,
) {
  if (
    !/^[a-f0-9]{40}$/.test(baselineSha) ||
    runGit(["rev-parse", "HEAD"], baselineDir).trim() !== baselineSha ||
    runGit(["status", "--porcelain"], baselineDir).trim() !== ""
  )
    throw new Error("Baseline must be a clean checkout at the original run commit");
  const { entry, bound, candidates, evidence } = await boundAcquisition(sourceId, packetDir);
  const completed = await readRepairReceipt(completedPath);
  if (sha256(completed.raw) !== digest.parse(completedSha256))
    throw new Error("Completed evidence SHA-256 mismatch");
  const { completed_from: origin } = completionSchema.parse(completed.value);
  const { evidence: extension } = verifiedCatalogEvidence(sourceId, completed.value);
  if (
    origin.evidence_sha256 !== entry.sha256 ||
    origin.source_hash !== entry.source_hash ||
    extension.scope !== "acquisition" ||
    extension.observed_at !== evidence.observed_at
  )
    throw new Error("Completion does not bind the original acquisition");
  assertAcquisitionExtension(evidence.body, extension.body);
  const baseline = runReplay(bound.args, baselineDir);
  const candidate = runReplay(
    [...bound.args.slice(0, 2), resolve(completedPath), ...bound.args.slice(3)],
    process.cwd(),
  );
  if (baseline.error !== undefined || candidate.error !== undefined)
    throw new Error("Offline replay process failed");
  const comparison = evaluateBeforeAfterReplay({
    sourceId,
    baseline,
    candidate,
    targetCandidates: candidates,
  });
  if (!comparison.ok) throw new Error(comparison.reason ?? "Before/after replay failed");
  const summary = z
    .object({
      source_id: z.literal(sourceId),
      source_hash: z.literal(extension.source_hash),
      observed_at: z.literal(evidence.observed_at),
    })
    .parse(JSON.parse(candidate.stdout));
  const rechecked = boundReplayArgs(entry, join(packetDir, "evidence"));
  if (!rechecked.ok) throw new Error(rechecked.violation);
  if (sha256((await readRepairReceipt(completedPath)).raw) !== completedSha256)
    throw new Error("Completed evidence changed during replay");
  return { ...comparison, source_hash: summary.source_hash };
}

if (process.argv[1] !== undefined && resolve(process.argv[1]) === fileURLToPath(import.meta.url)) {
  const [command, sourceId, packetDir, output, hash, baselineDir, baselineSha, extra] =
    process.argv.slice(2);
  if (
    command === "complete" &&
    sourceId !== undefined &&
    packetDir !== undefined &&
    output !== undefined &&
    hash === undefined
  ) {
    console.log(JSON.stringify(await completeReviewedEvidence(sourceId, packetDir, output)));
  } else if (
    command === "verify" &&
    sourceId !== undefined &&
    packetDir !== undefined &&
    output !== undefined &&
    hash !== undefined &&
    baselineDir !== undefined &&
    baselineSha !== undefined &&
    extra === undefined
  ) {
    console.log(
      JSON.stringify(
        await verifyReviewedCompletion(sourceId, packetDir, output, hash, baselineDir, baselineSha),
      ),
    );
  } else {
    throw new Error(
      "Usage: complete-evidence.ts complete SOURCE_ID PACKET_DIR OUTPUT_JSON or " +
        "verify SOURCE_ID PACKET_DIR COMPLETED_JSON SHA256 BASELINE_DIR BASELINE_SHA",
    );
  }
}
