import {
  evaluateApplicability,
  evaluateModelApplicability,
  evaluatePricingCondition,
  withModelSelection,
  type PricingSelection,
} from "./pricing-applicability.ts";
import { canonicalJsonKey, canonicalValuesEqual, compareUtf8 } from "./canonical-value.ts";
import { formatDecimal, formatSentenceCase, priceColumns } from "./presentation.ts";
import { commercialValueLabel } from "../pricing/commercial-labels.ts";
import { conditionWording } from "../pricing/condition-presentation.ts";
import { scaleDecimal } from "./pricing.ts";
import {
  applicabilityContainedIn,
  canonicalizeApplicability,
  unionApplicabilities,
} from "./pricing-canonical.ts";
import {
  compareRationals,
  divideRationals,
  multiplyRationals,
  rationalToFiniteDecimal,
  rationalFromDecimal,
} from "./pricing-rational.ts";
import type {
  BillingMode,
  BillingUnit,
  PriceAllowanceBenefit,
  PriceApplicability,
  PriceCategoricalValue,
  PriceCondition,
  PriceDenomination,
  PriceDimension,
  PriceMeter,
  PriceRateTerm,
  PricingBook,
  PricingCatalog,
  PricingOffer,
  NormalizedPriceObservation,
  ProviderPricingSnapshot,
  PublishedValidity,
  Rational,
  RawPricingVariant,
  StandardPriceMeter,
  UnitExpression,
  UnitPrice,
} from "./pricing-schema.ts";
import { recurringWeekdays } from "./pricing-vocabulary.ts";
import type { RecurringTimeSchedule } from "./pricing-temporal.ts";
import type { ProviderModel } from "./schema.ts";

export type PricingModel = Pick<ProviderModel, "provider_id" | "tasks" | "uid">;

export interface ModelPricingView {
  outcome: "not_applicable" | "unknown" | "offers";
  books: PricingBook[];
  modelMechanisms: PricingOffer[];
  mechanismRefsByRelatedOffer: ReadonlyMap<string, readonly string[]>;
  optionalServices: PricingOffer[];
  automaticComponents: PricingOffer[];
  capacity: PricingOffer[];
  plans: PricingOffer[];
  standaloneOffers: PricingOffer[];
  snapshot?: ProviderPricingSnapshot;
}

interface PricingViewIndex {
  snapshots: ReadonlyMap<string, ProviderPricingSnapshot>;
  dispositions: ReadonlySet<string>;
  books: ReadonlyMap<string, PricingBook[]>;
  offers: ReadonlyMap<string, { book: PricingBook; offer: PricingOffer }>;
  mechanismScopedOffers: ReadonlySet<string>;
}

export interface PricingTableCell {
  amount: string;
  displayUnit: string;
  accessibleText: string;
}

const inputMeters = [
  "input_text",
  "input_image",
  "input_audio",
  "input_video",
  "transcription",
] as const;
const cacheMeters = ["cache_read_text", "cache_write_text"] as const;
const outputMeters = [
  "output_text",
  "output_image",
  "output_audio",
  "output_video",
  "image_generation",
  "video_generation",
  "embedding",
  "rerank",
] as const;
const requestMeterOrder: readonly string[] = [...inputMeters, ...cacheMeters, ...outputMeters];

/** Orders standard request meters as input, cache, then output; other meters follow. */
export function rateMeterRank(meter: PriceMeter): number {
  const index = meter.namespace === "kmodels" ? requestMeterOrder.indexOf(meter.value) : -1;
  return index === -1 ? requestMeterOrder.length : index;
}

export function modelPricingView(
  data: PricingCatalog,
  model: PricingModel,
  selections: readonly PricingSelection[] = [],
): ModelPricingView {
  return modelPricingViewFromIndex(pricingViewIndex(data), model, selections);
}

export function pricingViewIndex(data: PricingCatalog): PricingViewIndex {
  const books = new Map<string, PricingBook[]>();
  for (const book of data.books)
    for (const modelRef of book.scope.model_refs) {
      const current = books.get(modelRef);
      if (current === undefined) books.set(modelRef, [book]);
      else current.push(book);
    }
  const modelOffers = data.books
    .filter(({ scope }) => scope.kind === "models")
    .flatMap(({ offers }) => offers);
  const modelOfferIds = new Set(modelOffers.map(({ id }) => id));
  const mechanismScopedOffers = new Set(
    data.books.flatMap(({ offers }) =>
      offers.flatMap((offer) =>
        offer.relations.some(
          ({ kind, target }) =>
            kind !== "exclusive_with" &&
            target.offer_refs.some((offerRef) => modelOfferIds.has(offerRef)),
        )
          ? [offer.id]
          : [],
      ),
    ),
  );
  for (const offer of modelOffers)
    for (const relation of offer.relations)
      if (relation.kind !== "exclusive_with")
        for (const offerRef of relation.target.offer_refs) mechanismScopedOffers.add(offerRef);
  return {
    snapshots: new Map(data.provider_snapshots.map((snapshot) => [snapshot.provider_id, snapshot])),
    dispositions: new Set(data.model_dispositions.map(({ model_ref }) => model_ref)),
    books,
    offers: new Map(
      data.books.flatMap((book) => book.offers.map((offer) => [offer.id, { book, offer }])),
    ),
    mechanismScopedOffers,
  };
}

export function modelPricingViewFromIndex(
  index: PricingViewIndex,
  model: PricingModel,
  selections: readonly PricingSelection[] = [],
): ModelPricingView {
  const snapshot = index.snapshots.get(model.provider_id);
  const metadata = snapshot === undefined ? {} : { snapshot };
  const empty = {
    books: [],
    modelMechanisms: [],
    mechanismRefsByRelatedOffer: new Map<string, readonly string[]>(),
    optionalServices: [],
    automaticComponents: [],
    capacity: [],
    plans: [],
    standaloneOffers: [],
  };
  const projectedBooks = (index.books.get(model.uid) ?? []).filter(
    ({ provider_id }) => provider_id === model.provider_id,
  );
  const hasExternalExecution = projectedBooks.some(
    (book) =>
      book.scope.kind === "provider_resource" &&
      book.offers.some(
        (offer) =>
          offerIncludesModel(offer, model.uid) &&
          offer.states.some(
            ({ state, applicability }) =>
              state === "externally_billed" &&
              evaluateModelApplicability(applicability, model.uid, selections).state !== "false",
          ),
      ),
  );
  if (index.dispositions.has(model.uid) && !hasExternalExecution)
    return { outcome: "not_applicable", ...empty, ...metadata };
  if (projectedBooks.length === 0) return { outcome: "unknown", ...empty, ...metadata };

  const context = withModelSelection(selections, model.uid);
  const modelMechanisms = uniqueOffers(
    projectedBooks
      .filter(({ scope }) => scope.kind === "models")
      .flatMap(({ offers }) => offers)
      .filter(
        (offer) => offerIncludesModel(offer, model.uid) && offerCanApplyToModel(offer, context),
      ),
  );
  const mechanismIds = new Set(modelMechanisms.map(({ id }) => id));
  const automaticIds = new Set(
    modelMechanisms.flatMap(({ relations }) =>
      relations.flatMap(({ kind, target, applicability }) =>
        kind === "incurs" && evaluateApplicability(applicability, context).state !== "false"
          ? target.offer_refs
          : [],
      ),
    ),
  );
  const related = modelMechanisms.flatMap(({ relations }) =>
    relations.flatMap(({ kind, target, applicability }) =>
      kind !== "exclusive_with" && evaluateApplicability(applicability, context).state !== "false"
        ? target.offer_refs
        : [],
    ),
  );
  const books = uniqueBooks([
    ...projectedBooks,
    ...related.flatMap((offerRef) => {
      const candidate = index.offers.get(offerRef);
      return candidate?.book.provider_id === model.provider_id ? [candidate.book] : [];
    }),
  ]);
  const resources = books.flatMap((book) =>
    book.scope.kind === "provider_resource"
      ? book.offers
          .filter((offer) => {
            if (!offerIncludesModel(offer, model.uid)) return false;
            return index.mechanismScopedOffers.has(offer.id)
              ? isRelatedToMechanism(offer, mechanismIds, modelMechanisms, context)
              : book.scope.model_refs.includes(model.uid);
          })
          .map((offer) => ({ book, offer }))
      : [],
  );
  if (modelMechanisms.length === 0 && resources.length === 0)
    return { outcome: "unknown", ...empty, ...metadata };
  const automaticComponents = uniqueOffers(
    resources.flatMap(({ offer }) => (automaticIds.has(offer.id) ? [offer] : [])),
  );
  const optionalServices = uniqueOffers(
    resources.flatMap(({ book, offer }) =>
      isStandardResourceKind(book, "service") &&
      !automaticIds.has(offer.id) &&
      (!index.mechanismScopedOffers.has(offer.id) ||
        isCompatibleWithMechanism(offer, mechanismIds, modelMechanisms, context))
        ? [offer]
        : [],
    ),
  );
  const classified = new Set([...automaticComponents, ...optionalServices].map(({ id }) => id));
  const capacity = uniqueOffers(
    resources.flatMap(({ book, offer }) =>
      !classified.has(offer.id) && isStandardResourceKind(book, "capacity") ? [offer] : [],
    ),
  );
  for (const offer of capacity) classified.add(offer.id);
  const plans = uniqueOffers(
    resources.flatMap(({ book, offer }) =>
      !classified.has(offer.id) && isStandardResourceKind(book, "plan") ? [offer] : [],
    ),
  );
  for (const offer of plans) classified.add(offer.id);
  const standaloneOffers = uniqueOffers(
    resources.flatMap(({ offer }) => (classified.has(offer.id) ? [] : [offer])),
  );
  const relatedOffers = [
    ...optionalServices,
    ...automaticComponents,
    ...capacity,
    ...plans,
    ...standaloneOffers,
  ];
  const mechanismRefsByRelatedOffer = new Map(
    relatedOffers.map((offer) => {
      const mechanismRefs = modelMechanisms.flatMap((mechanism) =>
        !index.mechanismScopedOffers.has(offer.id) ||
        isRelatedToMechanism(offer, new Set([mechanism.id]), [mechanism], context)
          ? [mechanism.id]
          : [],
      );
      return [offer.id, mechanismRefs] as const;
    }),
  );
  return {
    outcome: "offers",
    books,
    modelMechanisms,
    mechanismRefsByRelatedOffer,
    optionalServices,
    automaticComponents,
    capacity,
    plans,
    standaloneOffers,
    ...metadata,
  };
}

function offerIncludesModel(offer: PricingOffer, modelRef: string): boolean {
  return offer.model_refs === undefined || offer.model_refs.includes(modelRef);
}

export function projectPricingTableCell(
  data: PricingCatalog,
  model: PricingModel,
  slot: "input" | "cache" | "output" | "single",
): PricingTableCell | undefined {
  return projectPricingTableCellFromView(modelPricingView(data, model), model, slot);
}

type OfferSlotEvaluation = { kind: "rate"; cell: PricingTableCell } | { kind: "varies" };

export interface OfferTableProjection {
  input?: OfferSlotEvaluation;
  cache?: OfferSlotEvaluation;
  output?: OfferSlotEvaluation;
  single?: PricingTableCell;
}

interface OfferTableProjectionOptions {
  allowValidity?: (validity: PublishedValidity | undefined) => boolean;
  restrictScopeToContext?: boolean;
}

export function offerTableContext(offer: PricingOffer, modelRef: string): PricingSelection[] {
  return withModelSelection(fixedOfferStateSelections(offer, modelRef), modelRef);
}

// Compare the residual scopes under the same concrete selections. Discard
// incompatible clauses before unioning, so unrelated branches use no scope budget.
function projectionScope(
  scopes: PriceApplicability[],
  selected: ReadonlyMap<string, PricingSelection> | undefined,
): PriceApplicability | undefined {
  try {
    if (!selected) return unionApplicabilities(scopes);
    const any_of: PriceApplicability["any_of"] = [];
    for (const scope of scopes) {
      for (const clause of scope.any_of) {
        const remaining: PriceCondition[] = [];
        let matches = true;
        for (const condition of clause.all_of) {
          const result = evaluatePricingCondition(
            condition,
            selected.get(canonicalJsonKey(condition.dimension)),
          );
          if (result === "false") {
            matches = false;
            break;
          }
          if (result === "missing") remaining.push(condition);
        }
        if (matches) any_of.push({ all_of: remaining });
      }
    }
    return canonicalizeApplicability({ any_of });
  } catch {
    return undefined;
  }
}

export function evaluateOfferTableProjection(
  offer: PricingOffer,
  model: PricingModel,
  context: readonly PricingSelection[],
  options: OfferTableProjectionOptions = {},
): OfferTableProjection | undefined {
  const allowValidity = options.allowValidity ?? ((validity) => validity === undefined);
  const scopeContext = options.restrictScopeToContext
    ? new Map(context.map((s) => [canonicalJsonKey(s.dimension), s]))
    : undefined;
  const applies = ({ applicability }: { applicability: PriceApplicability }) =>
    evaluateApplicability(applicability, context).state !== "false";
  const states = offer.states.filter(applies);
  if (states.some(({ state, validity }) => state !== "numeric" || !allowValidity(validity)))
    return undefined;

  const rateTerms = offer.terms.filter(isRateTerm);
  const activeTerms = rateTerms.flatMap((term) => {
    const variants = term.variants.filter(applies);
    return variants.length ? [{ meter: term.meter, variants }] : [];
  });
  if (!activeTerms.length) return undefined;
  const numericScope = projectionScope(
    [
      ...states.map((state) => state.applicability),
      ...activeTerms.flatMap(({ variants }) => variants.map((v) => v.applicability)),
    ],
    scopeContext,
  );
  if (!numericScope) return undefined;

  if (
    offerRawVariants(offer).some(
      (variant) =>
        variant.impact === "base_price" &&
        (variant.possible_scope === undefined ||
          evaluateApplicability(variant.possible_scope, context).state !== "false"),
    )
  )
    return undefined;

  const evaluateMeters = (meters: readonly PriceMeter[]): OfferSlotEvaluation | undefined => {
    for (const meter of meters) {
      const [term, other] = activeTerms.filter((t) => canonicalValuesEqual(t.meter, meter));
      if (!term) continue;
      // Never fall back to a lower-priority meter when the first one is ambiguous.
      const { variants } = term;
      const price = variants[0]?.price;
      if (
        other ||
        !price ||
        price.per.factors.length === 0 ||
        variants.some((v) => !allowValidity(v.validity) || !canonicalValuesEqual(v.price, price))
      )
        return { kind: "varies" };
      const covered = projectionScope(
        variants.map((v) => v.applicability),
        scopeContext,
      );
      if (!covered || !applicabilityContainedIn(numericScope, covered)) return { kind: "varies" };
      return {
        kind: "rate",
        cell: tableCell(
          meter,
          price,
          variants.flatMap(({ observations }) => observations),
        ),
      };
    }
    return undefined;
  };

  const projection: OfferTableProjection = {};
  for (const { key: slot } of priceColumns) {
    const result = evaluateMeters([
      ...slotMeters(model, slot).map((value) => ({ namespace: "kmodels" as const, value })),
      ...rateTerms.filter((term) => providerTokenSlot(term) === slot).map(({ meter }) => meter),
    ]);
    if (result) projection[slot] = result;
  }
  // Do not pair an alternative media charge with a text embedding.
  if (
    model.tasks.includes("embeddings") &&
    projection.input &&
    !activeTerms.some((t) => t.meter.value === "input_text")
  ) {
    const embedding = activeTerms.find(
      (t) => t.meter.namespace === "kmodels" && t.meter.value === "embedding",
    );
    const conditions = embedding?.variants.flatMap((v) =>
      v.applicability.any_of.flatMap((c) => c.all_of),
    );
    if (
      conditions?.some(
        (d) =>
          d.dimension.value === "modality" &&
          d.kind === "categorical" &&
          d.values.some((a) => a.value === "text"),
      )
    )
      projection.input = { kind: "varies" };
  }
  const [only, other] = activeTerms;
  if (only && !other) {
    const result =
      projection.input ?? projection.cache ?? projection.output ?? evaluateMeters([only.meter]);
    if (result?.kind === "rate") projection.single = result.cell;
  }
  return projection;
}

export function projectPricingTableCellFromView(
  view: ModelPricingView,
  model: PricingModel,
  slot: "input" | "cache" | "output" | "single",
): PricingTableCell | undefined {
  if (view.outcome !== "offers" || view.modelMechanisms.length !== 1) return undefined;
  const offer = view.modelMechanisms[0]!;
  const projection = evaluateOfferTableProjection(
    offer,
    model,
    offerTableContext(offer, model.uid),
  );
  if (projection === undefined) return undefined;
  if (slot === "single") return projection.single;
  const outcome = projection[slot];
  return outcome?.kind === "rate" ? outcome.cell : undefined;
}

export function applicableRateCount(offer: PricingOffer, modelRef: string): number {
  const context = offerTableContext(offer, modelRef);
  return offer.terms.filter(
    (term) =>
      isRateTerm(term) &&
      term.variants.some(
        ({ applicability }) => evaluateApplicability(applicability, context).state !== "false",
      ),
  ).length;
}

export function offerConditions(offer: PricingOffer): PriceCondition[] {
  return [
    ...offer.states.map(({ applicability }) => applicability),
    ...offer.enrollment.map(({ applicability }) => applicability),
    ...offer.settlement.map(({ applicability }) => applicability),
    ...offer.terms.flatMap((term) =>
      term.kind === "raw"
        ? term.variants.flatMap(({ possible_scope }) =>
            possible_scope === undefined ? [] : [possible_scope],
          )
        : [
            ...term.variants.map(({ applicability }) => applicability),
            ...term.raw_variants.flatMap(({ possible_scope }) =>
              possible_scope === undefined ? [] : [possible_scope],
            ),
          ],
    ),
  ].flatMap(({ any_of }) => any_of.flatMap(({ all_of }) => all_of));
}

export function fixedOfferStateSelections(
  offer: PricingOffer,
  modelRef: string,
): PricingSelection[] {
  const modelContext = withModelSelection([], modelRef);
  const clauses = [
    ...offer.states.flatMap(({ applicability }) => applicability.any_of),
    ...offer.terms.flatMap((term) =>
      term.kind === "rate"
        ? term.variants.flatMap(({ applicability }) => applicability.any_of)
        : [],
    ),
  ].filter((clause) => evaluateApplicability({ any_of: [clause] }, modelContext).state !== "false");
  const dimensions = new Map<string, PriceDimension>();
  for (const condition of clauses.flatMap(({ all_of }) => all_of)) {
    if (!isModelDimension(condition.dimension))
      dimensions.set(dimensionKey(condition.dimension), condition.dimension);
  }
  return [...dimensions.entries()]
    .sort(([left], [right]) => compareUtf8(left, right))
    .flatMap(([key, dimension]) => {
      const values = new Map<string, PriceCategoricalValue>();
      for (const clause of clauses) {
        const conditions = clause.all_of.filter(
          (condition) => dimensionKey(condition.dimension) === key,
        );
        const condition = conditions[0];
        if (
          conditions.length !== 1 ||
          condition?.kind !== "categorical" ||
          condition.values.length !== 1
        )
          return [];
        const value = condition.values[0]!;
        values.set(canonicalJsonKey(value), value);
      }
      if (values.size !== 1) return [];
      return [
        {
          dimension,
          kind: "categorical" as const,
          value: [...values.values()][0]!,
        },
      ];
    });
}

function formatRational(value: Rational): { text: string; approximate: boolean } {
  const exact = rationalToFiniteDecimal(value);
  return exact === undefined
    ? { text: approximateDecimal(value), approximate: true }
    : { text: exact, approximate: false };
}

function approximateDecimal(value: Rational): string {
  const denominator = BigInt(value.denominator);
  const numerator = BigInt(value.numerator);
  const whole = numerator / denominator;
  let remainder = numerator % denominator;
  let fraction = "";
  for (let index = 0; index < 12 && remainder !== 0n; index += 1) {
    remainder *= 10n;
    fraction += String(remainder / denominator);
    remainder %= denominator;
  }
  return fraction === "" ? String(whole) : `${whole}.${fraction}`;
}

export function formatDenomination(value: PriceDenomination): string {
  return value.kind === "fiat"
    ? value.currency
    : formatProviderValue("provider-credit", value.provider_id, value.code);
}

export function formatBillingMode(value: BillingMode): string {
  return value.namespace === "kmodels"
    ? value.value
    : formatProviderValue("provider-billing-mode", value.provider_id, value.value);
}

export function formatMeter(value: PriceMeter): string {
  return value.namespace === "kmodels"
    ? value.value
    : formatProviderValue("provider-meter", value.provider_id, value.value);
}

function formatBillingUnit(value: BillingUnit): string {
  return value.namespace === "kmodels"
    ? value.value
    : formatProviderValue("provider-unit", value.provider_id, value.value);
}

export function formatUnitExpression(value: UnitExpression): string {
  if (value.factors.length === 0) return "dimensionless";
  return value.factors
    .map(({ unit, power }) => `${formatBillingUnit(unit)}${power === 1 ? "" : `^${power}`}`)
    .join("*");
}

function displayUnitExpression(value: UnitExpression): string {
  if (value.factors.length === 0) return "dimensionless";
  return value.factors
    .map(({ unit, power }) => {
      const label = unit.namespace === "kmodels" ? unit.value : displayProviderUnit(unit.value);
      return `${label}${power === 1 ? "" : `^${power}`}`;
    })
    .join("*");
}

function displayProviderUnit(value: string): string {
  switch (value) {
    case "1k_tpm_hour":
      return "1K TPM·hr";
    case "search_unit":
      return "search unit";
    case "unit_hour":
      return "unit·hr";
    case "unit_month":
      return "unit·mo";
    case "unit_year":
      return "unit·yr";
    default:
      return value.replaceAll("_", " ");
  }
}

interface DisplayUnit {
  scale: Rational;
  display: string;
  accessible: string;
}

interface DisplayValue {
  amount: string;
  unit: DisplayUnit;
  approximate: boolean;
}

const unitScale = (value: string): Rational => ({ numerator: value, denominator: "1" });

function displayUnits(value: UnitExpression): DisplayUnit[] {
  const base = {
    scale: unitScale("1"),
    display: displayUnitExpression(value),
    accessible: displayUnitExpression(value),
  };
  const scaled = (scale: string, display: string): DisplayUnit => ({
    scale: unitScale(scale),
    display,
    accessible: display,
  });
  const single = value.factors.length === 1 ? value.factors[0] : undefined;
  if (single?.power === 1 && single.unit.namespace === "kmodels") {
    switch (single.unit.value) {
      case "token": {
        const million = scaled("1000000", "1M tokens");
        return [million, base, scaled("1000", "1K tokens")];
      }
      case "character":
        return [
          base,
          scaled("1000", "1K characters"),
          scaled("10000", "10K characters"),
          scaled("1000000", "1M characters"),
        ];
      case "event":
        return [base, scaled("1000", "1K events")];
      case "frame":
        return [base, scaled("1000", "1K frames")];
      case "item":
        return [base, scaled("1000", "1K items")];
      case "pixel":
        return [base, scaled("1000000", "megapixel")];
      case "request":
        return [base, scaled("1000", "1K requests")];
      case "page":
        return [base, scaled("1000", "1K pages")];
      case "second":
        return [base, scaled("60", "minute"), scaled("3600", "hour")];
    }
  }
  if (standardUnitProduct(value, "second", "token"))
    return [base, scaled("3600000000", "1M tokens·hour")];
  if (standardUnitProduct(value, "accelerator", "second"))
    return [base, scaled("3600", "accelerator·hour")];
  if (standardUnitProduct(value, "instance", "second"))
    return [scaled("3600", "instance·hour"), base];
  if (standardUnitProduct(value, "byte", "second"))
    return [scaled("92771293593600", "GiB·day"), scaled("86400000000000", "GB·day"), base];
  if (
    single?.power === 1 &&
    single.unit.namespace === "provider" &&
    single.unit.value === "search_unit"
  )
    return [base, scaled("1000", "1K search units")];
  return [base];
}

function standardUnitProduct(value: UnitExpression, ...units: string[]): boolean {
  if (value.factors.length !== units.length) return false;
  const actual = value.factors.flatMap(({ unit, power }) =>
    power === 1 && unit.namespace === "kmodels" ? [unit.value] : [],
  );
  return (
    actual.length === units.length && actual.sort().join("\0") === [...units].sort().join("\0")
  );
}

function sourceDisplay(
  price: UnitPrice,
  observations: readonly NormalizedPriceObservation[],
  units: readonly DisplayUnit[],
): DisplayValue | undefined {
  if (observations.length === 0) return undefined;
  const candidates = new Map<string, DisplayValue>();
  for (const { raw } of observations) {
    if (
      raw.amount === undefined ||
      raw.denomination === undefined ||
      raw.unit === undefined ||
      raw.formula !== undefined ||
      !denominationMatches(price.denomination, raw.denomination)
    )
      return undefined;
    let amount: Rational;
    try {
      amount = rationalFromDecimal(raw.amount);
    } catch {
      return undefined;
    }
    const matching = units.filter(({ scale }) => {
      try {
        return compareRationals(multiplyRationals(price.value, scale), amount) === 0;
      } catch {
        return false;
      }
    });
    const unit = matching[0];
    if (matching.length !== 1 || unit === undefined) return undefined;
    const display = { amount: scaleDecimal(raw.amount, 0), unit, approximate: false };
    candidates.set(`${display.amount}\0${display.unit.display}`, display);
  }
  return candidates.size === 1 ? [...candidates.values()][0] : undefined;
}

function denominationMatches(value: PriceDenomination, source: string): boolean {
  return value.kind === "fiat" ? value.currency === source : value.code === source;
}

function exactDisplay(price: UnitPrice, units: readonly DisplayUnit[]): DisplayValue | undefined {
  for (const unit of units) {
    try {
      const amount = rationalToFiniteDecimal(multiplyRationals(price.value, unit.scale));
      if (amount !== undefined) return { amount, unit, approximate: false };
    } catch {
      // Try the next reviewed display scale.
    }
  }
  return undefined;
}

export function displayUnitPrice(
  price: UnitPrice,
  observations: readonly NormalizedPriceObservation[] = [],
  options: { tokenDisplay?: "million" | "source" } = {},
) {
  const tokenDisplay = options.tokenDisplay ?? "million";
  const units = displayUnits(price.per);
  const fallbackUnit = units[0];
  if (fallbackUnit === undefined) throw new Error("Price display has no unit");
  const source =
    tokenDisplay === "million" && units[0]?.display === "1M tokens"
      ? undefined
      : sourceDisplay(price, observations, units);
  const display = source ??
    exactDisplay(price, units) ?? {
      amount: approximateDecimal(price.value),
      unit: fallbackUnit,
      approximate: true,
    };
  const denomination =
    price.denomination.kind === "fiat" ? price.denomination.currency : price.denomination.code;
  return {
    amount: formatDisplayAmountText(price.denomination, display.amount, display.approximate),
    displayUnit: display.unit.display,
    accessibleText: `${display.approximate ? "approximately " : ""}${denomination} ${display.amount} per ${display.unit.accessible}`,
  };
}

export function formatAllowanceBenefit(value: PriceAllowanceBenefit): string {
  if (value.kind === "credit") return formatDisplayAmount(value.denomination, value.amount);
  if (value.kind === "coverage") return "Covered usage";
  if (value.kind === "rate_substitution") return "Replacement rate";
  if (standardUnitProduct(value.quantity.unit, "second"))
    for (const [scale, unit] of [
      ["3600", "hour"],
      ["60", "minute"],
      ["1", "second"],
    ] as const) {
      const scaled = divideRationals(value.quantity.value, unitScale(scale));
      const amount = rationalToFiniteDecimal(scaled);
      if (amount === undefined || compareRationals(scaled, unitScale("1")) < 0) continue;
      return `${formatDecimal(amount)} ${unit}${amount === "1" ? "" : "s"}`;
    }
  const quantity = formatRational(value.quantity.value);
  return `${quantity.text}${quantity.approximate ? "…" : ""} ${formatUnitExpression(value.quantity.unit)}`;
}

function formatDisplayAmount(denomination: PriceDenomination, value: Rational): string {
  const formatted = formatRational(value);
  return formatDisplayAmountText(denomination, formatted.text, formatted.approximate);
}

function formatDisplayAmountText(
  denomination: PriceDenomination,
  value: string,
  approximate: boolean,
): string {
  const label =
    denomination.kind === "fiat" && denomination.currency === "USD"
      ? "$"
      : denomination.kind === "provider_credit"
        ? denomination.code
        : formatDenomination(denomination);
  return `${label}${label === "$" ? "" : " "}${value}${approximate ? "…" : ""}`;
}

export function formatDimension(value: PriceDimension): string {
  if (value.namespace === "provider") return formatSentenceCase(value.value);
  if (value.value === "cache_ttl_seconds") return "Cache TTL";
  if (value.value === "context_tokens") return "Context";
  if (value.value === "execution") return "Request mode";
  if (value.value === "served_service_tier") return "Billed service tier";
  return formatSentenceCase(value.value);
}

export function formatCategoricalValue(value: PriceCategoricalValue): string {
  return value.namespace === "kmodels"
    ? formatSentenceCase(value.value)
    : /^[a-z][a-z0-9_]*$/.test(value.value)
      ? formatSentenceCase(value.value)
      : value.value;
}

export function formatConditionValue(
  dimension: PriceDimension,
  value: PriceCategoricalValue,
  label?: string,
): string {
  const wording = conditionWording(dimension, value);
  if (wording) return wording.label;
  if (
    dimension.namespace === "kmodels" &&
    dimension.value === "speed" &&
    (value.value === "standard" || value.value === "optimized")
  )
    return commercialValueLabel(value.value);
  return label ?? formatCategoricalValue(value);
}

export function formatRecurringTimeSchedule(schedule: RecurringTimeSchedule): string {
  if (schedule.kind === "daily_time_remainder" || schedule.kind === "weekly_time_remainder")
    return "All other times";
  const windows = schedule.windows.map(({ from, until }) => `${from}–${until}`).join(", ");
  if (schedule.kind !== "weekly_time_windows") return windows;
  const holidays = schedule.exclude_public_holidays;
  const exception = holidays
    ? ` · excluding ${holidays.country_code} public holidays (${holidays.time_zone})`
    : "";
  return `${formatRecurringDays(schedule.days)} · ${windows}${exception}`;
}

function formatRecurringDays(days: readonly (typeof recurringWeekdays)[number][]): string {
  const labels = ["Mon", "Tue", "Wed", "Thu", "Fri", "Sat", "Sun"] as const;
  const ranges: string[] = [];
  for (let start = 0; start < days.length;) {
    let end = start;
    while (
      end + 1 < days.length &&
      recurringDayIndex(days[end + 1]) === recurringDayIndex(days[end]) + 1
    )
      end += 1;
    const first = labels[recurringDayIndex(days[start])];
    const last = labels[recurringDayIndex(days[end])];
    if (first !== undefined && last !== undefined)
      ranges.push(start === end ? first : `${first}–${last}`);
    start = end + 1;
  }
  return ranges.join(", ");
}

function recurringDayIndex(day: (typeof recurringWeekdays)[number] | undefined): number {
  return day === undefined ? -1 : recurringWeekdays.indexOf(day);
}

export function formatRateUnit(value: string): string {
  return value.replace(/^per(?=\s|$)/, "/");
}

function offerCanApplyToModel(offer: PricingOffer, context: readonly PricingSelection[]): boolean {
  const statePossible = offer.states.some(
    ({ applicability }) => evaluateApplicability(applicability, context).state !== "false",
  );
  const ratePossible = offer.terms.some(
    (term) =>
      term.kind === "rate" &&
      term.variants.some(
        ({ applicability }) => evaluateApplicability(applicability, context).state !== "false",
      ),
  );
  const rawPossible = offerRawVariants(offer).some(
    (variant) =>
      variant.impact === "base_price" &&
      (variant.possible_scope === undefined ||
        evaluateApplicability(variant.possible_scope, context).state !== "false"),
  );
  return statePossible || ratePossible || rawPossible;
}

export function offerRawVariants(offer: PricingOffer): RawPricingVariant[] {
  return offer.terms.flatMap((term) => (term.kind === "raw" ? term.variants : term.raw_variants));
}

export function isRateTerm(term: PricingOffer["terms"][number]): term is PriceRateTerm {
  return term.kind === "rate";
}

function uniqueOffers(offers: PricingOffer[]): PricingOffer[] {
  return [
    ...new Map(
      [...offers]
        .sort((left, right) => compareUtf8(left.id, right.id))
        .map((offer) => [offer.id, offer]),
    ).values(),
  ];
}

function uniqueBooks(books: PricingBook[]): PricingBook[] {
  return [
    ...new Map(
      [...books]
        .sort((left, right) => compareUtf8(left.id, right.id))
        .map((book) => [book.id, book]),
    ).values(),
  ];
}

function isStandardResourceKind(book: PricingBook, kind: "service" | "plan" | "capacity"): boolean {
  return (
    book.scope.kind === "provider_resource" &&
    book.scope.resource_kind.namespace === "kmodels" &&
    book.scope.resource_kind.value === kind
  );
}

function isCompatibleWithMechanism(
  offer: PricingOffer,
  mechanismIds: ReadonlySet<string>,
  mechanisms: readonly PricingOffer[],
  context: readonly PricingSelection[],
): boolean {
  return (
    offer.relations.some(
      ({ kind, target, applicability }) =>
        (kind === "compatible_with" || kind === "requires" || kind === "incurs") &&
        evaluateApplicability(applicability, context).state !== "false" &&
        target.offer_refs.some((ref) => mechanismIds.has(ref)),
    ) ||
    mechanisms.some(({ relations }) =>
      relations.some(
        ({ kind, target, applicability }) =>
          kind === "compatible_with" &&
          evaluateApplicability(applicability, context).state !== "false" &&
          target.offer_refs.includes(offer.id),
      ),
    )
  );
}

function isRelatedToMechanism(
  offer: PricingOffer,
  mechanismIds: ReadonlySet<string>,
  mechanisms: readonly PricingOffer[],
  context: readonly PricingSelection[],
): boolean {
  return (
    offer.relations.some(
      ({ kind, target, applicability }) =>
        kind !== "exclusive_with" &&
        evaluateApplicability(applicability, context).state !== "false" &&
        target.offer_refs.some((ref) => mechanismIds.has(ref)),
    ) ||
    mechanisms.some(({ relations }) =>
      relations.some(
        ({ kind, target, applicability }) =>
          kind !== "exclusive_with" &&
          evaluateApplicability(applicability, context).state !== "false" &&
          target.offer_refs.includes(offer.id),
      ),
    )
  );
}

function providerTokenSlot(term: PriceRateTerm): "input" | "output" | undefined {
  if (term.meter.namespace !== "provider" || term.variants.length === 0) return;
  const signal = term.variants[0]?.charge_binding?.signal;
  if (signal?.namespace !== "kmodels") return;
  const slot =
    signal.value === "input_tokens"
      ? "input"
      : signal.value === "output_tokens"
        ? "output"
        : undefined;
  if (slot === undefined) return;
  return term.variants.every(({ charge_binding, price }) => {
    const unit = price.per.factors[0];
    return (
      charge_binding?.signal.namespace === "kmodels" &&
      charge_binding.signal.value === signal.value &&
      price.per.factors.length === 1 &&
      unit?.power === 1 &&
      unit.unit.namespace === "kmodels" &&
      unit.unit.value === "token"
    );
  })
    ? slot
    : undefined;
}

function slotMeters(
  model: Pick<PricingModel, "tasks">,
  slot: "input" | "cache" | "output",
): readonly StandardPriceMeter[] {
  if (slot === "input") return inputMeters;
  if (slot === "cache") return cacheMeters;
  const prefix: StandardPriceMeter[] = model.tasks.includes("image_generation")
    ? ["image_generation", "output_image"]
    : model.tasks.includes("video_generation")
      ? ["video_generation", "output_video"]
      : model.tasks.includes("embeddings")
        ? ["embedding"]
        : model.tasks.includes("reranking")
          ? ["rerank"]
          : model.tasks.some((task) =>
                ["audio_generation", "speech_synthesis", "speech_to_speech"].includes(task),
              )
            ? ["output_audio"]
            : [];
  return [...new Set([...prefix, ...outputMeters])];
}

function tableCell(
  meter: PriceMeter,
  price: UnitPrice,
  observations: readonly NormalizedPriceObservation[],
): PricingTableCell {
  const display = displayUnitPrice(price, observations);
  const formattedMeter = formatMeter(meter);
  return {
    ...display,
    accessibleText: `${formattedMeter}: ${display.accessibleText}`,
  };
}

function dimensionKey(value: PriceDimension): string {
  return canonicalJsonKey(value);
}

export function isModelDimension(dimension: PriceDimension): boolean {
  return dimension.namespace === "kmodels" && dimension.value === "model";
}

function formatProviderValue(kind: string, providerId: string, value: string): string {
  return `${kind}(${JSON.stringify(providerId)},${JSON.stringify(value)})`;
}
