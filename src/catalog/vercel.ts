import { z } from "zod";
import { modelIdSchema } from "./identity.ts";
import type { SourceParseInput as Input, SourceParseResult } from "./source-parse.ts";
import { baseModel } from "./model.ts";
import { canonicalJson } from "./canonical-json.ts";
import { removeInvariantPriceCondition, sameSourceRateTerms } from "./pricing-condition-domain.ts";
import {
  decimalsEqual,
  multiplyDecimal,
  publishedRate,
  rawPricingFact,
  scaleDecimal,
} from "./pricing.ts";
import {
  parsedPriceFact,
  sourcePriceFactKey,
  type ParsedProviderModel as ProviderModel,
  type SourcePriceFact,
  type SourceRawPricingFact,
} from "./pricing-source.ts";
import {
  assertItemCount,
  assertSourceConstraint,
  contractExtensionEvidence,
  recognizeItems,
  zodContractEvidence,
} from "./source-contract.ts";
import {
  type DeliveryMode,
  type DeliveryModeEvidence,
  modalitySchema,
  type ModelRoute,
  type ModelTask,
  unknownCapabilities,
} from "./schema.ts";
import { classifyModelTasks, orderedTasks } from "./task.ts";
import { vercelCommercialFacts } from "./vercel-commercial-source.ts";
import { extractVercelPricingInputs } from "./vercel-accounting.ts";
import {
  vercelPricingContractsSchema,
  vercelPageSearchPriceSchema,
  type VercelPricingContracts,
} from "./vercel-pricing-contracts.ts";
import {
  isVercelAutoRouter,
  recognizeVercelDiscovery,
  vercelListSchema,
  withVercelIndexPricing,
} from "./vercel-discovery.ts";

const decimal = z.string().regex(/^(?:0|[1-9]\d*)(?:\.\d+)?$/);

const tierSchema = z
  .object({
    cost: decimal,
    min: z.number().int().nonnegative().optional(),
    max: z.number().int().positive().optional(),
  })
  .strip()
  .refine(({ min = 0, max }) => max === undefined || min < max, "Tier range is empty");

const servicePriceSchema = z
  .object({
    input: decimal.optional(),
    output: decimal.optional(),
    input_cache_read: decimal.optional(),
    input_cache_write: decimal.optional(),
  })
  .strip();

const tokenPriceSchema = servicePriceSchema.extend({
  input_tiers: z.array(tierSchema).optional(),
  output_tiers: z.array(tierSchema).optional(),
  input_cache_read_tiers: z.array(tierSchema).optional(),
  input_cache_write_tiers: z.array(tierSchema).optional(),
});

const regionalPriceSchema = tokenPriceSchema.extend({
  fast: tokenPriceSchema.optional(),
});

const serviceTierSchema = servicePriceSchema.extend({
  long_context: servicePriceSchema
    .extend({ threshold: z.number().int().positive() })
    .strip()
    .optional(),
});

const imagePriceSchema = z
  .object({
    cost: decimal,
    min_pixels: z.number().int().positive().optional(),
    max_pixels: z.number().int().positive().optional(),
    operation: z.string().min(1).optional(),
    quality: z.string().min(1).optional(),
    size: z.string().min(1).optional(),
    style: z.string().min(1).optional(),
  })
  .strip();

const videoPriceSchema = z
  .object({
    cost_per_second: decimal,
    resolution: z.string().min(1).optional(),
    mode: z.string().min(1).optional(),
    audio: z.boolean().optional(),
    voice_control: z.boolean().optional(),
    duration_over_seconds: z.number().finite().nonnegative().optional(),
  })
  .strip();

const videoTokenTierSchema = z.object({ cost_per_million_tokens: decimal }).strip();
const videoTokenPairSchema = z
  .object({
    no_video_input: videoTokenTierSchema,
    with_video_input: videoTokenTierSchema,
  })
  .strip();
const videoTokenPricingSchema = z
  .union([
    videoTokenPairSchema.extend({ notes: z.string().min(1) }).strip(),
    z
      .object({
        tiers: z
          .array(videoTokenPairSchema.extend({ resolution: z.string().min(1) }).strip())
          .min(1)
          .refine(
            (tiers) => new Set(tiers.map(({ resolution }) => resolution)).size === tiers.length,
            "Video-token resolutions must be unique",
          ),
        notes: z.string().min(1),
      })
      .strip(),
  ])
  .transform((value) =>
    "tiers" in value
      ? value.tiers
      : [{ no_video_input: value.no_video_input, with_video_input: value.with_video_input }],
  );

const transcriptionOptionSchema = z.strictObject({
  cost_per_second: decimal,
  option: z.string().min(1),
  rate_kind: z.enum(["add_on", "base_rate"]),
  streaming: z.boolean(),
});

const pricingSchema = tokenPriceSchema
  .extend({
    audio_input_token_cost: decimal.optional(),
    audio_output_token_cost: decimal.optional(),
    fast: tokenPriceSchema.optional(),
    regional: z.record(z.string().min(1), regionalPriceSchema).optional(),
    service_tiers: z.record(z.string().min(1), serviceTierSchema).optional(),
    image: decimal.optional(),
    image_dimension_quality_pricing: z.array(imagePriceSchema).optional(),
    video_duration_pricing: z.array(videoPriceSchema).optional(),
    video_token_pricing: videoTokenPricingSchema.optional(),
    speech_input_character_cost: decimal.optional(),
    speech_output_cost_per_second: decimal.optional(),
    transcription_duration_cost_per_second: decimal.optional(),
    transcription_option_pricing: z.unknown().optional(),
    realtime_client_message_cost: decimal.optional(),
    realtime_session_duration_cost_per_second: decimal.optional(),
    web_search: decimal.optional(),
    maps_search: decimal.optional(),
    // The catalog omits this per-request amount for most models and publishes it without a
    // reviewed denominator, so it is preserved as raw evidence instead of a rate.
    request: decimal.optional(),
    varies_by_provider: z.boolean().optional(),
    peak_pricing: z.unknown().optional(),
  })
  .strip();

const reasoningOptionSchema = z
  .object({
    type: z.string().min(1),
    values: z.array(z.string().min(1)).optional(),
    min: z.number().int().nonnegative().optional(),
    max: z.number().int().nonnegative().optional(),
  })
  .strip();

const videoInputLimitSchema = z.record(z.string(), z.unknown());
const videoInputPricingSchema = z
  .object({
    variants: z.unknown().optional(),
    image_input_cost_per_image_usd: decimal.optional(),
    video_input_cost_per_second_usd: decimal.optional(),
  })
  .strip();

const videoCapabilitiesSchema = z
  .object({
    pricing: videoInputPricingSchema.optional(),
    input_limits: z
      .object({
        text: videoInputLimitSchema.optional(),
        image: videoInputLimitSchema.optional(),
        video: videoInputLimitSchema.optional(),
        audio: videoInputLimitSchema.optional(),
      })
      .strip(),
  })
  .strip();

const itemSchema = z.object({
  id: modelIdSchema.refine((value) => value.split("/").length === 2),
  object: z.literal("model"),
  created: z.number().int().nonnegative(),
  released: z.number().int().nonnegative().optional(),
  owned_by: z.string().min(1),
  name: z.string().min(1),
  description: z.string(),
  context_window: z.number().int().nonnegative().optional(),
  max_tokens: z.number().int().nonnegative().optional(),
  type: z.string().min(1),
  kind: z.unknown().optional(),
  // Router membership does not establish a model price or route tariff.
  models: z.unknown().optional(),
  tags: z.array(z.string().min(1)).optional(),
  modalities: z
    .object({
      input: z.array(modalitySchema),
      output: z.array(modalitySchema),
    })
    .strip(),
  supported_parameters: z.array(z.string().min(1)).optional(),
  supported_specifications: z.array(z.string().min(1)).min(1).optional(),
  deprecated_at: z.number().int().nonnegative().optional(),
  // Unconsumed reasoning representation and privacy metadata cannot invalidate a model.
  interleaved: z.unknown().optional(),
  no_training: z.unknown().optional(),
  zdr: z.unknown().optional(),
  audited_zdr: z.unknown().optional(),
  strict_audited_zdr: z.unknown().optional(),
  knowledge: z
    .string()
    .regex(/^\d{4}(?:-\d{2}(?:-\d{2})?)?$/)
    .optional(),
  reasoning_options: z.array(reasoningOptionSchema).optional(),
  regions: z.array(z.string().min(1)).min(1).optional(),
  temperature: z.boolean().optional(),
  video_capabilities: videoCapabilitiesSchema.optional(),
  pricing: pricingSchema,
});

const indexItemSchema = itemSchema
  .refine((item) => item.released !== undefined || isVercelAutoRouter(item), {
    path: ["released"],
    message: "Release timestamp required for a non-router model",
  })
  .refine((item) => item.supported_specifications !== undefined || isVercelAutoRouter(item), {
    path: ["supported_specifications"],
    message: "Specifications required for a non-router model",
  });

const modelIdentitySchema = z.object({ id: modelIdSchema });

const endpointServicePriceSchema = z
  .object({
    prompt: decimal.optional(),
    completion: decimal.optional(),
    input_cache_read: decimal.optional(),
    input_cache_write: decimal.optional(),
  })
  .strip();

const endpointTokenPriceSchema = endpointServicePriceSchema.extend({
  prompt_tiers: z.array(tierSchema).optional(),
  completion_tiers: z.array(tierSchema).optional(),
  input_cache_read_tiers: z.array(tierSchema).optional(),
  input_cache_write_tiers: z.array(tierSchema).optional(),
});

const endpointServiceTierSchema = endpointServicePriceSchema.extend({
  long_context: endpointServicePriceSchema
    .extend({ threshold: z.number().int().positive() })
    .strip()
    .optional(),
});

const endpointPricingSchema = endpointTokenPriceSchema
  .extend({
    // Endpoints omit this per-request amount unless the route bills per call, and the published
    // value has no reviewed denominator. A strict literal rejected every endpoint document.
    request: decimal.optional(),
    image: z.literal("0"),
    image_output: z.literal("0"),
    web_search: decimal,
    x_search_post: z.unknown().optional(),
    x_search_user: z.unknown().optional(),
    internal_reasoning: z.literal("0"),
    discount: z.literal(0),
    service_tiers: z.record(z.string().min(1), endpointServiceTierSchema).optional(),
    audio_input_token_cost: decimal.optional(),
    audio_output_token_cost: decimal.optional(),
    video_duration_pricing: z.array(videoPriceSchema).optional(),
    video_token_pricing: videoTokenPricingSchema.optional(),
    speech_input_character_cost: decimal.optional(),
    speech_output_cost_per_second: decimal.optional(),
    transcription_duration_cost_per_second: decimal.optional(),
    transcription_option_pricing: z.unknown().optional(),
    realtime_client_message_cost: decimal.optional(),
    realtime_session_duration_cost_per_second: decimal.optional(),
    peak_pricing: z.unknown().optional(),
  })
  .strip();

const endpointRegionSchema = z
  .object({
    scope: z.enum(["specific", "zone"]),
    geo_region: z.string().min(1),
    provider_region: z.string().min(1).optional(),
    pricing: endpointTokenPriceSchema.optional(),
  })
  .strip()
  .superRefine(({ scope, provider_region: providerRegion }, context) => {
    if ((scope === "specific") !== (providerRegion !== undefined))
      context.addIssue({ code: "custom", message: "Provider region must match specific scope" });
  });

const endpointSchema = z
  .object({
    name: z.string().min(1),
    model_name: z.string().min(1),
    context_length: z.number().int().nonnegative().optional(),
    pricing: endpointPricingSchema,
    provider_name: z.string().min(1),
    tags: z.array(z.string().min(1)).optional(),
    inference_regions: z.array(endpointRegionSchema).optional(),
    max_completion_tokens: z.number().int().nonnegative().optional(),
    max_prompt_tokens: z.number().int().nonnegative().nullable().optional(),
    supported_parameters: z.array(z.string().min(1)).optional(),
    status: z.unknown().optional(),
    supports_implicit_caching: z.boolean(),
    deprecated_at: z.number().int().nonnegative().optional(),
  })
  .strip();

const endpointDocumentSchema = z
  .object({
    data: z
      .object({
        id: modelIdSchema,
        name: z.string().min(1),
        created: z.number().int().nonnegative(),
        released: z.number().int().nonnegative(),
        description: z.string(),
        architecture: z.unknown(),
        reasoning: z.unknown().optional(),
        capabilities: z.unknown().optional(),
        endpoints: z.array(endpointSchema).min(1),
      })
      .strip(),
  })
  .strip();

const autoMemberEndpointDocumentSchema = z.object({
  data: z
    .object({
      id: z.literal("vercel/auto"),
      kind: z.literal("router"),
      released: z.undefined().optional(),
      models: z.array(modelIdSchema).min(1),
      endpoints: z.array(z.object({ name: z.string(), provider_name: z.string().min(1) })).min(1),
    })
    .refine(({ id, models, endpoints }) =>
      endpoints.every(({ name, provider_name: providerName }) =>
        models.some((memberId) => memberId !== id && name === `${providerName} | ${memberId}`),
      ),
    ),
});

const modelPageRateDocumentSchema = z
  .object({
    title: z.string().min(1),
    provider: z.string().min(1),
    headers: z.array(z.string().min(1)).min(2),
    values: z.array(z.string()),
    titles: z.array(z.array(z.string().min(1))),
    search_prices: z.array(vercelPageSearchPriceSchema).optional(),
  })
  .strict()
  .refine(
    ({ headers, values, titles }) =>
      headers.length === values.length && values.length === titles.length,
    "Model-page pricing columns must align",
  );
const modelPageDocumentSchema = z.union([
  modelPageRateDocumentSchema,
  z.strictObject({
    title: z.string().min(1),
    // A page may publish no exact search amounts when its model cannot use X search.
    search_prices: z.array(vercelPageSearchPriceSchema),
  }),
]);

const modelPagePricingDetailSchema = z
  .object({
    video_generation: z
      .array(
        z
          .object({
            price: decimal,
            quality: z.string().min(1),
            resolution: z.string().min(1).optional(),
            video_input: z.boolean().optional(),
          })
          .strict()
          .or(
            z.strictObject({
              price: decimal,
              resolution: z.string().min(1),
              duration_seconds: z.number().int().positive(),
            }),
          ),
      )
      .min(2)
      .optional(),
    image_generation: z
      .array(
        z
          .object({
            price: decimal,
            resolution: z.string().min(1),
            quality: z.string().min(1).optional(),
          })
          .strict(),
      )
      .min(2)
      .optional(),
    web_search: z
      .array(z.object({ price: decimal, context_tier: z.string().min(1) }).strict())
      .min(2)
      .optional(),
  })
  .strict()
  .refine((value) => Object.keys(value).length > 0, "Model-page pricing detail is empty");

const modelPagePricingRegistrySchema = z
  .object({
    models: z.record(z.string().min(1), modelPagePricingDetailSchema),
    contracts: vercelPricingContractsSchema.optional(),
  })
  .strict();

const bundleSchema = z
  .object({
    index: z.object({ url: z.url(), body: z.string().min(1) }).strict(),
    documents: z.array(z.object({ url: z.url(), body: z.string().min(1) }).strict()),
  })
  .strict();

type Item = z.infer<typeof itemSchema>;
type Tier = z.infer<typeof tierSchema>;
type ServicePrice = z.infer<typeof servicePriceSchema>;
type TokenPrice = z.infer<typeof tokenPriceSchema>;
type Endpoint = z.infer<typeof endpointSchema>;
type EndpointPrice = z.infer<typeof endpointTokenPriceSchema>;
type ModelPageDocument = z.infer<typeof modelPageDocumentSchema>;
type ModelPagePricingDetail = z.infer<typeof modelPagePricingDetailSchema>;

const pricingKeys = new Set(Object.keys(pricingSchema.shape));
const endpointPricingKeys = new Set(Object.keys(endpointPricingSchema.shape));

function date(timestamp: number | undefined, milliseconds = false): string | undefined {
  if (timestamp === undefined) return undefined;
  const value = new Date(milliseconds ? timestamp : timestamp * 1000);
  return Number.isNaN(value.valueOf()) ? undefined : value.toISOString().slice(0, 10);
}

function positive(value: number | undefined): number | undefined {
  return value === undefined || value === 0 ? undefined : value;
}

function unique<T>(values: T[]): T[] {
  return [...new Set(values)];
}

function supports<T>(values: readonly T[] | undefined, value: T): boolean | "unknown" {
  return values === undefined ? "unknown" : values.includes(value);
}

function modalities(item: Item): ProviderModel["modalities"] {
  const input = [...item.modalities.input];
  const limits = item.video_capabilities?.input_limits;
  if (limits?.text !== undefined) input.push("text");
  if (limits?.image !== undefined) input.push("image");
  if (limits?.video !== undefined) input.push("video");
  if (limits?.audio !== undefined) input.push("audio");
  return {
    input: unique(input),
    output: item.type === "embedding" ? ["embedding"] : unique(item.modalities.output),
  };
}

function tasks(item: Item, modelModalities: ProviderModel["modalities"]): ModelTask[] {
  const tagged: ModelTask[] = [];
  const tags = item.tags ?? [];
  if (tags.includes("image-generation") && modelModalities.output.includes("image"))
    tagged.push("image_generation");
  if (tags.includes("video-generation") && modelModalities.output.includes("video"))
    tagged.push("video_generation");
  if (
    tags.includes("websocket-realtime") &&
    modelModalities.input.includes("audio") &&
    modelModalities.output.includes("audio")
  )
    tagged.push("speech_to_speech");
  if (tags.includes("websocket-transcription")) tagged.push("transcription");
  return orderedTasks([
    ...classifyModelTasks({
      modelId: item.id,
      name: item.name,
      rawType: item.type,
      modalities: modelModalities,
    }),
    ...tagged,
  ]);
}

function tokenRate(
  meter: SourcePriceFact["meter"],
  price: string,
  sourceId: string,
  conditions: SourcePriceFact["conditions"] = {},
): SourcePriceFact {
  return {
    meter,
    price: scaleDecimal(price, 6),
    currency: "USD",
    unit: "million_tokens",
    conditions,
    source_ref: sourceId,
    derived: true,
    derivation: "source price per token × 1,000,000",
    raw_price: price,
    raw_unit: "token",
  };
}

function addTokenRates(
  rates: SourcePriceFact[],
  meter: SourcePriceFact["meter"],
  sourceId: string,
  price: string | undefined,
  tiers: Tier[] | undefined,
  conditions: SourcePriceFact["conditions"] = {},
): void {
  if (tiers !== undefined && tiers.length > 0) {
    for (const [index, tier] of tiers.entries()) {
      const previous = tiers[index - 1];
      const minimum =
        previous?.max !== undefined && tier.min === previous.max - 1 ? previous.max : tier.min;
      rates.push(
        tokenRate(meter, tier.cost, sourceId, {
          ...conditions,
          context_min_tokens: minimum,
          context_max_tokens: tier.max === undefined ? undefined : tier.max - 1,
        }),
      );
    }
    return;
  }
  if (price !== undefined) rates.push(tokenRate(meter, price, sourceId, conditions));
}

function addServiceRates(
  rates: SourcePriceFact[],
  serviceTier: string,
  prices: ServicePrice,
  sourceId: string,
  context: SourcePriceFact["conditions"] = {},
): void {
  const conditions = { service_tier: serviceTier, ...context };
  if (prices.input !== undefined)
    rates.push(tokenRate("input_text", prices.input, sourceId, conditions));
  if (prices.output !== undefined)
    rates.push(tokenRate("output_text", prices.output, sourceId, conditions));
  if (prices.input_cache_read !== undefined)
    rates.push(tokenRate("cache_read_text", prices.input_cache_read, sourceId, conditions));
  if (prices.input_cache_write !== undefined)
    rates.push(tokenRate("cache_write_text", prices.input_cache_write, sourceId, conditions));
}

function addUsageRates(
  rates: SourcePriceFact[],
  prices: TokenPrice,
  sourceId: string,
  inputMeter: SourcePriceFact["meter"],
  outputMeter: SourcePriceFact["meter"],
  conditions: SourcePriceFact["conditions"],
  includeInput = true,
): void {
  if (includeInput)
    addTokenRates(rates, inputMeter, sourceId, prices.input, prices.input_tiers, conditions);
  addTokenRates(rates, outputMeter, sourceId, prices.output, prices.output_tiers, conditions);
  addTokenRates(
    rates,
    "cache_read_text",
    sourceId,
    prices.input_cache_read,
    prices.input_cache_read_tiers,
    conditions,
  );
  addTokenRates(
    rates,
    "cache_write_text",
    sourceId,
    prices.input_cache_write,
    prices.input_cache_write_tiers,
    conditions,
  );
}

function endpointTokenPrice(value: EndpointPrice): TokenPrice {
  return {
    input: value.prompt,
    output: value.completion,
    input_tiers: value.prompt_tiers,
    output_tiers: value.completion_tiers,
    input_cache_read: value.input_cache_read,
    input_cache_read_tiers: value.input_cache_read_tiers,
    input_cache_write: value.input_cache_write,
    input_cache_write_tiers: value.input_cache_write_tiers,
  };
}

function nonzero(value: string | undefined): string | undefined {
  return value === "0" ? undefined : value;
}

function videoTokenRates(
  tiers: z.infer<typeof videoTokenPricingSchema> | undefined,
  sourceId: string,
  conditions: SourcePriceFact["conditions"] = {},
): SourcePriceFact[] {
  if (tiers === undefined) return [];
  return tiers.flatMap((tier) =>
    (
      [
        [false, tier.no_video_input],
        [true, tier.with_video_input],
      ] as const
    ).map(([videoInput, price]) =>
      publishedRate(
        "video_generation",
        price.cost_per_million_tokens,
        "million_tokens",
        sourceId,
        "million video tokens",
        {
          ...conditions,
          ...("resolution" in tier ? { resolution: tier.resolution } : {}),
          video_input: videoInput,
        },
      ),
    ),
  );
}

function endpointUsagePrice(item: Item, value: EndpointPrice): TokenPrice {
  const allowFreeInput = item.pricing.input === "0";
  const allowFreeOutput = item.pricing.output === "0";
  return {
    ...endpointTokenPrice(value),
    input: allowFreeInput ? value.prompt : nonzero(value.prompt),
    output: allowFreeOutput ? value.completion : nonzero(value.completion),
  };
}

function videoConditions(variants: z.infer<typeof videoPriceSchema>[]) {
  const dimensions = {
    resolution: variants.some(({ resolution }) => resolution !== undefined),
    quality: variants.some(({ mode }) => mode !== undefined),
  };
  return (variant: z.infer<typeof videoPriceSchema>): SourcePriceFact["conditions"] => {
    const nextThreshold = variants
      .filter(
        (other) =>
          other.resolution === variant.resolution &&
          other.mode === variant.mode &&
          other.audio === variant.audio &&
          other.voice_control === variant.voice_control,
      )
      .flatMap(({ duration_over_seconds }) =>
        duration_over_seconds !== undefined &&
        (variant.duration_over_seconds === undefined ||
          duration_over_seconds > variant.duration_over_seconds)
          ? [duration_over_seconds]
          : [],
      )
      .sort((left, right) => left - right)[0];
    return {
      resolution: dimensions.resolution ? (variant.resolution ?? "default") : undefined,
      quality: dimensions.quality ? (variant.mode ?? "default") : undefined,
      audio: variant.audio,
      voice_control: variant.voice_control,
      ...(variant.duration_over_seconds === undefined
        ? {}
        : { duration_over_seconds: String(variant.duration_over_seconds) }),
      ...(nextThreshold === undefined ? {} : { duration_max_seconds: String(nextThreshold) }),
    };
  };
}

function defaultServiceTier(type: Item["type"]): "standard" | undefined {
  return type === "language" || type === "evaluation" || type === "extraction"
    ? "standard"
    : undefined;
}

function endpointRates(
  item: Item,
  endpoint: Endpoint,
  sourceId: string,
  fastSlug = false,
): SourcePriceFact[] {
  const rates: SourcePriceFact[] = [];
  const value = endpoint.pricing;
  const regions = endpoint.inference_regions ?? [];
  const hasRegionalPricing =
    regions.length > 0 || Object.keys(item.pricing.regional ?? {}).length > 0;
  const hasFast =
    fastSlug ||
    item.pricing.fast !== undefined ||
    Object.values(item.pricing.regional ?? {}).some(({ fast }) => fast !== undefined);
  const baseConditions: SourcePriceFact["conditions"] = {
    route_provider: endpoint.provider_name,
    service_tier: defaultServiceTier(item.type),
    region: hasRegionalPricing ? "default" : undefined,
    speed: hasFast ? "standard" : undefined,
  };
  const transcriptionAudioPrice =
    item.type === "transcription" ? value.audio_input_token_cost : undefined;
  const specializedInput =
    value.speech_input_character_cost !== undefined ||
    value.transcription_duration_cost_per_second !== undefined ||
    transcriptionAudioPrice !== undefined;
  const inputMeter: SourcePriceFact["meter"] =
    item.type === "embedding"
      ? "embedding"
      : item.type === "transcription"
        ? "input_audio"
        : "input_text";
  const outputMeter: SourcePriceFact["meter"] =
    item.type === "image" ? "output_image" : "output_text";
  if (transcriptionAudioPrice !== undefined)
    rates.push(tokenRate("input_audio", transcriptionAudioPrice, sourceId, baseConditions));
  addUsageRates(
    rates,
    endpointUsagePrice(item, value),
    sourceId,
    inputMeter,
    outputMeter,
    baseConditions,
    !specializedInput,
  );
  if (value.audio_input_token_cost !== undefined && transcriptionAudioPrice === undefined)
    rates.push(tokenRate("input_audio", value.audio_input_token_cost, sourceId, baseConditions));
  if (value.audio_output_token_cost !== undefined)
    rates.push(tokenRate("output_audio", value.audio_output_token_cost, sourceId, baseConditions));

  for (const [serviceTier, tier] of Object.entries(value.service_tiers ?? {})) {
    const contextMin = tier.long_context?.threshold;
    addServiceRates(
      rates,
      serviceTier,
      {
        input: tier.prompt,
        output: tier.completion,
        input_cache_read: tier.input_cache_read,
        input_cache_write: tier.input_cache_write,
      },
      sourceId,
      {
        route_provider: endpoint.provider_name,
        region: hasRegionalPricing ? "default" : undefined,
        ...(contextMin === undefined ? {} : { context_max_tokens: contextMin - 1 }),
      },
    );
    if (tier.long_context !== undefined)
      addServiceRates(
        rates,
        serviceTier,
        {
          input: tier.long_context.prompt,
          output: tier.long_context.completion,
          input_cache_read: tier.long_context.input_cache_read,
          input_cache_write: tier.long_context.input_cache_write,
        },
        sourceId,
        {
          route_provider: endpoint.provider_name,
          region: hasRegionalPricing ? "default" : undefined,
          context_min_tokens: tier.long_context.threshold,
        },
      );
  }
  for (const region of regions) {
    if (region.pricing === undefined) continue;
    addUsageRates(
      rates,
      endpointUsagePrice(item, region.pricing),
      sourceId,
      inputMeter,
      outputMeter,
      {
        ...baseConditions,
        region: region.provider_region ?? region.geo_region,
        deployment_scope: region.scope,
        speed: hasFast ? "standard" : undefined,
      },
      !specializedInput,
    );
  }

  const durationConditions = videoConditions(value.video_duration_pricing ?? []);
  for (const variant of value.video_duration_pricing ?? [])
    rates.push(
      publishedRate("video_generation", variant.cost_per_second, "second", sourceId, "second", {
        ...baseConditions,
        ...durationConditions(variant),
      }),
    );
  rates.push(...videoTokenRates(value.video_token_pricing, sourceId, baseConditions));
  if (value.speech_input_character_cost !== undefined)
    rates.push(
      publishedRate(
        "input_text",
        value.speech_input_character_cost,
        "character",
        sourceId,
        "character",
        baseConditions,
      ),
    );
  if (value.speech_output_cost_per_second !== undefined)
    rates.push(
      publishedRate(
        "output_audio",
        value.speech_output_cost_per_second,
        "second",
        sourceId,
        "second",
        baseConditions,
      ),
    );
  if (value.transcription_duration_cost_per_second !== undefined)
    rates.push(
      publishedRate(
        "input_audio",
        value.transcription_duration_cost_per_second,
        "second",
        sourceId,
        "second",
        baseConditions,
      ),
    );
  if (value.realtime_client_message_cost !== undefined)
    rates.push(
      publishedRate(
        "realtime_client_message",
        value.realtime_client_message_cost,
        "request",
        sourceId,
        "message",
        baseConditions,
      ),
    );
  if (value.realtime_session_duration_cost_per_second !== undefined)
    rates.push(
      publishedRate(
        "realtime_session_duration",
        value.realtime_session_duration_cost_per_second,
        "second",
        sourceId,
        "second",
        baseConditions,
      ),
    );
  return rates;
}

function routeComparableFact(fact: SourcePriceFact): string {
  const {
    route_provider: _routeProvider,
    deployment_scope: _scope,
    ...conditions
  } = fact.conditions;
  const stableConditions = Object.fromEntries(
    Object.entries(conditions).sort(([left], [right]) => left.localeCompare(right)),
  );
  return `${fact.meter}\0${fact.unit}\0${JSON.stringify(stableConditions)}`;
}

const videoInputVariants = z.array(
  z.strictObject({
    resolution: z.string().min(1),
    cost_per_second_usd: decimal,
    has_video_input: z.boolean().optional(),
  }),
);

function qualifyVideoInputs(rates: SourcePriceFact[], variants: unknown) {
  const video = rates.filter((rate) => rate.meter === "video_generation" && rate.unit === "second");
  // Catalog and endpoint observations can independently quote the same amount.
  const scopes = new Map<string, string>();
  let conflict = false;
  for (const rate of video) {
    const key = sourcePriceFactKey(rate);
    const previous = scopes.get(key);
    if (previous !== undefined && !decimalsEqual(previous, rate.price)) conflict = true;
    scopes.set(key, rate.price);
  }
  if (!conflict) return true;
  if (scopes.size * 2 !== video.length) return false;
  const parsed = videoInputVariants.safeParse(variants);
  if (
    !parsed.success ||
    !parsed.data.some((v) => v.has_video_input) ||
    parsed.data.length !== video.length
  )
    return false;
  // Match the complete price grid. Order alone does not identify video input.
  const matched = new Map<SourcePriceFact, boolean>();
  const seen = new Set<string>();
  for (const variant of parsed.data) {
    const [rate, other] = video.filter(
      (r) =>
        r.conditions.resolution === variant.resolution &&
        decimalsEqual(r.price, variant.cost_per_second_usd),
    );
    if (!rate || other || matched.has(rate)) return false;
    const input = variant.has_video_input ?? false;
    const key = sourcePriceFactKey(rate) + String(input);
    if (seen.has(key)) return false;
    seen.add(key);
    matched.set(rate, input);
  }
  for (const [rate, video_input] of matched) rate.conditions.video_input = video_input;
  return true;
}

function mergedRates(
  catalogRates: SourcePriceFact[],
  routeRates: SourcePriceFact[],
  routeProviders: string[],
): SourcePriceFact[] {
  // A model-wide quote corroborates the scope independently of the endpoint prices.
  const invariant = removeInvariantPriceCondition(routeRates, "route_provider", routeProviders);
  const modelQuotes = new Map<string, SourcePriceFact[]>();
  for (const rate of catalogRates) {
    const key = sourcePriceFactKey(rate);
    const group = modelQuotes.get(key);
    if (group) group.push(rate);
    else modelQuotes.set(key, [rate]);
  }
  const corroborated = new Set<SourcePriceFact>();
  const resolvedRoutes = invariant.map((rate, index) => {
    const original = routeRates[index];
    if (!original || rate === original) return rate;
    const quotes = modelQuotes.get(sourcePriceFactKey(rate));
    if (!quotes?.every((quote) => sameSourceRateTerms(quote, rate))) return original;
    for (const quote of quotes) corroborated.add(quote);
    return rate;
  });
  const routedTerms = new Set(routeRates.map(routeComparableFact));
  return [
    ...catalogRates.filter(
      (rate) => corroborated.has(rate) || !routedTerms.has(routeComparableFact(rate)),
    ),
    ...resolvedRoutes,
  ];
}

function uniqueRates(rates: SourcePriceFact[]): SourcePriceFact[] {
  return [
    ...new Map(rates.map(parsedPriceFact).map((rate) => [canonicalJson(rate), rate])).values(),
  ];
}

function peakPricingFacts(
  rates: SourcePriceFact[],
  policy: unknown,
  contracts: VercelPricingContracts = {},
): { rates: SourcePriceFact[]; raw: SourceRawPricingFact[] } {
  if (policy === undefined) return { rates, raw: [] };
  const parsed = z
    .strictObject({
      multiplier: z.number().finite().positive(),
      windows: z
        .array(
          z.strictObject({
            start_minute_utc: z.number().int().min(0).max(1440),
            end_minute_utc: z.number().int().min(0).max(1440),
            days_of_week: z.array(z.number().int().min(0).max(6)).min(1).max(7).optional(),
          }),
        )
        .min(1),
      holiday_calendar: z.literal("cn").optional(),
    })
    .safeParse(policy);
  const factor = parsed.success ? String(parsed.data.multiplier) : "";
  if (
    contracts.token_peak_basis !== undefined &&
    parsed.success &&
    decimal.safeParse(factor).success
  ) {
    return {
      rates: rates.flatMap((rate) => {
        if (rate.unit !== "million_tokens") return [rate];
        const raw_unit = `${rate.raw_unit ?? rate.unit}; listed off-peak; peak policy: ${JSON.stringify(policy)}`;
        return [
          { ...rate, raw_unit, conditions: { ...rate.conditions, billing_period: "off_peak" } },
          {
            ...rate,
            raw_unit,
            price: multiplyDecimal(rate.price, factor),
            derived: true,
            derivation: `${factor} × published off-peak token price during the provider's peak period`,
            conditions: { ...rate.conditions, billing_period: "peak" },
          },
        ];
      }),
      raw: [],
    };
  }
  // The schedule may depend on weekdays or a provider holiday calendar. Neither
  // the request clock nor another route establishes its billed period.
  const fragment = `Unreviewed peak pricing: ${JSON.stringify(policy)}`.slice(0, 4096);
  return {
    rates: [],
    raw: rates.map((rate) => ({
      term_key: `unreviewed_peak_pricing:${rate.meter}`,
      impact: "base_price",
      reason: "unknown_applicability",
      conditions: rate.conditions,
      source_ref: rate.source_ref,
      raw: {
        fragment,
        amount: rate.raw_price ?? rate.price,
        denomination: rate.currency,
        meter: rate.meter,
        unit: rate.raw_unit ?? rate.unit,
      },
    })),
  };
}

function endpointRawPrices(endpoint: Endpoint, sourceId: string): SourceRawPricingFact[] {
  const request = endpoint.pricing.request;
  const values = [
    [
      "web_search",
      decimalsEqual(endpoint.pricing.web_search, "0") ? undefined : endpoint.pricing.web_search,
    ],
    ["request", request === undefined || decimalsEqual(request, "0") ? undefined : request],
    ["x_search_post", endpoint.pricing.x_search_post],
    ["x_search_user", endpoint.pricing.x_search_user],
  ] as const;
  return values.flatMap(([meter, value]) => {
    if (value === undefined) return [];
    const amount = decimal.safeParse(value);
    return [
      rawPricingFact(
        sourceId,
        `endpoint_${meter}`,
        "base_price",
        amount.success ? "unknown_unit" : "unknown_amount",
        {
          ...(amount.success ? { amount: amount.data } : {}),
          denomination: "USD",
          unit: `endpoint.pricing.${meter}`,
          meter,
          fragment: amount.success
            ? `The endpoint publishes a ${meter} amount without a reviewed denominator.`
            : (JSON.stringify(value) ?? "null").slice(0, 1000),
        },
        { route_provider: endpoint.provider_name, operation: meter },
      ),
    ];
  });
}

function catalogRawPrices(item: Item, sourceId: string): SourceRawPricingFact[] {
  const request = item.pricing.request;
  if (request === undefined || decimalsEqual(request, "0")) return [];
  return [
    rawPricingFact(
      sourceId,
      "catalog_request",
      "base_price",
      "unknown_unit",
      {
        amount: request,
        denomination: "USD",
        unit: "pricing.request",
        meter: "request",
        fragment: "The catalog publishes a request amount without a reviewed denominator.",
      },
      { operation: "request" },
    ),
  ];
}

function transcriptionOptionPrices(
  value: unknown,
  modelId: string,
  input: Input,
  routeProvider?: string,
): SourceRawPricingFact[] {
  if (value === undefined) return [];
  const scope = routeProvider === undefined ? "catalog" : "endpoint";
  const path = `${scope === "endpoint" ? "/endpoints" : ""}/pricing/transcription_option_pricing`;
  const list = z.array(z.unknown()).safeParse(value);
  if (!list.success) {
    input.onContractFinding?.(contractExtensionEvidence([path]));
    return [];
  }
  const facts: SourceRawPricingFact[] = [];
  const unreviewed: string[] = [];
  for (const [index, row] of list.data.entries()) {
    const parsed = transcriptionOptionSchema.safeParse(row);
    if (!parsed.success) {
      unreviewed.push(`${path}/${index}`);
      continue;
    }
    const { option, cost_per_second } = parsed.data;
    // Option charges can change the total, but are not executable duration rates.
    facts.push(
      rawPricingFact(
        input.source.id,
        `${scope}_transcription_option`,
        "base_price",
        "unknown_applicability",
        {
          label: option,
          amount: cost_per_second,
          denomination: "USD",
          unit: "second",
          fragment: JSON.stringify(parsed.data),
        },
        routeProvider === undefined ? {} : { route_provider: routeProvider },
      ),
    );
    input.onPricingReconciliation?.({
      disposition: "raw",
      reason_code: "transcription_option_quote_preserved",
      sample: modelId,
    });
  }
  if (unreviewed.length > 0) input.onContractFinding?.(contractExtensionEvidence(unreviewed));
  return facts;
}

function endpointXSearchPrices(
  item: Item,
  endpoint: Endpoint,
  sourceId: string,
  contracts: VercelPricingContracts,
  page: ModelPageDocument | undefined,
): SourcePriceFact[] {
  if (contracts.x_search_units === undefined || page?.title !== item.name) return [];
  const prices = page?.search_prices?.filter(
    (price) => price.model_id === item.id && price.provider === endpoint.provider_name,
  );
  if (prices?.length !== 1) return [];
  const price = prices[0];
  return (["x_search_post", "x_search_user"] as const).flatMap((operation) => {
    const amount = decimal.safeParse(
      operation === "x_search_post" ? price?.posts_per_thousand : price?.profiles_per_thousand,
    );
    return amount.success
      ? [
          {
            ...publishedRate(
              "web_search",
              amount.data,
              "thousand_items",
              sourceId,
              operation === "x_search_post"
                ? "USD per 1K fetched X posts"
                : "USD per 1K fetched X profiles",
              { route_provider: endpoint.provider_name, operation },
            ),
            raw_price: amount.data,
            source_locator: {
              kind: "provider_key",
              value: `model-page:${item.id}:${endpoint.provider_name}:${operation}`,
            },
          },
        ]
      : [];
  });
}

function rawPageRate(
  header: string,
  value: string,
  provider: string,
  sourceId: string,
  reason: SourceRawPricingFact["reason"] = "unknown_applicability",
): SourceRawPricingFact {
  return {
    term_key: `model_page_${header.toLowerCase().replace(/[^a-z0-9]+/g, "_")}`,
    impact: "base_price",
    reason,
    conditions: { route_provider: provider },
    source_ref: sourceId,
    raw: { label: header, denomination: "USD", fragment: value },
  };
}

function modelPageRates(
  item: Item,
  page: z.infer<typeof modelPageRateDocumentSchema>,
  details: ModelPagePricingDetail | undefined,
  sourceId: string,
): { rates: SourcePriceFact[]; raw: SourceRawPricingFact[]; free: boolean } {
  const cells = new Map(page.headers.map((header, index) => [header, page.values[index] ?? ""]));
  const titles = new Map(page.headers.map((header, index) => [header, page.titles[index] ?? []]));
  const rates: SourcePriceFact[] = [];
  const raw: SourceRawPricingFact[] = [];
  const priceHeaders = ["Input", "Output", "Cache", "Web Search"] as const;
  const prices = priceHeaders
    .map((header) => cells.get(header))
    .filter((value) => value !== undefined && value !== "" && value !== "—");
  const free = prices.length > 0 && prices.every((value) => value === "Free");
  const pricePattern =
    /^\$((?:0|[1-9]\d*)(?:\.\d+)?)\/(M|K|hr|img|MP|sec|video)(\*)?(?:\+(\d+) more)?$/;
  for (const header of priceHeaders) {
    const value = cells.get(header);
    if (value === undefined || value === "" || value === "—") continue;
    if (value === "Free") {
      if (!free) raw.push(rawPageRate(header, value, page.provider, sourceId));
      continue;
    }
    const conditions = { route_provider: page.provider };
    const evaluationPrice = value.match(/^\$((?:0|[1-9]\d*)(?:\.\d+)?)\/K requests$/)?.[1];
    if (
      item.type === "evaluation" &&
      header === "Input" &&
      evaluationPrice !== undefined &&
      titles.get(header)?.includes("Per 1,000 requests")
    ) {
      rates.push(
        publishedRate(
          "evaluation",
          evaluationPrice,
          "thousand_requests",
          sourceId,
          "1,000 requests",
          conditions,
        ),
      );
      continue;
    }
    const match = value.match(pricePattern);
    if (match?.[1] === undefined || match[2] === undefined) {
      raw.push(rawPageRate(header, value, page.provider, sourceId, "unknown_unit"));
      continue;
    }
    const [, amount, unit, star, alternatives] = match;
    if (star !== undefined || alternatives !== undefined) {
      const detailedRates = modelPageDetailedRates(item, header, page.provider, details, sourceId);
      const expectedCount = alternatives === undefined ? undefined : Number(alternatives) + 1;
      if (
        detailedRates.some(
          (rate) =>
            rate.price === amount ||
            (unit === "sec" &&
              rate.unit === "second" &&
              /^\d+\.\d{3}$/.test(rate.price) &&
              /^\d+\.\d{2}$/.test(amount) &&
              rate.price.slice(0, -1) === amount &&
              Number(rate.price.at(-1)) < 5),
        ) &&
        (item.type !== "video" ||
          detailedRates.every((rate) =>
            rate.unit === "video" ? unit === "video" : unit === "sec",
          )) &&
        (expectedCount === undefined ||
          detailedRates.length === expectedCount ||
          (item.type === "video" &&
            detailedRates.filter(({ conditions }) => conditions.video_input === false).length ===
              expectedCount))
      ) {
        rates.push(...detailedRates);
        continue;
      }
      raw.push(rawPageRate(header, value, page.provider, sourceId));
      continue;
    }
    if (item.type === "transcription" && header === "Input" && (unit === "hr" || unit === "sec")) {
      rates.push(
        publishedRate(
          "input_audio",
          amount,
          unit === "hr" ? "hour" : "second",
          sourceId,
          unit,
          conditions,
        ),
      );
      continue;
    }
    if (item.type === "reranking" && header === "Input" && unit === "K") {
      if (!titles.get(header)?.includes("Per 1,000 queries")) {
        raw.push(rawPageRate(header, value, page.provider, sourceId, "unknown_unit"));
        continue;
      }
      rates.push(
        publishedRate(
          "rerank_request",
          amount,
          "thousand_requests",
          sourceId,
          "1,000 queries",
          conditions,
        ),
      );
      continue;
    }
    if (item.type === "image" && header === "Output" && (unit === "img" || unit === "MP")) {
      rates.push(
        publishedRate(
          "image_generation",
          amount,
          unit === "img" ? "image" : "million_pixels",
          sourceId,
          unit === "img" ? "image" : "megapixel",
          conditions,
        ),
      );
      continue;
    }
    if (item.type === "video" && header === "Output" && (unit === "sec" || unit === "video")) {
      rates.push(
        publishedRate(
          "video_generation",
          amount,
          unit === "sec" ? "second" : "video",
          sourceId,
          unit,
          conditions,
        ),
      );
      continue;
    }
    if (unit === "M" && (header === "Input" || header === "Output" || header === "Cache")) {
      const meter: SourcePriceFact["meter"] =
        header === "Input" ? "input_text" : header === "Output" ? "output_text" : "cache_read_text";
      rates.push(
        publishedRate(meter, amount, "million_tokens", sourceId, "million tokens", conditions),
      );
      continue;
    }
    if (header === "Web Search" && unit === "K") {
      rates.push(
        publishedRate("web_search", amount, "thousand_requests", sourceId, "1K requests", {
          ...conditions,
          operation: "web_search",
        }),
      );
      continue;
    }
    raw.push(rawPageRate(header, value, page.provider, sourceId, "unknown_unit"));
  }
  return { rates, raw, free };
}

function modelPageDetailedRates(
  item: Item,
  header: string,
  provider: string,
  details: ModelPagePricingDetail | undefined,
  sourceId: string,
): SourcePriceFact[] {
  const route = { route_provider: provider };
  if (header === "Output" && item.type === "video" && details?.video_generation !== undefined)
    return details.video_generation.map(({ price, ...conditions }) => {
      const unit = "duration_seconds" in conditions ? "video" : "second";
      return publishedRate("video_generation", price, unit, sourceId, unit, {
        ...route,
        ...conditions,
      });
    });
  if (header === "Output" && item.type === "image" && details?.image_generation !== undefined)
    return details.image_generation.map(({ price, quality, resolution }) =>
      publishedRate("image_generation", price, "image", sourceId, "image", {
        ...route,
        quality,
        resolution,
      }),
    );
  if (header === "Web Search" && details?.web_search !== undefined)
    return details.web_search.map(({ price, context_tier: contextTier }) =>
      publishedRate("web_search", price, "thousand_requests", sourceId, "1K requests", {
        ...route,
        operation: "web_search",
        context_tier: contextTier,
      }),
    );
  return [];
}

function routes(item: Item, endpoints: readonly Endpoint[], sourceId: string): ModelRoute[] {
  return endpoints
    .filter(({ status }) => status === 0)
    .map((endpoint) => ({
      source_ref: sourceId,
      provider: endpoint.provider_name,
      provider_model_id: item.id,
      task: item.type,
      status: "live",
    }));
}

function pricing(item: Item, sourceId: string, fastSlug = false): SourcePriceFact[] {
  const rates: SourcePriceFact[] = [];
  const value = item.pricing;
  const transcriptionAudioPrice =
    item.type === "transcription" ? value.audio_input_token_cost : undefined;
  const specializedInput =
    value.speech_input_character_cost !== undefined ||
    value.transcription_duration_cost_per_second !== undefined ||
    transcriptionAudioPrice !== undefined;
  const inputMeter: SourcePriceFact["meter"] =
    item.type === "embedding"
      ? "embedding"
      : item.type === "transcription"
        ? "input_audio"
        : "input_text";
  const outputMeter: SourcePriceFact["meter"] =
    item.type === "image" ? "output_image" : "output_text";
  const regional = Object.entries(value.regional ?? {});
  const hasFast =
    value.fast !== undefined || regional.some(([, prices]) => prices.fast !== undefined);
  const baseConditions: SourcePriceFact["conditions"] = {
    service_tier: defaultServiceTier(item.type),
    region: regional.length === 0 ? undefined : "default",
    speed: fastSlug ? "fast" : hasFast ? "standard" : undefined,
  };
  if (transcriptionAudioPrice !== undefined)
    rates.push(tokenRate("input_audio", transcriptionAudioPrice, sourceId, baseConditions));
  addUsageRates(rates, value, sourceId, inputMeter, outputMeter, baseConditions, !specializedInput);
  if (value.audio_input_token_cost !== undefined && transcriptionAudioPrice === undefined)
    rates.push(tokenRate("input_audio", value.audio_input_token_cost, sourceId, baseConditions));
  if (value.audio_output_token_cost !== undefined)
    rates.push(tokenRate("output_audio", value.audio_output_token_cost, sourceId, baseConditions));

  if (value.fast !== undefined)
    addUsageRates(rates, value.fast, sourceId, inputMeter, outputMeter, {
      ...baseConditions,
      speed: "fast",
    });
  for (const [region, prices] of regional) {
    addUsageRates(rates, prices, sourceId, inputMeter, outputMeter, {
      ...baseConditions,
      region,
      speed: fastSlug ? "fast" : hasFast ? "standard" : undefined,
    });
    if (prices.fast !== undefined)
      addUsageRates(rates, prices.fast, sourceId, inputMeter, outputMeter, {
        ...baseConditions,
        region,
        speed: "fast",
      });
  }

  for (const [serviceTier, tier] of Object.entries(value.service_tiers ?? {})) {
    const contextMin = tier.long_context?.threshold;
    addServiceRates(
      rates,
      serviceTier,
      tier,
      sourceId,
      contextMin === undefined ? {} : { context_max_tokens: contextMin - 1 },
    );
    if (tier.long_context !== undefined)
      addServiceRates(rates, serviceTier, tier.long_context, sourceId, {
        context_min_tokens: tier.long_context.threshold,
      });
  }

  const imageDimensions = {
    operation:
      value.image_dimension_quality_pricing?.some(({ operation }) => operation !== undefined) ===
      true,
    quality:
      value.image_dimension_quality_pricing?.some(({ quality }) => quality !== undefined) === true,
    resolution:
      value.image_dimension_quality_pricing?.some(
        ({ size, max_pixels }) => size !== undefined || max_pixels !== undefined,
      ) === true,
    style: value.image_dimension_quality_pricing?.some(({ style }) => style !== undefined) === true,
  };
  const imageConditions = (variant?: z.infer<typeof imagePriceSchema>) => ({
    operation: imageDimensions.operation ? (variant?.operation ?? "default") : undefined,
    quality: imageDimensions.quality ? (variant?.quality ?? "default") : undefined,
    resolution: imageDimensions.resolution
      ? (variant?.size ??
        (variant?.max_pixels === undefined
          ? "default"
          : `${variant.min_pixels ?? 1}–${variant.max_pixels} pixels`))
      : undefined,
    style: imageDimensions.style ? (variant?.style ?? "default") : undefined,
  });
  if (value.image !== undefined)
    rates.push(
      publishedRate("image_generation", value.image, "image", sourceId, "image", imageConditions()),
    );
  for (const variant of value.image_dimension_quality_pricing ?? [])
    rates.push(
      publishedRate(
        "image_generation",
        variant.cost,
        "image",
        sourceId,
        "image",
        imageConditions(variant),
      ),
    );
  const durationConditions = videoConditions(value.video_duration_pricing ?? []);
  for (const variant of value.video_duration_pricing ?? [])
    rates.push(
      publishedRate("video_generation", variant.cost_per_second, "second", sourceId, "second", {
        ...durationConditions(variant),
      }),
    );
  rates.push(...videoTokenRates(value.video_token_pricing, sourceId));
  rates.push(...videoInputRates(item.video_capabilities?.pricing, sourceId));
  if (value.speech_input_character_cost !== undefined)
    rates.push(
      publishedRate(
        "input_text",
        value.speech_input_character_cost,
        "character",
        sourceId,
        "character",
      ),
    );
  if (value.speech_output_cost_per_second !== undefined)
    rates.push(
      publishedRate(
        "output_audio",
        value.speech_output_cost_per_second,
        "second",
        sourceId,
        "second",
      ),
    );
  if (value.transcription_duration_cost_per_second !== undefined)
    rates.push(
      publishedRate(
        "input_audio",
        value.transcription_duration_cost_per_second,
        "second",
        sourceId,
        "second",
      ),
    );
  if (value.realtime_client_message_cost !== undefined)
    rates.push(
      publishedRate(
        "realtime_client_message",
        value.realtime_client_message_cost,
        "request",
        sourceId,
        "message",
      ),
    );
  if (value.realtime_session_duration_cost_per_second !== undefined)
    rates.push(
      publishedRate(
        "realtime_session_duration",
        value.realtime_session_duration_cost_per_second,
        "second",
        sourceId,
        "second",
      ),
    );
  if (value.web_search !== undefined)
    rates.push(
      publishedRate("web_search", value.web_search, "thousand_requests", sourceId, "1K requests", {
        operation: "web_search",
      }),
    );
  if (value.maps_search !== undefined)
    rates.push(
      publishedRate(
        "maps_search",
        value.maps_search,
        "thousand_requests",
        sourceId,
        "1K requests",
        {
          operation: "maps_search",
        },
      ),
    );
  return rates;
}

function model(
  item: Item,
  input: Input,
  endpointValues: readonly Endpoint[],
  page: ModelPageDocument | undefined,
  pageDetails: ModelPagePricingDetail | undefined,
  fastSlug = false,
  videoInputs?: z.infer<typeof videoInputPricingSchema>,
  contracts: VercelPricingContracts = {},
): ProviderModel {
  const creator = item.id.split("/")[0];
  if (creator !== item.owned_by) throw new Error(`Vercel owner mismatch for ${item.id}`);
  const modelModalities = modalities(item);
  const tags = item.tags ?? [];
  const parameters = item.supported_parameters;
  const reasoning =
    tags.includes("reasoning") ||
    parameters?.includes("reasoning") === true ||
    (item.reasoning_options?.length ?? 0) > 0
      ? true
      : supports(parameters, "reasoning");
  const deliveryTags: [DeliveryMode, string | undefined][] = [
    [
      "streaming",
      item.type === "speech" && tags.includes("websocket-speech") ? "websocket-speech" : undefined,
    ],
    [
      "realtime",
      tags.find((tag) => tag === "websocket-realtime" || tag === "websocket-transcription"),
    ],
  ];
  const deliveryEvidence = deliveryTags.flatMap<DeliveryModeEvidence>(([mode, tag]) =>
    tag === undefined
      ? []
      : [
          {
            mode,
            source_ref: input.source.id,
            namespace: "vercel.tag",
            raw_value: tag,
            kind: "capability",
          },
        ],
  );
  const pagePricing =
    page === undefined || !("provider" in page)
      ? { rates: [], raw: [], free: false }
      : modelPageRates(item, page, pageDetails, input.source.id);
  const evaluationRate = pagePricing.rates.find(({ meter }) => meter === "evaluation");
  const pageCoversRequest = (endpoint: Endpoint, amount: string | undefined) =>
    evaluationRate !== undefined &&
    endpoint.provider_name === evaluationRate.conditions.route_provider &&
    amount !== undefined &&
    decimalsEqual(evaluationRate.price, multiplyDecimal(amount, "1000"));
  const catalogPricing =
    item.pricing.varies_by_provider === true
      ? { rates: [], raw: [] }
      : peakPricingFacts(
          pricing(item, input.source.id, fastSlug),
          item.pricing.peak_pricing,
          contracts,
        );
  const catalogRates = [...catalogPricing.rates, ...videoInputRates(videoInputs, input.source.id)];
  const [soleEndpoint] = endpointValues;
  const catalogRequestCovered =
    endpointValues.length === 1 &&
    soleEndpoint !== undefined &&
    pageCoversRequest(soleEndpoint, item.pricing.request);
  const catalogRequestRaw =
    item.pricing.varies_by_provider === true || catalogRequestCovered
      ? []
      : catalogRawPrices(item, input.source.id);
  const catalogRawFacts = [...catalogPricing.raw, ...catalogRequestRaw];
  const routeRateGroups = endpointValues.map((endpoint) => {
    const facts = peakPricingFacts(
      endpointRates(item, endpoint, input.source.id, fastSlug),
      endpoint.pricing.peak_pricing,
      contracts,
    );
    const searchRates = endpointXSearchPrices(item, endpoint, input.source.id, contracts, page);
    return {
      endpoint,
      ...facts,
      rates: [...facts.rates, ...searchRates],
      raw: [
        ...facts.raw,
        ...endpointRawPrices(endpoint, input.source.id).filter(
          (raw) =>
            !(raw.raw.meter === "request" && pageCoversRequest(endpoint, raw.raw.amount)) &&
            !searchRates.some(
              (rate) =>
                rate.conditions.operation === raw.raw.meter &&
                raw.raw.amount !== undefined &&
                decimal.safeParse(raw.raw.amount).success &&
                decimalsEqual(rate.price, multiplyDecimal(raw.raw.amount, "1000")),
            ),
        ),
      ],
    };
  });
  const routeRates = routeRateGroups.flatMap(({ rates: values }) => values);
  const catalogFree = tags.includes("free") && item.pricing.varies_by_provider !== true;
  const explicitlyFree = catalogFree || pagePricing.free;
  input.onPricingReconciliation?.(
    item.pricing.varies_by_provider === true
      ? { disposition: "normalized", reason_code: "catalog_route_prices", sample: item.id }
      : catalogRawFacts.length > 0
        ? {
            disposition: "raw",
            reason_code: catalogRawFacts.some((fact) => fact.reason === "unknown_unit")
              ? "pricing_unit_unsupported"
              : "pricing_policy_unavailable",
            repair_subject: [
              item.id,
              ...[...new Set(catalogRawFacts.map((f) => f.term_key))].sort(),
            ],
            sample: item.id,
          }
        : catalogRates.length === 0
          ? {
              disposition: catalogFree ? "explicit_non_numeric" : "unbound",
              reason_code: catalogFree ? "catalog_price_free" : "catalog_price_empty",
              sample: item.id,
            }
          : { disposition: "normalized", reason_code: "catalog_price_object", sample: item.id },
  );
  for (const { endpoint, rates: endpointPriceFacts, raw } of routeRateGroups) {
    if (endpointPriceFacts.length > 0 || raw.length === 0)
      input.onPricingReconciliation?.({
        disposition: endpointPriceFacts.length > 0 ? "normalized" : "unbound",
        reason_code: endpointPriceFacts.length > 0 ? "route_price_object" : "route_price_unbound",
        sample: `${item.id}:${endpoint.provider_name}`,
      });
    for (const fact of raw)
      input.onPricingReconciliation?.({
        disposition: "raw",
        reason_code:
          fact.reason === "unknown_unit"
            ? "pricing_unit_unsupported"
            : "pricing_policy_unavailable",
        repair_subject: [item.id, endpoint.provider_name, fact.term_key],
        sample: `${item.id}:${endpoint.provider_name}:${fact.raw.meter}`,
      });
  }
  for (const _rate of pagePricing.rates)
    input.onPricingReconciliation?.({
      disposition: "normalized",
      reason_code: "model_page_price",
      sample: item.id,
    });
  const unknownPageUnits = [];
  for (const fact of pagePricing.raw) {
    if (fact.reason === "unknown_unit")
      unknownPageUnits.push(`/model_pages/${item.id.replaceAll("/", "~1")}/${fact.term_key}`);
    input.onPricingReconciliation?.({
      disposition: "raw",
      reason_code:
        fact.reason === "unknown_unit"
          ? "model_page_unknown_unit"
          : item.type === "video" || item.type === "image"
            ? "public_price_shape_unsupported"
            : "model_page_ambiguous_variants",
      repair_subject: [item.id, fact.term_key],
      sample: item.id,
    });
  }
  if (unknownPageUnits.length > 0)
    input.onContractFinding?.(contractExtensionEvidence(unknownPageUnits));
  if (pagePricing.free)
    input.onPricingReconciliation?.({
      disposition: "explicit_non_numeric",
      reason_code: "model_page_free",
      sample: item.id,
    });
  const rates = uniqueRates([
    ...mergedRates(
      catalogRates,
      routeRates,
      routeRateGroups.map(({ endpoint }) => endpoint.provider_name),
    ),
    ...pagePricing.rates,
  ]);
  if (
    endpointValues.length === 1 &&
    item.type === "video" &&
    !qualifyVideoInputs(rates, videoInputs?.variants)
  )
    input.onPricingReconciliation?.({
      disposition: "unresolved",
      reason_code: "public_price_shape_unsupported",
      repair_subject: [item.id, "video_inputs"],
      sample: item.id,
    });
  const deprecatedAt = date(item.deprecated_at, true);
  const deprecated = deprecatedAt !== undefined && deprecatedAt <= input.observedAt.slice(0, 10);
  const preview = /(?:^|[\s/_-])preview(?:$|[\s/_-])/i.test(`${item.id} ${item.name}`);
  return {
    ...baseModel({
      providerId: input.provider.id,
      id: item.id,
      name: item.name,
      sourceId: input.source.id,
      observedAt: input.observedAt,
    }),
    description: item.description || undefined,
    tasks: tasks(item, modelModalities),
    delivery_modes:
      deliveryEvidence.length === 0 ? undefined : deliveryEvidence.map(({ mode }) => mode),
    delivery_mode_evidence: deliveryEvidence.length === 0 ? undefined : deliveryEvidence,
    raw_type: item.type,
    routes: endpointValues.length === 0 ? undefined : routes(item, endpointValues, input.source.id),
    modalities: modelModalities,
    capabilities: {
      ...unknownCapabilities(),
      reasoning,
      tool_call:
        tags.includes("tool-use") || parameters?.includes("tools") === true
          ? true
          : supports(parameters, "tools"),
      prompt_cache:
        tags.includes("implicit-caching") ||
        tags.includes("explicit-caching") ||
        endpointValues.some(({ supports_implicit_caching: caching }) => caching) ||
        rates.some((rate) => rate.meter === "cache_read_text" || rate.meter === "cache_write_text")
          ? true
          : "unknown",
      effort_control:
        item.reasoning_options?.some((option) => option.type === "effort") === true
          ? true
          : item.reasoning_options !== undefined || reasoning === false
            ? false
            : "unknown",
      structured_output:
        tags.includes("structured-output") ||
        parameters?.includes("response_format") === true ||
        parameters?.includes("structured_outputs") === true
          ? true
          : parameters === undefined
            ? "unknown"
            : false,
    },
    limits: {
      context_tokens: positive(item.context_window),
      max_output_tokens:
        item.type === "language" || item.type === "realtime"
          ? positive(item.max_tokens)
          : undefined,
    },
    release_date: date(item.released),
    deprecated_at: deprecatedAt,
    status: deprecated ? "deprecated" : "active",
    release_stage: preview ? "preview" : "unknown",
    availability: item.regions?.map((region) => ({
      region,
      deployment_type: "regional_inference",
    })),
    pricing_state: rates.length > 0 ? "numeric" : explicitlyFree ? "free" : "unknown",
    price_facts: rates,
    raw_price_facts: [
      ...catalogRawFacts,
      ...routeRateGroups.flatMap(({ raw }) => raw),
      ...pagePricing.raw,
      ...transcriptionOptionPrices(item.pricing.transcription_option_pricing, item.id, input),
      ...endpointValues.flatMap(({ pricing, provider_name }) =>
        transcriptionOptionPrices(
          pricing.transcription_option_pricing,
          item.id,
          input,
          provider_name,
        ),
      ),
    ],
  };
}

function videoInputRates(
  prices: z.infer<typeof videoInputPricingSchema> | undefined,
  sourceId: string,
): SourcePriceFact[] {
  const rates: SourcePriceFact[] = [];
  if (prices?.image_input_cost_per_image_usd !== undefined)
    rates.push(
      publishedRate(
        "input_image",
        prices.image_input_cost_per_image_usd,
        "image",
        sourceId,
        "image_input_cost_per_image_usd",
      ),
    );
  if (prices?.video_input_cost_per_second_usd !== undefined)
    rates.push(
      publishedRate(
        "input_video",
        prices.video_input_cost_per_second_usd,
        "second",
        sourceId,
        "video_input_cost_per_second_usd",
      ),
    );
  return rates;
}

function isFastSlug(
  item: Item,
  byId: ReadonlyMap<string, Item>,
  endpoints: readonly Endpoint[],
): boolean {
  if (!item.id.endsWith("-fast") || !item.tags?.includes("fast")) return false;
  const base = byId.get(item.id.slice(0, -5));
  if (base === undefined || !base.tags?.includes("fast")) return false;
  const matches = (left: TokenPrice, right: TokenPrice) => {
    const keys = ["input", "output", "input_cache_read", "input_cache_write"] as const;
    return (
      keys.some((key) => right[key] !== undefined) &&
      keys.every((key) => {
        const value = right[key];
        const expected = left[key];
        return value === undefined || (expected !== undefined && decimalsEqual(value, expected));
      })
    );
  };
  // Some fast-slug endpoint documents describe the underlying standard route. Only
  // separate those prices after matching the independently listed base model.
  return endpoints.every(
    (endpoint) =>
      matches(base.pricing, endpointTokenPrice(endpoint.pricing)) &&
      (endpoint.inference_regions ?? []).every((region) => {
        if (region.pricing === undefined) return true;
        const prices = base.pricing.regional?.[region.provider_region ?? region.geo_region];
        return prices !== undefined && matches(prices, endpointTokenPrice(region.pricing));
      }),
  );
}

export function parseVercelCatalog(input: Input): SourceParseResult {
  if (input.source.extractor.kind !== "vercel-catalog")
    throw new Error("Vercel catalog used the wrong extractor");
  const value: unknown = JSON.parse(input.body);
  const bundled = bundleSchema.safeParse(value);
  if (input.source.transport?.kind === "vercel-models" && !bundled.success)
    throw new Error("Vercel models transport omitted its source bundle");
  const discovered =
    bundled.success && input.source.transport?.kind === "vercel-models"
      ? recognizeVercelDiscovery(bundled.data.index.body, input.source.extractor).data
      : undefined;
  const rows =
    discovered ??
    vercelListSchema
      .parse(bundled.success ? JSON.parse(bundled.data.index.body) : value)
      .data.map(withVercelIndexPricing);
  if (discovered === undefined)
    assertItemCount(
      "Vercel model catalog",
      rows.length,
      input.source.extractor.minModels,
      input.source.extractor.maxModels,
      ["data"],
    );
  const parsed = recognizeItems({
    label: "Vercel model",
    items: rows,
    schema: indexItemSchema,
    modelId: "id",
    rootKeys: Object.keys(itemSchema.shape),
    skipInvalidItems: true,
    ...(input.onContractFinding === undefined ? {} : { onFinding: input.onContractFinding }),
  });
  reportPricingExtensions(rows, pricingKeys, input);
  const byId = new Map(parsed.map((item) => [item.id, item]));
  if (!bundled.success) {
    const models = parsed.map((item) =>
      model(item, input, [], undefined, undefined, isFastSlug(item, byId, [])),
    );
    return {
      models,
      inference_prices: inferencePrices(models, input, new Set(), byId),
    };
  }
  if (bundled.data.index.url !== input.source.url)
    throw new Error("Vercel bundle index URL changed");
  const slugOwners = new Map<string, string | null>();
  for (const row of rows) {
    const identity = modelIdentitySchema.safeParse(row);
    if (!identity.success) continue;
    const { id } = identity.data;
    const slug = id.split("/")[1];
    if (slug !== undefined) {
      const owner = slugOwners.get(slug);
      slugOwners.set(slug, owner === undefined || owner === id ? id : null);
    }
  }
  const endpoints = new Map<string, Endpoint[]>();
  const videoInputs = new Map<string, z.infer<typeof videoInputPricingSchema>>();
  const pages = new Map<string, ModelPageDocument>();
  const pagePricingDetails = new Map<string, ModelPagePricingDetail>();
  const conflictingDetails = new Set<string>();
  const documentation = new Map<string, string>();
  const contracts: VercelPricingContracts = {};
  for (const document of bundled.data.documents) {
    const url = new URL(document.url);
    const endpointMatch = url.pathname.match(/^\/v1\/models\/([^/]+\/[^/]+)\/endpoints$/);
    if (url.hostname === "ai-gateway.vercel.sh" && endpointMatch?.[1] !== undefined) {
      const id = endpointMatch[1];
      const item = byId.get(id);
      if (item === undefined || endpoints.has(id)) continue;
      const endpointValue: unknown = JSON.parse(document.body);
      reportEndpointPricingExtensions(endpointValue, input);
      // Auto's member routes are not tariffs or release evidence for the router itself.
      if (
        isVercelAutoRouter(item) &&
        autoMemberEndpointDocumentSchema.safeParse(endpointValue).success
      )
        continue;
      const parsedDocument = endpointDocumentSchema.safeParse(endpointValue);
      if (!parsedDocument.success) {
        input.onContractFinding?.(
          zodContractEvidence(
            [
              {
                error: parsedDocument.error,
                input: endpointValue,
                itemIndex: 0,
                modelId: id,
              },
            ],
            1,
            "accept_with_signal",
          ),
        );
        continue;
      }
      const endpointDocument = parsedDocument.data;
      assertSourceConstraint(
        `Vercel endpoint identity disagreed for ${id}`,
        endpointDocument.data.id === id,
        endpointDocument.data.id,
      );
      assertSourceConstraint(
        `Vercel endpoint route ownership was duplicated for ${id}`,
        new Set(
          endpointDocument.data.endpoints.map(({ provider_name: providerName }) => providerName),
        ).size === endpointDocument.data.endpoints.length,
        endpointDocument.data.endpoints,
      );
      assertSourceConstraint(
        `Vercel endpoint route identity disagreed for ${id}`,
        endpointDocument.data.endpoints.every(
          (endpoint) =>
            endpoint.name === `${endpoint.provider_name} | ${id}` &&
            endpoint.model_name === endpointDocument.data.name,
        ),
        endpointDocument.data.endpoints,
      );
      endpoints.set(id, endpointDocument.data.endpoints);
      const capabilities = z
        .object({ pricing: videoInputPricingSchema })
        .safeParse(endpointDocument.data.capabilities);
      if (capabilities.success) videoInputs.set(id, capabilities.data.pricing);
      continue;
    }
    const pageMatch = url.pathname.match(/^\/ai-gateway\/models\/(?:([^/]+)\/)?([^/]+)$/);
    if (url.hostname === "vercel.com" && pageMatch?.[2] !== undefined) {
      const [, creator, slug] = pageMatch;
      const id = creator === undefined ? slugOwners.get(slug) : `${creator}/${slug}`;
      const item = id == null ? undefined : byId.get(id);
      if (item === undefined || pages.has(item.id)) continue;
      const page = modelPageDocumentSchema.safeParse(JSON.parse(document.body));
      if (
        page.success &&
        page.data.title === item.name &&
        (!("headers" in page.data) || page.data.headers.includes("Provider"))
      ) {
        pages.set(item.id, page.data);
      } else {
        input.onContractFinding?.(
          contractExtensionEvidence([`/model_pages/${item.id.replaceAll("/", "~1")}`]),
        );
      }
      continue;
    }
    if (
      url.hostname === "vercel.com" &&
      /^\/vc-ap-vercel-marketing\/_next\/static\/immutable\/chunks\/[A-Za-z0-9_-]+\.js$/u.test(
        url.pathname,
      )
    ) {
      const registry = modelPagePricingRegistrySchema.safeParse(JSON.parse(document.body));
      if (!registry.success) continue;
      Object.assign(contracts, registry.data.contracts);
      for (const [slug, details] of Object.entries(registry.data.models)) {
        const id = slugOwners.get(slug);
        if (id == null || !byId.has(id) || conflictingDetails.has(id)) continue;
        const previous = pagePricingDetails.get(id);
        if (previous !== undefined && canonicalJson(previous) !== canonicalJson(details)) {
          pagePricingDetails.delete(id);
          conflictingDetails.add(id);
          input.onContractFinding?.(
            contractExtensionEvidence([`/model_page_pricing/${id.replaceAll("/", "~1")}`]),
          );
        } else {
          pagePricingDetails.set(id, details);
        }
      }
      continue;
    }
    if (
      url.hostname === "vercel.com" &&
      (url.pathname.endsWith(".md") ||
        url.pathname === "/ai-gateway/models" ||
        url.pathname === "/crawled-sitemap.xml")
    ) {
      if (!documentation.has(url.pathname)) documentation.set(url.pathname, document.body);
      continue;
    }
  }
  const result = parsed.map((item) =>
    model(
      item,
      input,
      endpoints.get(item.id) ?? [],
      pages.get(item.id),
      pagePricingDetails.get(item.id),
      isFastSlug(item, byId, endpoints.get(item.id) ?? []),
      videoInputs.get(item.id),
      contracts,
    ),
  );
  const batchIds = applyBatchPrices(result, byId, documentation, input.source.id);
  const commercialFacts = vercelCommercialFacts({
    documents: documentation,
    sourceId: input.source.id,
    ...(input.onPricingReconciliation === undefined
      ? {}
      : { onPricingReconciliation: input.onPricingReconciliation }),
  });
  const pricingInputs = extractVercelPricingInputs(
    documentation,
    input.source.id,
    input.onContractFinding,
    input.onPricingReconciliation,
  );
  return {
    models: result,
    commercial_facts: commercialFacts,
    pricing_inputs: pricingInputs,
    inference_prices: inferencePrices(result, input, batchIds, byId),
  };
}

function inferencePrices(
  models: readonly ProviderModel[],
  input: Input,
  batchIds: ReadonlySet<string>,
  items: ReadonlyMap<string, Item>,
) {
  return models
    .filter(
      ({ model_id }) =>
        (!model_id.endsWith("-batch") || batchIds.has(model_id)) &&
        (!items.has(`${model_id}-batch`) || batchIds.has(`${model_id}-batch`)),
    )
    .map((model) => ({
      model_id: model.model_id,
      model_ref: model.uid,
      source_ref: input.source.id,
      offer_key: "usage",
      fixed_selectors: batchIds.has(model.model_id)
        ? [
            {
              kind: "categorical" as const,
              dimension: { namespace: "kmodels" as const, value: "operation" as const },
              value: { namespace: "provider" as const, provider_id: "vercel", value: "batch" },
            },
            {
              kind: "categorical" as const,
              dimension: { namespace: "kmodels" as const, value: "route_provider" as const },
              value: {
                namespace: "provider" as const,
                provider_id: "vercel",
                value: model.model_id.split("/")[0] ?? "",
              },
            },
          ]
        : [],
      evidence: [
        {
          source_ref: input.source.id,
          locator: { kind: "provider_key" as const, value: model.model_id },
        },
      ],
    }));
}

function applyBatchPrices(
  models: ProviderModel[],
  items: ReadonlyMap<string, Item>,
  documents: ReadonlyMap<string, string>,
  sourceId: string,
): Set<string> {
  const body = documents.get("/docs/ai-gateway/models-and-providers/batch-processing.md") ?? "";
  const prose = body.replace(/\s+/g, " ");
  const batchIds = new Set<string>();
  if (
    !prose.includes("Each batch-capable model has a `<model>-batch` entry") ||
    !prose.includes("You can pass a `-batch` ID anywhere a batch takes a model") ||
    !prose.includes("AI Gateway treats it as the base model") ||
    !prose.includes("Synchronous requests don't accept `-batch` IDs") ||
    !prose.includes("Batches run on the model provider's own batch API")
  )
    return batchIds;
  const byId = new Map(models.map((model) => [model.model_id, model]));
  for (const batch of models.filter((model) => model.model_id.endsWith("-batch"))) {
    const baseId = batch.model_id.slice(0, -6);
    const base = byId.get(baseId);
    const item = items.get(baseId);
    if (
      !base ||
      !item ||
      item.type !== "language" ||
      items.get(batch.model_id)?.owned_by !== item.owned_by
    )
      continue;
    const regions = Object.keys(item.pricing.regional ?? {});
    const batchConditions = {
      operation: "batch",
      route_provider: item.owned_by,
      ...(item.owned_by === "anthropic" ? { region: "default" } : {}),
    };
    const batchRates = batch.price_facts.map((rate) => ({
      ...rate,
      source_locator: {
        kind: "provider_key" as const,
        value: JSON.stringify([batch.model_id, "pricing", rate.meter, rate.conditions]),
      },
      conditions: {
        ...rate.conditions,
        ...batchConditions,
        service_tier:
          rate.conditions.service_tier === "standard" ? undefined : rate.conditions.service_tier,
        region: rate.conditions.region ?? batchConditions.region,
      },
    }));
    if (
      item.owned_by === "anthropic" &&
      prose.includes(
        "Anthropic, Google, and OpenAI batches cost 50% of the model's standard token prices",
      ) &&
      prose.includes("price adjustments apply to regional batches")
    ) {
      for (const rate of peakPricingFacts(pricing(item, sourceId), item.pricing.peak_pricing)
        .rates) {
        if (
          !rate.conditions.region ||
          !regions.includes(rate.conditions.region) ||
          (rate.conditions.route_provider !== undefined &&
            rate.conditions.route_provider !== item.owned_by) ||
          (rate.conditions.speed !== undefined && rate.conditions.speed !== "standard") ||
          rate.conditions.service_tier !== "standard" ||
          rate.unit !== "million_tokens"
        )
          continue;
        batchRates.push({
          ...rate,
          price: multiplyDecimal(rate.price, "0.5"),
          derived: true,
          derivation:
            "Published regional standard token rate × documented Anthropic Batch factor 0.5",
          source_locator: {
            kind: "provider_key" as const,
            value: JSON.stringify([baseId, "pricing.regional", rate.conditions.region, rate.meter]),
          },
          conditions: {
            ...rate.conditions,
            ...batchConditions,
            region: rate.conditions.region,
            service_tier: undefined,
            speed: undefined,
          },
        });
      }
    }
    base.price_facts = [
      ...base.price_facts.map((rate) => ({
        ...rate,
        conditions: { ...rate.conditions, operation: rate.conditions.operation ?? "sync" },
      })),
      ...batchRates,
    ];
    batch.price_facts = batchRates;
    batch.raw_price_facts = batch.raw_price_facts.map((rate) => ({
      ...rate,
      conditions: { ...rate.conditions, ...batchConditions },
    }));
    base.raw_price_facts = [
      ...base.raw_price_facts.map((rate) => ({
        ...rate,
        conditions: { ...rate.conditions, operation: rate.conditions.operation ?? "sync" },
      })),
      ...batch.raw_price_facts,
    ];
    batchIds.add(batch.model_id);
  }
  return batchIds;
}

function reportPricingExtensions(
  items: readonly unknown[],
  known: ReadonlySet<string>,
  input: Input,
): void {
  const paths = new Set<string>();
  for (const item of items) {
    if (item === null || typeof item !== "object") continue;
    const pricing: unknown = Reflect.get(item, "pricing");
    if (pricing === null || typeof pricing !== "object" || Array.isArray(pricing)) continue;
    for (const key of Object.keys(pricing)) if (!known.has(key)) paths.add(`/pricing/${key}`);
  }
  if (paths.size > 0) input.onContractFinding?.(contractExtensionEvidence([...paths]));
}

function reportEndpointPricingExtensions(value: unknown, input: Input): void {
  if (value === null || typeof value !== "object") return;
  const data: unknown = Reflect.get(value, "data");
  if (data === null || typeof data !== "object") return;
  const endpoints: unknown = Reflect.get(data, "endpoints");
  if (!Array.isArray(endpoints)) return;
  const paths = new Set<string>();
  for (const endpoint of endpoints) {
    if (endpoint === null || typeof endpoint !== "object") continue;
    const pricing: unknown = Reflect.get(endpoint, "pricing");
    if (pricing === null || typeof pricing !== "object" || Array.isArray(pricing)) continue;
    for (const key of Object.keys(pricing))
      if (!endpointPricingKeys.has(key)) paths.add(`/endpoints/pricing/${key}`);
  }
  if (paths.size > 0) input.onContractFinding?.(contractExtensionEvidence([...paths]));
}
