import { offerContexts } from "./offer-context.ts";
import { readFile } from "node:fs/promises";
import { describe, expect, it } from "vite-plus/test";
import { parseSource } from "../src/catalog/adapters.ts";
import { extractDashscopePricingInputs } from "../src/catalog/dashscope-accounting.ts";
import { parseDashscopeMarket } from "../src/catalog/dashscope-market.ts";
import { manifests } from "../src/catalog/manifests.ts";
import { baseModel } from "../src/catalog/model.ts";
import { assembleParsedProviderPricing } from "../src/catalog/pricing-adapter.ts";
import { projectPricingTableSummary } from "../src/catalog/pricing-reference.ts";
import { publishedRate } from "../src/catalog/pricing.ts";
import type {
  ParsedProviderModel,
  SourceCommercialPricingFact,
  SourcePricingInputFact,
} from "../src/catalog/pricing-source.ts";
import type { PricingReconciliationItem } from "../src/catalog/pricing-reconciliation.ts";
function configuration() {
  const manifest = manifests.find((m) => m.provider.id === "dashscope");
  const source = manifest?.sources.find((s) => s.id === "dashscope-pricing");
  if (manifest === undefined || source === undefined) throw new Error("Missing DashScope source");
  return {
    manifest,
    source,
    provider: { ...manifest.provider, source_ids: manifest.sources.map((s) => s.id) },
  };
}
const { source, provider } = configuration(),
  observedAt = "2026-10-20T00:00:00.000Z";
const origin = "https://www.alibabacloud.com/help/en/model-studio/";
const cacheRules =
  "Cache creation is billed at 125% of the standard input token price; reads at 10% of the standard input token price. Implicit reads cost 20% of the standard input token price.";
function prices(ids = ["qwen3.7-plus"]) {
  return `<main><section><h2>Text generation - Qwen</h2><section><h3>US (Virginia)</h3><table><tr><th>Model ID</th><th>Deployment scope</th><th>Input price (per 1 million tokens)</th><th>Output price (per 1 million tokens)</th></tr>${ids.flatMap((id) => ["Global", "US"].map((scope, i) => `<tr><td>${id}</td><td>${scope}</td><td>$${i === 0 ? "2" : "4"}</td><td>$6</td></tr>`)).join("")}</table></section></section></main>`;
}
function parse(index: string, documents: Readonly<Record<string, string>>, market?: unknown[]) {
  const diagnostics: PricingReconciliationItem[] = [];
  const findings: string[] = [];
  const result = parseSource({
    provider,
    source,
    observedAt,
    body: JSON.stringify({
      index: { url: source.url, body: index },
      documents: Object.entries(documents).map(([name, body]) => ({ url: origin + name, body })),
      market,
    }),
    onPricingReconciliation: (item) => diagnostics.push(item),
    onContractFinding: (finding) => findings.push(...finding.diagnostics.map(({ path }) => path)),
  });
  return { result, diagnostics, findings };
}

it("reads ASR model bullets without admitting their language and dialect sublists", () => {
  const asr = configuration().manifest.sources.find(({ id }) => id === "dashscope-asr");
  if (asr === undefined) throw new Error("Missing DashScope ASR source");
  const { models } = parseSource({
    provider,
    source: asr,
    observedAt,
    body: `# Speech-to-text overview

## Models and languages <span id="asr_all02" />

<AccordionGroup>
  <Accordion title="Qwen-Audio-ASR-Streaming">
    - qwen-audio-4-asr-streaming: Supports 153 languages.

      - **Languages**: Chinese (including dialects), Japanese, English
      - **Dialects and regional languages**: Cantonese, Shanghainese, Southern Min

    - qwen-audio-3.1-asr-flash-streaming, qwen-audio-3.0-asr-flash-streaming: Chinese, English
  </Accordion>
  <Accordion title="Fun-ASR">
    - fun-asr-realtime: Chinese (Mandarin)
  </Accordion>
</AccordionGroup>`,
  });

  expect(models.map(({ model_id }) => model_id)).toEqual([
    "fun-asr-realtime",
    "qwen-audio-3.0-asr-flash-streaming",
    "qwen-audio-3.1-asr-flash-streaming",
    "qwen-audio-4-asr-streaming",
  ]);
  for (const model of models) {
    expect(model.tasks).toEqual(["transcription"]);
    expect(model.availability).toBeUndefined();
    expect(model.raw_type).toBeUndefined();
    expect(model.pricing_state).toBe("unknown");
  }
});

it("keeps exact audio duration and video type when the guide abbreviates seconds", () => {
  const { result, diagnostics } = parse(
    `<main><section><h3>China (Beijing)</h3>
    <table><tr><th>Model ID</th><th>Input unit price</th></tr>
    <tr><td>paraformer-v2</td><td>$0.000012/s</td></tr>
    <tr><td>fun-asr-mtl-realtime-2025-12-10</td><td>$0.000047/s</td></tr>
    <tr><td>paraformer-invalid</td><td>$1/session</td></tr></table>
    <table><tr><th>Model ID</th><th>Unit price</th></tr>
    <tr><td>wan2.2-s2v</td><td><p>Output video:</p><p>480P: $0.071677/s</p><p>720P: $0.129018/s</p></td></tr></table>
    <table><tr><th>Model ID</th><th>Output video type</th><th>Output video resolution</th><th>Output unit price</th></tr>
    <tr><td>wan2.6-i2v-flash</td><td>Video with audio audio=true</td><td>720P</td><td>$0.05/s</td></tr>
    <tr><td>wan2.6-i2v-flash</td><td>Video without audio</td><td>720P</td><td>$0.03/s</td></tr>
    <tr><td>wan2.6-i2v-flash</td><td>Video without audio audio=true</td><td>720P</td><td>$0.01/s</td></tr></table>
  </section></main>`,
    {},
  );
  const facts = (id: string) => result.models.find((m) => m.model_id === id)?.price_facts ?? [];
  for (const [id, price] of [
    ["paraformer-v2", "0.000012"],
    ["fun-asr-mtl-realtime-2025-12-10", "0.000047"],
  ] as const)
    expect(facts(id)).toMatchObject([
      { meter: "input_audio", price, unit: "second", conditions: { region: "China (Beijing)" } },
    ]);
  expect(facts("paraformer-invalid")).toEqual([]);
  expect(
    Object.fromEntries(facts("wan2.2-s2v").map((f) => [f.conditions.resolution, f.price])),
  ).toEqual({
    "480P": "0.071677",
    "720P": "0.129018",
  });
  expect(
    facts("wan2.6-i2v-flash").toSorted((a, b) => b.price.localeCompare(a.price)),
  ).toMatchObject([
    {
      meter: "video_generation",
      price: "0.05",
      unit: "second",
      conditions: { resolution: "720P", audio: true },
    },
    {
      meter: "video_generation",
      price: "0.03",
      unit: "second",
      conditions: { resolution: "720P", audio: false },
    },
  ]);
  expect(diagnostics.some((d) => d.reason_code === "pricing_unit_unsupported")).toBe(true);
});

const audioTokenUnits = ["USD/Per million tokens", "USD per million tokens"];
describe.each(audioTokenUnits)("DashScope audio understanding prices (%s)", (unit) => {
  const id = "qwen-audio-3.1-understanding";
  const inputHeader = `Input (${unit})`;
  const outputHeader = `Output (${unit})`;
  function regionTable(region: string, input: string, output: string) {
    const singapore = region === "Singapore";
    return `<section><h4>${region}</h4><table>
      <tr><th>Model ID</th><th>${inputHeader}</th><th>${outputHeader}</th>${singapore ? "<th>Free quota</th>" : ""}</tr>
      <tr><td><p>${id}</p></td><td><p>${input}</p></td><td><p>${output}</p></td>${singapore ? "<td>1 million tokens</td>" : ""}</tr>
    </table></section>`;
  }

  it("publishes the guide's USD audio input and text output tariffs in both regions", () => {
    const { result } = parse(
      `<main><h2>Audio Understanding</h2><h3>Qwen-Audio-Understanding</h3>
      <p>Input and output tokens are billed separately.</p>
      ${regionTable("Singapore", "0.9", "0.41")}
      ${regionTable("China (Beijing)", "0.848", "0.382")}</main>`,
      {},
    );
    const facts = result.models.find(({ model_id }) => model_id === id)?.price_facts;
    expect(facts).toHaveLength(4);
    const singapore = { region: "Singapore", deployment_scope: "International" };
    const beijing = { region: "China (Beijing)" };
    expect(facts).toEqual(
      expect.arrayContaining(
        [
          { meter: "input_audio", price: "0.9", raw_unit: inputHeader, conditions: singapore },
          { meter: "output_text", price: "0.41", raw_unit: outputHeader, conditions: singapore },
          { meter: "input_audio", price: "0.848", raw_unit: inputHeader, conditions: beijing },
          { meter: "output_text", price: "0.382", raw_unit: outputHeader, conditions: beijing },
        ].map((fact) =>
          expect.objectContaining({ ...fact, currency: "USD", unit: "million_tokens" }),
        ),
      ),
    );
    const partition = assembleParsedProviderPricing(
      provider.id,
      observedAt,
      [{ source, ...result }],
      result.models,
    );
    const rates = partition?.books.flatMap((book) =>
      book.offers.flatMap((offer) =>
        offer.terms.flatMap((term) => (term.kind === "rate" ? term.variants : [])),
      ),
    );
    expect(rates).toHaveLength(4);
  });

  it("does not turn missing amounts or the free quota into tariffs", () => {
    const { result } = parse(regionTable("Singapore", "", "-"), {});
    expect(result.models[0]?.price_facts).toEqual([]);
  });

  it("still rejects model tables with no recognized price columns", () => {
    const index = regionTable("Singapore", "", "-")
      .replace(inputHeader, "Input")
      .replace(outputHeader, "Output");
    expect(() => parse(index, {})).toThrow(/DashScope pricing price columns/);
  });
});

describe("DashScope Audio Live session rates", () => {
  const activeHeader = "Active rate (USD/second)";
  const standbyHeader = "Standby rate (USD/second)";
  const live = "qwen-audio-4-live";
  const legacy = "qwen-audio-3.1-live";
  function regionTable(region: string, rows: string[][], deployment = "") {
    return `<section><h4>${region}</h4>${deployment}<table>
      <tr><th>Model ID</th><th>${activeHeader}</th><th>${standbyHeader}</th><th>Free quota</th></tr>
      ${rows.map((row) => `<tr>${row.map((cell) => `<td>${cell}</td>`).join("")}</tr>`).join("")}
    </table></section>`;
  }

  it.each([
    [
      "Singapore",
      "ap-southeast-1",
      "international",
      "0.000650",
      "0.000325",
      "0.000710",
      "0.00065",
      "0.00071",
    ],
    [
      "China (Beijing)",
      "cn-beijing",
      "asia-pacific-china",
      "0.000424",
      "0.000212",
      "0.000471",
      "0.000424",
      "0.000471",
    ],
  ])(
    "preserves and reconciles the three USD session quotes for %s",
    (region, regionId, scope, active, standby, session, activePrice, sessionPrice) => {
      const singapore = region === "Singapore";
      const conditions = { region, ...(singapore ? { deployment_scope: "International" } : {}) };
      const index = regionTable(
        region,
        [
          [live, active, standby, singapore ? "36,000 seconds" : ""],
          [legacy, session, "Not applicable", singapore ? "36,000 seconds" : ""],
        ],
        singapore ? "<p>Deployment scope: International</p>" : "",
      );
      const marketCell = (type: string, priceName: string, price: string) => ({
        type,
        priceName,
        price,
        priceUnit: "Per second",
        timeBand: "standard",
      });
      const models = [
        {
          model: live,
          prices: [
            marketCell("audio_live_active", "Session Duration(Active)", activePrice),
            marketCell("audio_live_standby", "Session Duration(Standby)", standby),
          ],
        },
        {
          model: legacy,
          prices: [marketCell("content_duration", "Audio Duration ", sessionPrice)],
        },
      ].map((row) => ({
        ...row,
        scope: "PUBLIC",
        serviceSites: [scope],
        supports: { inference: true },
      }));
      const { result, diagnostics } = parse(index, {}, [{ region: regionId, scope, models }]);
      const fact = (price: string, raw_price: string, raw_unit: string, session_state?: string) =>
        expect.objectContaining({
          meter: "session_runtime",
          price,
          raw_price,
          raw_unit,
          currency: "USD",
          unit: "second",
          conditions: { ...conditions, ...(session_state === undefined ? {} : { session_state }) },
        });
      expect(result.models.find(({ model_id }) => model_id === live)?.price_facts).toEqual([
        fact(activePrice, active, activeHeader, "active"),
        fact(standby, standby, standbyHeader, "standby"),
      ]);
      expect(result.models.find(({ model_id }) => model_id === legacy)?.price_facts).toEqual([
        fact(sessionPrice, session, activeHeader),
      ]);
      expect(result.models.flatMap(({ raw_price_facts }) => raw_price_facts)).toEqual([]);
      expect(
        diagnostics.filter(
          ({ reason_code, disposition }) =>
            reason_code === "market_meter_owned_by_pricing_guide" && disposition === "excluded",
        ),
      ).toHaveLength(3);
      const partition = assembleParsedProviderPricing(
        provider.id,
        observedAt,
        [{ source, ...result }],
        result.models,
      );
      const variants =
        partition?.books.flatMap(({ offers }) =>
          offers.flatMap(({ terms }) =>
            terms.flatMap((term) =>
              term.kind === "rate" && term.meter.value === "session_runtime" ? term.variants : [],
            ),
          ),
        ) ?? [];
      expect(variants).toHaveLength(3);
      expect(
        variants.flatMap(({ observations }) =>
          observations.map(({ raw }) => [raw.amount, raw.unit]),
        ),
      ).toEqual(
        expect.arrayContaining([
          [active, activeHeader],
          [standby, standbyHeader],
          [session, activeHeader],
        ]),
      );
      expect(variants.every(({ charge_binding }) => charge_binding === undefined)).toBe(true);
    },
  );

  it("does not infer missing or contradictory live session rates", () => {
    const { result } = parse(
      regionTable("China (Beijing)", [
        [live, "", "-", "36,000 seconds"],
        [legacy, "", "0.000500"],
      ]) + regionTable("Singapore", [[live, "0.000650", "Not applicable"]]),
      {},
    );
    expect(result.models.flatMap(({ price_facts }) => price_facts)).toEqual([]);
    expect(result.models.flatMap(({ raw_price_facts }) => raw_price_facts)).toEqual(
      expect.arrayContaining([
        expect.objectContaining({
          reason: "unknown_applicability",
          raw: expect.objectContaining({ amount: "0.000500", unit: standbyHeader }),
        }),
        expect.objectContaining({
          reason: "unknown_applicability",
          raw: expect.objectContaining({ amount: "0.000650", unit: activeHeader }),
        }),
      ]),
    );
  });
});

describe("DashScope price annotations", () => {
  const fixture = new URL("./fixtures/dashscope/pricing-original-discount.html", import.meta.url);

  it.each(["retires on", "discontinued on"])(
    "binds the ID without treating a dated '%s' note as a price disposition",
    (note) => {
      const label = `decision-model-preview (<a href="/help/en/model-studio/product-announcements">${note} December 14, 2026</a>)`;
      const index = `<h2>Decision models</h2><h3>Singapore</h3><table>
      <tr><th>Model ID</th><th>Input unit price (per million tokens)</th><th>Free quota</th></tr>
      <tr><td><p>${label}</p></td><td colspan="2">Limited Time Free</td></tr>
    </table>`;
      const { result } = parse(index, {});
      expect(result.models).toContainEqual(
        expect.objectContaining({
          model_id: "decision-model-preview",
          status: "active",
          release_stage: "preview",
          pricing_state: "unknown",
          price_facts: [],
        }),
      );
      expect(result.models[0]?.retired_at).toBeUndefined();
      const discontinued = parse(index.replace("Limited Time Free", "Discontinued"), {});
      expect(discontinued.result.models[0]?.pricing_state).toBe("not_applicable");
      for (const invalid of [
        index.replace("December 14", "December 32"),
        index.replace(note, "available until"),
      ]) {
        expect(() => parse(invalid, {})).toThrow(/DashScope pricing model rows/);
      }
    },
  );

  it("keeps original and limited-time prices separate in each context tier", async () => {
    const { result, diagnostics } = parse(await readFile(fixture, "utf8"), {});
    const model = result.models.find(({ model_id }) => model_id === "qwen3.7-plus");
    const rates = model?.price_facts ?? [];
    expect(rates).toHaveLength(12);
    expect(
      rates
        .filter(({ meter }) => meter === "input_text")
        .map(({ price, conditions }) => [
          conditions.context_min_tokens,
          conditions.context_max_tokens,
          conditions.promotion,
          price,
        ]),
    ).toEqual(
      expect.arrayContaining([
        [1, 256000, false, "0.4"],
        [1, 256000, true, "0.32"],
        [256001, 1000000, false, "1.2"],
        [256001, 1000000, true, "0.96"],
      ]),
    );
    expect(
      rates
        .filter(({ meter }) => meter === "output_text")
        .map(({ price, conditions }) => [
          conditions.context_min_tokens,
          conditions.context_max_tokens,
          conditions.promotion,
          price,
        ]),
    ).toEqual(
      expect.arrayContaining([
        [1, 256000, false, "1.6"],
        [1, 256000, true, "1.28"],
        [256001, 1000000, false, "4.8"],
        [256001, 1000000, true, "3.84"],
      ]),
    );
    for (const { currency, unit, conditions } of rates) {
      expect([currency, unit, conditions.region, conditions.deployment_scope]).toEqual([
        "USD",
        "million_tokens",
        "Singapore",
        "International",
      ]);
      expect(conditions.effective_from).toBeUndefined();
      expect(conditions.effective_until).toBeUndefined();
    }
    expect(model?.raw_price_facts).toEqual([]);
    expect(
      diagnostics.some(({ reason_code }) => reason_code === "pricing_policy_unavailable"),
    ).toBe(false);
  });

  it("retains separate peak and off-peak reductions from the original price", async () => {
    const amounts = [
      ["0.4", "0.276", "0.1104", "0.2208", 1, 256000, "input_text"],
      ["1.6", "1.101", "0.4404", "0.8808", 1, 256000, "output_text"],
      ["1.2", "0.826", "0.3304", "0.6608", 256001, 1000000, "input_text"],
      ["4.8", "3.301", "1.3204", "2.6408", 256001, 1000000, "output_text"],
    ] as const;
    const section = (await readFile(fixture, "utf8")).trim().replace(/^<main>|<\/main>$/g, "");
    let virginia = section
      .replace("Singapore", "United States (Virginia)")
      .replace("International", "Global");
    let beijing = section
      .replace("Singapore", "China (Beijing)")
      .replace('<th rowspan="2">Service Deployment Scope</th>', "")
      .replace('<td rowspan="2">International</td>', "");
    for (const [previous, original] of amounts) {
      virginia = virginia.replaceAll(
        `Original$${previous}<strong> (20% off for a limited time)</strong>`,
        `Original$${original}<strong> (limited-time 60% off for off-peak usage) 20% off during peak hours</strong>`,
      );
      beijing = beijing.replaceAll(`Original$${previous}<`, `Original$${original}<`);
    }
    const { result, diagnostics } = parse(`<main>${virginia}${beijing}</main>`, {});
    const model = result.models.find(({ model_id }) => model_id === "qwen3.7-plus");
    const rates = model?.price_facts.filter(
      (rate) => rate.conditions.deployment_scope === "Global",
    );
    if (rates === undefined) throw new Error("Missing Qwen Plus rates");
    expect(rates).toHaveLength(18);
    for (const [, original, offPeak, peak, min, max, meter] of amounts) {
      const operations =
        meter === "input_text"
          ? [undefined]
          : ["non_thinking_mode", "thinking_mode_chain_of_thought_response_"];
      for (const operation of operations) {
        const scoped = rates.filter(
          (rate) =>
            rate.meter === meter &&
            rate.conditions.context_min_tokens === min &&
            rate.conditions.context_max_tokens === max &&
            (operation === undefined ||
              rate.covered_categories?.some(
                ({ dimension, value }) => dimension === "operation" && value === operation,
              )),
        );
        expect(scoped, `${meter}/${operation}/${min}-${max}`).toHaveLength(3);
        expect(
          scoped.map(({ price, conditions }) => [
            conditions.promotion,
            conditions.billing_period,
            price,
          ]),
        ).toEqual(
          expect.arrayContaining([
            [false, undefined, original],
            [true, "off_peak", offPeak],
            [true, "peak", peak],
          ]),
        );
      }
    }
    for (const { currency, unit, conditions } of rates) {
      expect([currency, unit, conditions.region, conditions.deployment_scope]).toEqual([
        "USD",
        "million_tokens",
        "US (Virginia)",
        "Global",
      ]);
      expect(conditions.effective_from).toBeUndefined();
      expect(conditions.effective_until).toBeUndefined();
    }
    expect(model?.raw_price_facts).toEqual([]);
    expect(
      diagnostics.some(({ reason_code }) => reason_code === "pricing_policy_unavailable"),
    ).toBe(false);

    const partition = assembleParsedProviderPricing(
      "dashscope",
      observedAt,
      [{ source, ...result }],
      result.models,
    );
    const terms = (partition?.books ?? [])
      .flatMap((book) => book.offers.flatMap((offer) => offer.terms))
      .filter((term) => term.kind === "rate")
      .filter((term) => term.meter.value === "input_text");
    expect(terms.flatMap((term) => term.raw_variants.map(({ reason }) => reason))).not.toContain(
      "conflicting_values",
    );
    const clauses = terms
      .flatMap((term) => term.variants.flatMap(({ applicability }) => applicability.any_of))
      .map(({ all_of }) =>
        all_of.flatMap((condition) =>
          condition.kind === "categorical"
            ? condition.values.map(({ value }) => [condition.dimension.value, value])
            : [],
        ),
      );
    for (const period of ["off_peak", "peak"]) {
      expect(clauses).toContainEqual(
        expect.arrayContaining([
          ["region", "US (Virginia)"],
          ["deployment_scope", "Global"],
          ["billing_period", period],
        ]),
      );
    }
  });

  it.each([
    "Original$0.4 (20% off for a limited time, new accounts only)",
    "Original$0.4 (limited-time 60% off for off-peak usage) 20% off during peak hours for new accounts",
    "Original$0.4 (limited-time 101% off for off-peak usage) 20% off during peak hours",
  ])("preserves %s as raw and keeps a missing quote unknown", async (quote) => {
    const index = (await readFile(fixture, "utf8"))
      .replace("Original$0.4<strong> (20% off for a limited time)</strong>", quote)
      .replace("Original$1.2<strong> (20% off for a limited time)</strong>", "--");
    const { result, diagnostics } = parse(index, {});
    const model = result.models.find(({ model_id }) => model_id === "qwen3.7-plus");
    expect(model?.price_facts.some(({ meter }) => meter === "input_text")).toBe(false);
    expect(model?.price_facts.filter(({ meter }) => meter === "output_text")).toHaveLength(8);
    expect(model?.raw_price_facts).toEqual([
      expect.objectContaining({
        reason: "unknown_applicability",
        raw: expect.objectContaining({ fragment: quote, amount: "0.4" }),
      }),
    ]);
    expect(diagnostics).toContainEqual(
      expect.objectContaining({ reason_code: "pricing_policy_unavailable" }),
    );
  });
});
describe("DashScope cache scope", () => {
  it("reads HTML returned from the Markdown URL and respects cache deployment scope", () => {
    const { result } = parse(prices(), {
      "context-cache.md": `<!DOCTYPE html><div class="icms-help-docs-content"><div class="icms-help-docs-content">
        <p>${cacheRules}</p><h2>Explicit cache</h2><h3>Supported models</h3>
        <section><h4>US (Virginia)</h4><blockquote><p>The following models are within the Global deployment scope.</p></blockquote>
        <ul><li>Qwen Plus: <code>qwen3.7-plus</code></li></ul></section>
        <h3>Quick start</h3><pre><code>\n# Not a Markdown heading\n</code></pre>
        <h2>Implicit cache</h2><h3>Supported models</h3>
        <section><h4>Singapore</h4><p>Qwen Plus: qwen3.7-plus</p></section>
      </div></div>`,
    });
    expect(
      result.models
        .find(({ model_id }) => model_id === "qwen3.7-plus")
        ?.price_facts.filter(
          ({ meter }) => meter === "cache_write_text" || meter === "cache_read_text",
        )
        .map(({ meter, price, conditions }) => [meter, price, conditions.deployment_scope]),
    ).toEqual(
      expect.arrayContaining([
        ["cache_read_text", "0.2", "Global"],
        ["cache_write_text", "2.5", "Global"],
      ]),
    );
    expect(
      result.models
        .flatMap(({ price_facts }) => price_facts)
        .some(
          ({ meter, conditions }) =>
            meter === "cache_write_text" && conditions.deployment_scope === "US",
        ),
    ).toBe(false);
  });
  it("uses numeric context bounds without a duplicate tier selector and preserves unknown labels", () => {
    for (const [header, tier] of [
      ["Number of input tokens per request", "0<Token≤128K"],
      ["Input tokens per request", "0<Token≤128K"],
      ["Input tokens per request", "Provider-defined tier"],
    ] as const) {
      const index = prices()
        .replace("<th>Deployment scope", `<th>${header}</th><th>Deployment scope`)
        .replaceAll(
          "<td>qwen3.7-plus</td>",
          `<td>qwen3.7-plus</td><td>${tier.replaceAll("<", "&lt;")}</td>`,
        );
      const { result } = parse(index, {});
      const rate = result.models[0]?.price_facts.find((fact) => fact.meter === "input_text");
      expect(rate).toBeDefined();
      if (tier === "0<Token≤128K") {
        expect(rate?.conditions.context_min_tokens).toBe(1);
        expect(rate?.conditions.context_max_tokens).toBe(128000);
        expect(rate?.conditions.context_tier).toBeUndefined();
      } else {
        expect(rate?.conditions.context_tier).toBe(tier);
        expect(rate?.conditions.context_min_tokens).toBeUndefined();
        expect(rate?.conditions.context_max_tokens).toBeUndefined();
      }
    }
  });
  const scopedGuide = (id: string) => `${cacheRules}
## Explicit cache
### Supported models
## US (Virginia)
Models: ${id}
### How to use`;
  it("preserves the inference operation alongside the cache mode", () => {
    const index = prices()
      .replace("<th>Input price", "<th>Mode</th><th>Input price")
      .replaceAll("<td>$2</td>", "<td>Thinking mode</td><td>$2</td>")
      .replaceAll("<td>$4</td>", "<td>Thinking mode</td><td>$4</td>");
    const { result } = parse(index, { "context-cache.md": scopedGuide("qwen3.7-plus") });
    expect(result.models[0]?.price_facts).toContainEqual(
      expect.objectContaining({
        meter: "cache_write_text",
        conditions: expect.objectContaining({ operation: "thinking_mode", cache_mode: "explicit" }),
      }),
    );
  });
  it("retains an explicitly unpublished cache-read fee as raw evidence", () => {
    const { result } = parse(prices(["qwen3.8-max"]), {
      "context-cache.md":
        scopedGuide("qwen3.8-max") +
        "\nThe explicit cache hit price for qwen3.8-max is not 10% of the standard input token price. For specific pricing, see the Model Studio console.",
    });
    const model = result.models.find((m) => m.model_id === "qwen3.8-max");
    expect(model?.raw_price_facts).toContainEqual(
      expect.objectContaining({
        impact: "base_price",
        reason: "unknown_amount",
        conditions: expect.objectContaining({ cache_mode: "explicit" }),
        raw: expect.objectContaining({
          meter: "cache_read_text",
          fragment: expect.stringContaining("not 10%"),
        }),
      }),
    );
    expect(model?.price_facts.some((f) => f.meter === "cache_write_text")).toBe(true);
    expect(model?.price_facts.some((f) => f.meter === "cache_read_text")).toBe(false);
  });
  it("uses a matching public cache tariff before the guide's generic multiplier", () => {
    const index = prices(["qwen3.8-max"])
      .replace("</tr>", "<th>Cache-hit input price (per million tokens)</th></tr>")
      .replaceAll("<td>$6</td></tr>", "<td>$6</td><td>$0.03</td></tr>");
    const { result } = parse(index, {
      "context-cache.md":
        scopedGuide("qwen3.8-max") +
        "\nThe explicit cache hit price for qwen3.8-max is not 10% of the standard input token price.",
    });
    const model = result.models.find((m) => m.model_id === "qwen3.8-max");
    expect(model?.raw_price_facts.filter((f) => f.term_key === "unpublished_cache_read")).toEqual(
      [],
    );
    expect(
      model?.price_facts
        .filter((f) => f.meter === "cache_read_text")
        .every((f) => f.price === "0.03" && !f.derived),
    ).toBe(true);
  });
  it("keeps contradictory quotes for canonical conflict resolution", () => {
    const index = prices().replace(
      "</table>",
      "<tr><td>qwen3.7-plus</td><td>Global</td><td>$3</td><td>$6</td></tr></table>",
    );
    const { result, diagnostics } = parse(index, {});
    expect(
      result.models[0]?.price_facts
        .filter((f) => f.meter === "input_text" && f.conditions.deployment_scope === "Global")
        .map((f) => f.price)
        .sort(),
    ).toEqual(["2", "3"]);
    expect(diagnostics).toContainEqual(
      expect.objectContaining({ reason_code: "pricing_claim_conflict" }),
    );
    const partition = assembleParsedProviderPricing(
      "dashscope",
      observedAt,
      [{ source, ...result }],
      result.models,
    );
    const term = partition?.books[0]?.offers[0]?.terms.find(
      (t) => t.kind === "rate" && t.meter.namespace === "kmodels" && t.meter.value === "input_text",
    );
    if (term?.kind !== "rate") throw new Error("Missing input rate");
    expect(term.raw_variants).toContainEqual(
      expect.objectContaining({ reason: "conflicting_values" }),
    );
    expect(term.variants).toContainEqual(
      expect.objectContaining({
        price: expect.objectContaining({ value: { numerator: "1", denominator: "250000" } }),
      }),
    );
  });
  it("reads anchored regional tabs and keeps deployment eligibility separate", () => {
    const { result, diagnostics } = parse(prices(), {
      "context-cache.md": `${cacheRules}
## Explicit cache <span id="explicit" />
### Supported models <span id="models" />
<Tabs>
  <Tab title="US (Virginia)">
    - <strong>Global scope:</strong>
      Qwen Max: qwen3.8-max
    - <strong>US scope:</strong>
      Qwen Plus: qwen3.7-plus
  </Tab>
</Tabs>
### How to use <span id="use" />
## Implicit cache <span id="implicit" />
### Supported models <span id="models-implicit" />
<Tabs>
  <Tab title="US (Virginia)">
    - <strong>Global service deployment scope:</strong>
      Qwen Plus: qwen3.7-plus
  </Tab>
</Tabs>
### How to use`,
    });
    const rates = result.models.find((m) => m.model_id === "qwen3.7-plus")?.price_facts ?? [];
    expect(rates).toContainEqual(
      expect.objectContaining({
        meter: "cache_write_text",
        price: "5",
        conditions: expect.objectContaining({
          region: "US (Virginia)",
          deployment_scope: "US",
          cache_mode: "explicit",
        }),
      }),
    );
    expect(rates).toContainEqual(
      expect.objectContaining({
        meter: "cache_read_text",
        price: "0.4",
        conditions: expect.objectContaining({
          deployment_scope: "Global",
          cache_mode: "implicit",
        }),
      }),
    );
    expect(
      rates.some(
        (f) => f.meter === "cache_write_text" && f.conditions.deployment_scope === "Global",
      ),
    ).toBe(false);
    expect(
      rates.some(
        (f) =>
          f.meter === "cache_read_text" &&
          f.conditions.deployment_scope === "US" &&
          f.conditions.cache_mode === "implicit",
      ),
    ).toBe(false);
    expect(diagnostics.filter((d) => d.reason_code === "cache_model_scope_drift")).toEqual([]);
  });
  it("does not borrow the next cache mode's supported-model list", () => {
    const { result } = parse(prices(), {
      "context-cache.md": `${cacheRules}
## Explicit cache
No reviewed model list.
## Implicit cache
### Supported models
## US (Virginia)
Models: qwen3.7-plus
### How to use`,
    });
    const rates = result.models.find((m) => m.model_id === "qwen3.7-plus")?.price_facts ?? [];
    expect(rates.some((f) => f.meter === "cache_write_text")).toBe(false);
    expect(
      rates.some((f) => f.meter === "cache_read_text" && f.conditions.cache_mode === "implicit"),
    ).toBe(true);
  });
  it("withholds unreadable deployment scopes while keeping a readable sibling", () => {
    const { result, diagnostics } = parse(prices(), {
      "context-cache.md": `${cacheRules}
## Explicit cache
### Supported models
<Tabs>
  <Tab title="US (Virginia)">
    - <strong>Unreviewed scope:</strong>
      Models: qwen3.7-plus
    - <strong>Global scope:</strong>
      Models: qwen3.7-plus
  </Tab>
</Tabs>
### How to use`,
    });
    const rates = result.models.find((m) => m.model_id === "qwen3.7-plus")?.price_facts ?? [];
    expect(rates).toContainEqual(
      expect.objectContaining({
        meter: "cache_write_text",
        conditions: expect.objectContaining({ deployment_scope: "Global" }),
      }),
    );
    expect(
      rates.some((f) => f.meter === "cache_write_text" && f.conditions.deployment_scope === "US"),
    ).toBe(false);
    expect(diagnostics).toContainEqual(
      expect.objectContaining({ reason_code: "cache_model_scope_drift" }),
    );
  });
});
const reportedAudio: SourcePricingInputFact = {
  key: "native.input_audio_tokens",
  source_ref: source.id,
  channel: "response",
  locator: { kind: "json_pointer", value: "/usage/audio_tokens" },
  availability: "terminal_only",
};
function target(realtime = false, dual = false): ParsedProviderModel {
  return {
    ...baseModel({
      providerId: "dashscope",
      id: "protocol-test",
      name: "Protocol Test",
      sourceId: source.id,
      observedAt,
    }),
    tasks: ["speech_to_speech"],
    delivery_modes: realtime ? ["realtime"] : undefined,
    api_endpoints: dual
      ? [
          {
            name: "Multimodal Generation",
            path: "/api/v1/services/aigc/multimodal-generation/generation",
          },
        ]
      : undefined,
    price_facts: [
      publishedRate("input_audio", "3", "million_tokens", source.id, "Audio tariff", {
        modality: "audio",
      }),
    ],
  };
}
describe("DashScope Realtime audio pricing", () => {
  it("keeps Qwen-Audio and Qwen3.8 Omni Realtime text-only and audio-output charges separate", async () => {
    const body = await readFile(
      new URL("./fixtures/dashscope/market-realtime-audio.json", import.meta.url),
      "utf8",
    );
    const bundle: unknown = JSON.parse(body);
    const { models } = parseDashscopeMarket({ provider, source, observedAt, body }, bundle);
    const scope = { region: "Singapore", deployment_scope: "International" };
    for (const id of ["qwen-audio-3.0-realtime-flash", "qwen3.8-omni-flash-realtime"]) {
      const model = models.find(({ model_id }) => model_id === id);
      expect(model?.price_facts).toMatchObject([
        {
          meter: "output_text",
          price: "0.7",
          currency: "USD",
          unit: "million_tokens",
          conditions: { ...scope, audio: false },
        },
        {
          meter: "output_audio",
          price: "1.87",
          currency: "USD",
          unit: "million_tokens",
          conditions: { ...scope, audio: true },
        },
      ]);
      expect(model?.raw_price_facts).toEqual([]);
    }
  });
});

describe("DashScope usage contracts", () => {
  it("distinguishes an unavailable TTS reference from missing fields in a fetched reference", async () => {
    const pricing = await readFile(
      new URL("./fixtures/dashscope/pricing.html", import.meta.url),
      "utf8",
    );
    const tts = "qwen-tts-api.md";
    const ttsInputs = (body: string) => `## Response parameters

\`\`\`json
{"usage":{${body}}}
\`\`\`

Tokens consumed by the input text and tokens consumed by the output audio are reported separately.`;
    const unavailable = parse(pricing, {});
    const partial = parse(pricing, { [tts]: ttsInputs('"characters": 42') });
    const complete = parse(pricing, {
      [tts]: ttsInputs('"characters": 42, "input_tokens": 12, "output_tokens": 16'),
    });
    expect(unavailable.findings).not.toContainEqual(expect.stringContaining("/qwen-tts-api/"));
    expect(unavailable.diagnostics).not.toContainEqual(
      expect.objectContaining({ reason_code: "pricing_input_contract_partial" }),
    );
    expect(unavailable.diagnostics).toContainEqual(
      expect.objectContaining({
        disposition: "unbound",
        reason_code: "pricing_input_document_unavailable",
      }),
    );
    expect(partial.findings.filter((path) => path.includes("/qwen-tts-api/"))).toEqual([
      "/documents/help/en/model-studio/qwen-tts-api/tts.input_text_tokens",
      "/documents/help/en/model-studio/qwen-tts-api/tts.output_audio_tokens",
    ]);
    expect(partial.diagnostics).toContainEqual(
      expect.objectContaining({
        reason_code: "pricing_input_contract_partial",
        sample: "1/3 DashScope pricing inputs in captured guides",
      }),
    );
    expect(complete.findings).not.toContainEqual(expect.stringContaining("/qwen-tts-api/"));
    expect(complete.diagnostics).not.toContainEqual(
      expect.objectContaining({ reason_code: "pricing_input_contract_partial" }),
    );

    const locator = { kind: "json_pointer", value: "/usage/characters" };
    expect(unavailable.result.pricing_inputs).toEqual([]);
    expect(partial.result.pricing_inputs).toEqual([
      expect.objectContaining({ key: "tts.input_characters", locator }),
    ]);
    expect(complete.result.pricing_inputs?.map(({ key }) => key)).toEqual([
      "tts.input_characters",
      "tts.input_text_tokens",
      "tts.output_audio_tokens",
    ]);
    for (const { result } of [unavailable, partial, complete]) {
      expect(
        result.models.find(({ model_id }) => model_id === "qwen3-tts-flash")?.price_facts,
      ).toContainEqual(
        expect.objectContaining({
          meter: "input_text",
          unit: "million_characters",
          price: "11.4682",
        }),
      );
    }
  });

  it("reads owned HTML properties, terminal stream options and alternative cache locators", async () => {
    const documents = await Promise.all(
      [
        ["qwen-api-via-openai-chat-completions", "chat-properties.html"],
        ["qwen-api-via-dashscope", "native-properties.html"],
      ].map(async ([path, name]) => ({
        url: origin + path,
        body: await readFile(new URL(`./fixtures/dashscope/${name}`, import.meta.url), "utf8"),
      })),
    );
    const missing: string[] = [];
    const inputs = extractDashscopePricingInputs(documents, source.id, (finding) => {
      missing.push(...finding.diagnostics.map(({ path }) => path));
    });
    for (const protocol of ["chat", "native"]) {
      for (const stream of ["", "stream."]) {
        const key = `${protocol}.${stream}cache_creation_input_tokens`;
        expect(inputs).toContainEqual(
          expect.objectContaining({
            key,
            locator: {
              kind: "json_pointer",
              value: "/usage/prompt_tokens_details/cache_creation_input_tokens",
            },
          }),
        );
        expect(missing.some((path) => path.endsWith(`/${key}`))).toBe(false);
      }
    }
    expect(inputs).toContainEqual(
      expect.objectContaining({
        key: "native.input_image_tokens",
        locator: { kind: "json_pointer", value: "/usage/input_tokens_details/image_tokens" },
      }),
    );
    expect(inputs.some(({ locator }) => locator.value === "/usage/image_tokens")).toBe(false);
    for (const key of ["chat.output_audio_tokens", "chat.stream.output_audio_tokens"]) {
      expect(inputs).toContainEqual(
        expect.objectContaining({
          key,
          locator: { kind: "json_pointer", value: "/usage/completion_tokens_details/audio_tokens" },
        }),
      );
    }
  });
  it("binds native optional usage details to both formats only with the shared response contract", async () => {
    const body = await readFile(
      new URL("./fixtures/dashscope/native-optional-usage.html", import.meta.url),
      "utf8",
    );
    const readAudio = (markup: string) =>
      extractDashscopePricingInputs(
        [{ url: origin + "qwen-api-via-dashscope", body: markup }],
        source.id,
      ).filter(({ key }) => key.endsWith(".output_audio_tokens"));
    const locator = { kind: "json_pointer", value: "/usage/output_tokens_details/audio_tokens" };
    const response = expect.objectContaining({ key: "native.output_audio_tokens", locator });
    expect(readAudio(body)).toEqual([
      response,
      expect.objectContaining({
        key: "native.stream.output_audio_tokens",
        channel: "stream_event",
        locator,
      }),
    ]);
    expect(
      readAudio(body.replace(" (streaming and non-streaming output formats are the same)", "")),
    ).toEqual([response]);
    expect(
      readAudio(
        body.replace("audio_tokens</strong> <code>integer", "audio_tokens</strong> <code>string"),
      ),
    ).toEqual([]);
  });
  it.each([
    ["request tree", (body: string) => body.replace("Chat response object", "Request body")],
    ["wrong parent", (body: string) => body.replace("prompt_tokens_details", "request_options")],
    [
      "wrong leaf type",
      (body: string) =>
        body.replace("cached_tokens</strong><code>integer", "cached_tokens</strong><code>string"),
    ],
    [
      "duplicate leaf",
      (body: string) =>
        body.replace(
          "<p><strong>cached_tokens</strong><code>integer</code></p>",
          "<p><strong>cached_tokens</strong><code>integer</code></p>".repeat(2),
        ),
    ],
    [
      "unowned accordion",
      (body: string) =>
        body.replace(
          "<p><strong>prompt_tokens_details",
          "<h3>Unrelated properties</h3><p><strong>prompt_tokens_details",
        ),
    ],
  ])("does not borrow an HTML field from %s", async (_name, mutate) => {
    const body = await readFile(
      new URL("./fixtures/dashscope/chat-properties.html", import.meta.url),
      "utf8",
    );
    const inputs = extractDashscopePricingInputs(
      [{ url: origin + "qwen-api-via-openai-chat-completions", body: mutate(body) }],
      source.id,
    );
    expect(inputs.some(({ key }) => key === "chat.cached_input_tokens")).toBe(false);
  });
  it("reads MDX billing properties only inside the response_api discriminator", () => {
    const body = `## Response object <span id="response" />
<strong>usage</strong> \`object\`
<Accordion title="Properties">
<strong>input_tokens_details</strong> \`object\`
<Accordion title="Properties">
<strong>cached_tokens</strong> \`integer\`
</Accordion>
<strong>x_details</strong> \`array\`
<Accordion title="Properties">
<strong>x_billing_type</strong> \`string\`
The value is fixed to response_api.
<strong>input_tokens_details</strong> \`object\` (optional)
<Accordion title="Properties">
<strong>image_tokens</strong> \`integer\`
</Accordion>
<strong>prompt_tokens_details</strong> \`object\`
<Accordion title="Properties">
<strong>cached_tokens</strong> \`integer\`
<strong>cache_creation_input_tokens</strong> \`integer\`
</Accordion>
</Accordion>
</Accordion>

## Streaming response
In the \`response.completed\` event, the response contains complete usage and has the same structure as the non-streaming Response object.`;
    const extract = (value: string) =>
      extractDashscopePricingInputs(
        [{ url: origin + "qwen-api-via-openai-responses.md", body: value }],
        source.id,
      );
    const inputs = extract(body);
    expect(inputs.some(({ key }) => key === "responses.detail.input_image_tokens")).toBe(true);
    expect(inputs.filter(({ key }) => key.endsWith(".session_cached_input_tokens"))).toEqual([
      {
        key: "responses.session_cached_input_tokens",
        channel: "response",
        availability: "terminal_only",
        source_ref: source.id,
        locator: {
          kind: "provider_field",
          value:
            "Response.usage.x_details[x_billing_type=response_api].prompt_tokens_details.cached_tokens",
        },
      },
      {
        key: "responses.stream.session_cached_input_tokens",
        channel: "stream_event",
        availability: "terminal_only",
        source_ref: source.id,
        locator: {
          kind: "provider_field",
          value:
            "response.completed.response.usage.x_details[x_billing_type=response_api].prompt_tokens_details.cached_tokens",
        },
      },
    ]);
    const wrongType = extract(
      body.replace(
        "<strong>cached_tokens</strong> `integer`\n<strong>cache_creation_input_tokens",
        "<strong>cached_tokens</strong> `string`\n<strong>cache_creation_input_tokens",
      ),
    );
    expect(wrongType.some(({ key }) => key === "responses.cached_input_tokens")).toBe(true);
    expect(wrongType.some(({ key }) => key.endsWith(".session_cached_input_tokens"))).toBe(false);
    const wrongDiscriminator = extract(body.replace("fixed to response_api", "fixed to tool_api"));
    expect(wrongDiscriminator.map(({ key }) => key)).toEqual([
      "responses.cached_input_tokens",
      "responses.stream.cached_input_tokens",
    ]);
    expect(inputs).toContainEqual(
      expect.objectContaining({
        key: "responses.session_cache_creation_input_tokens",
        locator: {
          kind: "provider_field",
          value:
            "Response.usage.x_details[x_billing_type=response_api].prompt_tokens_details.cache_creation_input_tokens",
        },
      }),
    );
    expect(
      inputs.some(
        ({ locator }) =>
          locator.value === "/usage/prompt_tokens_details/cache_creation_input_tokens",
      ),
    ).toBe(false);
  });
  it("keeps response selectors separate from numeric counters and request size", () => {
    const inputs = extractDashscopePricingInputs(
      [
        {
          url: origin + "text-to-video-api-reference.md",
          body: '```json\n{"usage":{"size":"1280*720","duration":0.5}}\n```',
        },
        {
          url: origin + "qwen-image-api.md",
          body: '```json\n{"parameters":{"size":"1280*720"},"usage":{"width":1280,"height":720,"image_count":1}}\n```',
        },
      ],
      source.id,
    );
    expect(inputs).toContainEqual(
      expect.objectContaining({
        key: "video.effective_size",
        locator: { kind: "json_pointer", value: "/usage/size" },
      }),
    );
    expect(inputs).toContainEqual(
      expect.objectContaining({
        key: "video.billable_seconds",
        locator: { kind: "json_pointer", value: "/usage/duration" },
      }),
    );
    expect(inputs.some(({ key }) => key === "image.effective_size")).toBe(false);
    expect(inputs).toContainEqual(expect.objectContaining({ key: "image.width" }));
  });
  it.each([
    [
      '{"usage":{"duration":10,"input_video_duration":0,"output_video_duration":10,"video_count":1,"ratio":"16:9","SR":720}}',
      "effective_resolution",
      "/usage/SR",
    ],
    ['{"usage":{"size":"1280*720","duration":0.5}}', "effective_size", "/usage/size"],
    ['{"parameters":{"size":"1280*720"},"usage":{"duration":0.5}}', undefined, undefined],
  ])("checks effective video resolution coverage for %s", (sample, key, value) => {
    const missing: string[] = [];
    const inputs = extractDashscopePricingInputs(
      [
        {
          url: origin + "text-to-video-api-reference.md",
          body: "```json\n" + sample + "\n```",
        },
      ],
      source.id,
      (finding) => missing.push(...finding.diagnostics.map(({ path }) => path)),
    );
    expect(inputs.filter(({ key }) => key.startsWith("video.effective_"))).toEqual(
      key === undefined
        ? []
        : [
            expect.objectContaining({
              key: `video.${key}`,
              locator: { kind: "json_pointer", value },
            }),
          ],
    );
    expect(missing.filter((path) => path.includes("/video.effective_"))).toHaveLength(
      key === undefined ? 2 : 0,
    );
  });
  it.each([
    [
      "terminal SSE",
      'data:{"type":"response.completed","response":{"output":[...],"usage":{"x_tools":{"web_search_image":{"count":1}}}}}',
      true,
    ],
    [
      "nonterminal SSE",
      'data:{"type":"response.in_progress","response":{"output":[],"usage":{"x_tools":{"web_search_image":{"count":1}}}}}',
      false,
    ],
    [
      "malformed usage",
      'data:{"type":"response.completed","response":{"output":[],"usage":{"x_tools":{"web_search_image":{"count":1}},"unknown":[...]}}}',
      false,
    ],
    [
      "duplicate usage",
      'data:{"type":"response.completed","response":{"output":[],"usage":{"x_tools":{"web_search_image":{"count":1}},"x_tools":{}}}}',
      false,
    ],
  ])("checks %s before binding hosted-tool counters", (_name, example, expected) => {
    for (const body of [
      "```json Image search\n" + example + "\n```",
      `<div class="icms-help-docs-content"><pre class="codeblock language-json"><code>${example.replaceAll('"', "&quot;")}</code></pre></div>`,
    ]) {
      const inputs = extractDashscopePricingInputs(
        [
          {
            url: origin + "qwen-api-via-openai-responses.md",
            body,
          },
        ],
        source.id,
      );
      expect(inputs.some(({ key }) => key === "responses.stream.web_search_image_count")).toBe(
        expected,
      );
    }
  });
  it("keeps successful Batch and ASR usage under their actual response envelopes", () => {
    const inputs = extractDashscopePricingInputs(
      [
        {
          url: origin + "batch-interfaces-compatible-with-openai.md",
          body: '```json\n{"response":{"status_code":200,"body":{"usage":{"prompt_tokens":10,"completion_tokens":4,"total_tokens":14}}}}\n```',
        },
        {
          url: origin + "fun-asr-server-events.md",
          body: '```json\n{"header":{"event":"result-generated"},"payload":{"output":{"sentence":{"sentence_end":true}},"usage":{"duration":3}}}\n```',
        },
      ],
      source.id,
    );
    expect(inputs.filter(({ key }) => key.startsWith("batch."))).toEqual(
      expect.arrayContaining([
        expect.objectContaining({
          key: "batch.chat.input_tokens",
          locator: { kind: "json_pointer", value: "/response/body/usage/prompt_tokens" },
        }),
        expect.objectContaining({
          key: "batch.chat.output_tokens",
          locator: { kind: "json_pointer", value: "/response/body/usage/completion_tokens" },
        }),
      ]),
    );
    expect(inputs).toContainEqual(
      expect.objectContaining({
        key: "asr.stream.processed_audio_seconds",
        locator: { kind: "json_pointer", value: "/payload/usage/duration" },
      }),
    );
  });
  it.each([
    [
      "failed Batch item",
      "batch-interfaces-compatible-with-openai.md",
      '{"response":{"status_code":400,"body":{"usage":{"prompt_tokens":10}}}}',
      "batch.chat.input_tokens",
    ],
    [
      "interim ASR result",
      "fun-asr-server-events.md",
      '{"header":{"event":"result-generated"},"payload":{"output":{"sentence":{"sentence_end":false}},"usage":{"duration":3}}}',
      "asr.stream.processed_audio_seconds",
    ],
  ])("does not bind usage from a %s", (_name, path, example, key) => {
    const inputs = extractDashscopePricingInputs(
      [{ url: origin + path, body: "```json\n" + example + "\n```" }],
      source.id,
    );
    expect(inputs.some((input) => input.key === key)).toBe(false);
  });
  it("reads nested usage examples and the documented terminal include_usage option", () => {
    const body =
      '## Response\n```json\n{"usage":{"prompt_tokens":10,"prompt_tokens_details":{"cached_tokens":4,"text_tokens":10}}}\n```\n```python\nstream_options={"include_usage": True}\n```';
    const inputs = extractDashscopePricingInputs(
      [{ url: origin + "qwen-api-via-openai-chat-completions.md", body }],
      source.id,
    );
    expect(inputs).toContainEqual(
      expect.objectContaining({
        key: "chat.cached_input_tokens",
        locator: { kind: "json_pointer", value: "/usage/prompt_tokens_details/cached_tokens" },
      }),
    );
    expect(inputs).toContainEqual(
      expect.objectContaining({ key: "chat.stream.cached_input_tokens" }),
    );
  });
  it("does not take usage fields from an unrelated example object", () => {
    const body =
      '## Response\n```json\n{"request":{"prompt_tokens_details":{"cached_tokens":4}}}\n```';
    const inputs = extractDashscopePricingInputs(
      [{ url: origin + "qwen-api-via-openai-chat-completions.md", body }],
      source.id,
    );
    expect(inputs.some((f) => f.key === "chat.cached_input_tokens")).toBe(false);
  });
  it.each([
    { name: "Realtime only", realtime: true, dual: false, expected: false },
    { name: "ordinary speech-to-speech capability", realtime: false, dual: false, expected: true },
    { name: "documented dual route", realtime: true, dual: true, expected: true },
  ])("scopes ordinary usage fields for $name", ({ realtime, dual, expected }) => {
    const model = target(realtime, dual);
    const partition = assembleParsedProviderPricing(
      "dashscope",
      observedAt,
      [{ source, models: [model], pricing_inputs: [reportedAudio] }],
      [model],
    );
    const term = partition?.books[0]?.offers[0]?.terms.find((t) => t.kind === "rate");
    if (term?.kind !== "rate") throw new Error("Missing audio rate");
    expect(
      (
        term.variants[0]?.charge_binding?.quantity_methods?.flatMap((m) => m.input_sources ?? []) ??
        []
      ).length > 0,
    ).toBe(expected);
  });
  it("does not make optional fine-grained token fields absent-as-zero", async () => {
    const documents = await Promise.all(
      [
        ["qwen-api-via-openai-chat-completions.md", "chat.html"],
        ["qwen-api-via-dashscope.md", "usage.html"],
        ["qwen-api-via-openai-responses.md", "responses.html"],
      ].map(async ([path, name]) => ({
        url: origin + path,
        body: await readFile(new URL(`./fixtures/dashscope/${name}`, import.meta.url), "utf8"),
      })),
    );
    const inputs = extractDashscopePricingInputs(documents, source.id);
    const details = inputs.filter((f) =>
      [
        "chat.input_text_tokens",
        "native.input_text_tokens",
        "responses.detail.input_text_tokens",
      ].includes(f.key),
    );
    expect(details).toHaveLength(3);
    expect(details.every((f) => f.absent_value === undefined)).toBe(true);
  });
  it("does not turn a reported web-search intent count into successful billable retrievals", () => {
    const model = target();
    const fact: SourceCommercialPricingFact = {
      source_ref: source.id,
      book_key: "service:web-search",
      book_name: "Web search",
      resource_kind: "service",
      resource_key: "web-search",
      model_refs: [model.uid],
      offer_key: "built-in:singapore",
      offer_name: "Web search",
      billing_mode: "usage",
      pricing_state: "numeric",
      price_facts: [
        publishedRate(
          "web_search",
          "10",
          "thousand_events",
          source.id,
          "USD per 1,000 successful searches",
        ),
      ],
      raw_price_facts: [],
    };
    const inputs: SourcePricingInputFact[] = [
      {
        ...reportedAudio,
        key: "native.web_search_count",
        locator: { kind: "json_pointer", value: "/usage/plugins/search/count" },
      },
    ];
    const partition = assembleParsedProviderPricing(
      "dashscope",
      observedAt,
      [{ source, models: [model], pricing_inputs: inputs, commercial_facts: [fact] }],
      [model],
    );
    const term = partition?.books
      .find((b) => b.book_key === "service:web-search")
      ?.offers[0]?.terms.find((t) => t.kind === "rate");
    if (term?.kind !== "rate") throw new Error("Missing web-search rate");
    expect(term.variants[0]?.charge_binding).toMatchObject({
      signal: { namespace: "kmodels", value: "successful_web_searches" },
    });
    expect(term.variants[0]?.charge_binding?.quantity_methods).toBeUndefined();
  });
});
describe("DashScope native tool tariffs", () => {
  it("uses video columns to retain audio and mode price selection under a family heading", () => {
    const index = `<main><h2>Wan</h2><section><h3>Singapore</h3><table>
      <tr><th>Model ID</th><th>Output video type</th><th>Output video resolution</th><th>Output price</th></tr>
      <tr><td>wan2.6-i2v-flash</td><td>Audio video audio=true</td><td>720P</td><td>$0.05/second</td></tr>
      <tr><td>wan2.6-i2v-flash</td><td>Silent video audio=false</td><td>720P</td><td>$0.025/second</td></tr></table>
      <table><tr><th>Model ID</th><th>Service Deployment Scope</th><th>Output video mode</th><th>Output unit price</th></tr>
      <tr><td>wan2.2-animate-mix</td><td>International</td><td>Standard mode wan-std</td><td>$0.18/second</td></tr>
      <tr><td>wan2.2-animate-mix</td><td>International</td><td>Professional mode<code>wan-pro</code></td><td>$0.26/s</td></tr>
      <tr><td>wan2.2-animate-move</td><td></td><td>Professional mode wan-std</td><td>$0.12/s</td></tr></table></section></main>`;
    const diagnostics: PricingReconciliationItem[] = [];
    const result = parseSource({
      provider,
      source,
      observedAt,
      onPricingReconciliation: (item) => diagnostics.push(item),
      body: JSON.stringify({
        index: { url: source.url, body: index },
        documents: [],
        market: [
          {
            region: "ap-southeast-1",
            scope: "international",
            models: [
              {
                model: "wan2.2-animate-mix",
                scope: "PUBLIC",
                serviceSites: ["international"],
                supports: { inference: true },
                prices: [
                  {
                    type: "video_ratio",
                    priceName: "Standard",
                    price: "0.18",
                    priceUnit: "Per second",
                  },
                  {
                    type: "video_ratio_pro",
                    priceName: "Professional",
                    price: "0.26",
                    priceUnit: "Per second",
                  },
                ],
              },
            ],
          },
        ],
      }),
    });
    const video = result.models.find((m) => m.model_id === "wan2.6-i2v-flash");
    expect(video?.tasks).toContain("video_generation");
    expect(video?.price_facts).toEqual(
      expect.arrayContaining([
        expect.objectContaining({
          meter: "video_generation",
          price: "0.05",
          conditions: expect.objectContaining({ audio: true }),
        }),
        expect.objectContaining({
          meter: "video_generation",
          price: "0.025",
          conditions: expect.objectContaining({ audio: false }),
        }),
      ]),
    );
    const mix = result.models.find((m) => m.model_id === "wan2.2-animate-mix");
    expect(mix?.raw_price_facts).toEqual([]);
    expect(mix?.price_facts.map((f) => [f.conditions.quality, f.price]).sort()).toEqual([
      ["pro", "0.26"],
      ["std", "0.18"],
    ]);
    expect(
      result.models.find((m) => m.model_id === "wan2.2-animate-move")?.price_facts[0]?.conditions,
    ).toEqual({ region: "Singapore", operation: "professional_mode_wan_std" });
    expect(
      diagnostics
        .filter((d) => d.reason_code === "public_price_label_unsupported")
        .map((d) => d.sample),
    ).toEqual(["wan2.2-animate-move:Professional mode wan-std"]);
    expect(diagnostics.some((d) => d.reason_code === "pricing_claim_conflict")).toBe(false);
  });
  it("keeps input and output image tariffs separate without relying on a family heading", () => {
    const index =
      "<main><h2>Qwen-Image</h2><h3>Singapore</h3><table><tr><th>Model ID</th><th>Input unit price</th><th>Output unit price</th></tr><tr><td>qwen-image-3.0-pro</td><td>$0.003/image</td><td>$0.075/image</td></tr></table></main>";
    const { result, diagnostics } = parse(index, {});
    expect(result.models[0]?.price_facts).toEqual(
      expect.arrayContaining([
        expect.objectContaining({ meter: "input_image", price: "0.003", unit: "image" }),
        expect.objectContaining({ meter: "image_generation", price: "0.075", unit: "image" }),
      ]),
    );
    expect(diagnostics.some((d) => d.reason_code === "pricing_claim_conflict")).toBe(false);
    const partition = assembleParsedProviderPricing(
      "dashscope",
      observedAt,
      [{ source, ...result }],
      result.models,
    );
    const input = partition?.books[0]?.offers[0]?.terms.find(
      (t) => t.kind === "rate" && t.meter.value === "input_image",
    );
    if (input?.kind !== "rate") throw new Error("Missing input image tariff");
    expect(input.variants[0]?.charge_binding).toBeUndefined();
  });
  const web = `## Supported models <span id="supported" />
<Tabs>
  <Tab title="Singapore">
    Models: qwen3.7-plus, deepseek-v4.1-flash-1017
  </Tab>
  <Tab title="China (Beijing)">
    Models: qwen3.7-plus, deepseek-v4.1-flash-1017
  </Tab>
  <Tab title="Global">
    The following models are supported in the US (Virginia), China (Hong Kong), Japan (Tokyo), and Germany (Frankfurt) regions.
    Models: qwen3.7-plus, deepseek-v4.1-flash-1017
  </Tab>
</Tabs>
## Quick start
## Billing
- **agent policy**:
  - The fee per 1,000 calls is as follows:
    - For the China (Beijing), US (Virginia), China (Hong Kong), Japan (Tokyo), and Germany (Frankfurt) regions: $0.573411.
    - For the Singapore region: $10.00.
- **agent_max policy (Limited-time offer)**:
  - Fee per 1,000 calls for the web search tool:
    - For the China (Beijing), US (Virginia), China (Hong Kong), Japan (Tokyo), and Germany (Frankfurt) regions: $0.573411.
    - For the Singapore region: $10.00.
The count field usage.plugins.search.count indicates intent detection and is not a basis for billing.`;
  it("retains grouped regional prices, explicit policies, and exact third-party compatibility", () => {
    const { result } = parse(prices(["qwen3.7-plus", "deepseek-v4.1-flash-1017"]), {
      "web-search.md": web,
    });
    const facts = result.commercial_facts?.filter((f) => f.resource_key === "web-search") ?? [];
    expect(facts.flatMap((f) => f.price_facts)).toContainEqual(
      expect.objectContaining({
        price: "0.573411",
        conditions: expect.objectContaining({ region: "China (Beijing)", operation: "agent" }),
      }),
    );
    expect(facts.flatMap((f) => f.model_refs ?? [])).toContain(
      "dashscope/deepseek-v4.1-flash-1017",
    );
    const regions = new Set(facts.flatMap((f) => f.price_facts.map((r) => r.conditions.region)));
    expect(regions).toEqual(
      new Set([
        "Singapore",
        "China (Beijing)",
        "US (Virginia)",
        "Hong Kong (China)",
        "Japan (Tokyo)",
        "Germany (Frankfurt)",
      ]),
    );
    expect(
      facts.flatMap((f) => f.price_facts).every((f) => f.conditions.deployment_scope === undefined),
    ).toBe(true);
  });
  it("reads HTML search policy prices and preserves explicit model restrictions", () => {
    const { result } = parse(prices(["qwen3.8-max", "qwen3.7-plus", "qwen-flash-character"]), {
      "web-search.md": `<!DOCTYPE html><div class="icms-help-docs-content">
        <h2>Supported models</h2><section><h4>Singapore</h4><ul>
        <li>Qwen 3.8: <code>qwen3.8-max</code> (search_strategy: agent is not supported; use the web_search tool through the Responses API)</li>
        <li>Qwen Plus: <code>qwen3.7-plus</code></li>
        <li>Role-playing: <code>qwen-flash-character</code> (the agent strategy is not supported)</li></ul></section>
        <h2>Quick start</h2><pre><code>\n# Example\n</code></pre>
        <h2>Billing</h2><p>When you use the Responses API, the web search tool is billed at the same rate as the agent policy.</p>
        <ul><li><p>agent policy:</p><p>The fee per 1,000 calls is as follows:</p><ul><li>For the Singapore region: $10.00.</li></ul></li>
        <li><p>agent_max policy (Limited-time offer):</p><p>Fee per 1,000 calls for the web search tool:</p><ul><li>For the Singapore region: $10.00.</li></ul></li></ul></div>`,
    });
    const modelRefs = (operation: string) =>
      result.commercial_facts
        ?.filter(
          ({ resource_key, price_facts }) =>
            resource_key === "web-search" &&
            price_facts.some(
              ({ price, conditions }) => price === "10" && conditions.operation === operation,
            ),
        )
        .flatMap(({ model_refs }) => model_refs ?? []);
    expect(modelRefs("agent")).toEqual(["dashscope/qwen3.7-plus", "dashscope/qwen3.8-max"]);
    expect(modelRefs("agent_max")).toEqual(["dashscope/qwen3.7-plus"]);
    const partition = assembleParsedProviderPricing(
      "dashscope",
      observedAt,
      [{ source, ...result }],
      result.models,
    );
    const book = partition?.books.find(({ book_key }) => book_key === "service:web-search");
    expect(book?.scope.model_refs).toEqual(modelRefs("agent"));
    expect(
      book?.offers
        .flatMap(offerContexts)
        .map(({ context_key, context_model_refs }) => [
          context_key,
          context_model_refs.length ? context_model_refs : book.scope.model_refs,
        ]),
    ).toEqual([
      ["built-in:singapore:agent", modelRefs("agent")],
      ["built-in:singapore:agent_max", modelRefs("agent_max")],
    ]);
  });
  it("reads an amount before its image-search region without inferring an account plan", () => {
    const { result } = parse(prices(), {
      "web-search-image.md":
        "# Text-to-image search\nSupported model: qwen3.7-plus.\n## Billing\nThe fee for every 1,000 calls is: $8 for deployments in the Singapore region, and $3.44 for deployments in North China 2 (Beijing).",
    });
    const rates =
      result.commercial_facts
        ?.filter((f) => f.resource_key === "text-to-image-search")
        .flatMap((f) => f.price_facts) ?? [];
    expect(rates).toContainEqual(
      expect.objectContaining({
        price: "3.44",
        conditions: expect.objectContaining({ region: "China (Beijing)" }),
      }),
    );
    expect(rates.every((f) => f.conditions.deployment_scope === undefined)).toBe(true);
  });
  it("reads /Times only for counted HappyOyster operations and reports incompatible labels", () => {
    const { result, diagnostics } = parse(
      `<main><section><h3>Singapore</h3><table>
      <tr><th>Model ID</th><th>Billing item</th><th>Unit price</th></tr>
      <tr><td>happyoyster-1.0-acting</td><td>World creation</td><td>$0.0077/Times</td></tr>
      <tr><td>happyoyster-1.0-acting</td><td>Instruction injection</td><td>$0.0077/Times</td></tr>
      <tr><td>happyoyster-1.0-acting</td><td>World experience (480P)</td><td>$0.0308/Times</td></tr>
      </table></section></main>`,
      {},
    );
    expect(
      result.models[0]?.price_facts.map((f) => [f.conditions.operation, f.unit, f.price]).sort(),
    ).toEqual([
      ["instruction_injection", "request", "0.0077"],
      ["world_creation", "request", "0.0077"],
    ]);
    expect(result.models[0]?.raw_price_facts).toHaveLength(1);
    expect(
      diagnostics
        .filter((d) => d.reason_code === "pricing_billing_item_unsupported")
        .map((d) => d.sample),
    ).toEqual(["happyoyster-1.0-acting:World experience (480P)"]);
  });
  it.each(["World creation", "World Experience (720P)"])(
    "preserves the unsupported Adventure quote for %s",
    (billingItem) => {
      const index = `<main><section><h2>Video generation</h2><h3>Singapore</h3><table><tr><th>Model ID</th><th>Billing item</th><th>Output price</th></tr><tr><td>happyoyster-1.0-adventure</td><td>${billingItem}</td><td>$0.5/second</td></tr></table></section></main>`;
      const { result } = parse(index, {});
      expect(result.models[0]?.price_facts).toEqual([]);
      expect(result.models[0]?.raw_price_facts).toContainEqual(
        expect.objectContaining({
          impact: "base_price",
          raw: expect.objectContaining({
            amount: "0.5",
            fragment: expect.stringContaining(billingItem),
          }),
        }),
      );
    },
  );
  it.each([
    ["directing", "Singapore", "International", "$0.0539/ s", "0.0858"],
    ["directing", "United States (Virginia)", "Global", "$0.049466/second", "0.077733"],
    ["acting", "Singapore", "International", "$0.0308/ s", "0.0462"],
    ["acting", "United States (Virginia)", "Global", "$0.028267/ s", "0.0424"],
  ])(
    "reads the HappyOyster %s 720P duration quote in %s",
    (mode, region, scope, sibling, price) => {
      const id = `happyoyster-1.0-${mode}`;
      const modelLabel = mode === "acting" ? `${id} (Invite-only beta)` : id;
      const cell = `$${price}/second`;
      const { result } = parse(
        `<main><section><h2>HappyOyster</h2>
      <section data-tag="tabbed-content-box"><section><h4>${region}</h4><table>
        <tr><th>Model ID</th><th>Service Deployment Scope</th><th>Billing item</th><th>Unit price</th></tr>
        <tr><td rowspan="2">${modelLabel}</td><td rowspan="2">${scope}</td><td>World experience (480P)</td><td>${sibling}</td></tr>
        <tr><td>World Experience (720P)</td><td>${cell}</td></tr>
      </table></section></section></section></main>`,
        {},
      );
      const model = result.models.find(({ model_id }) => model_id === id);
      expect(model?.price_facts).toHaveLength(2);
      expect(model?.raw_price_facts).toEqual([]);
      expect(model?.price_facts).toContainEqual({
        meter: "session_runtime",
        price,
        currency: "USD",
        unit: "second",
        conditions: {
          region: region === "Singapore" ? region : "US (Virginia)",
          deployment_scope: scope,
          operation: "world_experience",
          resolution: "720P",
        },
        source_ref: source.id,
        derived: false,
        raw_price: price,
        raw_unit: `World Experience (720P); Unit price; ${cell}`,
      });
    },
  );
  it("separates HappyOyster call operations from real-time world experience", async () => {
    const body = await readFile(
      new URL("./fixtures/dashscope/happyoyster-pricing.html", import.meta.url),
      "utf8",
    );
    const { result } = parse(body, {});
    const rates = result.models.flatMap((m) => m.price_facts);
    expect(rates).toHaveLength(7);
    expect(result.models.flatMap((m) => m.raw_price_facts)).toEqual([]);
    expect(rates).toContainEqual(
      expect.objectContaining({
        meter: "session_runtime",
        unit: "second",
        price: "0.0858",
        conditions: {
          region: "Singapore",
          deployment_scope: "International",
          operation: "world_experience",
          resolution: "720P",
        },
      }),
    );
    for (const [operation, price] of [
      ["world_creation_without_reference_image", "0.3113"],
      ["world_creation_with_reference_image", "0.0077"],
      ["instruction_injection", "0.0154"],
    ])
      expect(rates).toContainEqual(
        expect.objectContaining({
          meter: "inference",
          unit: "request",
          price,
          conditions: expect.objectContaining({ operation }),
        }),
      );
    const partition = assembleParsedProviderPricing(
      provider.id,
      observedAt,
      [{ source, ...result }],
      result.models,
    );
    const variants =
      partition?.books.flatMap((b) =>
        b.offers.flatMap((o) => o.terms.flatMap((t) => (t.kind === "rate" ? t.variants : []))),
      ) ?? [];
    expect(variants).toHaveLength(7);
    expect(
      variants.every(
        (v) => v.charge_binding !== undefined && v.charge_binding.quantity_methods === undefined,
      ),
    ).toBe(true);
    const experience = variants.find(
      (v) =>
        v.charge_binding?.signal.value === "world_experience_seconds" &&
        v.price.value.numerator === "429",
    );
    if (experience?.charge_binding === undefined)
      throw new Error("Missing Directing world duration rate");
    const directing = result.models.find((m) => m.model_id === "happyoyster-1.0-directing");
    if (!partition || !directing) throw Error("Missing Directing book");
    const reference = projectPricingTableSummary(
      {
        books: partition.books,
        provider_snapshots: [partition.snapshot],
        provider_vocabularies: [partition.vocabulary],
        model_dispositions: partition.model_dispositions,
      },
      directing,
    );
    expect(reference.single?.cell).toMatchObject({ amount: "$0.0858", displayUnit: "second" });
    expect(reference.single).toMatchObject({
      basis: expect.stringContaining("World experience only"),
    });
  });
});
