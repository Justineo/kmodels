import { afterEach, describe, expect, it, vi } from "vite-plus/test";
import { packageWebsiteChunks } from "../src/catalog/website-chunk-writer.ts";
import { WEBSITE_DETAIL_CHUNK_MAX_BYTES } from "../src/catalog/website-schema.ts";
import { storeInferencePrices } from "../src/catalog/website-inference-storage.ts";
import {
  loadWebsiteModelDetail,
  loadWebsiteProviderPricing,
  loadWebsiteProviderPricingChunk,
  loadWebsiteProviderPricingOffer,
} from "../src/catalog/website-loader.ts";
import type {
  WebsiteDetailChunk,
  WebsiteInferencePrice,
  WebsiteModel,
  WebsiteModelDetail,
  WebsiteOfferChunk,
  WebsitePricingOffer,
  WebsiteProvider,
  WebsiteProviderPricingChunk,
} from "../src/catalog/website-schema.ts";

const model = {
  provider_id: "test",
  model_id: "model",
  name: "Model",
  aliases: [],
  tasks: [],
  status: "active",
  release_stage: "stable",
  detail_chunk: 0,
  uid: "test/model",
  pricing: { outcome: "unknown" },
} satisfies WebsiteModel;

const capabilities: WebsiteModelDetail["capabilities"] = {
  reasoning: "unknown",
  tool_call: "unknown",
  structured_output: "unknown",
  streaming: "unknown",
  batch: "unknown",
  prompt_cache: "unknown",
  fine_tuning: "unknown",
  citations: "unknown",
  code_execution: "unknown",
  context_management: "unknown",
  effort_control: "unknown",
  computer_use: "unknown",
};

const provider = {
  id: "test",
  name: "Test",
  pricing_coverage: {
    representative_models: 0,
    offer_models: 0,
    unknown_models: 1,
    not_applicable_models: 0,
    standalone_resources: 1,
    detail_chunks: 1,
  },
} satisfies WebsiteProvider;

function pricingOffer(id = "b"): WebsitePricingOffer {
  return {
    id: id.repeat(64),
    title: "Usage",
    group: "standalone",
    billing_mode: { label: "Usage" },
    state_summary: "Price not published",
    selectors: [],
    states: [],
    rates: [],
    allowances: [],
    contributions: [],
    enrollment: [],
    settlement: [],
    unnormalized_count: 0,
    unnormalized: [],
  };
}

function providerPricingChunk(
  dataVersion: string,
  chunk = 0,
  title = "Search",
  references: [number, number][] = [[0, 0]],
): WebsiteProviderPricingChunk {
  return {
    schema_version: 3,
    data_version: dataVersion,
    provider_id: provider.id,
    chunk,
    resources: [
      {
        id: (chunk === 0 ? "a" : "d").repeat(64),
        title,
        kind: "Service",
        raw_only: false,
        offers: [
          {
            id: "b".repeat(64),
            title: "Usage",
            billing_mode: { label: "Usage" },
            state_summary: "Price not published",
            offer_refs: references,
          },
        ],
      },
    ],
  };
}

function detailChunk(dataVersion: string, description: string): WebsiteDetailChunk {
  return {
    schema_version: 7,
    data_version: dataVersion,
    provider_id: model.provider_id,
    chunk: model.detail_chunk,
    details: [
      {
        model_ref: model.uid,
        description,
        modalities: { input: [], output: [] },
        capabilities,
        scope: "global_catalog",
      },
    ],
  };
}

function offerChunk(dataVersion: string, values = [pricingOffer()]): WebsiteOfferChunk {
  return {
    schema_version: 3,
    data_version: dataVersion,
    provider_id: model.provider_id,
    chunk: 0,
    offers: values,
  };
}

afterEach(() => vi.unstubAllGlobals());

describe("website detail loading", () => {
  it.each([7, 12])("restores shared ID tariffs from schema %s without evidence", async (wire) => {
    const dataVersion = wire.toString(16).padStart(2, "0").repeat(32);
    const at = "2026-11-02T00:00:00.000Z";
    const prices: WebsiteInferencePrice[] = ["us", "global"].map((region) => ({
      model_id: `${region}.model`,
      status: "unknown",
      explanation: "No applicable price",
      missing_conditions: [],

      candidates: [],
      matching: {
        generated_at: at,
        observed_at: at,
        rules: [
          {
            model_ref: model.uid,
            offer_refs: ["a".repeat(64)],
            fixed_selectors: [
              {
                kind: "categorical",
                dimension: { namespace: "kmodels", value: "region" },
                value: { namespace: "provider", provider_id: "test", value: region },
              },
            ],
          },
        ],
        offers: [
          {
            id: "a".repeat(64),
            states: [
              { state: "not_published", semantics: 0, applicability: { any_of: [{ all_of: [] }] } },
            ],
            relations: [],
            terms: [],
          },
        ],
        referenced_rates: [],
      },
    }));
    const chunk = detailChunk(dataVersion, "Shared ID tariffs");
    const stored = storeInferencePrices(prices);
    expect(stored[1]?.matching_ref).toBe(0);
    const inference_prices =
      wire === 7
        ? stored.map((price) => ({ ...price, evidence_urls: ["https://example.com/mapping"] }))
        : stored;
    const detail = {
      ...chunk,
      schema_version: wire,
      details: chunk.details.map((modelDetail) => ({ ...modelDetail, inference_prices })),
    };
    vi.stubGlobal("fetch", async () => new Response(JSON.stringify(detail)));
    const loaded = await loadWebsiteModelDetail(dataVersion, model);
    expect(loaded.inference_prices).toEqual(prices);
  });

  it("rejects oversized deferred details before parsing", async () => {
    const version = "02".repeat(32);
    vi.stubGlobal(
      "fetch",
      async () => new Response(" ".repeat(WEBSITE_DETAIL_CHUNK_MAX_BYTES + 1)),
    );
    await expect(loadWebsiteModelDetail(version, model)).rejects.toThrow(/size limit/);
  });

  it("hydrates a paged model and resource without dropping or merging repeated facts", async () => {
    const version = "b1".repeat(32);
    const long = "💡".repeat(WEBSITE_DETAIL_CHUNK_MAX_BYTES / 4);
    const offer = pricingOffer();
    offer.title = long;
    offer.unnormalized = ["row-1", "row-2"].map((key) => ({
      key,
      label: "Output",
      reason: "Conflicting values",
      impact: "base_price",
      details: [long],
    }));
    offer.unnormalized_count = offer.unnormalized.length;
    const detail = detailChunk(version, long);
    detail.details = detail.details.map((d) => ({ ...d, pricing: { offer_refs: [[0, 0]] } }));
    const resource = providerPricingChunk(version);
    const summary = resource.resources[0]?.offers[0];
    if (!summary) throw new Error("Missing provider offer");
    summary.title = long;
    const assets = packageWebsiteChunks(
      [
        { fileName: "ui/details/test/0.json", source: JSON.stringify(detail) },
        { fileName: "ui/offers/test/0.json", source: JSON.stringify(offerChunk(version, [offer])) },
        { fileName: "ui/providers/test/pricing/0.json", source: JSON.stringify(resource) },
      ],
      WEBSITE_DETAIL_CHUNK_MAX_BYTES,
    );
    const files = new Map(assets.map(({ fileName, source }) => [`/${fileName}`, source]));
    const fetchMock = vi.fn(async (url: string) => {
      const source = files.get(new URL(url, "https://example.test").pathname);
      if (source === undefined) throw new Error(`Unknown asset ${url}`);
      return new Response(source);
    });
    vi.stubGlobal("fetch", fetchMock);
    const [loaded, shared] = await Promise.all([
      loadWebsiteModelDetail(version, model),
      loadWebsiteProviderPricing(version, provider),
    ]);
    expect(loaded.description === long).toBe(true);
    expect(loaded.pricing?.offers).toEqual([offer]);
    const stored = shared.resources[0]?.offers[0];
    if (!stored) throw new Error("Missing provider offer summary");
    const requests = fetchMock.mock.calls.length;
    await expect(loadWebsiteProviderPricingOffer(version, provider.id, stored)).resolves.toEqual(
      offer,
    );
    expect(fetchMock).toHaveBeenCalledTimes(requests);
  });

  it("rejects missing, damaged and cross-version pages and retries the affected chunk", async () => {
    const version = "b2".repeat(32);
    const files = new Map<string, string>();
    const path = "ui/details/test/0.json";
    function publish(dataVersion: string) {
      const detail = detailChunk(dataVersion, "x".repeat(WEBSITE_DETAIL_CHUNK_MAX_BYTES));
      for (const { fileName, source } of packageWebsiteChunks(
        [{ fileName: path, source: JSON.stringify(detail) }],
        WEBSITE_DETAIL_CHUNK_MAX_BYTES,
      ))
        files.set(`/${fileName}`, source);
    }
    let mode = "missing";
    vi.stubGlobal("fetch", async (url: string) => {
      if (url.startsWith("/ui/pages/")) {
        if (mode === "missing") return new Response(null, { status: 404 });
        if (mode === "damaged") return new Response("wrong");
      }
      return new Response(files.get(new URL(url, "https://example.test").pathname));
    });
    publish("b3".repeat(32));
    await expect(loadWebsiteModelDetail(version, model)).rejects.toThrow("404");
    mode = "damaged";
    await expect(loadWebsiteModelDetail(version, model)).rejects.toThrow("Invalid website page");
    mode = "ok";
    await expect(loadWebsiteModelDetail(version, model)).rejects.toThrow("does not match");
    publish(version);
    const loaded = await loadWebsiteModelDetail(version, model);
    expect(loaded.description?.length).toBe(WEBSITE_DETAIL_CHUNK_MAX_BYTES);
  });
  it("deduplicates in-flight requests and evicts failures for retry", async () => {
    const dataVersion = "a".repeat(64);
    let attempts = 0;
    vi.stubGlobal("fetch", async () => {
      attempts += 1;
      if (attempts === 1) throw new Error("temporary failure");
      return new Response(JSON.stringify(detailChunk(dataVersion, "Recovered")));
    });

    await expect(
      Promise.all([
        loadWebsiteModelDetail(dataVersion, model),
        loadWebsiteModelDetail(dataVersion, model),
      ]),
    ).rejects.toThrow("temporary failure");
    await expect(loadWebsiteModelDetail(dataVersion, model)).resolves.toMatchObject({
      description: "Recovered",
    });
    expect(attempts).toBe(2);
  });

  it("evicts rejected chunks so a later attempt can recover", async () => {
    const dataVersion = "d".repeat(64);
    let attempts = 0;
    vi.stubGlobal("fetch", async () => {
      attempts += 1;
      const version = attempts === 1 ? "e".repeat(64) : dataVersion;
      return new Response(JSON.stringify(detailChunk(version, "Recovered")));
    });

    await expect(loadWebsiteModelDetail(dataVersion, model)).rejects.toThrow(
      "does not match the catalog",
    );
    await expect(loadWebsiteModelDetail(dataVersion, model)).resolves.toMatchObject({
      description: "Recovered",
    });
    expect(attempts).toBe(2);
  });

  it("scopes deferred detail caches and request URLs to the catalog data version", async () => {
    const firstVersion = "b".repeat(64);
    const secondVersion = "c".repeat(64);
    const requestedUrls: string[] = [];
    vi.stubGlobal("fetch", async (input: string | URL | Request) => {
      const url = typeof input === "string" ? input : input instanceof URL ? input.href : input.url;
      requestedUrls.push(url);
      const version = new URL(url, "https://example.test").searchParams.get("v");
      if (version === null) throw new Error("Missing detail data version");
      return new Response(JSON.stringify(detailChunk(version, version)));
    });

    await expect(loadWebsiteModelDetail(firstVersion, model)).resolves.toMatchObject({
      description: firstVersion,
    });
    await expect(loadWebsiteModelDetail(secondVersion, model)).resolves.toMatchObject({
      description: secondVersion,
    });
    expect(requestedUrls).toEqual([
      `/ui/details/test/0.json?v=${firstVersion}`,
      `/ui/details/test/0.json?v=${secondVersion}`,
    ]);
  });

  it("loads shared offers only when a priced model detail is requested", async () => {
    const dataVersion = "7".repeat(64);
    const requestedUrls: string[] = [];
    vi.stubGlobal("fetch", async (input: string | URL | Request) => {
      const url = typeof input === "string" ? input : input instanceof URL ? input.href : input.url;
      requestedUrls.push(url);
      if (url.startsWith("/ui/offers/"))
        return new Response(JSON.stringify(offerChunk(dataVersion)));
      const detail = detailChunk(dataVersion, "Priced");
      detail.snapshot = {
        observed_at: "2026-11-02T00:00:00.000Z",
        publication: "retained",
        refresh_failure: {
          attempted_at: "2026-11-03T00:00:00.000Z",
          message: "Previous prices retained",
        },
      };
      const modelDetail = detail.details[0];
      if (modelDetail === undefined) throw new Error("Missing test model detail");
      modelDetail.pricing = { offer_refs: [[0, 0]] };
      return new Response(JSON.stringify(detail));
    });

    await expect(loadWebsiteModelDetail(dataVersion, model)).resolves.toMatchObject({
      pricing: { snapshot: { publication: "retained" }, offers: [{ title: "Usage" }] },
    });
    expect(requestedUrls).toEqual([
      `/ui/details/test/0.json?v=${dataVersion}`,
      `/ui/offers/test/0.json?v=${dataVersion}`,
    ]);
  });

  it("loads only the first provider resource chunk until an offer is expanded", async () => {
    const dataVersion = "f".repeat(64);
    const requestedUrls: string[] = [];
    vi.stubGlobal("fetch", async (input: string | URL | Request) => {
      const url = typeof input === "string" ? input : input instanceof URL ? input.href : input.url;
      requestedUrls.push(url);
      return new Response(JSON.stringify(providerPricingChunk(dataVersion)));
    });

    const detail = await loadWebsiteProviderPricing(dataVersion, provider);
    expect(detail).toMatchObject({
      provider_id: provider.id,
      resources: [{ title: "Search" }],
    });
    expect(requestedUrls).toEqual([`/ui/providers/test/pricing/0.json?v=${dataVersion}`]);

    const summary = detail.resources[0]?.offers[0];
    if (summary === undefined) throw new Error("Missing provider offer summary");
    vi.stubGlobal("fetch", async () => new Response(JSON.stringify(offerChunk(dataVersion))));
    await expect(
      loadWebsiteProviderPricingOffer(dataVersion, provider.id, summary),
    ).resolves.toMatchObject({ title: "Usage" });
  });

  it("loads additional provider chunks and offer fragments only when requested", async () => {
    const dataVersion = "e".repeat(64);
    const chunkedProvider = {
      ...provider,
      pricing_coverage: { ...provider.pricing_coverage, detail_chunks: 2 },
    };
    const stateFragment = pricingOffer();
    stateFragment.states = [
      {
        key: "state:0",
        state: "numeric",
        label: "Numeric",
        applicability: { any_of: [{ all_of: [] }] },
        applicability_label: "All contexts",
      },
    ];
    stateFragment.unnormalized_count = 1;
    const rawFragment = pricingOffer();
    rawFragment.unnormalized = [
      {
        key: "raw:0",
        label: "Usage aggregation",
        impact: "base_price",
        reason: "Requires usage aggregation",
      },
    ];
    rawFragment.unnormalized_count = 1;
    const requestedUrls: string[] = [];
    vi.stubGlobal("fetch", async (input: string | URL | Request) => {
      const url = typeof input === "string" ? input : input instanceof URL ? input.href : input.url;
      requestedUrls.push(url);
      if (url.startsWith("/ui/offers/"))
        return new Response(JSON.stringify(offerChunk(dataVersion, [stateFragment, rawFragment])));
      const chunk = url.includes("/1.json") ? 1 : 0;
      return new Response(
        JSON.stringify(
          providerPricingChunk(dataVersion, chunk, chunk === 0 ? "Search" : "Storage", [
            [0, 0],
            [0, 1],
          ]),
        ),
      );
    });

    const first = await loadWebsiteProviderPricing(dataVersion, chunkedProvider);
    expect(first.resources.map(({ title }) => title)).toEqual(["Search"]);
    const second = await loadWebsiteProviderPricingChunk(dataVersion, provider.id, 1);
    expect(second.resources.map(({ title }) => title)).toEqual(["Storage"]);
    const summary = second.resources[0]?.offers[0];
    if (summary === undefined) throw new Error("Missing provider offer summary");
    await expect(
      loadWebsiteProviderPricingOffer(dataVersion, provider.id, summary),
    ).resolves.toMatchObject({
      states: [{ key: "state:0" }],
      unnormalized: [{ key: "raw:0" }],
    });
    expect(requestedUrls.filter((url) => url.startsWith("/ui/offers/"))).toHaveLength(1);
    expect(requestedUrls.filter((url) => url.startsWith("/ui/providers/"))).toHaveLength(2);
  });

  it("rejects deferred offer details that disagree with their summary", async () => {
    const dataVersion = "6".repeat(64);
    vi.stubGlobal("fetch", async () => new Response(JSON.stringify(offerChunk(dataVersion))));
    const summary = providerPricingChunk(dataVersion).resources[0]?.offers[0];
    if (summary === undefined) throw new Error("Missing provider offer summary");

    const mismatches = [
      { ...summary, id: "c".repeat(64) },
      { ...summary, title: "Other usage" },
      { ...summary, billing_mode: { label: "Capacity" } },
      { ...summary, state_summary: "Free" },
    ];
    for (const mismatch of mismatches)
      await expect(
        loadWebsiteProviderPricingOffer(dataVersion, provider.id, mismatch),
      ).rejects.toThrow("does not match its summary");
  });

  it("evicts invalid provider pricing so a later request can recover", async () => {
    const dataVersion = "9".repeat(64);
    let providerAttempts = 0;
    vi.stubGlobal("fetch", async (input: string | URL | Request) => {
      const url = typeof input === "string" ? input : input instanceof URL ? input.href : input.url;
      if (url.startsWith("/ui/offers/"))
        return new Response(JSON.stringify(offerChunk(dataVersion)));
      providerAttempts += 1;
      return new Response(
        JSON.stringify(providerPricingChunk(providerAttempts === 1 ? "8".repeat(64) : dataVersion)),
      );
    });

    await expect(loadWebsiteProviderPricing(dataVersion, provider)).rejects.toThrow(
      "does not match the catalog",
    );
    await expect(loadWebsiteProviderPricing(dataVersion, provider)).resolves.toMatchObject({
      data_version: dataVersion,
    });
    expect(providerAttempts).toBe(2);
  });
});
