import { readFile } from "node:fs/promises";
import { expect, it } from "vite-plus/test";
import {
  dashscopeMarketBundleSchema,
  parseDashscopeMarket,
} from "../src/catalog/dashscope-market.ts";
import { manifests } from "../src/catalog/manifests.ts";
import { parseSource } from "../src/catalog/adapters.ts";
import { dashscopeInferenceFixture } from "./dashscope-inference-fixture.ts";
import { extractDashscopePricingInputs } from "../src/catalog/dashscope-accounting.ts";
import { assembleParsedProviderPricing } from "../src/catalog/pricing-adapter.ts";
import { catalogRepairCandidates } from "../src/catalog/catalog-repair.ts";
import {
  sourcePricingReconciliation,
  type PricingReconciliationItem,
} from "../src/catalog/pricing-reconciliation.ts";
import {
  sourcePriceFactSchema,
  sourceRawPricingFactSchema,
} from "../src/catalog/pricing-source.ts";

const manifest = manifests.find(({ provider }) => provider.id === "dashscope");
const source = manifest?.sources.find(({ id }) => id === "dashscope-pricing");
if (!manifest || !source) throw new Error("Missing DashScope source");
const input = {
  provider: { ...manifest.provider, source_ids: [source.id] },
  source,
  observedAt: "2026-11-14T00:00:00Z",
  body: "",
};
const fixture: unknown = JSON.parse(
  await readFile(new URL("./fixtures/dashscope/market-prices.json", import.meta.url), "utf8"),
);

it("normalizes only the reviewed Beijing Qwen3.8 Omni Batch File cells", () => {
  const common = { priceUnit: "Per 1M tokens", timeBand: "standard" };
  const fileInput = {
    ...common,
    type: "omni_input_token_batch",
    priceName: "Input：Text/Image/Video（Batch File）",
    price: "0.057",
  };
  const fileOutput = {
    ...common,
    type: "omni_output_token_batch",
    priceName: "Output: Text（Batch File）",
    price: "0.191",
  };
  const chat = [
    {
      ...common,
      type: "omni_input_token_batch_chat",
      priceName: "Input：Text/Image/Video（Batch Chat）",
      price: "0.113",
      discount: 0.5,
    },
    {
      ...common,
      type: "omni_output_token_batch_chat",
      priceName: "Output: Text（Batch Chat）",
      price: "0.382",
      discount: 0.5,
    },
  ];
  const parse = (
    prices: unknown[],
    model = "qwen3.8-omni-flash",
    region = "cn-beijing",
    scope = "asia-pacific-china",
  ) => {
    const items: PricingReconciliationItem[] = [];
    const result = parseDashscopeMarket(
      { ...input, onPricingReconciliation: (item) => items.push(item) },
      {
        market: [
          {
            region,
            scope,
            models: [
              {
                model,
                scope: "PUBLIC",
                serviceSites: [scope],
                supports: { inference: true },
                prices,
              },
            ],
          },
        ],
      },
    );
    return { model: result.models[0], items };
  };
  const { model, items } = parse([fileInput, fileOutput, ...chat]);
  const conditions = { region: "China (Beijing)", service_tier: "batch" };
  const rate = (meter: string, cell: typeof fileInput) => ({
    meter,
    price: cell.price,
    currency: "USD",
    unit: "million_tokens",
    conditions,
    raw_price: cell.price,
    raw_unit: cell.priceUnit,
    source_ref: "dashscope-pricing",
    derived: false,
    source_locator: {
      kind: "provider_key",
      value: `cn-beijing:asia-pacific-china/qwen3.8-omni-flash/${cell.type}/standard`,
    },
  });
  expect(model?.price_facts).toEqual([
    rate("input_text", fileInput),
    rate("input_image", fileInput),
    rate("input_video", fileInput),
    rate("output_text", fileOutput),
  ]);
  for (const cell of chat) {
    expect(model?.raw_price_facts).toContainEqual(
      expect.objectContaining({
        term_key: `market:${cell.type}`,
        impact: "informational",
        reason: "unknown_applicability",
        conditions,
        raw: {
          label: cell.priceName,
          meter: cell.type,
          amount: cell.price,
          denomination: "USD",
          unit: cell.priceUnit,
          fragment: expect.stringContaining('"discount":0.5'),
        },
      }),
    );
  }
  expect(items.map(({ reason_code }) => reason_code)).toEqual([
    "market_price_normalized",
    "market_price_normalized",
    "unsupported_pricing_cell_preserved",
    "unsupported_pricing_cell_preserved",
  ]);

  for (const rejected of [
    parse([{ ...fileInput, priceName: "Input：Text/Image/Video（Batch Chat）" }]),
    parse([{ ...fileOutput, priceUnit: "Per 1K tokens" }]),
    parse([{ ...fileInput, timeBand: "offpeak" }]),
    parse([{ ...fileOutput, discount: 0.5 }]),
    parse([fileInput], "qwen3.8-omni-flash-2026-12-31"),
    parse([fileOutput], "qwen3.8-omni-flash", "ap-southeast-1", "international"),
    parse(chat),
  ]) {
    expect(rejected.model?.price_facts).toEqual([]);
    expect(rejected.model?.raw_price_facts[0]?.impact).toBe("base_price");
    expect(rejected.items[0]?.reason_code).toBe("unsupported_pricing_cell_preserved");
  }
});

it("normalizes Batch Chat suffixes and speech character tariffs without borrowing token units", async () => {
  const body: unknown = JSON.parse(
    await readFile(
      new URL("./fixtures/dashscope/market-static-tariffs.json", import.meta.url),
      "utf8",
    ),
  );
  const result = parseDashscopeMarket(input, body);
  const chat = result.models.find(({ model_id }) => model_id === "qwen3.6-flash");
  expect(chat?.status).toBe("active");
  const higher: unknown = JSON.parse(
    JSON.stringify(body).replace("Input<=256k", "32k<Input<=256k"),
  );
  expect(
    parseDashscopeMarket(input, higher).models.find((m) => m.model_id === "qwen3.6-flash")
      ?.price_facts[0]?.conditions,
  ).toMatchObject({
    context_min_tokens: 32001,
    context_max_tokens: 256000,
  });
  expect(chat?.price_facts).toEqual(
    expect.arrayContaining([
      expect.objectContaining({
        meter: "input_text",
        price: "0.165",
        unit: "million_tokens",
        conditions: expect.objectContaining({ service_tier: "batch", context_max_tokens: 256000 }),
      }),
      expect.objectContaining({
        meter: "output_text",
        price: "0.99",
        conditions: expect.objectContaining({ service_tier: "batch" }),
      }),
      expect.objectContaining({
        meter: "input_text",
        price: "0.33",
        conditions: {
          region: "China (Beijing)",
          context_min_tokens: 0,
          context_max_tokens: 256000,
        },
      }),
    ]),
  );
  expect(
    result.models.find(({ model_id }) => model_id === "cosyvoice-v3.5-flash")?.price_facts,
  ).toEqual([
    expect.objectContaining({
      meter: "output_audio",
      price: "11.6",
      unit: "million_characters",
      raw_price: "0.116",
      raw_unit: "Per 10,000 characters",
    }),
  ]);
  const unreviewed: unknown = JSON.parse(
    JSON.stringify(body).replaceAll("Per 10,000 characters", "Per voice"),
  );
  const voice = parseDashscopeMarket(input, unreviewed).models.find(
    ({ model_id }) => model_id === "cosyvoice-v3.5-flash",
  );
  expect(voice?.status).toBe("active");
  expect(voice?.price_facts).toEqual([]);
  expect(voice?.raw_price_facts).toContainEqual(
    expect.objectContaining({
      raw: expect.objectContaining({ amount: "0.116", unit: "Per voice" }),
    }),
  );
});

it.each([
  { type: "new_charge_alpha", priceUnit: "Per 1M tokens", tool: false },
  { type: "new_charge_beta", priceUnit: "Per 1M tokens", tool: false },
  { type: "input_token", priceUnit: "Per new billing unit", tool: false },
  { type: "new_service", priceUnit: "Per new service unit", tool: true },
])(
  "routes an owned unmapped quote to repair while preserving known siblings: $type / $priceUnit",
  ({ type, priceUnit, tool }) => {
    const items: PricingReconciliationItem[] = [];
    const parsed = parseDashscopeMarket(
      { ...input, onPricingReconciliation: (item) => items.push(item) },
      {
        market: [
          {
            region: "ap-southeast-1",
            scope: "international",
            models: [
              {
                model: "new-public-model",
                scope: "PUBLIC",
                serviceSites: ["international"],
                supports: { inference: true },
                prices: [
                  {
                    type: "output_token",
                    priceName: "Output",
                    price: "8.3",
                    priceUnit: "Per 1M tokens",
                  },
                  ...(tool
                    ? []
                    : [{ type, priceName: "New provider tariff", price: "2.7", priceUnit }]),
                ],
                builtInToolMultiPrices: tool
                  ? [
                      {
                        type,
                        name: "New provider tariff",
                        supportedApi: "Responses API",
                        prices: [{ price: "2.7", priceUnit, currency: "USD" }],
                      },
                    ]
                  : [],
              },
            ],
          },
        ],
      },
    );
    const model = parsed.models[0];
    if (!model) throw new Error("Missing model");
    expect(model.price_facts).toMatchObject([{ meter: "output_text", price: "8.3" }]);
    const raw = tool
      ? parsed.commercial.flatMap(({ raw_price_facts }) => raw_price_facts)
      : model.raw_price_facts;
    expect(raw).toMatchObject([
      {
        conditions: { region: "Singapore", deployment_scope: "International" },
        raw: {
          amount: "2.7",
          denomination: "USD",
          label: "New provider tariff",
          unit: priceUnit,
          meter: type,
        },
      },
    ]);
    const pricing_reconciliation = sourcePricingReconciliation(parsed.models, items, true);
    expect(pricing_reconciliation.diagnostic_count).toBe(1);
    expect(pricing_reconciliation.diagnostics[0]?.sample).toContain(type);
    for (const outcome of ["changed", "unchanged"]) {
      const candidates = catalogRepairCandidates({
        schema_version: 2,
        generated_at: input.observedAt,
        providers: [
          {
            provider_id: "dashscope",
            signals: [],
            attempt: {
              outcome: "accepted",
              pricing: { outcome: "accepted" },
              sources: [{ source_id: source.id, outcome, pricing_reconciliation }],
            },
          },
        ],
      });
      expect(candidates).toMatchObject([
        { source_id: source.id, trigger: "source_pricing_structure" },
      ]);
      expect(candidates[0]?.message).toContain(type);
    }
  },
);

it("normalizes the published per-page tool quote and keeps unknown tool units raw", () => {
  const items: PricingReconciliationItem[] = [];
  const parsed = parseDashscopeMarket(
    { ...input, onPricingReconciliation: (item) => items.push(item) },
    {
      market: [
        {
          region: "ap-southeast-1",
          scope: "international",
          models: [
            {
              model: "qwen3.8-max",
              scope: "PUBLIC",
              serviceSites: ["international"],
              supports: { inference: true },
              prices: [
                {
                  type: "input_token",
                  priceName: "Input",
                  price: "1.65",
                  priceUnit: "Per 1M tokens",
                },
              ],
              builtInToolMultiPrices: [
                {
                  type: "pdf_parsing",
                  name: "Document parsing",
                  supportedApi: "Completions API",
                  prices: [{ price: "0.003", priceUnit: "Per page", currency: "USD" }],
                },
                {
                  type: "new_service",
                  name: "Unreviewed tool",
                  supportedApi: "Completions API",
                  prices: [{ price: "0.75", priceUnit: "Per new service unit", currency: "USD" }],
                },
              ],
            },
          ],
        },
      ],
    },
  );
  const [service, unreviewed] = parsed.commercial;
  expect(service).toMatchObject({
    book_key: "service:market:pdf_parsing",
    pricing_state: "numeric",
    price_facts: [{ meter: "tool_call", price: "0.003", unit: "page", currency: "USD" }],
    raw_price_facts: [],
  });
  expect(unreviewed).toMatchObject({
    book_key: "service:market:new_service",
    pricing_state: "unknown",
    price_facts: [],
    raw_price_facts: [{ reason: "unknown_unit", raw: { unit: "Per new service unit" } }],
  });
  expect(items.filter(({ sample }) => sample?.endsWith(":input_token") !== true)).toMatchObject([
    {
      disposition: "normalized",
      reason_code: "market_tool_price",
      sample: expect.stringContaining("pdf_parsing"),
    },
    {
      disposition: "raw",
      reason_code: "unsupported_pricing_cell_preserved",
      sample: expect.stringContaining("new_service"),
    },
  ]);
});

it("normalizes each published cache TTL and keeps reads independent of creation TTL", async () => {
  const market: unknown = JSON.parse(
    await readFile(new URL("./fixtures/dashscope/qwen4-market.json", import.meta.url), "utf8"),
  );
  const parsed = parseDashscopeMarket(input, { market });
  for (const model of parsed.models) {
    expect(model.raw_price_facts).toEqual([]);
    for (const rate of model.price_facts.filter(({ meter }) => meter === "cache_read_text"))
      expect(rate.conditions).not.toHaveProperty("cache_ttl_seconds");
  }
  expect(
    parsed.models.flatMap(({ price_facts }) =>
      price_facts
        .filter(({ meter }) => meter === "cache_write_text")
        .map(({ price, conditions }) => [conditions.region, conditions.cache_ttl_seconds, price]),
    ),
  ).toEqual([
    ["Singapore", 300, "1.875"],
    ["Singapore", 3600, "3"],
    ["Germany (Frankfurt)", 300, "1.767"],
    ["Germany (Frankfurt)", 3600, "2.827"],
    ["China (Beijing)", 300, "1.767"],
    ["China (Beijing)", 3600, "2.827"],
  ]);
});

it("keeps Beijing billing prices independent of an unproven physical deployment scope", async () => {
  const market: unknown = JSON.parse(
    await readFile(new URL("./fixtures/dashscope/qwen4-market.json", import.meta.url), "utf8"),
  );
  const parsed = parseDashscopeMarket(input, { market });
  const beijing = parsed.models.filter((model) =>
    model.price_facts.some(({ conditions }) => conditions.region === "China (Beijing)"),
  );
  expect(beijing).toHaveLength(1);
  expect(beijing[0]?.price_facts).toHaveLength(6);
  for (const rate of beijing[0]?.price_facts ?? [])
    expect(rate.conditions).not.toHaveProperty("deployment_scope");
  const frankfurt = parsed.models.find((model) =>
    model.price_facts.some(({ conditions }) => conditions.region === "Germany (Frankfurt)"),
  );
  expect(
    frankfurt?.price_facts.every(({ conditions }) => conditions.deployment_scope === "Global"),
  ).toBe(true);
});

it("retains cache creation evidence when the duration semantics are unreviewed", () => {
  const parsed = parseDashscopeMarket(input, {
    market: [
      {
        region: "ap-southeast-1",
        scope: "international",
        models: [
          {
            model: "future-model",
            scope: "PUBLIC",
            serviceSites: ["international"],
            supports: { inference: true },
            prices: [
              {
                type: "input_token_cache_creation_custom",
                priceName: "Explicit Cache Creation: provider-defined retention",
                price: "4",
                priceUnit: "Per 1M tokens",
              },
            ],
          },
        ],
      },
    ],
  });
  expect(parsed.models[0]?.raw_price_facts).toMatchObject([
    {
      reason: "unknown_meter",
      conditions: {
        cache_mode: "explicit",
        region: "Singapore",
        deployment_scope: "International",
      },
      raw: { amount: "4", unit: "Per 1M tokens" },
    },
  ]);
  expect(parsed.models[0]?.raw_price_facts[0]?.conditions).not.toHaveProperty("cache_ttl_seconds");
});

it("reads TTL-specific quantities only from their own protocol usage section", async () => {
  const body = await readFile(
    new URL("./fixtures/dashscope/qwen4-cache.md", import.meta.url),
    "utf8",
  );
  const url = "https://www.alibabacloud.com/help/en/model-studio/explicit-cache-qwen4.md";
  const facts = extractDashscopePricingInputs([{ url, body }], source.id);
  expect(
    new Set(
      facts
        .filter(({ key }) => key.endsWith("1h_input_tokens"))
        .map(({ key, locator }) => [key, locator.value]),
    ),
  ).toEqual(
    new Set([
      [
        "chat.cache_creation_1h_input_tokens",
        "/usage/prompt_tokens_details/cache_creation/ephemeral_1h_input_tokens",
      ],
      [
        "chat.stream.cache_creation_1h_input_tokens",
        "/usage/prompt_tokens_details/cache_creation/ephemeral_1h_input_tokens",
      ],
      [
        "responses.cache_creation_1h_input_tokens",
        "/usage/input_tokens_details/cache_write_tokens_details/ttl_1h_tokens",
      ],
      [
        "responses.stream.cache_creation_1h_input_tokens",
        "/response/usage/input_tokens_details/cache_write_tokens_details/ttl_1h_tokens",
      ],
      [
        "anthropic.cache_creation_1h_input_tokens",
        "/usage/cache_creation/ephemeral_1h_input_tokens",
      ],
    ]),
  );
  const withoutResponses = extractDashscopePricingInputs(
    [{ url, body: body.replace(/<Tab title="OpenAI compatible Responses">[\s\S]*?<\/Tab>/, "") }],
    source.id,
  );
  expect(withoutResponses.some(({ key }) => key.startsWith("responses."))).toBe(false);
  expect(withoutResponses.some(({ key }) => key === "chat.cache_creation_1h_input_tokens")).toBe(
    true,
  );
  expect(facts.some(({ key }) => key.startsWith("native."))).toBe(false);
  expect(facts.every(({ model_refs }) => model_refs?.includes("dashscope/qwen4-max"))).toBe(true);
  const findings: unknown[] = [];
  expect(
    extractDashscopePricingInputs(
      [{ url, body: body.replace("## View cache usage", "## Usage examples") }],
      source.id,
      (finding) => findings.push(finding),
    ),
  ).toEqual([]);
  expect(findings.length).toBeGreaterThan(0);
});

it("does not transfer Qwen4 cache counters to another model with the same tariff shape", async () => {
  const market: unknown = JSON.parse(
    await readFile(new URL("./fixtures/dashscope/qwen4-market.json", import.meta.url), "utf8"),
  );
  const model = parseDashscopeMarket(input, { market }).models[0];
  if (!model) throw new Error("Missing Qwen4 market fixture");
  const models = [
    model,
    { ...model, uid: "dashscope/unrelated-model", model_id: "unrelated-model" },
  ];
  const body = await readFile(
    new URL("./fixtures/dashscope/qwen4-cache.md", import.meta.url),
    "utf8",
  );
  const pricing_inputs = extractDashscopePricingInputs(
    [{ url: "https://www.alibabacloud.com/help/en/model-studio/explicit-cache-qwen4.md", body }],
    source.id,
  );
  const partition = assembleParsedProviderPricing(
    "dashscope",
    input.observedAt,
    [{ source, models, pricing_inputs }],
    models,
  );
  const books = partition?.books.filter(({ scope }) => scope.kind === "models");
  expect(books).toHaveLength(2);
  for (const book of books ?? []) {
    const writes = book.offers.flatMap(({ terms }) =>
      terms.flatMap((term) =>
        term.kind === "rate" && term.meter.value === "cache_write_text" ? term.variants : [],
      ),
    );
    expect(writes).toHaveLength(2);
    const methods = writes.flatMap(({ charge_binding }) => charge_binding?.quantity_methods ?? []);
    expect(methods.length > 0).toBe(
      book.scope.kind === "models" && book.scope.model_refs.includes("dashscope/qwen4-max"),
    );
  }
});

it("keeps regional cache tariffs, scope-specific prices and decimal billing tiers", () => {
  const parsed = parseDashscopeMarket(input, { market: fixture });
  const rates = parsed.models
    .filter(({ model_id }) => model_id === "deepseek-v4-pro")
    .flatMap(({ price_facts }) => price_facts.filter(({ meter }) => meter === "cache_read_text"));
  expect(
    rates.map(({ price, currency, conditions }) => [
      conditions.region,
      conditions.deployment_scope,
      price,
      currency,
    ]),
  ).toEqual([
    ["Singapore", "International", "0.2", "USD"],
    ["Germany (Frankfurt)", "Global", "0.138", "USD"],
    ["Japan (Tokyo)", "Japan", "0.2", "USD"],
  ]);
  const plus = parsed.models.find(({ model_id }) => model_id === "qwen3.7-plus");
  expect(plus).toBeDefined();
  expect(plus?.price_facts.find(({ meter }) => meter === "input_text")).toMatchObject({
    price: "0.4",
    conditions: { context_max_tokens: 256000 },
  });
  expect(plus?.raw_price_facts.find(({ impact }) => impact === "informational")).toMatchObject({
    raw: { amount: "0.8" },
  });
  for (const model of parsed.models) {
    model.price_facts.forEach((price) => sourcePriceFactSchema.parse(price));
    model.raw_price_facts.forEach((price) => sourceRawPricingFactSchema.parse(price));
  }
  expect(
    parsed.commercial.some(
      ({ model_refs, resource_kind, price_facts }) =>
        resource_kind === "service" &&
        model_refs.includes("dashscope/deepseek-v4-pro") &&
        price_facts.some(({ price }) => price === "0.573411"),
    ),
  ).toBe(true);
});

it.each([
  ["code_interpreter", "Responses API"],
  ["web_extractor", "Responses API"],
  ["web_fetch", "Anthropic API"],
])("treats the exact %s console placeholder as tool availability, not a tariff", (type, api) => {
  const items: PricingReconciliationItem[] = [];
  const placeholder = { price: "0", priceUnit: "", currency: "USD" };
  const result = parseDashscopeMarket(
    { ...input, onPricingReconciliation: (item) => items.push(item) },
    {
      market: [
        {
          region: "eu-central-1",
          scope: "global",
          models: [
            {
              model: "future-model",
              scope: "PUBLIC",
              serviceSites: ["global"],
              supports: { inference: true },
              prices: [
                {
                  type: "future_meter",
                  priceName: "Future charge",
                  price: "3",
                  priceUnit: "Per new unit",
                },
              ],
              builtInToolMultiPrices: [
                {
                  type,
                  name: type,
                  supportedApi: api,
                  prices: [placeholder],
                },
                {
                  type,
                  name: type,
                  supportedApi: "Completions API",
                  prices: [placeholder],
                },
              ],
            },
          ],
        },
      ],
    },
  );
  expect(result.models[0]?.raw_price_facts[0]).toMatchObject({
    reason: "unknown_meter",
    conditions: { region: "Germany (Frankfurt)", deployment_scope: "Global" },
    raw: { amount: "3", unit: "Per new unit", denomination: "USD" },
  });
  const [tool, unreviewed] = result.commercial;
  expect(result.inferenceUrls.get("future-model")).toBe(
    "https://modelstudio.console.alibabacloud.com/eu-central-1/model/market/detail/future-model",
  );
  expect(tool).toMatchObject({
    pricing_state: "unknown",
    model_refs: ["dashscope/future-model"],
    price_facts: [],
    raw_price_facts: [
      {
        reason: "unknown_amount",
        conditions: { region: "Germany (Frankfurt)", deployment_scope: "Global", operation: api },
        raw: { label: type, fragment: expect.stringContaining(JSON.stringify(placeholder)) },
      },
    ],
  });
  expect(tool?.raw_price_facts[0]?.raw).not.toHaveProperty("amount");
  tool?.raw_price_facts.forEach((price) => sourceRawPricingFactSchema.parse(price));
  expect(unreviewed?.raw_price_facts[0]?.reason).toBe("unknown_unit");
  expect(items.slice(1).map(({ reason_code }) => reason_code)).toEqual([
    "market_tool_availability_only",
    "unsupported_pricing_cell_preserved",
  ]);
});

it.each([
  [
    "qwen3.8-omni-flash",
    "omni_input_token",
    "Input",
    "Per 1M tokens",
    "standard",
    "0.15",
    "market_unified_omni_meter",
    "unknown_applicability",
  ],
  [
    "qwen3.8-omni-flash",
    "omni_output_token",
    "Output",
    "Per 1M tokens",
    "standard",
    "0.47",
    "market_unified_omni_meter",
    "unknown_applicability",
  ],
  [
    "qwen3.8-omni-flash",
    "omni_input_token_cache",
    "Input(Implicit Cache)",
    "Per 1M tokens",
    "standard",
    "0.016",
    "market_unified_omni_meter",
    "unknown_applicability",
  ],
  [
    "happyoyster-1.0-adventure",
    "ct_wld_adven_user_frame",
    "World Creation ",
    "Per voice",
    "standard",
    "0.0077",
    "market_world_operation_unit_mismatch",
    "unknown_unit",
  ],
  [
    "pixverse/pixverse-v6-t2v",
    "video_ratio_540p",
    "Video Generation(480P)",
    "Per second",
    "standard",
    "0.04",
    "market_video_resolution_conflict",
    "unknown_applicability",
  ],
  [
    "vidu/viduq3-mix_reference2video",
    "video_ratio_540p",
    "Video Generation(480P)",
    "Per second",
    undefined,
    "0.08",
    "market_video_resolution_conflict",
    "unknown_applicability",
  ],
])(
  "preserves the reviewed %s / %s limitation and still signals a changed label",
  (model, type, priceName, priceUnit, timeBand, price, code, reason) => {
    const items: PricingReconciliationItem[] = [];
    const cell = {
      type,
      priceName,
      priceUnit,
      price,
      ...(timeBand === undefined ? {} : { timeBand }),
    };
    const result = parseDashscopeMarket(
      { ...input, onPricingReconciliation: (item) => items.push(item) },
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
                prices: [
                  cell,
                  { ...cell, priceName: `${priceName} (new label)` },
                  {
                    type: "input_token",
                    priceName: "Input",
                    price: "1",
                    priceUnit: "Per 1M tokens",
                  },
                ],
              },
            ],
          },
        ],
      },
    );
    expect(result.models[0]?.price_facts).toMatchObject([{ meter: "input_text", price: "1" }]);
    const raw = result.models[0]?.raw_price_facts;
    expect(raw?.[0]).toMatchObject({
      reason,
      raw: {
        meter: type,
        label: priceName,
        unit: priceUnit,
        amount: price,
      },
    });
    expect(JSON.parse(raw?.[0]?.raw.fragment ?? "null")).toEqual(cell);
    if (code === "market_video_resolution_conflict") {
      expect(raw?.map((f) => f.conditions.resolution)).toEqual(["540P", "480P", undefined]);
    } else expect(raw?.[0]?.conditions).not.toHaveProperty("resolution");
    const reconciliation = sourcePricingReconciliation(result.models, items, true);
    expect(reconciliation.reason_counts?.[code]).toBe(1);
    expect(reconciliation.diagnostics).toEqual([
      expect.objectContaining({ reason_code: "unsupported_pricing_cell_preserved" }),
    ]);
  },
);

it.each([
  {
    model: "voice-enrollment",
    type: "tts_vc_model",
    priceName: "Voice Enrollment And Design",
    price: "0",
  },
  {
    model: "qwen-voice-enrollment",
    type: "cosy_tts_number",
    priceName: "TTS",
    timeBand: "standard",
    price: "0.01",
  },
])("preserves the native voice unit and flags changed $model labels", ({ model, ...cell }) => {
  const items: PricingReconciliationItem[] = [];
  const price = { ...cell, priceUnit: "Per voice" };
  const result = parseDashscopeMarket(
    { ...input, onPricingReconciliation: (f) => items.push(f) },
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
              prices: [price, { ...price, priceName: price.priceName + " (new label)" }],
            },
          ],
        },
      ],
    },
  );
  expect(result.models[0]?.price_facts).toMatchObject([
    { meter: "voice_enrollment", unit: "voice", price: price.price },
  ]);
  expect(result.models[0]?.raw_price_facts).toMatchObject([
    { raw: { label: price.priceName + " (new label)", unit: "Per voice" } },
  ]);
  expect(sourcePricingReconciliation(result.models, items, true).diagnostics).toMatchObject([
    { reason_code: "unsupported_pricing_cell_preserved" },
  ]);
});

it.each(["foreign scope", "private model", "duplicate", "unknown region"])(
  "rejects %s market claims",
  (scenario) => {
    const parsed = dashscopeMarketBundleSchema.parse({ market: fixture });
    const context = parsed.market?.[0];
    if (!context) throw new Error("Missing fixture context");
    const model = context.models[0];
    if (typeof model !== "object" || model === null) throw new Error("Missing model");
    const invalid = {
      ...context,
      ...(scenario === "unknown region" ? { region: "unknown" } : {}),
      models:
        scenario === "duplicate"
          ? [model, model]
          : [
              {
                ...model,
                ...(scenario === "private model" ? { scope: "PRIVATE" } : {}),
                ...(scenario === "foreign scope" ? { serviceSites: ["global"] } : {}),
              },
            ],
    };
    expect(() => parseDashscopeMarket(input, { market: [invalid] })).toThrow();
  },
);

it("compares guide and console quotes only within the same billing period", () => {
  const index = `<main><section><h2>Text generation - DeepSeek</h2><section><h3>Germany (Frankfurt)</h3>
    <table><tr><th>Model ID</th><th>Service Deployment Scope</th><th>Input unit price (per million tokens)</th></tr>
    <tr><td>deepseek-v4-flash-0731</td><td>Global</td><td><p>Peak $0.424</p><p>Off-peak $0.212</p></td></tr></table></section></section></main>`;
  for (const price of ["0.212", "0.213"]) {
    const result = parseSource({
      ...input,
      body: JSON.stringify({
        index: { url: source.url, body: index },
        documents: [],
        market: [
          {
            region: "eu-central-1",
            scope: "global",
            models: [
              {
                model: "deepseek-v4-flash-0731",
                scope: "PUBLIC",
                serviceSites: ["global"],
                supports: { inference: true },
                prices: [
                  {
                    type: "input_token",
                    priceName: "Input",
                    price,
                    priceUnit: "Per 1M tokens",
                    timeBand: "offpeak",
                  },
                ],
              },
            ],
          },
        ],
      }),
    });
    const model = result.models[0];
    expect(
      model?.price_facts
        .map((r) => [r.price, r.conditions.billing_period, r.conditions.operation])
        .sort(),
    ).toEqual([
      ["0.212", "off_peak", undefined],
      ["0.424", "peak", undefined],
    ]);
    expect(model?.raw_price_facts).toHaveLength(price === "0.212" ? 0 : 1);
  }
});

it("keeps Batch File, thinking, time bands and contradictory media labels separate", () => {
  const parsed = parseDashscopeMarket(input, {
    market: [
      {
        region: "eu-central-1",
        scope: "global",
        models: [
          {
            model: "scoped-model",
            scope: "PUBLIC",
            serviceSites: ["global"],
            supports: { inference: true },
            prices: [
              { type: "input_token", priceName: "Input", price: "1", priceUnit: "Per 1M tokens" },
              {
                type: "thinking_input_token_batch",
                priceName: "Input(Thinking Batch File)",
                price: "2",
                priceUnit: "Per 1M tokens",
                timeBand: "peak",
              },
              {
                type: "video_ratio_540p",
                priceName: "Video Generation(480P)",
                price: "3",
                priceUnit: "Per second",
              },
              {
                type: "720P_no_audio",
                priceName: "Video Generation(720P no audio)",
                price: "4",
                priceUnit: "Per second",
              },
              {
                type: "omni_audio_output_token",
                priceName: "Output: Text&Audio (Output text is not charged)",
                price: "5",
                priceUnit: "Per 1M tokens",
              },
            ],
          },
        ],
      },
    ],
  });
  const model = parsed.models[0];
  if (!model) throw new Error("Missing model");
  expect(model.price_facts.find(({ price }) => price === "2")).toMatchObject({
    meter: "input_text",
    conditions: { operation: "thinking_mode", service_tier: "batch", billing_period: "peak" },
  });
  expect(model.price_facts.find(({ price }) => price === "4")).toMatchObject({
    meter: "video_generation",
    conditions: { resolution: "720P", audio: false },
  });
  expect(model.raw_price_facts.find(({ raw }) => raw.amount === "3")).toMatchObject({
    reason: "unknown_applicability",
    raw: { label: "Video Generation(480P)", meter: "video_ratio_540p" },
  });
  expect(
    model.raw_price_facts.find(({ raw }) => raw.amount === "3")?.conditions,
  ).not.toHaveProperty("resolution");
  expect(model.raw_price_facts.find(({ raw }) => raw.amount === "5")).toMatchObject({
    reason: "unknown_applicability",
  });
});

const combinedAudioLabel = "Output: Text&Audio (Output text is not charged)";

it("charges both outputs only for the reviewed realtime meter and billing period", () => {
  const audio = {
    type: "omni_audio_output_token",
    priceName: "Output: Text&Audio (Text is billed at the text-output rate)",
    priceUnit: "Per 1M tokens",
    price: "62",
    timeBand: "standard",
  };
  const text = {
    ...audio,
    type: "omni_no_audio_output_token",
    priceName: "Output: Text",
    price: "12.4",
  };
  const row = (model: string, prices: (typeof audio)[]) => ({
    model,
    prices,
    scope: "PUBLIC",
    serviceSites: ["international"],
    supports: { inference: true },
  });
  const items: PricingReconciliationItem[] = [];
  const { models } = parseDashscopeMarket(
    { ...input, onPricingReconciliation: (item) => items.push(item) },
    {
      market: [
        {
          region: "ap-southeast-1",
          scope: "international",
          models: [
            row("qwen3.5-omni-plus-realtime", [text, audio]),
            row("qwen3.5-omni-plus-realtime-2026-03-15", [{ ...text, timeBand: "offpeak" }, audio]),
            row("qwen3.5-omni-plus", [{ ...audio, price: "44" }]),
            row("qwen3.5-omni-other", [audio]),
            row("qwen3.8-omni-flash-realtime", [
              { ...text, type: "omni_text_output_token", price: "0.7" },
              { ...audio, price: "1.87" },
            ]),
          ],
        },
      ],
    },
  );
  for (const model of [models[0], models[4]]) {
    expect(model?.price_facts).toMatchObject([
      { meter: "output_text" },
      { meter: "output_audio", conditions: { audio: true } },
    ]);
    expect(model?.price_facts[0]?.conditions).not.toHaveProperty("audio");
  }
  expect(models[1]?.price_facts[0]?.conditions).toMatchObject({
    audio: false,
    billing_period: "off_peak",
  });
  expect(models[2]?.raw_price_facts[0]?.raw).toMatchObject({
    amount: "44",
    label: audio.priceName,
  });
  expect(items.filter((i) => i.disposition === "raw").map((i) => i.reason_code)).toEqual([
    "market_omni_output_conflict",
    "unsupported_pricing_cell_preserved",
  ]);
});

it("keeps Qwen3 Omni audio output shared across thinking modes and Qwen3.5 text output separate", () => {
  const textPrice = {
    type: "purein_text_output_token",
    priceName: "Output: Text (When input contains only text) ",
    price: "1.66",
    priceUnit: "Per 1M tokens",
  };
  const { models } = parseDashscopeMarket(input, {
    market: [
      {
        region: "ap-southeast-1",
        scope: "international",
        models: [
          {
            model: "qwen3-omni-flash",
            scope: "PUBLIC",
            serviceSites: ["international"],
            supports: { inference: true },
            prices: [
              textPrice,
              {
                ...textPrice,
                type: "thinking_purein_text_output_token",
                priceName: "Output: Text (in thinking mode, when input contains only text)",
              },
              {
                type: "multi_output_token",
                priceName: combinedAudioLabel,
                price: "15.11",
                priceUnit: "Per 1M tokens",
              },
            ],
          },
          {
            model: "qwen3.5-omni-flash",
            scope: "PUBLIC",
            serviceSites: ["international"],
            supports: { inference: true },
            prices: [
              {
                type: "omni_no_audio_output_token",
                priceName: "Output: Text",
                price: "2.2",
                priceUnit: "Per 1M tokens",
              },
              {
                type: "omni_audio_output_token",
                priceName: combinedAudioLabel,
                price: "11.9",
                priceUnit: "Per 1M tokens",
              },
            ],
          },
        ],
      },
    ],
  });
  const [omni3, omni35] = models;
  const scope = { region: "Singapore", deployment_scope: "International" };
  expect(omni3?.price_facts).toMatchObject([
    {
      meter: "output_text",
      conditions: { ...scope, audio: false, modality: "text", operation: "non_thinking_mode" },
    },
    {
      meter: "output_text",
      conditions: { ...scope, audio: false, modality: "text", operation: "thinking_mode" },
    },
    {
      meter: "output_audio",
      price: "15.11",
      currency: "USD",
      unit: "million_tokens",
      conditions: { ...scope, audio: true },
    },
  ]);
  expect(omni3?.price_facts[2]?.conditions).toEqual({ ...scope, audio: true });
  expect(omni3?.raw_price_facts).toEqual([]);
  expect(omni35?.price_facts).toMatchObject([
    { meter: "output_text", price: "2.2", conditions: { ...scope, audio: false } },
    {
      meter: "output_audio",
      price: "11.9",
      currency: "USD",
      unit: "million_tokens",
      conditions: { ...scope, audio: true },
    },
  ]);
  expect(omni35?.raw_price_facts).toEqual([]);
});

it.each([
  ["qwen3.5-omni-flash", "omni_audio_output_token", "Output: Text&Audio", "Per 1M tokens"],
  ["qwen3.5-omni-flash", "omni_audio_output_token", combinedAudioLabel, "Per second"],
  ["qwen3.5-omni-flash", "multi_output_token", combinedAudioLabel, "Per 1M tokens"],
  ["qwen3.8-omni-flash", "omni_audio_output_token", combinedAudioLabel, "Per 1M tokens"],
])("preserves unreviewed output cells: %s, %s, %s, %s", (model, type, priceName, priceUnit) => {
  const { models } = parseDashscopeMarket(input, {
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
            prices: [{ type, priceName, priceUnit, price: "11.9" }],
          },
        ],
      },
    ],
  });
  expect(models[0]?.price_facts).toEqual([]);
  expect(models[0]?.raw_price_facts).toMatchObject([
    { raw: { meter: type, label: priceName, amount: "11.9", unit: priceUnit } },
  ]);
});

const happyWanMarketPrices = [
  {
    type: "480P_input",
    priceName: "Video input（480P output）",
    price: "0.0408",
    priceUnit: "Per second",
  },
  {
    type: "480P_output",
    priceName: "Video generation（480P output）",
    price: "0.068",
    priceUnit: "Per second",
  },
];
const happyWanMarketModel = {
  model: "happywan-prime",
  scope: "PUBLIC",
  serviceSites: ["international"],
  supports: { inference: true },
};
const happyWanMarketContext = { region: "ap-southeast-1", scope: "international" };
const happyWanUsMarket = {
  region: "us-east-1",
  scope: "united-states",
  models: [
    {
      ...happyWanMarketModel,
      model: "happywan-prime-us",
      serviceSites: ["united-states"],
      prices: happyWanMarketPrices,
    },
  ],
};

it("normalizes only reviewed HappyWan video duration cells", () => {
  const items: PricingReconciliationItem[] = [];
  const result = parseDashscopeMarket(
    { ...input, onPricingReconciliation: (item) => items.push(item) },
    {
      market: [
        {
          ...happyWanMarketContext,
          models: [
            {
              ...happyWanMarketModel,
              prices: [
                ...happyWanMarketPrices,
                {
                  type: "720P_input",
                  priceName: "Video input（1080P output）",
                  price: "0.084",
                  priceUnit: "Per second",
                },
                {
                  type: "720P_output",
                  priceName: "Video generation（720P output）",
                  price: "0.14",
                  priceUnit: "Per call",
                },
              ],
            },
            {
              ...happyWanMarketModel,
              model: "happywan-preview",
              prices: happyWanMarketPrices,
            },
          ],
        },
      ],
    },
  );
  const model = result.models.find(({ model_id }) => model_id === "happywan-prime");
  const conditions = { region: "Singapore", deployment_scope: "International", resolution: "480P" };
  expect(model?.price_facts).toEqual([
    expect.objectContaining({ meter: "input_video", price: "0.0408", unit: "second", conditions }),
    expect.objectContaining({
      meter: "video_generation",
      price: "0.068",
      unit: "second",
      conditions,
    }),
  ]);
  expect(model?.raw_price_facts).toMatchObject([
    { raw: { meter: "720P_input", label: "Video input（1080P output）", amount: "0.084" } },
    { raw: { meter: "720P_output", unit: "Per call", amount: "0.14" } },
  ]);
  expect(
    result.models.find(({ model_id }) => model_id === "happywan-preview")?.price_facts,
  ).toEqual([]);
  expect(
    items.filter(({ reason_code }) => reason_code === "unsupported_pricing_cell_preserved"),
  ).toHaveLength(4);
});

it("preserves separate 4K SDR and HDR quotes for HappyWan Prime and Prime US", () => {
  const quotes = [
    ["4K_SDR_input", "Video input（4K SDR output）", "0.31", "input_video", "SDR"],
    ["4K_SDR_output", "Video generation（4K SDR output）", "0.51", "video_generation", "SDR"],
    ["4K_HDR_input", "Video input（4K HDR output）", "0.31", "input_video", "HDR"],
    ["4K_HDR_output", "Video generation（4K HDR output）", "0.59", "video_generation", "HDR"],
  ] as const;
  const prices = quotes.map(([type, priceName, price]) => ({
    type,
    priceName,
    price,
    priceUnit: "Per second",
    timeBand: "standard",
  }));
  const wrongLabel = {
    type: "4K_HDR_input",
    priceName: "Video input（4K SDR output）",
    price: "0.31",
    priceUnit: "Per second",
  };
  const wrongUnit = {
    type: "4K_HDR_output",
    priceName: "Video generation（4K HDR output）",
    price: "0.59",
    priceUnit: "Per call",
  };
  const { models } = parseDashscopeMarket(input, {
    market: [
      {
        ...happyWanMarketContext,
        models: [{ ...happyWanMarketModel, prices: [...prices, wrongLabel, wrongUnit] }],
      },
      {
        ...happyWanUsMarket,
        models: happyWanUsMarket.models.map((model) => ({ ...model, prices })),
      },
    ],
  });
  for (const [id, scopeKey, region, deployment_scope] of [
    ["happywan-prime", "ap-southeast-1:international", "Singapore", "International"],
    ["happywan-prime-us", "us-east-1:united-states", "US (Virginia)", "US"],
  ]) {
    const model = models.find(({ model_id }) => model_id === id);
    expect(model?.price_facts).toMatchObject(
      quotes.map(([key, , price, meter, quality]) => ({
        meter,
        price,
        currency: "USD",
        unit: "second",
        conditions: { region, deployment_scope, resolution: "4K", quality },
        raw_price: price,
        raw_unit: "Per second",
        source_locator: {
          kind: "provider_key",
          value: `${scopeKey}/${id}/${key}/standard`,
        },
      })),
    );
  }
  const prime = models.find(({ model_id }) => model_id === "happywan-prime");
  expect(prime?.raw_price_facts).toMatchObject(
    [wrongLabel, wrongUnit].map(({ type, priceName, price, priceUnit }) => ({
      raw: { meter: type, label: priceName, amount: price, unit: priceUnit },
    })),
  );
  const primeUs = models.find(({ model_id }) => model_id === "happywan-prime-us");
  expect(primeUs?.raw_price_facts).toEqual([]);
});

it("keeps HappyWan quantities and output resolution caller-supplied", () => {
  const { models } = parseDashscopeMarket(input, {
    market: [
      happyWanUsMarket,
      {
        ...happyWanMarketContext,
        models: [
          { ...happyWanMarketModel, prices: happyWanMarketPrices },
          {
            ...happyWanMarketModel,
            model: "wan2.7-t2v",
            prices: [
              {
                type: "video_ratio_720p",
                priceName: "Video Generation(720P)",
                price: "0.1",
                priceUnit: "Per second",
              },
            ],
          },
        ],
      },
    ],
  });
  const pricing_inputs = extractDashscopePricingInputs(
    [
      {
        url: "https://www.alibabacloud.com/help/en/model-studio/text-to-video-api-reference.md",
        body: '```json\n{"model":"wan2.7-t2v","usage":{"duration":10,"input_video_duration":0,"output_video_duration":10,"video_count":1,"ratio":"16:9","SR":720}}\n```',
      },
    ],
    source.id,
  );
  const partition = assembleParsedProviderPricing(
    "dashscope",
    input.observedAt,
    [{ source, models, pricing_inputs }],
    models,
  );
  const rates = (id: string) =>
    partition?.books
      .filter(
        ({ scope }) => scope.kind === "models" && scope.model_refs.includes(`dashscope/${id}`),
      )
      .flatMap(({ offers }) => offers.flatMap(({ terms }) => terms))
      .filter((term) => term.kind === "rate") ?? [];

  for (const id of ["happywan-prime", "happywan-prime-us"]) {
    const happyWan = rates(id);
    expect(happyWan.map(({ meter }) => meter.value).sort()).toEqual([
      "input_video",
      "video_generation",
    ]);
    for (const { variants } of happyWan) {
      expect(variants).toHaveLength(1);
      expect(variants[0]?.charge_binding).toMatchObject({ aggregation: "job" });
      expect(variants[0]?.charge_binding).not.toHaveProperty("quantity_methods");
      expect(variants[0]?.selector_sources).toBeUndefined();
    }
  }
  const wan = rates("wan2.7-t2v")[0]?.variants[0];
  expect(wan?.charge_binding?.quantity_methods?.length).toBeGreaterThan(0);
  expect(wan?.selector_sources).toContainEqual(
    expect.objectContaining({ locator: { kind: "json_pointer", value: "/usage/SR" } }),
  );
});

it("separates cache-hit amounts and checks the console against the same guide column", async () => {
  const bundle = (await dashscopeInferenceFixture()).get("dashscope-pricing");
  if (!bundle) throw new Error("Missing fixture");
  bundle.index.body = `<section><h2>Text generation</h2><section><h3>Singapore</h3>
    <table><tr><th>Model ID</th><th>Service Deployment Scope</th><th>Input unit price (per million tokens)</th><th>Cache hit input unit price (per million tokens)</th></tr>
    <tr><td>qwen3.8-omni-flash</td><td>International</td><td>$0.15</td><td>$0.016</td></tr>
    <tr><td>kimi-k3.1-pro</td><td>International</td><td><p>$2</p><p>Cache hit input: $0.2</p></td><td>--</td></tr></table></section></section>`;
  const findings: PricingReconciliationItem[] = [];
  const parse = (price: string) =>
    parseSource({
      ...input,
      onPricingReconciliation: (f) => findings.push(f),
      body: JSON.stringify({
        ...bundle,
        market: [
          {
            region: "ap-southeast-1",
            scope: "international",
            models: [
              {
                model: "qwen3.8-omni-flash",
                scope: "PUBLIC",
                serviceSites: ["international"],
                supports: { inference: true },
                prices: [
                  {
                    type: "omni_input_token_cache",
                    priceName: "Input(Implicit Cache)",
                    price,
                    priceUnit: "Per 1M tokens",
                    timeBand: "standard",
                  },
                ],
              },
            ],
          },
        ],
      }),
    }).models;
  const models = parse("0.016");
  for (const [id, amount] of [
    ["kimi-k3.1-pro", "0.2"],
    ["qwen3.8-omni-flash", "0.016"],
  ]) {
    const m = models.find((m) => m.model_id === id);
    expect(m?.price_facts.filter((f) => f.meter === "input_text")).toHaveLength(1);
    expect(m?.price_facts.filter((f) => f.meter === "cache_read_text")).toMatchObject([
      { price: amount },
    ]);
    expect(m?.raw_price_facts).toEqual([]);
  }
  expect(findings.some((f) => f.reason_code === "public_price_claim_drift")).toBe(false);
  expect(
    parse("0.025").find((m) => m.model_id === "qwen3.8-omni-flash")?.raw_price_facts,
  ).toMatchObject([{ raw: { amount: "0.025" } }]);
  expect(findings.some((f) => f.reason_code === "public_price_claim_drift")).toBe(true);
});

it("reconciles HappyWan guide and console prices only at the same output resolution", async () => {
  const bundle = (await dashscopeInferenceFixture()).get("dashscope-pricing");
  if (!bundle) throw new Error("Missing pricing fixture");
  bundle.index.body = `
    <section><h2>Video Generation</h2><h3>HappyWan-Video Generation</h3>
    <section><h4>Singapore</h4>
    <table>
      <tr><th>Model ID</th><th>Service Deployment Scope</th><th>Output video resolution</th>
        <th>Input unit price</th><th>Output unit price</th></tr>
      <tr><td rowspan="3">happywan-prime</td><td rowspan="3">International</td><td>480P</td>
        <td>$0.0408/ s</td><td>$0.068/ s</td></tr>
      <tr><td>720P</td><td>$0.084/ call</td><td>$0.14/ s</td></tr>
      <tr><td>--</td><td>--</td><td>$0.21/ s</td></tr>
    </table></section></section>`;
  const items: PricingReconciliationItem[] = [];
  const result = parseSource({
    ...input,
    onPricingReconciliation: (item) => items.push(item),
    body: JSON.stringify({
      ...bundle,
      market: [
        {
          ...happyWanMarketContext,
          models: [
            {
              ...happyWanMarketModel,
              prices: [
                ...happyWanMarketPrices,
                {
                  type: "1080P_input",
                  priceName: "Video input（1080P output）",
                  price: "0.168",
                  priceUnit: "Per second",
                },
              ],
            },
          ],
        },
      ],
    }),
  });
  const model = result.models.find(({ model_id }) => model_id === "happywan-prime");
  expect(model?.price_facts).toHaveLength(4);
  expect(
    model?.price_facts.map(({ meter, price, unit, conditions }) => [
      meter,
      price,
      unit,
      conditions.region,
      conditions.deployment_scope,
      conditions.resolution,
    ]),
  ).toEqual(
    expect.arrayContaining([
      ["input_video", "0.0408", "second", "Singapore", "International", "480P"],
      ["video_generation", "0.068", "second", "Singapore", "International", "480P"],
      ["video_generation", "0.14", "second", "Singapore", "International", "720P"],
      ["input_video", "0.168", "second", "Singapore", "International", "1080P"],
    ]),
  );
  expect(model?.raw_price_facts).toEqual([]);
  expect(
    items.filter(({ reason_code }) => reason_code === "market_meter_owned_by_pricing_guide"),
  ).toMatchObject([{ disposition: "excluded" }, { disposition: "excluded" }]);
  expect(items).toContainEqual({
    disposition: "unsupported",
    reason_code: "pricing_unit_unsupported",
    sample: "happywan-prime:Input unit price:$0.084/ call",
  });
  expect(items).toContainEqual({
    disposition: "unsupported",
    reason_code: "pricing_cell_unsupported",
    sample: "happywan-prime:Output unit price:$0.21/ s",
  });
});

it("reconciles HappyWan Prime US guide and console duration tariffs in the US scope", async () => {
  const bundle = (await dashscopeInferenceFixture()).get("dashscope-pricing");
  if (!bundle) throw new Error("Missing pricing fixture");
  bundle.index.body = `
    <section><h2>Video Generation</h2><h3>HappyWan-Video Generation</h3>
    <section><h4>United States (Virginia)</h4>
    <table>
      <tr><th>Model ID</th><th>Service Deployment Scope</th><th>Output video resolution</th>
        <th>Input unit price</th><th>Output unit price</th></tr>
      <tr><td rowspan="3">happywan-prime-us</td><td rowspan="3">United States</td><td>480P</td>
        <td>$0.0408/ s</td><td>$0.068/ s</td></tr>
      <tr><td>720P</td><td>$0.084/ s</td><td>$0.14/ s</td></tr>
      <tr><td>1080P</td><td>$0.168/ s</td><td>$0.28/ s</td></tr>
    </table></section></section>`;
  const items: PricingReconciliationItem[] = [];
  const { models } = parseSource({
    ...input,
    onPricingReconciliation: (item) => items.push(item),
    body: JSON.stringify({ ...bundle, market: [happyWanUsMarket] }),
  });
  const model = models.find(({ model_id }) => model_id === "happywan-prime-us");
  expect(model?.price_facts).toHaveLength(6);
  expect(model?.price_facts).toEqual(
    expect.arrayContaining(
      [
        ["480P", "0.0408", "0.068"],
        ["720P", "0.084", "0.14"],
        ["1080P", "0.168", "0.28"],
      ].flatMap(([resolution, inputPrice, outputPrice]) => {
        const conditions = { region: "US (Virginia)", deployment_scope: "US", resolution };
        return [
          expect.objectContaining({
            meter: "input_video",
            price: inputPrice,
            currency: "USD",
            unit: "second",
            conditions,
          }),
          expect.objectContaining({
            meter: "video_generation",
            price: outputPrice,
            currency: "USD",
            unit: "second",
            conditions,
          }),
        ];
      }),
    ),
  );
  expect(model?.raw_price_facts).toEqual([]);
  expect(
    items.filter(({ reason_code }) => reason_code === "market_meter_owned_by_pricing_guide"),
  ).toHaveLength(2);
});

it("preserves the Adventure 1.5 creation unit and both guide resolutions", async () => {
  const bundle = (await dashscopeInferenceFixture()).get("dashscope-pricing");
  if (!bundle) throw Error("Missing pricing fixture");
  const model = "happyoyster-1.5-adventure";
  bundle.index.body = `
    <main><h2>World models</h2><h3>Singapore</h3><table>
      <tr><th>Model ID</th><th>Service Deployment Scope</th><th>Billing item</th><th>Unit price</th></tr>
      <tr><td>${model}</td><td>International</td><td>World creation</td><td>$0.0077/Times</td></tr>
      <tr><td>${model}</td><td>International</td><td>World experience (480p)</td><td>$0.0308/second</td></tr>
      <tr><td>${model}</td><td>International</td><td>World experience (720p)</td><td>$0.0462/second</td></tr>
    </table></main>`;
  const row = {
    model,
    scope: "PUBLIC",
    serviceSites: ["international"],
    supports: { inference: true },
    prices: [
      {
        type: "ct_wld_adven_user_frame",
        priceName: "World Creation ",
        priceUnit: "Per voice",
        price: "0.0077",
        timeBand: "standard",
      },
      {
        type: "HO_adventure_720P",
        priceName: "World Experience (720P)",
        priceUnit: "Per second",
        price: "0.0462",
      },
    ],
  };
  const result = parseSource({
    ...input,
    body: JSON.stringify({
      ...bundle,
      market: [
        {
          region: "ap-southeast-1",
          scope: "international",
          models: [row],
        },
      ],
    }),
  }).models.find((m) => m.model_id === model);
  expect(result?.price_facts).toMatchObject([
    {
      meter: "inference",
      unit: "request",
      price: "0.0077",
      conditions: { operation: "world_creation" },
    },
    {
      meter: "session_runtime",
      unit: "second",
      price: "0.0308",
      conditions: { resolution: "480P" },
    },
    {
      meter: "session_runtime",
      unit: "second",
      price: "0.0462",
      conditions: { resolution: "720P" },
    },
  ]);
  expect(result?.raw_price_facts).toMatchObject([
    { reason: "unknown_unit", raw: { unit: "Per voice" } },
  ]);
});

it("keeps Qwen Audio Live session seconds separate by region and state", () => {
  const model = "qwen-audio-4-live";
  const regions = [
    ["cn-beijing", "asia-pacific-china", "China (Beijing)", undefined, "0.000424", "0.000212"],
    ["ap-southeast-1", "international", "Singapore", "International", "0.00065", "0.000325"],
  ] as const;
  const market = regions.map(([region, scope, , , active, standby]) => ({
    region,
    scope,
    models: [
      {
        model,
        scope: "PUBLIC",
        serviceSites: [scope],
        supports: { inference: true },
        prices: [
          { type: "audio_live_active", priceName: "Session Duration(Active)", price: active },
          { type: "audio_live_standby", priceName: "Session Duration(Standby)", price: standby },
        ].map((cell) => ({ ...cell, priceUnit: "Per second", timeBand: "standard" })),
      },
    ],
  }));
  const parsed = parseDashscopeMarket(input, { market });
  const facts = parsed.models.flatMap(({ price_facts }) => price_facts);
  expect(facts).toHaveLength(4);
  expect(parsed.models.flatMap(({ raw_price_facts }) => raw_price_facts)).toEqual([]);

  const partition = assembleParsedProviderPricing(
    "dashscope",
    input.observedAt,
    [{ source, ...parsed }],
    parsed.models,
  );
  const variants = partition?.books
    .filter(({ book_key }) => book_key === `model:dashscope/${model}`)
    .flatMap(({ offers }) => offers.flatMap(({ terms }) => terms))
    .flatMap((term) =>
      term.kind === "rate" && term.meter.value === "session_runtime" ? term.variants : [],
    );
  expect(variants).toHaveLength(4);

  for (const [region, scope, label, deployment, active, standby] of regions) {
    for (const [state, amount] of [
      ["active", active],
      ["standby", standby],
    ] as const) {
      const value = `${region}:${scope}/${model}/audio_live_${state}/standard`;
      const fact = facts.find(({ source_locator }) => source_locator?.value === value);
      expect(fact).toMatchObject({
        meter: "session_runtime",
        price: amount,
        currency: "USD",
        unit: "second",
        raw_price: amount,
        raw_unit: "Per second",
      });
      expect(fact?.conditions).toEqual({
        region: label,
        ...(deployment === undefined ? {} : { deployment_scope: deployment }),
        session_state: state,
      });
      const variant = variants?.find(({ observations }) =>
        observations.some(({ locator }) => locator.value === value),
      );
      const predicates = variant?.applicability.any_of[0]?.all_of;
      expect(predicates).toContainEqual({
        kind: "categorical",
        dimension: { namespace: "provider", provider_id: "dashscope", value: "session_state" },
        values: [{ namespace: "provider", provider_id: "dashscope", value: state }],
      });
      expect(variant?.charge_binding).toBeUndefined();
    }
  }
});

it("does not supply a missing or unrecognized Qwen Audio Live session tariff", () => {
  const active = {
    type: "audio_live_active",
    priceName: "Session Duration(Active)",
    price: "0.00065",
    priceUnit: "Per second",
    timeBand: "standard",
  };
  const row = {
    scope: "PUBLIC",
    serviceSites: ["international"],
    supports: { inference: true },
  };
  const { models } = parseDashscopeMarket(input, {
    market: [
      {
        region: "ap-southeast-1",
        scope: "international",
        models: [
          {
            ...row,
            model: "qwen-audio-4-live",
            prices: [
              active,
              { ...active, type: "audio_live_standby" },
              { ...active, priceUnit: "Per call" },
            ],
          },
          { ...row, model: "qwen-audio-3-1-live", prices: [active] },
        ],
      },
    ],
  });
  const live = models.find(({ model_id }) => model_id === "qwen-audio-4-live");
  expect(live?.price_facts.map(({ conditions }) => conditions.session_state)).toEqual(["active"]);
  expect(live?.raw_price_facts).toMatchObject([
    { raw: { meter: "audio_live_standby", label: active.priceName, unit: "Per second" } },
    { raw: { meter: "audio_live_active", unit: "Per call" } },
  ]);
  expect(models.find(({ model_id }) => model_id === "qwen-audio-3-1-live")?.price_facts).toEqual(
    [],
  );
});

it("reconciles HappyOyster world experience by region and resolution", async () => {
  const bundle = (await dashscopeInferenceFixture()).get("dashscope-pricing");
  if (!bundle) throw new Error("Missing pricing fixture");
  bundle.index.body = (
    await readFile(
      new URL("./fixtures/dashscope/happyoyster-pricing.html", import.meta.url),
      "utf8",
    )
  ).replace("$0.0858/second", "$0.0858/ s");
  const prices = [
    {
      type: "HO_directing_480P",
      priceName: "World Experience (480P)",
      price: "0.0539",
      priceUnit: "Per second",
    },
    {
      type: "HO_directing_720P",
      priceName: "World Experience (720P)",
      price: "0.0858",
      priceUnit: "Per second",
    },
  ];
  const items: PricingReconciliationItem[] = [];
  const parsed = parseSource({
    ...input,
    onPricingReconciliation: (item) => items.push(item),
    body: JSON.stringify({
      ...bundle,
      market: [
        {
          region: "ap-southeast-1",
          scope: "international",
          models: [
            {
              model: "happyoyster-1.0-directing",
              scope: "PUBLIC",
              serviceSites: ["international"],
              supports: { inference: true },
              prices: [
                ...prices,
                { ...prices[0], priceName: "World Experience (720P)", price: "0.10" },
                { ...prices[1], priceUnit: "Per call", price: "0.20" },
                {
                  type: "dir_travel_pe",
                  priceName: "Prompt Injection",
                  price: "0.0154",
                  priceUnit: "Per voice",
                  timeBand: "standard",
                },
              ],
            },
            {
              model: "happyoyster-1.0-adventure",
              scope: "PUBLIC",
              serviceSites: ["international"],
              supports: { inference: true },
              prices: [{ ...prices[1], type: "HO_adventure_720P" }],
            },
          ],
        },
        {
          region: "us-east-1",
          scope: "global",
          models: [
            {
              model: "happyoyster-1.0-directing",
              scope: "PUBLIC",
              serviceSites: ["global"],
              supports: { inference: true },
              prices: [{ ...prices[0], price: "0.049466" }],
            },
          ],
        },
      ],
    }),
  });
  const model = parsed.models.find(({ model_id }) => model_id === "happyoyster-1.0-directing");
  expect(
    model?.price_facts
      .filter(({ meter }) => meter === "session_runtime")
      .map(({ price, unit, conditions }) => [price, unit, conditions]),
  ).toEqual(
    expect.arrayContaining([
      [
        "0.0539",
        "second",
        {
          region: "Singapore",
          deployment_scope: "International",
          operation: "world_experience",
          resolution: "480P",
        },
      ],
      [
        "0.0858",
        "second",
        {
          region: "Singapore",
          deployment_scope: "International",
          operation: "world_experience",
          resolution: "720P",
        },
      ],
      [
        "0.049466",
        "second",
        {
          region: "US (Virginia)",
          deployment_scope: "Global",
          operation: "world_experience",
          resolution: "480P",
        },
      ],
    ]),
  );
  expect(model?.price_facts.filter(({ meter }) => meter === "session_runtime")).toHaveLength(3);
  expect(model?.raw_price_facts.find((f) => f.raw.unit === "Per voice")?.conditions.operation).toBe(
    "instruction_injection",
  );
  expect(model?.raw_price_facts.map(({ raw }) => [raw.amount, raw.unit]).sort()).toEqual([
    ["0.0154", "Per voice"],
    ["0.10", "Per second"],
    ["0.20", "Per call"],
  ]);
  expect(items).toContainEqual({
    disposition: "raw",
    reason_code: "market_world_operation_unit_mismatch",
    sample: "ap-southeast-1:international:happyoyster-1.0-directing:dir_travel_pe:0.0154 Per voice",
  });
  expect(
    items.filter(({ reason_code }) => reason_code === "market_meter_owned_by_pricing_guide"),
  ).toMatchObject([
    { disposition: "excluded", sample: "happyoyster-1.0-directing:session_runtime:Singapore" },
  ]);
  const adventure = parsed.models.find(({ model_id }) => model_id === "happyoyster-1.0-adventure");
  expect(adventure?.price_facts.filter(({ meter }) => meter === "session_runtime")).toHaveLength(1);
  expect(adventure?.raw_price_facts).toMatchObject([
    { raw: { meter: "HO_adventure_720P", amount: "0.0858", unit: "Per second" } },
  ]);
});

it("keeps the exact model ID and preview status for invite-only price rows", async () => {
  const bundle = (await dashscopeInferenceFixture()).get("dashscope-pricing");
  if (!bundle) throw new Error("Missing pricing fixture");
  bundle.index.body += `
    <h2>Singapore</h2><table>
      <tr><th>Model ID</th><th>Input price (USD/million tokens)</th></tr>
      <tr><td><code>qwen-invitation-fixture</code>(invite-only beta)</td><td>0.50</td></tr>
    </table>`;
  const result = parseSource({ ...input, body: JSON.stringify(bundle) });
  expect(
    result.models.find(({ model_id }) => model_id === "qwen-invitation-fixture"),
  ).toMatchObject({
    status: "active",
    release_stage: "preview",
  });
});

it("uses the exact published cache creation price instead of a rounded generic multiplier", async () => {
  const bundle = (await dashscopeInferenceFixture()).get("dashscope-pricing");
  if (!bundle) throw new Error("Missing pricing fixture");
  const cache = bundle.documents.find(({ url }) => url.includes("context-cache"));
  if (!cache) throw new Error("Missing cache fixture");
  cache.body = (
    await readFile(new URL("./fixtures/dashscope/cache-current.md", import.meta.url), "utf8")
  )
    .replaceAll("Singapore", "US (Virginia)")
    .replaceAll("Qwen Max: qwen3.8-max", "Qwen Plus: qwen-plus");
  const parsed = parseSource({
    ...input,
    body: JSON.stringify({
      ...bundle,
      market: [
        {
          region: "us-east-1",
          scope: "global",
          models: [
            {
              model: "qwen-plus",
              scope: "PUBLIC",
              serviceSites: ["global"],
              supports: { inference: true },
              prices: [
                {
                  type: "input_token_cache_creation_5m",
                  priceName: "5-Minute Explicit Cache Creation",
                  price: "0.143",
                  priceUnit: "Per 1M tokens",
                },
              ],
            },
          ],
        },
      ],
    }),
  });
  const model = parsed.models.find(({ model_id }) => model_id === "qwen-plus");
  if (!model) throw new Error("Missing qwen-plus");
  const writes = model.price_facts.filter(
    ({ meter, conditions }) =>
      meter === "cache_write_text" &&
      conditions.region === "US (Virginia)" &&
      conditions.deployment_scope === "Global",
  );
  expect(writes).toHaveLength(1);
  expect(writes[0]).toMatchObject({ price: "0.143", derived: false });
  expect(
    model.price_facts.some(
      ({ meter, derived, conditions }) =>
        meter === "cache_read_text" &&
        derived &&
        conditions.region === "US (Virginia)" &&
        conditions.cache_mode === "explicit",
    ),
  ).toBe(true);
});
