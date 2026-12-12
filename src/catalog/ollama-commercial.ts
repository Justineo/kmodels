import { compareCanonicalValues } from "./canonical-value.ts";
import type {
  AtomicPricingBook,
  AtomicProviderPricing,
  AtomicRateVariant,
} from "./pricing-assembly.ts";
import type { PublishedPricingModel } from "./pricing-adapter.ts";
import {
  bindRateTerm,
  isStandardUnit,
  rawEvidence,
  standardSignal,
} from "./pricing-commercial-assembly.ts";
import {
  directQuantityMethods,
  mergeQuantityMethods,
  subtractQuantityMethods,
  includePricingInputSourceRefs,
  indexPricingInputs,
  pricingInputObservation,
  type BoundQuantityMethods as MethodsAndFacts,
  type PricingInputIndex,
} from "./pricing-input.ts";
import type { ChargeBinding, PriceMeter, UsageSignal } from "./pricing-schema.ts";
import type { SourcePricingInputFact } from "./pricing-source.ts";

const protocols = [
  "native.generate",
  "native.chat",
  "openai.chat",
  "openai.completions",
  "openai.responses",
] as const;

export function applyOllamaCommercialTopology(
  input: AtomicProviderPricing,
  publishedModels: readonly PublishedPricingModel[],
  pricingInputs: readonly SourcePricingInputFact[],
): AtomicProviderPricing {
  const published = new Map(publishedModels.map((model) => [model.uid, model]));
  const inputIndex = indexPricingInputs(pricingInputs);
  return {
    ...input,
    // A Cloud inventory match overrides the Library card even when it has no rate.
    dispositions: input.dispositions.filter(({ model_ref }) => {
      const families = published.get(model_ref)?.service_families;
      return families?.length === 1 && families[0] === "Ollama Library";
    }),
    books: input.books.flatMap((book) => {
      if (book.scope.kind !== "models") return [];
      const model = published.get(book.scope.model_refs[0] ?? "");
      return model?.service_families?.includes("Ollama Cloud")
        ? [
            includePricingInputSourceRefs(
              modelBook(book, inputIndex, model.tasks.includes("classification")),
            ),
          ]
        : [];
    }),
  };
}

function modelBook(
  book: AtomicPricingBook,
  inputIndex: PricingInputIndex,
  decision: boolean,
): AtomicPricingBook {
  return {
    ...book,
    offers: book.offers.map((offer) => {
      if (offer.offer_key !== "usage") return offer;
      const hasCacheRate = offer.terms.some(
        (term) =>
          term.kind === "rate" &&
          term.meter.namespace === "kmodels" &&
          term.meter.value === "cache_read_text",
      );
      return {
        ...offer,
        offer_key: "cloud-inference",
        name: "Ollama Cloud inference",
        enrollment: [],
        terms: offer.terms.map((term) =>
          bindRateTerm(term, (meter, variant) =>
            binding(meter, variant, inputIndex, hasCacheRate, decision),
          ),
        ),
        relations: [],
        settlement: [],
      };
    }),
  };
}

// Commercial selection describes owned tariffs, independently of model capabilities.
export const ollama_commercialSelectionPolicy = {
  offers: {
    "cloud-inference": ["request"],
  },
  values: {},
} satisfies import("./commercial-selection.ts").CommercialSelectionPolicy;

function binding(
  meter: PriceMeter,
  variant: AtomicRateVariant,
  inputIndex: PricingInputIndex,
  hasCacheRate: boolean,
  decision: boolean,
): ChargeBinding | undefined {
  if (!isStandardUnit(variant.price.per, "token") || meter.namespace !== "kmodels") return;
  const publishedInputSignal = variant.charge_binding?.signal;
  const inputSignal =
    publishedInputSignal?.namespace === "kmodels" &&
    (publishedInputSignal.value === "input_tokens" ||
      publishedInputSignal.value === "uncached_input_tokens")
      ? publishedInputSignal
      : standardSignal(hasCacheRate ? "uncached_input_tokens" : "input_tokens");
  const signal =
    meter.value === "cache_read_text"
      ? standardSignal("cached_input_tokens")
      : meter.value === "input_text"
        ? inputSignal
        : meter.value === "output_text"
          ? standardSignal("output_tokens")
          : undefined;
  if (signal === undefined) return;
  const mapped = decision
    ? directQuantityMethods(
        signal,
        signal.value === "input_tokens" ? ["systemone.input_tokens"] : [],
        inputIndex,
      )
    : signal.value === "uncached_input_tokens"
      ? uncachedInputMethods(inputIndex)
      : directMethods(signal, inputIndex);
  return {
    signal,
    aggregation: "request",
    ...(mapped.methods.length === 0 ? {} : { quantity_methods: mapped.methods }),
    observations: [
      rawEvidence(variant.observation),
      ...(variant.charge_binding?.observations ?? []),
      ...mapped.facts.map(pricingInputObservation),
    ].sort(compareCanonicalValues),
  };
}

function uncachedInputMethods(inputIndex: PricingInputIndex): MethodsAndFacts {
  const totalSignal = standardSignal("input_tokens");
  const cachedSignal = standardSignal("cached_input_tokens");
  return mergeQuantityMethods(
    protocols.flatMap((protocol) =>
      ["", ".stream"].map((suffix) =>
        subtractQuantityMethods(
          totalSignal,
          [`${protocol}${suffix}.input_tokens`],
          cachedSignal,
          [`${protocol}${suffix}.cached_input_tokens`],
          inputIndex,
        ),
      ),
    ),
  );
}

function directMethods(signal: UsageSignal, inputIndex: PricingInputIndex): MethodsAndFacts {
  return directQuantityMethods(
    signal,
    protocols.flatMap((protocol) => [
      `${protocol}.${signal.value}`,
      `${protocol}.stream.${signal.value}`,
    ]),
    inputIndex,
  );
}
