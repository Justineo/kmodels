import { expect, it } from "vite-plus/test";
import { selectSelfHealTarget } from "../scripts/self-heal/triage.ts";
import { continuationIdentity, repairInputs } from "../scripts/self-heal/incident-identity.ts";
import { evaluateBeforeAfterReplay } from "../scripts/self-heal/gate.ts";
import { parseDashscopeMarket } from "../src/catalog/dashscope-market.ts";
import { manifests } from "../src/catalog/manifests.ts";
import {
  sourcePricingReconciliation,
  type PricingReconciliationItem,
  type SourcePricingReconciliation,
} from "../src/catalog/pricing-reconciliation.ts";

const sourceId = "dashscope-pricing";
const at = "2026-12-18T11:03:05.000Z";
const audio = {
  type: "omni_audio_output_token",
  priceName: "Output: Text&Audio (Text is billed at the text-output rate)",
  priceUnit: "Per 1M tokens",
  price: "44",
};

function market(prices: (typeof audio)[], model = "qwen3.5-omni-plus") {
  const manifest = manifests.find((m) => m.provider.id === "dashscope");
  const source = manifest?.sources.find((s) => s.id === sourceId);
  if (!manifest || !source) throw Error("Missing market source");
  const items: PricingReconciliationItem[] = [];
  const result = parseDashscopeMarket(
    {
      provider: { ...manifest.provider, source_ids: [source.id] },
      source,
      body: "",
      observedAt: at,
      onPricingReconciliation: (item) => items.push(item),
    },
    {
      market: [
        {
          region: "ap-southeast-1",
          scope: "international",
          models: [
            {
              model,
              scope: "PUBLIC",
              serviceSites: ["international"],
              supports: { inference: true },
              prices,
            },
          ],
        },
      ],
    },
  );
  return sourcePricingReconciliation(result.models, items, true);
}

function select(
  pricing_reconciliation: SourcePricingReconciliation,
  hash = "a".repeat(64),
  history?: Parameters<typeof selectSelfHealTarget>[2],
) {
  return selectSelfHealTarget(
    {
      schema_version: 2,
      generated_at: at,
      providers: [
        {
          provider_id: "dashscope",
          signals: [],
          attempt: {
            outcome: "accepted",
            sources: [
              {
                source_id: sourceId,
                outcome: "changed",
                content_hash: hash,
                pricing_reconciliation,
              },
            ],
          },
        },
      ],
    },
    [],
    {
      requireSourceEvidence: true,
      evidenceFiles: [
        { source_id: sourceId, source_hash: hash, sha256: hash, relative_path: "input.json.gz" },
      ],
      ...history,
    },
  );
}

it("keeps admitted price subjects independent of samples, duplicated rows and evidence noise", () => {
  const unknown = { ...audio, type: "unreviewed_charge" };
  const first = market([audio, unknown]);
  const target = select(first).target;
  if (!target) throw Error("Expected a pricing repair");
  const id = continuationIdentity(target);
  const inputs = repairInputs(target);
  const history = {
    [inputs]: {
      kind: "attempt" as const,
      run: "561",
      at,
      id,
      inputs,
      outcome: "no_patch" as const,
      used: [],
    },
  };
  const changed = market([unknown, { ...audio, price: "33" }, unknown]);
  expect(changed.repair_subjects_sha256).toBe(first.repair_subjects_sha256);
  expect(select(changed, "b".repeat(64), { history }).skipped_providers).toMatchObject([
    { reason: "recent_incomplete_repair" },
  ]);
  const legacy = { ...first };
  delete legacy.repair_subjects_sha256;
  for (const other of [
    legacy,
    market([audio, unknown], "qwen3.5-omni-flash"),
    market([{ ...audio, type: "other_meter" }, unknown]),
    market([{ ...audio, priceName: "Output: Text&Audio (new billing basis)" }, unknown]),
    market([{ ...audio, priceUnit: "Per minute" }, unknown]),
  ]) {
    const next = select(other, "b".repeat(64), { history }).target;
    if (!next) throw Error("A different obligation was suppressed");
    expect(continuationIdentity(next)).not.toBe(id);
  }
  expect(
    select(market([{ ...audio, priceName: "Output: Text&Audio (Output text is not charged)" }]))
      .idle_reason,
  ).toBe("no_candidates");
});

it("binds diagnostics beyond the public sample cap and checks their identity on replay", () => {
  const prefix = Array.from({ length: 8 }, (_, i) => ({ ...audio, type: "new_" + i }));
  const actual = market([...prefix, audio]);
  const other = market([...prefix, { ...audio, type: "other_meter" }]);
  expect(actual.diagnostics).toEqual(other.diagnostics);
  expect(actual.reason_counts).toEqual(other.reason_counts);
  expect(actual.repair_subjects_sha256).toMatch(/^[0-9a-f]{64}$/);
  const target = select(actual).target;
  if (!target) throw Error("Missing scoped target");
  const output = (reconciliation: SourcePricingReconciliation) => ({
    status: 0,
    stderr: "",
    stdout: JSON.stringify({
      schema_version: 1,
      stage: "parse",
      source_id: sourceId,
      models: [{}],
      reconciliation,
    }),
  });
  const normalized = sourcePricingReconciliation(
    [],
    [...prefix, audio].map(() => ({
      disposition: "normalized" as const,
      reason_code: "market_price_normalized",
    })),
    true,
  );
  const compare = (baseline: SourcePricingReconciliation, next = normalized) =>
    evaluateBeforeAfterReplay({
      sourceId,
      targetCandidates: target.candidates,
      baseline: output(baseline),
      candidate: output(next),
    });
  expect(compare(other)).toMatchObject({
    ok: false,
    reason: expect.stringContaining("exact pricing obligations"),
  });
  expect(compare(actual).ok).toBe(true);
  expect(compare(actual, sourcePricingReconciliation([], [], true)).ok).toBe(false);
  expect(
    compare(
      actual,
      sourcePricingReconciliation(
        [],
        [...prefix, audio].map(() => ({
          disposition: "excluded" as const,
          reason_code: "excluded_quote",
        })),
        true,
      ),
    ).ok,
  ).toBe(false);
});

it("exposes representative repair evidence without losing privacy or original counts", () => {
  const subjects: PricingReconciliationItem[] = [
    ...Array.from({ length: 12 }, () => ({
      disposition: "unbound" as const,
      reason_code: "ordinary_unknown",
    })),
    {
      disposition: "raw",
      reason_code: "unsupported_pricing_cell_preserved",
      sample: "audio output",
      repair_subject: ["model", { region: "Singapore", operation: "audio" }],
    },
  ];
  const published = sourcePricingReconciliation([], subjects, true);
  expect(published.diagnostic_count).toBe(13);
  expect(published.diagnostics).toHaveLength(8);
  expect(select(published).target?.candidates[0]?.message).toContain("audio output");
  const privateReport = sourcePricingReconciliation([], subjects, false);
  expect(privateReport).not.toHaveProperty("repair_subjects_sha256");
  expect(privateReport.diagnostics.every((d) => !d.sample)).toBe(true);
});
