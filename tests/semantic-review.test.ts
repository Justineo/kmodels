import { mkdtemp, mkdir, readFile, rm, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { gzipSync } from "node:zlib";
import { expect, it, vi } from "vite-plus/test";
import { sha256, stableCompactJson } from "../src/catalog/io.ts";
import { inputEvidence } from "../scripts/nvidia-retrieval-contract.ts";
import {
  alternateClaim,
  archivedContexts,
  catalogContext,
  contextClaim,
  sealCatalog,
} from "../scripts/self-heal/review-context.ts";
import { modelConsumer } from "../scripts/audit-publication.ts";
import {
  activeRules,
  authorizedRule,
  nativeFacts,
  publicRows,
  semanticChecks,
  suggestion,
  reviewEvent,
} from "../scripts/semantic-contract.ts";
import {
  reviewSpend,
  reviewAllowance,
  followup,
  followupAttempts,
  pendingFollowup,
  reusableSurvey,
  reviewInput,
  reviewPaths,
  reviewRates,
  reviewRequest,
} from "../scripts/self-heal/semantic-review.ts";
import { indexedModelCard, tierCounterexample } from "../scripts/self-heal/review-documents.ts";
import { applyEvent, incidentLedger } from "../scripts/self-heal/incidents.ts";
import { maintenanceHealth } from "../scripts/self-heal/health.ts";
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
it("preserves managed Vertex versions in a mixed export without widening nominations", () => {
  const id = "claude-opus-4@20250514";
  const index = (provider_id: string, version: string) => ({
    provider_id,
    models: ["gemini-2.5-pro", version].map((model_id) => ({ model_id, variants: [] })),
  });
  expect(publicRows.parse(index("vertex", id)).models).toEqual(index("vertex", id).models);
  expect(publicRows.safeParse(index("anthropic", id)).success).toBe(false);
  for (const invalid of ["claude-opus-4@latest", "claude-opus-4@2025051", "other@20250514"])
    expect(publicRows.safeParse(index("vertex", invalid)).success).toBe(false);
  expect(suggestion.safeParse({ ...finding, model_id: id }).success).toBe(false);
});
it("rotates unavailable packets behind untouched reviews without promoting their claims", () => {
  const now = Date.parse(at) + 86400000;
  const reviews = ["1", "2", "3", "4"].map((run) => ({
    ...reservation,
    run,
    state: "completed" as const,
    findings: [
      {
        ...finding,
        decision: "needs_evidence" as const,
        ...(run === "3" && { followup: { run: "4", at, strategy: 3 as const } }),
      },
    ],
  }));
  const ledger = incidentLedger.parse({
    incidents: {},
    attempts: {},
    reviews: Object.fromEntries(reviews.map((review) => [review.run, review])),
  });
  for (const review of reviews.slice(0, 3))
    for (const { event } of followupAttempts(review, "5", now)) applyEvent(ledger, event);
  const queue = Object.values(ledger.reviews ?? {});
  expect(pendingFollowup(queue, now)?.run).toBe("4");
  const snapshot = {
    generated_at: at,
    core_catalog_version: "v",
    data: { provider_snapshots: [] },
  };
  expect(maintenanceHealth(ledger, snapshot, now).followup).toMatchObject({
    due_reviews: 3,
    due_findings: 3,
    next_run: "4",
    next_audit: kind,
    last_completed_at: at,
  });
  const expired = maintenanceHealth(ledger, snapshot, now + 28 * 86400000);
  expect(expired.findings.unresolved).toBe(4);
  expect(expired.followup).toMatchObject({ due_reviews: 0, due_findings: 0, next_run: null });
  expect(pendingFollowup(queue.slice(0, 3), now)?.run).toBe("1");
  expect(ledger.reviews?.["3"]?.findings[0]).toMatchObject({
    decision: "needs_evidence",
    followup: { run: "5", strategy: 3 },
  });
});
it("rotates retired review sources only after checking the original journal binding", async () => {
  const root = await mkdtemp(join(tmpdir(), "retired-review-"));
  const hashes = { guide: sha256("guide"), models: sha256("models"), provider: sha256("provider") };
  const original = reviewEvent.parse({
    ...reservation,
    audit: "catalog_meta",
    evidence: sha256(stableCompactJson(hashes)),
    sample: sha256("sample"),
  });
  const review = reviewEvent.parse({
    ...original,
    state: "completed",
    findings: [{ ...finding, decision: "needs_evidence", followup: { run: "4", at, strategy: 2 } }],
  });
  const now = Date.parse(at) + 86400000;
  try {
    vi.stubEnv("GITHUB_RUN_ID", "5");
    vi.setSystemTime(now);
    const dir = join(root, review.audit);
    await mkdir(dir);
    await writeFile(
      join(dir, "result.json"),
      JSON.stringify({
        kind: review.audit,
        observed_at: at,
        source: "https://example.org/retired",
        snapshot: { generatedAt: at, coreCatalogVersion: sha256("snapshot") },
        status: "verified",
        hashes,
      }),
    );
    await writeFile(
      join(root, "packet.json"),
      JSON.stringify({ reservation: original, model: "model", input: "sample", ids: ["voice"] }),
    );
    await followup(review, root, false);
    expect(JSON.parse(await readFile(join(root, "followup.json"), "utf8"))).toEqual(
      followupAttempts(review, "5", now).map(({ event }) => event),
    );
    await expect(followup({ ...review, evidence: sha256("changed") }, root, false)).rejects.toThrow(
      "Review evidence changed",
    );
  } finally {
    vi.useRealTimers();
    vi.unstubAllEnvs();
    await rm(root, { recursive: true, force: true });
  }
});
it("retains the exact public survey export for follow-up after the release expires", async () => {
  const dir = await mkdtemp(join(tmpdir(), "blind-archive-"));
  try {
    const packet = join(dir, "packet");
    const followup = join(packet, "followup-evidence");
    await mkdir(followup, { recursive: true });
    const catalog = JSON.stringify({
      generated_at: at,
      catalog_version: "same",
      data: { models: [] },
    });
    const snapshot = { generatedAt: at, coreCatalogVersion: "same" };
    await writeFile(join(dir, "catalog-index.json.gz"), gzipSync(catalog));
    await expect(
      sealCatalog(packet, { ...snapshot, coreCatalogVersion: "other" }, dir),
    ).rejects.toThrow("deployment");
    const digest = await sealCatalog(packet, snapshot, dir);
    expect(digest).toBe(sha256(catalog));
    expect((await archivedContexts(followup, snapshot, digest)).hash).toBe(digest);
    await writeFile(join(packet, "catalog-index.json.gz"), gzipSync(catalog + " "));
    await expect(archivedContexts(followup, snapshot, digest)).rejects.toThrow("Changed");
  } finally {
    await rm(dir, { recursive: true, force: true });
  }
});
it("ignores off-screen document revisions without suppressing changed source facts or excerpts", () => {
  const sample = (hash: string, excerpt = "witness", fact = 42) => {
    const url = "https://example.org/models/new";
    return reviewInput({
      provider: "example",
      samples: [
        {
          official: { id: "new", hash: fact },
          first_party_documents: [{ id: "new", source_document: url, source_sha256: hash }],
        },
      ],
      links: [],
      available: [],
      documents: [{ key: "model", url, excerpt, hash }],
    });
  };
  expect(sample("a")).toBe(sample("b"));
  expect(sample("a")).not.toBe(sample("b", "new witness"));
  expect(sample("a")).not.toBe(sample("b", "witness", 43));
  expect(reviewRates([{ meter: "output_text", status: "different_deployment" }])).toBeUndefined();
  expect(reviewRates([{ meter: "output_text", status: "unresolved" }])).toHaveLength(1);
});
it("binds packet-root and relative evidence paths to the named sample only", () => {
  const paths = {
    ...finding,
    source: "samples[1].official.limit",
    target: "samples.1.published[0].limits.max_input_tokens",
  };
  expect(reviewPaths(paths, ["other", "voice"])).toMatchObject({
    source: "official.limit",
    target: "limits.max_input_tokens",
  });
  expect(reviewPaths(paths, ["voice", "other"])).toBeUndefined();
  expect(
    reviewPaths({ ...paths, target: "samples.0.published.0.limits" }, ["other", "voice"]),
  ).toBeUndefined();
});
it("requires a matching raw task, canonical task and exact live route on the same public variant", () => {
  const id = "vendor/model",
    source = "huggingface-hf-inference";
  const proposed = {
    ...finding,
    model_id: id,
    source: "inferenceProviderMapping.0.task",
    target: "tasks",
    counterevidence: "Documented taxonomy with raw task and live route",
  };
  const native = { provider: "hf-inference", task: "fill-mask", providerId: id, status: "live" };
  const claim = (mapping = native) =>
    alternateClaim(
      proposed,
      { id },
      {},
      JSON.stringify([{ id, inferenceProviderMapping: [mapping] }]),
      source,
    );
  const proof = claim();
  if (!proof) throw Error("Expected a route claim");
  for (const change of [{ status: "staging" }, { providerId: "other" }])
    expect(claim({ ...native, ...change })).toBeUndefined();
  const route = {
    provider: native.provider,
    task: native.task,
    source_ref: source,
    provider_model_id: id,
    status: "live",
  };
  const model = {
    provider_id: "owner",
    model_id: id,
    uid: "exact",
    id_kind: "api_id",
    tasks: ["text_generation"],
    task_evidence: [
      {
        task: "text_generation",
        raw_value: native.task,
        kind: "provider_task",
        namespace: "test",
        source_ref: source,
      },
    ],
    routes: [route],
  };
  const match = (changes: Record<string, unknown>) =>
    catalogContext(
      { generated_at: at, catalog_version: "same", data: { models: [{ ...model, ...changes }] } },
      { generatedAt: at, coreCatalogVersion: "same" },
    )("owner", id, "exact", proof);
  expect(match({})).toContain("fill-mask");
  for (const change of [
    { routes: [] },
    { tasks: [] },
    { task_evidence: [] },
    { routes: [{ ...route, provider: "other" }] },
    { id_kind: "alias" },
  ])
    expect(match(change)).toBeUndefined();
});
it("requires every declared instance in the exact deployed profile set", () => {
  const field = "Supported Inference Instance Types";
  const proof = alternateClaim(
    {
      ...finding,
      source: "official." + field,
      target: "availability",
      counterevidence: "An exported deployment record",
    },
    { id: "voice", [field]: "ml.a, ml.b" },
    {},
    "",
    "sagemaker-models",
  );
  if (!proof) throw Error("Expected instance types");
  const match = (all: string[]) =>
    catalogContext(
      {
        generated_at: at,
        catalog_version: "same",
        data: {
          models: [
            {
              provider_id: "source",
              model_id: "voice",
              id_kind: "api_id",
              uid: "uid",
              deployment: { region: "local", profiles: all.map((i) => ({ instance_types: [i] })) },
            },
          ],
        },
      },
      { generatedAt: at, coreCatalogVersion: "same" },
    )("source", "voice", "uid", proof);
  expect(match(["ml.a", "ml.b"])).toContain("ml.b");
  expect(match(["ml.a", "ml.b-extra"])).toBeUndefined();
});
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
  const both =
    "Context window: 8K tokens (8,192) for Free Trial and 16K tokens (16,384) for paid tiers and trial customers. " +
    claim;
  const group = (summary: string, counter = "The lower limits apply to a different tier") =>
    tierCounterexample(
      "limits",
      "limits",
      { max_context_length: 8192, max_completion_tokens: 2048 },
      { context_tokens: 16384, max_output_tokens: 4096 },
      summary,
      counter,
    );
  expect(group(both)).toBe(both);
  expect(group(claim)).toBeUndefined();
  expect(group(both.replace("16,384", "8,192"))).toBeUndefined();
  expect(group(both, "Expose the separate Free Trial limits")).toBeUndefined();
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
