import { expect, it } from "vite-plus/test";
import { incidentLedger, applyEvent, observations } from "../scripts/self-heal/incidents.ts";
import { pendingConsumerAudits } from "../scripts/self-heal/investigate-consumers.ts";
import { selectSelfHealTarget } from "../scripts/self-heal/triage.ts";
import { evaluateBeforeAfterReplay } from "../scripts/self-heal/gate.ts";

it("investigates a silent live mismatch on a green refresh and requires the same consumer to recover", () => {
  const at = "2026-12-09T00:00:00.000Z",
    later = "2026-12-10T00:00:00.000Z";
  const failed = "/public_token_rates/m/input",
    sibling = "/public_token_rates/m/output",
    paths = [failed, sibling];
  const kind = "cerebras_token_rates",
    hash = "a".repeat(64),
    id = "provider-cerebras";
  const ledger = incidentLedger.parse({ incidents: {}, attempts: {} });
  const audit = {
    kind,
    paths,
    failed_paths: [failed],
    at,
    run: "123",
    status: "mismatch",
    generated_at: at,
    evidence: [hash],
  } as const;
  applyEvent(ledger, { ...audit, paths, failed_paths: [failed], evidence: [hash] });
  expect(pendingConsumerAudits(ledger)).toEqual([kind]);
  expect(pendingConsumerAudits(ledger, "nvidia")).toEqual([]);
  const report = {
    generated_at: at,
    providers: [
      {
        provider_id: "cerebras",
        signals: [],
        attempt: {
          outcome: "accepted",
          sources: [{ source_id: "cerebras-models", outcome: "unchanged" }],
        },
      },
    ],
  };
  const opts = {
    requireSourceEvidence: true,
    reproducedAudits: [{ kind: audit.kind, source_hash: hash, failed: [failed] }],
  };
  const evidence = {
    source_id: id,
    source_hash: hash,
    sha256: "b".repeat(64),
    relative_path: "repair.json.gz",
  };
  expect(
    selectSelfHealTarget(report, [], {
      ...opts,
      evidenceFiles: [{ ...evidence, source_hash: "c".repeat(64) }],
    }).target,
  ).toBeUndefined();
  const selection = selectSelfHealTarget(report, [], { ...opts, evidenceFiles: [evidence] });
  const target = selection.target;
  if (!target) throw Error("Did not select an investigated incident");
  expect(target.candidates.map((c) => c.trigger)).toEqual(["published_consumer_audit"]);
  const replay = (checked: string[], bad: string[]) => ({
    status: 0,
    stderr: "",
    stdout: JSON.stringify({
      schema_version: 1,
      stage: "parse",
      source_id: id,
      source_hash: hash,
      models: [{ uid: "cerebras/m" }],
      assembly: {
        outcome: "accepted",
        pricing: "accepted",
        failed_sources: [],
        issues: {},
        consumer: { kind, paths: checked, failed: bad },
      },
    }),
  });
  const baseline = replay(paths, [failed]);
  const judge = (candidate: typeof baseline, before = baseline) =>
    evaluateBeforeAfterReplay({
      sourceId: id,
      baseline: before,
      candidate,
      targetCandidates: target.candidates,
    }).ok;
  expect(judge(replay(paths, []))).toBe(true);
  expect(judge(baseline)).toBe(false);
  expect(judge(replay([failed], []))).toBe(false);
  expect(judge(replay(paths, [sibling]))).toBe(false);
  expect(judge(replay(paths, []), replay(paths, [sibling]))).toBe(false);
  applyEvent(ledger, observations(selection, at, "124"));
  const verified = {
    ...audit,
    at: later,
    run: "125",
    generated_at: later,
    status: "verified" as const,
    evidence: [hash],
    failed_paths: [],
  };
  applyEvent(ledger, { ...verified, paths: [sibling] });
  expect(pendingConsumerAudits(ledger)).toEqual([kind]);
  applyEvent(ledger, { ...verified, paths });
  expect(pendingConsumerAudits(ledger)).toEqual([]);
});
