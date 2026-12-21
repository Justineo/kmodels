import { readFile } from "node:fs/promises";
import { describe, expect, it } from "vite-plus/test";
import { parseSource } from "../src/catalog/adapters.ts";
import { manifests } from "../src/catalog/manifests.ts";
import { assembleParsedProviderPricing } from "../src/catalog/pricing-adapter.ts";
import { vercelCommercialFacts } from "../src/catalog/vercel-commercial-source.ts";
import { modelPricingView } from "../src/catalog/pricing-presentation.ts";
import type { PricingReconciliationItem } from "../src/catalog/pricing-reconciliation.ts";
import type { SourceContractEvidence } from "../src/catalog/source-contract.ts";
import { normalizeVercelModelPage, normalizeVercelPricingScript } from "../src/catalog/fetch.ts";
import { vercelPageSearchPrices } from "../src/catalog/vercel-pricing-contracts.ts";
import { evaluateApplicability } from "../src/catalog/pricing-applicability.ts";
const manifest = manifests.find((m) => m.provider.id === "vercel");
const configured = manifest?.sources[0];
if (manifest === undefined || configured?.extractor.kind !== "vercel-catalog")
  throw new Error("Missing Vercel source");
const source = {
  ...configured,
  extractor: { ...configured.extractor, minModels: 1, maxModels: 20 },
};
const provider = { ...manifest.provider, source_ids: manifest.sources.map((s) => s.id) };
const observedAt = "2026-10-20T00:00:00.000Z";
const model = {
  id: "acme/text-1",
  object: "model",
  created: 1,
  released: 1,
  owned_by: "acme",
  name: "Text One",
  description: "",
  type: "language",
  supported_specifications: ["v3"],
  modalities: { input: ["text"], output: ["text"] },
};
function endpoint(name: string, prompt = "0.000002", peak?: unknown) {
  return {
    name: `${name} | ${model.id}`,
    provider_name: name,
    model_name: model.name,
    quantization: null,
    status: 0,
    supports_implicit_caching: false,
    pricing: {
      prompt,
      completion: "0.000006",
      request: "0",
      image: "0",
      image_output: "0",
      web_search: "0",
      internal_reasoning: "0",
      discount: 0,
      ...(peak === undefined ? {} : { peak_pricing: peak }),
    },
  };
}
function parse(
  pricing: Record<string, unknown>,
  endpoints: readonly unknown[] = [],
  responseId = model.id,
  metadata: Partial<typeof model> & Record<string, unknown> = {},
  registry?: string,
  page?: Record<string, unknown>,
  capabilities?: unknown,
) {
  const diagnostics: PricingReconciliationItem[] = [];
  const findings: SourceContractEvidence[] = [];
  const item = { ...model, ...metadata, pricing };
  const result = parseSource({
    provider,
    source,
    observedAt,
    body: JSON.stringify({
      index: {
        url: source.url,
        body: JSON.stringify({ object: "list", data: [item] }),
      },
      documents: [
        ...(page === undefined
          ? []
          : [{ url: "https://vercel.com/ai-gateway/models/text-1", body: JSON.stringify(page) }]),
        ...(registry === undefined
          ? []
          : [
              {
                url: "https://vercel.com/vc-ap-vercel-marketing/_next/static/immutable/chunks/pricing.js",
                body: registry,
              },
            ]),
        ...(endpoints.length === 0
          ? []
          : [
              {
                url: source.url + "/" + item.id + "/endpoints",
                body: JSON.stringify({
                  data: {
                    id: responseId,
                    name: item.name,
                    created: 1,
                    released: 1,
                    description: "",
                    architecture: null,
                    capabilities,
                    endpoints,
                  },
                }),
              },
            ]),
      ],
    }),
    onPricingReconciliation: (item) => diagnostics.push(item),
    onContractFinding: (finding) => findings.push(finding),
  });
  return {
    result,
    diagnostics,
    payloadDiagnosticPaths: findings
      .flatMap(({ diagnostics }) => diagnostics.map(({ path }) => path))
      .filter((path) => !path.startsWith("/documents/")),
  };
}

describe("Deepgram transcription option prices", () => {
  const keyterm = {
    cost_per_second: "0.00002167",
    option: "keyterm",
    rate_kind: "add_on",
    streaming: true,
  };
  const base = "0.0000716666";
  function transcript(
    slug: string,
    catalogOptions: unknown,
    routeOptions: unknown,
    amount?: string,
  ) {
    const id = `deepgram/${slug}`;
    const basePrice =
      amount === undefined ? {} : { transcription_duration_cost_per_second: amount };
    const route = endpoint("deepgram", "0");
    return parse(
      { ...basePrice, transcription_option_pricing: catalogOptions },
      [
        {
          ...route,
          name: `deepgram | ${id}`,
          pricing: {
            ...route.pricing,
            completion: "0",
            ...basePrice,
            transcription_option_pricing: routeOptions,
          },
        },
      ],
      id,
      {
        id,
        owned_by: "deepgram",
        type: "transcription",
        modalities: { input: ["audio"], output: ["text"] },
        zdr: "none",
        audited_zdr: "some",
        strict_audited_zdr: "all",
      },
    );
  }

  it.each([
    {
      slug: "nova-3",
      amount: base,
      rows: [
        keyterm,
        {
          cost_per_second: "0.00008667",
          option: "multilingual",
          rate_kind: "base_rate",
          streaming: false,
        },
        {
          cost_per_second: "0.00009667",
          option: "multilingual",
          rate_kind: "base_rate",
          streaming: true,
        },
      ],
    },
    {
      slug: "nova-3-medical",
      amount: base,
      rows: [{ ...keyterm, streaming: false }],
    },
    { slug: "flux-general-en", amount: undefined, rows: [keyterm] },
  ])(
    "preserves the quoted option terms for $slug without inventing rates",
    ({ slug, amount, rows }) => {
      const { result, payloadDiagnosticPaths, diagnostics } = transcript(slug, rows, rows, amount);
      const observed = result.models[0];
      expect(payloadDiagnosticPaths).toEqual([]);
      expect(observed).toMatchObject({
        pricing_state: amount === undefined ? "unknown" : "numeric",
      });
      expect(
        observed?.price_facts.map(({ meter, price, unit }) => ({ meter, price, unit })),
      ).toEqual(
        amount === undefined
          ? []
          : [
              { meter: "input_audio", price: amount, unit: "second" },
              { meter: "input_audio", price: amount, unit: "second" },
            ],
      );
      const expected = ["catalog", "endpoint"].flatMap((scope) =>
        rows.map((row) => ({
          term_key: `${scope}_transcription_option`,
          source_ref: source.id,
          impact: "base_price",
          reason: "unknown_applicability",
          conditions: scope === "catalog" ? {} : { route_provider: "deepgram" },
          raw: {
            label: row.option,
            amount: row.cost_per_second,
            denomination: "USD",
            unit: "second",
            fragment: JSON.stringify(row),
          },
        })),
      );
      expect(observed?.raw_price_facts).toEqual(expected);
      expect(
        diagnostics.filter(
          ({ reason_code }) => reason_code === "transcription_option_quote_preserved",
        ),
      ).toHaveLength(expected.length);
      const partition = assembleParsedProviderPricing(
        "vercel",
        observedAt,
        [{ source, ...result }],
        result.models,
      );
      const terms = partition?.books
        .find(({ book_key }) => book_key === `model:vercel/deepgram/${slug}`)
        ?.offers.flatMap(({ terms }) => terms);
      const observations = terms?.flatMap((term) =>
        term.kind === "raw"
          ? term.variants.flatMap(({ observations }) => observations.map(({ raw }) => raw))
          : [],
      );
      expect(observations).toHaveLength(expected.length);
      expect(observations).toEqual(expect.arrayContaining(expected.map(({ raw }) => raw)));
    },
  );

  it("signals unreviewed option rows and keeps known siblings, base rates and routes", () => {
    const { result, payloadDiagnosticPaths } = transcript(
      "nova-3",
      [keyterm, { ...keyterm, charge_per_channel: true }],
      "unexpected",
      base,
    );
    expect(payloadDiagnosticPaths).toEqual([
      "/pricing/transcription_option_pricing/1",
      "/endpoints/pricing/transcription_option_pricing",
    ]);
    expect(result.models[0]?.price_facts).toHaveLength(2);
    expect(result.models[0]?.routes).toHaveLength(1);
    expect(result.models[0]?.raw_price_facts).toHaveLength(1);
  });
});

it("retains native pixel bands and only joins complete video input pairs", () => {
  const image = parse(
    { image: "0.09", image_dimension_quality_pricing: [{ cost: "0.045", max_pixels: 2610000 }] },
    [],
    model.id,
    { type: "image" },
  );
  expect(image.result.models[0]?.price_facts.map((f) => f.conditions.resolution).sort()).toEqual([
    "1–2610000 pixels",
    "default",
  ]);
  const prices = ["0.06", "0.065"].map((cost_per_second) => ({
    resolution: "720p",
    cost_per_second,
  }));
  const route = endpoint("acme");
  const variants = prices.map((p, i) => ({
    resolution: p.resolution,
    cost_per_second_usd: p.cost_per_second,
    ...(i ? { has_video_input: true } : {}),
  }));
  const video = (grid: unknown, rates = prices) =>
    parse(
      { video_duration_pricing: rates },
      [
        {
          ...route,
          pricing: {
            ...route.pricing,
            prompt: "0",
            completion: "0",
            video_duration_pricing: rates,
          },
        },
      ],
      model.id,
      { type: "video" },
      undefined,
      undefined,
      { pricing: { variants: grid } },
    );
  expect(
    video(variants.toReversed()).result.models[0]?.price_facts.map((f) => f.conditions.video_input),
  ).toEqual([false, true]);
  expect(video(variants.slice(0, 1)).diagnostics).toContainEqual(
    expect.objectContaining({ reason_code: "public_price_shape_unsupported" }),
  );
  const agreeing = ["0.06", "0.060"].map((cost_per_second) => ({
    resolution: "720p",
    cost_per_second,
  }));
  expect(video(undefined, agreeing).diagnostics).not.toContainEqual(
    expect.objectContaining({ reason_code: "public_price_shape_unsupported" }),
  );
});

it.each([
  [
    "video",
    "$0.08/video+1 more",
    'videoCost:"0.08",videoDimensionPricing:[{duration:"1 min",resolution:"720p",cost:"0.08",costUnit:"video"},{duration:"5 min",resolution:"720p",cost:"0.32",costUnit:"video"}]',
    "video",
    "0.08",
  ],
  [
    "video",
    "$0.09/sec+1 more",
    'videoCost:"0.092",videoDimensionPricing:[{quality:"30 fps",resolution:"Up to 1080p",cost:"0.092",costUnit:"sec"},{quality:"30 fps",resolution:"4K",cost:"0.201",costUnit:"sec"}]',
    "second",
    "0.092",
  ],
  [
    "image",
    "$0.08/img+1 more",
    'imageCost:"0.08",imageDimensionQualityPricing:[{size:"Up to 8 MP",cost:"0.08"},{size:"16 MP",cost:"0.16"}]',
    "image",
    "0.08",
  ],
])("checks the registry against %s %s", (type, display, detail, unit, price) => {
  const quote = (value: string) =>
    parse({}, [], model.id, { type }, normalizeVercelPricingScript(`{"text-1":{${detail}}}`), {
      title: model.name,
      provider: "acme",
      headers: ["Provider", "Output"],
      values: ["acme", value],
      titles: [[], []],
    });
  const rates = quote(display).result.models[0]?.price_facts;
  expect(rates).toHaveLength(2);
  expect(rates?.[0]).toMatchObject({ unit, price });
  if (unit === "video") expect(rates?.map((r) => r.conditions.duration_seconds)).toEqual([60, 300]);
  expect(quote(display.replace("+1", "+2")).diagnostics).toContainEqual(
    expect.objectContaining({ reason_code: "public_price_shape_unsupported" }),
  );
});
describe("Vercel price authority", () => {
  it.each([true, false])(
    "uses only a labeled evaluation request denominator and keeps unrelated price cells (disclosed: %s)",
    (disclosed) => {
      const route = endpoint("acme");
      const { result, diagnostics } = parse(
        { request: "0.001" },
        [{ ...route, pricing: { ...route.pricing, request: "0.001" } }],
        model.id,
        { type: "evaluation" },
        undefined,
        {
          title: model.name,
          provider: "acme",
          headers: ["Provider", "Input", "Output", "Cache"],
          values: ["Acme", "$1/K requests", "$6/M", "$2/unreviewed"],
          titles: [[], disclosed ? ["Per 1,000 requests"] : [], [], []],
        },
      );
      const observed = result.models[0];
      expect(observed?.price_facts).toContainEqual(
        expect.objectContaining({ meter: "output_text", price: "6", unit: "million_tokens" }),
      );
      const evaluation = observed?.price_facts.find(({ meter }) => meter === "evaluation");
      const rawKeys = observed?.raw_price_facts.map(({ term_key }) => term_key);
      if (disclosed) {
        expect(evaluation).toMatchObject({
          price: "1",
          unit: "thousand_requests",
          conditions: { route_provider: "acme" },
        });
        expect(rawKeys).not.toContain("catalog_request");
        expect(rawKeys).not.toContain("endpoint_request");
      } else {
        expect(evaluation).toBeUndefined();
        expect(rawKeys).toEqual(expect.arrayContaining(["catalog_request", "endpoint_request"]));
      }
      expect(observed?.raw_price_facts).toContainEqual(
        expect.objectContaining({
          term_key: "model_page_cache",
          reason: "unknown_unit",
          raw: expect.objectContaining({ fragment: "$2/unreviewed" }),
        }),
      );
      expect(diagnostics).toContainEqual(
        expect.objectContaining({ disposition: "raw", reason_code: "model_page_unknown_unit" }),
      );
    },
  );

  it("preserves HeyGen duration tiers and their exact 15-second boundary through assembly", async () => {
    const result = parseSource({
      provider,
      source,
      observedAt,
      body: await readFile(
        new URL("./fixtures/vercel/heygen-duration-tiers.json", import.meta.url),
        "utf8",
      ),
    });
    const partition = assembleParsedProviderPricing(
      "vercel",
      observedAt,
      [{ source, ...result }],
      result.models,
    );
    const offer = partition?.books.find(
      ({ book_key }) => book_key === "model:vercel/heygen/heygen-video-1",
    )?.offers[0];
    const term = offer?.terms.find(
      (term) => term.kind === "rate" && term.meter.value === "video_generation",
    );
    if (term?.kind !== "rate") throw new Error("Missing HeyGen duration prices");
    expect(term.raw_variants).toEqual([]);
    const fixed = (
      [
        ["quality", "text_to_video"],
        ["resolution", "480p"],
        ["route_provider", "heygen"],
      ] as const
    ).map(([value, option]) => ({
      kind: "categorical" as const,
      dimension: { namespace: "kmodels" as const, value },
      value: { namespace: "provider" as const, provider_id: "vercel", value: option },
    }));
    for (const [seconds, numerator, denominator] of [
      ["15", "1", "100"],
      ["15.1", "9", "200"],
    ] as const) {
      const matched = term.variants.filter(
        ({ applicability }) =>
          evaluateApplicability(applicability, [
            ...fixed,
            {
              kind: "decimal",
              dimension: { namespace: "kmodels", value: "duration_seconds" },
              value: seconds,
              unit: { factors: [{ unit: { namespace: "kmodels", value: "second" }, power: 1 }] },
            },
          ]).state === "true",
      );
      expect(matched).toHaveLength(1);
      const rate = matched[0];
      if (rate === undefined) throw new Error("Missing exact duration tariff");
      expect(rate.price.value).toEqual({ numerator, denominator });
      if (rate.charge_binding === undefined) throw new Error("Missing generated-seconds binding");
    }
    const reference = term.variants.filter(
      ({ applicability }) =>
        evaluateApplicability(applicability, [
          ...fixed.filter(({ dimension }) => dimension.value !== "quality"),
          {
            kind: "categorical",
            dimension: { namespace: "kmodels", value: "quality" },
            value: { namespace: "provider", provider_id: "vercel", value: "reference_to_video" },
          },
        ]).state === "true",
    );
    expect(reference).toHaveLength(1);
    expect(reference[0]?.price.value).toEqual({ numerator: "7", denominator: "200" });
  });
  it("preserves the hourly transcription denominator and audio quantity through assembly", async () => {
    const fixture = await readFile(
      new URL("./fixtures/vercel/unpriced-transcription.json", import.meta.url),
      "utf8",
    );
    const result = parseSource({
      provider,
      source,
      observedAt,
      body: fixture.replace(
        '\\"AzureLegal:Terms•Privacy\\",\\"\\"',
        '\\"AzureLegal:Terms•Privacy\\",\\"$0.39/hr\\"',
      ),
    });
    const partition = assembleParsedProviderPricing(
      "vercel",
      observedAt,
      [{ source, ...result }],
      result.models,
    );
    const terms = partition?.books
      .find(({ book_key }) => book_key === "model:vercel/microsoft/mai-transcribe-2-streaming")
      ?.offers.flatMap(({ terms }) => terms);
    expect(terms).toHaveLength(1);
    expect(terms?.[0]).toMatchObject({
      kind: "rate",
      meter: { namespace: "kmodels", value: "input_audio" },
      variants: [
        expect.objectContaining({
          charge_binding: expect.objectContaining({
            signal: { namespace: "kmodels", value: "processed_audio_seconds" },
          }),
          price: {
            denomination: { kind: "fiat", currency: "USD" },
            value: { numerator: "13", denominator: "120000" },
            per: { factors: [{ unit: { namespace: "kmodels", value: "second" }, power: 1 }] },
          },
        }),
      ],
      raw_variants: [],
    });
  });
  it("binds generated audio duration to the per-second speech output price", async () => {
    const fixture = await readFile(
      new URL("./fixtures/vercel/speech-output-per-second.json", import.meta.url),
      "utf8",
    );
    const result = parseSource({ provider, source, observedAt, body: fixture });
    const partition = assembleParsedProviderPricing(
      "vercel",
      observedAt,
      [{ source, ...result }],
      result.models,
    );
    const terms = partition?.books
      .find(({ book_key }) => book_key === "model:vercel/elevenlabs/sound-effects-v2")
      ?.offers.flatMap(({ terms }) => terms);
    expect(terms).toHaveLength(1);
    expect(terms?.[0]).toMatchObject({
      kind: "rate",
      meter: { namespace: "kmodels", value: "output_audio" },
      variants: [
        expect.objectContaining({
          charge_binding: expect.objectContaining({
            aggregation: "job",
            signal: { namespace: "kmodels", value: "generated_seconds" },
          }),
          price: {
            denomination: { kind: "fiat", currency: "USD" },
            value: { numerator: "1", denominator: "1000" },
            per: { factors: [{ unit: { namespace: "kmodels", value: "second" }, power: 1 }] },
          },
        }),
      ],
      raw_variants: [],
    });
    const variant = terms?.[0]?.kind === "rate" ? terms[0].variants[0] : undefined;
    if (variant === undefined) throw new Error("Missing speech output rate");
  });
  it("keeps independently callable search tools outside model inference-price resolution", () => {
    const { result } = parse({});
    const commercial = vercelCommercialFacts({
      sourceId: source.id,
      documents: new Map([
        [
          "/docs/ai-gateway/models-and-providers/web-search.md",
          "perplexitySearch: Perplexity web search requests are charged at $5 per 1,000 requests.",
        ],
      ]),
    });
    expect(commercial).toHaveLength(1);
    expect(commercial[0]?.model_refs).toEqual([]);
    const partition = assembleParsedProviderPricing(
      "vercel",
      observedAt,
      [{ source, ...result, commercial_facts: commercial }],
      result.models,
    );
    if (partition === undefined || result.models[0] === undefined)
      throw new Error("Missing independent service");
    expect(partition.books).toHaveLength(1);
    expect(partition.books[0]?.scope.model_refs).toEqual([]);
    expect(
      modelPricingView(
        {
          books: partition.books,
          provider_snapshots: [partition.snapshot],
          provider_vocabularies: [partition.vocabulary],
          model_dispositions: [],
        },
        result.models[0],
      ).outcome,
    ).toBe("unknown");
  });
  it("does not infer a false voice-control condition from a qualified sibling", () => {
    const { result } = parse({
      video_duration_pricing: [
        { audio: true, mode: "std", cost_per_second: "0.252" },
        { audio: true, mode: "std", voice_control: true, cost_per_second: "0.308" },
      ],
    });
    expect(
      result.models[0]?.price_facts.find((f) => f.price === "0.252")?.conditions.voice_control,
    ).toBeUndefined();
    expect(
      result.models[0]?.price_facts.find((f) => f.price === "0.308")?.conditions.voice_control,
    ).toBe(true);
    const partition = assembleParsedProviderPricing(
      "vercel",
      observedAt,
      [{ source, ...result }],
      result.models,
    );
    expect(
      partition?.books[0]?.offers[0]?.terms.flatMap((t) =>
        t.kind === "raw" ? t.variants : t.raw_variants,
      ),
    ).toContainEqual(expect.objectContaining({ reason: "conflicting_values" }));
  });
  it("keeps models when unconsumed reasoning or privacy metadata changes representation", () => {
    const { result } = parse({ input: "0.000002" }, [], model.id, {
      interleaved: { field: "reasoning_content" },
      no_training: "some",
      zdr: "some",
    });
    expect(result.models).toHaveLength(1);
    expect(result.models[0]?.price_facts).toHaveLength(1);
  });
  it("keeps verified token prices when an endpoint search amount has an unreviewed unit", () => {
    const route = endpoint("acme");
    route.pricing.web_search = "0.01";
    const { result } = parse({}, [route]);
    expect(result.models[0]?.price_facts).toHaveLength(2);
    expect(result.models[0]?.raw_price_facts[0]).toMatchObject({
      reason: "unknown_unit",
      raw: { amount: "0.01", meter: "web_search" },
    });
    const partition = assembleParsedProviderPricing(
      "vercel",
      observedAt,
      [{ source, ...result }],
      result.models,
    );
    const inference = partition?.books.find((b) => b.book_key === "model:vercel/acme/text-1");
    expect(inference?.offers[0]?.terms.every((t) => t.kind === "rate")).toBe(true);
    expect(
      partition?.books.find((b) => b.book_key === "service:native-web-search")?.offers[0]?.terms,
    ).toContainEqual(expect.objectContaining({ kind: "raw" }));
  });
  it("keeps absent prices unknown without asserting an unpublished offer", () => {
    const { result, diagnostics } = parse({});
    expect(result.models[0]).toMatchObject({ pricing_state: "unknown", price_facts: [] });
    expect(diagnostics).toContainEqual(
      expect.objectContaining({ disposition: "unbound", reason_code: "catalog_price_empty" }),
    );
  });
  it("omits serving route for a corroborated model-wide rate and keeps the unequal sibling conditional", () => {
    const first = endpoint("alpha", "0.000001");
    const second = endpoint("beta", "0.000001");
    second.pricing.completion = "0.000009";
    const model = parse({ input: "0.000001", output: "0.000006" }, [first, second]).result
      .models[0];
    const inputs = model?.price_facts.filter((f) => f.meter === "input_text");
    expect(inputs?.filter((f) => f.covered_categories === undefined)).toHaveLength(1);
    expect(inputs?.every((f) => f.conditions.route_provider === undefined)).toBe(true);
    expect(
      inputs
        ?.flatMap((f) => f.covered_categories ?? [])
        .map((c) => c.value)
        .sort(),
    ).toEqual(["alpha", "beta"]);
    expect(
      model?.price_facts
        .filter((f) => f.meter === "output_text")
        .map((f) => f.conditions.route_provider)
        .sort(),
    ).toEqual(["alpha", "beta"]);
  });
  it("retains an explicitly published numeric zero", () => {
    expect(parse({ input: "0", output: "0" }).result.models[0]).toMatchObject({
      pricing_state: "numeric",
    });
    expect(
      parse({ input: "0", output: "0" }).result.models[0]?.price_facts.map((f) => f.price),
    ).toEqual(["0", "0"]);
  });
  it("does not publish an unqualified minimum when pricing varies by provider", () => {
    const { result } = parse({ input: "0", output: "0", varies_by_provider: true });
    expect(result.models[0]).toMatchObject({ pricing_state: "unknown", price_facts: [] });
  });
  it("keeps exact paid and zero route quotes without a global zero fallback", () => {
    const free = endpoint("free", "0");
    free.pricing.completion = "0";
    const { result } = parse({ input: "0", output: "0", varies_by_provider: true }, [
      endpoint("paid"),
      free,
    ]);
    const rates = result.models[0]?.price_facts ?? [];
    expect(rates).toHaveLength(4);
    expect(rates.every((f) => f.conditions.route_provider !== undefined)).toBe(true);
    expect(rates).toContainEqual(
      expect.objectContaining({
        price: "2",
        conditions: expect.objectContaining({ route_provider: "paid" }),
      }),
    );
    expect(rates).toContainEqual(
      expect.objectContaining({
        price: "0",
        conditions: expect.objectContaining({ route_provider: "free" }),
      }),
    );
  });
  const peak = {
    multiplier: 2,
    windows: [{ start_minute_utc: 60, end_minute_utc: 240, days_of_week: [1, 2, 3, 4, 5] }],
    holiday_calendar: "cn",
  };
  it("retains an unreviewed peak schedule and amounts in the owning route only", () => {
    const { result } = parse({ input: "0.000001", varies_by_provider: true }, [
      endpoint("peak", "0.000001", peak),
      endpoint("fixed"),
    ]);
    const actual = result.models[0];
    expect(actual?.price_facts.every((f) => f.conditions.route_provider === "fixed")).toBe(true);
    expect(actual?.raw_price_facts).toHaveLength(2);
    expect(actual?.raw_price_facts).toContainEqual(
      expect.objectContaining({
        reason: "unknown_applicability",
        conditions: expect.objectContaining({ route_provider: "peak" }),
        raw: expect.objectContaining({
          amount: "0.000001",
          unit: "token",
          fragment: expect.stringContaining("holiday_calendar"),
        }),
      }),
    );
    const partition = assembleParsedProviderPricing(
      "vercel",
      observedAt,
      [{ source, ...result }],
      result.models,
    );
    expect(partition?.books[0]?.offers[0]?.terms.some((t) => t.kind === "raw")).toBe(true);
  });
  it("withholds an unqualified catalog rate while its peak applicability is unreviewed", () => {
    const actual = parse({ input: "0.000001", peak_pricing: peak }).result.models[0];
    expect(actual).toMatchObject({ pricing_state: "unknown", price_facts: [] });
    expect(actual?.raw_price_facts[0]).toMatchObject({
      reason: "unknown_applicability",
      raw: { amount: "0.000001" },
    });
  });
  it("keeps documented peak and off-peak prices conditional without inventing a holiday calendar", async () => {
    const body = await readFile(
      new URL("./fixtures/vercel/pricing-contracts.txt", import.meta.url),
      "utf8",
    );
    const registry = normalizeVercelPricingScript(body);
    expect(registry).toBeDefined();
    const { result } = parse(
      { varies_by_provider: true },
      [endpoint("metered", "0.000001", peak), endpoint("fixed")],
      model.id,
      {},
      registry,
    );
    const metered =
      result.models[0]?.price_facts.filter((f) => f.conditions.route_provider === "metered") ?? [];
    expect(
      metered
        .filter((f) => f.meter === "input_text")
        .map((f) => [f.conditions.billing_period, f.price]),
    ).toEqual([
      ["off_peak", "1"],
      ["peak", "2"],
    ]);
    expect(result.models[0]?.raw_price_facts).toEqual([]);
    expect(
      result.models[0]?.price_facts
        .filter((f) => f.conditions.route_provider === "fixed")
        .every((f) => f.conditions.billing_period === undefined),
    ).toBe(true);
    const partition = assembleParsedProviderPricing(
      "vercel",
      observedAt,
      [{ source, ...result }],
      result.models,
    );
    const variant = partition?.books
      .flatMap((b) =>
        b.offers.flatMap((o) => o.terms.flatMap((t) => (t.kind === "rate" ? t.variants : []))),
      )
      .find((v) => v.price.value.numerator === "1" && v.price.value.denominator === "500000");
    if (variant?.charge_binding === undefined) throw new Error("Missing peak input rate");
    const drift = normalizeVercelPricingScript(
      body.replace(
        "Listed prices are the off-peak rate.",
        "Listed prices have an unspecified basis.",
      ),
    );
    const unresolved = parse({ input: "0.000001", peak_pricing: peak }, [], model.id, {}, drift);
    expect(unresolved.result.models[0]?.raw_price_facts.length).toBeGreaterThan(0);
  });
  it("separates native X Search item prices from the model's token charges", async () => {
    const body = await readFile(
      new URL("./fixtures/vercel/pricing-contracts.txt", import.meta.url),
      "utf8",
    );
    const route = endpoint("xai");
    const { result } = parse(
      { varies_by_provider: true },
      [
        {
          ...route,
          pricing: {
            ...route.pricing,
            web_search: "0.005",
            x_search_post: "0.005",
            x_search_user: "0.01",
          },
        },
      ],
      model.id,
      {},
      normalizeVercelPricingScript(body),
      {
        title: model.name,
        search_prices: [
          {
            model_id: model.id,
            provider: "xai",
            posts_per_thousand: "5",
            profiles_per_thousand: "10",
          },
        ],
      },
    );
    expect(result.models[0]?.price_facts).toEqual(
      expect.arrayContaining([
        expect.objectContaining({
          meter: "web_search",
          unit: "thousand_items",
          price: "5",
          conditions: { route_provider: "xai", operation: "x_search_post" },
        }),
        expect.objectContaining({
          meter: "web_search",
          unit: "thousand_items",
          price: "10",
          conditions: { route_provider: "xai", operation: "x_search_user" },
        }),
      ]),
    );
    const partition = assembleParsedProviderPricing(
      "vercel",
      observedAt,
      [{ source, ...result }],
      result.models,
    );
    const inference = partition?.books.find((b) => b.scope.kind === "models");
    expect(
      inference?.offers
        .flatMap((o) => o.terms)
        .every((t) => t.kind !== "rate" || t.meter.value !== "web_search"),
    ).toBe(true);
    const search = partition?.books.find((b) => b.book_key === "service:native-web-search");
    expect(
      search?.offers
        .flatMap((o) => o.terms.flatMap((t) => (t.kind === "rate" ? t.variants : [])))
        .map((v) => v.charge_binding?.signal.value)
        .sort(),
    ).toEqual(["billable_x_posts_fetched", "billable_x_profiles_fetched"]);
    const rawSearch = search?.offers
      .flatMap((o) => o.terms)
      .find((t) => t.term_key === "endpoint_web_search");
    if (rawSearch?.kind !== "raw" || rawSearch.variants[0]?.possible_scope === undefined)
      throw new Error("Missing unknown-unit ordinary web-search quote");
    const scope = rawSearch.variants[0].possible_scope;
    const routeSelection = {
      kind: "categorical" as const,
      dimension: { namespace: "kmodels" as const, value: "route_provider" as const },
      value: { namespace: "provider" as const, provider_id: "vercel", value: "xai" },
    };
    for (const operation of ["web_search", "x_search_post", "x_search_user"]) {
      expect(
        evaluateApplicability(scope, [
          routeSelection,
          {
            kind: "categorical",
            dimension: { namespace: "kmodels", value: "operation" },
            value: { namespace: "provider", provider_id: "vercel", value: operation },
          },
        ]).state,
      ).toBe(operation === "web_search" ? "true" : "false");
    }
    const missingPage = parse(
      { varies_by_provider: true },
      [{ ...route, pricing: { ...route.pricing, x_search_post: "0.005" } }],
      model.id,
      {},
      normalizeVercelPricingScript(body),
    );
    expect(missingPage.result.models[0]?.raw_price_facts).toContainEqual(
      expect.objectContaining({ reason: "unknown_unit" }),
    );
  });
  it("reads exact model/route search amounts from the canonical model-detail payload", () => {
    const payload =
      '169:["$","$L171",null,{"backingModels":[{"chef":"spacexai","primaryModel":"grok-4.6","provider":"xai","xSearchPostCost":"5","xSearchUserCost":"10"}]}]\n';
    const html = `<link rel="canonical" href="https://vercel.com/ai-gateway/models/grok-4.6"><script>self.__next_f.push(${JSON.stringify([1, payload])})</script>`;
    expect(vercelPageSearchPrices(html)).toEqual({
      prices: [
        {
          model_id: "spacexai/grok-4.6",
          provider: "xai",
          posts_per_thousand: "5",
          profiles_per_thousand: "10",
        },
      ],
      modelObserved: true,
    });
    expect(JSON.parse(normalizeVercelModelPage(`<h1>Grok 4.6</h1>${html}`, true))).toMatchObject({
      title: "Grok 4.6",
      search_prices: [{ model_id: "spacexai/grok-4.6", provider: "xai", posts_per_thousand: "5" }],
    });
    expect(() => normalizeVercelModelPage("<h1>Grok 4.6</h1>", true)).toThrow(
      "omitted its backing-model pricing payload",
    );
    expect(
      vercelPageSearchPrices(html.replace("https://vercel.com/", "https://example.test/")),
    ).toEqual({ prices: [], modelObserved: false });
    expect(vercelPageSearchPrices(html.replace("/models/grok-4.6", "/models/other"))).toEqual({
      prices: [],
      modelObserved: false,
    });
    expect(
      vercelPageSearchPrices(
        html.replace('\\"xSearchPostCost\\":\\"5\\"', '\\"xSearchPostCost\\":\\"unknown\\"'),
      ),
    ).toEqual({
      prices: [{ model_id: "spacexai/grok-4.6", provider: "xai", profiles_per_thousand: "10" }],
      modelObserved: true,
    });
  });
  it("reads search amounts from a chef-prefixed canonical model route", () => {
    const payload =
      '16a:["$","$L172",null,{"backingModels":[{"chef":"spacexai","primaryModel":"grok-4.20-multi-agent","provider":"xai","xSearchPostCost":"5","xSearchUserCost":"10"}]}]\n';
    const html = `<link rel="canonical" href="https://vercel.com/ai-gateway/models/spacexai/grok-4.20-multi-agent"><script>self.__next_f.push(${JSON.stringify([1, payload])})</script>`;
    expect(vercelPageSearchPrices(html)).toEqual({
      prices: [
        {
          model_id: "spacexai/grok-4.20-multi-agent",
          provider: "xai",
          posts_per_thousand: "5",
          profiles_per_thousand: "10",
        },
      ],
      modelObserved: true,
    });
    expect(
      JSON.parse(normalizeVercelModelPage(`<h1>Grok 4.20 Multi-Agent</h1>${html}`, true)),
    ).toMatchObject({
      title: "Grok 4.20 Multi-Agent",
      search_prices: [{ model_id: "spacexai/grok-4.20-multi-agent", posts_per_thousand: "5" }],
    });
  });
  it("rejects a chef-prefixed canonical route whose backing model belongs to another chef", () => {
    const payload =
      '16a:["$","$L172",null,{"backingModels":[{"chef":"otherlabs","primaryModel":"grok-4.20-multi-agent","provider":"xai","xSearchPostCost":"5","xSearchUserCost":"10"}]}]\n';
    const html = `<link rel="canonical" href="https://vercel.com/ai-gateway/models/spacexai/grok-4.20-multi-agent"><script>self.__next_f.push(${JSON.stringify([1, payload])})</script>`;
    expect(vercelPageSearchPrices(html)).toEqual({ prices: [], modelObserved: false });
    expect(() => normalizeVercelModelPage(`<h1>Grok 4.20 Multi-Agent</h1>${html}`, true)).toThrow(
      "omitted its backing-model pricing payload",
    );
  });
  it("does not let a chef-prefixed route claim another model's search amounts", () => {
    const payload =
      '16a:["$","$L172",null,{"backingModels":[{"chef":"spacexai","primaryModel":"grok-4.7","provider":"xai","xSearchPostCost":"5","xSearchUserCost":"10"}]}]\n';
    const html = `<link rel="canonical" href="https://vercel.com/ai-gateway/models/spacexai/grok-4.20-multi-agent"><script>self.__next_f.push(${JSON.stringify([1, payload])})</script>`;
    expect(vercelPageSearchPrices(html)).toEqual({ prices: [], modelObserved: false });
  });
  it("normalizes a canonical page whose own backing model publishes no X-search amounts", async () => {
    const body = await readFile(
      new URL("./fixtures/vercel/pricing-contracts.txt", import.meta.url),
      "utf8",
    );
    const payload =
      '16a:["$","$L172",null,{"backingModels":[{"chef":"spacexai","primaryModel":"grok-imagine-image","provider":"xai","type":"image","imageCost":"0.02"}]}]\n';
    const html = `<link rel="canonical" href="https://vercel.com/ai-gateway/models/grok-imagine-image"><script>self.__next_f.push(${JSON.stringify([1, payload])})</script>`;
    expect(vercelPageSearchPrices(html)).toEqual({ prices: [], modelObserved: true });
    const page = JSON.parse(normalizeVercelModelPage(`<h1>Grok Imagine Image</h1>${html}`, true));
    expect(page).toEqual({ title: "Grok Imagine Image", search_prices: [] });
    const route = endpoint("xai");
    const { result } = parse(
      { varies_by_provider: true },
      [{ ...route, pricing: { ...route.pricing, x_search_post: "0.005", x_search_user: "0.01" } }],
      model.id,
      {},
      normalizeVercelPricingScript(body),
      page,
    );
    expect(
      result.models[0]?.price_facts.filter((f) => f.conditions.operation !== undefined),
    ).toEqual([]);
    expect(result.models[0]?.raw_price_facts).toContainEqual(
      expect.objectContaining({ reason: "unknown_unit" }),
    );
  });
  it("retains contradictory tier quotes for canonical conflict resolution", () => {
    const { result } = parse({
      input_tiers: [
        { min: 0, max: 100, cost: "0.000001" },
        { min: 0, max: 100, cost: "0.000002" },
      ],
      output: "0.000006",
    });
    expect(
      result.models[0]?.price_facts
        .filter((f) => f.meter === "input_text")
        .map((f) => f.price)
        .sort(),
    ).toEqual(["1", "2"]);
    const partition = assembleParsedProviderPricing(
      "vercel",
      observedAt,
      [{ source, ...result }],
      result.models,
    );
    expect(
      partition?.books[0]?.offers[0]?.terms.flatMap((t) =>
        t.kind === "raw" ? t.variants : t.raw_variants,
      ),
    ).toContainEqual(expect.objectContaining({ reason: "conflicting_values" }));
  });
  it("rejects a wrong endpoint model identity", () => {
    expect(() => parse({}, [endpoint("acme")], "other/model")).toThrow(
      "endpoint identity disagreed",
    );
  });
  it("rejects duplicate route ownership", () => {
    expect(() => parse({}, [endpoint("acme"), endpoint("acme")])).toThrow(
      "route ownership was duplicated",
    );
  });
  it("rejects a route whose published name belongs to another model", () => {
    const route = endpoint("acme");
    route.name = "acme | other/model";
    expect(() => parse({}, [route])).toThrow("route identity disagreed");
  });
});

it("scopes default token prices to Standard for language, evaluation and extraction rows only", () => {
  const tokenFacts = (type: string) => {
    const { result } = parse({ input: "0.000002", output: "0.000006" }, [], model.id, { type });
    return (result.models?.[0]?.price_facts ?? []).filter(
      ({ meter }) => meter === "input_text" || meter === "output_text",
    );
  };
  for (const type of ["language", "evaluation", "extraction"]) {
    const facts = tokenFacts(type);
    expect(facts.length, type).toBeGreaterThan(0);
    for (const fact of facts) expect(fact.conditions.service_tier, type).toBe("standard");
  }
  for (const type of ["image", "speech", "reranking"]) {
    const facts = tokenFacts(type);
    expect(facts.length, type).toBeGreaterThan(0);
    for (const fact of facts) expect(fact.conditions.service_tier, type).toBeUndefined();
  }
});
