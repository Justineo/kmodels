import assert from "node:assert/strict";
import type { Page } from "playwright";
import { unconditionalApplicability } from "../../src/catalog/pricing-canonical.ts";
import { priceStates } from "../../src/catalog/pricing-vocabulary.ts";
import type { PriceStateVariant } from "../../src/catalog/pricing-schema.ts";
import type { WebsitePricingOffer } from "../../src/catalog/website-schema.ts";
import type { PricingPerformanceCase } from "./pricing-fixture.ts";

// Each operation has a different published outcome. Only one has a numeric tariff.
const labels = {
  numeric: "Metered pricing",
  included: "Included",
  free: "Free",
  externally_billed: "Externally billed",
  custom_quote: "Custom quote",
  not_published: "Price not published",
  not_supported: "Not supported",
} satisfies Record<PriceStateVariant["state"], string>;
const dimension = { namespace: "kmodels", value: "operation" } as const;
const operations = priceStates.map((state, index) => {
  const key = `operation-${index}`;
  const value = { namespace: "provider" as const, provider_id: "fixture", value: key };
  const applicability = {
    any_of: [{ all_of: [{ kind: "categorical" as const, dimension, values: [value] }] }],
  };
  return { state, label: labels[state], key, value, applicability };
});

function mixedService(
  metered: (typeof operations)[number],
  availableOperations = operations,
): PricingPerformanceCase {
  const offer: WebsitePricingOffer = {
    id: "a".repeat(64),
    title: "Service",
    group: "optional_service",
    state_summary: "Multiple pricing states",
    billing_mode: { label: "Usage" },
    commercial_selection: {
      observed_at: "2026-01-01T00:00:00.000Z",
      claims: [
        { dimension: "billing_mode", target: "offer", value: "usage" } as const,
        { dimension: "resource_kind", target: "book", value: "service" } as const,
      ].map(({ dimension, target, value }) => ({
        dimension,
        target,
        coverage: "complete",
        applicability: unconditionalApplicability,
        alternatives: [
          { value: { namespace: "kmodels", value }, applicability: unconditionalApplicability },
        ],
      })),
    },
    selectors: [
      {
        kind: "categorical",
        label: "Operation",
        dimension,
        key: JSON.stringify(dimension),
        values: availableOperations.map(({ key, value, label }) => ({ key, value, label })),
      },
    ],
    states: availableOperations.map(({ key, state, label, applicability }) => ({
      key,
      state,
      label,
      applicability,
      applicability_label: key,
    })),
    rates: [
      {
        key: "runtime",
        term_ref: "b".repeat(64),
        label: "Runtime",
        amount: "$3",
        unit: "per hour",
        accessible_text: "$3 per hour",
        applicability: metered.applicability,
        applicability_label: metered.key,
      },
    ],
    allowances: [],
    contributions: [],
    enrollment: [],
    settlement: [],
    unnormalized_count: 0,
    unnormalized: [],
  };
  return { name: "mixed-service", modelRef: "fixture/model", prices: [], offers: [offer] };
}

export async function checkServicePricing(page: Page) {
  const metered = operations.find(({ state }) => state === "numeric");
  assert(metered);
  const initial = await page.evaluate(
    (subject) => window.pricingBenchmark.mount(subject, "offer"),
    mixedService(metered),
  );
  assert.deepEqual(
    initial.controls.map(({ label }) => label),
    ["Operation"],
  );
  assert.deepEqual(initial.rates, [], "An unresolved operation must not inherit the metered price");
  const [control] = initial.controls;
  assert(control);
  assert.deepEqual(
    control.options.map(({ value }) => value).sort(),
    operations.map(({ key }) => key).sort(),
  );
  for (const operation of operations.filter(({ state }) => state !== "numeric")) {
    const choices: (typeof operations)[number][] = [operation, metered];
    for (const { key, state, label } of choices) {
      const next: typeof initial = await page.evaluate(
        ({ id, key }) => window.pricingBenchmark.select(id, key),
        {
          id: control.id,
          key,
        },
      );
      assert.deepEqual(
        next.controls.map(({ label, value }) => [label, value]),
        [["Operation", key]],
        state,
      );
      assert.deepEqual(next.rates, state === "numeric" ? ["$3"] : [], state);
      assert.deepEqual(
        await page.locator(".state-label:visible").allTextContents(),
        [label],
        state,
      );
      assert.doesNotMatch(next.text, /No rates match|Choose the options above/, state);
    }
  }
  const cleared = await page.evaluate((id) => window.pricingBenchmark.select(id, ""), control.id);
  assert.deepEqual(cleared.rates, []);
  assert.deepEqual(await page.locator(".state-label:visible").allTextContents(), []);
  assert.deepEqual(cleared.controls, initial.controls);

  const included = operations.find(({ state }) => state === "included");
  assert(included);
  await page.evaluate(
    (subject) => window.pricingBenchmark.mount(subject, "offer"),
    mixedService(metered, [metered, included]),
  );
  const group = page.getByRole("radiogroup", { name: "Operation" });
  const meteredSegment = group.locator("label", { hasText: metered.label });
  const includedSegment = group.locator("label", { hasText: included.label });
  const [meteredBox, includedBox] = await Promise.all([
    meteredSegment.boundingBox(),
    includedSegment.boundingBox(),
  ]);
  assert(meteredBox && includedBox);
  assert(includedBox.width < meteredBox.width, "Each segment should fit its own label");
  assert(
    await group.evaluate(
      (track) => track.getBoundingClientRect().width < (track.parentElement?.clientWidth ?? 0),
    ),
    "The radio group should fit its segments within the available space",
  );

  await includedSegment.click();
  const app = page.locator("#app");
  await app.evaluate((element) => (element.style.width = "120px"));
  const dropdown = page.getByRole("combobox", { name: "Operation" });
  await dropdown.waitFor();
  assert.equal(await dropdown.inputValue(), included.key);
  await app.evaluate((element) => element.style.removeProperty("width"));
  await group.waitFor();
  assert(await group.getByRole("radio", { name: included.label }).isChecked());

  const subject = mixedService(metered);
  const [offer] = subject.offers;
  assert(offer);
  offer.unnormalized = ["Input", "Output"].flatMap((label) =>
    [metered, included].map(({ key, applicability }, index) => ({
      key: `${label}:${key}`,
      label,
      impact: "base_price" as const,
      reason: "Conflicting values",
      details: [`${label} quote $${index + 1}`],
      possible_scope: applicability,
    })),
  );
  offer.unnormalized_count = offer.unnormalized.length;
  await page.evaluate((data) => window.pricingBenchmark.mount(data, "offer"), subject);
  const notes = page.locator(".pricing-disclosure > summary");
  const meters = page.locator(".pricing-note-group > summary");
  const rows = page.locator(".pricing-note");
  assert.equal(await rows.count(), 0);
  await notes.click();
  assert.equal(await meters.count(), 2);
  assert.equal(await rows.count(), 0);
  await meters.first().click();
  await rows.first().waitFor();
  const quotes = await rows.allTextContents();
  assert.equal(quotes.length, 2);
  for (const [index, quote] of quotes.entries()) {
    assert(quote.includes(`Input quote $${index + 1}`));
    assert(quote.includes("Operation"));
  }
  await notes.click();
  await rows.first().waitFor({ state: "detached" });
  await notes.click();
  await rows.first().waitFor();
  assert.deepEqual(await rows.allTextContents(), quotes);
  await meters.first().click();
  await rows.first().waitFor({ state: "detached" });
}
