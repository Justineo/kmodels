import { existsSync } from "node:fs";
import { readFile } from "node:fs/promises";
import { join } from "node:path";
import { gunzipSync } from "node:zlib";
import { z } from "zod";
import { sha256 } from "../src/catalog/io.ts";
import { catalogRepairCandidates } from "../src/catalog/catalog-repair.ts";
import { incidentLedger } from "./self-heal/incidents.ts";
import { maintenanceHealth } from "./self-heal/health.ts";
import {
  evidenceMeta,
  packetSchema,
  pendingFollowup,
  readArchive,
  reviewEvidence,
} from "./self-heal/semantic-review.ts";
import { selectSelfHealTarget } from "./self-heal/triage.ts";
import { IneligibleReviewSource, verifyWitnesses, witnessSchema } from "./independent-evidence.ts";
import { repeatedDocuments } from "./self-heal/research-links.ts";
import { isCatalogReview } from "./review-registry.ts";

const json = async (file: string): Promise<unknown> => JSON.parse(await readFile(file, "utf8"));

// Check the input independently of the reader under repair. An altered archive
// is not evidence of a reader defect and may never authorize model spending.
export async function archiveProbe(root: string, history: unknown) {
  const ledger = incidentLedger.parse(history);
  const input = packetSchema.parse(await json(join(root, "packet.json")));
  const review = ledger.reviews?.[input.reservation.run];
  if (!review || review.state !== "completed" || sha256(input.input) !== review.sample)
    throw Error("Unbound review sample");
  const dir = join(root, review.audit);
  const { hashes, source, kind } = evidenceMeta.parse(await json(join(dir, "result.json")));
  if (kind !== review.audit || reviewEvidence(hashes, input.catalog_evidence) !== review.evidence)
    throw Error("Unbound review hashes");
  for (const file of ["guide", "models", "provider", "witnesses"] as const) {
    if (file === "witnesses" && !hashes[file]) continue;
    if (sha256(await readFile(join(dir, file), "utf8")) !== hashes[file])
      throw Error("Invalid review capture: " + file);
  }
  const witnesses = hashes.witnesses ? witnessSchema.parse(await json(join(dir, "witnesses"))) : [];
  if (witnesses.some((w) => sha256(w.body) !== w.hash)) throw Error("Damaged witness");
  const duplicates = repeatedDocuments(witnesses, [{ url: source, hash: hashes.guide }]);
  const expected = witnesses.filter((w) => !duplicates.includes(w)).map((w) => w.hash);
  return async () => {
    const result = await readArchive(review, root).catch((error: unknown) => {
      if (!(error instanceof IneligibleReviewSource)) throw error;
    });
    if (!result) return "retired";
    if (!result.captured.subjects.length || !result.captured.rows.length)
      throw Error("Empty archive replay");
    if (JSON.stringify(result.captured.docs.map((d) => d.hash)) !== JSON.stringify(expected))
      throw Error("Lost archive documents");
    if (isCatalogReview(review.audit) && witnesses[0]) {
      const changed = { ...witnesses[0], url: "https://invalid.example/forged" };
      let refused = false;
      try {
        verifyWitnesses(review.audit, result.captured.guide, [changed], true);
      } catch (error) {
        if (!(error instanceof IneligibleReviewSource)) throw error;
        refused = true;
      }
      if (!refused) throw Error("Accepted an unregistered witness");
    }
    const invalid = { ...review, sample: sha256(input.input + "changed") };
    const rejected = await readArchive(invalid, root).then(
      () => false,
      (error: unknown) => error instanceof Error && error.message === "Review evidence changed",
    );
    if (!rejected) throw Error("Accepted a changed sample");
    return [review.run, result.captured.rows.length, result.captured.docs.length];
  };
}

export async function probe(root: string) {
  const history = incidentLedger.parse(await json(join(root, "history.json")));
  const now = z
    .number()
    .int()
    .positive()
    .parse(await json(join(root, "time.json")));
  const pricing: unknown = JSON.parse(
    gunzipSync(await readFile("data/pricing.json.gz")).toString(),
  );
  const report = await json("data/refresh-summary.json");
  const candidates = catalogRepairCandidates(report);
  const quarantine = await json("data/quarantine.json");
  const checks = {
    health() {
      const health = maintenanceHealth(history, pricing, now);
      const open = Object.values(history.incidents).filter((i) => i.state !== "verified");
      if (health.outstanding.length !== open.length) throw Error("Lost outstanding incidents");
      return [health.outstanding.length, health.published, health.recovered];
    },
    triage() {
      const result = selectSelfHealTarget(report, quarantine, {
        requireSourceEvidence: true,
        nowMs: now,
        history: history.attempts,
        incidents: history.incidents,
      });
      if (result.total_candidates < candidates.length || result.target)
        throw Error("Invalid triage accounting");
      return [result.status, result.total_candidates, result.skipped_providers.length];
    },
    queue() {
      const reviews = Object.values(history.reviews ?? {});
      const next = pendingFollowup(reviews, now);
      if (
        next &&
        (next.state !== "completed" || !next.findings.some((f) => f.decision === "needs_evidence"))
      )
        throw Error("Invalid follow-up selection");
      return next?.run ?? null;
    },
    ...(existsSync(join(root, "archive")) && {
      archive: await archiveProbe(join(root, "archive"), history),
    }),
  };
  const results: Record<string, unknown> = {};
  for (const [name, check] of Object.entries(checks)) {
    try {
      results[name] = { value: await check() };
    } catch (error) {
      if (!(error instanceof Error)) throw error;
      results[name] = {
        error: error.message.slice(0, 600),
        trace: error.stack?.replaceAll(process.cwd(), ".").slice(0, 1800),
      };
    }
  }
  return results;
}

if (process.argv[1] === import.meta.filename) {
  const root = process.argv[2];
  if (!root) throw Error("Missing replay directory");
  console.log(JSON.stringify(await probe(root)));
}
