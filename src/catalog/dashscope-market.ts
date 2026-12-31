import { z } from "zod";
import { modelIdSchema } from "./identity.ts";
import { recognizeValue } from "./source-contract.ts";
import { baseModel } from "./model.ts";
import type { SourceParseInput } from "./source-parse.ts";
import type {
  ParsedProviderModel,
  SourceCommercialPricingFact,
  SourcePriceFact,
  SourceRawPricingFact,
} from "./pricing-source.ts";
import { publishedRate, scaleDecimal } from "./pricing.ts";

const marketApi = "zeldaHttp.dashscopeModel./zelda/api/v1/modelCenter/listFoundationModels";

export const dashscopeMarketRegions = [
  {
    id: "cn-beijing",
    label: "China (Beijing)",
    host: "bailian-cs.console.alibabacloud.com",
    consoleSite: "BAILIAN_ALIBABACLOUD",
    // This legacy routing bucket spans models with different physical deployment scopes.
    scopes: [{ id: "asia-pacific-china" }],
  },
  {
    id: "ap-southeast-1",
    label: "Singapore",
    host: "bailian-singapore-cs.alibabacloud.com",
    consoleSite: "MODELSTUDIO_ALBABACLOUD",
    scopes: [{ id: "international", label: "International" }],
  },
  {
    id: "eu-central-1",
    label: "Germany (Frankfurt)",
    host: "modelstudio-eu-central-1-cs.data.alibabacloud.com",
    consoleSite: "EU_CENTRAL_1_ALIBABACLOUD",
    scopes: [
      { id: "global", label: "Global" },
      { id: "european-union", label: "EU" },
    ],
  },
  {
    id: "ap-northeast-1",
    label: "Japan (Tokyo)",
    host: "modelstudio-ap-northeast-1-cs.data.alibabacloud.com",
    consoleSite: "AP_NORTHEAST_1_ALIBABACLOUD",
    scopes: [
      { id: "global", label: "Global" },
      { id: "japan", label: "Japan" },
    ],
  },
  {
    id: "cn-hongkong",
    label: "Hong Kong (China)",
    host: "modelstudio-cn-hk-cs.data.alibabacloud.com",
    consoleSite: "CN_HONGKONG_ALIBABACLOUD",
    scopes: [
      { id: "global", label: "Global" },
      { id: "cn-hongkong", label: "Hong Kong (China)" },
    ],
  },
  {
    id: "us-east-1",
    label: "US (Virginia)",
    host: "modelstudio-us-va-cs.data.alibabacloud.com",
    consoleSite: "US_EAST_1_ALIBABACLOUD",
    scopes: [
      { id: "global", label: "Global" },
      { id: "united-states", label: "US" },
    ],
  },
] as const;

export type DashscopeMarketRegion = (typeof dashscopeMarketRegions)[number];
export type DashscopeMarketScope = DashscopeMarketRegion["scopes"][number];

const marketPageSchema = z.object({
  code: z.literal("200"),
  httpStatusCode: z.literal("200"),
  successResponse: z.literal(true),
  data: z.object({
    success: z.literal(true),
    httpStatus: z.literal(200),
    DataV2: z.object({
      ret: z.tuple([z.literal("SUCCESS::接口调用成功")]),
      data: z.object({
        codeEnum: z.literal("SUCCESS"),
        code: z.literal("200"),
        data: z.object({
          total: z.number().int().nonnegative(),
          pageNo: z.number().int().positive(),
          pageSize: z.number().int().positive(),
          list: z.array(z.unknown()),
        }),
      }),
    }),
  }),
});

const marketIdentitySchema = z.object({
  model: modelIdSchema,
  scope: z.enum(["PUBLIC", "APPLY"]),
  serviceSites: z.array(z.string().min(1)),
});

export function dashscopeMarketPage(value: unknown) {
  return recognizeValue("DashScope public model market", marketPageSchema, value).data.DataV2.data
    .data;
}

export function dashscopeMarketIdentity(value: unknown) {
  return recognizeValue("DashScope public market model", marketIdentitySchema, value);
}

export function dashscopeMarketRequest(
  region: DashscopeMarketRegion,
  scope: DashscopeMarketScope,
  pageNo: number,
  pageSize: number,
) {
  const url = new URL(`https://${region.host}/data/api.json`);
  url.search = new URLSearchParams({
    action: "IntlBroadScopeAspnGateway",
    product: "sfm_bailian",
    api: marketApi,
    _v: "",
  }).toString();
  return {
    url,
    form: [
      {
        name: "params",
        value: JSON.stringify({
          Api: marketApi,
          V: "1.0",
          Data: {
            input: {
              pageNo,
              pageSize,
              group: false,
              queryGroupByModel: false,
              supports: { inference: true },
              queryPrice: true,
              ignoreWorkspaceServiceSite: true,
              serviceSite: scope.id,
            },
            cornerstoneParam: {
              feURL: `https://modelstudio.console.alibabacloud.com/${region.id}/model/market`,
              protocol: "V2",
              console: "ONE_CONSOLE",
              productCode: "p_efm",
              switchUserType: 3,
              domain: "modelstudio.console.alibabacloud.com",
              consoleSite: region.consoleSite,
              xsp_lang: "en-US",
            },
          },
        }),
      },
      { name: "region", value: region.id },
    ],
  };
}

export const dashscopeMarketBundleSchema = z.object({
  market: z
    .array(
      z.object({
        region: z.string().min(1),
        scope: z.string().min(1),
        models: z.array(z.unknown()),
      }),
    )
    .optional(),
});

const marketPriceSchema = z.object({
  type: z.string().min(1),
  priceName: z.string().min(1),
  price: z.string().regex(/^(?:0|[1-9]\d*)(?:\.\d+)?$/),
  priceUnit: z.string().min(1),
  timeBand: z.string().optional(),
  discount: z.number().min(0).max(1).optional(),
});
const marketModelSchema = marketIdentitySchema.extend({
  supports: z.object({ inference: z.literal(true) }),
  prices: z.array(z.unknown()).optional(),
  multiPrices: z
    .array(
      z.object({
        rangeStart: z.number().nonnegative(),
        rangeEnd: z.number().positive(),
        rangeName: z.string().min(1),
        prices: z.array(z.unknown()),
      }),
    )
    .optional(),
  builtInToolMultiPrices: z
    .array(
      z.object({
        type: z.string().min(1),
        name: z.string().min(1),
        supportedApi: z.string().min(1),
        prices: z.array(
          z.object({
            price: z.string().min(1),
            priceUnit: z.string(),
            currency: z.string().min(1),
          }),
        ),
      }),
    )
    .optional(),
});

function tierConditions(label: string): SourcePriceFact["conditions"] {
  const match = label.match(/^(?:(\d+(?:\.\d+)?)([km])<)?Input<=(\d+(?:\.\d+)?)([km])$/i);
  if (match === null) return { context_tier: label };
  const tokens = (amount: string | undefined, suffix: string | undefined) =>
    Number(amount ?? 0) * (suffix?.toLowerCase() === "m" ? 1_000_000 : 1000);
  // The published billing labels and pricing guide use decimal K, unlike the console's UI bounds.
  return {
    context_min_tokens: match[1] === undefined ? 0 : tokens(match[1], match[2]) + 1,
    context_max_tokens: tokens(match[3], match[4]),
  };
}

function tokenMeter(type: string, id: string): SourcePriceFact["meter"] | undefined {
  if (type === "input_token") return "input_text";
  if (type === "output_token") return "output_text";
  if (type === "embedding_token") return /rerank/.test(id) ? "input_text" : "embedding";
  return undefined;
}

const cacheCreationTtls = new Map([
  ["input_token_cache_creation_5m", 300],
  ["input_token_cache_creation_1h", 3600],
]);

function marketMeters(
  type: string,
  id: string,
):
  | {
      meters: SourcePriceFact["meter"][];
      unit: SourcePriceFact["unit"];
      conditions?: SourcePriceFact["conditions"];
    }
  | undefined {
  const token = tokenMeter(type, id);
  if (token !== undefined) return { meters: [token], unit: "million_tokens" };
  if (type === "input_token_cache" || type === "input_token_cache_read")
    return {
      meters: ["cache_read_text"],
      unit: "million_tokens",
      conditions: { cache_mode: type === "input_token_cache" ? "implicit" : "explicit" },
    };
  const ttl = cacheCreationTtls.get(type);
  if (ttl !== undefined)
    return {
      meters: ["cache_write_text"],
      unit: "million_tokens",
      conditions: { cache_mode: "explicit", cache_ttl_seconds: ttl },
    };
  const textInput = ["text_input_token", "audio_text_input_token", "tts_input_token"];
  const textOutput = [
    "omni_text_output_token",
    "omni_no_audio_output_token",
    "audio_text_output_token",
    "asr_output_token",
    "translate_multi_text_output_token",
  ];
  const audioInput = [
    "omni_audio_input_token",
    "audio_input_token",
    "asr_input_token",
    "translate_audio_input_token",
  ];
  const audioOutput = ["tts_output_token", "translate_multi_output_token"];
  if (textInput.includes(type)) return { meters: ["input_text"], unit: "million_tokens" };
  if (textOutput.includes(type)) return { meters: ["output_text"], unit: "million_tokens" };
  if (audioInput.includes(type)) return { meters: ["input_audio"], unit: "million_tokens" };
  if (audioOutput.includes(type)) return { meters: ["output_audio"], unit: "million_tokens" };
  if (type === "omni_no_audio_input_token")
    return { meters: ["input_text", "input_image", "input_video"], unit: "million_tokens" };
  if (type === "vision_input_token")
    return { meters: ["input_image", "input_video"], unit: "million_tokens" };
  if (type === "translate_vision_input_token")
    return { meters: ["input_image"], unit: "million_tokens" };
  if (type === "embedding_image_token")
    return { meters: ["embedding"], unit: "million_tokens", conditions: { modality: "image" } };
  if (type === "purein_text_output_token" || type === "multiin_text_output_token")
    return {
      meters: ["output_text"],
      unit: "million_tokens",
      conditions: { modality: type.startsWith("purein") ? "text" : "multimodal" },
    };
  if (type === "content_duration" && id !== "qwen-audio-3.1-live")
    return { meters: ["input_audio"], unit: "second" };
  if (type === "image_number") return { meters: ["image_generation"], unit: "image" };
  if (type === "image_standard" || type === "image_thinking")
    return {
      meters: ["image_generation"],
      unit: "image",
      conditions: { operation: type === "image_standard" ? "non_thinking_mode" : "thinking_mode" },
    };
  const image = type.match(/^(qima_input_|qima_output_|image_type_)([124]k)$/);
  if (image !== null)
    return {
      meters: [image[1] === "qima_input_" ? "input_image" : "image_generation"],
      unit: "image",
      conditions: { resolution: image[2]?.toUpperCase() },
    };
  const video = type.match(/^(?:video_ratio_(\d+p)|(\d+P)_no_audio)$/);
  if (video !== null)
    return {
      meters: ["video_generation"],
      unit: "second",
      conditions: {
        resolution: (video[1] ?? video[2])?.toUpperCase(),
        ...(video[2] === undefined ? {} : { audio: false }),
      },
    };
  if (type === "video_ratio" || type === "video_ratio_pro")
    return {
      meters: ["video_generation"],
      unit: "second",
      conditions: { quality: type === "video_ratio" ? "std" : "pro" },
    };
  return undefined;
}

export function isDashscopeHappyWan(id: string): boolean {
  return id === "happywan" || id === "happywan-prime" || id === "happywan-prime-us";
}

function isMarketAudioOnlyCharge(id: string, price: z.infer<typeof marketPriceSchema>): boolean {
  if (price.priceName !== "Output: Text&Audio (Output text is not charged)") return false;
  switch (price.type) {
    case "audio_output_token":
      return /^qwen-audio-3\.[01]-realtime-(?:flash|plus)$/.test(id);
    case "omni_audio_output_token":
      return (
        /^qwen3\.5-omni-(?:flash|plus)(?:-realtime)?(?:-2026-03-15)?$/.test(id) ||
        id === "qwen3.8-omni-flash-realtime"
      );
    case "multi_output_token":
      return id === "qwen3-omni-flash" || id === "qwen3-omni-flash-realtime-2025-09-15";
    default:
      return false;
  }
}

function billedOmniAudio(price: z.infer<typeof marketPriceSchema>) {
  return (
    price.type === "omni_audio_output_token" &&
    price.priceName === "Output: Text&Audio (Text is billed at the text-output rate)" &&
    price.priceUnit === "Per 1M tokens"
  );
}

function marketHappyWan(
  id: string,
  price: z.infer<typeof marketPriceSchema>,
): ReturnType<typeof marketMeters> {
  if (!isDashscopeHappyWan(id)) return undefined;
  const match = price.type.match(/^(?:(480P|720P|1080P)|(4K)_(SDR|HDR))_(input|output)$/);
  const resolution = match?.[1] ?? match?.[2];
  const quality = match?.[3];
  const direction = match?.[4];
  if (resolution === undefined || direction === undefined) return undefined;
  if (quality !== undefined && id !== "happywan-prime" && id !== "happywan-prime-us")
    return undefined;
  const label = direction === "input" ? "Video input" : "Video generation";
  const specification = quality === undefined ? resolution : `${resolution} ${quality}`;
  if (price.priceName !== `${label}（${specification} output）`) return undefined;
  return {
    meters: [direction === "input" ? "input_video" : "video_generation"],
    unit: "second",
    conditions: { resolution, ...(quality === undefined ? {} : { quality }) },
  };
}

// The guide and console use the same model IDs and resolution limits.
export function happyOysterMode(id: string, resolution?: string) {
  if (id === "happyoyster-1.0-adventure" && resolution === "720P") return;
  if (id === "happyoyster-1.5-adventure") return "adventure";
  return id.match(/^happyoyster-1\.0-(adventure|directing|acting)$/)?.[1];
}

function marketWorldExperience(
  id: string,
  price: z.infer<typeof marketPriceSchema>,
): ReturnType<typeof marketMeters> {
  const resolution = price.priceName.match(/^World Experience \((480P|720P)\)$/)?.[1];
  const mode = happyOysterMode(id, resolution);
  if (
    (mode !== "adventure" && mode !== "directing") ||
    resolution === undefined ||
    price.type !== `HO_${mode}_${resolution}`
  )
    return undefined;
  return {
    meters: ["session_runtime"],
    unit: "second",
    conditions: { operation: "world_experience", resolution },
  };
}

function marketAudioLive(
  id: string,
  price: z.infer<typeof marketPriceSchema>,
): ReturnType<typeof marketMeters> {
  if (price.timeBand !== "standard" || price.discount !== undefined) return;
  if (
    id === "qwen-audio-3.1-live" &&
    price.type === "content_duration" &&
    price.priceName.trim() === "Audio Duration"
  )
    return { meters: ["session_runtime"], unit: "second" };
  if (id !== "qwen-audio-4-live") return;
  const session_state =
    price.type === "audio_live_active" && price.priceName === "Session Duration(Active)"
      ? "active"
      : price.type === "audio_live_standby" && price.priceName === "Session Duration(Standby)"
        ? "standby"
        : undefined;
  if (session_state !== undefined)
    return { meters: ["session_runtime"], unit: "second", conditions: { session_state } };
}

function marketVoice(
  id: string,
  price: z.infer<typeof marketPriceSchema>,
): ReturnType<typeof marketMeters> {
  const { type, priceName, timeBand } = price;
  if (price.discount !== undefined) return;
  if (
    (id === "qwen-voice-enrollment" &&
      type === "cosy_tts_number" &&
      priceName === "TTS" &&
      timeBand === "standard") ||
    (id === "voice-enrollment" &&
      type === "tts_vc_model" &&
      priceName === "Voice Enrollment And Design" &&
      timeBand === undefined)
  )
    return { meters: ["voice_enrollment"], unit: "voice" };
}

function nativeUnit(unit: string): SourcePriceFact["unit"] | undefined {
  switch (unit) {
    case "Per voice":
      return "voice";
    case "Per 1M tokens":
      return "million_tokens";
    case "Per second":
      return "second";
    case "Per image":
      return "image";
    case "Per 1K calls":
      return "thousand_requests";
    case "Per call":
      return "request";
    case "Per page":
      return "page";
    default:
      return undefined;
  }
}

function marketOmniBatchCell(
  id: string,
  price: z.infer<typeof marketPriceSchema>,
  scopeKey: string,
):
  | { api: "file" | "chat"; meterType: "omni_no_audio_input_token" | "omni_no_audio_output_token" }
  | undefined {
  const { type, priceName, priceUnit, timeBand, discount } = price;
  if (
    id !== "qwen3.8-omni-flash" ||
    scopeKey !== "cn-beijing:asia-pacific-china" ||
    priceUnit !== "Per 1M tokens" ||
    timeBand !== "standard"
  )
    return undefined;
  if (discount !== undefined) {
    if (
      type === "omni_input_token_batch_chat" &&
      priceName === "Input：Text/Image/Video（Batch Chat）"
    )
      return { api: "chat", meterType: "omni_no_audio_input_token" };
    if (type === "omni_output_token_batch_chat" && priceName === "Output: Text（Batch Chat）")
      return { api: "chat", meterType: "omni_no_audio_output_token" };
    return undefined;
  }
  // These Batch File labels specify the same meters as the older no-audio keys.
  if (type === "omni_input_token_batch" && priceName === "Input：Text/Image/Video（Batch File）")
    return { api: "file", meterType: "omni_no_audio_input_token" };
  if (type === "omni_output_token_batch" && priceName === "Output: Text（Batch File）")
    return { api: "file", meterType: "omni_no_audio_output_token" };
  return undefined;
}

// These console labels are understood, but they do not identify executable rates.
function reviewedMarketLimitation(
  id: string,
  price: z.infer<typeof marketPriceSchema>,
  scopeKey: string,
):
  | {
      reason: SourceRawPricingFact["reason"];
      code: string;
      operation?: string;
      guideMeter?: SourcePriceFact["meter"];
    }
  | undefined {
  const { type, priceName, priceUnit, timeBand, discount } = price;
  if (discount !== undefined) return undefined;
  // The non-realtime guide explicitly bills only audio for combined responses.
  if (
    billedOmniAudio(price) &&
    /^qwen3\.5-omni-(?:flash|plus)(?:-2026-03-15)?$/.test(id) &&
    (scopeKey === "cn-beijing:asia-pacific-china" || scopeKey === "ap-southeast-1:international") &&
    (timeBand === "standard" || timeBand === undefined)
  )
    return { reason: "unknown_applicability", code: "market_omni_output_conflict" };
  if (
    id === "qwen3.8-omni-flash" &&
    timeBand === "standard" &&
    priceUnit === "Per 1M tokens" &&
    ((type === "omni_input_token" && priceName === "Input") ||
      (type === "omni_output_token" && priceName === "Output") ||
      (type === "omni_input_token_cache" && priceName === "Input(Implicit Cache)"))
  )
    return {
      reason: "unknown_applicability",
      code: "market_unified_omni_meter",
      guideMeter:
        type === "omni_input_token"
          ? "input_text"
          : type === "omni_output_token"
            ? "output_text"
            : "cache_read_text",
    };

  if (priceUnit === "Per voice") {
    if (timeBand === "standard") {
      const mismatch = {
        reason: "unknown_unit",
        code: "market_world_operation_unit_mismatch",
      } as const;
      if (
        type === "ct_wld_adven_user_frame" &&
        happyOysterMode(id) === "adventure" &&
        priceName === "World Creation "
      )
        return { ...mismatch, operation: "world_creation" };
      if (id === "happyoyster-1.0-directing") {
        if (type === "ct_wld_dir_no_ref" && priceName === "World Creation (No Reference Image)")
          return { ...mismatch, operation: "world_creation_without_reference_image" };
        if (type === "ct_wld_dir_with_ref" && priceName === "World Creation (With Reference Image)")
          return { ...mismatch, operation: "world_creation_with_reference_image" };
        if (type === "dir_travel_pe" && priceName === "Prompt Injection")
          return { ...mismatch, operation: "instruction_injection" };
      }
    }
  }

  if (
    scopeKey === "ap-southeast-1:international" &&
    type === "video_ratio_540p" &&
    priceName === "Video Generation(480P)" &&
    priceUnit === "Per second" &&
    ((id === "vidu/viduq3-mix_reference2video" && timeBand === undefined) ||
      (/^pixverse\/pixverse-v6-(?:t2v|r2v|kf2v|it2v)$/.test(id) && timeBand === "standard"))
  )
    return { reason: "unknown_applicability", code: "market_video_resolution_conflict" };
  return undefined;
}

function isToolAvailabilityOnly(
  tool: NonNullable<z.infer<typeof marketModelSchema>["builtInToolMultiPrices"]>[number],
): boolean {
  const price = tool.prices[0];
  return (
    tool.type === tool.name &&
    ((tool.supportedApi === "Responses API" &&
      (tool.type === "code_interpreter" || tool.type === "web_extractor")) ||
      (tool.supportedApi === "Anthropic API" && tool.type === "web_fetch")) &&
    tool.prices.length === 1 &&
    price?.price === "0" &&
    price.priceUnit === "" &&
    price.currency === "USD"
  );
}

/** Retain every public price cell; normalize only reviewed meter and applicability contracts. */
export function parseDashscopeMarket(input: SourceParseInput, value: unknown) {
  const { market = [] } = dashscopeMarketBundleSchema.parse(value);
  const models: ParsedProviderModel[] = [];
  const commercial: SourceCommercialPricingFact[] = [];
  const inferenceUrls = new Map<string, string>();
  const scopes = new Set<string>();
  for (const context of market) {
    const region = dashscopeMarketRegions.find(({ id }) => id === context.region);
    const scope = region?.scopes.find(({ id }) => id === context.scope);
    if (region === undefined || scope === undefined)
      throw new Error("Unreviewed DashScope market context");
    const scopeKey = `${region.id}:${scope.id}`;
    const deployment = "label" in scope ? scope.label : undefined;
    if (scopes.has(scopeKey)) throw new Error("Duplicate DashScope market context");
    scopes.add(scopeKey);
    const ids = new Set<string>();
    for (const value of context.models) {
      const row = recognizeValue("DashScope market model prices", marketModelSchema, value);
      if (ids.has(row.model) || !row.serviceSites.includes(scope.id))
        throw new Error("Invalid DashScope market model scope");
      ids.add(row.model);
      if (!inferenceUrls.has(row.model))
        inferenceUrls.set(
          row.model,
          `https://modelstudio.console.alibabacloud.com/${region.id}/model/market/detail/${encodeURIComponent(row.model)}`,
        );
      const model = baseModel({
        providerId: input.provider.id,
        id: row.model,
        name: row.model,
        sourceId: input.source.id,
        observedAt: input.observedAt,
      });
      const conditions = {
        region: region.label,
        ...(deployment === undefined ? {} : { deployment_scope: deployment }),
      };
      const rates: SourcePriceFact[] = [];
      const raw: SourceRawPricingFact[] = [];
      const groups = [
        { prices: row.prices ?? [], conditions: {} },
        ...(row.multiPrices ?? []).map((tier) => ({
          prices: tier.prices,
          conditions: tierConditions(tier.rangeName),
        })),
      ];
      const realtimeText =
        row.model === "qwen3.8-omni-flash-realtime"
          ? "omni_text_output_token"
          : /^qwen3\.5-omni-(?:flash|plus)-realtime(?:-2026-03-15)?$/.test(row.model)
            ? "omni_no_audio_output_token"
            : undefined;
      for (const [groupIndex, group] of groups.entries()) {
        const prices = group.prices.map((price) =>
          recognizeValue("DashScope market price cell", marketPriceSchema, price),
        );
        const thinking = prices.some(({ type }) => type.startsWith("thinking_"));
        const billedAudio = realtimeText ? prices.filter(billedOmniAudio) : [];
        const audioOutput = prices.some(({ type }) =>
          /^(?:omni_audio|audio|multi)_output_token$/.test(type),
        );
        const combinedOmniOutput = prices.some(
          (price) =>
            price.type === "omni_audio_output_token" &&
            nativeUnit(price.priceUnit) === "million_tokens" &&
            isMarketAudioOnlyCharge(row.model, price),
        );
        for (const price of prices) {
          const type = price.type.replace(/^thinking_/, "").replace(/_batch(?:_chat)?$/, "");
          const omniBatch =
            groupIndex === 0 ? marketOmniBatchCell(row.model, price, scopeKey) : undefined;
          const separateChatQuote =
            omniBatch?.api === "chat" &&
            prices.some((sibling) => {
              const cell = marketOmniBatchCell(row.model, sibling, scopeKey);
              return cell?.api === "file" && cell.meterType === omniBatch.meterType;
            });
          const speechCharacters =
            type === "cosy_tts_number" && price.priceUnit === "Per 10,000 characters";
          const audioOnlyCharge = isMarketAudioOnlyCharge(row.model, price);
          const mapping: ReturnType<typeof marketMeters> = speechCharacters
            ? { meters: ["output_audio"], unit: "million_characters" }
            : audioOnlyCharge || billedAudio.includes(price)
              ? { meters: ["output_audio"], unit: "million_tokens", conditions: { audio: true } }
              : ((groupIndex === 0
                  ? (marketVoice(row.model, price) ?? marketAudioLive(row.model, price))
                  : undefined) ??
                marketHappyWan(row.model, price) ??
                marketWorldExperience(row.model, price) ??
                marketMeters(omniBatch?.api === "file" ? omniBatch.meterType : type, row.model));
          const publishedResolution = price.priceName.match(/\b(\d+[pk])\b/i)?.[1]?.toUpperCase();
          const resolutionConflict =
            mapping?.conditions?.resolution !== undefined &&
            publishedResolution !== undefined &&
            mapping.conditions.resolution !== publishedResolution;
          const batch = /_batch(?:_chat)?$/.test(price.type);
          const textBilledWithAudio =
            price.type === realtimeText &&
            price.priceName === "Output: Text" &&
            billedAudio.some((audio) => audio.timeBand === price.timeBand);
          const applicable: SourcePriceFact["conditions"] = {
            ...conditions,
            ...group.conditions,
            ...(resolutionConflict ? {} : mapping?.conditions),
            ...(audioOutput &&
            mapping?.meters.includes("output_text") &&
            !textBilledWithAudio &&
            (type !== "omni_text_output_token" ||
              (combinedOmniOutput && price.priceName === "Output: Text"))
              ? { audio: false }
              : {}),
            ...(type === "embedding_token" &&
            prices.some(({ type }) => type === "embedding_image_token")
              ? { modality: "text" }
              : {}),
            ...(batch ? { service_tier: "batch" } : {}),
            // Qwen3 Omni's combined response has one audio quote for both thinking modes.
            ...(thinking &&
            mapping !== undefined &&
            !(audioOnlyCharge && type === "multi_output_token")
              ? {
                  operation: price.type.startsWith("thinking_")
                    ? "thinking_mode"
                    : "non_thinking_mode",
                }
              : {}),
            ...(price.timeBand === undefined || price.timeBand === "standard"
              ? {}
              : { billing_period: price.timeBand === "offpeak" ? "off_peak" : price.timeBand }),
            ...(type.startsWith("input_token_cache_creation_") ? { cache_mode: "explicit" } : {}),
          };
          if (
            mapping !== undefined &&
            !resolutionConflict &&
            (speechCharacters || nativeUnit(price.priceUnit) === mapping.unit)
          ) {
            for (const meter of mapping.meters)
              rates.push({
                ...publishedRate(
                  meter,
                  speechCharacters ? scaleDecimal(price.price, 2) : price.price,
                  mapping.unit,
                  input.source.id,
                  price.priceUnit,
                ),
                conditions: applicable,
                raw_price: price.price,
                raw_unit: price.priceUnit,
                source_locator: {
                  kind: "provider_key",
                  value: `${scopeKey}/${row.model}/${price.type}/${price.timeBand ?? "standard"}`,
                },
              });
            input.onPricingReconciliation?.({
              disposition: "normalized",
              reason_code: "market_price_normalized",
              sample: `${scopeKey}:${row.model}:${price.type}`,
            });
          } else {
            const limitation =
              groupIndex === 0 ? reviewedMarketLimitation(row.model, price, scopeKey) : undefined;
            const fact: SourceRawPricingFact = {
              term_key: limitation?.guideMeter
                ? `market:unified:${limitation.guideMeter}`
                : `market:${price.type}`,
              // The distinct, unresolved Batch Chat quote cannot block Batch File rates.
              impact: separateChatQuote ? "informational" : "base_price",
              reason:
                limitation?.reason ??
                (omniBatch?.api === "chat" ||
                resolutionConflict ||
                (mapping === undefined &&
                  ["omni_audio_output_token", "audio_output_token", "multi_output_token"].includes(
                    type,
                  ))
                  ? "unknown_applicability"
                  : mapping === undefined
                    ? "unknown_meter"
                    : "unknown_unit"),
              conditions: limitation?.operation
                ? { ...applicable, operation: limitation.operation }
                : applicable,
              source_ref: input.source.id,
              raw: {
                label: price.priceName,
                meter: price.type,
                amount: price.price,
                denomination: "USD",
                ...(price.priceUnit === "" ? {} : { unit: price.priceUnit }),
                fragment: JSON.stringify(price),
              },
            };
            // Neither conflicting resolution is safe. Unrelated sizes remain usable.
            if (limitation?.code === "market_video_resolution_conflict")
              for (const resolution of [mapping?.conditions?.resolution, publishedResolution])
                raw.push({ ...fact, conditions: { ...applicable, resolution } });
            else raw.push(fact);
            input.onPricingReconciliation?.({
              disposition: "raw",
              reason_code: limitation?.code ?? "unsupported_pricing_cell_preserved",
              ...(!limitation && {
                repair_subject: [
                  scopeKey,
                  row.model,
                  price.type,
                  price.priceName,
                  price.priceUnit,
                  price.timeBand ?? "standard",
                  group.conditions,
                ],
              }),
              sample:
                `${scopeKey}:${row.model}:${price.type}:${price.price} ${price.priceUnit}`.slice(
                  0,
                  256,
                ),
            });
          }
          if (price.discount !== undefined) {
            raw.push({
              term_key: `market:discount:${price.type}`,
              impact: "informational",
              reason: "unknown_applicability",
              conditions: applicable,
              source_ref: input.source.id,
              raw: {
                label: `${price.priceName} limited-time discount`,
                amount: String(price.discount),
                formula: `Original USD ${price.price} × ${price.discount}`,
                fragment: JSON.stringify(price),
              },
            });
          }
        }
      }
      model.price_facts = rates;
      model.raw_price_facts = raw;
      model.pricing_state = rates.length > 0 ? "numeric" : "unknown";
      model.status = "active";
      model.scope = "regional_catalog";
      model.availability = [{ region: region.label, deployment_type: "model_api" }];
      if (rates.some(({ meter }) => meter.startsWith("cache_")))
        model.capabilities.prompt_cache = true;
      models.push(model);
      for (const tool of row.builtInToolMultiPrices ?? []) {
        const availabilityOnly = isToolAvailabilityOnly(tool);
        const normalized = tool.prices.flatMap((price): SourcePriceFact[] => {
          const unit = nativeUnit(price.priceUnit);
          if (unit === undefined || !/^(?:0|[1-9]\d*)(?:\.\d+)?$/.test(price.price)) return [];
          return [
            {
              ...publishedRate("tool_call", price.price, unit, input.source.id, price.priceUnit),
              currency: price.currency,
              conditions: { ...conditions, operation: tool.supportedApi },
              raw_price: price.price,
              raw_unit: price.priceUnit,
            },
          ];
        });
        commercial.push({
          source_ref: input.source.id,
          book_key: `service:market:${tool.type}`,
          book_name: `Model Studio ${tool.name} (${tool.supportedApi})`,
          resource_kind: "service",
          resource_key: tool.type,
          model_refs: [model.uid],
          offer_key: `${scopeKey}:${tool.supportedApi}`,
          offer_name: `${tool.name} in ${region.label}${deployment === undefined ? "" : ` / ${deployment}`}`,
          billing_mode: "usage",
          pricing_state: normalized.length > 0 ? "numeric" : "unknown",
          price_facts: normalized,
          raw_price_facts: tool.prices
            .filter(
              (price) =>
                nativeUnit(price.priceUnit) === undefined ||
                !/^(?:0|[1-9]\d*)(?:\.\d+)?$/.test(price.price),
            )
            .map((price) => ({
              term_key: tool.type,
              impact: "base_price",
              reason: availabilityOnly ? "unknown_amount" : "unknown_unit",
              conditions: { ...conditions, operation: tool.supportedApi },
              source_ref: input.source.id,
              raw: {
                label: tool.name,
                meter: tool.type,
                ...(availabilityOnly ? {} : { amount: price.price }),
                denomination: price.currency,
                ...(price.priceUnit === "" ? {} : { unit: price.priceUnit }),
                fragment: JSON.stringify(tool),
              },
            })),
        });
        const fullyNormalized = normalized.length === tool.prices.length;
        input.onPricingReconciliation?.({
          disposition: fullyNormalized ? "normalized" : "raw",
          reason_code: availabilityOnly
            ? "market_tool_availability_only"
            : fullyNormalized
              ? "market_tool_price"
              : "unsupported_pricing_cell_preserved",
          ...(!availabilityOnly &&
            !fullyNormalized && {
              repair_subject: [
                scopeKey,
                row.model,
                tool.supportedApi,
                tool.type,
                tool.name,
                ...[
                  ...new Set(tool.prices.map((p) => JSON.stringify([p.currency, p.priceUnit]))),
                ].sort(),
              ],
            }),
          sample: `${scopeKey}:${row.model}:${tool.type}`.slice(0, 256),
        });
      }
    }
  }
  return { models, commercial, inferenceUrls };
}
