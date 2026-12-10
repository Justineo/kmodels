import { expect, it } from "vite-plus/test";
import { selectSelfHealTarget } from "../scripts/self-heal/triage.ts";
import { applyEvent, incidentLedger, observations } from "../scripts/self-heal/incidents.ts";
import { repairInputs } from "../scripts/self-heal/incident-identity.ts";
import { parseBudgetLimitsFromEnv, emptyBudgetLedger } from "../scripts/self-heal/budget.ts";
import { audioModel } from "../src/catalog/regional-price-audit.ts";

const at = "2026-12-08T00:00:00.000Z",
  later = "2026-12-09T00:00:00.000Z",
  latest = "2026-12-10T00:00:00.000Z";
const source = "dashscope-pricing",
  hash = "a".repeat(64);
const report = {
  generated_at: at,
  providers: [
    {
      provider_id: "dashscope",
      signals: [],
      attempt: {
        outcome: "accepted",
        sources: [
          {
            source_id: source,
            outcome: "parse_failed",
            content_hash: hash,
            message: "DashScope regional price audit contract mismatch",
            contract_finding: {
              disposition: "reject",
              diagnostics: [
                {
                  kind: "constraint_violation",
                  path: "/regional_prices/" + audioModel + "/Singapore/input_audio",
                  affected_items: 1,
                },
              ],
            },
          },
        ],
      },
    },
  ],
};
const options = {
  repairRevision: "first",
  budgetLedger: emptyBudgetLedger(),
  evidenceFiles: [
    { source_id: source, source_hash: hash, sha256: "b".repeat(64), relative_path: "source.json" },
  ],
};

it("preserves each issue and its evidence with no funded generation, and keeps unrelated issues open", () => {
  const result = selectSelfHealTarget(
    report,
    [{ provider_id: "cohere", reason: "Quarantined", checked_at: at }],
    { ...options, budgetLimits: parseBudgetLimitsFromEnv({ SELF_HEAL_MAX_RUN_USD: "0" }) },
  );
  expect(result.status).toBe("idle");
  expect(result.skipped_providers).toHaveLength(2);
  const state = incidentLedger.parse({ incidents: {}, attempts: {} });
  applyEvent(state, observations(result, at, "1", "20", 1));
  const items = Object.values(state.incidents);
  const item = items.find((i) => i.source === source);
  if (!item) throw new Error("Expected incident");
  expect(item).toMatchObject({
    state: "open",
    refresh: "20",
    blocker: "budget_exhausted",
    evidence: [hash, "b".repeat(64)],
    next: expect.any(String),
  });
  applyEvent(state, {
    kind: "attempt",
    at: later,
    run: "2",
    id: item.id,
    inputs: hash,
    outcome: "auto_push",
  });
  expect(item.state).toBe("awaiting_publication");
  const audit = {
    kind: "regional_audio" as const,
    at: latest,
    run: "3",
    generated_at: at,
    status: "verified" as const,
    evidence: [hash],
  };
  applyEvent(state, audit);
  expect(item.state).toBe("awaiting_publication");
  applyEvent(state, { ...audit, generated_at: latest, status: "inconclusive" });
  expect(item.state).toBe("awaiting_publication");
  applyEvent(state, { ...audit, generated_at: latest });
  expect(item).toMatchObject({ state: "verified", proof: "3" });
  expect(items.find((i) => i.provider === "cohere")?.state).toBe("open");
});

it("requires unused verified feedback to repeat paid work across refreshes and unrelated revisions", () => {
  const selected = selectSelfHealTarget(report, [], options).target;
  if (!selected) throw new Error("Expected target");
  const inputs = repairInputs(selected);
  const state = incidentLedger.parse({ incidents: {}, attempts: {} });
  const e = {
    kind: "attempt" as const,
    at,
    run: "1",
    id: hash,
    inputs,
    outcome: "rejected" as const,
  };
  const retry = () =>
    selectSelfHealTarget(report, [], {
      ...options,
      repairRevision: "unrelated",
      history: state.attempts,
    });
  applyEvent(state, e);
  expect(retry().target).toBeUndefined();
  applyEvent(state, { ...e, at: later, feedback: hash });
  expect(retry().target?.required_feedback).toBe(hash);
  applyEvent(state, { ...e, at: latest, feedback: hash, consumed: hash });
  expect(retry().target).toBeUndefined();
  applyEvent(state, { ...e, at: later, feedback: hash });
  expect(retry().target).toBeUndefined();
});
