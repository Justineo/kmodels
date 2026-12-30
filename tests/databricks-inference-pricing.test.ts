import { gunzipSync } from "node:zlib";
import { readFile } from "node:fs/promises";
import { load } from "cheerio";
import { beforeAll, expect, it, vi } from "vite-plus/test";
import { databricksInferenceFixture } from "./databricks-inference-fixture.ts";
import type { LinkedBundle } from "../src/catalog/bundle.ts";
import { collectProvider } from "../src/catalog/collector.ts";
import { parseSource } from "../src/catalog/adapters.ts";
import { fetchSource } from "../src/catalog/fetch.ts";
import { manifests } from "../src/catalog/manifests.ts";
import { sha256 } from "../src/catalog/io.ts";
import { composeCatalogPair, coreCatalogVersion } from "../src/catalog/pricing-pair-transition.ts";
import {
  prepareCatalogPair,
  type CatalogPairCandidate,
} from "../src/catalog/pricing-publication.ts";
import { compileInferencePriceMapping } from "../src/catalog/inference-pricing-compilation.ts";
import { emptyPricingCatalog } from "../src/catalog/pricing-schema.ts";
import { priceDataExport } from "../src/catalog/pricing-lookup-export.ts";
import type { PricingReconciliationItem } from "../src/catalog/pricing-reconciliation.ts";
import { createInferencePriceLookup } from "../src/pricing/inference.ts";
import type { Selector } from "../src/pricing/schema.ts";
import type { Catalog } from "../src/catalog/schema.ts";
import type { SourceContractEvidence } from "../src/catalog/source-contract.ts";
import { projectCatalogPair } from "../src/catalog/projections.ts";
import { compressedAsset } from "../src/catalog/asset-pack.ts";
import {
  websiteDetailChunkSchema,
  websiteOfferChunkSchema,
} from "../src/catalog/website-schema.ts";
import { queryWebsiteInferencePrice } from "../src/catalog/inference-price-presentation.ts";
import InferencePrices from "../src/components/InferencePrices.vue";
import { renderComponent } from "./render-component.ts";
import { restoreWebsiteInferenceDetail } from "./website-inference-detail.ts";

vi.mock("../src/catalog/fetch.ts", async (importOriginal) => ({
  ...(await importOriginal<typeof import("../src/catalog/fetch.ts")>()),
  fetchSource: vi.fn(),
}));
const at = "2026-10-30T19:45:00.000Z";
const manifest = manifests.find(({ provider }) => provider.id === "databricks");
const source = manifest?.sources.find(({ id }) => id === "databricks-models");
if (!manifest || !source) throw new Error("Missing Databricks source");
async function collect(
  change?: (bundle: LinkedBundle) => void,
  previous?: CatalogPairCandidate,
  apiBody?: string,
) {
  const bundle = await databricksInferenceFixture();
  change?.(bundle);
  const body = JSON.stringify(bundle);
  const api = manifest?.sources.find((s) => s.id === "databricks-api");
  vi.mocked(fetchSource).mockImplementation(async (current) => {
    const payload = current.id === api?.id && apiBody !== undefined ? apiBody : body;
    return {
      body: payload,
      contentHash: sha256(payload),
      etag: undefined,
      lastModified: undefined,
      dependencies: [],
    };
  });
  if (!manifest || !source || !api) throw new Error("Missing Databricks source");
  const result = await collectProvider(
    { ...manifest, sources: apiBody === undefined ? [source] : [source, api] },
    previous?.catalog,
    { sources: {} },
    at,
  );
  if (!result.pricing) throw new Error(JSON.stringify(result.attempt));
  const core: Catalog = {
    catalog_version: coreCatalogVersion([result.provider]),
    generated_at: at,
    providers: [result.provider],
    models: result.models,
    sources: result.sources,
    coverage: [result.coverage],
    warnings: result.warnings,
  };
  const pair = composeCatalogPair(
    previous?.catalog,
    core,
    previous?.pricing.data ?? emptyPricingCatalog(),
    [{ kind: "fresh", partition: result.pricing }],
  );
  return compileInferencePriceMapping(
    prepareCatalogPair(pair.catalog, pair.pricing),
    result.inferencePriceSources ?? [],
    previous,
  );
}
let baseline: CatalogPairCandidate;
beforeAll(async () => {
  baseline = await collect();
}, 15000);
function lookup(candidate = baseline) {
  return createInferencePriceLookup(
    priceDataExport(candidate.catalog, candidate.pricing),
    candidate.inference?.mapping,
  );
}
function condition(
  dimension: "served_service_tier" | "deployment_scope" | "cache_retention",
  value: string,
): Selector {
  return {
    kind: "categorical",
    dimension:
      dimension === "cache_retention"
        ? { namespace: "provider", provider_id: "databricks", value: dimension }
        : { namespace: "kmodels", value: dimension },
    value: { namespace: "provider", provider_id: "databricks", value },
  };
}
const standard = condition("served_service_tier", "standard");
function prices(result: ReturnType<ReturnType<typeof lookup>>, meter: string) {
  return result.candidates.flatMap(({ offer }) =>
    offer.terms.flatMap((term) =>
      term.kind === "rate" && term.meter.value === meter
        ? term.variants.map(({ price }) => price)
        : [],
    ),
  );
}
it("publishes API and public-guide capabilities with owned launch dates and unchanged DBU rates", async () => {
  const guide = await readFile(
    new URL("./fixtures/databricks-function-calling.html", import.meta.url),
    "utf8",
  );
  const releases = await readFile(
    new URL("./fixtures/databricks-unity-releases.html", import.meta.url),
    "utf8",
  );
  const apiBody = await readFile(
    new URL("./fixtures/databricks-capabilities.json", import.meta.url),
    "utf8",
  );
  vi.stubEnv("DATABRICKS_TOKEN", "fixture");
  vi.stubEnv("DATABRICKS_HOST", "https://workspace.cloud.databricks.com");
  try {
    const candidate = await collect(
      (bundle) =>
        bundle.documents.push(
          {
            url: "https://docs.databricks.com/aws/en/machine-learning/model-serving/function-calling",
            body: guide,
          },
          {
            url: "https://docs.databricks.com/aws/en/release-notes/unity-gateway/",
            body: releases,
          },
        ),
      undefined,
      apiBody,
    );
    const sonnet = candidate.catalog.models.find(
      (m) => m.model_id === "databricks-claude-sonnet-5-5",
    );
    const sol = candidate.catalog.models.find((m) => m.model_id === "databricks-gpt-6-1-sol");
    expect(
      candidate.catalog.models.filter((m) => m.model_id.startsWith("databricks-")),
    ).toHaveLength(69);
    expect(
      candidate.catalog.models.filter((m) => m.model_id.startsWith("system.ai.")),
    ).toHaveLength(69);
    expect(sonnet).toMatchObject({
      capabilities: { tool_call: true },
      modalities: { input: expect.arrayContaining(["image"]) },
    });
    expect(sol?.release_date).toBe("2026-09-29");
    const request = {
      provider_id: "databricks",
      model_id: "databricks-gpt-oss-20b",
      selectors: [standard],
    };
    expect(prices(lookup(candidate)(request), "input_text")).toEqual(
      prices(lookup(baseline)(request), "input_text"),
    );
    const projection = await projectCatalogPair(candidate);
    const details = projection.ui.manifest.assets
      .filter((a) => a.file_name.includes("/details/"))
      .flatMap((asset) => {
        const body = gunzipSync(compressedAsset(projection.ui.pack, asset));
        return websiteDetailChunkSchema.parse(JSON.parse(body.toString())).details;
      });
    const detail = details.find((d) => d.model_ref === sonnet?.uid);
    expect(detail).toMatchObject({
      capabilities: { tool_call: true },
      modalities: { input: expect.arrayContaining(["image"]) },
    });
  } finally {
    vi.unstubAllEnvs();
  }
}, 15_000);
it("publishes endpoint IDs and prices from the grouped model details", async () => {
  const candidate = await collect(({ index }) => {
    const $ = load(index.body);
    const headings = $("main h2").not("#additional-resources");
    headings.first().before(`
      <h2 id="foundation-model-apis-model-details">Foundation Model APIs model details</h2>
      <h3 id="amazon-ergo-10">Amazon Ergo 1.0</h3>
      <ul><li>Model service name: <code>system.ai.amazon-ergo-1-0</code></li></ul>
    `);
    headings.each((_, element) => {
      const heading = $(element);
      heading.replaceWith(
        $("<h3>")
          .attr(heading.attr() ?? {})
          .append(heading.contents()),
      );
    });
    $("main h2#additional-resources").after(`
      <h3>Example request</h3>
      <p>Endpoint name: <code>databricks-example</code></p>
    `);
    index.body = $.html();
  });
  expect(candidate.catalog.models).toEqual(baseline.catalog.models);
  const result = lookup(candidate)({
    provider_id: "databricks",
    model_id: "databricks-gpt-oss-20b",
    selectors: [standard],
  });
  expect(result.status).toBe("matched");
  expect(prices(result, "input_text")).toEqual([
    expect.objectContaining({ value: { numerator: "1", denominator: "1000000" } }),
  ]);
});
it("honors an explicit Unity-only request address even when an older table still lists the endpoint", async () => {
  const old = "databricks-gpt-oss-20b";
  const service = "system.ai.gpt-oss-20b";
  const candidate = await collect(({ index, documents }) => {
    const regions = documents.find((d) => d.url.endsWith("/model-region-availability"));
    const lifecycle = documents.find((d) => d.url.endsWith("/retired-models-policy"));
    if (!regions || !lifecycle) throw new Error("Missing regional or lifecycle matrix");
    regions.body = regions.body.replace(
      "</main>",
      `<table>
      <thead><tr><th>Region</th><th>pay-per-token</th><th>AI Functions</th></tr></thead>
      <tbody><tr><td>us-east-1</td><td><code>${service}</code><code>system.ai.gpt-oss-120b</code></td>
      <td><code>${service}</code></td></tr></tbody></table></main>`,
    );
    lifecycle.body = lifecycle.body.replace(
      "</main>",
      `<table>
      <thead><tr><th>Open model</th><th>Retirement</th><th>Replacement</th></tr></thead>
      <tbody><tr><td>OpenAI GPT OSS 120B</td><td>Pay-per-token: January 1, 2027</td>
      <td>OpenAI GPT OSS 20B</td></tr></tbody></table></main>`,
    );
    const $ = load(index.body);
    const heading = $("main h2").filter((_, item) => $(item).nextUntil("h2").text().includes(old));
    expect(heading).toHaveLength(1);
    heading.after(
      `<p>This model is available only through Unity Gateway. Use the model service name ${service} in your requests. Queries to the ${old} serving endpoint are not supported.</p>`,
    );
    index.body = $.html();
  });
  const query = lookup(candidate);
  const endpoint = candidate.catalog.models.find((m) => m.model_id === old);
  expect(endpoint?.status).toBe("unknown");
  expect(endpoint?.api_endpoints).toBeUndefined();
  expect(endpoint?.capabilities.batch).toBe("unknown");
  expect(candidate.catalog.models.find((m) => m.model_id === service)?.capabilities.batch).toBe(
    true,
  );
  expect(
    candidate.catalog.models.find((m) => m.model_id === "system.ai.gpt-oss-120b"),
  ).toMatchObject({
    capabilities: { batch: false },
    replacement_model_ids: [service],
    status: "deprecated",
  });
  expect(query({ provider_id: "databricks", model_id: old }).reason).toBe("unreviewed_id");
  const request = { provider_id: "databricks", model_id: service, selectors: [standard] };
  expect(query(request).status).toBe("matched");
  expect(prices(query(request), "input_text")).toEqual(
    prices(lookup()({ ...request, model_id: old }), "input_text"),
  );
  expect(lookup()(request).reason).toBe("unreviewed_id");
  expect(
    candidate.catalog.models.find((m) => m.model_id === service)?.api_endpoints,
  ).toBeUndefined();
});

it("publishes only scoped system services and separates their addresses from legacy pricing", async () => {
  const candidate = await collect(({ index }) => {
    const $ = load(index.body);
    const headings = $("main h2").not("#additional-resources");
    headings.first()
      .before(`<h2 id="foundation-model-apis-model-details">Foundation Model APIs model details</h2>
      <h3>GPT-6.3 Astra</h3><p>Model service name: system.ai.gpt-6-3-astra</p><p>Supported inputs: text, image</p><p>GPT-6.3 Astra is a reasoning model available only through Unity Gateway.</p>
      <h3>Private example</h3><p>Model service name: main.private.example</p><p>Only through Unity Gateway</p>
      <h3>Claude Fable 5.2</h3><p>Model service name: system.ai.claude-fable-5-2</p><p>Endpoint name: databricks-claude-fable-5-2</p>
      <p>Claude Fable 5.2 is a multimodal reasoning model that accepts text and image inputs and generates text.</p>`);
    headings.each((_, node) => {
      const h = $(node);
      h.replaceWith(
        $("<h3>")
          .attr(h.attr() ?? {})
          .append(h.contents()),
      );
    });
    index.body = $.html();
  });
  const get = (id: string) => candidate.catalog.models.find((m) => m.model_id === id);
  for (const id of [
    "system.ai.gpt-6-3-astra",
    "system.ai.claude-fable-5-2",
    "databricks-claude-fable-5-2",
  ])
    expect(get(id)).toMatchObject({
      modalities: { input: ["text", "image"], output: ["text"] },
      capabilities: { reasoning: true },
    });
  expect(get("main.private.example")).toBeUndefined();
  expect(
    lookup(candidate)({ provider_id: "databricks", model_id: "system.ai.claude-fable-5-2" }).reason,
  ).toBe("unreviewed_id");
});

it("publishes exact endpoint IDs and preserves DBU prices, including the input-only partner table", () => {
  expect(baseline.inference?.mapping.rules).toHaveLength(69);
  for (const [model_id, numerator, denominator] of [
    ["databricks-gpt-oss-20b", "1", "1000000"],
    ["databricks-typesafeai-jev-1-14-0", "3", "5000000"],
  ]) {
    if (!model_id) throw new Error("Missing test ID");
    const result = lookup()({ provider_id: "databricks", model_id, selectors: [standard] });
    expect(result.status).toBe("matched");
    expect(prices(result, "input_text")).toEqual([
      expect.objectContaining({ value: { numerator, denominator } }),
    ]);
    expect(JSON.stringify(prices(result, "input_text"))).toContain("DBU");
    expect(JSON.stringify(prices(result, "input_text"))).not.toContain("USD");
  }
  const jev = lookup()({
    provider_id: "databricks",
    model_id: "databricks-typesafeai-jev-1-14-0",
    selectors: [standard],
  });
  expect(prices(jev, "output_text")).toEqual([]);
});
it("excludes per-model-unit Batch compute without changing either page's token prices", async () => {
  const bundle = await databricksInferenceFixture();
  const items: PricingReconciliationItem[] = [];
  const parse = () =>
    parseSource({
      provider: { ...manifest.provider, source_ids: [source.id] },
      source,
      observedAt: at,
      body: JSON.stringify(bundle),
      onPricingReconciliation: (item) => items.push(item),
    });
  const legacy = parse();
  items.length = 0;
  const heading = "Batch Inference (DBU Per Hour Per 50 Model Units)";
  for (const page of ["foundation-model-serving", "proprietary-foundation-model-serving"]) {
    const doc = bundle.documents.find(({ url }) => url.endsWith(`/${page}`));
    if (!doc) throw new Error(`Missing pricing page: ${page}`);
    doc.body = doc.body.replaceAll("Batch Inference (DBU Per Hour)", heading);
  }
  const current = parse();
  expect(items.filter(({ sample }) => sample === heading)).toEqual(
    Array.from({ length: 5 }, () => ({
      disposition: "excluded",
      reason_code: "account_compute_pricing",
      sample: heading,
    })),
  );
  expect(current.models).toEqual(legacy.models);
});
it("keeps Standard and Priority token quotes beside reviewed hourly throughput tables", async () => {
  const bundle = await databricksInferenceFixture();
  const doc = bundle.documents.find(({ url }) => url.endsWith("/foundation-model-serving"));
  if (!doc) throw new Error("Missing open prices");
  doc.body = await readFile(
    new URL("./fixtures/databricks/pricing-open-hourly.html", import.meta.url),
    "utf8",
  );
  const items: PricingReconciliationItem[] = [];
  const parse = () =>
    parseSource({
      provider: { ...manifest.provider, source_ids: [source.id] },
      source,
      observedAt: at,
      body: JSON.stringify(bundle),
      onPricingReconciliation: (item) => items.push(item),
    }).models.find(({ model_id }) => model_id === "databricks-gte-large-en");

  const gte = parse();
  expect(gte?.price_facts).toHaveLength(2);
  for (const [service_tier, raw_price, price] of [
    ["standard", "1.857", "1.857"],
    ["priority", "3.250", "3.25"],
  ]) {
    expect(gte?.price_facts).toContainEqual(
      expect.objectContaining({
        meter: "embedding",
        raw_price,
        raw_unit: "DBU / 1M Input tokens",
        price,
        currency: "DBU",
        unit: "million_tokens",
        conditions: { service_tier },
      }),
    );
  }
  expect(gte?.raw_price_facts).toEqual([]);

  const heading = "Flexible Reserved Provisioned Throughput (DBU Per Hour Per 50 Model Units)";
  for (const sample of [
    heading,
    "On-Demand Provisioned Throughput (DBU Per Hour Per 50 Model Units)",
  ]) {
    expect(items).toContainEqual({
      disposition: "excluded",
      reason_code: "account_compute_pricing",
      sample,
    });
  }
  expect(items.map(({ reason_code }) => reason_code)).not.toContain("open_model_pricing_rejected");

  items.length = 0;
  doc.body = doc.body.replace(heading, heading.replace("Per Hour", "Per 1M Tokens"));
  expect(parse()?.price_facts).toEqual([]);
  expect(items).toContainEqual(
    expect.objectContaining({ reason_code: "open_model_pricing_rejected" }),
  );
});
it("keeps geography and served tier as price conditions rather than deriving them from the ID", () => {
  const args = { provider_id: "databricks", model_id: "databricks-claude-sonnet-5-5" };
  const result = lookup()(args);
  expect(result.status).toBe("candidates");
  expect(result.missing_conditions).toContainEqual({
    namespace: "kmodels",
    value: "deployment_scope",
  });
  for (const [value, numerator, denominator] of [
    ["non_regional_processing", "28571", "1000000000"],
    ["regional_processing", "314281", "10000000000"],
  ]) {
    if (!value) throw new Error("Missing scope");
    const match = lookup()({
      ...args,
      selectors: [
        standard,
        condition("deployment_scope", value),
        condition("cache_retention", "default"),
      ],
    });
    expect(match.status).toBe("matched");
    expect(prices(match, "input_text")).toEqual([
      expect.objectContaining({ value: { numerator, denominator } }),
    ]);
  }
  expect(
    lookup()({
      provider_id: "databricks",
      model_id: "databricks-gpt-oss-20b",
      selectors: [condition("served_service_tier", "priority")],
    }),
  ).toMatchObject({ status: "unknown", reason: "no_applicable_price" });
});
it("does not invent regional prefixes, upstream names, or private deployment aliases", () => {
  for (const model_id of [
    "gpt-oss-20b",
    "us.databricks-gpt-oss-20b",
    "DATABRICKS-GPT-OSS-20B",
    "private-endpoint",
    "databricks-typesafeai-jev-latest",
  ])
    expect(lookup()({ provider_id: "databricks", model_id })).toMatchObject({
      status: "unknown",
      reason: "unreviewed_id",
    });
});
it("distinguishes known unresolved tariffs from unmapped identifiers", () => {
  const result = lookup()({
    provider_id: "databricks",
    model_id: "databricks-gemini-3-1-flash-image",
    selectors: [standard],
  });
  expect(result).toMatchObject({ status: "unknown", reason: "unresolved_price" });
  expect(result.evidence.length).toBeGreaterThan(0);
  expect(
    baseline.inference?.mapping.rules.some(({ model_id }) => model_id === result.query.model_id),
  ).toBe(true);
});
it("keeps prices when optional API and task documents are absent or drift", async () => {
  const current = await collect((bundle) => {
    bundle.documents = bundle.documents.filter(
      ({ url }) => !url.endsWith("/api-reference") && !url.endsWith("/score-foundation-models"),
    );
  });
  expect(current.inference?.mapping.rules.map(({ model_id }) => model_id)).toEqual(
    baseline.inference?.mapping.rules.map(({ model_id }) => model_id),
  );
  expect(
    lookup(current)({
      provider_id: "databricks",
      model_id: "databricks-typesafeai-jev-1-14-0",
      selectors: [standard],
    }).status,
  ).toBe("matched");
  const bundle = await databricksInferenceFixture();
  const ref = bundle.documents.find(({ url }) => url.endsWith("/api-reference"));
  if (!ref) throw new Error("Missing API evidence");
  ref.body = "<main>Changed API schema</main>";
  const findings: SourceContractEvidence[] = [];
  const parsed = parseSource({
    provider: { ...manifest.provider, source_ids: [source.id] },
    source,
    observedAt: at,
    body: JSON.stringify(bundle),
    onContractFinding: (x) => findings.push(x),
  });
  expect(parsed.inference_prices).toHaveLength(69);
  expect(parsed.pricing_inputs).toEqual([]);
  expect(findings).toContainEqual(
    expect.objectContaining({
      diagnostics: [expect.objectContaining({ path: "/documents/api-support" })],
    }),
  );
}, 15000);
it("binds the Kimi K3.1 Pro tariff without pricing the Fast endpoint", async () => {
  const bundle = await databricksInferenceFixture();
  const proSection = `<h2>Moonshot AI Kimi K3.1 Pro</h2>
    <p><strong>Endpoint name</strong>: <code>databricks-kimi-k3-1-pro</code></p>`;
  bundle.index.body = bundle.index.body.replace(
    "</main>",
    `${proSection}<h2>Moonshot AI Kimi K3.1 Pro Fast</h2>
    <p><strong>Endpoint name</strong>: <code>databricks-kimi-k3-1-pro-fast</code></p>
    </main>`,
  );
  const doc = bundle.documents.find(({ url }) => url.endsWith("/foundation-model-serving"));
  if (!doc) throw new Error("Missing open prices");
  doc.body = await readFile(
    new URL("./fixtures/databricks/pricing-open-kimi-k3-1.html", import.meta.url),
    "utf8",
  );
  const parse = () =>
    parseSource({
      provider: { ...manifest.provider, source_ids: [source.id] },
      source,
      observedAt: at,
      body: JSON.stringify(bundle),
    }).models;
  const parsed = parse();
  const model = (id: string) => parsed.find(({ model_id }) => model_id === id);
  const facts = model("databricks-kimi-k3-1-pro")?.price_facts;
  expect(facts).toHaveLength(6);
  for (const [meter, published, regional] of [
    ["input_text", "28.571", "31.4281"],
    ["output_text", "142.857", "157.1427"],
    ["cache_read_text", "2.857", "3.1427"],
  ]) {
    for (const [deployment_scope, price] of [
      ["non_regional_processing", published],
      ["regional_processing", regional],
    ]) {
      expect(facts).toContainEqual(
        expect.objectContaining({
          meter,
          price,
          currency: "DBU",
          unit: "million_tokens",
          conditions: expect.objectContaining({ service_tier: "standard", deployment_scope }),
        }),
      );
    }
  }
  expect(model("databricks-kimi-k3-1-pro-fast")).toMatchObject({
    pricing_state: "unknown",
    price_facts: [],
    raw_price_facts: [],
  });
  expect(model("databricks-kimi-k3")?.price_facts).toContainEqual(
    expect.objectContaining({ meter: "input_text", price: "42.857" }),
  );
  bundle.index.body = bundle.index.body.replace(proSection, "");
  expect(
    parse().find(({ model_id }) => model_id === "databricks-kimi-k3-1-pro-fast"),
  ).toMatchObject({
    pricing_state: "unknown",
    price_facts: [],
    raw_price_facts: [],
  });
});
it("withdraws a price association when its exact price row disappears", async () => {
  const current = await collect((bundle) => {
    const doc = bundle.documents.find(({ url }) => url.endsWith("/foundation-model-serving"));
    if (!doc) throw new Error("Missing open prices");
    const $ = load(doc.body);
    $("tbody tr")
      .filter((_i, row) => /GPT-OSS-20B/.test($(row).text()))
      .remove();
    doc.body = $.html();
  }, baseline);
  expect(current.catalog.models.some(({ model_id }) => model_id === "databricks-gpt-oss-20b")).toBe(
    true,
  );
  expect(
    lookup(current)({ provider_id: "databricks", model_id: "databricks-gpt-oss-20b" }),
  ).toMatchObject({ status: "unknown", reason: "unreviewed_id" });
  expect(
    lookup(current)({
      provider_id: "databricks",
      model_id: "databricks-typesafeai-jev-1-14-0",
      selectors: [standard],
    }).status,
  ).toBe("matched");
}, 15000);
it("binds a promotion note whose marker is longer than the row marker", async () => {
  const parsed = parseSource({
    provider: { ...manifest.provider, source_ids: [source.id] },
    source,
    observedAt: at,
    body: JSON.stringify(await databricksInferenceFixture()),
  });
  function inputFacts(model_id: string) {
    const model = parsed.models.find(({ model_id: id }) => id === model_id);
    if (!model) throw new Error(`Missing model ${model_id}`);
    return {
      raw: model.raw_price_facts,
      standard: model.price_facts
        .filter(
          (fact) =>
            fact.meter === "input_text" &&
            fact.conditions.service_tier === "standard" &&
            fact.conditions.context_tier !== "long" &&
            fact.conditions.deployment_scope !== "regional_processing",
        )
        .map(({ price, conditions }) => ({ price, conditions }))
        .sort((left, right) => Number(left.price) - Number(right.price)),
    };
  }
  for (const model_id of [
    "databricks-gemini-3-6-flash",
    "databricks-gemini-3-7-flash",
    "databricks-gemini-3-8-flash",
  ])
    expect(inputFacts(model_id)).toEqual({
      raw: [],
      standard: [
        {
          price: "10.714",
          conditions: expect.objectContaining({
            effective_until: "2026-12-31",
          }),
        },
        { price: "21.428", conditions: expect.objectContaining({ effective_from: "2027-01-01" }) },
      ],
    });
  // A longer marker must not let a row adopt another model's promotion window.
  expect(inputFacts("databricks-gemini-4-argon").standard).toEqual([
    {
      price: "35.714",
      conditions: expect.objectContaining({ effective_until: "2026-11-30" }),
    },
    { price: "71.428", conditions: expect.objectContaining({ effective_from: "2026-12-01" }) },
  ]);
  // The exact-marker 20% note still wins for rows that carry its marker.
  expect(inputFacts("databricks-gemini-3-1-pro").standard).toEqual([
    {
      price: "28.5712",
      conditions: expect.objectContaining({ effective_until: "2027-01-31" }),
    },
    { price: "35.714", conditions: expect.objectContaining({ effective_from: "2027-02-01" }) },
  ]);
  const gemini = lookup()({
    provider_id: "databricks",
    model_id: "databricks-gemini-3-6-flash",
    selectors: [standard],
    evaluated_at: "2026-12-31T00:00:00Z",
  });
  expect(gemini.status).toBe("candidates");
  expect(gemini.missing_conditions).toEqual([]);
  expect(prices(gemini, "input_text")).toHaveLength(2);
  expect(prices(gemini, "input_text")).toEqual(
    expect.arrayContaining([
      expect.objectContaining({ value: { numerator: "5357", denominator: "250000000" } }),
      expect.objectContaining({ value: { numerator: "5357", denominator: "500000000" } }),
    ]),
  );
  expect(JSON.stringify(prices(gemini, "input_text"))).not.toContain("USD");
  for (const model_id of ["databricks-gemini-3-7-flash", "databricks-gemini-3-8-flash"]) {
    const result = lookup()({
      provider_id: "databricks",
      model_id,
      selectors: [standard, condition("deployment_scope", "non_regional_processing")],
      evaluated_at: "2026-12-31T00:00:00Z",
    });
    expect(result.status).toBe("candidates");
    expect(result.missing_conditions).toEqual([]);
    expect(prices(result, "input_text")).toEqual(
      expect.arrayContaining([
        expect.objectContaining({ value: { numerator: "5357", denominator: "250000000" } }),
        expect.objectContaining({ value: { numerator: "5357", denominator: "500000000" } }),
      ]),
    );
  }
}, 15000);
it("projects the same direct lookup into static exports and compact UI data", async () => {
  const projection = await projectCatalogPair(baseline);
  expect(
    projection.exports.manifest.assets.some(
      ({ file_name }) => file_name === "pricing/inference.json",
    ),
  ).toBe(true);
  const details = projection.ui.manifest.assets
    .filter(({ file_name }) => file_name.includes("/details/"))
    .flatMap((asset) =>
      websiteDetailChunkSchema
        .parse(JSON.parse(gunzipSync(compressedAsset(projection.ui.pack, asset)).toString("utf8")))
        .details.map(restoreWebsiteInferenceDetail),
    );
  const detail = details.find(({ model_ref }) => model_ref === "databricks/databricks-gpt-oss-20b");
  const price = detail?.inference_prices?.[0];
  if (!price) throw new Error("Missing ID projection");
  const publicResult = lookup()({
    provider_id: "databricks",
    model_id: price.model_id,
    selectors: [standard],
  });
  const ui = queryWebsiteInferencePrice(price, [standard], at);
  expect(ui.status).toBe(publicResult.status);
  expect(JSON.stringify(detail)).not.toContain("content_hash");
  expect(JSON.stringify(detail)).not.toContain("observations");
  const claude = details.find(
    ({ model_ref }) => model_ref === "databricks/databricks-claude-sonnet-5-5",
  )?.inference_prices?.[0];
  if (!claude) throw new Error("Missing Claude projection");
  expect(queryWebsiteInferencePrice(claude, [], at).missing_conditions).toContain(
    "Cache retention",
  );
  expect(claude.missing_conditions).toContain("Cache retention");
}, 15000);

it("uses date-only Grok promotion boundaries in lookup and the pricing inspector", async () => {
  const projection = await projectCatalogPair(baseline);
  const modelId = "databricks-grok-4-7";
  const modelRef = `databricks/${modelId}`;
  const detail = projection.ui.manifest.assets
    .filter(({ file_name }) => file_name.includes("/details/"))
    .flatMap(
      (asset) =>
        websiteDetailChunkSchema.parse(
          JSON.parse(gunzipSync(compressedAsset(projection.ui.pack, asset)).toString("utf8")),
        ).details,
    )
    .find(({ model_ref }) => model_ref === modelRef);
  const price = detail && restoreWebsiteInferenceDetail(detail).inference_prices?.[0];
  if (!price) throw new Error("Missing Grok price projection");
  const offers = projection.ui.manifest.assets
    .filter(({ file_name }) => file_name.includes("/offers/"))
    .flatMap(
      (asset) =>
        websiteOfferChunkSchema.parse(
          JSON.parse(gunzipSync(compressedAsset(projection.ui.pack, asset)).toString("utf8")),
        ).offers,
    );
  const query = lookup();
  const selectors = [standard, condition("deployment_scope", "non_regional_processing")];
  const discounted = {
    price: { value: { numerator: "17857", denominator: "625000000" } },
    validity: { until: { value: "2027-01-31", precision: "date" } },
  };
  const list = {
    price: { value: { numerator: "17857", denominator: "500000000" } },
    validity: { from: { value: "2027-02-01", precision: "date" } },
  };
  expect(price.pricing_options?.map(({ dimension }) => dimension.value)).toContain(
    "deployment_scope",
  );
  expect(price.pricing_options?.map(({ dimension }) => dimension.value)).not.toContain("promotion");
  vi.useFakeTimers({ toFake: ["Date"] });
  try {
    for (const [evaluated_at, status, expected] of [
      ["2027-01-29T00:00:00Z", "matched", [discounted]],
      ["2027-01-31T00:00:00Z", "candidates", [discounted, list]],
      ["2027-02-03T00:00:00Z", "matched", [list]],
    ] as const) {
      const result = query({
        provider_id: "databricks",
        model_id: modelId,
        selectors,
        evaluated_at,
      });
      expect(result.status).toBe(status);
      expect(result.missing_conditions).toEqual([]);
      const rates = result.candidates.flatMap(({ offer }) =>
        offer.terms.flatMap((term) =>
          term.kind === "rate" && term.meter.value === "input_text" ? term.variants : [],
        ),
      );
      expect(rates).toHaveLength(expected.length);
      expect(rates).toEqual(
        expect.arrayContaining(
          expected.map((variant) =>
            expect.objectContaining({ ...variant, price: expect.objectContaining(variant.price) }),
          ),
        ),
      );

      const now = new Date(evaluated_at);
      const ui = queryWebsiteInferencePrice(price, selectors, now.toISOString());
      expect(ui.status).toBe(status);
      expect(ui.missing_conditions).toEqual([]);
      if (status === "candidates") expect(ui.explanation).toContain("Price validity");
      vi.setSystemTime(now);
      const html = await renderComponent(InferencePrices, { modelRef, prices: [price], offers });
      const $ = load(html);
      const labels = $("label")
        .map((_index, label) => $(label).text().trim())
        .get();
      expect(labels).toContain("Deployment scope");
      expect(labels).not.toContain("Promotion");
    }
  } finally {
    vi.useRealTimers();
  }
}, 15000);
