import { describe, expect, it } from "vite-plus/test";
import {
  assembleProviderPricing,
  type AtomicProviderPricing,
  type AtomicRateVariant,
} from "../src/catalog/pricing-assembly.ts";
import { unconditionalApplicability } from "../src/catalog/pricing-canonical.ts";
import {
  pricingBookId,
  pricingOfferId,
  pricingTermId,
} from "../src/catalog/pricing-identifiers.ts";
import type {
  ChargeBinding,
  NormalizedPriceObservation,
  PriceApplicability,
  PricingCatalog,
} from "../src/catalog/pricing-schema.ts";
import { pricingLimits } from "../src/catalog/pricing-constants.ts";
import { validatePricingCatalog } from "../src/catalog/pricing-validation.ts";
import type { Catalog } from "../src/catalog/schema.ts";

const providerId = "test";
const modelRef = "test/model";
const sourceRef = "test-pricing";
const instant = "2026-07-28T00:00:00.000Z";

const core = {
  providers: [{ id: providerId }],
  models: [
    {
      uid: modelRef,
      provider_id: providerId,
    },
  ],
  sources: [{ id: sourceRef, provider_id: providerId }],
} as unknown as Pick<Catalog, "models" | "providers" | "sources">;

function region(value: "EU" | "US"): PriceApplicability {
  return {
    any_of: [
      {
        all_of: [
          {
            kind: "categorical",
            dimension: { namespace: "kmodels", value: "region" },
            values: [{ namespace: "provider", provider_id: providerId, value }],
          },
        ],
      },
    ],
  };
}

function inputTokens(value: number): PriceApplicability {
  const exact = String(value);
  return {
    any_of: [
      {
        all_of: [
          {
            kind: "decimal_range",
            dimension: { namespace: "kmodels", value: "input_tokens" },
            unit: {
              factors: [{ unit: { namespace: "kmodels", value: "token" }, power: 1 }],
            },
            lower: { value: exact, inclusive: true },
            upper: { value: exact, inclusive: true },
          },
        ],
      },
    ],
  };
}

function observation(
  applicability: PriceApplicability,
  locator: string,
  amount = "2",
): NormalizedPriceObservation {
  return {
    source_ref: sourceRef,
    locator: { kind: "table", value: locator },
    raw: { amount, denomination: "USD", unit: "million tokens" },
    establishes_applicability: applicability,
  };
}

function rate(
  applicability: PriceApplicability,
  locator: string,
  denominator = "500000",
): AtomicRateVariant {
  return {
    price: {
      value: { numerator: "1", denominator },
      denomination: { kind: "fiat", currency: "USD" },
      per: {
        factors: [{ unit: { namespace: "kmodels", value: "token" }, power: 1 }],
      },
    },
    applicability,
    observation: observation(applicability, locator),
  };
}

function chargeBinding(signal: ChargeBinding["signal"], locator: string): ChargeBinding {
  return {
    signal,
    aggregation: "request",
    observations: [
      {
        source_ref: sourceRef,
        locator: { kind: "table", value: locator },
        raw: { fragment: "Reported billable token quantity" },
      },
    ],
  };
}

function input(rates: AtomicRateVariant[]): AtomicProviderPricing {
  return {
    provider_id: providerId,
    observed_at: instant,
    vocabulary: {
      provider_id: providerId,
      atoms: ["EU", "US"].map((key) => ({
        kind: "categorical_value" as const,
        key,
        dimension: { namespace: "kmodels" as const, value: "region" as const },
        definition: `${key} price region`,
      })),
    },
    dispositions: [],
    books: [
      {
        book_key: "public",
        scope: { kind: "models", model_refs: [modelRef] },
        scope_observations: [
          {
            source_ref: sourceRef,
            locator: { kind: "table", value: "heading" },
            establishes: { kind: "models", model_refs: [modelRef] },
            raw: { label: "Public model pricing" },
          },
        ],
        source_refs: [sourceRef],
        offers: [
          {
            offer_key: "usage",
            billing_mode: { namespace: "kmodels", value: "usage" },
            states: [
              {
                state: "numeric",
                applicability: unconditionalApplicability,
                observation: {
                  source_ref: sourceRef,
                  locator: { kind: "table", value: "heading, usage" },
                  raw: { label: "Usage pricing" },
                  establishes_applicability: unconditionalApplicability,
                },
              },
            ],
            relations: [],
            terms: [
              {
                kind: "rate",
                term_key: "input-text",
                meter: { namespace: "kmodels", value: "input_text" },
                variants: rates,
                raw_variants: [],
                source_refs: [sourceRef],
              },
            ],
            source_refs: [sourceRef],
          },
        ],
      },
    ],
  };
}

function assemble(value: AtomicProviderPricing) {
  const partition = assembleProviderPricing(value);
  const catalog: PricingCatalog = {
    provider_vocabularies: [partition.vocabulary],
    provider_snapshots: [partition.snapshot],
    model_dispositions: partition.model_dispositions,
    books: partition.books,
  };
  validatePricingCatalog(catalog, core);
  return partition;
}

describe("canonical pricing canonical assembly", () => {
  it("publishes one unconditional rate for a complete boolean domain, retaining both observations", () => {
    const scoped = (value: boolean): PriceApplicability => ({
      any_of: [
        {
          all_of: [
            {
              dimension: { namespace: "kmodels", value: "request_audio" },
              kind: "boolean",
              value,
            },
          ],
        },
      ],
    });
    const prices = [rate(scoped(true), "audio"), rate(scoped(false), "silent")];
    const term = assemble(input(prices)).books[0]?.offers[0]?.terms[0];
    if (term?.kind !== "rate") throw new Error("Missing audio price");
    expect(term.variants).toHaveLength(1);
    expect(term.variants[0]?.applicability).toEqual(unconditionalApplicability);
    expect(term.variants[0]?.observations.map((o) => o.establishes_applicability)).toEqual(
      expect.arrayContaining([scoped(true), scoped(false)]),
    );
    const differing = assemble(
      input([rate(scoped(true), "audio", "5"), rate(scoped(false), "silent")]),
    ).books[0]?.offers[0]?.terms[0];
    if (differing?.kind !== "rate") throw new Error("Missing conditional price");
    expect(differing.variants.map((v) => v.applicability)).toEqual(
      expect.arrayContaining([scoped(true), scoped(false)]),
    );
  });
  it("compacts equal regional observations without losing evidence", () => {
    const source = input([rate(region("US"), "US"), rate(region("EU"), "EU")]);
    const partition = assemble(source);
    const term = partition.books[0]!.offers[0]!.terms[0]!;
    if (term.kind !== "rate") throw new Error("fixture term is not a rate");
    expect(term.variants).toHaveLength(1);
    expect(term.variants[0]!.applicability.any_of).toHaveLength(2);
    expect(term.variants[0]!.observations).toHaveLength(2);
  });

  it("preserves different accounting contracts even when regional rates are equal", () => {
    const us = rate(region("US"), "US");
    const eu = rate(region("EU"), "EU");
    us.charge_binding = chargeBinding({ namespace: "kmodels", value: "input_tokens" }, "US usage");
    eu.charge_binding = chargeBinding(
      { namespace: "kmodels", value: "uncached_input_tokens" },
      "EU usage",
    );
    const source = input([us, eu]);
    const partition = assemble(source);
    const term = partition.books[0]!.offers[0]!.terms[0]!;
    if (term.kind !== "rate") throw new Error("fixture term is not a rate");

    expect(term.variants).toHaveLength(2);
    for (const original of [us, eu])
      expect(term.variants).toContainEqual(
        expect.objectContaining({
          applicability: original.applicability,
          charge_binding: original.charge_binding,
        }),
      );
    expect(assemble(input([eu, us]))).toEqual(partition);
  });

  it("does not widen a charge binding or selector mapping into an unbound region", () => {
    const us = rate(region("US"), "US");
    const eu = rate(region("EU"), "EU");
    us.charge_binding = chargeBinding({ namespace: "kmodels", value: "input_tokens" }, "US usage");
    us.selector_sources = [
      {
        dimension: { namespace: "kmodels", value: "region" },
        channel: "request",
        locator: { kind: "json_pointer", value: "/region" },
        availability: "always",
        absent_value: { namespace: "provider", provider_id: providerId, value: "US" },
        observations: us.charge_binding.observations,
      },
    ];
    const term = assemble(input([us, eu])).books[0]!.offers[0]!.terms[0]!;
    if (term.kind !== "rate") throw new Error("fixture term is not a rate");

    expect(term.variants).toHaveLength(2);
    const unbound = term.variants.find(
      (variant) => JSON.stringify(variant.applicability) === JSON.stringify(eu.applicability),
    );
    expect(unbound).toBeDefined();
    expect(unbound).not.toHaveProperty("charge_binding");
    expect(unbound).not.toHaveProperty("selector_sources");
  });

  it("still compacts matching contracts and combines only their evidence", () => {
    const rates = [rate(region("US"), "US"), rate(region("EU"), "EU")];
    for (const variant of rates)
      variant.charge_binding = chargeBinding(
        { namespace: "kmodels", value: "input_tokens" },
        variant.observation.locator.value,
      );
    const term = assemble(input(rates)).books[0]!.offers[0]!.terms[0]!;
    if (term.kind !== "rate") throw new Error("fixture term is not a rate");

    expect(term.variants).toHaveLength(1);
    expect(term.variants[0]!.charge_binding?.signal).toEqual({
      namespace: "kmodels",
      value: "input_tokens",
    });
    expect(term.variants[0]!.charge_binding?.observations).toHaveLength(2);
  });

  it("deduplicates equivalent selector mappings before grouping their scopes", () => {
    const us = rate(region("US"), "US");
    const eu = rate(region("EU"), "EU");
    const selector = {
      dimension: { namespace: "kmodels", value: "region" },
      channel: "request",
      locator: { kind: "json_pointer", value: "/region" },
      availability: "always",
    } as const;
    const signal = { namespace: "kmodels", value: "input_tokens" } as const;
    us.selector_sources = ["first", "second"].map((locator) => ({
      ...selector,
      observations: chargeBinding(signal, locator).observations,
    }));
    eu.selector_sources = [
      { ...selector, observations: chargeBinding(signal, "third").observations },
    ];
    const partition = assemble(input([us, eu]));
    const term = partition.books[0]!.offers[0]!.terms[0]!;
    if (term.kind !== "rate") throw new Error("fixture term is not a rate");

    expect(term.variants).toHaveLength(1);
    expect(term.variants[0]!.selector_sources).toHaveLength(1);
    expect(term.variants[0]!.selector_sources![0]!.observations).toHaveLength(3);
    expect(assemble(input([eu, us]))).toEqual(partition);
  });

  it("shards an oversized equal-value applicability instead of downgrading it", () => {
    const rates = Array.from({ length: 1_025 }, (_, index) =>
      rate(inputTokens(index), `tokens-${index}`),
    );
    const term = assemble(input(rates)).books[0]!.offers[0]!.terms[0]!;
    if (term.kind !== "rate") throw new Error("fixture term is not a rate");

    expect(term.variants).toHaveLength(2);
    expect(term.variants.every(({ applicability }) => applicability.any_of.length <= 1_024)).toBe(
      true,
    );
    expect(term.variants.flatMap(({ observations }) => observations)).toHaveLength(1_025);
    expect(term.raw_variants).toEqual([]);
  });

  it("keeps every observation when repeated clauses fit a single canonical variant", () => {
    const rates = Array.from({ length: 1025 }, (_, i) => rate(inputTokens(i % 2), `source-${i}`));
    const term = assemble(input(rates)).books[0]?.offers[0]?.terms[0];
    if (term?.kind !== "rate") throw new Error("Expected a rate");
    expect(term.variants).toHaveLength(1);
    expect(term.variants[0]?.applicability.any_of).toHaveLength(2);
    expect(term.variants[0]?.observations).toHaveLength(1025);
  });

  it("coalesces bounded shards across the original bisection", () => {
    const rates = Array.from({ length: 2050 }, (_, index) =>
      rate(inputTokens(index), `tokens-${index}`),
    );
    const term = assemble(input(rates)).books[0]?.offers[0]?.terms[0];
    if (term?.kind !== "rate") throw new Error("Expected a rate");
    expect(term.variants).toHaveLength(3);
    expect(term.variants.flatMap((variant) => variant.observations)).toHaveLength(rates.length);
  });

  it("downgrades every value involved in an unequal overlap", () => {
    const source = input([
      rate(unconditionalApplicability, "standard"),
      rate(unconditionalApplicability, "conflict", "400000"),
    ]);
    const term = assemble(source).books[0]!.offers[0]!.terms[0]!;
    if (term.kind !== "rate") throw new Error("fixture term is not a rate");
    expect(term.variants).toEqual([]);
    expect(term.raw_variants).toHaveLength(1);
    expect(term.raw_variants[0]!.reason).toBe("conflicting_values");
    expect(term.raw_variants[0]!.observations).toHaveLength(2);
  });

  it("downgrades the complete overlap component", () => {
    const source = input([
      rate(unconditionalApplicability, "summary"),
      rate(inputTokens(1), "conflict", "400000"),
      rate(inputTokens(2), "matching-detail"),
    ]);
    const term = assemble(source).books[0]!.offers[0]!.terms[0]!;
    if (term.kind !== "rate") throw new Error("fixture term is not a rate");

    expect(term.variants).toEqual([]);
    expect(
      term.raw_variants
        .flatMap(({ observations }) => observations)
        .map(({ locator }) => locator.value)
        .sort(),
    ).toEqual(["conflict", "matching-detail", "summary"]);
  });

  it("retains values outside an unequal-overlap component", () => {
    const source = input([
      rate(region("US"), "us-standard"),
      rate(region("US"), "us-conflict", "400000"),
      rate(region("EU"), "eu"),
    ]);
    const term = assemble(source).books[0]!.offers[0]!.terms[0]!;
    if (term.kind !== "rate") throw new Error("fixture term is not a rate");
    expect(term.variants).toHaveLength(1);
    expect(term.variants[0]!.observations[0]!.locator.value).toBe("eu");
    expect(term.raw_variants).toHaveLength(1);
    expect(term.raw_variants[0]!.reason).toBe("conflicting_values");
    expect(term.raw_variants[0]!.observations.map(({ locator }) => locator.value)).toEqual([
      "us-conflict",
      "us-standard",
    ]);
  });

  it("uses reviewed fact precedence only when the winner covers the losing scope", () => {
    const authoritative = rate(unconditionalApplicability, "authoritative");
    authoritative.resolution_policy = "exact_product_page_over_informational_feed";
    const term = assemble(input([authoritative, rate(region("US"), "lower-priority", "400000")]))
      .books[0]!.offers[0]!.terms[0]!;
    if (term.kind !== "rate") throw new Error("fixture term is not a rate");
    expect(term.variants).toHaveLength(1);
    expect(term.variants[0]!.observations[0]!.locator.value).toBe("authoritative");
    expect(term.raw_variants).toEqual([
      expect.objectContaining({
        impact: "informational",
        reason: "superseded_value",
        resolution_policy: "exact_product_page_over_informational_feed",
      }),
    ]);
  });

  it("does not let a narrower reviewed fact erase a broader claim", () => {
    const authoritative = rate(region("US"), "authoritative");
    authoritative.resolution_policy = "scoped_page_over_feed";
    const term = assemble(
      input([authoritative, rate(unconditionalApplicability, "broader", "400000")]),
    ).books[0]!.offers[0]!.terms[0]!;
    if (term.kind !== "rate") throw new Error("fixture term is not a rate");
    expect(term.variants).toEqual([]);
    expect(term.raw_variants[0]).toMatchObject({ reason: "conflicting_values" });
  });

  it("does not choose between unequal reviewed facts", () => {
    const first = rate(unconditionalApplicability, "first");
    first.resolution_policy = "exact_page_over_feed";
    const second = rate(unconditionalApplicability, "second", "400000");
    second.resolution_policy = "exact_page_over_feed";
    const term = assemble(input([first, second])).books[0]!.offers[0]!.terms[0]!;
    if (term.kind !== "rate") throw new Error("fixture term is not a rate");
    expect(term.variants).toEqual([]);
    expect(term.raw_variants[0]).toMatchObject({ reason: "conflicting_values" });
  });

  it("keeps unequal values in disjoint validity intervals", () => {
    const introductory = rate(unconditionalApplicability, "introductory");
    introductory.validity = { until: { value: "2026-08-31", precision: "date" } };
    const standard = rate(unconditionalApplicability, "standard", "400000");
    standard.validity = { from: { value: "2026-09-01", precision: "date" } };
    const term = assemble(input([introductory, standard])).books[0]!.offers[0]!.terms[0]!;
    if (term.kind !== "rate") throw new Error("fixture term is not a rate");
    expect(term.variants).toHaveLength(2);
    expect(term.raw_variants).toEqual([]);
  });

  it("contains a state/rate conflict in the complete base-price layer", () => {
    const source = input([rate(unconditionalApplicability, "rate")]);
    source.books[0]!.offers[0]!.states[0]!.state = "free";
    const offer = assemble(source).books[0]!.offers[0]!;
    expect(offer.states).toEqual([]);
    const stateTerm = offer.terms.find(({ term_key }) => term_key === "kmodels.offer-state");
    expect(stateTerm?.kind).toBe("raw");
    expect(
      offer.terms
        .filter((term) => term.kind === "rate")
        .flatMap((term) => term.raw_variants)
        .every(({ reason }) => reason === "conflicting_values"),
    ).toBe(true);
  });

  it("cascades a raw target rate into its dependent allowance", () => {
    const source = input([
      rate(unconditionalApplicability, "standard"),
      rate(unconditionalApplicability, "conflict", "400000"),
    ]);
    const offer = source.books[0]!.offers[0]!;
    const offerId = pricingOfferId(pricingBookId(providerId, "public"), "usage");
    offer.terms.push({
      kind: "allowance",
      term_key: "monthly-tokens",
      source_refs: [sourceRef],
      raw_variants: [],
      variants: [
        {
          benefit: {
            kind: "quantity",
            quantity: {
              value: { numerator: "1000", denominator: "1" },
              unit: {
                factors: [{ unit: { namespace: "kmodels", value: "token" }, power: 1 }],
              },
            },
          },
          target: {
            kind: "rate_terms",
            term_refs: [pricingTermId(offerId, "rate", "input-text")],
          },
          reset: { namespace: "kmodels", value: "monthly" },
          applicability: unconditionalApplicability,
          observation: observation(unconditionalApplicability, "allowance", "1000"),
        },
      ],
    });
    const allowance = assemble(source).books[0]!.offers[0]!.terms.find(
      ({ term_key }) => term_key === "monthly-tokens",
    );
    expect(allowance?.kind).toBe("allowance");
    if (allowance?.kind !== "allowance") return;
    expect(allowance.variants).toEqual([]);
    expect(allowance.raw_variants[0]!.reason).toBe("target_rate_not_normalized");
  });

  it.each([false, true])(
    "retains an independent allowance when its target becomes raw: %s",
    (conflicting) => {
      const source = input([
        rate(unconditionalApplicability, "rate"),
        ...(conflicting ? [rate(unconditionalApplicability, "conflict", "400000")] : []),
      ]);
      const book = source.books[0]!;
      const target = pricingTermId(
        pricingOfferId(pricingBookId(providerId, book.book_key), "usage"),
        "rate",
        "input-text",
      );
      book.offers.push({
        offer_key: "organization-allowance",
        billing_mode: { namespace: "kmodels", value: "usage" },
        states: [],
        relations: [],
        terms: [
          {
            kind: "allowance",
            term_key: "daily-input",
            variants: [
              {
                benefit: {
                  kind: "quantity",
                  quantity: {
                    value: { numerator: "1000", denominator: "1" },
                    unit: {
                      factors: [{ unit: { namespace: "kmodels", value: "token" }, power: 1 }],
                    },
                  },
                },
                target: { kind: "rate_terms", term_refs: [target] },
                reset: { namespace: "kmodels", value: "daily" },
                applicability: unconditionalApplicability,
                observation: observation(unconditionalApplicability, "allowance", "1000"),
              },
            ],
            raw_variants: [],
            source_refs: [sourceRef],
          },
        ],
        source_refs: [sourceRef],
      });
      const allowanceOffer = assemble(source).books[0]!.offers.find(
        ({ offer_key }) => offer_key === "organization-allowance",
      );
      expect(allowanceOffer?.states).toEqual([]);
      const allowance = allowanceOffer?.terms.find(({ kind }) => kind === "allowance");
      expect(allowance?.kind).toBe("allowance");
      if (allowance?.kind !== "allowance") return;
      expect(allowance.variants).toHaveLength(conflicting ? 0 : 1);
      expect(allowance.raw_variants.map(({ reason }) => reason)).toEqual(
        conflicting ? ["target_rate_not_normalized"] : [],
      );
    },
  );

  it("omits redundant materialized numeric states while retaining normalized rate variants", () => {
    const source = input([
      rate(
        {
          any_of: [
            {
              all_of: [
                {
                  kind: "categorical",
                  dimension: { namespace: "kmodels", value: "region" },
                  values: [
                    { namespace: "provider", provider_id: providerId, value: "EU" },
                    { namespace: "provider", provider_id: providerId, value: "US" },
                  ],
                },
              ],
            },
          ],
        },
        "combined",
      ),
    ]);
    source.books[0]!.offers[0]!.states = [
      {
        state: "numeric",
        applicability: region("US"),
        observation: observation(region("US"), "state US"),
      },
      {
        state: "numeric",
        applicability: region("EU"),
        observation: observation(region("EU"), "state EU"),
      },
    ];
    const offer = assemble(source).books[0]!.offers[0]!;
    expect(offer.states).toEqual([]);
    const term = offer.terms[0]!;
    if (term.kind !== "rate") throw new Error("fixture term is not a rate");
    expect(term.variants).toHaveLength(1);
    expect(term.raw_variants).toEqual([]);
  });

  it("rejects an all-contradictory atomic selector instead of widening it", () => {
    const contradictory: PriceApplicability = {
      any_of: [
        {
          all_of: [
            {
              kind: "categorical",
              dimension: { namespace: "kmodels", value: "region" },
              values: [{ namespace: "provider", provider_id: providerId, value: "EU" }],
            },
            {
              kind: "categorical",
              dimension: { namespace: "kmodels", value: "region" },
              values: [{ namespace: "provider", provider_id: providerId, value: "US" }],
            },
          ],
        },
      ],
    };
    expect(() => assembleProviderPricing(input([rate(contradictory, "false")]))).toThrow(
      "no satisfiable clause",
    );
  });
});

describe("provider precompaction book budget", () => {
  it("keeps pre-compaction headroom above the publication byte budget", () => {
    // Atomic input repeats per-variant applicability and observations; a provider whose compacted
    // partition fits the publication budget must not be rejected before compaction.
    expect(pricingLimits.providerPrecompactionBytes).toBeGreaterThan(
      pricingLimits.providerPricingBytes,
    );
    expect(pricingLimits.providerPrecompactionBytes).toBeLessThanOrEqual(
      pricingLimits.pricingCatalogBytes,
    );
  });

  function gatewaySource(modelBooks: number): AtomicProviderPricing {
    const source = input([rate(unconditionalApplicability, "usage")]);
    const template = source.books[0]!;
    source.books = Array.from({ length: modelBooks }, (_, index) => {
      const book = structuredClone(template);
      const model = `test/model-${index}`;
      book.book_key = `model:${model}`;
      book.scope = { kind: "models", model_refs: [model] };
      book.scope_observations = [];
      return book;
    });
    return source;
  }

  it("admits a gateway catalog at its declared model ceiling", () => {
    // Vercel declares 600 models in its manifest and adds five provider-resource service books.
    const partition = assembleProviderPricing(gatewaySource(605));
    expect(partition.books).toHaveLength(605);
  });

  it("still rejects a provider above the book budget", () => {
    expect(() =>
      assembleProviderPricing(gatewaySource(pricingLimits.booksPerProvider + 1)),
    ).toThrow("Provider precompaction resource limit exceeded");
  });

  it.each([
    ["offersPerProvider", 1],
    ["termsPerProvider", 1],
    ["variantsPerProvider", 2],
    ["observationsPerProvider", 2],
  ] as const)("preserves the %s admission boundary", (key, count) => {
    const original = pricingLimits[key];
    try {
      Reflect.set(pricingLimits, key, count);
      expect(() => assembleProviderPricing(gatewaySource(1))).not.toThrow();
      Reflect.set(pricingLimits, key, count - 1);
      expect(() => assembleProviderPricing(gatewaySource(1))).toThrow(
        "Provider precompaction resource limit exceeded",
      );
    } finally {
      Reflect.set(pricingLimits, key, original);
    }
  });

  it("rejects invalid Unicode before measuring ordinary JSON", () => {
    const source = gatewaySource(1);
    const book = source.books[0];
    if (book === undefined) throw new Error("Missing test book");
    book.name = "\ud800";
    expect(() => assembleProviderPricing(source)).toThrow("lone surrogate");
  });

  // Byte boundaries captured from the original full canonical projection. Include
  // empty arrays, separators across books, reordered atoms, escaping and UTF-8.
  it.each([
    [0, 629],
    [1, 2274],
    [2, 3874],
  ])("preserves the exact byte boundary for %i books", (books, bytes) => {
    const source = gatewaySource(books);
    source.vocabulary.atoms.reverse();
    if (source.books[0]) source.books[0].name = 'Unicode: 日本語 🎯; escaped: "\\\n';
    const original = pricingLimits.providerPrecompactionBytes;
    try {
      Reflect.set(pricingLimits, "providerPrecompactionBytes", bytes);
      expect(() => assembleProviderPricing(source)).not.toThrow();
      Reflect.set(pricingLimits, "providerPrecompactionBytes", bytes - 1);
      expect(() => assembleProviderPricing(source)).toThrow(
        "Provider precompaction byte limit exceeded",
      );
    } finally {
      Reflect.set(pricingLimits, "providerPrecompactionBytes", original);
    }
  });
});
