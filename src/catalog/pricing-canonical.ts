import {
  canonicalJsonFromValidated,
  canonicalJsonKey as canonicalKey,
  compareUtf8,
  uniqueCanonicalValues,
  withCanonicalKeyCache,
} from "./canonical-value.ts";
import { pricingLimits } from "./pricing-constants.ts";
import { integerLower, integerUpper, isWholeNumberDimension } from "./pricing-dimension-kind.ts";
import { compareRationals, rationalFromDecimal } from "./pricing-rational.ts";
import type {
  PriceApplicability,
  PriceCategoricalValue,
  PriceCondition,
  PriceDimension,
  PriceRateVariant,
  PriceContributionVariant,
  UnitExpression,
} from "./pricing-schema.ts";

export const unconditionalApplicability: PriceApplicability = {
  any_of: [{ all_of: [] }],
};

// Acquisition contracts qualify a rate just as its amount does. Audit evidence
// may be combined, but a mapping or formula must not spread to another scope.
export function rateVariantIdentity(
  variant: Pick<PriceRateVariant, "price" | "validity" | "charge_binding" | "selector_sources">,
) {
  const { observations: _observations, ...binding } = variant.charge_binding ?? {};
  return {
    price: variant.price,
    ...(variant.validity === undefined ? {} : { validity: variant.validity }),
    ...(variant.charge_binding === undefined ? {} : { charge_binding: binding }),
    ...(variant.selector_sources === undefined
      ? {}
      : {
          selector_sources: uniqueCanonicalValues(
            variant.selector_sources.map(({ observations: _observations, ...source }) => source),
          ),
        }),
  };
}

export function contributionVariantValue(
  variant: Pick<PriceContributionVariant, "target_rate_refs" | "charge_bindings">,
) {
  return [
    variant.target_rate_refs,
    uniqueCanonicalValues(
      variant.charge_bindings.map(({ observations: _observations, ...binding }) => binding),
    ),
  ];
}

function applicabilityCaches() {
  return {
    exactClauseIndexes: new WeakMap<PriceApplicability, ReadonlySet<string>>(),
    overlapResults: new WeakMap<PriceApplicability, WeakMap<PriceApplicability, boolean>>(),
    containmentResults: new WeakMap<PriceApplicability, WeakMap<PriceApplicability, boolean>>(),
    conditionIndexes: new WeakMap<PriceCondition[], ReadonlyMap<string, PriceCondition>>(),
    categoricalIndexes: new WeakMap<PriceCondition, ReadonlySet<string>>(),
  };
}

let caches = applicabilityCaches();

// Keep memoization within a synchronous provider phase, without tying its cached
// strings and indexes to the full lifetime of an accepted or previous price graph.
export function withPricingCanonicalCache<T>(operation: () => T): T {
  const previous = caches;
  caches = applicabilityCaches();
  try {
    return withCanonicalKeyCache(operation);
  } finally {
    caches = previous;
  }
}

export function normalizeUnitExpression(expression: UnitExpression): UnitExpression {
  const factors = new Map<string, UnitExpression["factors"][number]>();
  for (const factor of expression.factors) {
    if (!Number.isSafeInteger(factor.power) || factor.power < 1)
      throw new Error("Unit factor power must be a positive safe integer");
    const key = canonicalKey(factor.unit);
    const previous = factors.get(key);
    const power = (previous?.power ?? 0) + factor.power;
    if (power > pricingLimits.unitFactorPower) throw new Error("Unit factor power limit exceeded");
    factors.set(key, { unit: factor.unit, power });
  }
  if (factors.size > pricingLimits.unitFactors) throw new Error("Unit factor limit exceeded");
  return {
    factors: [...factors.values()].sort((left, right) =>
      compareUtf8(canonicalKey(left.unit), canonicalKey(right.unit)),
    ),
  };
}

export function canonicalizeApplicability(value: PriceApplicability): PriceApplicability {
  const clauses = new Map<string, PriceApplicability["any_of"][number]>();
  for (const { all_of } of value.any_of) {
    const conditions = normalizeClause(all_of);
    if (conditions === undefined) continue;
    const clause = { all_of: conditions };
    clauses.set(canonicalKey(clause), clause);
    if (clauses.size > pricingLimits.applicabilityClauses)
      throw new Error("Applicability clause limit exceeded");
  }
  if (!clauses.size) throw new Error("Applicability has no satisfiable clause");
  return { any_of: [...clauses].sort(([a], [b]) => compareUtf8(a, b)).map(([, clause]) => clause) };
}

export function unionApplicabilities(values: PriceApplicability[]): PriceApplicability {
  return canonicalizeApplicability({
    any_of: values.flatMap(({ any_of }) => any_of),
  });
}

// Only complete domains can disappear. Match the remaining predicates exactly so that
// equal prices across a diagonal of region/tier combinations retain both conditions.
export function reducePriceConditionClauses(
  clauses: PriceCondition[][],
  supplied?: ReadonlyMap<string, unknown>,
  preserve?: ReadonlySet<string>,
): PriceCondition[][] {
  if (clauses.length === 1) {
    const clause = clauses[0];
    const full = (condition: PriceCondition) =>
      isFullRange(condition) && !preserve?.has(canonicalKey(condition.dimension));
    if (!clause?.some(full)) return clauses;
    return [clause.filter((condition) => !full(condition))];
  }
  const starts = new Set<string>();
  const ends = new Set<string>();
  for (const clause of clauses)
    for (const condition of clause) {
      if (condition.kind === "categorical") continue;
      const key = canonicalKey(condition.dimension);
      if (condition.kind === "boolean") (condition.value ? starts : ends).add(key);
      else {
        if (startsAtZero(condition)) starts.add(key);
        if (condition.upper === undefined) ends.add(key);
      }
    }
  const ordered = [...starts]
    .filter((key) => ends.has(key) && !preserve?.has(key))
    .sort(compareUtf8);
  let reduced: boolean;
  do {
    reduced = false;
    for (const dimension of ordered) {
      const groups = new Map<
        string,
        { rest: PriceCondition[]; values: PriceCondition[]; originals: PriceCondition[][] }
      >();
      const next: PriceCondition[][] = [];
      for (const clause of clauses) {
        const condition = clause.find(
          (item) => item.kind !== "categorical" && canonicalKey(item.dimension) === dimension,
        );
        if (!condition) {
          next.push(clause);
          continue;
        }
        const rest = clause.filter((item) => item !== condition);
        const key = JSON.stringify(rest.map(canonicalKey).sort(compareUtf8));
        const group = groups.get(key) ?? { rest, values: [], originals: [] };
        group.values.push(condition);
        group.originals.push(clause);
        groups.set(key, group);
      }
      let changed = false;
      for (const group of groups.values()) {
        if (coversScalarDomain(group.values, supplied !== undefined && !supplied.has(dimension))) {
          next.push(group.rest);
          changed = true;
        } else next.push(...group.originals);
      }
      if (changed) {
        clauses = next;
        reduced = true;
      }
    }
  } while (reduced);
  return clauses;
}

function startsAtZero({ lower }: Extract<PriceCondition, { kind: "decimal_range" }>): boolean {
  return lower === undefined || (lower.value === "0" && lower.inclusive);
}

function isFullRange(condition: PriceCondition): boolean {
  return (
    condition.kind === "decimal_range" && condition.upper === undefined && startsAtZero(condition)
  );
}

function coversScalarDomain(values: PriceCondition[], missingInput: boolean): boolean {
  const first = values[0];
  if (first?.kind === "boolean")
    return (
      values.every((item) => item.kind === "boolean") &&
      values.some((item) => item.kind === "boolean" && item.value !== first.value)
    );
  if (first?.kind !== "decimal_range") return false;
  const ranges = values.filter((item) => item.kind === "decimal_range");
  if (
    ranges.length !== values.length ||
    !ranges.some((item) => item.upper === undefined) ||
    !ranges.some(startsAtZero) ||
    ranges.some((item) => canonicalKey(item.unit) !== canonicalKey(first.unit))
  )
    return false;
  ranges.sort((a, b) => {
    if (!a.lower) return b.lower ? -1 : 0;
    if (!b.lower) return 1;
    return (
      compareDecimals(a.lower.value, b.lower.value) ||
      Number(b.lower.inclusive) - Number(a.lower.inclusive)
    );
  });
  let end = ranges[0]?.upper;
  const whole = missingInput && isWholeNumberDimension(first.dimension);
  for (const range of ranges.slice(1)) {
    if (end === undefined) return true;
    if (range.lower) {
      const gap = compareDecimals(range.lower.value, end.value);
      if (gap > 0 || (gap === 0 && !end.inclusive && !range.lower.inclusive)) {
        if (!whole) return false;
        const last = integerUpper(end);
        if (last === undefined || integerLower(range.lower) > last + 1n) return false;
      }
    }
    if (!upperContains(end, range.upper)) end = range.upper;
  }
  return end === undefined;
}

export function minimalRateApplicability(
  scope: PriceApplicability,
  sources?: PriceRateVariant["selector_sources"],
): PriceApplicability {
  const clauses = scope.any_of.map(({ all_of }) => all_of);
  const preserve = sources?.length
    ? new Set(sources.map(({ dimension }) => canonicalKey(dimension)))
    : undefined;
  const reduced = reducePriceConditionClauses(clauses, undefined, preserve);
  return reduced === clauses
    ? scope
    : canonicalizeApplicability({ any_of: reduced.map((all_of) => ({ all_of })) });
}

export function applicabilitiesOverlap(
  left: PriceApplicability,
  right: PriceApplicability,
): boolean {
  const cached = caches.overlapResults.get(left)?.get(right);
  if (cached !== undefined) return cached;
  const result = left.any_of.some((leftClause) =>
    right.any_of.some((rightClause) => clausesOverlap(leftClause.all_of, rightClause.all_of)),
  );
  cacheRelation(caches.overlapResults, left, right, result);
  cacheRelation(caches.overlapResults, right, left, result);
  return result;
}

export function applicabilityContainedIn(
  child: PriceApplicability,
  parent: PriceApplicability,
): boolean {
  const cached = caches.containmentResults.get(child)?.get(parent);
  if (cached !== undefined) return cached;
  const exactParentClauses = exactClauseIndex(parent);
  const result = child.any_of.every(
    (childClause) =>
      exactParentClauses.has(canonicalKey(childClause)) ||
      parent.any_of.some((parentClause) =>
        clauseContainedIn(childClause.all_of, parentClause.all_of),
      ),
  );
  cacheRelation(caches.containmentResults, child, parent, result);
  return result;
}

function exactClauseIndex(value: PriceApplicability): ReadonlySet<string> {
  const current = caches.exactClauseIndexes.get(value);
  if (current !== undefined) return current;
  const created = new Set(value.any_of.map(canonicalKey));
  caches.exactClauseIndexes.set(value, created);
  return created;
}

export function selectorWeight(value: PriceApplicability): number {
  return value.any_of.reduce(
    (total, clause) =>
      total +
      1 +
      clause.all_of.reduce((weight, condition) => weight + conditionWeight(condition), 0),
    0,
  );
}

function normalizeClause(conditions: PriceCondition[]): PriceCondition[] | undefined {
  if (conditions.length > pricingLimits.conditionsPerClause)
    throw new Error("Condition-per-clause limit exceeded");

  const byDimension = new Map<string, PriceCondition>();
  for (const condition of conditions) {
    const normalized = normalizeCondition(condition);
    if (normalized === false) return undefined;
    if (normalized === undefined) continue;
    const key = canonicalKey(normalized.dimension);
    const previous = byDimension.get(key);
    const intersection =
      previous === undefined ? normalized : intersectConditions(previous, normalized);
    if (intersection === false) return undefined;
    if (intersection === undefined) byDimension.delete(key);
    else byDimension.set(key, intersection);
  }
  return [...byDimension.values()].sort(compareConditions);
}

function normalizeCondition(condition: PriceCondition): PriceCondition | false | undefined {
  if (condition.kind === "categorical") {
    if (condition.values.length > pricingLimits.categoricalValuesPerCondition)
      throw new Error("Categorical-value limit exceeded");
    const values = uniqueCategoricalValues(condition.dimension, condition.values);
    return values.length === 0 ? false : { ...condition, values };
  }
  if (condition.kind === "decimal_range") {
    const normalized = { ...condition, unit: normalizeUnitExpression(condition.unit) };
    if (normalized.lower === undefined && normalized.upper === undefined) return undefined;
    if (rangeIsEmpty(normalized)) return false;
    return normalized;
  }
  return condition;
}

function intersectConditions(
  left: PriceCondition,
  right: PriceCondition,
): PriceCondition | false | undefined {
  if (left.kind !== right.kind) throw new Error("One dimension uses incompatible predicate kinds");
  if (left.kind === "boolean" && right.kind === "boolean")
    return left.value === right.value ? left : false;
  if (left.kind === "categorical" && right.kind === "categorical") {
    const rightValues = new Set(right.values.map(categoricalKey));
    const values = left.values.filter((value) => rightValues.has(categoricalKey(value)));
    return values.length === 0 ? false : { ...left, values };
  }
  if (left.kind !== "decimal_range" || right.kind !== "decimal_range")
    throw new Error("Incompatible pricing predicates");
  if (canonicalKey(left.unit) !== canonicalKey(right.unit))
    throw new Error("One decimal dimension uses incompatible units");
  const result: PriceCondition = {
    kind: "decimal_range",
    dimension: left.dimension,
    unit: left.unit,
    ...optionalBound("lower", tighterLower(left.lower, right.lower)),
    ...optionalBound("upper", tighterUpper(left.upper, right.upper)),
  };
  return rangeIsEmpty(result) ? false : result;
}

function clausesOverlap(left: PriceCondition[], right: PriceCondition[]): boolean {
  const rightByDimension = conditionIndex(right);
  return left.every((condition) => {
    const other = rightByDimension.get(canonicalKey(condition.dimension));
    return other === undefined || predicatesOverlap(condition, other);
  });
}

export function clauseContainedIn(child: PriceCondition[], parent: PriceCondition[]): boolean {
  const childByDimension = conditionIndex(child);
  return parent.every((condition) => {
    const childCondition = childByDimension.get(canonicalKey(condition.dimension));
    return childCondition !== undefined && predicateContainedIn(childCondition, condition);
  });
}

export function predicatesOverlap(left: PriceCondition, right: PriceCondition): boolean {
  if (left.kind !== right.kind) throw new Error("One dimension uses incompatible predicate kinds");
  if (left.kind === "boolean" && right.kind === "boolean") return left.value === right.value;
  if (left.kind === "categorical" && right.kind === "categorical") {
    const rightValues = categoricalIndex(right);
    return left.values.some((value) => rightValues.has(canonicalKey(value)));
  }
  if (left.kind !== "decimal_range" || right.kind !== "decimal_range")
    throw new Error("Incompatible pricing predicates");
  if (canonicalKey(left.unit) !== canonicalKey(right.unit))
    throw new Error("One decimal dimension uses incompatible units");
  return !rangesDisjoint(left, right);
}

export function predicateContainedIn(child: PriceCondition, parent: PriceCondition): boolean {
  if (child.kind !== parent.kind)
    throw new Error("One dimension uses incompatible predicate kinds");
  if (child.kind === "boolean" && parent.kind === "boolean") return child.value === parent.value;
  if (child.kind === "categorical" && parent.kind === "categorical") {
    const parentValues = categoricalIndex(parent);
    return child.values.every((value) => parentValues.has(canonicalKey(value)));
  }
  if (child.kind !== "decimal_range" || parent.kind !== "decimal_range")
    throw new Error("Incompatible pricing predicates");
  if (canonicalKey(child.unit) !== canonicalKey(parent.unit))
    throw new Error("One decimal dimension uses incompatible units");
  return lowerContains(parent.lower, child.lower) && upperContains(parent.upper, child.upper);
}

function rangesDisjoint(
  left: Extract<PriceCondition, { kind: "decimal_range" }>,
  right: Extract<PriceCondition, { kind: "decimal_range" }>,
): boolean {
  return upperBeforeLower(left.upper, right.lower) || upperBeforeLower(right.upper, left.lower);
}

function rangeIsEmpty(condition: Extract<PriceCondition, { kind: "decimal_range" }>): boolean {
  return upperBeforeLower(condition.upper, condition.lower);
}

function upperBeforeLower(
  upper: { value: string; inclusive: boolean } | undefined,
  lower: { value: string; inclusive: boolean } | undefined,
): boolean {
  if (upper === undefined || lower === undefined) return false;
  const comparison = compareDecimals(upper.value, lower.value);
  return comparison < 0 || (comparison === 0 && (!upper.inclusive || !lower.inclusive));
}

function lowerContains(
  parent: { value: string; inclusive: boolean } | undefined,
  child: { value: string; inclusive: boolean } | undefined,
): boolean {
  if (parent === undefined) return true;
  if (child === undefined) return false;
  const comparison = compareDecimals(parent.value, child.value);
  return comparison < 0 || (comparison === 0 && (parent.inclusive || !child.inclusive));
}

function upperContains(
  parent: { value: string; inclusive: boolean } | undefined,
  child: { value: string; inclusive: boolean } | undefined,
): boolean {
  if (parent === undefined) return true;
  if (child === undefined) return false;
  const comparison = compareDecimals(parent.value, child.value);
  return comparison > 0 || (comparison === 0 && (parent.inclusive || !child.inclusive));
}

function tighterLower<T extends { value: string; inclusive: boolean }>(
  left: T | undefined,
  right: T | undefined,
): T | undefined {
  if (left === undefined) return right;
  if (right === undefined) return left;
  const comparison = compareDecimals(left.value, right.value);
  if (comparison > 0) return left;
  if (comparison < 0) return right;
  return { ...left, inclusive: left.inclusive && right.inclusive };
}

function tighterUpper<T extends { value: string; inclusive: boolean }>(
  left: T | undefined,
  right: T | undefined,
): T | undefined {
  if (left === undefined) return right;
  if (right === undefined) return left;
  const comparison = compareDecimals(left.value, right.value);
  if (comparison < 0) return left;
  if (comparison > 0) return right;
  return { ...left, inclusive: left.inclusive && right.inclusive };
}

function optionalBound<Key extends "lower" | "upper", Value>(
  key: Key,
  value: Value | undefined,
): { [Property in Key]?: Value } {
  return value === undefined ? {} : ({ [key]: value } as { [Property in Key]: Value });
}

function compareConditions(left: PriceCondition, right: PriceCondition): number {
  const dimension = compareUtf8(canonicalKey(left.dimension), canonicalKey(right.dimension));
  return dimension || compareUtf8(canonicalKey(left), canonicalKey(right));
}

function uniqueCategoricalValues(
  dimension: PriceDimension,
  values: PriceCategoricalValue[],
): PriceCategoricalValue[] {
  const sorted = [...values].sort((left, right) =>
    compareUtf8(categoricalSortKey(dimension, left), categoricalSortKey(dimension, right)),
  );
  return sorted.filter(
    (value, index) => index === 0 || categoricalKey(value) !== categoricalKey(sorted[index - 1]!),
  );
}

function categoricalSortKey(dimension: PriceDimension, value: PriceCategoricalValue): string {
  if (dimension.namespace === "kmodels" && dimension.value === "model") return value.value;
  return canonicalJsonFromValidated([
    value.namespace,
    ...(value.namespace === "provider" ? [value.provider_id] : []),
    value.value,
  ]);
}

function categoricalKey(value: PriceCategoricalValue): string {
  return canonicalKey(value);
}

function conditionIndex(conditions: PriceCondition[]): ReadonlyMap<string, PriceCondition> {
  const current = caches.conditionIndexes.get(conditions);
  if (current !== undefined) return current;
  const created = new Map(
    conditions.map((condition) => [canonicalKey(condition.dimension), condition]),
  );
  caches.conditionIndexes.set(conditions, created);
  return created;
}

function categoricalIndex(
  condition: Extract<PriceCondition, { kind: "categorical" }>,
): ReadonlySet<string> {
  const current = caches.categoricalIndexes.get(condition);
  if (current !== undefined) return current;
  const created = new Set(condition.values.map(canonicalKey));
  caches.categoricalIndexes.set(condition, created);
  return created;
}

function cacheRelation(
  cache: WeakMap<PriceApplicability, WeakMap<PriceApplicability, boolean>>,
  left: PriceApplicability,
  right: PriceApplicability,
  result: boolean,
): void {
  const relations = cache.get(left) ?? new WeakMap<PriceApplicability, boolean>();
  relations.set(right, result);
  cache.set(left, relations);
}

function conditionWeight(condition: PriceCondition): number {
  if (condition.kind === "boolean") return 2;
  if (condition.kind === "decimal_range") return 3;
  return 1 + condition.values.length;
}

function compareDecimals(left: string, right: string): number {
  return compareRationals(rationalFromDecimal(left), rationalFromDecimal(right));
}
