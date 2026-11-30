import { canonicalJson, uniqueCanonicalValues } from "../catalog/canonical-value.ts";
import { evaluateApplicability, type PricingSelection } from "../catalog/pricing-applicability.ts";
import type {
  CommercialChoice,
  PriceApplicability,
  PriceDimension,
} from "../catalog/pricing-schema.ts";
import {
  resolveCommercialChoices,
  declaredCommercialChoices,
  type AvailableCommercialChoice,
  type UnresolvedCommercialChoice,
} from "./commercial-matching.ts";
import { PricingError } from "./errors.ts";
import { unconditionalApplicability } from "../catalog/pricing-canonical.ts";
import { pricingLimits } from "../catalog/pricing-constants.ts";
import type { InferencePriceReason } from "./inference-schema.ts";
import type { ExecutionMode } from "./execution-mode.ts";
import type {
  InferenceMatchData,
  InferenceMatchOffer,
  InferenceMatchTerm,
} from "./inference-matching-schema.ts";
import { validateSelectors, validityGap, type Gap, type Qualified } from "./selection.ts";

export interface InferenceTermSelection {
  id: string;
  variants: number[];
  raw_variants: number[];
}
export interface InferenceMatchCandidate {
  rule_indexes: number[];
  model_ref?: string;
  offer_ref: string;
  selectors: PricingSelection[];
  states: number[];
  relations: number[];
  terms: InferenceTermSelection[];
  referenced_rates: InferenceTermSelection[];
  missing_conditions: PriceDimension[];
  gaps: Gap[];
}
export interface InferenceMatchResult {
  status: "matched" | "candidates" | "unknown";
  reason?: InferencePriceReason;
  candidates: InferenceMatchCandidate[];
  missing_conditions: PriceDimension[];
  requires_offer_choice: boolean;
  execution_modes: ExecutionMode[];
  requires_execution_mode_choice: boolean;
  available_choices: AvailableCommercialChoice[];
  missing_choices: CommercialChoice["dimension"][];
  unresolved_choices: UnresolvedCommercialChoice[];
}

/** The same decision is used by portable lookup and interactive UI; no evidence or price copies. */
export function matchInferencePrices(
  data: InferenceMatchData,
  supplied: readonly PricingSelection[] = [],
  evaluatedAt = data.generated_at,
  offerRef?: string,
  executionMode?: ExecutionMode,
  commercialChoices: readonly CommercialChoice[] = [],
): InferenceMatchResult {
  return matchPrices(data, supplied, evaluatedAt, offerRef, executionMode, commercialChoices, true);
}

/** A selector probe needs the same price decision but never consumes alternative menu choices. */
export function admitsInferenceSelection(
  data: InferenceMatchData,
  selection: PricingSelection,
  evaluatedAt: string,
  offerRef: string | undefined,
  choices: readonly CommercialChoice[],
): boolean {
  const { reason } = matchPrices(
    data,
    [selection],
    evaluatedAt,
    offerRef,
    undefined,
    choices,
    false,
  );
  return reason !== "incompatible_conditions" && reason !== "no_applicable_price";
}

function matchPrices(
  data: InferenceMatchData,
  supplied: readonly PricingSelection[],
  evaluatedAt: string,
  offerRef: string | undefined,
  executionMode: ExecutionMode | undefined,
  commercialChoices: readonly CommercialChoice[],
  includeAlternatives: boolean,
): InferenceMatchResult {
  validateSelectors(supplied, []);
  const requested = [...commercialChoices];
  if (executionMode !== undefined) {
    const existing = requested.find(({ dimension }) => dimension === "execution");
    const value = { namespace: "kmodels" as const, value: executionMode };
    if (existing && canonicalJson(existing.value) !== canonicalJson(value))
      throw new PricingError("INVALID_REQUEST", "Conflicting execution choices");
    if (!existing) requested.push({ dimension: "execution", value });
  }
  if (new Set(requested.map(({ dimension }) => dimension)).size !== requested.length)
    throw new PricingError("INVALID_REQUEST", "Repeated commercial dimension");
  const result: InferenceMatchResult = {
    status: "unknown",
    candidates: [],
    missing_conditions: [],
    requires_offer_choice: false,
    execution_modes: [],
    requires_execution_mode_choice: false,
    available_choices: [],
    missing_choices: [],
    unresolved_choices: [],
  };
  if (data.rules.length === 0) return { ...result, reason: "unreviewed_id" };
  if (new Set(data.rules.map(({ model_ref }) => model_ref)).size > 1)
    return { ...result, reason: "ambiguous_identity" };
  let compatible = false;
  const modes = new Set<ExecutionMode>();
  const selected = new Map<string, InferenceMatchCandidate>();
  const selectOffer = offerMatcher(data, evaluatedAt);
  for (const [rule_index, rule] of data.rules.entries()) {
    const selectors = inferenceSelectors(rule, supplied);
    if (selectors === undefined) continue;
    compatible = true;
    for (const ref of rule.offer_refs) {
      if (offerRef !== undefined && ref !== offerRef) continue;
      const offer = data.offers.find(({ id }) => id === ref);
      if (offer === undefined) throw new Error(`Missing mapped offer ${ref}`);
      if (selectOffer(offer, rule_index, rule.model_ref, selectors) === undefined) continue;
      const resolution = resolveCommercialChoices(
        offer,
        selectors,
        requested,
        evaluatedAt,
        data.observed_at,
      );
      result.unresolved_choices.push(...resolution.unresolved);
      for (const branch of resolution.branches) {
        const candidate = selectOffer(
          offer,
          rule_index,
          rule.model_ref,
          branch.selectors,
          branch.scope,
        );
        if (candidate === undefined) continue;
        const { rule_indexes: _indexes, ...selection } = candidate;
        const key = canonicalJson(selection);
        const prior = selected.get(key);
        if (prior === undefined) {
          selected.set(key, candidate);
          result.candidates.push(candidate);
        } else if (!prior.rule_indexes.includes(rule_index)) prior.rule_indexes.push(rule_index);
      }
      // Each dimension is discovered under the other choices, retaining correlated scopes.
      if (!includeAlternatives) continue;
      for (const { targets = [], ...choice } of declaredCommercialChoices(offer.selection)) {
        const others = requested.filter(({ dimension }) => dimension !== choice.dimension);
        const probe = resolveCommercialChoices(
          offer,
          selectors,
          [...others, choice],
          evaluatedAt,
          data.observed_at,
        );
        if (
          !probe.branches.some(
            (branch) =>
              selectOffer(offer, rule_index, rule.model_ref, branch.selectors, branch.scope) !==
              undefined,
          )
        )
          continue;
        const previous = result.available_choices.find(
          (item) =>
            item.dimension === choice.dimension &&
            canonicalJson(item.value) === canonicalJson(choice.value),
        );
        if (previous === undefined)
          result.available_choices.push({
            ...choice,
            offer_refs: [ref],
            ...(targets.length ? { targets: [...targets] } : {}),
          });
        else {
          if (!previous.offer_refs.includes(ref)) previous.offer_refs.push(ref);
          if (targets.length)
            previous.targets = [...new Set([...(previous.targets ?? []), ...targets])];
        }
        if (
          choice.dimension === "execution" &&
          choice.value.namespace === "kmodels" &&
          (choice.value.value === "request" ||
            choice.value.value === "batch" ||
            choice.value.value === "realtime")
        )
          modes.add(choice.value.value);
      }
    }
  }
  const dimensions = uniqueCanonicalValues(
    result.candidates.flatMap(({ selectors }) => selectors.map(({ dimension }) => dimension)),
  );
  const choices = dimensions.filter((dimension) => {
    const key = canonicalJson(dimension);
    return (
      new Set(
        result.candidates.map(({ selectors }) => {
          const value = selectors.find((selector) => canonicalJson(selector.dimension) === key);
          return value === undefined ? "unspecified" : canonicalJson(value);
        }),
      ).size > 1
    );
  });
  for (const candidate of result.candidates)
    candidate.missing_conditions = uniqueCanonicalValues([
      ...candidate.missing_conditions,
      ...choices,
    ]);
  result.missing_conditions = uniqueCanonicalValues(
    result.candidates.flatMap(({ missing_conditions }) => missing_conditions),
  );
  result.requires_offer_choice =
    new Set(result.candidates.map(({ offer_ref }) => offer_ref)).size > 1;
  result.execution_modes = [...modes].sort();
  result.unresolved_choices = uniqueCanonicalValues(result.unresolved_choices);
  result.missing_choices = [
    ...new Set(result.available_choices.map(({ dimension }) => dimension)),
  ].filter(
    (dimension) =>
      !requested.some((choice) => choice.dimension === dimension) &&
      (result.available_choices.filter((choice) => choice.dimension === dimension).length > 1 ||
        result.missing_conditions.some(
          (condition) => condition.namespace === "kmodels" && condition.value === dimension,
        )),
  );
  result.requires_execution_mode_choice = result.missing_choices.includes("execution");
  if (!compatible) return { ...result, reason: "incompatible_conditions" };
  if (
    requested.length > 0 &&
    result.candidates.length === 0 &&
    result.unresolved_choices.length > 0
  )
    return {
      ...result,
      reason:
        executionMode === undefined ? "unreviewed_commercial_choice" : "unreviewed_execution_mode",
    };
  if (result.candidates.length === 0) return { ...result, reason: "no_applicable_price" };
  const usable = result.candidates.some((candidate) => {
    const offer = data.offers.find(({ id }) => id === candidate.offer_ref);
    return (
      candidate.terms.some(
        (term) =>
          term.variants.length > 0 &&
          offer?.terms.find(({ id }) => id === term.id)?.kind === "rate",
      ) ||
      candidate.referenced_rates.some(({ variants }) => variants.length > 0) ||
      candidate.states.some((index) =>
        ["free", "included"].includes(offer?.states[index]?.state ?? ""),
      )
    );
  });
  if (!usable) {
    const gaps = result.candidates.flatMap(({ gaps }) => gaps);
    return {
      ...result,
      reason:
        gaps.length > 0 && gaps.every(({ code }) => code === "outside_validity")
          ? "no_applicable_price"
          : "unresolved_price",
    };
  }
  result.status =
    result.missing_conditions.length > 0 ||
    result.requires_offer_choice ||
    result.missing_choices.length > 0 ||
    result.unresolved_choices.length > 0 ||
    result.candidates.some(({ gaps }) => gaps.length > 0)
      ? "candidates"
      : "matched";
  return result;
}

export function inferenceSelectors(
  rule: InferenceMatchData["rules"][number],
  supplied: readonly PricingSelection[],
): PricingSelection[] | undefined {
  const fixed: PricingSelection[] = [
    ...rule.fixed_selectors,
    ...(rule.model_ref === undefined
      ? []
      : [
          {
            dimension: { namespace: "kmodels", value: "model" },
            kind: "categorical",
            value: { namespace: "kmodels", value: rule.model_ref },
          } satisfies PricingSelection,
        ]),
  ];
  const selectors = new Map(supplied.map((value) => [canonicalJson(value.dimension), value]));
  for (const value of fixed) {
    const key = canonicalJson(value.dimension);
    const previous = selectors.get(key);
    if (previous !== undefined && canonicalJson(previous) !== canonicalJson(value)) return;
    selectors.set(key, value);
  }
  return [...selectors.values()];
}

type InferencePriceRows = Omit<InferenceMatchCandidate, "rule_indexes" | "model_ref" | "selectors">;

/** Choice probes often differ in scope while selecting exactly the same native price rows. */
function offerMatcher(data: InferenceMatchData, evaluatedAt: string) {
  const rows = new Map<string, InferencePriceRows | undefined>();
  return (
    offer: InferenceMatchOffer,
    rule_index: number,
    model_ref: string | undefined,
    selectors: PricingSelection[],
    scope: PriceApplicability = unconditionalApplicability,
  ): InferenceMatchCandidate | undefined => {
    const commercialScope = evaluateApplicability(scope, selectors);
    if (commercialScope.state === "false") return;
    const key = canonicalJson([offer.id, uniqueCanonicalValues(selectors)]);
    if (!rows.has(key)) rows.set(key, selectOfferRows(data, offer, selectors, evaluatedAt));
    const candidate = rows.get(key);
    return candidate === undefined
      ? undefined
      : {
          ...candidate,
          rule_indexes: [rule_index],
          ...(model_ref === undefined ? {} : { model_ref }),
          selectors,
          missing_conditions: uniqueCanonicalValues([
            ...candidate.missing_conditions,
            ...commercialScope.missing_dimensions,
          ]),
        };
  };
}

function selectOfferRows(
  data: InferenceMatchData,
  offer: InferenceMatchOffer,
  selectors: PricingSelection[],
  evaluatedAt: string,
): InferencePriceRows | undefined {
  const offerRef = offer.id;
  const candidate: InferencePriceRows = {
    offer_ref: offerRef,
    states: [],
    relations: [],
    terms: [],
    referenced_rates: [],
    missing_conditions: [],
    gaps: [],
  };
  const applicable = <T extends Qualified & { semantics: number }>(
    variants: T[],
    termRef?: string,
    retainUnresolvedRates = false,
  ): number[] => {
    validateSelectors(
      selectors,
      variants.map(({ applicability }) => applicability),
    );
    let outsideValidity = false;
    const matched = new Set<number>();
    const pendingRates = new Map<
      number,
      { scopes: PriceApplicability[]; missing: PriceDimension[] }
    >();
    const indexes: number[] = [];
    for (const [index, variant] of variants.entries()) {
      // Numeric states summarize price coverage. The selected rate variants own their
      // conditions; a summary of other meters must not add dependencies to this query.
      const needsConditions = !(
        "state" in variant &&
        variant.state === "numeric" &&
        offer.terms.some(({ kind }) => kind === "rate")
      );
      const match = evaluateApplicability(variant.applicability, selectors);
      if (match.state === "false") continue;
      const gap = validityGap(variant, evaluatedAt, data.observed_at);
      if (gap !== undefined) {
        if (gap === "outside_validity") outsideValidity = true;
        else candidate.gaps.push({ offerRef, ...(termRef ? { termRef } : {}), code: gap });
        if (retainUnresolvedRates && gap === "unresolved_validity") {
          if (needsConditions) candidate.missing_conditions.push(...match.missing_dimensions);
          indexes.push(index);
        }
        continue;
      }
      if (match.state === "true") matched.add(variant.semantics);
      else if (retainUnresolvedRates && variants.length > 1) {
        const group = pendingRates.get(variant.semantics) ?? { scopes: [], missing: [] };
        group.scopes.push(variant.applicability);
        group.missing.push(...match.missing_dimensions);
        pendingRates.set(variant.semantics, group);
      } else if (needsConditions) candidate.missing_conditions.push(...match.missing_dimensions);
      indexes.push(index);
    }
    if (indexes.length === 0 && outsideValidity)
      candidate.gaps.push({ offerRef, ...(termRef ? { termRef } : {}), code: "outside_validity" });
    // Bindings and storage shards can split one unit price into several variants.
    // Only active variants of this exact term and price can jointly establish it.
    for (const [meaning, group] of pendingRates) {
      if (matched.has(meaning)) continue;
      if (
        group.scopes.length > 1 &&
        group.scopes.reduce((n, s) => n + s.any_of.length, 0) <= pricingLimits.applicabilityClauses
      ) {
        const union = evaluateApplicability(
          { any_of: group.scopes.flatMap((s) => s.any_of) },
          selectors,
        );
        if (union.state === "true") matched.add(meaning);
        candidate.missing_conditions.push(...union.missing_dimensions);
      } else candidate.missing_conditions.push(...group.missing);
    }
    if (matched.size > 1)
      candidate.gaps.push({
        offerRef,
        ...(termRef ? { termRef } : {}),
        code: "conflicting_variants",
      });
    return indexes;
  };
  candidate.states = applicable(offer.states);
  candidate.relations = offer.relations.flatMap((relation, index) =>
    applicable([relation]).length ? [index] : [],
  );
  function selectTerm(term: InferenceMatchTerm): InferenceTermSelection[] {
    const raw_variants = term.raw_variants.flatMap((variant, index) => {
      const rawScope = variant.possible_scope ?? unconditionalApplicability;
      validateSelectors(selectors, [rawScope]);
      const match = evaluateApplicability(rawScope, selectors);
      if (match.state === "false") return [];
      const gap = validityGap(
        { applicability: rawScope, ...variant },
        evaluatedAt,
        data.observed_at,
      );
      if (gap === "outside_validity") return [];
      if (variant.impact !== "informational") {
        candidate.missing_conditions.push(...match.missing_dimensions);
        if (gap !== undefined) candidate.gaps.push({ offerRef, termRef: term.id, code: gap });
        candidate.gaps.push({
          offerRef,
          termRef: term.id,
          code:
            variant.reason === "conflicting_values"
              ? "conflicting_variants"
              : "unsupported_structure",
          reason: variant.reason,
        });
      }
      return [index];
    });
    const variants = applicable(term.variants, term.id, term.kind === "rate");
    return variants.length + raw_variants.length === 0
      ? []
      : [{ id: term.id, variants, raw_variants }];
  }
  candidate.terms = offer.terms.flatMap(selectTerm);
  const references = new Set(
    candidate.terms.flatMap((selected) => {
      const term = offer.terms.find(({ id }) => id === selected.id);
      return term?.kind === "contribution"
        ? selected.variants.flatMap((index) => term.variants[index]?.target_rate_refs ?? [])
        : [];
    }),
  );
  for (const ref of references) {
    const rate = data.referenced_rates.find(({ id }) => id === ref);
    if (rate === undefined) throw new Error(`Missing referenced price ${ref}`);
    candidate.referenced_rates.push(...selectTerm(rate));
  }
  for (const index of candidate.states) {
    const state = offer.states[index]?.state;
    if (state !== undefined && !["numeric", "free", "included"].includes(state))
      candidate.gaps.push({ offerRef, code: "unknown_price", reason: state });
  }
  candidate.missing_conditions = uniqueCanonicalValues(candidate.missing_conditions);
  candidate.gaps = uniqueCanonicalValues(candidate.gaps);
  if (
    offer.terms.length > 0 &&
    candidate.terms.length === 0 &&
    candidate.gaps.length === 0 &&
    candidate.states.every((index) => offer.states[index]?.state === "numeric")
  )
    return;
  return candidate.states.length + candidate.terms.length + candidate.gaps.length === 0
    ? undefined
    : candidate;
}
