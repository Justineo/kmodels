import { expect, it } from "vite-plus/test";
import { evaluateBeforeAfterReplay } from "../scripts/self-heal/gate.ts";
import { prioritizeReviewRows, reviewVariant } from "../scripts/self-heal/semantic-review.ts";
import { auditSourcePrices } from "../src/catalog/pricing-audit.ts";
import { lostPriceScopes, pricingReview } from "../src/catalog/pricing-review.ts";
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
function replay(
  price_facts: SourcePriceFact[],
  raw_price_facts: SourceRawPricingFact[] = [],
  guide?: string,
) {
  const findings = createContractFindingCollector();
  const { normalized, summary } = auditSourcePrices(
    {
      models: [
        { ...model, ...(guide && { uid: "dashscope/new-asr-v2" }), price_facts, raw_price_facts },
      ],
    },
    findings.add,
    at,
    undefined,
    undefined,
    guide ? { id: "dashscope-pricing", body: guide } : undefined,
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

it("detects dropped per-second ASR rows and requires the same audio meter and region", () => {
  const guide = JSON.stringify({
    index: {
      url: "https://www.alibabacloud.com/help/en/model-studio/model-pricing",
      body: `<section><h4>China (Beijing)</h4><table><tr><th>Model ID</th><th>Input unit price</th></tr>
    <tr><td>new-asr-v2</td><td>$0.000120/s</td></tr></table></section>`,
    },
    documents: [],
  });
  const baseline = replay([], [], guide);
  expect(baseline.stdout).toContain("/pricing/explicit_duration");
  expect(replay([], [], guide.replace("$0.000120/s", "From $0.000120/s")).stdout).not.toContain(
    "/pricing/explicit_duration",
  );
  const fact: SourcePriceFact = {
    ...rate,
    meter: "input_audio",
    price: "0.00012",
    raw_unit: "Input unit price; $0.000120/s",
    conditions: { region: "China (Beijing)" },
  };
  const accepts = (f: SourcePriceFact) =>
    evaluateBeforeAfterReplay({ sourceId, baseline, candidate: replay([f], [], guide) }).ok;
  expect(accepts({ ...fact, meter: "output_audio" })).toBe(false);
  expect(accepts({ ...fact, conditions: { region: "Singapore" } })).toBe(false);
  expect(accepts(fact)).toBe(true);
});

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

it("reviews a lost condition even when both branches and the overview have the same price", () => {
  const source = (price_facts: SourcePriceFact[]) => ({
    source_id: sourceId,
    content_hash: "a".repeat(64),
    extractor_version: "1",
    models: [{ ...model, price_facts }],
  });
  const branches = [true, false].map((video_input) => ({
    ...rate,
    conditions: { ...rate.conditions, video_input },
  }));
  const now = new Date(at).toISOString();
  const lost = new Set(lostPriceScopes([source(branches)], [source([rate])], now));
  expect([...lost]).toEqual([model.uid]);
  const row = {
    ...model,
    status: "active" as const,
    pricing: {
      outcome: "offers" as const,
      status: { label: "$0.0858 / second", description: "Video" },
    },
  };
  expect(pricingReview([row], [row], new Map(), lost)).toMatchObject([
    { issue: "Lost scope", lost: [] },
  ]);
  expect(pricingReview([], [row], new Map(), lost)).toEqual([]);
  const expired = { ...rate, conditions: { effective_until: "2026-01-01" } };
  const before = source([...branches, expired]);
  const after = source([rate, ...branches.map((f) => ({ ...f, price: "1" }))]);
  expect([...lostPriceScopes([before], [after], now)]).toEqual([]);
  expect([...lostPriceScopes([before], [{ ...source([]), source_id: "other" }], now)]).toEqual([]);
});

it("compares displayed quotes, ignoring only the refresh clock and keeping the exact variant", () => {
  const cell = {
    amount: "$1",
    displayUnit: "second",
    accessibleText: "one dollar",
    basis: "Reference price (720p · As of " + at + " · Published end 2027-01-01)",
  };
  const row = (change: Partial<typeof cell>) => ({
    ...model,
    status: "active" as const,
    pricing: { outcome: "offers" as const, output: { ...cell, ...change } },
  });
  const original = row({});
  const tick = row({ basis: cell.basis.replace(at, "2026-12-13T02:00:00.000Z") });
  expect(pricingReview([original], [tick])).toEqual([]);
  for (const change of [
    { amount: "$2" },
    { displayUnit: "minute" },
    { basis: cell.basis.replace("720p", "1080p") },
    { basis: cell.basis.replace("2027", "2028") },
  ]) {
    expect(pricingReview([original], [row(change)])).toMatchObject([
      { issue: "Changed quote", lost: [] },
    ]);
  }
  const packet = (r: typeof original, uid = r.uid) =>
    reviewVariant({ uid }, new Map([[r.uid, r.pricing]]));
  expect(packet(original)).toEqual(packet(tick));
  expect(packet(original)).toMatchObject({
    catalog_overview: { output: { amount: "$1", displayUnit: "second" } },
  });
  expect(packet(original, original.uid + "@2")).not.toHaveProperty("catalog_overview");
});

it("prioritizes lost slots on the same active version and includes an unflagged control", () => {
  const row = (id: string, pricing: WebsitePricingSummary, version = "1") => ({
    uid: "a/" + id + "@" + version,
    tasks: [],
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
  const changes = pricingReview(
    [row("g", input), row("h", input)],
    [row("g", { ...input, input: { ...price, amount: "$2" } }), row("h", input)],
    new Map([["a/h@1", ["route-h"]]]),
    new Set(["a/h@1"]),
  );
  const candidates = [...rows, { id: "g" }, { id: "route-h" }];
  expect(prioritizeReviewRows(candidates, "a", [...hints, ...changes]).map((r) => r.id)).toEqual([
    "a",
    "route-h",
    "g",
    "d",
    "b",
    "c",
    "f",
  ]);
});

it("keeps estimates in review and detects a real rate replaced by one", () => {
  const row = (label: string) => ({
    provider_id: "a",
    uid: "a/image",
    model_id: "image",
    tasks: [],
    status: "active" as const,
    pricing: { outcome: "offers" as const, status: { label, description: "Image" } },
  });
  for (const label of [
    "Est. $0.03+/image",
    "After credits $2 in · $10 out",
    "USD ref. $2 in · $12 out",
  ]) {
    const estimated = row(label);
    expect(pricingReview([], [estimated])).toMatchObject([{ issue: "Estimate", lost: [] }]);
    expect(pricingReview([row("$0.03 / image")], [estimated])).toMatchObject([
      { issue: "Lost rate", lost: ["single"] },
    ]);
  }
});

it("reviews persistent cache-only rates and exact inference IDs without counting a loss", () => {
  const cell = { amount: "$1", displayUnit: "1M tokens", accessibleText: "one dollar" };
  const row = (id: string, pricing: WebsitePricingSummary) => ({
    provider_id: "a",
    uid: "a/" + id,
    model_id: id,
    status: "active" as const,
    tasks: [],
    pricing,
  });
  const rows = [
    row("only", { outcome: "offers", cache: cell }),
    {
      ...row("text", { outcome: "offers", cache: cell, input: cell }),
      tasks: ["text_generation" as const],
    },
    {
      ...row("embedding", { outcome: "offers", cache: cell, output: cell }),
      tasks: ["embeddings" as const],
    },
    row("routes", { outcome: "offers", input: cell, output: cell }),
  ];
  const hints = pricingReview(rows, rows, new Map([["a/routes", ["us.routes"]]]));
  expect(hints.map((h) => [h.model_id, h.issue, h.lost])).toEqual([
    ["only", "Missing direction", []],
    ["text", "Missing direction", []],
    ["routes", "Lookup gap", []],
  ]);
  const samples = [{ id: "control" }, { id: "us.routes" }];
  expect(prioritizeReviewRows(samples, "a", hints)).toEqual(samples.toReversed());
});
