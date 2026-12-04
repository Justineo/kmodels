import { describe, expect, it, vi } from "vite-plus/test";
import { z } from "zod";
import { mkdtemp, readFile, rm } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { discoverEvidenceFiles, selectSelfHealTarget } from "../scripts/self-heal/triage.ts";
import { readBoundedJson, replayProviderAssembly } from "../scripts/replay-catalog-evidence.ts";
import { evaluateBeforeAfterReplay } from "../scripts/self-heal/gate.ts";
import { parseSource } from "../src/catalog/adapters.ts";
import { collectProvider } from "../src/catalog/collector.ts";
import { fetchSource } from "../src/catalog/fetch.ts";
import { manifests, type ProviderManifest, type SourceManifest } from "../src/catalog/manifests.ts";
import { baseModel } from "../src/catalog/model.ts";
import { parseTypesafeCatalog } from "../src/catalog/typesafe.ts";
import type { FetchState } from "../src/catalog/fetch.ts";
import { sha256 } from "../src/catalog/io.ts";
import { parseDeepseekCatalog, parseDeepseekUpdates } from "../src/catalog/deepseek.ts";
import { deepseekBundle } from "./deepseek-fixture.ts";
import { contractExtensionEvidence, SourceContractError } from "../src/catalog/source-contract.ts";

vi.mock("../src/catalog/adapters.ts", () => ({ parseSource: vi.fn() }));
vi.mock("../src/catalog/fetch.ts", async (importOriginal) => ({
  ...(await importOriginal<typeof import("../src/catalog/fetch.ts")>()),
  fetchSource: vi.fn(),
}));

const observedAt = "2026-10-19T00:00:00.000Z";

describe("source contract collection", () => {
  it.each(["provider_validation", "pricing_validation"] as const)(
    "verifies %s through the complete provider collector on bound inputs",
    async (trigger) => {
      const manifest = manifests.find(({ provider }) => provider.id === "deepseek");
      const source = manifest?.sources[0];
      if (manifest === undefined || source === undefined)
        throw new Error("Missing DeepSeek source");
      vi.stubEnv("DEEPSEEK_API_KEY", undefined);
      const at = "2026-07-20T00:00:00.000Z";
      const catalog = JSON.stringify(await deepseekBundle(source));
      const updates = await readFile(
        new URL("./fixtures/deepseek/updates.html", import.meta.url),
        "utf8",
      );
      vi.mocked(fetchSource).mockImplementation(async ({ id }) => {
        const body = id === source.id ? catalog : updates;
        return {
          body,
          contentHash: sha256(body),
          etag: undefined,
          lastModified: undefined,
          dependencies: [],
        };
      });
      let corrected = false;
      vi.mocked(parseSource).mockImplementation((input) => {
        expect(input.body).toBe(input.source.id === source.id ? catalog : updates);
        if (input.source.id !== source.id)
          return {
            models:
              trigger === "provider_validation" && !corrected ? [] : parseDeepseekUpdates(input),
          };
        if (!corrected && trigger === "provider_validation") return { models: [] };
        const parsed = parseDeepseekCatalog(input);
        return corrected
          ? parsed
          : {
              ...parsed,
              models: parsed.models.map((model) => ({
                ...model,
                price_facts: model.price_facts.map((price) => ({ ...price, price: "invalid" })),
              })),
            };
      });
      const captureDir = await mkdtemp(join(tmpdir(), "kmodels-assembly-repair-"));
      vi.stubEnv("KMODELS_REPAIR_CAPTURE_DIRECTORY", captureDir);
      try {
        const { attempt } = await collectProvider(manifest, undefined, { sources: {} }, at);
        expect(attempt.assembly_evidence_hash).toMatch(/^[a-f0-9]{64}$/);
        const evidenceFiles = await discoverEvidenceFiles(captureDir);
        const selected = selectSelfHealTarget(
          {
            generated_at: at,
            providers: [{ provider_id: manifest.provider.id, signals: [], attempt }],
          },
          [],
          {
            evidenceFiles: evidenceFiles.filter(
              ({ source_id }) => source_id === "provider-deepseek",
            ),
            requireSourceEvidence: true,
          },
        );
        expect(selected).toMatchObject({
          status: "actionable",
          target: { candidates: [{ trigger }] },
        });
        const target = selected.target;
        const entry = target?.evidence_files[0];
        if (target === undefined || entry === undefined) throw new Error("Missing assembly target");
        const receipt = await readBoundedJson(join(captureDir, entry.relative_path));
        const recorded = z
          .object({ scope: z.literal("provider"), body: z.string() })
          .passthrough()
          .parse(receipt);
        const entries = z
          .looseObject({ sources: z.array(z.looseObject({ id: z.string() })) })
          .parse(JSON.parse(recorded.body));
        expect(entries.sources.map(({ id }) => id)).toEqual(manifest.sources.map(({ id }) => id));
        const partial = JSON.stringify({ ...entries, sources: entries.sources.slice(1) });
        await expect(
          replayProviderAssembly(entry.source_id, {
            ...recorded,
            body: partial,
            source_hash: sha256(partial),
          }),
        ).rejects.toThrow("provider boundary");
        const calls = vi.mocked(fetchSource).mock.calls.length;
        const baseline = await replayProviderAssembly(entry.source_id, receipt);
        corrected = true;
        const candidate = await replayProviderAssembly(entry.source_id, receipt);
        expect(vi.mocked(fetchSource).mock.calls).toHaveLength(calls);
        const verify = (after: typeof candidate) =>
          evaluateBeforeAfterReplay({
            sourceId: entry.source_id,
            baseline: { status: 0, stdout: JSON.stringify(baseline), stderr: "" },
            candidate: { status: 0, stdout: JSON.stringify(after), stderr: "" },
            targetCandidates: target.candidates,
          });
        expect(verify(candidate)).toEqual({ ok: true });
        expect(verify(baseline)).toMatchObject({ ok: false });
        expect(verify({ ...candidate, source_hash: "b".repeat(64) })).toMatchObject({ ok: false });
        expect(
          verify({
            ...candidate,
            assembly: {
              ...candidate.assembly,
              failed_sources: ["deepseek-updates"],
            },
          }),
        ).toMatchObject({ ok: false });
      } finally {
        vi.unstubAllEnvs();
        await rm(captureDir, { recursive: true, force: true });
      }
    },
  );
  it("captures an unchanged public source again while a repairable pricing issue persists", async () => {
    const manifest = manifests.find(({ provider }) => provider.id === "typesafe");
    const source = manifest?.sources[0];
    if (manifest === undefined || source === undefined) throw new Error("Missing TypeSafe source");
    const body = "Public source fixture with an unchanged pricing obligation";
    const contentHash = sha256(body);
    vi.mocked(fetchSource).mockResolvedValue({
      body,
      contentHash,
      etag: undefined,
      lastModified: undefined,
      dependencies: [],
    });
    vi.mocked(parseSource).mockImplementation((input) => {
      input.onPricingReconciliation?.({
        disposition: "unsupported",
        reason_code: "pricing_policy_unavailable",
      });
      return {
        models: [
          baseModel({
            providerId: manifest.provider.id,
            id: "test-model",
            name: "Test model",
            sourceId: source.id,
            observedAt,
          }),
        ],
      };
    });
    const selected: ProviderManifest = { ...manifest, sources: [source] };
    const previous = await collectProvider(selected, undefined, { sources: {} }, observedAt);
    expect(previous.sources).toHaveLength(1);
    const captureDir = await mkdtemp(join(tmpdir(), "kmodels-unchanged-repair-"));
    vi.stubEnv("KMODELS_REPAIR_CAPTURE_DIRECTORY", captureDir);
    try {
      const result = await collectProvider(
        selected,
        {
          catalog_version: "a".repeat(64),
          generated_at: observedAt,
          providers: [previous.provider],
          models: previous.models,
          sources: previous.sources,
          coverage: [previous.coverage],
          warnings: previous.warnings,
        },
        { sources: {} },
        "2026-10-20T00:00:00.000Z",
      );
      expect(result.attempt.sources[0]).toMatchObject({
        outcome: "unchanged",
        pricing_reconciliation: { reason_counts: { pricing_policy_unavailable: 1 } },
      });
      expect(await discoverEvidenceFiles(captureDir)).toEqual([
        expect.objectContaining({ source_id: source.id, source_hash: contentHash }),
      ]);
    } finally {
      vi.unstubAllEnvs();
      await rm(captureDir, { recursive: true, force: true });
    }
  });

  it("overlaps SageMaker regional discovery with public collection while public sources keep their order", async () => {
    vi.stubEnv("AWS_ACCESS_KEY_ID", "fixture");
    vi.stubEnv("AWS_SECRET_ACCESS_KEY", "fixture");
    const manifest = manifests.find(({ provider }) => provider.id === "amazon-sagemaker");
    if (manifest === undefined) throw new Error("Missing SageMaker manifest");
    let release = () => {};
    const catalog = new Promise<void>((resolve) => {
      release = resolve;
    });
    const started: string[] = [];
    const timings: string[] = [];
    vi.mocked(fetchSource).mockImplementation(async (source) => {
      started.push(source.id);
      if (source.id === "sagemaker-models") await catalog;
      return {
        body: "fixture",
        contentHash: "a".repeat(64),
        etag: undefined,
        lastModified: undefined,
        dependencies: [],
      };
    });
    vi.mocked(parseSource).mockReturnValue({ models: [] });
    try {
      const result = collectProvider(manifest, undefined, { sources: {} }, observedAt, (id) =>
        timings.push(id),
      );
      await vi.waitFor(() =>
        expect(started).toEqual(["sagemaker-models", "sagemaker-api-us-west-2"]),
      );
      release();
      await result;
      expect(started).toEqual([
        "sagemaker-models",
        "sagemaker-api-us-west-2",
        "sagemaker-sdk",
        "sagemaker-marketplace-api",
        "sagemaker-pricing",
      ]);
      expect(timings.sort()).toEqual(manifest.sources.map(({ id }) => id).sort());
      const caches = vi.mocked(fetchSource).mock.calls.map((call) => call[1]);
      expect(new Set(caches).size).toBe(1);
      expect(caches[0]).toBeInstanceOf(Map);
    } finally {
      release();
      vi.unstubAllEnvs();
    }
  });
  it("does not turn a fetched but rejected dependency into a successful observation", async () => {
    const manifest = manifests.find(({ provider }) => provider.id === "typesafe");
    const source = manifest?.sources[0];
    if (manifest === undefined || source === undefined) throw new Error("Missing TypeSafe source");
    const key = `${source.id}/api`;
    const prior = "2026-10-18T00:00:00.000Z";
    const state: FetchState = {
      sources: { [key]: { checkedAt: prior, lastSuccessAt: prior, consecutiveFailures: 1 } },
    };
    vi.mocked(fetchSource).mockResolvedValue({
      body: "model evidence",
      contentHash: "1".repeat(64),
      etag: undefined,
      lastModified: undefined,
      dependencies: [
        { key, contentHash: "2".repeat(64), etag: undefined, lastModified: undefined },
      ],
      dependencyFailures: [
        {
          dependency_id: key,
          impact: "claim",
          outcome: "parse_failed",
          message: "Invalid response envelope",
        },
      ],
    });
    vi.mocked(parseSource).mockImplementation(() => ({
      models: [
        baseModel({
          providerId: manifest.provider.id,
          id: "test-model",
          name: "Test model",
          sourceId: source.id,
          observedAt,
        }),
      ],
    }));
    const result = await collectProvider(
      { ...manifest, sources: [source] },
      undefined,
      state,
      observedAt,
    );
    expect(result.attempt.outcome).toBe("accepted");
    expect(state.sources[key]).toMatchObject({ consecutiveFailures: 2, lastSuccessAt: prior });
    vi.mocked(fetchSource).mockResolvedValue({
      body: "model evidence",
      contentHash: "1".repeat(64),
      etag: undefined,
      lastModified: undefined,
      dependencies: [
        { key, contentHash: "2".repeat(64), etag: undefined, lastModified: undefined },
      ],
    });
    await collectProvider({ ...manifest, sources: [source] }, undefined, state, observedAt);
    expect(state.sources[key]).toMatchObject({ consecutiveFailures: 0, lastSuccessAt: observedAt });
    vi.mocked(fetchSource).mockResolvedValue({
      body: "model evidence",
      contentHash: "1".repeat(64),
      etag: undefined,
      lastModified: undefined,
      dependencies: [],
    });
    await collectProvider({ ...manifest, sources: [source] }, undefined, state, observedAt);
    expect(state.sources[key]).toBeUndefined();
  });
  it.each(["claim", "bundle"] as const)(
    "records persistent %s failures without discarding accepted catalog facts",
    async (impact) => {
      const manifest = manifests.find(({ provider }) => provider.id === "typesafe");
      const source: SourceManifest | undefined = manifest?.sources[0];
      if (manifest === undefined || source === undefined)
        throw new Error("Missing TypeSafe source");
      const body = JSON.stringify({
        index: {
          url: source.url,
          body: await readFile(new URL("./fixtures/typesafe/models.md", import.meta.url), "utf8"),
        },
        documents: [
          {
            url: "https://docs.typesafe.ai/llms.txt",
            body: await readFile(new URL("./fixtures/typesafe/llms.txt", import.meta.url), "utf8"),
          },
        ],
      });
      if (source.linkedDocuments === undefined || source.linkedDocuments.documents === undefined)
        throw new Error("Missing TypeSafe companions");
      const selectedSource = {
        ...source,
        linkedDocuments: {
          ...source.linkedDocuments,
          documents: source.linkedDocuments.documents.map((document) =>
            document.id === "api" ? { ...document, claimLocal: impact === "claim" } : document,
          ),
        },
      };
      const dependencyId = `${source.id}/api`;
      const lastSuccess = "2026-10-18T00:00:00.000Z";
      const state: FetchState = {
        sources: {
          [dependencyId]: {
            checkedAt: lastSuccess,
            lastSuccessAt: lastSuccess,
            consecutiveFailures: 0,
          },
        },
      };
      vi.mocked(parseSource).mockImplementation(parseTypesafeCatalog);
      vi.mocked(fetchSource).mockResolvedValue({
        body,
        contentHash: "1".repeat(64),
        etag: undefined,
        lastModified: undefined,
        dependencies: [],
        dependencyFailures: [
          {
            dependency_id: dependencyId,
            impact,
            outcome: "fetch_failed",
            message: "HTTP 404",
            http_status: 404,
          },
        ],
      });
      for (const failures of [1, 2]) {
        const result = await collectProvider(
          { ...manifest, sources: [selectedSource] },
          undefined,
          state,
          observedAt,
        );
        expect(result.attempt.outcome).toBe("accepted");
        expect(result.models.map(({ model_id }) => model_id)).toEqual(["jev-1.13.0"]);
        expect(result.attempt.sources[0]).toMatchObject({
          dependency_failures: [
            {
              dependency_id: dependencyId,
              impact,
              consecutive_failures: failures,
              last_success_at: lastSuccess,
              http_status: 404,
            },
          ],
        });
        expect(state.sources[dependencyId]?.consecutiveFailures).toBe(failures);
        if (impact === "claim") {
          expect(result.pricingFailure).toBeUndefined();
          expect(result.pricing).toBeDefined();
          expect(result.pricing?.snapshot.source_records).toEqual([
            {
              id: source.id,
              url: source.url,
              observed_at: observedAt,
              content_hash: "1".repeat(64),
              extractor_version: source.extractorVersion,
            },
          ]);
        } else {
          expect(result.pricingFailure).toBe("source_unavailable");
          expect(result.pricing).toBeUndefined();
          expect(result.pricingReplaySources).toBeUndefined();
        }
      }
    },
  );
  it.each([false, true])("preserves every callback when parsing rejects: %s", async (reject) => {
    const manifest = manifests.find(({ provider }) => provider.id === "typesafe");
    const source = manifest?.sources.find(({ role }) => role === undefined || role === "catalog");
    if (manifest === undefined || source === undefined) throw new Error("Missing TypeSafe source");
    const first = contractExtensionEvidence(["/first"]);
    const second = contractExtensionEvidence(["/second", "/third"]);
    if (first === undefined || second === undefined) throw new Error("Missing test evidence");
    const rejected = { ...second, disposition: "reject" as const };
    vi.mocked(fetchSource).mockResolvedValue({
      body: "test source",
      contentHash: "1".repeat(64),
      dependencies: [],
      etag: undefined,
      lastModified: undefined,
    });
    vi.mocked(parseSource).mockImplementation(({ onContractFinding }) => {
      onContractFinding?.(first);
      onContractFinding?.(second);
      if (reject) throw new SourceContractError("Rejected test source", rejected);
      return {
        models: [
          baseModel({
            providerId: manifest.provider.id,
            id: "test-model",
            name: "Test model",
            sourceId: source.id,
            observedAt,
          }),
        ],
      };
    });
    const result = await collectProvider(
      { ...manifest, sources: [source] },
      undefined,
      { sources: {} },
      observedAt,
    );
    const attempt = result.attempt.sources[0];
    expect(attempt).toMatchObject({ outcome: reject ? "parse_failed" : "changed" });
    expect(attempt).toHaveProperty(
      "contract_findings",
      expect.arrayContaining(reject ? [first, second, rejected] : [first, second]),
    );
    expect(attempt).not.toHaveProperty("contract_finding");
    if (!reject) expect(attempt).toHaveProperty("pricing_reconciliation.observed_items", 1);
  });
});
