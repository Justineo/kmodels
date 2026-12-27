import { expect, it, vi } from "vite-plus/test";
import { publishedWebRequests } from "../scripts/check-discovery-repairs.ts";
import { collectProvider } from "../src/catalog/collector.ts";
import { fetchSource } from "../src/catalog/fetch.ts";
import { sha256 } from "../src/catalog/io.ts";
import { manifests } from "../src/catalog/manifests.ts";
import { priceDataExport } from "../src/catalog/pricing-lookup-export.ts";
import { prepareCatalogPair } from "../src/catalog/pricing-publication.ts";
import { deepseekBundle } from "./deepseek-fixture.ts";

vi.mock("../src/catalog/fetch.ts", async (original) => ({
  ...(await original<typeof import("../src/catalog/fetch.ts")>()),
  fetchSource: vi.fn(),
}));

it("requires both direct web tariffs and their dated server-tool exemptions in the export", async () => {
  const manifest = manifests.find((m) => m.provider.id === "deepseek");
  const source = manifest?.sources.find((s) => s.id === "deepseek-catalog");
  if (!manifest || !source) throw Error("Missing DeepSeek manifest");
  const body = JSON.stringify(await deepseekBundle(source));
  vi.mocked(fetchSource).mockResolvedValue({
    body,
    contentHash: sha256(body),
    etag: undefined,
    lastModified: undefined,
    dependencies: [],
  });
  const at = "2026-12-27T01:00:00.000Z";
  const result = await collectProvider(
    { ...manifest, sources: [source] },
    undefined,
    { sources: {} },
    at,
  );
  const input = result.pricingReplaySources?.[0];
  const pricing = result.pricing;
  if (!input || !pricing) throw Error("Missing accepted DeepSeek prices");
  const pair = prepareCatalogPair(
    {
      catalog_version: "a".repeat(64),
      generated_at: at,
      providers: [result.provider],
      models: result.models,
      sources: result.sources,
      coverage: [result.coverage],
      warnings: result.warnings,
    },
    {
      books: pricing.books,
      provider_snapshots: [pricing.snapshot],
      provider_vocabularies: [pricing.vocabulary],
      model_dispositions: pricing.model_dispositions,
    },
  );
  const data = priceDataExport(pair.catalog, pair.pricing);
  expect(publishedWebRequests(data, input)).toBe(true);
  expect(publishedWebRequests(data, { ...input, content_hash: "b".repeat(64) })).toBe(false);
  for (const key of ["web-search", "web-fetch"]) {
    const changed = structuredClone(data);
    const provider = changed.providers[0];
    const book = provider?.books.find((b) => b.book_key === "service:" + key);
    const offer = book?.offers[0];
    const term = offer?.terms[0];
    const state = offer?.states[0];
    if (!provider || !book || !state?.validity?.from || term?.kind !== "rate")
      throw Error("Missing web tariff");
    const verify = () => publishedWebRequests(changed, input);
    for (const [i, rate] of term.variants.entries()) {
      term.variants[i] = {
        ...rate,
        price: { ...rate.price, value: { numerator: "7", denominator: "1000" } },
      };
      expect(verify()).toBe(false);
      term.variants[i] = {
        ...rate,
        price: {
          ...rate.price,
          per: { factors: [{ unit: { namespace: "kmodels", value: "token" }, power: 1 }] },
        },
      };
      expect(verify()).toBe(false);
      term.variants[i] = { ...rate, applicability_id: state.applicability_id };
      expect(verify()).toBe(false);
      term.variants[i] = { ...rate, evidence: state.evidence };
      expect(verify()).toBe(false);
      term.variants[i] = rate;
    }
    const [first, second] = term.variants;
    if (!first || !second) throw Error("Missing currency");
    term.variants = [first, { ...second, evidence: first.evidence }];
    expect(verify()).toBe(false);
    term.variants = [first, { ...second, applicability_id: first.applicability_id }];
    expect(verify()).toBe(false);
    term.variants = [first, second];
    const original = structuredClone(state);
    state.applicability_id = first.applicability_id;
    expect(verify()).toBe(false);
    state.applicability_id = original.applicability_id;
    state.validity.from.value = "2026-11-18T03:59:59.000Z";
    expect(verify()).toBe(false);
    Object.assign(state, original);
    expect(verify()).toBe(true);
    provider.books = provider.books.filter((b) => b !== book);
    expect(verify()).toBe(false);
  }
});
