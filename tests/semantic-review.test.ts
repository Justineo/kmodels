import { expect, it } from "vite-plus/test";
import {
  activeRules,
  authorizedRule,
  nativeFacts,
  semanticChecks,
  reviewEvent,
} from "../scripts/semantic-contract.ts";
import { reviewSpend, reviewAllowance } from "../scripts/self-heal/semantic-review.ts";
import { applyEvent, incidentLedger } from "../scripts/self-heal/incidents.ts";
import { pendingConsumerAudits } from "../scripts/self-heal/investigate-consumers.ts";

const kind = "cerebras_inventory",
  rule = "delivery_modes.streaming",
  at = "2026-12-10T00:00:00.000Z";
const budget = { maxRunUsd: 2, maxWindowUsd: 10, windowHours: 24 };
const reservation = reviewEvent.parse({
  kind: "semantic_review",
  audit: kind,
  at,
  run: "123",
  evidence_run: "3",
  evidence: "a".repeat(64),
  sample: "b".repeat(64),
  reserved_usd: 0.08,
  state: "reserved",
  findings: [],
});
const finding = {
  model_id: "voice",
  source: "capabilities.streaming",
  target: rule,
  observation: "Official declaration",
  counterevidence: "Different model or scope",
  decision: "confirmed" as const,
};
it("charges interrupted requests, preserves one full repair allowance and cannot pay twice on replay", () => {
  const now = Date.parse(at);
  expect(reviewAllowance([], 8, budget, now)).toBe(0);
  expect(reviewAllowance([], 0, { ...budget, maxRunUsd: 0 }, now)).toBe(0);
  expect(reviewAllowance([], 0, budget, now)).toBe(0.1);
  expect(reviewSpend([reservation], budget, now)).toBe(0.08);
  const ledger = incidentLedger.parse({ incidents: {}, attempts: {} });
  expect(() => applyEvent(ledger, { ...reservation, state: "completed" })).toThrow("reservation");
  applyEvent(ledger, reservation);
  expect(pendingConsumerAudits(ledger)).toEqual([]);
  applyEvent(ledger, { ...reservation, state: "completed", spent_usd: 0.013, findings: [finding] });
  applyEvent(ledger, reservation);
  expect(reviewSpend(Object.values(ledger.reviews ?? {}), budget, now)).toBe(0.013);
  expect(pendingConsumerAudits(ledger)).toEqual([kind]);
  expect(activeRules(ledger.reviews, kind)).toEqual([rule]);
  expect(() => applyEvent(ledger, { ...reservation, sample: "f".repeat(64) })).toThrow();
  expect(reviewSpend([reservation], budget, now + 25 * 3600000)).toBe(0);
});
it("rechecks each future native value independently and withholds conflicting or ambiguous claims", () => {
  const facts = nativeFacts(kind, rule, { capabilities: { streaming: true } });
  const check = (variants: Record<string, unknown>[]) =>
    semanticChecks(kind, rule, "new", facts, variants);
  expect(check([{ id_kind: "api_id" }])[0]?.ok).toBe(false);
  expect(check([{ id_kind: "api_id", delivery_modes: ["streaming"] }])[0]?.ok).toBe(true);
  expect(check([{ id_kind: "api_id", capabilities: { streaming: false } }])).toEqual([]);
  expect(check([{ id_kind: "alias", delivery_modes: ["streaming"] }])).toEqual([]);
  expect(check([{ id_kind: "api_id" }, { id_kind: "api_id" }])).toEqual([]);
  expect(nativeFacts(kind, rule, { capabilities: { streaming: false } })).toEqual([]);
  expect(authorizedRule(kind, "pricing.prompt", rule)).toBe(false);
  expect(authorizedRule("nvidia_inventory", finding.source, rule)).toBe(false);
  expect(
    nativeFacts("vercel_inventory", "modalities.output", {
      type: "embedding",
      modalities: { output: ["text"] },
    }),
  ).toEqual([]);
  expect(
    activeRules(
      {
        "123": {
          ...reservation,
          state: "completed",
          findings: [{ ...finding, decision: "needs_evidence" }],
        },
      },
      kind,
    ),
  ).toEqual([]);
});
