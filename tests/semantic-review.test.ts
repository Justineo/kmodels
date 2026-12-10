import { expect, it } from "vite-plus/test";
import { inputEvidence } from "../scripts/nvidia-retrieval-contract.ts";
import { catalogContext, contextClaim } from "../scripts/self-heal/review-context.ts";
import { modelConsumer } from "../scripts/audit-publication.ts";
import {
  activeRules,
  authorizedRule,
  nativeFacts,
  semanticChecks,
  reviewEvent,
} from "../scripts/semantic-contract.ts";
import {
  reviewSpend,
  reviewAllowance,
  pendingFollowup,
  reusableSurvey,
  reviewRequest,
} from "../scripts/self-heal/semantic-review.ts";
import { indexedModelCard, tierCounterexample } from "../scripts/self-heal/review-documents.ts";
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
it("accepts the full scoped context literal only on the reviewed snapshot and unique API variant", () => {
  const value = "80k per request / 12k per item";
  const f = {
    ...finding,
    source: "official.Context window",
    target: "published.0.limits",
    counterevidence: "Equivalent limit elsewhere",
  };
  const native = { "Context window": value },
    variant = { limits: { context_tokens: 80000 } };
  expect(contextClaim(f, native, variant)).toBe(value);
  expect(contextClaim(f, native, { limits: { context_tokens: 12000 } })).toBeUndefined();
  expect(
    contextClaim(
      { ...f, counterevidence: "Equivalent machine-readable numeric field" },
      native,
      variant,
    ),
  ).toBeUndefined();
  expect(contextClaim({ ...f, target: "limits.context_tokens" }, native, variant)).toBeUndefined();
  const row = {
    provider_id: "owner",
    model_id: "exact",
    uid: "owner/exact",
    id_kind: "api_id",
    model_card: { context_window: value },
  };
  const catalog = { generated_at: at, catalog_version: "same", data: { models: [row] } };
  const snapshot = { generatedAt: at, coreCatalogVersion: "same" };
  const match = catalogContext(catalog, snapshot);
  expect(match("owner", "exact", row.uid, value)).toContain(value);
  for (const args of [
    ["other", "exact", row.uid, value],
    ["owner", "exact", "other", value],
    ["owner", "exact", row.uid, "80k"],
  ] as const)
    expect(match(args[0], args[1], args[2], args[3])).toBeUndefined();
  for (const models of [[row, row], [{ ...row, id_kind: "alias" }]])
    expect(
      catalogContext({ ...catalog, data: { models } }, snapshot)("owner", "exact", row.uid, value),
    ).toBeUndefined();
  expect(() => catalogContext(catalog, { ...snapshot, coreCatalogVersion: "different" })).toThrow();
  expect(() => catalogContext(catalog, { ...snapshot, generatedAt: "later" })).toThrow();
});
it("requires the exact registered operation, provider, route, model and typed text declaration", () => {
  const id = "vendor/sample",
    link = "https://docs.api.nvidia.com/nim/reference/example";
  const index = {
    url: "https://docs.api.nvidia.com/nim/reference/retrieval-apis.md",
    body: "## Models\n| [vendor / sample](" + link + ") | [run](" + link + "-infer) |",
  };
  const input = { type: "array", items: { type: "string" }, description: "Input text to embed." };
  const post = {
    requestBody: {
      content: {
        "application/json": { schema: { properties: { model: { default: id }, input } } },
      },
    },
  };
  const spec = {
    servers: [{ url: "https://integrate.api.nvidia.com/v1" }],
    paths: { "/embeddings": { post } },
  };
  const body = "# OpenAPI definition\n\n```json\n" + JSON.stringify(spec) + "\n```";
  const doc = { url: link + "-infer.md", body },
    bundle = { index, documents: [doc] };
  expect(inputEvidence(bundle, id)?.text).toBe(true);
  for (const [from, to] of [
    [id, "vendor/other"],
    ["integrate.api", "unrelated.api"],
    ["Input text to embed.", "No text declared."],
    ['"string"', '"integer"'],
    ['"input":', '"modality":{"enum":["image"]},"input":'],
    ['"input":', '"modality":{"description":"Undocumented selector"},"input":'],
  ] as const)
    expect(
      inputEvidence({ ...bundle, documents: [{ ...doc, body: body.replace(from, to) }] }, id)?.text,
    ).not.toBe(true);
  expect(inputEvidence({ ...bundle, documents: [doc, doc] }, id)).toBeUndefined();
  const meta = { provider_id: "nvidia", generated_at: at, catalog_version: "f".repeat(64) };
  const check = (input: string[], id_kind = "api_id") =>
    modelConsumer(
      "nvidia_retrieval_inputs",
      JSON.stringify(bundle),
      {
        ...meta,
        models: [
          {
            model_id: id,
            variants: [
              {
                id_kind,
                status: "deprecated",
                modalities: { input },
                api_endpoints: [{ path: "/v1/embeddings" }],
              },
            ],
          },
        ],
      },
      { ...meta, provider: { coverage: { status: "fresh" } } },
      at,
      meta.catalog_version,
      [id],
    ).checks[0]?.ok;
  expect(check([])).toBe(false);
  expect(check(["text"])).toBe(true);
  expect(check(["image"])).toBe(false);
  expect(check(["text"], "alias")).toBe(false);
});
it("requests JSON explicitly for samples containing only IDs", () => {
  const request = reviewRequest("reviewer", JSON.stringify({ id: "model-a" }));
  expect(request.input).toMatch(/JSON/);
  expect(request.input.endsWith('{"id":"model-a"}')).toBe(true);
  expect(request.text.format.type).toBe("json_object");
});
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
  const concurrent = { kind, at, run: "456", status: "verified", evidence: [] } as const;
  applyEvent(ledger, { ...concurrent, evidence: [] });
  expect(pendingConsumerAudits(ledger)).toEqual([kind]);
  applyEvent(ledger, { ...concurrent, evidence: [], rules: [rule] });
  expect(pendingConsumerAudits(ledger)).toEqual([]);
  expect(() => applyEvent(ledger, { ...reservation, sample: "f".repeat(64) })).toThrow();
  expect(reviewSpend([reservation], budget, now + 25 * 3600000)).toBe(0);
});
it("refutes an exact scoped difference only with linked identity and both independently labelled quantities", () => {
  const row = "| [Example](/models/example.md) | `example-api` |";
  expect(indexedModelCard(row, "example-api")?.href).toBe("/models/example.md");
  expect(indexedModelCard(row + "\n" + row, "example-api")).toBeUndefined();
  expect(
    indexedModelCard("\x60\x60\x60\n" + row + "\n\x60\x60\x60", "example-api"),
  ).toBeUndefined();
  expect(indexedModelCard(row, "example")).toBeUndefined();
  const claim =
    "Maximum output: 2K tokens (2,048) for Free Trial and 4K tokens (4,096) for paid tiers and trial customers.";
  const proof = (s: string, a = 2048, b = 4096) =>
    tierCounterexample("limits.max_completion_tokens", "limits.max_output_tokens", a, b, s);
  expect(proof(claim)).toBe(claim);
  expect(proof(claim + claim)).toBeUndefined();
  expect(proof(claim, 4096, 2048)).toBeUndefined();
  expect(proof(claim.replace("Maximum output", "Context window"))).toBeUndefined();
  expect(proof(claim.replace("paid tiers", "Dedicated tiers"))).toBeUndefined();
  const ledger = incidentLedger.parse({ incidents: {}, attempts: {} });
  applyEvent(ledger, reservation);
  const review = {
    ...reservation,
    state: "completed" as const,
    findings: [{ ...finding, decision: "needs_evidence" as const }],
  };
  applyEvent(ledger, review);
  expect(pendingFollowup([review], Date.parse(at))?.run).toBe(review.run);
  const followup = {
    kind: "review_evidence" as const,
    run: "321",
    review: review.run,
    sample: review.sample,
    index: 0,
    at,
    refuted: true,
    document: {
      key: "test",
      url: "https://example.org/card",
      hash: "e".repeat(64),
      excerpt: claim,
    },
  };
  expect(() => applyEvent(ledger, { ...followup, sample: "e".repeat(64) })).toThrow();
  applyEvent(ledger, followup);
  expect(pendingFollowup(Object.values(ledger.reviews ?? {}), Date.parse(at))).toBeUndefined();
  expect(activeRules(ledger.reviews, kind)).toEqual([]);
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
it("reuses a sealed nomination across deployments only for its provider and bounded age", () => {
  const sample = { kind: "catalog_together" as const, observed_at: at },
    time = Date.parse(at);
  expect(reusableSurvey(sample, sample.kind, time + 7 * 86400000)).toBe(true);
  expect(reusableSurvey(sample, "catalog_other", time)).toBe(false);
  expect(reusableSurvey(sample, sample.kind, time - 1)).toBe(false);
  expect(reusableSurvey(sample, sample.kind, time + 8 * 86400000 + 1)).toBe(false);
});
