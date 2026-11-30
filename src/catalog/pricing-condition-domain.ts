import { canonicalJson } from "./canonical-value.ts";
import { decimalsEqual } from "./pricing.ts";
import type { SourcePriceFact } from "./pricing-source.ts";

/** The caller supplies the supported domain independently of the price rows. */
export function coversPriceDomain(
  supported: readonly string[] | undefined,
  priced: ReadonlySet<string>,
): boolean {
  return (
    supported !== undefined &&
    supported.length > 0 &&
    new Set(supported).size === supported.length &&
    priced.size === supported.length &&
    supported.every((value) => priced.has(value))
  );
}

/** Compare the same meter in the same commercial context. Keep each native observation. */
export function removeInvariantPriceCondition(
  rates: SourcePriceFact[],
  dimension: NonNullable<SourcePriceFact["covered_categories"]>[number]["dimension"],
  supported: readonly string[],
): SourcePriceFact[] {
  if (!supported.length || !rates.some((rate) => rate.conditions[dimension] !== undefined))
    return rates;
  const groups = new Map<string, SourcePriceFact[]>();
  for (const rate of rates) {
    const conditions = { ...rate.conditions };
    delete conditions[dimension];
    const key = canonicalJson([
      rate.source_ref,
      rate.meter,
      Object.fromEntries(Object.entries(conditions).filter(([, value]) => value !== undefined)),
    ]);
    const group = groups.get(key);
    if (group) group.push(rate);
    else groups.set(key, [rate]);
  }
  const redundant = new Set<SourcePriceFact>();
  for (const group of groups.values()) {
    const first = group[0];
    if (
      !first ||
      !group.every(
        (rate) => rate.conditions[dimension] !== undefined && sameSourceRateTerms(rate, first),
      )
    )
      continue;
    const values = new Set(group.flatMap((rate) => rate.conditions[dimension] ?? []));
    if (coversPriceDomain(supported, values)) for (const rate of group) redundant.add(rate);
  }
  return rates.map((rate) => {
    if (!redundant.has(rate)) return rate;
    const { [dimension]: value, ...conditions } = rate.conditions;
    if (value === undefined) return rate;
    return {
      ...rate,
      conditions,
      covered_categories: [...(rate.covered_categories ?? []), { dimension, value }],
    };
  });
}

export function sameSourceRateTerms(left: SourcePriceFact, right: SourcePriceFact): boolean {
  return (
    left.currency === right.currency &&
    left.unit === right.unit &&
    decimalsEqual(left.price, right.price) &&
    left.raw_validity === right.raw_validity &&
    left.resolution_policy === right.resolution_policy &&
    canonicalJson(left.charge_binding ?? null) === canonicalJson(right.charge_binding ?? null)
  );
}
