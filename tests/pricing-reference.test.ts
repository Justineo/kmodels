import { describe, expect, it } from "vite-plus/test";
import { mergeGroupPricingCells } from "../src/catalog/model-groups.ts";
import {
  pricingBookId,
  pricingOfferId,
  pricingTermId,
} from "../src/catalog/pricing-identifiers.ts";
import {
  emptyPricingCatalog,
  type PriceApplicability,
  type PriceCondition,
  type PriceDimension,
  type PriceRateTerm,
  type PricingCatalog,
  type PricingOffer,
  type StandardPriceMeter,
  type UnitPrice,
} from "../src/catalog/pricing-schema.ts";
import { projectPricingTableSummary } from "../src/catalog/pricing-reference.ts";
import { websiteCoreAssets } from "../src/catalog/website-core.ts";
import { websitePublication } from "../src/catalog/website-data.ts";
import { parseWebsiteCatalog } from "../src/catalog/website-runtime.ts";
import { unknownCapabilities, type Catalog, type ProviderModel } from "../src/catalog/schema.ts";

const observedAt = "2026-12-06T01:03:00.926Z";

const sourceRef = "https://example.com/pricing";

const sourceObservation = {
  source_ref: sourceRef,
  locator: { kind: "table" as const, value: "models" },
  raw: { label: "example" },
};

const tokenUnit = {
  factors: [{ unit: { namespace: "kmodels" as const, value: "token" as const }, power: 1 }],
};

function usdPerMillion(numerator: string, denominator = "1000000"): UnitPrice {
  return {
    value: { numerator, denominator },
    denomination: { kind: "fiat", currency: "USD" },
    per: tokenUnit,
  };
}

function eurPerMillion(numerator: string): UnitPrice {
  return {
    value: { numerator, denominator: "1000000" },
    denomination: { kind: "fiat", currency: "EUR" },
    per: tokenUnit,
  };
}

function catPred(
  dimension: Extract<PriceDimension, { namespace: "kmodels" }>["value"],
  values: string[],
  valueProviderId?: string,
): Extract<PriceCondition, { kind: "categorical" }> {
  return {
    kind: "categorical",
    dimension: { namespace: "kmodels", value: dimension },
    values: values.map((value) =>
      valueProviderId === undefined
        ? { namespace: "kmodels", value }
        : { namespace: "provider", provider_id: valueProviderId, value },
    ),
  };
}

function app(...clauses: PriceApplicability["any_of"][number]["all_of"][]): PriceApplicability {
  return { any_of: clauses.map((all_of) => ({ all_of })) };
}

function rateTerm(
  id: string,
  meter: StandardPriceMeter,
  variants: Array<{
    price: UnitPrice;
    applicability?: PriceApplicability;
    validity?: PriceRateTerm["variants"][number]["validity"];
  }>,
  rawVariants: PriceRateTerm["raw_variants"] = [],
): PriceRateTerm {
  return {
    id: pricingTermId(pricingOfferId(pricingBookId("acme", "book"), "offer"), "rate", id),
    term_key: id,
    kind: "rate",
    meter: { namespace: "kmodels", value: meter },
    source_refs: [sourceRef],
    variants: variants.map(({ price, applicability = app([]), validity }) => ({
      price,
      applicability,
      ...(validity === undefined ? {} : { validity }),
      observations: [{ ...sourceObservation, establishes_applicability: applicability }],
    })),
    raw_variants: rawVariants,
  };
}

function makeModel(overrides: Partial<ProviderModel> = {}): ProviderModel {
  return {
    uid: "acme/model-a",
    provider_id: "acme",
    model_id: "model-a",
    id_kind: "api_id",
    name: "Model A",
    aliases: [],
    tasks: ["text_generation"],
    modalities: { input: ["text"], output: ["text"] },
    capabilities: unknownCapabilities(),
    limits: {},
    status: "active",
    release_stage: "stable",
    replacement_model_ids: [],
    scope: "global_catalog",
    account_availability: "unknown",
    first_seen_at: observedAt,
    last_seen_at: observedAt,
    observed_at: observedAt,
    source_refs: [sourceRef],
    ...overrides,
  };
}

function makePricing(
  offers: PricingOffer[],
  providerId = "acme",
  modelRef = "acme/model-a",
): PricingCatalog {
  return {
    ...emptyPricingCatalog(),
    provider_vocabularies: [{ provider_id: providerId, atoms: [] }],
    provider_snapshots: [
      {
        provider_id: providerId,
        observed_at: observedAt,
        publication: "fresh",
      },
    ],
    books: [
      {
        id: pricingBookId(providerId, `model:${modelRef}`),
        book_key: `model:${modelRef}`,
        provider_id: providerId,
        scope: { kind: "models", model_refs: [modelRef] },
        source_refs: [sourceRef],
        scope_observations: [],
        resource_edges: [],
        offers,
      },
    ],
  };
}

function projectOffer(offer: PricingOffer, model = makeModel()) {
  return projectPricingTableSummary(makePricing([offer], model.provider_id, model.uid), model);
}

function makeOffer(
  id: string,
  terms: PricingOffer["terms"],
  overrides: Partial<PricingOffer> = {},
): PricingOffer {
  return {
    id: pricingOfferId(pricingBookId("acme", "book"), id),
    offer_key: id,
    billing_mode: { namespace: "kmodels", value: "usage" },
    source_refs: [sourceRef],
    states: [],
    enrollment: [],
    settlement: [],
    terms,
    relations: [],
    ...overrides,
  };
}

describe("projectPricingTableSummary", () => {
  it("preserves exact unconditional rates without adding reference conditions", () => {
    const offer = makeOffer("public", [
      rateTerm("input", "input_text", [{ price: usdPerMillion("2") }]),
      rateTerm("output", "output_text", [{ price: usdPerMillion("8") }]),
    ]);
    const summary = projectOffer(offer);

    expect(summary.representative).toBe(true);
    expect(summary.reference).toBe(false);
    expect(summary.appliedConditions).toEqual([]);
    expect(summary.input).toMatchObject({ kind: "exact", cell: { amount: "$2" } });
    expect(summary.cache).toBeUndefined();
    expect(summary.output).toMatchObject({ kind: "exact", cell: { amount: "$8" } });
  });

  it("keeps an ambiguous first meter conditional even when its terms agree on price", () => {
    const offer = makeOffer("usage", [
      rateTerm("text-a", "input_text", [{ price: usdPerMillion("2") }]),
      rateTerm("text-b", "input_text", [{ price: usdPerMillion("2") }]),
      rateTerm("audio", "input_audio", [{ price: usdPerMillion("5") }]),
      rateTerm("output", "output_text", [{ price: usdPerMillion("8") }]),
    ]);
    const summary = projectOffer(offer);
    expect(summary.input).toEqual({
      kind: "varies",
      description: "Input price varies by request context.",
    });
    expect(summary.output).toMatchObject({ kind: "exact", cell: { amount: "$8" } });
  });

  it("applies reference conditions across execution, tier, short context, and global routing", () => {
    const shortBucket = {
      kind: "decimal_range" as const,
      dimension: { namespace: "kmodels" as const, value: "context_tokens" as const },
      upper: { value: "200000", inclusive: true },
      unit: tokenUnit,
    };
    const longBucket = {
      kind: "decimal_range" as const,
      dimension: { namespace: "kmodels" as const, value: "context_tokens" as const },
      lower: { value: "200001", inclusive: true },
      unit: tokenUnit,
    };
    const offer = makeOffer("public", [
      rateTerm("input", "input_text", [
        {
          price: usdPerMillion("3"),
          applicability: app([
            catPred("execution", ["request"]),
            catPred("served_service_tier", ["standard"]),
            catPred("inference_geo", ["global"]),
            shortBucket,
          ]),
        },
        {
          price: usdPerMillion("6"),
          applicability: app([
            catPred("execution", ["request"]),
            catPred("served_service_tier", ["standard"]),
            catPred("inference_geo", ["global"]),
            longBucket,
          ]),
        },
        {
          price: usdPerMillion("33", "10000000"),
          applicability: app([
            catPred("execution", ["request"]),
            catPred("served_service_tier", ["standard"]),
            catPred("inference_geo", ["us"]),
            shortBucket,
          ]),
        },
        {
          price: usdPerMillion("5"),
          applicability: app([
            catPred("execution", ["request"]),
            catPred("served_service_tier", ["priority"]),
            catPred("inference_geo", ["global"]),
            shortBucket,
          ]),
        },
        {
          price: usdPerMillion("15", "10000000"),
          applicability: app([catPred("execution", ["batch"]), shortBucket]),
        },
      ]),
      rateTerm("output", "output_text", [
        {
          price: usdPerMillion("15"),
          applicability: app([
            catPred("execution", ["request"]),
            catPred("served_service_tier", ["standard"]),
            catPred("inference_geo", ["global"]),
            shortBucket,
          ]),
        },
        {
          price: usdPerMillion("30"),
          applicability: app([
            catPred("execution", ["request"]),
            catPred("served_service_tier", ["standard"]),
            catPred("inference_geo", ["global"]),
            longBucket,
          ]),
        },
      ]),
    ]);

    const summary = projectOffer(offer);
    expect(summary.representative).toBe(true);
    expect(summary.reference).toBe(true);
    expect(summary.appliedConditions.map(({ label }) => label)).toEqual([
      "Request",
      "Standard tier",
      "Global routing",
      "Short context",
    ]);
    expect(summary.input).toMatchObject({
      kind: "reference",
      cell: { amount: "$3" },
      basis: expect.stringContaining(
        "Reference price (Request · Standard tier · Global routing · Short context)",
      ),
    });
    expect(summary.output).toMatchObject({
      kind: "reference",
      cell: { amount: "$15" },
    });
  });

  it("does not treat synthetic collector default placeholders as provider defaults", () => {
    // Models vercel/bytedance/seedance-2.5 where Tencent lacks a resolution label (collector emits
    // resolution="default" per second) while ByteDance prices 480p/720p per token.
    const offer = makeOffer("public", [
      rateTerm("video", "video_generation", [
        {
          price: {
            value: { numerator: "11722", denominator: "10000" },
            denomination: { kind: "fiat", currency: "USD" },
            per: { factors: [{ unit: { namespace: "kmodels", value: "second" }, power: 1 }] },
          },
          applicability: app([
            catPred("resolution", ["default"], "vercel"),
            catPred("route_provider", ["tencent"], "vercel"),
          ]),
        },
        {
          price: usdPerMillion("5"),
          applicability: app([
            catPred("resolution", ["720p"], "vercel"),
            catPred("route_provider", ["bytedance"], "vercel"),
          ]),
        },
      ]),
    ]);
    const model = makeModel({
      uid: "vercel/bytedance/seedance-2.5",
      provider_id: "vercel",
      tasks: ["video_generation"],
    });
    const summary = projectOffer(offer, model);
    expect(summary.representative).toBe(false);
  });

  it("applies provider-scoped evidenced defaults only for the owning provider", () => {
    const offer = makeOffer("public", [
      rateTerm("image", "image_generation", [
        {
          price: {
            value: { numerator: "4", denominator: "100" },
            denomination: { kind: "fiat", currency: "USD" },
            per: { factors: [{ unit: { namespace: "kmodels", value: "image" }, power: 1 }] },
          },
          applicability: app([catPred("operation", ["prompt_extend=false"], "dashscope")]),
        },
        {
          price: {
            value: { numerator: "8", denominator: "100" },
            denomination: { kind: "fiat", currency: "USD" },
            per: { factors: [{ unit: { namespace: "kmodels", value: "image" }, power: 1 }] },
          },
          applicability: app([catPred("operation", ["prompt_extend=true"], "dashscope")]),
        },
      ]),
    ]);
    const dashscopeModel = makeModel({
      uid: "dashscope/z-image-turbo",
      provider_id: "dashscope",
      tasks: ["image_generation"],
    });
    const dashscopeSummary = projectOffer(offer, dashscopeModel);
    expect(dashscopeSummary.representative).toBe(true);
    expect(dashscopeSummary.output).toMatchObject({
      kind: "reference",
      cell: { amount: "$0.04", displayUnit: "image" },
      basis: expect.stringContaining("Provider default (Prompt expansion off)"),
    });

    const sibling = { ...dashscopeModel, uid: "dashscope/another-image" };
    expect(projectOffer(offer, sibling).representative).toBe(false);
    const otherModel = makeModel({ tasks: ["image_generation"] });
    const otherSummary = projectOffer(offer, otherModel);
    expect(otherSummary.representative).toBe(false);
  });

  it("projects per-slot Varies when Input/Output agree across routes but Cache disagrees", () => {
    const openaiRoute = app([
      catPred("execution", ["request"]),
      catPred("served_service_tier", ["standard"]),
      catPred("route_provider", ["openai"], "vercel"),
    ]);
    const azureRoute = app([
      catPred("execution", ["request"]),
      catPred("served_service_tier", ["standard"]),
      catPred("route_provider", ["azure"], "vercel"),
    ]);
    const batchRoute = app([catPred("execution", ["batch"])]);
    const offer = makeOffer("public", [
      rateTerm("input", "input_text", [
        { price: usdPerMillion("5", "100000000"), applicability: openaiRoute },
        { price: usdPerMillion("5", "100000000"), applicability: azureRoute },
        { price: usdPerMillion("25", "1000000000"), applicability: batchRoute },
      ]),
      rateTerm("cache", "cache_read_text", [
        { price: usdPerMillion("5", "1000000000"), applicability: openaiRoute },
        { price: usdPerMillion("1", "100000000"), applicability: azureRoute },
      ]),
      rateTerm("output", "output_text", [
        { price: usdPerMillion("4", "10000000"), applicability: openaiRoute },
        { price: usdPerMillion("4", "10000000"), applicability: azureRoute },
        { price: usdPerMillion("2", "10000000"), applicability: batchRoute },
      ]),
    ]);

    const model = makeModel({ uid: "vercel/openai/gpt-5-nano", provider_id: "vercel" });
    const summary = projectOffer(offer, model);
    expect(summary.representative).toBe(true);
    expect(summary.input).toMatchObject({ kind: "reference", cell: { amount: "$0.05" } });
    expect(summary.cache).toMatchObject({
      kind: "varies",
      description: expect.stringContaining("Cache price still varies"),
    });
    expect(summary.output).toMatchObject({ kind: "reference", cell: { amount: "$0.4" } });
  });

  it("selects Paid tier across multi-offer Free/Paid mechanisms and fails closed on ambiguous paid offers", () => {
    function accountPlan(value: string): NonNullable<PricingOffer["selection"]>[number] {
      return {
        dimension: "account_plan",
        target: "offer",
        coverage: "complete",
        applicability: app([]),
        alternatives: [{ value: { namespace: "kmodels", value }, applicability: app([]) }],
        excluded_values: [],
        observations: [],
      };
    }
    const plan = accountPlan("paid_tier");
    const freeOffer = makeOffer(
      "free",
      [rateTerm("input", "input_text", [{ price: usdPerMillion("0") }])],
      { selection: [accountPlan("free_tier")] },
    );
    const paidOffer = makeOffer(
      "paid",
      [
        rateTerm("input", "input_text", [{ price: usdPerMillion("125", "100000000") }]),
        rateTerm("output", "output_text", [{ price: usdPerMillion("10") }]),
      ],
      { selection: [plan] },
    );

    const summary = projectPricingTableSummary(makePricing([freeOffer, paidOffer]), makeModel());
    expect(summary.representative).toBe(true);
    expect(summary.appliedConditions).toEqual([{ source: "reference", label: "Paid tier" }]);
    expect(summary.input).toMatchObject({ kind: "reference", cell: { amount: "$1.25" } });
    expect(summary.output).toMatchObject({ kind: "reference", cell: { amount: "$10" } });

    const regional = app([catPred("region", ["eu"])]);
    const invalidPlans: NonNullable<PricingOffer["selection"]> = [
      { ...plan, coverage: "partial" },
      {
        ...plan,
        validity: { from: { value: "2028-01-01T00:00:00.000Z", precision: "datetime" } },
      },
      {
        ...plan,
        validity: {
          from: { value: "2026-01-01T00:00:00.000Z", precision: "datetime" },
          until: { value: "2027-01-01T00:00:00.000Z", precision: "datetime" },
        },
      },
      { ...plan, excluded_values: plan.alternatives.map(({ value }) => value) },
      { ...plan, applicability: regional },
      { ...plan, alternatives: plan.alternatives.map((a) => ({ ...a, applicability: regional })) },
      {
        ...plan,
        alternatives: plan.alternatives.map((a) => ({
          ...a,
          value: { namespace: "provider" as const, provider_id: "acme", value: "paid_tier" },
        })),
      },
    ];
    for (const scoped of invalidPlans) {
      const conditional = { ...paidOffer, selection: [scoped] };
      expect(
        projectPricingTableSummary(makePricing([freeOffer, conditional]), makeModel())
          .representative,
        JSON.stringify(scoped),
      ).toBe(false);
    }
    const mixed = { ...freeOffer, selection: [...(freeOffer.selection ?? []), plan] };
    expect(
      projectPricingTableSummary(makePricing([mixed, paidOffer]), makeModel()).representative,
    ).toBe(false);

    const duplicatePaid = makeOffer("paid-2", paidOffer.terms, {
      selection: paidOffer.selection,
    });
    const ambiguous = projectPricingTableSummary(
      makePricing([freeOffer, paidOffer, duplicatePaid]),
      makeModel(),
    );
    expect(ambiguous.representative).toBe(false);

    const unclassifiedOther = makeOffer("unknown-plan", freeOffer.terms);
    expect(
      projectPricingTableSummary(makePricing([unclassifiedOther, paidOffer]), makeModel())
        .representative,
    ).toBe(false);
  });

  it("enforces joint feasibility and never fabricates impossible condition combinations", () => {
    // Request only exists for flex; standard only exists for batch -> cannot combine request + standard.
    const offer = makeOffer("public", [
      rateTerm("input", "input_text", [
        {
          price: usdPerMillion("1"),
          applicability: app([
            catPred("execution", ["request"]),
            catPred("service_tier", ["flex"]),
          ]),
        },
        {
          price: usdPerMillion("2"),
          applicability: app([
            catPred("execution", ["batch"]),
            catPred("service_tier", ["standard"]),
          ]),
        },
      ]),
    ]);
    const summary = projectOffer(offer);
    expect(summary.representative).toBe(true);
    expect(summary.input).toMatchObject({ kind: "reference", cell: { amount: "$1" } });
    // Only Request was applied; Standard tier was skipped because Request+Standard is infeasible.
    expect(summary.appliedConditions).toEqual([{ source: "reference", label: "Request" }]);
  });

  it("narrows a non-column session charge before trying the single-rate fallback", () => {
    const offer = makeOffer("live", [
      rateTerm(
        "session",
        "session_runtime",
        ["global", "us"].map((geo, i) => ({
          price: {
            ...usdPerMillion(String(i + 1), "1"),
            per: { factors: [{ power: 1, unit: { namespace: "kmodels", value: "second" } }] },
          },
          applicability: app([catPred("inference_geo", [geo])]),
        })),
      ),
    ]);
    expect(projectOffer(offer).single).toMatchObject({
      kind: "reference",
      cell: { amount: "$1", displayUnit: "second" },
    });
  });

  it("can narrow context clauses even when they share one price variant", () => {
    const dimension = { namespace: "kmodels", value: "context_tokens" } as const;
    const range = { kind: "decimal_range", dimension, unit: tokenUnit } as const;
    const offer = makeOffer("usage", [
      rateTerm("text", "input_text", [
        {
          price: usdPerMillion("2"),
          applicability: app(
            [{ ...range, upper: { value: "100", inclusive: true } }],
            [{ ...range, lower: { value: "101", inclusive: true } }],
          ),
        },
      ]),
      rateTerm("audio", "input_audio", [{ price: usdPerMillion("5") }]),
    ]);
    expect(projectOffer(offer).input).toMatchObject({
      kind: "reference",
      cell: { amount: "$2" },
      basis: expect.stringContaining("Short context"),
    });
  });

  it("binds a single short context range alongside a flat cache rate", () => {
    const bucket = {
      kind: "decimal_range",
      dimension: { namespace: "kmodels", value: "context_tokens" },
      lower: { value: "1", inclusive: true },
      upper: { value: "1000000", inclusive: true },
      unit: tokenUnit,
    } as const;
    const offer = makeOffer("public", [
      rateTerm("in", "input_text", [{ price: usdPerMillion("2"), applicability: app([bucket]) }]),
      rateTerm("cache", "cache_read_text", [{ price: usdPerMillion("1") }]),
    ]);
    const result = projectOffer(offer);
    expect(result.input).toMatchObject({
      kind: "reference",
      cell: { amount: "$2" },
      basis: "Reference price (Short context)",
    });
    expect(result.cache).toMatchObject({ kind: "exact", cell: { amount: "$1" } });
  });

  it("does not eliminate the only priced context bucket using an unrelated flat rate", () => {
    const offer = makeOffer("public", [
      rateTerm("in", "input_text", [{ price: usdPerMillion("1") }]),
      rateTerm("out", "output_text", [
        {
          price: usdPerMillion("5"),
          applicability: app([
            {
              kind: "decimal_range",
              dimension: { namespace: "kmodels", value: "context_tokens" },
              lower: { value: "200001", inclusive: true },
              unit: tokenUnit,
            },
          ]),
        },
      ]),
    ]);
    const result = projectOffer(offer);
    expect(result.input?.kind).toBe("exact");
    expect(result.output?.kind).toBe("varies");
  });

  it("does not interpret an unreviewed default region as global routing", () => {
    const offer = makeOffer("public", [
      rateTerm(
        "input",
        "input_text",
        ["default", "east"].map((region, i) => ({
          price: usdPerMillion(String(i + 1)),
          applicability: app([catPred("region", [region], "acme")]),
        })),
      ),
    ]);
    expect(projectOffer(offer).representative).toBe(false);
  });

  it("keeps unreviewed markets unresolved even with a regional majority", () => {
    const offer = makeOffer("public", [
      rateTerm("input", "input_text", [
        { price: usdPerMillion("1"), applicability: app([catPred("region", ["us-east-1"])]) },
        {
          price: usdPerMillion("11", "10000000"),
          applicability: app([catPred("region", ["eu-west-1"])]),
        },
        {
          price: usdPerMillion("11", "10000000"),
          applicability: app([catPred("region", ["ap-northeast-1"])]),
        },
        {
          price: usdPerMillion("11", "10000000"),
          applicability: app([catPred("region", ["eu-central-1"])]),
        },
      ]),
    ]);
    const summary = projectOffer(offer);
    expect(summary.representative).toBe(false);
  });

  it("uses the first comparison market covering all meters, independent of price and row order", () => {
    const model = makeModel({ provider_id: "azure", uid: "azure/example" });
    const quote = (region: string, amount: string) => ({
      price: usdPerMillion(amount),
      applicability: app([catPred("region", [region], "azure")]),
    });
    const input = [quote("westus2", "1"), quote("eastus", "2"), quote("eastus2", "3")];
    for (const rates of [input, input.toReversed()]) {
      const offer = makeOffer("public", [
        rateTerm("input", "input_text", rates),
        rateTerm("cache", "cache_read_text", [quote("westus2", "0"), quote("eastus2", "1")]),
        rateTerm("output", "output_text", [{ price: usdPerMillion("9") }]),
      ]);
      const summary = projectOffer(offer, model);
      expect(summary.input).toMatchObject({
        kind: "reference",
        cell: { amount: "$3" },
        basis: "Reference price (Region eastus2)",
      });
      expect(summary.cache).toMatchObject({ kind: "reference", cell: { amount: "$1" } });
      expect(summary.output?.kind).toBe("exact");
    }
    const regional = makeOffer("public", [
      rateTerm("output", "output_audio", [quote("northeurope", "1"), quote("northcentralus", "2")]),
    ]);
    expect(projectOffer(regional, model).output).toMatchObject({
      cell: { amount: "$2" },
      basis: "Reference price (Region northcentralus)",
    });
  });

  it.each(["eastus", "eastus2", undefined])(
    "requires the compared market to exclude the raw scope %s",
    (region) => {
      const model = makeModel({ provider_id: "azure", uid: "azure/example" });
      const offer = makeOffer("public", [
        rateTerm(
          "input",
          "input_text",
          ["eastus", "eastus2"].map((region, i) => ({
            price: usdPerMillion(String(i + 1)),
            applicability: app([catPred("region", [region])]),
          })),
          [
            {
              impact: "base_price",
              reason: "unknown_unit",
              ...(region && { possible_scope: app([catPred("region", [region])]) }),
              observations: [sourceObservation],
            },
          ],
        ),
      ]);
      const result = projectOffer(offer, model);
      if (region !== "eastus2") expect(result.representative).toBe(false);
      else
        expect(result.input).toMatchObject({
          kind: "reference",
          cell: { amount: "$1" },
          basis: "Reference price (Region eastus)",
        });
    },
  );

  it("binds a market in a shared quote when only a raw variant makes it material", () => {
    const model = makeModel({ provider_id: "amazon-bedrock", uid: "amazon-bedrock/example" });
    const region = (value: string) => catPred("region", [value], model.provider_id);
    const offer = makeOffer("public", [
      rateTerm(
        "input",
        "input_text",
        [
          {
            price: usdPerMillion("4"),
            applicability: app([catPred("region", ["us-east-1", "us-west-2"], model.provider_id)]),
          },
        ],
        [
          {
            impact: "base_price",
            reason: "unknown_applicability",
            possible_scope: app([region("us-gov-east-1")]),
            observations: [sourceObservation],
          },
        ],
      ),
    ]);
    expect(projectOffer(offer, model).input).toMatchObject({
      kind: "reference",
      cell: { amount: "$4" },
      basis: "Reference price (Region us-east-1)",
    });
  });

  it.each([
    ["geo_cross_region", "Geographic cross-region"],
    ["in_region", "In-region"],
  ])("retries a blocked global tariff with a quoted %s profile", (scope, basis) => {
    const model = makeModel({ provider_id: "amazon-bedrock", uid: "amazon-bedrock/example" });
    const global = catPred("deployment_scope", ["global_cross_region"], model.provider_id);
    const geo = catPred("deployment_scope", [scope], model.provider_id);
    const us = catPred("inference_geo", ["us"], model.provider_id);
    const offer = makeOffer("public", [
      rateTerm(
        "input",
        "input_text",
        [
          { price: usdPerMillion("4"), applicability: app([global]) },
          {
            price: usdPerMillion("5"),
            applicability: app(scope === "in_region" ? [geo] : [geo, us]),
          },
        ],
        [
          {
            impact: "base_price",
            reason: "unknown_unit",
            possible_scope: app([global]),
            observations: [sourceObservation],
          },
        ],
      ),
    ]);
    expect(projectOffer(offer, model).input).toMatchObject({
      kind: "reference",
      cell: { amount: "$5" },
      basis: `Reference price (${basis})`,
    });
  });

  it("keeps a complete pass-through quote indicative when DBU and USD overlap", () => {
    const model = makeModel();
    const version = "a".repeat(64);
    const catalog: Catalog = {
      catalog_version: version,
      generated_at: observedAt,
      models: [model],
      providers: [
        {
          id: model.provider_id,
          name: "Acme",
          kind: "hosted",
          homepage: "https://example.com",
          catalog_scope: "global",
          source_ids: [sourceRef],
          last_successful_sync_at: observedAt,
        },
      ],
      sources: [],
      coverage: [],
      warnings: [],
    };
    function summary(duplicate: boolean) {
      const terms = (["input_text", "output_text", "input_image", "output_image"] as const).map(
        (meter) => {
          const amount = meter === "output_image" ? "$60" : meter === "output_text" ? "$3" : "$0.5";
          const quote = {
            ...sourceObservation,
            raw: {
              amount,
              meter,
              denomination: "USD",
              unit: "Google pass-through price per 1M tokens",
              conditions: [
                { dimension: "service_tier", value: "standard" },
                { dimension: "endpoint", value: "global" },
              ],
            },
          };
          return rateTerm(
            meter,
            meter,
            [],
            [
              {
                impact: "base_price",
                reason: "conflicting_values",
                observations: [
                  { ...sourceObservation, raw: { denomination: "DBU", amount: "8" } },
                  quote,
                  ...(duplicate ? [{ ...quote, raw: { ...quote.raw, amount: "$9" } }] : []),
                ],
              },
            ],
          );
        },
      );
      const pub = websitePublication(
        catalog,
        makePricing([makeOffer("public", terms)], model.provider_id, model.uid),
        version,
      );
      return parseWebsiteCatalog(pub.catalog, pub.pricing).models[0]?.pricing;
    }
    expect(summary(false)?.status).toMatchObject({
      label: "USD ref. $0.5 in · $3 out",
      description: expect.stringContaining("image output $60"),
    });
    expect(summary(false)?.input).toBeUndefined();
    expect(summary(true)?.status?.label).toBe("Incomplete");
  });

  it("does not pair an unqualified image price with a text embedding", () => {
    const model = makeModel({ tasks: ["embeddings"] });
    const offer = makeOffer("public", [
      rateTerm("image", "input_image", [{ price: usdPerMillion("7") }]),
      rateTerm(
        "embed",
        "embedding",
        [{ price: usdPerMillion("1"), applicability: app([catPred("modality", ["text"])]) }],
        [
          {
            impact: "base_price",
            reason: "unknown_unit",
            possible_scope: app([catPred("modality", ["audio"])]),
            observations: [sourceObservation],
          },
        ],
      ),
    ]);
    const result = projectOffer(offer, model);
    expect(result.output).toMatchObject({ kind: "reference", cell: { amount: "$1" } });
    expect(result.input?.kind).toBe("varies");
  });

  it("labels a matching gateway route and leaves unrelated routes unresolved", () => {
    const offer = makeOffer("public", [
      rateTerm(
        "input",
        "input_text",
        ["other", "origin"].map((route, i) => ({
          price: usdPerMillion(String(i + 1)),
          applicability: app([catPred("route_provider", [route], "vercel")]),
        })),
      ),
    ]);
    function project(model_id: string) {
      const model = makeModel({ provider_id: "vercel", uid: `vercel/${model_id}`, model_id });
      return projectOffer(offer, model);
    }
    expect(project("origin/model").input).toMatchObject({
      kind: "reference",
      cell: { amount: "$2" },
      basis: "Reference price (Via origin)",
    });
    expect(project("unrelated/model").representative).toBe(false);
    expect(project("origin-plus/model").representative).toBe(false);
  });

  it("binds a sole conditional cache route while keeping flat siblings exact", () => {
    const model = makeModel({ provider_id: "vercel", uid: "vercel/origin/example" });
    const offer = makeOffer("public", [
      rateTerm("input", "input_text", [{ price: usdPerMillion("5") }]),
      rateTerm("cache", "cache_read_text", [
        {
          price: usdPerMillion("1"),
          applicability: app([catPred("route_provider", ["partner"], "vercel")]),
        },
      ]),
    ]);
    const summary = projectOffer(offer, model);
    expect(summary.input?.kind).toBe("exact");
    expect(summary.cache).toMatchObject({
      kind: "reference",
      basis: "Reference price (Via partner)",
    });
  });

  it("keeps cache visible when only a different route publishes a rate", () => {
    const model = makeModel({
      provider_id: "vercel",
      uid: "vercel/a/example",
      model_id: "a/example",
    });
    const route = (value: string) => app([catPred("route_provider", [value], "vercel")]);
    const offer = makeOffer("public", [
      rateTerm("input", "input_text", [
        { price: usdPerMillion("3"), applicability: route("a") },
        { price: usdPerMillion("2"), applicability: route("b") },
      ]),
      rateTerm("cache", "cache_read_text", [
        { price: usdPerMillion("1"), applicability: route("b") },
      ]),
    ]);
    const summary = projectOffer(offer, model);
    expect(summary.input).toMatchObject({ kind: "reference", cell: { amount: "$3" } });
    expect(summary.cache).toMatchObject({
      kind: "varies",
      description: expect.stringContaining("Via a"),
    });
  });

  it("prefers implicit cache reads under the same text scenario", () => {
    const model = makeModel({ provider_id: "dashscope", uid: "dashscope/example" });
    const text = catPred("modality", ["text"]);
    const offer = makeOffer("public", [
      rateTerm("input", "input_text", [
        { price: usdPerMillion("3"), applicability: app([text]) },
        { price: usdPerMillion("1"), applicability: app([catPred("modality", ["image"])]) },
      ]),
      rateTerm(
        "cache",
        "cache_read_text",
        ["explicit", "implicit"].map((value, i) => ({
          price: usdPerMillion(String(i + 1)),
          applicability: app([
            text,
            {
              kind: "categorical",
              dimension: { namespace: "provider", provider_id: "dashscope", value: "cache_mode" },
              values: [{ namespace: "provider", provider_id: "dashscope", value }],
            },
          ]),
        })),
      ),
    ]);
    const summary = projectOffer(offer, model);
    expect(summary.input).toMatchObject({ kind: "reference", cell: { amount: "$3" } });
    expect(summary.cache).toMatchObject({
      kind: "reference",
      cell: { amount: "$2" },
      basis: "Reference price (Text · Implicit cache)",
    });
  });

  it("identifies unspecified style as a comparison quote, never a provider default", () => {
    const model = makeModel({
      provider_id: "vercel",
      uid: "vercel/a/image",
      tasks: ["image_generation"],
    });
    const offer = makeOffer("public", [
      rateTerm(
        "image",
        "image_generation",
        ["vector_illustration", "default"].map((style, i) => ({
          price: usdPerMillion(String(i + 1)),
          applicability: app([catPred("style", [style], "vercel")]),
        })),
      ),
    ]);
    const summary = projectOffer(offer, model);
    expect(summary.output).toMatchObject({
      kind: "reference",
      cell: { amount: "$2" },
      basis: "Reference price (Unspecified style)",
    });
  });

  it("selects OCR only for the corresponding task", () => {
    const offer = makeOffer("public", [
      rateTerm(
        "pages",
        "input_image",
        ["document_annotation", "ocr"].map((operation, i) => ({
          price: usdPerMillion(String(i + 1)),
          applicability: app([catPred("operation", [operation])]),
        })),
      ),
    ]);
    const data = makePricing([offer]);
    expect(projectPricingTableSummary(data, makeModel()).representative).toBe(false);
    expect(projectPricingTableSummary(data, makeModel({ tasks: ["ocr"] })).input).toMatchObject({
      kind: "reference",
      cell: { amount: "$2" },
      basis: "Reference price (OCR)",
    });
  });

  it("selects video without audio before resolution and never invents a missing combination", () => {
    const model = makeModel({ tasks: ["video_generation"] });
    const video = (audio: boolean, size: string, price: string) => ({
      price: usdPerMillion(price),
      applicability: app([
        {
          dimension: { namespace: "kmodels", value: "request_audio" },
          kind: "boolean",
          value: audio,
        },
        catPred("resolution", [size]),
      ]),
    });
    const offer = makeOffer("public", [
      rateTerm("video", "video_generation", [
        video(true, "720p", "3"),
        video(false, "480p", "1"),
        video(false, "1080p", "2"),
      ]),
    ]);
    expect(projectOffer(offer, model).output).toMatchObject({
      kind: "reference",
      cell: { amount: "$2" },
      basis: "Reference price (No audio · Resolution 1080p)",
    });
  });

  it.each([undefined, "batch", "request"])(
    "withholds the request price only for overlapping raw base prices (scope %s)",
    (scope) => {
      const offer = makeOffer("public", [
        rateTerm(
          "input",
          "input_text",
          [
            { price: usdPerMillion("2"), applicability: app([catPred("execution", ["request"])]) },
            { price: usdPerMillion("1"), applicability: app([catPred("execution", ["batch"])]) },
          ],
          [
            {
              impact: "base_price",
              reason: scope === undefined ? "unknown_unit" : "conflicting_values",
              ...(scope && { possible_scope: app([catPred("execution", [scope])]) }),
              observations: [{ ...sourceObservation }],
            },
          ],
        ),
      ]);
      const summary = projectOffer(offer);
      expect(summary.representative).toBe(scope === "batch");
      if (scope === "batch")
        expect(summary.input).toMatchObject({ kind: "reference", cell: { amount: "$2" } });
    },
  );

  it("labels an expiring rate with its observation and end, excluding a future replacement", () => {
    const expiringOffer = makeOffer("public", [
      rateTerm("input", "input_text", [
        {
          price: usdPerMillion("2"),
          validity: {
            from: { value: "2026-01-01T00:00:00.000Z", precision: "datetime" },
            until: { value: "2027-01-01T00:00:00.000Z", precision: "datetime" },
          },
        },
        {
          price: usdPerMillion("4"),
          validity: { from: { value: "2027-01-01T00:00:00.000Z", precision: "datetime" } },
        },
      ]),
    ]);
    const data = makePricing([expiringOffer]);
    expect(projectPricingTableSummary(data, makeModel()).input).toMatchObject({
      kind: "reference",
      cell: { amount: "$2" },
      basis: `Reference price (As of ${observedAt} · Published end 2027-01-01T00:00:00.000Z)`,
    });
    expect(expiringOffer.terms).toMatchObject([{ variants: [{}, {}] }]);
    for (const snapshot of data.provider_snapshots)
      snapshot.observed_at = "2027-01-01T00:00:00.000Z";
    expect(projectPricingTableSummary(data, makeModel()).representative).toBe(false);
    for (const snapshot of data.provider_snapshots)
      snapshot.observed_at = "2027-01-02T00:00:00.000Z";
    expect(projectPricingTableSummary(data, makeModel()).input).toMatchObject({
      cell: { amount: "$4" },
    });
  });

  it.each(["2026-11-30", "2026-12-06", "2027-01-01"])(
    "respects raw price expiry at the observation date (%s)",
    (value) => {
      const raw = {
        impact: "base_price" as const,
        reason: "unsupported_structure" as const,
        validity: { until: { precision: "date" as const, value } },
        observations: [sourceObservation],
      };
      for (const separate of [true, false]) {
        const offer = makeOffer("public", [
          rateTerm("input", "input_text", [{ price: usdPerMillion("4") }], separate ? [] : [raw]),
        ]);
        if (separate)
          offer.terms.push({
            kind: "raw",
            id: "old",
            term_key: "prior",
            source_refs: [sourceRef],
            variants: [raw],
          });
        expect(projectOffer(offer).representative).toBe(value === "2026-11-30");
      }
    },
  );

  it("keeps ambiguous calendar boundaries unresolved", () => {
    const offer = makeOffer("public", [
      rateTerm("input", "input_text", [
        {
          price: usdPerMillion("2"),
          validity: { until: { value: "2026-12-06", precision: "date" } },
        },
      ]),
    ]);
    expect(projectOffer(offer).representative).toBe(false);
  });

  it("accepts a current open-ended rate", () => {
    // Open-ended past start date (no until, current at snapshot observed_at) is monotonically active.
    const openEndedOffer = makeOffer("public", [
      rateTerm("input", "input_text", [
        {
          price: usdPerMillion("2"),
          validity: {
            from: { value: "2026-05-01T00:00:00.000Z", precision: "datetime" },
          },
        },
      ]),
    ]);
    const openEndedSummary = projectOffer(openEndedOffer);
    expect(openEndedSummary.representative).toBe(true);
    expect(openEndedSummary.input).toMatchObject({ kind: "reference", cell: { amount: "$2" } });
  });

  it("prefers USD and labels the peak comparison period even when peak is a surcharge", () => {
    const currencyOffer = makeOffer("public", [
      rateTerm("input", "input_text", [
        { price: usdPerMillion("2"), applicability: app([catPred("billing_currency", ["USD"])]) },
        { price: eurPerMillion("2"), applicability: app([catPred("billing_currency", ["EUR"])]) },
      ]),
    ]);
    const currencySummary = projectOffer(currencyOffer);
    expect(currencySummary.representative).toBe(true);
    expect(currencySummary.input).toMatchObject({ kind: "reference", cell: { amount: "$2" } });
    expect(currencySummary.appliedConditions.map(({ label }) => label)).toEqual(["USD"]);

    // Models vercel/particle/particle-1 where off_peak is the published base and peak is a 2x surcharge.
    const periodOffer = makeOffer("public", [
      rateTerm("input", "input_text", [
        {
          price: usdPerMillion("125", "1000000000"),
          applicability: app([catPred("billing_period", ["off_peak"])]),
        },
        {
          price: usdPerMillion("25", "100000000"),
          applicability: app([catPred("billing_period", ["peak"])]),
        },
      ]),
    ]);
    expect(projectOffer(periodOffer).input).toMatchObject({
      kind: "reference",
      cell: { amount: "$0.25" },
      basis: "Reference price (Peak hours)",
    });
  });

  it("merges equal-rate version group cells when only their reference basis differs", () => {
    const rate = {
      amount: "$0.075",
      displayUnit: "1M tokens",
      accessibleText: "input_text: USD 0.075 per 1M tokens",
    };
    const merged = mergeGroupPricingCells(
      [
        { cell: { ...rate, basis: "Published effective rate with no end date" } },
        { version: "1", cell: { ...rate, basis: "Reference price (Global routing)" } },
      ],
      "Input price varies",
    );
    expect(merged).toEqual({
      kind: "shared",
      value: {
        amount: "$0.075",
        displayUnit: "1M tokens",
        accessibleText: "input_text: USD 0.075 per 1M tokens",
        basis:
          "unversioned — Published effective rate with no end date. @1 — Reference price (Global routing)",
      },
    });

    const genuinelyDifferent = mergeGroupPricingCells(
      [
        { version: "1", cell: rate },
        {
          version: "2",
          cell: { varies: true, description: "Input price varies." },
        },
      ],
      "Input price varies",
    );
    expect(genuinelyDifferent).toEqual({
      kind: "varies",
      description: "Input price varies by version: input_text: USD 0.075 per 1M tokens; Varies.",
    });
  });

  it("round-trips exact, reference, and slot-level Varies cells through website schema v4 and runtime parser", () => {
    const modelExact = makeModel({ uid: "acme/exact", model_id: "exact", name: "Exact" });
    const modelRef = makeModel({ uid: "acme/ref", model_id: "ref", name: "Reference" });
    const catalog: Catalog = {
      generated_at: observedAt,
      catalog_version: "a".repeat(64),
      providers: [
        {
          id: "acme",
          name: "Acme",
          kind: "hosted",
          homepage: "https://example.com",
          catalog_scope: "global",
          source_ids: [sourceRef],
          last_successful_sync_at: observedAt,
        },
      ],
      models: [modelExact, modelRef],
      sources: [],
      coverage: [],
      warnings: [],
    };
    const requestRoute = (route: string) =>
      app([catPred("execution", ["request"]), catPred("route_provider", [route], "acme")]);
    const routeA = requestRoute("a");
    const routeB = requestRoute("b");
    const exact = makeOffer("exact-offer", [
      rateTerm("in", "input_text", [{ price: usdPerMillion("1") }]),
      rateTerm("out", "output_text", [{ price: usdPerMillion("2") }]),
    ]);
    const reference = makeOffer("ref-offer", [
      rateTerm("in", "input_text", [
        { price: usdPerMillion("3"), applicability: routeA },
        { price: usdPerMillion("3"), applicability: routeB },
        {
          price: usdPerMillion("15", "10000000"),
          applicability: app([catPred("execution", ["batch"])]),
        },
      ]),
      rateTerm("cache", "cache_read_text", [
        { price: usdPerMillion("1", "10000000"), applicability: routeA },
        { price: usdPerMillion("2", "10000000"), applicability: routeB },
      ]),
      rateTerm("out", "output_text", [
        { price: usdPerMillion("9"), applicability: routeA },
        { price: usdPerMillion("9"), applicability: routeB },
      ]),
    ]);
    const pricing = makePricing([exact], "acme", modelExact.uid);
    pricing.books.push(...makePricing([reference], "acme", modelRef.uid).books);

    const dataVersion = "b".repeat(64);
    const publication = websitePublication(catalog, pricing, dataVersion);
    expect(publication.pricing.schema_version).toBe(4);

    // Verify chunking and runtime parsing agree.
    const coreAssets = websiteCoreAssets(publication.catalog, publication.pricing);
    expect(coreAssets.length).toBeGreaterThanOrEqual(2);
    const parsed = parseWebsiteCatalog(publication.catalog, publication.pricing);
    expect(parsed.models[0]?.pricing).toEqual({
      outcome: "offers",
      input: {
        amount: "$1",
        displayUnit: "1M tokens",
        accessibleText: "input_text: USD 1 per 1M tokens",
      },
      output: {
        amount: "$2",
        displayUnit: "1M tokens",
        accessibleText: "output_text: USD 2 per 1M tokens",
      },
    });
    expect(parsed.models[1]?.pricing).toEqual({
      outcome: "offers",
      input: {
        amount: "$3",
        displayUnit: "1M tokens",
        accessibleText: "input_text: USD 3 per 1M tokens",
        basis: "Reference price (Request)",
      },
      cache: {
        varies: true,
        description: "Cache price still varies under Request.",
      },
      output: {
        amount: "$9",
        displayUnit: "1M tokens",
        accessibleText: "output_text: USD 9 per 1M tokens",
        basis: "Reference price (Request)",
      },
    });
  });
});
