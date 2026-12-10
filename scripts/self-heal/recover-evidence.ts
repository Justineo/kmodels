import { mkdir, writeFile } from "node:fs/promises";
import { join } from "node:path";
import { gzipSync } from "node:zlib";
import { fetchSource } from "../../src/catalog/fetch.ts";
import { sha256 } from "../../src/catalog/io.ts";
import { reviewedPublicSource } from "../../src/catalog/public-evidence.ts";
import { receiptBody } from "../../src/catalog/repair-receipt.ts";
import { sourceErrorMessage } from "../../src/catalog/source-failure.ts";
import { inspectTargetReplayReadiness, type SkippedProvider } from "./triage.ts";

export async function recoverSourceEvidence(
  groups: readonly SkippedProvider[],
  evidenceDir: string,
  investigationDir: string,
) {
  const outcomes = [];
  for (const group of groups) {
    const id = group.source_id,
      candidates = group.candidates ?? [];
    if (
      !id ||
      !candidates.length ||
      !["missing_evidence", "discovery_review"].includes(group.reason)
    )
      continue;
    const original = candidates[0]?.source_hash;
    if (!original || candidates.some((c) => c.source_hash !== original || c.source_id !== id))
      continue;
    const index = group.reason === "discovery_review";
    const readiness = inspectTargetReplayReadiness(candidates, group.evidence_files ?? []);
    if (
      !index &&
      (readiness.unsupportedTriggers.length ||
        readiness.contextErrors.length ||
        !readiness.missingSourceIds.includes(id))
    )
      continue;
    try {
      const source = reviewedPublicSource(id, index ? "--index" : undefined);
      const result = await fetchSource(source);
      const hash = sha256(result.body);
      const scope = index ? "index" : "source";
      const receipt = {
        scope,
        source_id: id,
        source_url: source.url,
        source_hash: hash,
        observed_at: new Date().toISOString(),
        ...receiptBody(result.body),
      };
      const matched = !index && hash === original && !result.dependencyFailures?.length;
      const directory = matched ? evidenceDir : investigationDir;
      await mkdir(directory, { recursive: true });
      await writeFile(
        join(directory, id + "-" + scope + "-" + hash + ".json.gz"),
        gzipSync(JSON.stringify(receipt)),
        { flag: "wx" },
      );
      outcomes.push({
        source: id,
        original,
        current: hash,
        outcome: matched ? "recovered" : index ? "fresh_index" : "changed_or_incomplete",
      });
    } catch (error) {
      outcomes.push({
        source: id,
        original,
        outcome: "deferred",
        reason: sourceErrorMessage(error),
      });
    }
  }
  return outcomes;
}
