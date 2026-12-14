import { describe, expect, it } from "vite-plus/test";
import { readFile } from "node:fs/promises";
import { parseSource } from "../src/catalog/adapters.ts";
import { catalogRepairCandidates } from "../src/catalog/catalog-repair.ts";
import { manifests, type ProviderManifest } from "../src/catalog/manifests.ts";
import { baseModel } from "../src/catalog/model.ts";
import { assembleParsedProviderPricing } from "../src/catalog/pricing-adapter.ts";
import { validatePricingCatalog } from "../src/catalog/pricing-validation.ts";
import type { SourceManifest } from "../src/catalog/manifests.ts";
import type { SourceParseResult } from "../src/catalog/source-parse.ts";
import {
  sourcePricingReconciliation,
  type PricingReconciliationItem,
} from "../src/catalog/pricing-reconciliation.ts";
import { z } from "zod";

const observedAt = "2026-07-21T00:00:00.000Z";
function validatedPricing(result: SourceParseResult, source: SourceManifest) {
  const { models } = result;
  const partition = assembleParsedProviderPricing(
    "openai",
    observedAt,
    [{ source, ...result }],
    models,
  );
  if (partition === undefined) throw new Error("Missing parsed OpenAI pricing");
  const { provider } = fixtureSource(source.id);
  validatePricingCatalog(
    {
      provider_vocabularies: [partition.vocabulary],
      provider_snapshots: [partition.snapshot],
      model_dispositions: partition.model_dispositions,
      books: partition.books,
    },
    {
      models,
      providers: [provider],
      sources: [
        {
          id: source.id,
          provider_id: "openai",
          url: source.url,
          source: source.source ?? [source.type],
          stability: source.stability,
          scope: source.scope ?? "global",
          exhaustive: source.exhaustive ?? false,
          role: source.role ?? "catalog",
          field_paths: source.fields,
          ...(source.pricingEvidence === undefined
            ? {}
            : { pricing_evidence: source.pricingEvidence }),
          observed_at: observedAt,
          content_hash: "1".repeat(64),
          extractor_version: source.extractorVersion,
        },
      ],
    },
  );
  return partition;
}
function fixtureSource(id = "openai-pricing") {
  const manifest: ProviderManifest | undefined = manifests.find(
    ({ provider }) => provider.id === "openai",
  );
  const source = manifest?.sources.find((source) => source.id === id);
  if (manifest === undefined || source === undefined) throw new Error("Missing OpenAI source");
  return {
    manifest,
    source,
    provider: { ...manifest.provider, source_ids: manifest.sources.map(({ id }) => id) },
  };
}
function parse(
  body: string,
  at = observedAt,
  additionalModels: ReturnType<typeof baseModel>[] = [],
) {
  const { provider, source } = fixtureSource();
  const items: PricingReconciliationItem[] = [];
  const result = parseSource({
    provider,
    source,
    body,
    observedAt: at,
    catalogModels: [
      baseModel({
        providerId: "openai",
        id: "gpt-test",
        name: "Test",
        sourceId: "openai-models",
        observedAt: at,
      }),
      ...additionalModels,
    ],
    onPricingReconciliation: (item) => items.push(item),
  });
  return {
    ...result,
    items,
    source,
    report: sourcePricingReconciliation(result.models, items, true),
  };
}
function repairCandidates(parsed: ReturnType<typeof parse>) {
  return catalogRepairCandidates({
    schema_version: 2,
    generated_at: observedAt,
    providers: [
      {
        provider_id: "openai",
        signals: [],
        attempt: {
          outcome: "accepted",
          pricing: { outcome: "accepted" },
          sources: [
            {
              source_id: parsed.source.id,
              outcome: "unchanged",
              pricing_reconciliation: parsed.report,
            },
          ],
        },
      },
    ],
  });
}

const readDatedPricing = () =>
  readFile(new URL("./fixtures/openai/ultrafast-dated-pricing.md", import.meta.url), "utf8");

function parseDatedPricing(body: string, at?: string) {
  return parse(
    JSON.stringify({
      index: { url: "https://developers.openai.com/api/docs/pricing.md", body },
      documents: [
        {
          url: "https://developers.openai.com/api/docs/guides/ultrafast-mode.md",
          body: "Ultrafast supports US data residency and global processing only.",
        },
      ],
    }),
    at,
  );
}
const tokenTable = (input: string, output: string) =>
  [
    "Flagship models",
    "Standard",
    "| Model | Short context input | Short context output |",
    "| --- | --- | --- |",
    "| gpt-test | " + input + " | " + output + " |",
  ].join("\n");

it("signals an unreadable owned price table without admitting an unreviewed new identity", () => {
  const result = parse(
    tokenTable("$2", "$10") +
      "\n\n| Model | Unreviewed rate |\n| --- | --- |\n| gpt-test | $3 |\n| gpt-unreviewed-new | $4 |",
  );
  expect(result.report.reason_counts).toMatchObject({
    public_price_shape_unsupported: 1,
    unreviewed_pricing_table: 1,
  });
  expect(result.models.map(({ model_id }) => model_id)).toEqual(["gpt-test"]);
  expect(result.models[0]?.price_facts).toHaveLength(2);
});

it("routes two unknown priced Ultrafast panels to one repair", () => {
  const heading = "### Ultrafast Early access pricing data";
  const header = "| Model | Short context input | Short context output |\n| --- | --- | --- |";
  const pricing = [
    tokenTable("$2", "$10"),
    "Ultrafast",
    heading,
    header,
    "| gpt-test | $6.00 | $30.00 |",
    "### Ultrafast Dedicated pricing data",
    header,
    "| gpt-test | $12.00 | $60.00 |",
  ].join("\n");
  function candidates(body: string) {
    const parsed = parse(body);
    expect(parsed.models[0]?.price_facts).toHaveLength(2);
    return repairCandidates(parsed);
  }
  const admitted = candidates(pricing);
  expect(admitted).toHaveLength(1);
  expect(admitted[0]?.trigger).toBe("source_pricing_structure");
  expect(admitted[0]?.message).toContain("Ultrafast Early access pricing data: gpt-test | $6.00");
  expect(admitted[0]?.message).toContain("Ultrafast Dedicated pricing data: gpt-test | $12.00");
  expect(
    candidates(
      [tokenTable("$2", "$10"), "Ultrafast", heading, header, "| gpt-test | — | — |"].join("\n"),
    ),
  ).toEqual([]);
});

it("keeps dated quotes raw when the owned transition disagrees with the promotion end", async () => {
  const body = await readDatedPricing();
  const result = parseDatedPricing(body.replace("February 28, 2027", "February 27, 2027"));
  const model = result.models.find(({ model_id }) => model_id === "gpt-6.2-sol");
  expect(model?.price_facts.map(({ conditions }) => conditions.service_tier)).toEqual(
    Array(10).fill("standard"),
  );
  expect(model?.raw_price_facts).toHaveLength(20);
  expect(model?.raw_price_facts).toEqual(
    expect.arrayContaining([
      expect.objectContaining({
        conditions: expect.objectContaining({
          service_tier: "ultrafast",
          context_max_tokens: 272000,
        }),
        raw: expect.objectContaining({
          amount: "$6.00",
          denomination: "USD",
          validity: expect.stringContaining("Ultrafast promotion pricing data"),
        }),
      }),
      expect.objectContaining({
        raw: expect.objectContaining({
          amount: "$12.00",
          denomination: "USD",
          validity: expect.stringContaining("Ultrafast list pricing data"),
        }),
      }),
    ]),
  );
  expect(repairCandidates(result)[0]?.message).toContain("Unresolved Ultrafast transition");
  expect(
    result.models.find(({ model_id }) => model_id === "gpt-6.1-sol")?.price_facts,
  ).toHaveLength(10);
});

it("keeps a broken combined promotion local to its named models and affected meters", async () => {
  const body = await readFile(
    new URL("./fixtures/openai/ultrafast-combined-pricing.md", import.meta.url),
    "utf8",
  );
  const invalid = parseDatedPricing(body.replace("Starting March 1", "Starting March 3"));
  const sol = invalid.models.find((m) => m.model_id === "gpt-6.2-sol");
  expect(sol?.price_facts.map((f) => f.conditions.service_tier)).toEqual(
    Array(10).fill("standard"),
  );
  expect(sol?.raw_price_facts).toHaveLength(10);
  expect(invalid.models.find((m) => m.model_id === "gpt-6.1-sol")?.price_facts).toHaveLength(10);
  expect(repairCandidates(invalid)[0]?.message).toContain("Unresolved Ultrafast transition");
  const missing = parseDatedPricing(body.replace("gpt-6.2-astra | $8.00", "gpt-6.2-astra | -"));
  const astra = missing.models.find((m) => m.model_id === "gpt-6.2-astra");
  expect(astra?.price_facts.filter((f) => f.conditions.effective_from)).toHaveLength(9);
  expect(repairCandidates(missing)[0]?.message).toContain("Standard amount");

  const start = body.indexOf("\nStandard\n");
  const ultra = body.indexOf("\nUltrafast\n");
  const end = body.indexOf("Regional processing");
  const swapped =
    body.slice(0, start) + body.slice(ultra, end) + body.slice(start, ultra) + body.slice(end);
  const changed = parseDatedPricing(
    swapped.replace("gpt-6.2-astra | $24.00", "gpt-6.2-astra | $25.00").replace("6×", "5×"),
  );
  const input = changed.models
    .find((m) => m.model_id === "gpt-6.2-astra")
    ?.price_facts.filter(
      (f) =>
        f.meter === "input_text" &&
        f.conditions.context_max_tokens === 272000 &&
        f.conditions.service_tier === "ultrafast",
    );
  expect(input?.map((f) => Number(f.price)).sort((a, b) => a - b)).toEqual([25, 40]);
  expect(repairCandidates(changed)).toEqual([]);
});

it("routes a missing active or upcoming Ultrafast panel or model row to one repair", async () => {
  const body = await readDatedPricing();
  const withoutPromotion = body.replace(
    /### Ultrafast promotion pricing data\n\n(?:\|[^\n]+\n)+/,
    "",
  );
  const withoutSolList = body.replace(/^\| gpt-6\.2-sol +\| \$12\.00 +\| \$60\.00[^\n]*\n/m, "");
  const withoutPanels = withoutPromotion.replace(
    /### Ultrafast list pricing data\n\n(?:\|[^\n]+\n)+/,
    "",
  );
  for (const [pricing, samples, remainingSolRates] of [
    [
      withoutPromotion,
      ["Ultrafast promotion pricing data: missing priced rows for gpt-6.2-astra, gpt-6.2-sol"],
      20,
    ],
    [withoutSolList, ["Ultrafast list pricing data: missing priced rows for gpt-6.2-sol"], 20],
    [withoutPanels, ["Ultrafast promotion pricing data", "Ultrafast list pricing data"], 10],
    [
      withoutPanels.replace("February 28, 2027", "February 27, 2027"),
      ["Unresolved Ultrafast transition"],
      10,
    ],
  ] as const) {
    const result = parseDatedPricing(pricing);
    expect(
      result.models.find(({ model_id }) => model_id === "gpt-6.2-sol")?.price_facts,
    ).toHaveLength(remainingSolRates);
    const repairs = repairCandidates(result);
    expect(repairs).toHaveLength(1);
    expect(repairs[0]?.trigger).toBe("source_pricing_structure");
    for (const sample of samples) expect(repairs[0]?.message).toContain(sample);
  }
  expect(repairCandidates(parseDatedPricing(body))).toEqual([]);
  expect(repairCandidates(parseDatedPricing(withoutPromotion, "2027-03-01T08:00:00.000Z"))).toEqual(
    [],
  );
  expect(
    repairCandidates(parseDatedPricing(withoutSolList, "2027-03-01T08:00:00.000Z")),
  ).toHaveLength(1);
});

it("retains both native write lifetimes and context bands as rate conditions", () => {
  const result = parse(
    [
      "Flagship models",
      "Standard",
      "| Model | Short context input | Short context output | Short context cached input | Short context 30m write | Short context 12h write | Long context input | Long context output | Long context cached input | Long context 30m write | Long context 12h write |",
      "| --- | --- | --- | --- | --- | --- | --- | --- | --- | --- | --- |",
      "| gpt-test | $2.00 | $10.00 | $0.10 | $2.50 | $5.00 | $4.00 | $15.00 | $0.20 | $5.00 | $10.00 |",
    ].join("\n"),
  );
  expect(result.models[0]?.price_facts).toHaveLength(10);
  expect(result.models[0]?.raw_price_facts).toEqual([]);
  expect(
    result.models[0]?.price_facts
      .filter(({ meter }) => meter === "cache_write_text")
      .map(({ price, conditions }) => [
        price,
        conditions.cache_ttl_seconds,
        conditions.context_max_tokens,
        conditions.context_min_tokens,
      ]),
  ).toEqual([
    ["2.50", 1800, 272000, undefined],
    ["5.00", 43200, 272000, undefined],
    ["5.00", 1800, undefined, 272001],
    ["10.00", 43200, undefined, 272001],
  ]);
  const partition = validatedPricing(result, result.source);
  const offer = partition.books[0]?.offers.find(({ offer_key }) => offer_key === "sync");
  expect(offer).toBeDefined();
  const writes = offer?.terms.filter(
    (term) => term.kind === "rate" && term.meter.value === "cache_write_text",
  );
  expect(writes).toHaveLength(1);
  expect(
    writes
      ?.flatMap((term) => (term.kind === "rate" ? term.variants : []))
      .every((variant) =>
        variant.applicability.any_of.every(({ all_of }) =>
          all_of.some(({ dimension }) => dimension.value === "cache_ttl_seconds"),
        ),
      ),
  ).toBe(true);
  expect(
    writes
      ?.flatMap((term) => (term.kind === "rate" ? term.variants : []))
      .every((variant) => variant.charge_binding?.quantity_methods === undefined),
  ).toBe(true);
});

it.each([
  ["| Model | Input | Output | Cached input |", "| gpt-test | $2 | $10 | $0.1 |"],
  ["| Model | Cached input | Output | Input |", "| gpt-test | $0.1 | $10 | $2 |"],
])("binds reordered text columns by their owned labels: %s", (headers, row) => {
  const result = parse(
    ["Flagship models", "Standard", headers, "| --- | --- | --- | --- |", row].join("\n"),
  );
  expect(result.models[0]?.price_facts.map(({ meter, price }) => [meter, price])).toEqual([
    ["input_text", "2"],
    ["cache_read_text", "0.1"],
    ["output_text", "10"],
  ]);
});

it("preserves an unreviewed write lifetime with its context and admits it to repair", () => {
  const result = parse(
    [
      "Flagship models",
      "Standard",
      "| Model | Short context input | Long context 24h write |",
      "| --- | --- | --- |",
      "| gpt-test | $2 | $8 |",
    ].join("\n"),
  );
  expect(result.models[0]?.raw_price_facts).toEqual([
    expect.objectContaining({
      reason: "unknown_meter",
      conditions: { service_tier: "standard", context_min_tokens: 272001 },
      raw: expect.objectContaining({ amount: "$8" }),
    }),
  ]);
  expect(result.report.reason_counts?.unsupported_pricing_cell_preserved).toBe(1);
});

async function parseCards(change: (body: string) => string) {
  const { source, provider } = fixtureSource("openai-overview");
  const body = await readFile(
    new URL("./fixtures/openai/current-price-cards.json", import.meta.url),
    "utf8",
  );
  const bundle = z
    .object({
      index: z.object({ url: z.string(), body: z.string() }),
      documents: z.array(z.object({ url: z.string(), body: z.string() })),
    })
    .parse(JSON.parse(body));
  const doc = bundle.documents.find(({ url }) => url.endsWith("gpt-6-sol"));
  if (doc === undefined) throw new Error("Missing Sol fixture");
  doc.body = change(doc.body);
  const items: PricingReconciliationItem[] = [];
  const result = parseSource({
    provider,
    source,
    body: JSON.stringify(bundle),
    observedAt,
    catalogModels: ["gpt-6-sol", "gpt-live-1"].map((id) =>
      baseModel({ providerId: "openai", id, name: id, sourceId: "openai-models", observedAt }),
    ),
    onPricingReconciliation: (item) => items.push(item),
  });
  return {
    ...result,
    items,
    source,
    report: sourcePricingReconciliation(result.models, items, true),
  };
}

describe("OpenAI speech and audio pricing tables", () => {
  const speechPricing = (header: string, ...rows: string[]) =>
    [
      "Speech and transcription",
      "",
      "### Grouped Pricing Table data",
      header,
      header.replace(/[^|]+/g, " --- "),
      ...rows,
    ].join("\n");
  const speechTable = (...rows: string[]) =>
    speechPricing("| Model | Details | Input | Output | Estimated cost |", ...rows);
  const splitSpeechHeader =
    "| Model | Use case | Audio input | Text input | Text output | Estimated cost |";

  it.each(["Details", "Modality"])(
    "binds %s speech rates without filling unquoted cells",
    (label) => {
      const result = parse(
        speechPricing(
          `| Model | ${label} | Input | Output | Estimated cost |`,
          "| gpt-audio-mini | Audio | $10.00 | $20.00 | - |",
          "| gpt-audio-mini | Text | $0.60 | $2.40 | - |",
          "| gpt-4o-mini-tts | Audio | - | $12.00 | - |",
          "| gpt-4o-mini-tts | Text | $0.60 | - | - |",
          "| tts-1 | Text | $15.00 / 1M characters | - | - |",
        ),
      );
      const rates = (id: string) =>
        result.models
          .find(({ model_id }) => model_id === id)
          ?.price_facts.map(({ meter, price, unit }) => [meter, price, unit])
          .sort();
      expect(rates("gpt-audio-mini")).toEqual([
        ["input_audio", "10.00", "million_tokens"],
        ["input_text", "0.60", "million_tokens"],
        ["output_audio", "20.00", "million_tokens"],
        ["output_text", "2.40", "million_tokens"],
      ]);
      expect(rates("gpt-4o-mini-tts")).toEqual([
        ["input_text", "0.60", "million_tokens"],
        ["output_audio", "12.00", "million_tokens"],
      ]);
      expect(rates("tts-1")).toEqual([["output_audio", "15.00", "million_characters"]]);
      expect(result.report.reason_counts).toEqual({
        pricing_cell_bound: 7,
        pricing_cell_not_quoted: 8,
      });
    },
  );

  it("binds split transcription columns and keeps mixed-row estimates informational", () => {
    const body = speechPricing(
      splitSpeechHeader,
      "| gpt-realtime-translate | Live translation | - | - | - | $0.034 / minute |",
      "| gpt-4o-mini-transcribe | Transcription | $3.00 | $1.25 | $5.00 | $0.003 / minute |",
      "| Whisper | Transcription | - | - | - | $0.006 / minute |",
    );
    const result = parse(body, observedAt, [
      baseModel({
        providerId: "openai",
        id: "whisper-1",
        name: "Whisper",
        sourceId: "openai-models",
        observedAt,
      }),
    ]);
    const model = (id: string) => result.models.find(({ model_id }) => model_id === id);
    const conditions = { service_tier: "standard" };
    const rate = (meter: string, price: string, unit: string, raw_unit: string) =>
      expect.objectContaining({
        meter,
        price,
        unit,
        raw_price: price,
        raw_unit,
        currency: "USD",
        conditions,
        source_ref: "openai-pricing",
      });
    const mini = model("gpt-4o-mini-transcribe");
    expect(mini?.price_facts).toEqual([
      rate("input_audio", "3.00", "million_tokens", "per 1M tokens"),
      rate("input_text", "1.25", "million_tokens", "per 1M tokens"),
      rate("output_text", "5.00", "million_tokens", "per 1M tokens"),
    ]);
    expect(mini?.price_facts.map(({ charge_binding }) => charge_binding?.signal.value)).toEqual([
      undefined,
      "uncached_input_text_tokens",
      "output_text_tokens",
    ]);
    expect(mini?.raw_price_facts).toEqual([
      {
        term_key: "transcription:estimate",
        impact: "informational",
        reason: "unknown_applicability",
        source_ref: "openai-pricing",
        conditions,
        raw: {
          label: "Estimated cost",
          fragment: "$0.003 / minute",
          amount: "0.003",
          unit: "minute",
          denomination: "USD",
        },
      },
    ]);
    expect(model("gpt-realtime-translate")?.price_facts).toEqual([
      rate("input_audio", "0.034", "minute", "per minute"),
    ]);
    expect(model("whisper-1")?.price_facts).toEqual([
      rate("input_audio", "0.006", "minute", "per minute"),
    ]);
    const partition = validatedPricing(result, result.source);
    const translation = partition.books.find(({ scope }) =>
      scope.model_refs.includes("openai/gpt-realtime-translate"),
    );
    expect(translation?.offers.flatMap(({ terms }) => terms)).toContainEqual(
      expect.objectContaining({
        kind: "rate",
        term_key: "transcription",
        variants: [
          expect.objectContaining({
            price: {
              value: { numerator: "17", denominator: "30000" },
              denomination: { kind: "fiat", currency: "USD" },
              per: { factors: [{ unit: { namespace: "kmodels", value: "second" }, power: 1 }] },
            },
          }),
        ],
      }),
    );
    expect(repairCandidates(result)).toEqual([]);
    expect(() => parse(body.replace("Speech and transcription", "Audio understanding"))).toThrow(
      "OpenAI pricing contained no admitted facts",
    );
  });

  it("does not infer split-row duration pricing from malformed native cells or ambiguous estimates", () => {
    const result = parse(
      speechPricing(
        splitSpeechHeader,
        "| gpt-4o-transcribe | Transcription | $6.00 / minute | - | - | $0.006 / minute |",
        "| gpt-transcribe | Transcription | - | - | - | $0.0045 |",
        "| gpt-live-transcribe | Unreviewed | - | - | - | $0.017 / minute |",
      ),
    );
    expect(result.models.flatMap(({ price_facts }) => price_facts)).toEqual([]);
    expect(result.report.reason_counts).toMatchObject({
      unsupported_pricing_cell_preserved: 3,
      price_estimate_not_billing_basis: 1,
    });
  });

  it("assembles minute-only rates and retains unlabelled native token modalities as raw", () => {
    const result = parse(
      speechTable(
        "| gpt-realtime-translate | Live translation | - | - | $0.034 / minute |",
        "| gpt-live-transcribe | Live transcription | - | - | $0.017 / minute |",
        "| gpt-4o-transcribe-diarize | Transcription + diarization | $2.50 | $10.00 | $0.006 / minute |",
      ),
    );
    const partition = validatedPricing(result, result.source);
    for (const [id, amount] of [
      ["gpt-realtime-translate", "0.034"],
      ["gpt-live-transcribe", "0.017"],
    ]) {
      expect(result.models.find(({ model_id }) => model_id === id)?.price_facts).toEqual([
        expect.objectContaining({ meter: "input_audio", price: amount, unit: "minute" }),
      ]);
      const book = partition.books.find(({ scope }) => scope.model_refs.includes(`openai/${id}`));
      expect(book?.offers.flatMap(({ terms }) => terms)).toContainEqual(
        expect.objectContaining({ kind: "rate", term_key: "transcription" }),
      );
    }
    const diarize = result.models.find(({ model_id }) => model_id === "gpt-4o-transcribe-diarize");
    expect(diarize?.price_facts).toEqual([]);
    expect(diarize?.raw_price_facts).toHaveLength(3);
    expect(diarize?.raw_price_facts).toContainEqual(
      expect.objectContaining({
        term_key: "transcription:estimate",
        impact: "informational",
        raw: expect.objectContaining({ amount: "0.006", unit: "minute" }),
      }),
    );
    for (const [direction, amount] of [
      ["Input", "$2.50"],
      ["Output", "$10.00"],
    ]) {
      expect(diarize?.raw_price_facts).toContainEqual(
        expect.objectContaining({
          reason: "unknown_meter",
          raw: expect.objectContaining({
            label: `Transcription + diarization: ${direction}`,
            amount,
            unit: "per 1M tokens",
          }),
        }),
      );
    }
    expect(result.report.reason_counts).toMatchObject({
      price_estimate_not_billing_basis: 1,
      transcription_token_modality_not_published: 2,
    });
    expect(repairCandidates(result)).toEqual([]);
  });

  it("does not guess units, modalities or replacement duration prices", () => {
    const result = parse(
      speechTable(
        "| gpt-4o-transcribe | Transcription | EUR 2 | $10 / minute | $0.006 / minute |",
        "| gpt-transcribe | Transcription | - | - | $0.0045 |",
        "| gpt-audio-mini | Unreviewed | $10.00 | - | - |",
      ),
    );
    expect(result.models.flatMap(({ price_facts }) => price_facts)).toEqual([]);
    expect(result.report.reason_counts).toMatchObject({
      unsupported_pricing_cell_preserved: 4,
      price_estimate_not_billing_basis: 1,
    });
    expect(result.report.reason_counts?.transcription_token_modality_not_published).toBeUndefined();
    expect(repairCandidates(result)[0]?.message).toContain("unsupported_pricing_cell_preserved: 4");
  });

  it("binds only short-context Standard audio inputs when the adjacent note agrees", () => {
    const table = [
      "Audio understanding",
      "### Grouped Pricing Table data",
      "| Model | Modality | Input | Cached input |",
      "| --- | --- | --- | --- |",
      "| gpt-6.3-astra | Audio | $8.00 | $0.40 |",
    ].join("\n");
    const note = "Prices are per 1M tokens at the [Standard rate for short context](#text-tokens).";
    const result = parse(`${table}\n\n${note}`);
    expect(result.models[0]?.price_facts).toEqual([
      expect.objectContaining({
        meter: "input_audio",
        price: "8.00",
        unit: "million_tokens",
        conditions: { service_tier: "standard", context_max_tokens: 272000 },
      }),
      expect.objectContaining({
        meter: "cache_read_audio",
        price: "0.40",
        unit: "million_tokens",
        conditions: { service_tier: "standard", context_max_tokens: 272000 },
      }),
    ]);
    validatedPricing(result, result.source);
    for (const unsupported of [
      table,
      `${table}\n\n${note.replace("short context", "long context")}`,
      `${table.replace("Audio understanding", "Audio understanding\nBatch")}\n\n${note}`,
    ]) {
      const control = parse(`${tokenTable("$1", "$2")}\n\n${unsupported}`);
      expect(control.models.map(({ model_id }) => model_id)).toEqual(["gpt-test"]);
      expect(control.report.reason_counts?.unreviewed_pricing_table).toBe(1);
    }
  });
});

describe("OpenAI source pricing evidence", () => {
  it("rejects a service-only page whose pricing positions contain no quote", () => {
    const { provider, source } = fixtureSource();
    expect(() =>
      parseSource({
        provider,
        source,
        observedAt,
        catalogModels: [],
        body: "Tools\n| Tool | Details | Pricing |\n| --- | --- | --- |\n| Web search | Web search (all models) | - |",
      }),
    ).toThrow("contained no admitted facts");
  });

  it("keeps a service-only price source without inventing a model carrier", () => {
    const { provider, source } = fixtureSource();
    const result = parseSource({
      provider,
      source,
      observedAt,
      catalogModels: [],
      body: "Tools\n| Tool | Details | Pricing |\n| --- | --- | --- |\n| Web search | Web search (all models) | $10 / 1k calls |",
    });
    expect(result.models).toEqual([]);
    expect(result.commercial_facts).toEqual([
      expect.objectContaining({
        resource_key: "web-search",
        model_refs: [],
        price_facts: [expect.objectContaining({ price: "10", unit: "thousand_events" })],
      }),
    ]);
    const partition = assembleParsedProviderPricing(
      "openai",
      observedAt,
      [{ source, ...result }],
      [],
    );
    expect(partition?.books).toEqual([
      expect.objectContaining({
        book_key: "service:web-search",
        scope: expect.objectContaining({ kind: "provider_resource", model_refs: [] }),
      }),
    ]);
  });

  it.each(["$2", "EUR 2"])("counts the same two source cells for %s", (output) => {
    const { report, models } = parse(tokenTable("$1", output));
    expect(report.basis).toBe("source_item");
    expect(report.observed_items).toBe(2);
    if (output !== "$2")
      expect(models[0]?.raw_price_facts).toContainEqual(
        expect.objectContaining({
          impact: "base_price",
          raw: expect.objectContaining({ amount: "EUR 2", meter: "output_text" }),
        }),
      );
  });

  it("preserves raw cell scope through canonical assembly", () => {
    const modelsSource = parse(
      [
        "Flagship models",
        "Standard",
        "| Model | Short context input | Short context output | Long context input | Long context output |",
        "| --- | --- | --- | --- | --- |",
        "| gpt-test | $1 | $2 | $3 | EUR 9 |",
      ].join("\n"),
    );
    const { source } = modelsSource;
    const partition = validatedPricing(modelsSource, source);
    expect(
      partition?.books[0]?.offers
        .flatMap(({ terms }) => terms)
        .filter((term) => term.kind === "raw")
        .flatMap(({ variants }) => variants),
    ).toContainEqual(
      expect.objectContaining({
        impact: "base_price",
        observations: expect.arrayContaining([
          expect.objectContaining({ raw: expect.objectContaining({ amount: "EUR 9" }) }),
        ]),
        possible_scope: expect.objectContaining({
          any_of: expect.arrayContaining([
            expect.objectContaining({
              all_of: expect.arrayContaining([
                expect.objectContaining({
                  kind: "decimal_range",
                  lower: { value: "272001", inclusive: true },
                }),
              ]),
            }),
          ]),
        }),
      }),
    );
  });

  it("does not replace malformed native token pricing with an estimated duration rate", () => {
    const { models } = parse(
      [
        "Transcription models",
        "| Model | Use case | Input | Output | Estimated cost |",
        "| --- | --- | --- | --- | --- |",
        "| gpt-test | Transcription | EUR 2 | - | $0.006 / minute |",
      ].join("\n"),
    );
    expect(models[0]?.price_facts).toEqual([]);
    expect(models[0]?.raw_price_facts).toContainEqual(
      expect.objectContaining({ raw: expect.objectContaining({ amount: "EUR 2" }) }),
    );
  });

  it("does not reinterpret a token-column denominator from a conflicting cell suffix", () => {
    const { models } = parse(tokenTable("$2 / minute", "$3"));
    expect(models[0]?.price_facts).not.toContainEqual(
      expect.objectContaining({ meter: "input_text" }),
    );
    expect(models[0]?.raw_price_facts).toContainEqual(
      expect.objectContaining({
        reason: "unknown_unit",
        raw: expect.objectContaining({ amount: "$2 / minute", unit: "per 1M tokens" }),
      }),
    );
  });

  it("does not infer an audio meter from an unreadable modality", () => {
    const { models } = parse(
      [
        "Realtime and audio generation models",
        "| Model | Modality | Input | Cached input | Output |",
        "| --- | --- | --- | --- | --- |",
        "| gpt-test | Unreviewed | $2 / minute | - | - |",
      ].join("\n"),
    );
    expect(models[0]?.price_facts).toEqual([]);
    expect(models[0]?.raw_price_facts).toContainEqual(
      expect.objectContaining({
        reason: "unknown_meter",
        raw: expect.objectContaining({ amount: "$2 / minute" }),
      }),
    );
  });

  it("keeps an explicit free output partition", () => {
    const { models } = parse(tokenTable("$1", "Free"));
    expect(models[0]?.price_facts).toContainEqual(
      expect.objectContaining({ meter: "output_text", price: "0", raw_price: "Free" }),
    );
    expect(models[0]?.pricing_state).toBe("numeric");
  });

  it("does not turn a free input cell into a model-wide free state", () => {
    const { models } = parse(tokenTable("Free", "-"));
    expect(models[0]?.pricing_state).toBe("numeric");
    expect(models[0]?.price_facts).toContainEqual(
      expect.objectContaining({
        meter: "input_text",
        price: "0",
        raw_price: "Free",
      }),
    );
  });

  it("preserves a Free quote when regional applicability cannot be established", () => {
    const modelsSource = parse(tokenTable("Free", "$3").replace("Standard", "Fast"));
    const { models, report, source } = modelsSource;
    expect(report.observed_items).toBe(2);
    expect(report.disposition_counts.raw).toBe(2);
    expect(models[0]?.raw_price_facts).toContainEqual(
      expect.objectContaining({
        conditions: { service_tier: "fast", context_max_tokens: 272000 },
        raw: expect.objectContaining({ amount: "Free", unit: "per 1M tokens" }),
      }),
    );
    validatedPricing(modelsSource, source);
  });

  it.each([
    ["File search", "Tool call", "EUR 2 / 1k calls", "unknown_amount"],
    ["File search", "Tool call", "$2 / 1M calls", "unknown_unit"],
    ["Web search", "Web search (all models)", "EUR 10 / 1k calls", "unknown_amount"],
  ])("preserves unsupported %s invocation prices (%s, %s)", (tool, details, price, reason) => {
    const modelsSource = parse(
      tokenTable("$1", "$2") +
        "\n\nTools\n" +
        [
          "| Tool | Details | Pricing |",
          "| --- | --- | --- |",
          `| ${tool} | ${details} | ${price} |`,
        ].join("\n"),
    );
    const { source, report } = modelsSource;
    expect(report.observed_items).toBe(3);
    expect(report.disposition_counts.unsupported).toBe(1);
    expect(report.diagnostic_count).toBe(1);
    expect(
      (modelsSource.commercial_facts ?? []).flatMap(({ raw_price_facts }) => raw_price_facts),
    ).toContainEqual(
      expect.objectContaining({ reason, raw: expect.objectContaining({ fragment: price }) }),
    );
    expect(() => validatedPricing(modelsSource, source)).not.toThrow();
  });

  it("counts each declared container capacity and preserves an unreadable sibling", () => {
    const modelsSource = parse(
      tokenTable("$1", "$2") +
        "\n\nTools\n" +
        [
          "| Tool | Details | Pricing |",
          "| --- | --- | --- |",
          "| Containers | Hosted Shell and Code Interpreter | 1 GB $0.03, 4 GB EUR 0.12, 16 GB $0.48, 64 GB $1.92 per 20-minute session per container. |",
        ].join("\n"),
    );
    const { report } = modelsSource;
    expect(report.observed_items).toBe(6);
    const container = (modelsSource.commercial_facts ?? []).find(
      ({ resource_key }) => resource_key === "containers",
    );
    expect(container?.price_facts).toHaveLength(3);
    expect(container?.raw_price_facts).toContainEqual(
      expect.objectContaining({
        conditions: { capacity: "4 GiB" },
        raw: expect.objectContaining({ amount: "EUR 0.12" }),
      }),
    );
  });

  it("counts each declared container capacity when the sentence has no terminal period", () => {
    const modelsSource = parse(
      tokenTable("$1", "$2") +
        "\n\nTools\n" +
        [
          "| Tool | Details | Pricing |",
          "| --- | --- | --- |",
          "| Containers | Hosted Shell and Code Interpreter | 1 GB $0.03, 4 GB $0.12, 16 GB $0.48, 64 GB $1.92 per 20-minute session per container |",
        ].join("\n"),
    );
    const { report } = modelsSource;
    expect(report.reason_counts?.unsupported_pricing_cell_preserved).toBeUndefined();
    const container = (modelsSource.commercial_facts ?? []).find(
      ({ resource_key }) => resource_key === "containers",
    );
    expect(container?.price_facts).toHaveLength(4);
    expect(container?.price_facts.map(({ conditions }) => conditions.capacity)).toEqual([
      "1 GiB",
      "4 GiB",
      "16 GiB",
      "64 GiB",
    ]);
    expect(container?.raw_price_facts).toEqual([]);
  });

  it("keeps malformed fine-tuned inference evidence in its service book", () => {
    const modelsSource = parse(
      [
        "Finetuning",
        "Standard",
        "| Model | Training | Input | Cached input | Output |",
        "| --- | --- | --- | --- | --- |",
        "| gpt-test | $5 | EUR 2 | - | $3 |",
      ].join("\n"),
    );
    const { source, report } = modelsSource;
    expect(report.observed_items).toBe(4);
    const service = (modelsSource.commercial_facts ?? [])[0];
    expect(service?.raw_price_facts).toContainEqual(
      expect.objectContaining({
        raw: expect.objectContaining({ amount: "EUR 2", meter: "input_text" }),
        conditions: { service_tier: "standard", account_eligibility: "default" },
      }),
    );
    expect(() => validatedPricing(modelsSource, source)).not.toThrow();
  });

  it.each([
    ["Free", "$2"],
    ["$2", "Free"],
  ])("keeps Free and paid conflicts in either order (%s, %s)", (first, second) => {
    const modelsSource = parse(tokenTable(first, "$3") + "\n| gpt-test | " + second + " | $3 |");
    const { source } = modelsSource;
    const partition = validatedPricing(modelsSource, source);
    const input = partition?.books[0]?.offers
      .flatMap(({ terms }) => terms)
      .find(({ term_key }) => term_key === "input_text");
    expect(input).toMatchObject({ kind: "rate", variants: [] });
    if (input?.kind !== "rate") throw new Error("Missing input term");
    expect(
      input.raw_variants.flatMap(({ observations }) => observations.map(({ raw }) => raw.amount)),
    ).toEqual(expect.arrayContaining(["Free", "2"]));
  });

  it("preserves a bad HTML cell while counting actual card cells", async () => {
    const modelsSource = await parseCards((body) => body.replace("$10.00", "EUR 10"));
    const { models, report, source } = modelsSource;
    expect(report).toMatchObject({
      basis: "source_item",
      // Four Sol prices, two explicit multiplier rules, and one Live price.
      observed_items: 7,
    });
    expect(models.find(({ model_id }) => model_id === "gpt-6-sol")?.raw_price_facts).toContainEqual(
      expect.objectContaining({
        raw: expect.objectContaining({ amount: "EUR 10", meter: "output_text" }),
      }),
    );
    expect(() => validatedPricing(modelsSource, source)).not.toThrow();
  });

  it.each([
    ["Per 1M tokens", "Per 1B tokens", "unknown_unit"],
    ["<div>Output</div>", "<div>Unreviewed charge</div>", "unknown_meter"],
  ])("keeps HTML drift local (%s)", async (before, after, reason) => {
    const { models, report } = await parseCards((body) => body.replace(before, after));
    expect(report.observed_items).toBe(7);
    expect(models.find(({ model_id }) => model_id === "gpt-6-sol")?.raw_price_facts).toContainEqual(
      expect.objectContaining({ reason, raw: expect.objectContaining({ amount: "$10.00" }) }),
    );
    expect(models.find(({ model_id }) => model_id === "gpt-live-1")?.price_facts).toHaveLength(1);
  });

  it("counts derived HTML context rates once per source rule", async () => {
    const { models, report } = await parseCards((body) => body);
    expect(report.observed_items).toBe(7);
    expect(report.disposition_counts).toMatchObject({ normalized: 6, excluded: 1 });
    expect(models.find(({ model_id }) => model_id === "gpt-6-sol")?.price_facts).toHaveLength(8);
  });

  it("keeps HTML quotes raw when a tier switch loses its state", async () => {
    const { models, report } = await parseCards((body) =>
      body.replace(
        "<div>Text tokens</div><div>",
        "<div>Text tokens</div><div><button role='switch'></button>",
      ),
    );
    expect(report.observed_items).toBe(7);
    const sol = models.find(({ model_id }) => model_id === "gpt-6-sol");
    expect(sol?.price_facts).toEqual([]);
    expect(sol?.raw_price_facts).toContainEqual(
      expect.objectContaining({
        reason: "unknown_applicability",
        conditions: {},
        raw: expect.objectContaining({ amount: "$10.00" }),
      }),
    );
  });
});
