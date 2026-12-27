import { readFile, writeFile } from "node:fs/promises";
import { gunzipSync } from "node:zlib";
import { z } from "zod";
import { providerPricingSnapshotSchema } from "../../src/catalog/pricing-schema.ts";
import { incidentLedger } from "./incidents.ts";
import { followupQueue } from "./semantic-review.ts";

const pricingSnapshot = z.object({
  generated_at: z.iso.datetime(),
  core_catalog_version: z.string(),
  data: z.object({ provider_snapshots: z.array(providerPricingSnapshotSchema) }),
});

// Count current obligations separately from accepted repair receipts. Multiple
// hourly observations of the same outage must not inflate either denominator.
export function maintenanceHealth(history: unknown, pricing: unknown, now: number) {
  const ledger = incidentLedger.parse(history);
  const snapshot = pricingSnapshot.parse(pricing);
  const minutes = (at: string) => Math.max(0, Math.floor((now - Date.parse(at)) / 60_000));
  const items = Object.values(ledger.incidents);
  const outstanding = items
    .filter((i) => i.state !== "verified")
    .map((i) => ({
      provider: i.provider,
      source: i.source,
      run: i.run,
      state: i.state,
      blocker: i.blocker,
      age_minutes: minutes(i.first_seen_at ?? i.at),
      next: i.next,
    }))
    .sort((a, b) => b.age_minutes - a.age_minutes);
  const findings = { confirmed: 0, refuted: 0, unresolved: 0 };
  const reviews = Object.values(ledger.reviews ?? {});
  const queue = followupQueue(reviews, now);
  for (const review of reviews) {
    for (const { decision } of review.findings)
      findings[decision === "needs_evidence" ? "unresolved" : decision]++;
  }
  const published = Object.values(ledger.attempts).filter((a) => a.outcome === "auto_push");
  const durations = published.flatMap((a) => a.resolution_minutes ?? []).sort((a, b) => a - b);
  const lower = durations[Math.floor((durations.length - 1) / 2)];
  const upper = durations[Math.floor(durations.length / 2)];
  return {
    measured_at: new Date(now).toISOString(),
    catalog_version: snapshot.core_catalog_version,
    snapshot_at: snapshot.generated_at,
    retained_prices: snapshot.data.provider_snapshots.flatMap((p) =>
      p.publication === "retained"
        ? [
            {
              provider: p.provider_id,
              observed_at: p.observed_at,
              age_minutes: minutes(p.observed_at),
              reason: p.refresh_failure.code,
            },
          ]
        : [],
    ),
    outstanding,
    recurrences: items.reduce((n, i) => n + (i.recurrences ?? 0), 0),
    published: published.length,
    recovered: published.filter((a) => a.resolved_snapshot_at).length,
    timed_repairs: durations.length,
    median_resolution_minutes:
      lower === undefined || upper === undefined ? null : (lower + upper) / 2,
    findings,
    followup: {
      due_reviews: queue.length,
      due_findings: queue.reduce((n, entry) => n + entry.findings, 0),
      next_run: queue[0]?.review.run ?? null,
      next_audit: queue[0]?.review.audit ?? null,
      last_completed_at:
        reviews
          .filter((r) => r.state === "completed")
          .map((r) => r.at)
          .sort()
          .at(-1) ?? null,
    },
  };
}

if (process.argv[1] === import.meta.filename) {
  const [history, output] = process.argv.slice(2);
  if (!history || !output) throw Error("Expected an incident ledger and health output path");
  const report = maintenanceHealth(
    JSON.parse(await readFile(history, "utf8")),
    JSON.parse(gunzipSync(await readFile("data/pricing.json.gz")).toString("utf8")),
    Date.now(),
  );
  await writeFile(output, JSON.stringify(report, null, 2));
  console.log("### Accepted snapshot and repair history before triage");
  console.log(
    `- Snapshot from ${report.snapshot_at}. Retained pricing partitions: ${report.retained_prices.length}.`,
  );
  for (const p of report.retained_prices)
    console.log(`- ${p.provider} prices are ${p.age_minutes} minutes old (${p.reason}).`);
  console.log(
    `- Recorded auto-pushes with dated recovery evidence: ${report.recovered}/${report.published}. Median minutes from observation to verification: ${report.median_resolution_minutes ?? "unknown"} (${report.timed_repairs} timed).`,
  );
  console.log(
    `- Outstanding incidents: ${report.outstanding.length}. Oldest in minutes: ${report.outstanding[0]?.age_minutes ?? 0}. Recurrences: ${report.recurrences}.`,
  );
  console.log(
    `- Review findings: ${report.findings.confirmed} confirmed, ${report.findings.refuted} refuted, ${report.findings.unresolved} unresolved.`,
  );
  const queue = report.followup;
  console.log(
    `- Due for follow-up: ${queue.due_findings} findings in ${queue.due_reviews} reviews. Latest completed review: ${queue.last_completed_at ?? "unknown"}.`,
  );
  if (queue.next_run)
    console.log(`- Next evidence packet: ${queue.next_audit} from run ${queue.next_run}.`);
}
