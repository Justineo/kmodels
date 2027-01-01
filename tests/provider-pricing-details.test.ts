import { afterEach, describe, expect, it, vi } from "vite-plus/test";
import { load } from "cheerio";
import type { PricingSelection } from "../src/catalog/pricing-applicability.ts";
import ProviderPricingDetails from "../src/components/ProviderPricingDetails.vue";
import PricingServiceOffer from "../src/components/PricingServiceOffer.vue";
import PricingOfferBreakdown from "../src/components/PricingOfferBreakdown.vue";
import { queryWebsiteCommercialOffer } from "../src/catalog/website-commercial-query.ts";
import type {
  WebsitePricingOffer,
  WebsiteProvider,
  WebsiteProviderPricingDetail,
  WebsiteProviderPricingOffer,
} from "../src/catalog/website-schema.ts";
import { renderComponent } from "./render-component.ts";

afterEach(() => vi.useRealTimers());

function promotion(value: boolean): WebsitePricingOffer["states"][number]["applicability"] {
  return {
    any_of: [
      {
        all_of: [
          {
            kind: "boolean",
            dimension: { namespace: "kmodels", value: "promotion" },
            value,
          },
        ],
      },
    ],
  };
}

const allContexts: WebsitePricingOffer["states"][number]["applicability"] = {
  any_of: [{ all_of: [] }],
};
const billingPeriodDimension = {
  namespace: "kmodels" as const,
  value: "billing_period" as const,
};
const billingPeriodValues = [
  {
    key: "off-peak",
    label: "Off-peak",
    value: { namespace: "provider" as const, provider_id: "test", value: "off_peak" },
    schedule: { kind: "weekly_time_remainder" as const, time_zone: "UTC" as const },
  },
  {
    key: "peak",
    label: "Peak",
    value: { namespace: "provider" as const, provider_id: "test", value: "peak" },
    schedule: {
      kind: "weekly_time_windows" as const,
      time_zone: "UTC" as const,
      days: [
        "monday" as const,
        "tuesday" as const,
        "wednesday" as const,
        "thursday" as const,
        "friday" as const,
      ],
      windows: [
        { from: "01:00", until: "04:00" },
        { from: "06:00", until: "10:00" },
      ],
    },
  },
];
const billingPeriodSelector = {
  key: '{"namespace":"kmodels","value":"billing_period"}',
  label: "Billing period",
  dimension: billingPeriodDimension,
  kind: "categorical" as const,
  values: billingPeriodValues,
} satisfies WebsitePricingOffer["selectors"][number];

function billingPeriodRates(
  validity?: WebsitePricingOffer["rates"][number]["validity"],
): WebsitePricingOffer["rates"] {
  return billingPeriodValues.map(({ value, label }, index) => ({
    key: `rate:${index}`,
    term_ref: "c".repeat(64),
    label: "Input text",
    amount: index === 0 ? "$0.22" : "$0.44",
    unit: "per 1M tokens",
    accessible_text: `${label} input text rate`,
    applicability: {
      any_of: [
        {
          all_of: [{ kind: "categorical", dimension: billingPeriodDimension, values: [value] }],
        },
      ],
    },
    applicability_label: `Billing period: ${label}`,
    ...(validity === undefined ? {} : { validity }),
  }));
}

function pricingOffer(): WebsitePricingOffer {
  return {
    id: "b".repeat(64),
    title: "Genie Agents",
    group: "standalone",
    billing_mode: { label: "Hybrid" },
    state_summary: "2 pricing states",
    selectors: [
      {
        key: '{"namespace":"kmodels","value":"promotion"}',
        kind: "boolean",
        label: "Promotion",
        dimension: { namespace: "kmodels", value: "promotion" },
      },
    ],
    states: [
      {
        key: "state:0",
        state: "free",
        label: "Free",
        applicability: promotion(true),
        applicability_label: "Promotion",
      },
      {
        key: "state:1",
        state: "numeric",
        label: "Numeric",
        applicability: promotion(false),
        applicability_label: "No promotion",
      },
    ],
    rates: [],
    allowances: [],
    contributions: [],
    enrollment: [],
    settlement: [],
    unnormalized_count: 0,
    unnormalized: [],
  };
}

describe("provider pricing details", () => {
  it("uses the model rate controls and meter units for currency-dependent service prices", async () => {
    const offer = pricingOffer();
    const dimension = { namespace: "kmodels", value: "billing_currency" } as const;
    const values = ["CNY", "USD"].map((code) => ({
      key: code,
      label: code,
      value: { namespace: "kmodels" as const, value: code },
    }));
    offer.selectors = [
      {
        kind: "categorical",
        dimension,
        key: JSON.stringify(dimension),
        label: "Billing currency",
        values,
      },
    ];
    offer.states = [
      {
        key: "metered",
        state: "numeric",
        label: "Metered pricing",
        applicability: allContexts,
        applicability_label: "All currencies",
      },
    ];
    offer.rates = values.map(({ value }, index) => ({
      key: value.value,
      term_ref: "c".repeat(64),
      label: "Processed pages",
      amount: index === 0 ? "CNY 1.5" : "$0.225",
      unit: "per 1K pages",
      accessible_text: `${value.value} per 1K pages`,
      applicability: {
        any_of: [{ all_of: [{ kind: "categorical", dimension, values: [value] }] }],
      },
      applicability_label: value.value,
    }));
    const initial = load(
      await renderComponent(PricingServiceOffer, { offer, resourceTitle: "File parsing" }),
    );
    expect(initial("summary").first().text()).toContain("File parsing");
    expect(initial("summary").first().text()).toContain("Billing currency");
    expect(initial("fieldset").text()).toContain("Billing currency");
    expect(initial(".exact-rate")).toHaveLength(0);

    offer.rates = offer.rates.map((row, i) => (i === 1 ? { ...row, unit: "per page" } : row));
    for (const [i, { value }] of values.entries()) {
      for (const service of [false, true]) {
        const view = load(
          await renderComponent(PricingOfferBreakdown, {
            offer,
            service,
            boundSelectors: [{ kind: "categorical", dimension, value }],
          }),
        );
        expect(view("fieldset")).toHaveLength(0);
        expect(view(".exact-rate").text()).toBe(i === 0 ? "CNY 1.5" : "$0.225");
        expect(view(".rate-list dd small").text()).toBe(i === 0 ? "/ 1K pages" : "/ page");
      }
    }
  });
  it("resolves a service and a model meter against the same three conditions", async () => {
    const offer = pricingOffer();
    const region = { namespace: "kmodels", value: "region" } as const;
    const promotionDimension = { namespace: "kmodels", value: "promotion" } as const;
    const regions = ["east", "west"].map((key) => ({
      key,
      label: key,
      value: { namespace: "provider" as const, provider_id: "test", value: key },
    }));
    offer.selectors.push(billingPeriodSelector, {
      kind: "categorical",
      key: JSON.stringify(region),
      dimension: region,
      label: "Region",
      values: regions,
    });
    offer.rates = billingPeriodRates().flatMap((rate, i) =>
      regions.map(({ value }, j) => ({
        ...rate,
        key: rate.key + value.value,
        amount: `$${i * 2 + j + 1}`,
        accessible_text: `USD ${i * 2 + j + 1} per 1M tokens`,
        applicability: {
          any_of: rate.applicability.any_of.map(({ all_of }) => ({
            all_of: [
              ...all_of,
              { kind: "boolean" as const, dimension: promotionDimension, value: false },
              { kind: "categorical" as const, dimension: region, values: [value] },
            ],
          })),
        },
      })),
    );
    const [period] = billingPeriodValues;
    const west = regions[1];
    if (!period || !west) throw new Error("Missing fixture condition");
    const choices: PricingSelection[] = [
      { kind: "boolean", dimension: promotionDimension, value: false },
      { kind: "categorical", dimension: billingPeriodDimension, value: period.value },
      { kind: "categorical", dimension: region, value: west.value },
    ];
    for (const service of [false, true]) {
      const view = async (boundSelectors: PricingSelection[]) =>
        load(await renderComponent(PricingOfferBreakdown, { offer, service, boundSelectors }));
      const partial = await view(choices.slice(0, 2));
      expect(partial(".pricing-condition > label").text()).toBe("Region");
      expect(partial(".exact-rate")).toHaveLength(0);
      expect((await view(choices))(".exact-rate").text()).toBe("$2");
      const free = await view([{ kind: "boolean", dimension: promotionDimension, value: true }]);
      expect(free("fieldset")).toHaveLength(0);
      expect(free(".state-label").text()).toBe("Free");
    }
  });

  it("keeps fixed plan properties when the selected service operation is included", async () => {
    const offer = pricingOffer();
    offer.states = offer.states.map((row) =>
      row.state === "free" ? { ...row, state: "included", label: "Included" } : row,
    );
    offer.commercial_selection = {
      observed_at: "2026-10-01T00:00:00Z",
      claims: [
        { dimension: "billing_mode", target: "offer", value: "usage" } as const,
        { dimension: "resource_kind", target: "book", value: "service" } as const,
      ].map(({ dimension, target, value }) => ({
        dimension,
        target,
        coverage: "complete",
        applicability: allContexts,
        alternatives: [{ value: { namespace: "kmodels", value }, applicability: allContexts }],
      })),
    };
    offer.rates = billingPeriodRates()
      .slice(0, 1)
      .map((row) => ({ ...row, applicability: promotion(false) }));
    const boundSelectors = [
      { kind: "boolean", dimension: { namespace: "kmodels", value: "promotion" }, value: true },
    ] as const;
    const query = queryWebsiteCommercialOffer(
      offer,
      boundSelectors,
      [],
      "2026-11-01T00:00:00.000Z",
    );
    expect(query.fixed_choices.map(({ dimension }) => dimension).sort()).toEqual([
      "billing_mode",
      "resource_kind",
    ]);
    const html = await renderComponent(PricingOfferBreakdown, { offer, boundSelectors });
    expect(html).toContain('data-state="included"');
    expect(html).not.toMatch(/Billing basis|Resource kind|No rates match|class="exact-rate"/);
  });

  it("applies a sole canonical tier and restores a choice when another tariff is available", async () => {
    const dimension = { namespace: "kmodels", value: "service_tier" } as const;
    const standard = { namespace: "kmodels", value: "standard" } as const;
    const priority = { namespace: "kmodels", value: "priority" } as const;
    const scope = (value: typeof standard | typeof priority) => ({
      any_of: [{ all_of: [{ kind: "categorical" as const, dimension, values: [value] }] }],
    });
    const offer = pricingOffer();
    offer.states = [];
    offer.selectors = [
      {
        key: JSON.stringify(dimension),
        dimension,
        kind: "categorical",
        label: "Service tier",
        values: [{ key: "standard", label: "Standard", value: standard }],
      },
    ];
    const claim = {
      dimension: "service_tier" as const,
      target: "condition" as const,
      coverage: "complete" as const,
      applicability: allContexts,
      alternatives: [{ value: standard, applicability: scope(standard) }],
    };
    offer.commercial_selection = { observed_at: "2026-10-01T00:00:00Z", claims: [claim] };
    const rate = {
      key: "standard-rate",
      term_ref: "c".repeat(64),
      label: "Input text",
      amount: "$1",
      unit: "per 1M tokens",
      accessible_text: "$1 per 1M tokens",
      applicability: scope(standard),
      applicability_label: "Service tier: Standard",
    };
    offer.rates = [rate];
    const fixed = await renderComponent(PricingOfferBreakdown, { offer });
    expect(fixed).not.toContain("<output");
    expect(fixed).toContain('class="exact-rate"');
    expect(fixed).not.toMatch(/<select\b|role="radiogroup"/);
    expect(fixed).not.toContain("Price scope");
    expect(fixed).not.toContain("Usage conditions");

    // A native singleton keeps unqualified sibling prices instead of applying a scoped choice.
    const mixed = {
      ...offer,
      rates: [...offer.rates, { ...rate, key: "unqualified-rate", applicability: allContexts }],
    };
    expect(
      queryWebsiteCommercialOffer(mixed, [], [], "2026-11-01T00:00:00.000Z").fixed_choices,
    ).toEqual([]);
    expect(
      queryWebsiteCommercialOffer(
        mixed,
        [],
        [{ dimension: "service_tier", value: standard }],
        "2026-11-01T00:00:00.000Z",
      ).fixed_choices,
    ).toEqual([]);
    const mixedControls = await renderComponent(PricingOfferBreakdown, { offer: mixed });
    expect(mixedControls).not.toMatch(/<select\b|role="radiogroup"/);
    expect(mixedControls).not.toContain("<output");
    expect(mixedControls).toContain('class="exact-rate"');
    expect(
      queryWebsiteCommercialOffer(
        mixed,
        [{ kind: "categorical", dimension, value: standard }],
        [],
        "2026-11-01T00:00:00.000Z",
      ).offer.rates.map(({ key }) => key),
    ).toEqual(["standard-rate", "unqualified-rate"]);

    offer.commercial_selection.claims = [
      {
        ...claim,
        alternatives: [...claim.alternatives, { value: priority, applicability: scope(priority) }],
      },
    ];
    offer.rates.push({
      ...rate,
      key: "priority-rate",
      amount: "$2",
      applicability: scope(priority),
    });
    const selector = offer.selectors[0];
    if (selector?.kind !== "categorical") throw new Error("Missing tier selector");
    selector.values.push({ key: "priority", label: "Priority", value: priority });
    const selectable = await renderComponent(PricingOfferBreakdown, { offer });
    expect(selectable).toMatch(/<select\b|role="radiogroup"/);
    expect(selectable).toContain("Priority");
    expect(selectable).not.toContain('class="exact-rate"');
  });

  it("keeps closed conflicts grouped by meter and renders a filtered single quote", async () => {
    const offer = pricingOffer();
    offer.unnormalized = ["Input text", "Output text"].flatMap((label) =>
      [true, false].map((value) => ({
        key: `${label}:${value}`,
        label,
        impact: "base_price" as const,
        reason: "Conflicting values",
        details: [`${label} quote ${value ? "$1.20" : "$2.40"}`],
        possible_scope: promotion(value),
      })),
    );
    offer.unnormalized_count = offer.unnormalized.length;
    const html = await renderComponent(PricingOfferBreakdown, { offer });
    expect(html).toContain("Conflicting published prices");
    expect(html).not.toContain("Additional provider conditions may affect this rate");
    expect(html.match(/2 conflicting quotes/g)).toHaveLength(2);
    expect(html.match(/<strong[^>]*>Input text<\/strong>/g)).toHaveLength(1);
    expect(html.match(/<strong[^>]*>Output text<\/strong>/g)).toHaveLength(1);
    const groups = html.match(/<details[^>]*class="pricing-note-group"[^>]*>/g);
    expect(groups).toHaveLength(2);
    expect(groups?.every((tag) => !tag.includes("open"))).toBe(true);
    expect(load(html)(".pricing-note")).toHaveLength(0);

    const filtered = await renderComponent(PricingOfferBreakdown, {
      offer,
      boundSelectors: [
        { kind: "boolean", dimension: { namespace: "kmodels", value: "promotion" }, value: true },
      ],
    });
    expect(filtered).toContain("$1.20");
    expect(filtered).not.toContain("$2.40");
    expect(filtered).not.toContain("2 conflicting quotes");
    for (const note of offer.unnormalized) {
      const single = await renderComponent(PricingOfferBreakdown, {
        offer,
        matchedRows: [note.key],
      });
      for (const detail of note.details ?? []) expect(single).toContain(detail);
      expect(single).toContain(note.key.endsWith(":true") ? "Promotion" : "No promotion");
    }
  });

  it("keeps other incomplete pricing and informational notes distinct from price conflicts", async () => {
    const offer = pricingOffer();
    offer.unnormalized = [
      { key: "incomplete", label: "Unreviewed unit", impact: "base_price", reason: "Unknown unit" },
      { key: "information", label: "Billing policy", impact: "informational", reason: "Other" },
    ];
    const html = await renderComponent(PricingOfferBreakdown, { offer });
    expect(html).toContain("Some prices are unresolved");
    expect(html).toContain("Unreviewed unit: The billing unit for this charge is unresolved.");
    expect(html).not.toContain("Conflicting published prices");
    expect(html).toContain("Unreviewed unit");
    expect(html).toContain("Billing policy");
  });

  it("names a missing catalog price without claiming provider non-publication", async () => {
    const offer = pricingOffer();
    offer.unnormalized = [
      {
        key: "cache-read",
        label: "Unpublished cache read",
        impact: "base_price",
        reason: "Unknown amount",
        possible_scope: promotion(true),
      },
    ];
    offer.unnormalized_count = 1;
    const html = await renderComponent(PricingOfferBreakdown, {
      offer,
      boundSelectors: [
        { kind: "boolean", dimension: { namespace: "kmodels", value: "promotion" }, value: true },
      ],
    });
    const warning = html.match(/<div\b[^>]*class="pricing-warning"[\s\S]*?<\/div>/)?.[0];
    expect(warning).toContain("Cache read: This catalog has no exact price for this charge.");
    expect(html).not.toContain("Unpublished cache read");
    expect(html).not.toContain("Additional provider conditions");
    expect(html).not.toContain("May change the price in the matching context.");
    const outside = await renderComponent(PricingOfferBreakdown, {
      offer,
      boundSelectors: [
        { kind: "boolean", dimension: { namespace: "kmodels", value: "promotion" }, value: false },
      ],
    });
    expect(outside).not.toContain('class="pricing-warning"');
    expect(outside).not.toContain("Unpublished cache read");
  });

  it("uses the shared context controls for conditional service pricing", async () => {
    const html = await renderComponent(PricingOfferBreakdown, {
      offer: pricingOffer(),
      service: true,
    });

    expect(html).toMatch(/<legend\b[^>]*>Usage conditions<\/legend>/);
    expect(html).toContain("Promotion");
    expect(html).toContain("Yes");
    expect(html).toContain("No");
    expect(html).not.toContain("2 pricing states");
    expect(html).not.toContain('class="published-status"');
    expect(html).not.toContain("/pricing/index.json");
  });

  it("uses the current and upcoming timeline for standalone services without a model reference", async () => {
    vi.useFakeTimers();
    const transition = "2026-10-31T16:00:00.000Z";
    const offer = pricingOffer();
    offer.selectors = [];
    offer.states = [
      {
        key: "current",
        state: "numeric",
        label: "Metered pricing",
        applicability: allContexts,
        applicability_label: "All contexts",
        validity: { until: { value: transition, precision: "datetime", inclusive: false } },
      },
      {
        key: "next",
        state: "numeric",
        label: "Metered pricing",
        applicability: allContexts,
        applicability_label: "All contexts",
        validity: { from: { value: transition, precision: "datetime", inclusive: true } },
      },
    ];
    offer.rates = offer.states.map((state, index) => ({
      ...state,
      term_ref: "c".repeat(64),
      label: "Search",
      amount: index === 0 ? "$0" : "$0.75",
      unit: "per 1K requests",
      accessible_text: index === 0 ? "Free search" : "Paid search",
      driver: {
        label: "Search requests",
        definition: index === 0 ? "Current billing qualification" : "Future billing qualification",
        aggregation: "Request",
        resolution_phase: "outcome",
        ...(index === 0 ? {} : { minimum: "60 seconds per session" }),
      },
    }));
    vi.setSystemTime(new Date("2026-10-20T00:00:00.000Z"));
    const before = await renderComponent(PricingOfferBreakdown, { offer, service: true });
    expect(before).toContain("$0<");
    expect(before).toContain(`datetime="${transition}"`);
    expect(before).toContain("Upcoming rates");
    expect(before).not.toContain("$0.75");
    expect(before).not.toContain("billing qualification");
    expect(before).not.toContain("Minimum 60 seconds per session");

    vi.setSystemTime(new Date(transition));
    const after = await renderComponent(PricingOfferBreakdown, { offer, service: true });
    expect(after).toContain("$0.75");
    expect(after).not.toContain("Upcoming rates");
    expect(after).not.toContain("Validity-qualified");
    expect(after).not.toContain("billing qualification");
    expect(load(after)(".rate-list dt small").text()).toBe("Minimum 60 seconds per session");
  });

  it("renders one informational note for all supported billing currencies", async () => {
    const offer = pricingOffer();
    const dimension = { namespace: "kmodels" as const, value: "billing_currency" as const };
    const scopes = ["USD", "CNY"].map((value) => ({
      any_of: [
        {
          all_of: [
            {
              kind: "categorical" as const,
              dimension,
              values: [{ namespace: "provider" as const, provider_id: "test", value }],
            },
          ],
        },
      ],
    }));
    offer.states = [
      { ...offer.states[0]!, applicability: { any_of: scopes.flatMap((s) => s.any_of) } },
    ];
    offer.unnormalized = scopes.map((possible_scope, index) => ({
      key: String(index),
      label: "Billing period applicability",
      reason: "Other",
      impact: "informational",
      details: ["Peak / Off-peak applicability"],
      possible_scope,
    }));
    const html = await renderComponent(PricingOfferBreakdown, { offer, modelRef: "test/model" });
    expect(html.match(/Billing period applicability/g)).toHaveLength(1);
    expect(html).not.toContain("Applies when");
    expect(html).not.toContain("Choose Billing currency");
  });

  it("shows a categorical billing-period selector with its daily rule", async () => {
    const offer = pricingOffer();
    offer.selectors = [billingPeriodSelector];
    offer.rates = billingPeriodRates();

    const html = await renderComponent(PricingOfferBreakdown, {
      offer,
      modelRef: "test/model",
    });

    expect(html).toMatch(/<legend\b[^>]*>Usage conditions<\/legend>/);
    expect(html).not.toContain('class="pricing-context"');
    expect(html).not.toContain(">Pricing options</h6>");
    expect(html).not.toContain("Select Billing period to see rates.");
    expect(html).toContain('<details class="schedule-rule"');
    expect(html).not.toContain('<details class="schedule-rule" open');
    expect(html).toContain("Weekly rule · UTC");
    expect(html).toContain("Mon–Fri · 01:00–04:00, 06:00–10:00");
    expect(html).toContain("All other times");
    expect(html).not.toContain("current period");
  });

  it("shows the current rate plan before resolving a recurring schedule", async () => {
    vi.useFakeTimers();
    const offer = pricingOffer();
    const transition = "2026-08-16T16:00:00.000Z";
    offer.state_summary = "2 pricing states";
    offer.states = [
      {
        key: "state:current",
        state: "numeric",
        label: "Metered pricing",
        applicability: allContexts,
        applicability_label: "All contexts",
        validity: {
          until: { value: transition, precision: "datetime", inclusive: false },
        },
      },
      {
        key: "state:upcoming",
        state: "numeric",
        label: "Metered pricing",
        applicability: allContexts,
        applicability_label: "All contexts",
        validity: { from: { value: transition, precision: "datetime" } },
      },
    ];
    offer.selectors = [billingPeriodSelector];
    offer.rates = [
      {
        key: "rate:current",
        term_ref: "c".repeat(64),
        label: "Input text",
        amount: "$0.90",
        unit: "per 1M tokens",
        accessible_text: "Current input text rate",
        applicability: allContexts,
        applicability_label: "All contexts",
        validity: {
          until: { value: transition, precision: "datetime", inclusive: false },
        },
      },
      ...billingPeriodRates({ from: { value: transition, precision: "datetime" } }),
    ];

    vi.setSystemTime(new Date("2026-08-15T00:00:00.000Z"));
    const before = await renderComponent(PricingOfferBreakdown, {
      offer,
      modelRef: "test/model",
    });
    expect(before).toContain("Upcoming rates");
    expect(before).toContain(`datetime="${transition}"`);
    expect(before).toContain("$0.90");
    expect(before).not.toContain("Billing period");
    expect(before).not.toContain("Pricing states");
    expect(before).not.toContain("currentness not asserted");

    vi.setSystemTime(new Date(transition));
    const after = await renderComponent(PricingOfferBreakdown, {
      offer,
      modelRef: "test/model",
    });
    expect(after).not.toContain("Upcoming rates");
    expect(after).not.toContain("$0.90");
    expect(after).toContain("Billing period");
    expect(after).toContain("Weekly rule · UTC");
    expect(after).not.toContain("Pricing states");
  });

  it("uses the same service cards for model-linked and independent provider offers", async () => {
    const independent = pricingOffer();
    const linked = { ...independent, group: "optional_service" } satisfies WebsitePricingOffer;
    const modelHtml = await renderComponent(PricingServiceOffer, {
      offer: linked,
      modelRef: "test/model",
    });
    const providerHtml = await renderComponent(PricingServiceOffer, { offer: independent });
    for (const html of [modelHtml, providerHtml]) {
      expect(html).toContain('class="rate-offer"');
      expect(html).toContain('class="rate-offer-heading"');
      expect(html).toContain('class="offer-breakdown"');
      expect(html).toMatch(/<legend\b[^>]*>Usage conditions<\/legend>/);
      expect(html).not.toContain('class="provider-offer"');
    }
    expect(modelHtml).toContain('data-kind="optional_service"');
    expect(providerHtml).toContain('data-kind="standalone"');
  });

  it("keeps pending and failed offer details explicit in the common card", async () => {
    const full = pricingOffer();
    const summary = {
      id: full.id,
      title: full.title,
      billing_mode: full.billing_mode,
      state_summary: full.state_summary,
      offer_refs: [[0, 0]],
    } satisfies WebsiteProviderPricingOffer;
    const pending = await renderComponent(PricingServiceOffer, { offer: summary });
    expect(pending).toContain("Loading pricing…");
    expect(pending).not.toContain('class="rate-list"');
    const failed = await renderComponent(PricingServiceOffer, {
      offer: summary,
      error: "Pricing is temporarily unavailable.",
    });
    expect(failed).toContain('role="alert"');
    expect(failed).toContain("Pricing is temporarily unavailable.");
    expect(failed).toContain("Pricing unavailable");
    expect(failed).toContain("Refresh page");
    expect(failed).not.toContain('class="rate-list"');
  });

  it("keeps raw-only provider facts in the common service list", async () => {
    const provider = {
      id: "test",
      name: "Test",
      pricing_coverage: {
        representative_models: 0,
        offer_models: 0,
        unknown_models: 0,
        not_applicable_models: 0,
        standalone_resources: 2,
        detail_chunks: 1,
      },
    } satisfies WebsiteProvider;
    const offer = pricingOffer();
    const summary = {
      id: offer.id,
      title: offer.title,
      billing_mode: offer.billing_mode,
      state_summary: offer.state_summary,
      offer_refs: [[0, 0]],
    } satisfies WebsiteProviderPricingOffer;
    const detail = {
      schema_version: 3,
      data_version: "a".repeat(64),
      provider_id: provider.id,
      chunk: 0,
      resources: [
        {
          id: "c".repeat(64),
          title: "Reviewed service",
          kind: "Service",
          raw_only: false,
          offers: [{ ...summary, id: "e".repeat(64) }],
        },
        {
          id: "d".repeat(64),
          title: "Unmapped source row",
          kind: "Service",
          raw_only: true,
          offers: [summary],
        },
      ],
    } satisfies WebsiteProviderPricingDetail;

    const html = await renderComponent(ProviderPricingDetails, {
      provider,
      detail,
      loading: false,
      error: undefined,
      active: false,
      excludedOfferIds: [],
    });

    expect(html.match(/class="rate-offer"/g)).toHaveLength(2);
    expect(html).toContain("Reviewed service");
    expect(html).toContain("Unmapped source row");
    expect(html).not.toContain('type="search"');
    expect(html).not.toContain("Normalized resources");
    expect(html).not.toContain("provider-offer-summary");

    const excluded = await renderComponent(ProviderPricingDetails, {
      provider,
      detail,
      loading: false,
      error: undefined,
      active: false,
      excludedOfferIds: [summary.id],
    });
    expect(excluded.match(/class="rate-offer"/g)).toHaveLength(1);
    expect(excluded).toContain("Reviewed service");
    expect(excluded).not.toContain("Unmapped source row");

    const many = {
      ...detail,
      resources: [
        {
          ...detail.resources[0]!,
          offers: Array.from({ length: 15 }, (_, index) => ({
            ...summary,
            id: String(index).padStart(64, "0"),
            title: `Service ${index}`,
          })),
        },
      ],
    } satisfies WebsiteProviderPricingDetail;
    const bounded = await renderComponent(ProviderPricingDetails, {
      provider,
      detail: many,
      loading: false,
      error: undefined,
      active: false,
      excludedOfferIds: [],
    });
    expect(bounded.match(/class="rate-offer"/g)).toHaveLength(12);
    expect(bounded).toContain("Show more services");
    expect(bounded).toContain('type="search"');
    expect(bounded).not.toContain("Service 14");
  });
});
