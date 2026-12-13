import { expect, it } from "vite-plus/test";
import { evaluateBeforeAfterReplay } from "../scripts/self-heal/gate.ts";
import { prioritizeReviewRows } from "../scripts/self-heal/semantic-review.ts";
import { auditSourcePrices } from "../src/catalog/pricing-audit.ts";
import { pricingReview } from "../src/catalog/pricing-review.ts";
import { baseModel } from "../src/catalog/model.ts";
import { createContractFindingCollector } from "../src/catalog/source-contract.ts";
import type { SourcePriceFact, SourceRawPricingFact } from "../src/catalog/pricing-source.ts";
import type { WebsitePricingSummary } from "../src/catalog/website-schema.ts";

const at = "2026-12-12T02:00:00Z";
const sourceId = "dashscope-pricing";
const model = baseModel({
  providerId: "dashscope",
  id: "example",
  name: "Example",
  sourceId,
  observedAt: at,
});
const rate: SourcePriceFact = {
  source_ref: sourceId,
  price: "0.0858",
  currency: "USD",
  meter: "session_runtime",
  unit: "second",
  raw_unit: "$0.0858/second",
  derived: false,
  conditions: { region: "Singapore", operation: "world_experience", resolution: "720P" },
};
const raw: SourceRawPricingFact = {
  source_ref: sourceId,
  term_key: "example",
  impact: "base_price",
  reason: "unsupported_structure",
  conditions: { region: "Singapore", operation: "World Experience (720P)" },
  raw: {
    label: "World Experience (720P)",
    unit: "Unit price; $0.0858/second",
    denomination: "USD",
    amount: "0.0858",
  },
};
function replay(price_facts: SourcePriceFact[], raw_price_facts: SourceRawPricingFact[] = []) {
  const findings = createContractFindingCollector();
  const { normalized, summary } = auditSourcePrices(
    { models: [{ ...model, price_facts, raw_price_facts }] },
    findings.add,
    at,
  );
  return {
    status: 0,
    stderr: "",
    stdout: JSON.stringify({
      schema_version: 1,
      stage: "parse",
      source_id: sourceId,
      models: [{ uid: model.uid }],
      normalized_durations: normalized,
      ...summary,
      ...findings.summary(),
    }),
  };
}

it("requires a positive rate for an explicit price cell, even if a patch hides the diagnostic", () => {
  const baseline = replay([
    { ...rate, unit: "million_tokens", raw_unit: "Price (1M Tokens) $0.0858/second" },
  ]);
  const verify = (candidate: ReturnType<typeof replay>) =>
    evaluateBeforeAfterReplay({ sourceId, baseline, candidate });
  expect(verify(replay([rate])).ok).toBe(true);
  expect(verify(replay([])).ok).toBe(false);
  expect(verify(replay([{ ...rate, price: "0" }])).ok).toBe(false);
  expect(
    verify(replay([{ ...rate, conditions: { ...rate.conditions, region: "Tokyo" } }])).ok,
  ).toBe(false);
});

it("only nominates explicit unsupported amounts with a known sibling operation and unit", () => {
  const sibling = { ...rate, conditions: { ...rate.conditions, resolution: "480P" } };
  const clean = replay([sibling]);
  const baseline = replay([sibling], [raw]);
  expect(baseline.stdout).toContain("/pricing/explicit_duration");
  expect(replay([], [raw]).stdout).not.toContain("/pricing/explicit_duration");
  expect(replay([sibling, { ...sibling, meter: "output_text" }], [raw]).stdout).not.toContain(
    "/pricing/explicit_duration",
  );
  expect(replay([sibling], [{ ...raw, reason: "unknown_applicability" }]).stdout).toBe(
    clean.stdout,
  );
  expect(
    replay([sibling], [{ ...raw, raw: { ...raw.raw, unit: "From $0.0858/second" } }]).stdout,
  ).toBe(clean.stdout);
  expect(evaluateBeforeAfterReplay({ sourceId, baseline, candidate: clean }).ok).toBe(false);
  const wrongMeter = replay([sibling, { ...rate, meter: "output_text" }]);
  expect(evaluateBeforeAfterReplay({ sourceId, baseline, candidate: wrongMeter }).ok).toBe(false);
  expect(
    evaluateBeforeAfterReplay({ sourceId, baseline, candidate: replay([sibling, rate]) }).ok,
  ).toBe(true);
});

it("prioritizes lost slots on the same active version and includes an unflagged control", () => {
  const row = (id: string, pricing: WebsitePricingSummary, version = "1") => ({
    uid: "a/" + id + "@" + version,
    provider_id: "a",
    model_id: id,
    status: "active" as const,
    pricing,
  });
  const price = { amount: "$1", displayUnit: "1M tokens", accessibleText: "one dollar" };
  const input = { outcome: "offers", input: price } as const;
  const unknown = {
    outcome: "unknown",
    status: { label: "Unknown", description: "No price" },
  } as const;
  const hints = pricingReview(
    [row("a", input), row("b", input)],
    [
      row("a", {
        outcome: "offers",
        input: { varies: true, description: "depends" },
        output: price,
      }),
      row("b", unknown, "2"),
      row("c", { outcome: "offers", status: { label: "Incomplete", description: "Missing" } }),
      row("d", input),
      { ...row("e", unknown), status: "retired" },
      row("f", unknown),
    ],
  );
  expect(hints.map((h) => [h.model_id, h.issue, h.lost])).toEqual([
    ["a", "Varies", ["input"]],
    ["b", "Unknown", []],
    ["c", "Incomplete", []],
    ["f", "Unknown", []],
  ]);
  const rows = ["b", "c", "f", "a", "d"].map((id) => ({ id }));
  expect(prioritizeReviewRows(rows, "a", hints).map((r) => r.id)).toEqual([
    "a",
    "b",
    "c",
    "d",
    "f",
  ]);
  expect(prioritizeReviewRows(rows, "other", hints)).toEqual(rows);
});
