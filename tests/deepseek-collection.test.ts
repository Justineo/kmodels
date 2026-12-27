import { readFile } from "node:fs/promises";
import { deepseekBundle as catalogBundle } from "./deepseek-fixture.ts";
import { describe, expect, it, vi } from "vite-plus/test";
import { collectProvider, pricingCompilationEntries } from "../src/catalog/collector.ts";
import { selectSelfHealTarget } from "../scripts/self-heal/triage.ts";
import { evaluateBeforeAfterReplay } from "../scripts/self-heal/gate.ts";
import { replayCatalogEvidence } from "../scripts/replay-catalog-evidence.ts";
import { fetchSource } from "../src/catalog/fetch.ts";
import { manifests, type ProviderManifest } from "../src/catalog/manifests.ts";
import { sha256 } from "../src/catalog/io.ts";
import { composeCatalogPair } from "../src/catalog/pricing-pair-transition.ts";
import { prepareCatalogPair } from "../src/catalog/pricing-publication.ts";
import { createPricingCompilationSnapshot } from "../src/catalog/pricing-compilation.ts";
import { failedPricingTransition } from "../src/catalog/pricing-transition.ts";
import { catalogModels } from "../src/catalog/publication.ts";
import type { Catalog } from "../src/catalog/schema.ts";
import type { PricingCatalog } from "../src/catalog/pricing-schema.ts";

vi.mock("../src/catalog/fetch.ts", async (importOriginal) => ({
  ...(await importOriginal<typeof import("../src/catalog/fetch.ts")>()),
  fetchSource: vi.fn(),
}));

const previousAt = "2026-07-20T00:00:00.000Z";
const currentAt = "2026-07-21T00:00:00.000Z";
function core(result: Awaited<ReturnType<typeof collectProvider>>, at: string): Catalog {
  return {
    catalog_version: "1".repeat(64),
    generated_at: at,
    providers: [result.provider],
    models: result.models,
    sources: result.sources,
    coverage: [result.coverage],
    warnings: result.warnings,
  };
}

async function fixture(name: string): Promise<string> {
  return readFile(new URL(`./fixtures/deepseek/${name}.html`, import.meta.url), "utf8");
}

describe("DeepSeek commercial dependency isolation", () => {
  it("captures persistent service drift and requires restored billing evidence on replay", async () => {
    const manifest = manifests.find((m) => m.provider.id === "deepseek");
    const source = manifest?.sources.find((s) => s.id === "deepseek-catalog");
    if (!manifest || !source) throw Error("Missing DeepSeek catalog");
    const bundle = await catalogBundle(source);
    // Align the fixture's two independent inventory disagreements to isolate billing.
    for (const doc of bundle.documents) {
      if (doc.url.endsWith("/create-completion"))
        doc.body = doc.body.replace(
          "<code>deepseek-v4-pro",
          "<code>deepseek-v4-flash</code>, <code>deepseek-v4-pro",
        );
      if (doc.url.endsWith("/list-models"))
        doc.body = doc.body.replace(
          '{"id":"deepseek-v4-pro"',
          '{"id":"deepseek-v4-flash-vision-exp","object":"model","owned_by":"deepseek"},{"id":"deepseek-v4-pro"',
        );
    }
    const original = JSON.stringify(bundle);
    const guide = bundle.documents.find((doc) => doc.url.includes("/guides/search/"));
    if (!guide) throw Error("Missing search guide");
    guide.body = guide.body.replace("non-empty", "empty");
    const body = JSON.stringify(bundle);
    const hash = sha256(body);
    vi.mocked(fetchSource).mockResolvedValue({
      body,
      contentHash: hash,
      etag: undefined,
      lastModified: undefined,
      dependencies: [],
    });
    const selected: ProviderManifest = { ...manifest, sources: [source] };
    const prior = await collectProvider(selected, undefined, { sources: {} }, previousAt);
    const next = await collectProvider(
      selected,
      core(prior, previousAt),
      { sources: {} },
      currentAt,
    );
    expect(next.attempt.sources[0]).toMatchObject({ outcome: "unchanged", content_hash: hash });
    const report = {
      schema_version: 2,
      generated_at: currentAt,
      providers: [{ provider_id: "deepseek", signals: [], attempt: next.attempt }],
    };
    const sourceId = source.id;
    const select = (source_hash: string) =>
      selectSelfHealTarget(report, [], {
        requireSourceEvidence: true,
        evidenceFiles: [
          { source_id: sourceId, source_hash, sha256: hash, relative_path: "capture.json.gz" },
        ],
      });
    expect(select(sha256(original)).status).toBe("idle");
    const { target, skipped_providers } = select(hash);
    expect(skipped_providers).toMatchObject([{ reason: "missing_evidence" }]);
    if (!target) throw Error("Missing service repair");
    expect(target.candidates[0]).toMatchObject({
      source_hash: hash,
      pricing_obligations: { web_requests: true },
      diagnostics: [expect.objectContaining({ path: "/pricing/web_requests" })],
    });
    const replay = (value: string) =>
      replayCatalogEvidence(sourceId, {
        source_id: sourceId,
        source_url: source.url,
        scope: "source",
        body: value,
        source_hash: sha256(value),
        observed_at: currentAt,
      });
    const baseline = replay(body);
    expect(baseline.rejected_pricing_documents).toBe(1);
    expect(baseline.web_requests_verified).toBe(false);
    const output = (summary: unknown) => ({
      status: 0,
      stdout: JSON.stringify(summary),
      stderr: "",
    });
    const compare = (candidate: unknown) =>
      evaluateBeforeAfterReplay({
        sourceId,
        targetCandidates: target.candidates,
        baseline: output(baseline),
        candidate: output(candidate),
      });
    const restored = replay(original);
    expect(restored.rejected_pricing_documents).toBe(0);
    expect(restored.web_requests_verified).toBe(true);
    const repaired = { ...restored, source_hash: hash };
    expect(compare(repaired)).toEqual({ ok: true });
    expect(compare(restored).ok).toBe(false);
    expect(compare({ ...repaired, web_requests_verified: false }).ok).toBe(false);
    expect(compare({ ...repaired, rejected_pricing_documents: 1 }).ok).toBe(false);
    bundle.documents = bundle.documents.filter((doc) => doc !== guide);
    const missing = replay(JSON.stringify(bundle));
    expect(missing.pricing_obligations).toBeUndefined();
    expect(missing.web_requests_verified).toBeUndefined();
    const incomplete = JSON.stringify(bundle);
    vi.mocked(fetchSource).mockResolvedValue({
      body: incomplete,
      contentHash: sha256(incomplete),
      etag: undefined,
      lastModified: undefined,
      dependencies: [],
      dependencyFailures: [
        {
          dependency_id: sourceId + "/search-billing",
          impact: "bundle",
          outcome: "fetch_failed",
          http_status: 503,
          message: "HTTP 503",
        },
      ],
    });
    const outage = await collectProvider(selected, undefined, { sources: {} }, currentAt);
    expect(outage.pricingFailure).toBe("source_unavailable");
    expect(
      selectSelfHealTarget(
        {
          ...report,
          providers: [{ provider_id: "deepseek", signals: [], attempt: outage.attempt }],
        },
        [],
      ).status,
    ).toBe("idle");
  });
  it.each(["fetch", "parse"])(
    "keeps lifecycle %s failure local to the optional update overlay",
    async (failure) => {
      const manifest = manifests.find(({ provider }) => provider.id === "deepseek");
      const source = manifest?.sources.find(({ id }) => id === "deepseek-catalog");
      const updates = manifest?.sources.find(({ id }) => id === "deepseek-updates");
      if (manifest === undefined || source === undefined || updates === undefined)
        throw new Error("Missing DeepSeek sources");
      const selected: ProviderManifest = { ...manifest, sources: [source, updates] };
      const bundle = await catalogBundle(source);
      const updateBody = await fixture("updates");
      let failed = false;
      vi.mocked(fetchSource).mockImplementation(async (selected) => {
        if (failed && selected.id === updates.id && failure === "fetch")
          throw new Error("HTTP 503");
        const body =
          selected.id === updates.id
            ? failed
              ? "<article><h1>Change Log</h1></article>"
              : updateBody
            : JSON.stringify(bundle);
        return {
          body,
          contentHash: sha256(body),
          etag: undefined,
          lastModified: undefined,
          dependencies: [],
        };
      });
      const prior = await collectProvider(selected, undefined, { sources: {} }, previousAt);
      if (prior.pricing === undefined) throw new Error(JSON.stringify(prior.attempt));
      const priorFlash = prior.models.find(({ model_id }) => model_id === "deepseek-v4-flash");
      expect(priorFlash?.release_date).toBe("2026-04-24");
      failed = true;
      const next = await collectProvider(
        selected,
        core(prior, previousAt),
        { sources: {} },
        currentAt,
      );
      expect(next.coverage.status).toBe("fresh");
      expect(next.attempt.pricing).toEqual({ outcome: "accepted" });
      expect(next.pricing?.snapshot).toMatchObject({
        publication: "fresh",
        observed_at: currentAt,
      });
      expect(
        next.models.find(({ model_id }) => model_id === "deepseek-v4-flash")?.release_date,
      ).toBe(priorFlash?.release_date);
      expect(next.sources.find(({ id }) => id === updates.id)?.observed_at).toBe(previousAt);
      expect(next.attempt.sources).toContainEqual(
        expect.objectContaining({
          source_id: updates.id,
          outcome: `${failure}_failed`,
          consecutive_failures: 1,
        }),
      );
    },
  );
  it.each([
    "Chinese time",
    "USD time",
    "currency disagreement",
    "unbound column",
    "missing CNY",
    "service scope",
    "service guide",
  ])(
    "retains accepted pricing/replay and compatible catalog facts after %s drift",
    async (failure) => {
      const manifest = manifests.find(({ provider }) => provider.id === "deepseek");
      const source = manifest?.sources.find(({ id }) => id === "deepseek-catalog");
      if (manifest === undefined || source === undefined)
        throw new Error("Missing DeepSeek source");
      const singleSource: ProviderManifest = { ...manifest, sources: [source] };
      const bundle = await catalogBundle(source);
      const respond = (hash: string) =>
        vi.mocked(fetchSource).mockResolvedValue({
          body: JSON.stringify(bundle),
          contentHash: hash.repeat(64),
          etag: undefined,
          lastModified: undefined,
          dependencies: [],
        });
      respond("1");
      const prior = await collectProvider(singleSource, undefined, { sources: {} }, previousAt);
      if (prior.pricing === undefined || prior.pricingReplaySources === undefined)
        throw new Error(JSON.stringify(prior.attempt));
      expect(
        prior.pricing.books.filter((book) => book.scope.kind === "provider_resource"),
      ).toHaveLength(2);
      const catalog = core(prior, previousAt);
      const pricing: PricingCatalog = {
        provider_vocabularies: [prior.pricing.vocabulary],
        provider_snapshots: [prior.pricing.snapshot],
        model_dispositions: prior.pricing.model_dispositions,
        books: prior.pricing.books,
      };
      const accepted = prepareCatalogPair(catalog, pricing);
      const replay = createPricingCompilationSnapshot(accepted, [
        { provider_id: "deepseek", sources: prior.pricingReplaySources },
      ]);
      const cny = bundle.documents.find(({ url }) => url.includes("/zh-cn/"));
      if (cny === undefined) throw new Error("Missing CNY fixture");
      if (failure === "Chinese time") cny.body = cny.body.replaceAll("12:00", "13:00");
      if (failure === "USD time")
        bundle.index.body = bundle.index.body.replaceAll("01:00", "02:00");
      if (failure === "currency disagreement")
        cny.body = cny.body.replace(
          /空闲时段价格为高峰时段价格的一半。[\s\S]*?统一按照低谷时段价格收取调用费用。/,
          "高峰时段为北京时间周一至周五 9:00 - 12:00、14:00 - 18:00（其余为空闲时段）。",
        );
      if (failure === "unbound column")
        bundle.index.body = bundle.index.body.replace(
          "deepseek-v4-pro</td>",
          "unbound model id</td>",
        );
      if (failure === "missing CNY")
        bundle.documents = bundle.documents.filter((document) => document !== cny);
      if (failure === "service scope") {
        const guide = bundle.documents.find((doc) => doc.url.includes("/guides/search/"));
        if (guide === undefined) throw new Error("Missing service guide");
        guide.body = guide.body.replace(/produces a\s+result/, "produces output");
      }
      if (failure === "service guide") {
        const guide = bundle.documents.find((doc) => doc.url.includes("/guides/search/"));
        if (guide === undefined) throw new Error("Missing service guide");
        guide.body = guide.body.replace(/directly from the\s+client/, "directly from a server");
      }
      bundle.index.body = bundle.index.body.replace("DeepSeek-V4-Flash-0731", "Updated-Flash");
      respond("2");
      const next = await collectProvider(singleSource, catalog, { sources: {} }, currentAt);
      expect(next.attempt.outcome).toBe("accepted");
      expect(next.coverage.status).toBe("fresh");
      expect(next.models.find(({ model_id }) => model_id === "deepseek-v4-flash")?.name).toBe(
        "Updated-Flash",
      );
      expect(next.pricing).toBeUndefined();
      expect(next.pricingReplaySources).toBeUndefined();
      expect(next.pricingFailure).toBe("source_schema_changed");
      const transition = failedPricingTransition("deepseek", currentAt, "source_schema_changed");
      const composed = composeCatalogPair(catalog, core(next, currentAt), pricing, [transition]);
      expect(prior.coverage.pricing_term_count).toBeGreaterThan(0);
      expect(composed.catalog.coverage[0]?.pricing_term_count).toBe(
        prior.coverage.pricing_term_count,
      );
      expect(catalogModels(composed.catalog).providers.deepseek?.coverage?.pricing_term_count).toBe(
        prior.coverage.pricing_term_count,
      );
      if (failure === "unbound column") {
        expect(composed.catalog.models).toEqual(catalog.models);
        expect(
          composed.catalog.warnings.some(({ code }) => code === "retained_pricing_core_mismatch"),
        ).toBe(true);
      } else expect(composed.catalog.models).toEqual(next.models);
      expect(composed.pricing.books).toEqual(pricing.books);
      expect(composed.pricing.provider_snapshots[0]).toMatchObject({
        publication: "retained",
        observed_at: previousAt,
        refresh_failure: { code: "source_schema_changed", attempted_at: currentAt },
      });
      const candidate = prepareCatalogPair(composed.catalog, composed.pricing);
      const entries = pricingCompilationEntries(candidate, [next], new Set(), replay);
      expect(entries).toEqual(replay.providers);
      expect(createPricingCompilationSnapshot(candidate, entries).providers).toEqual(
        replay.providers,
      );
    },
  );
});
