import { expect, it } from "vite-plus/test";
import { modelConsumer, confirmProducerGuide } from "../scripts/audit-publication.ts";
import { reviewedPublicSource } from "../src/catalog/public-evidence.ts";
import { incidentLedger, applyEvent, observations } from "../scripts/self-heal/incidents.ts";
import { pendingConsumerAudits } from "../scripts/self-heal/investigate-consumers.ts";
import { selectSelfHealTarget } from "../scripts/self-heal/triage.ts";
import { continuationIdentity, repairInputs } from "../scripts/self-heal/incident-identity.ts";
import { evaluateBeforeAfterReplay } from "../scripts/self-heal/gate.ts";
import { auditCase } from "../scripts/publication-audits.ts";

it("checks declared Gateway delivery on the same API variant and keeps untagged speech independent", () => {
  const meta = {
    provider_id: "vercel",
    catalog_version: "d".repeat(64),
    generated_at: "2026-12-10T00:00:00.000Z",
  };
  const info = { ...meta, provider: { coverage: { status: "fresh" } } };
  const feed = JSON.stringify({
    object: "list",
    data: ["voice", "plain"].map((id) => ({
      id,
      object: "model",
      type: "speech",
      tags: id === "voice" ? ["websocket-speech"] : [],
    })),
  });
  const check = (delivery_modes: string[]) =>
    modelConsumer(
      "vercel_inventory",
      feed,
      {
        ...meta,
        models: ["voice", "plain"].map((model_id) => ({
          model_id,
          variants: [
            { id_kind: "api_id", status: "active", delivery_modes },
            { id_kind: "alias", status: "active", delivery_modes: ["streaming"] },
          ],
        })),
      },
      info,
      meta.generated_at,
      meta.catalog_version,
    );
  expect(
    check(["realtime"])
      .checks.filter((c) => !c.ok)
      .map((c) => c.path),
  ).toEqual(["/delivery/voice/streaming"]);
  expect(check(["streaming"]).checks.every((c) => c.ok)).toBe(true);
});

it("discovers an unlisted API identity and requires an unambiguous, current publisher inventory", () => {
  const at = "2026-12-10T00:00:00.000Z",
    version = "b".repeat(64);
  const meta = { provider_id: "cerebras", generated_at: at, catalog_version: version };
  const info = { ...meta, provider: { coverage: { status: "fresh" } } };
  const feed = (ids: string[]) =>
    JSON.stringify({ object: "list", data: ids.map((id) => ({ id, object: "model" })) });
  const rows = (ids: string[]) =>
    ids.map((model_id) => ({ model_id, variants: [{ id_kind: "api_id", status: "active" }] }));
  const subject = feed(["old", "new"]);
  const check = (models: unknown, guide = subject) =>
    modelConsumer("cerebras_inventory", guide, { ...meta, models }, info, at, version);
  expect(check(rows(["old", "historical"]))).toMatchObject({
    complete: true,
    checks: [{ ok: true }, { path: "/inventory/new", ok: false }],
  });
  expect(check(rows(["old", "new"])).checks.every((c) => c.ok)).toBe(true);
  expect(check(rows(["old", "old"])).complete).toBe(false);
  expect(() => check([], feed(["new", "new"]))).toThrow();
  expect(() =>
    check(
      [],
      JSON.stringify({ object: "list", data: [{ id: "old", object: "model" }], has_more: true }),
    ),
  ).toThrow();
  const source = reviewedPublicSource("cerebras-models");
  confirmProducerGuide("cerebras_inventory", source, feed(["new", "old"]), subject);
  expect(() => confirmProducerGuide("cerebras_inventory", source, feed(["old"]), subject)).toThrow(
    "changed",
  );
});

const rates = [
  ["cerebras_token_rates", "prompt", "completion"],
  ["anthropic_token_rates", "request/input_text", "batch/input_text"],
  ["catalog_together", "capabilities.tool_call/true", "model_id/m"],
  ["catalog_meta", "model_id/m", "session_runtime/realtime"],
] as const;
it.each(rates)("checks %s through recovery", (kind, field, other) => {
  const { provider, source } = auditCase(kind);
  const at = "2026-12-09T00:00:00.000Z",
    later = "2026-12-10T00:00:00.000Z";
  const prefix = kind.startsWith("catalog_") ? "/corroborated/m/" : "/public_token_rates/m/";
  const failed = prefix + field,
    sibling = prefix + other,
    paths = [failed, sibling];
  const hash = "a".repeat(64),
    id = "provider-" + provider;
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
        provider_id: provider,
        signals: [],
        attempt: {
          outcome: "accepted",
          sources: [{ source_id: source, outcome: "unchanged" }],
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
  const inputs = repairInputs(target);
  const recaptured = "e".repeat(64);
  expect(
    selectSelfHealTarget(report, [], {
      ...opts,
      reproducedAudits: [{ kind, source_hash: recaptured, failed: [failed] }],
      evidenceFiles: [{ ...evidence, source_hash: recaptured }],
      history: {
        [inputs]: {
          kind: "attempt",
          id: continuationIdentity(target),
          inputs,
          run: "124",
          at,
          outcome: "rejected",
          used: [],
        },
      },
    }).skipped_providers,
  ).toMatchObject([{ reason: "recent_incomplete_repair" }]);
  const replay = (checked: string[], bad: string[]) => ({
    status: 0,
    stderr: "",
    stdout: JSON.stringify({
      schema_version: 1,
      stage: "parse",
      source_id: id,
      source_hash: hash,
      models: [{ uid: provider + "/m" }],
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
