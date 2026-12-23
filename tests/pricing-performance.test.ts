import { expect, it, vi } from "vite-plus/test";
import { matchInferencePrices } from "../src/pricing/inference-matching.ts";
import * as applicability from "../src/catalog/pricing-applicability.ts";
import { createPricingQuery, pricingSelection } from "../src/catalog/pricing-selector-input.ts";
import { queryWebsiteCommercialOffer } from "../src/catalog/website-commercial-query.ts";
import * as selection from "../src/pricing/selection.ts";
import {
  pricingPerformanceFixture,
  commercialChoice,
  fixtureInstant,
} from "./performance/pricing-fixture.ts";

it("shares equivalent probes within an inspector while preserving the full selection and clock", () => {
  const subject = pricingPerformanceFixture(4, true);
  const data = subject.prices[0]?.matching;
  const region = subject.offers[0]?.selectors.find((s) => s.dimension.value === "region");
  if (!data || region?.kind !== "categorical") throw Error("Missing regional pricing");
  const regions = region.values.map(({ key }) => pricingSelection(region, key));
  const [first, second] = regions;
  if (!first || !second) throw Error("Missing regions");
  const run = vi.fn(matchInferencePrices);
  const match = createPricingQuery(run);
  const choices = [commercialChoice("speed", "optimized")];
  const a = match(data, [first], fixtureInstant, undefined, undefined, choices);
  expect(a.candidates.length).toBeGreaterThan(0);
  expect(match(data, [second], fixtureInstant, undefined, undefined, choices).candidates).toEqual(
    [],
  );
  expect(match(data, [{ ...first }], fixtureInstant, undefined, undefined, [...choices])).toBe(a);
  expect(run).toHaveBeenCalledTimes(2);
  expect(
    match(data, [first], fixtureInstant, "another-offer", undefined, choices).candidates,
  ).toEqual([]);
  expect(match(data, [first], fixtureInstant, undefined, undefined, [])).not.toBe(a);
  expect(
    match(data, [first], "2025-12-31T23:59:59.000Z", undefined, undefined, choices),
  ).toMatchObject({
    status: "unknown",
    candidates: [],
    unresolved_choices: [{ dimension: "speed", reason: "validity" }],
  });
  expect(match(data, [first], fixtureInstant, undefined, undefined, choices)).not.toBe(a);
  expect(
    match({ ...data, rules: [] }, [first], fixtureInstant, undefined, undefined, choices).reason,
  ).toBe("unreviewed_id");
});

it.each([24, 48])(
  "indexes offer selector values without rescanning tariffs for each of %i regions",
  (regions) => {
    const offer = pricingPerformanceFixture(regions, true).offers[0];
    if (!offer) throw Error("Missing regional offer");
    const evaluate = vi.spyOn(applicability, "evaluateApplicability");
    try {
      const selected = queryWebsiteCommercialOffer(
        offer,
        [],
        [commercialChoice("speed", "optimized")],
        fixtureInstant,
      );
      const region = selected.offer.selectors.find((s) => s.dimension.value === "region");
      expect(region?.kind === "categorical" && region.values.map((v) => v.label)).toEqual(
        Array.from({ length: regions / 4 }, (_, i) => "region-" + i * 4),
      );
      const probes = evaluate.mock.calls.filter(
        ([, values]) => values.length === 1 && values[0]?.dimension.value === "region",
      );
      expect(probes).toHaveLength(0);
    } finally {
      evaluate.mockRestore();
    }
  },
);

it.each([24, 48])("bounds full matcher row work for %i regional tariffs", (regions) => {
  const data = pricingPerformanceFixture(regions).prices[0]?.matching;
  if (data === undefined) throw new Error("Missing fixture matching data");
  const rows = data.offers.flatMap((offer) => offer.terms.flatMap((term) => term.variants)).length;
  const validate = vi.spyOn(selection, "validateSelectors");
  try {
    for (const tier of ["priority", "standard", "flex", "priority"]) {
      validate.mockClear();
      const result = matchInferencePrices(data, [], fixtureInstant, undefined, undefined, [
        commercialChoice("service_tier", tier),
      ]);
      expect(result.candidates.length).toBeGreaterThan(0);
      expect(result.unresolved_choices).toEqual([]);
      const visits = validate.mock.calls.reduce((sum, [, scopes]) => sum + scopes.length, 0);
      // Standard also probes both speeds; regional claim count must not add more passes.
      const passes = tier === "standard" ? 8 : 6;
      const states = data.offers.reduce((sum, offer) => sum + offer.states.length, 0);
      expect(visits).toBeLessThanOrEqual((rows + states) * passes);
    }
  } finally {
    validate.mockRestore();
  }
});
