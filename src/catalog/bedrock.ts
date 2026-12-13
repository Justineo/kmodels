import { load } from "cheerio";
import { z } from "zod";
import { linkedBundleSchema } from "./bundle.ts";
import {
  bedrockAvailabilityBlocks,
  bedrockAvailabilitySupported,
  bedrockAvailabilityScope,
  bedrockModelGlobalRegions,
  bedrockAvailabilityTable,
  bedrockProgrammaticSection,
  bedrockSharedProfileTiers,
  bedrockRegionalSection,
  markdownTable,
} from "./bedrock-markdown.ts";
import { bedrockInferencePrices } from "./bedrock-inference-pricing.ts";
import {
  bedrockNovaGeoPricing,
  bedrockAnthropicGeoPricing,
  bedrockStandardGeoPricing,
  bedrockCrossRegionPricingUrl,
  type BedrockGeoPrice,
} from "./bedrock-geo-pricing.ts";
import { uniqueCanonicalValues } from "./canonical-value.ts";
import { coversPriceDomain } from "./pricing-condition-domain.ts";
import {
  bedrockAliasGeographies,
  bedrockSoleGeoProfile,
  bedrockCardIdentity,
  bedrockGeoProfiles,
  bedrockProfileGeography,
  bedrockPublicIds,
} from "./bedrock-model-ids.ts";
import { extractBedrockPricingInputs } from "./bedrock-accounting.ts";
import {
  bedrockCacheWriteQuantity,
  bedrockGroundingFact,
  bedrockServiceTerm,
  bedrockModelQuantity,
} from "./bedrock-commercial-source.ts";
import { modelIdSchema } from "./identity.ts";
import { markdownProse, markdownSection } from "./markdown.ts";
import { stableJson } from "./io.ts";
import { apiEndpointKey, baseModel } from "./model.ts";
import {
  decimalsEqual,
  multiplyDecimal,
  rawPricingFact,
  scaleDecimal,
  wholeTokenCount,
} from "./pricing.ts";
import type { PricingReconciliationItem } from "./pricing-reconciliation.ts";
import type {
  ParsedProviderModel as ProviderModel,
  SourceCommercialPricingFact,
  SourcePriceFact,
  SourceRawPricingFact,
  SourcePricingInputFact,
} from "./pricing-source.ts";
import type { PriceRateTerm, ProviderAtomRegistryEntry } from "./pricing-schema.ts";
import type { SourceParseInput as ParseInput, SourceParseResult } from "./source-parse.ts";
import {
  contractExtensionEvidence,
  zodContractEvidence,
  type ZodContractObservation,
} from "./source-contract.ts";
import { modalitySchema, type Modality, type ModelTask, unknownCapabilities } from "./schema.ts";
import { classifyModelTasks } from "./task.ts";

interface CardId {
  idKind?: "api_id" | "source_generated";
  aliases: Set<string>;
  endpoints: Set<BedrockModelEndpoint>;
  deploymentTypes: Set<DeploymentType>;
}

interface Card {
  name: string;
  publisher: string;
  description: string | undefined;
  ids: Map<string, CardId>;
  modalities: ProviderModel["modalities"];
  apiEndpoints: BedrockApiEndpoint[];
  runtimeApiDomain: string[] | undefined;
  availability: BedrockAvailability[];
  capabilities: ProviderModel["capabilities"];
  limits: ProviderModel["limits"];
  releaseDate: string | undefined;
  deprecatedAt: string | undefined;
  retiredAt: string | undefined;
  status: ProviderModel["status"];
  releaseStage: ProviderModel["release_stage"];
  tasks: ModelTask[];
  identityKeys: Set<string>;
  pricingSection: string | undefined;
  promptCacheTtl: number | undefined;
  regionalSection: string | undefined;
  contextPricing: ContextPricing;
  serviceTierSection: string | undefined;
}

interface ContextPricing {
  short: number | undefined;
  long: number | undefined;
  scoped: boolean;
}

type BedrockModelEndpoint = "bedrock-runtime" | "bedrock-mantle" | "bedrock-agent-runtime";
type DeploymentType = "in-region" | "geo" | "global";

interface BedrockApiEndpoint {
  name: string;
  path: string;
  programmaticEndpoint: BedrockModelEndpoint;
}

interface BedrockAvailability {
  region: string;
  deploymentType: DeploymentType;
  programmaticEndpoint?: BedrockModelEndpoint;
}

interface BedrockCardSupport {
  modalities: ProviderModel["modalities"];
  apiEndpoints: BedrockApiEndpoint[];
  runtimeApiDomain: string[] | undefined;
  modelEndpoints: Set<BedrockModelEndpoint>;
  endpointEvidenceComplete: boolean;
}

const rerankApi: BedrockApiEndpoint = {
  name: "Rerank",
  path: "rerank",
  programmaticEndpoint: "bedrock-agent-runtime",
};
const bedrockApiDefinitions = new Map<string, Omit<BedrockApiEndpoint, "name">[]>([
  ["Invoke", [{ path: "model/{modelId}/invoke", programmaticEndpoint: "bedrock-runtime" }]],
  ["Converse", [{ path: "model/{modelId}/converse", programmaticEndpoint: "bedrock-runtime" }]],
  [
    "Responses",
    [
      { path: "v1/responses", programmaticEndpoint: "bedrock-runtime" },
      { path: "v1/responses", programmaticEndpoint: "bedrock-mantle" },
    ],
  ],
  [
    "Chat Completions",
    [
      { path: "v1/chat/completions", programmaticEndpoint: "bedrock-runtime" },
      { path: "v1/chat/completions", programmaticEndpoint: "bedrock-mantle" },
    ],
  ],
  [
    "Messages",
    [
      { path: "model/{modelId}/invoke", programmaticEndpoint: "bedrock-runtime" },
      { path: "anthropic/v1/messages", programmaticEndpoint: "bedrock-mantle" },
    ],
  ],
  ["StartAsyncInvoke", [{ path: "async-invoke", programmaticEndpoint: "bedrock-runtime" }]],
  [
    "InvokeModelWithBidirectionalStream",
    [
      {
        path: "model/{modelId}/invoke-with-bidirectional-stream",
        programmaticEndpoint: "bedrock-runtime",
      },
    ],
  ],
]);
const inferenceIdColumns = new Map<DeploymentType, string>([
  ["geo", "Geo inference ID"],
  ["global", "Global inference ID"],
]);

const decimalSchema = z.string().regex(/^(?:0|[1-9]\d*)(?:\.\d+)?$/);

const priceProductSchema = z.object({
  sku: z.string().min(1),
  productFamily: z.string().optional(),
  attributes: z.record(z.string(), z.string()),
});

const priceDimensionSchema = z.object({
  rateCode: z.string().min(1).optional(),
  description: z.string().min(1),
  unit: z.string().min(1),
  pricePerUnit: z.record(z.string(), decimalSchema),
});

const priceTermSchema = z.object({
  effectiveDate: z.string().optional(),
  priceDimensions: z.record(z.string(), z.unknown()),
});

const priceListSchema = z.object({
  offerCode: z.enum(["AmazonBedrock", "AmazonBedrockFoundationModels", "AmazonBedrockService"]),
  products: z.record(z.string(), z.unknown()),
  terms: z.object({
    OnDemand: z.record(z.string(), z.record(z.string(), z.unknown())),
  }),
});

type BedrockOfferCode = z.infer<typeof priceListSchema>["offerCode"];

const marketplaceRateCardSchema = z.object({
  dimensionKey: z.string().regex(/^[A-Z0-9]+_InputTokenCount(?:_Global)?$/),
  displayName: z.enum([
    "Price per 1 million input tokens",
    "Price per 1 million input tokens Global",
  ]),
  description: z.enum([
    "Price per 1 million input tokens",
    "Price per 1 million input tokens Global",
  ]),
  dimensionLabels: z.tuple([
    z.object({
      type: z.literal("REGION"),
      value: z.string().regex(/^[a-z]{2}(?:-[a-z]+)+-\d$/),
      displayName: z.string().min(1),
    }),
  ]),
  unit: z.literal("Units"),
  price: decimalSchema,
});

const marketplacePricingTermSchema = z
  .object({
    termType: z.literal("UsageBasedPricingTerm"),
    currencyCode: z.literal("USD"),
    rateCards: z.array(marketplaceRateCardSchema).min(1),
    rateCardCount: z.number().int().nonnegative(),
    totalRateCards: z.number().int().nonnegative(),
  })
  .superRefine(({ rateCards, rateCardCount, totalRateCards }, context) => {
    if (rateCards.length !== rateCardCount || rateCardCount !== totalRateCards)
      context.addIssue({
        code: "custom",
        message: "Marketplace rate-card inventory is incomplete",
      });
  });

const marketplaceQuerySchema = z.object({
  state: z.object({
    data: z.object({
      summary: z.object({
        vendor: z.object({ vendorName: z.literal("Cohere") }),
        pricingModel: z.literal("USAGE"),
        terms: z.array(z.unknown()).min(1),
      }),
    }),
  }),
});

const marketplacePageContextSchema = z.object({
  routeParams: z.object({ listingId: z.literal("prodview-j3fgisven2yrs") }),
  dehydratedState: z.object({ queries: z.array(z.unknown()) }),
});

const apiDateSchema = z.iso.datetime({ offset: true });
const apiModalitySchema = z.enum(["TEXT", "IMAGE", "EMBEDDING", "AUDIO", "SPEECH", "VIDEO"]);
const customizationSchema = z.enum([
  "FINE_TUNING",
  "PREFERENCE_FINE_TUNING",
  "CONTINUED_PRE_TRAINING",
  "DISTILLATION",
]);
const inferenceTypeSchema = z.enum(["ON_DEMAND", "PROVISIONED", "INFERENCE_PROFILE"]);
const foundationModelArnSchema = z
  .string()
  .regex(/^arn:aws(?:-[^:]+)?:bedrock:[a-z0-9-]{1,20}::foundation-model\/[a-z0-9./:-]+$/);

const lifecycleSchema = z
  .object({
    status: z.string().min(1),
    startOfLifeTime: apiDateSchema.optional(),
    legacyTime: apiDateSchema.optional(),
    publicExtendedAccessTime: apiDateSchema.optional(),
    endOfLifeTime: apiDateSchema.optional(),
  })
  .optional();

const apiItemSchema = z
  .object({
    modelArn: foundationModelArnSchema,
    modelId: modelIdSchema,
    modelName: z.string().min(1).optional(),
    providerName: z.string().min(1).optional(),
    inputModalities: z.array(z.string().min(1)).optional(),
    outputModalities: z.array(z.string().min(1)).optional(),
    customizationsSupported: z.array(z.string().min(1)).optional(),
    inferenceTypesSupported: z.array(z.string().min(1)).optional(),
    responseStreamingSupported: z.boolean().optional(),
    modelLifecycle: lifecycleSchema,
  })
  .superRefine((item, context) => {
    const arnId = item.modelArn.match(/::foundation-model\/(.+)$/)?.[1];
    if (arnId !== item.modelId)
      context.addIssue({
        code: "custom",
        path: ["modelArn"],
        message: "Bedrock foundation-model ARN did not match modelId",
      });
  });

const apiSchema = z.object({ modelSummaries: z.array(apiItemSchema).min(1) });
const reviewedApiEnumsSchema = z.object({
  inputModalities: z.array(apiModalitySchema).optional(),
  outputModalities: z.array(apiModalitySchema).optional(),
  customizationsSupported: z.array(customizationSchema).optional(),
  inferenceTypesSupported: z.array(inferenceTypeSchema).optional(),
  modelLifecycle: z.object({ status: z.enum(["ACTIVE", "LEGACY"]) }).optional(),
});

type BedrockDocuments = z.infer<typeof linkedBundleSchema>["documents"];

function exactDocument(
  documents: ReadonlyArray<BedrockDocuments[number]>,
  path: string,
): string | undefined {
  const matches = documents.filter((document) => {
    const url = new URL(document.url);
    return url.hostname === "docs.aws.amazon.com" && url.pathname === path;
  });
  if (matches.length > 1) throw new Error(`Bedrock catalog duplicated official document: ${path}`);
  return matches[0]?.body;
}

const months = new Map([
  ["jan", 1],
  ["january", 1],
  ["feb", 2],
  ["february", 2],
  ["mar", 3],
  ["march", 3],
  ["apr", 4],
  ["april", 4],
  ["may", 5],
  ["jun", 6],
  ["june", 6],
  ["jul", 7],
  ["july", 7],
  ["aug", 8],
  ["august", 8],
  ["sep", 9],
  ["sept", 9],
  ["september", 9],
  ["oct", 10],
  ["october", 10],
  ["nov", 11],
  ["november", 11],
  ["dec", 12],
  ["december", 12],
]);

function unique<T>(values: T[]): T[] {
  return [...new Set(values)];
}

function section(body: string, heading: string): string | undefined {
  const start = body.indexOf(`## ${heading}`);
  if (start < 0) return undefined;
  const content = body.slice(start + heading.length + 3);
  const end = content.search(/\n## /);
  return end < 0 ? content : content.slice(0, end);
}

function cardProse(body: string): string {
  return markdownProse(body)
    .split("\n")
    .map((line) => (/^\s*>/.test(line) ? "" : line))
    .join("\n");
}

function modelContextPricing(body: string): ContextPricing {
  const content = markdownSection(body, 2, "Pricing");
  const headings = [...markdownProse(body).matchAll(/^## Pricing[ \t]*$/gm)];
  if (content === undefined)
    return { short: undefined, long: undefined, scoped: headings.length > 1 };
  const prose = cardProse(content);
  const bound = (patterns: RegExp[]): number | undefined => {
    const matches = patterns.flatMap((pattern) => [...prose.matchAll(pattern)]);
    const values = matches.map((match) => wholeTokenCount(match[1] ?? ""));
    if (values.some((value) => value === undefined)) return;
    const unique = new Set(values);
    return unique.size === 1 ? unique.values().next().value : undefined;
  };
  const short = bound([
    /^### (?:(?:Standard|Ultrafast) — )?Commercial Regions(?: —|,) short context \(([^()\s]+) input tokens or fewer\)[ \t]*$/gm,
    /Prompts of ([^\s]+) tokens or fewer are billed at the standard per-token rates\./g,
  ]);
  const long = bound([
    /^### (?:(?:Standard|Ultrafast) — )?Commercial Regions(?: —|,) long context \(more than ([^()\s]+) input tokens\)[ \t]*$/gm,
    /Prompts that exceed ([^\s]+) tokens are billed at higher rates for input, output, and cache read and write operations\./g,
  ]);
  return {
    short,
    long: long === undefined || long === Number.MAX_SAFE_INTEGER ? undefined : long + 1,
    scoped: /(?:short|long)[ -]context|Prompts (?:of|that exceed)/.test(prose),
  };
}

function priceContext(
  pricing: ContextPricing,
  text: string,
): SourcePriceFact["conditions"] | undefined {
  if (!/token/.test(text)) return {};
  if (/long[ _-]?(?:context|ctx)/.test(text))
    return pricing.long === undefined ? undefined : { context_min_tokens: pricing.long };
  if (pricing.short !== undefined) return { context_max_tokens: pricing.short };
  return pricing.scoped ? undefined : {};
}

function plain(value: string): string {
  return value
    .replace(/\[([^\]]+)]\([^)]+\)/g, "$1")
    .replaceAll("\\+", "+")
    .replace(/[*`]/g, "")
    .replace(/\s+/g, " ")
    .trim();
}

function fact(body: string, label: string): string | undefined {
  return body
    .match(new RegExp(`^[-+*][ \\t]+\\*\\*${label}:\\*\\*[ \\t]+([^\\n]+)$`, "m"))?.[1]
    ?.trim();
}

function humanDate(value: string): string | undefined {
  const normalized = plain(value);
  const ordinal = normalized.match(/^(\d{1,2})(?:st|nd|rd|th) ([A-Za-z]+) (\d{4})$/i);
  if (ordinal?.[1] !== undefined && ordinal[2] !== undefined && ordinal[3] !== undefined) {
    const month = months.get(ordinal[2].toLowerCase());
    if (month === undefined) return undefined;
    const result = `${ordinal[3]}-${String(month).padStart(2, "0")}-${ordinal[1].padStart(2, "0")}`;
    return z.iso.date().safeParse(result).success ? result : undefined;
  }
  const named = normalized.match(/^([A-Za-z]+)\s+(?:(\d{1,2}),?\s+)?(\d{4})$/);
  if (named !== null) {
    const month = months.get(named[1]?.toLowerCase() ?? "");
    const year = named[3];
    if (month === undefined || year === undefined) return undefined;
    const prefix = `${year}-${String(month).padStart(2, "0")}`;
    if (named[2] === undefined) return prefix;
    const result = `${prefix}-${named[2].padStart(2, "0")}`;
    return z.iso.date().safeParse(result).success ? result : undefined;
  }
  const numeric = normalized.match(/^(\d{1,2})\/(\d{1,2})\/(\d{4})$/);
  if (numeric?.[1] === undefined || numeric[2] === undefined || numeric[3] === undefined)
    return undefined;
  const result = `${numeric[3]}-${numeric[1].padStart(2, "0")}-${numeric[2].padStart(2, "0")}`;
  return z.iso.date().safeParse(result).success ? result : undefined;
}

function exactHumanDate(value: string, field: string): string {
  const parsed = humanDate(value);
  if (parsed === undefined) throw new Error(`Bedrock ${field} was not a valid date: ${value}`);
  return parsed;
}

function apiDate(value: string | undefined): string | undefined {
  return value?.slice(0, 10);
}

function tokens(value: string | undefined): number | undefined {
  const match = value?.replaceAll(",", "").match(/^(\d+(?:\.\d+)?)\s*([KMB])?(?:\s*tokens?)?$/i);
  if (match?.[1] === undefined) return undefined;
  const suffix = match[2]?.toUpperCase();
  const multiplier =
    suffix === "K" ? 1_000 : suffix === "M" ? 1_000_000 : suffix === "B" ? 1_000_000_000 : 1;
  return Number(match[1]) * multiplier;
}

function tableLabel(cell: string): string | undefined {
  const value = cell.match(/\)\s*([^)]*?)\s*$/)?.[1]?.trim();
  return value === "" ? undefined : value;
}

function supported(cell: string): boolean {
  return cell.includes("icon-yes.png");
}

function hasSupportDecision(cell: string): boolean {
  return supported(cell) !== cell.includes("icon-no.png");
}

function isCardEndpoint(value: string | undefined): value is "bedrock-runtime" | "bedrock-mantle" {
  return value === "bedrock-runtime" || value === "bedrock-mantle";
}

function supportedModality(
  cell: string,
  onPricingReconciliation?: ParseInput["onPricingReconciliation"],
): Modality | undefined {
  const label = tableLabel(cell);
  if (label === undefined || !supported(cell)) return undefined;
  const value = label === "Speech" ? "audio" : label.toLowerCase();
  const parsed = modalitySchema.safeParse(value);
  if (parsed.success) return parsed.data;
  onPricingReconciliation?.({
    disposition: "unsupported",
    reason_code: "model_card_modality_unsupported",
    sample: label,
  });
  return undefined;
}

function addSupportedApi(
  apiEndpoints: Map<string, BedrockApiEndpoint>,
  apiLabel: string,
  programmaticEndpoint: BedrockModelEndpoint | undefined,
  onPricingReconciliation?: ParseInput["onPricingReconciliation"],
): void {
  const definitions = bedrockApiDefinitions.get(apiLabel);
  const applicable =
    programmaticEndpoint === undefined
      ? definitions
      : definitions?.filter(
          (definition) => definition.programmaticEndpoint === programmaticEndpoint,
        );
  if (applicable === undefined || applicable.length === 0) {
    onPricingReconciliation?.({
      disposition: "unsupported",
      reason_code: "model_card_api_unsupported",
      sample: apiLabel,
    });
    return;
  }
  for (const definition of applicable) {
    const endpoint = { name: apiLabel, ...definition };
    apiEndpoints.set(`${apiEndpointKey(endpoint)}\0${endpoint.programmaticEndpoint}`, endpoint);
  }
}

function cardApiEndpoints(
  body: string,
  endpoints: Map<string, BedrockApiEndpoint>,
): BedrockApiEndpoint[] {
  const values = [...endpoints.values()];
  return /^#### \[\s*Rerank API\s*]$/m.test(body) ? [...values, rerankApi] : values;
}

function splitCardSupport(
  body: string,
  modalities: ProviderModel["modalities"],
  onPricingReconciliation?: ParseInput["onPricingReconciliation"],
): BedrockCardSupport {
  const content = section(body, "Endpoints and APIs supported");
  if (content === undefined)
    throw new Error("Bedrock model card omitted endpoint and API support tables");
  const endpointTable = markdownTable(content, ["Endpoint", "Supported"]);
  if (endpointTable === undefined)
    throw new Error("Bedrock model card omitted its endpoint support table");
  const endpointIndex = endpointTable.header.indexOf("Endpoint");
  const supportedIndex = endpointTable.header.indexOf("Supported");
  const modelEndpoints = new Set<BedrockModelEndpoint>();
  let endpointEvidenceComplete = true;
  let hasKnownEndpoint = false;
  for (const cells of endpointTable.rows) {
    const endpointLabel = plain(cells[endpointIndex] ?? "");
    const isSupported = supported(cells[supportedIndex] ?? "");
    if (!isCardEndpoint(endpointLabel)) {
      if (isSupported) {
        endpointEvidenceComplete = false;
        onPricingReconciliation?.({
          disposition: "unsupported",
          reason_code: "model_card_endpoint_unsupported",
          sample: endpointLabel,
        });
      }
      continue;
    }
    hasKnownEndpoint = true;
    if (isSupported) modelEndpoints.add(endpointLabel);
  }
  if (!hasKnownEndpoint)
    throw new Error("Bedrock model card contained no recognized endpoint support rows");

  const apiEndpoints = new Map<string, BedrockApiEndpoint>();
  const apiTables = new Set<BedrockModelEndpoint>();
  const runtimeApis = new Set<string>();
  let runtimeComplete = true;
  const headings = [
    ...content.matchAll(
      /^\*\*APIs supported on (?:the )?`(bedrock-runtime|bedrock-mantle)`(?: endpoint)?\*\*$/gm,
    ),
  ];
  if (headings.length === 0)
    throw new Error("Bedrock model card omitted its per-endpoint API support tables");
  for (let index = 0; index < headings.length; index++) {
    const heading = headings[index];
    const headingIndex = heading?.index;
    const endpoint = heading?.[1];
    if (heading === undefined || headingIndex === undefined || !isCardEndpoint(endpoint))
      throw new Error("Bedrock model card contained an invalid API support heading");
    const start = headingIndex + heading[0].length;
    const end = headings[index + 1]?.index ?? content.length;
    const table = markdownTable(content.slice(start, end), []);
    if (table === undefined)
      throw new Error(`Bedrock model card omitted API support for ${endpoint}`);
    if (
      endpoint === "bedrock-runtime" &&
      (apiTables.has(endpoint) ||
        table.rows.length !== 1 ||
        new Set(table.header).size !== table.header.length)
    )
      runtimeComplete = false;
    apiTables.add(endpoint);
    for (const cells of table.rows)
      for (let cellIndex = 0; cellIndex < table.header.length; cellIndex++) {
        const apiLabel = table.header[cellIndex];
        const cell = cells[cellIndex] ?? "";
        if (endpoint === "bedrock-runtime" && apiLabel !== undefined) {
          if (!hasSupportDecision(cell)) runtimeComplete = false;
          if (supported(cell)) runtimeApis.add(apiLabel);
        }
        if (apiLabel !== undefined && supported(cell))
          addSupportedApi(apiEndpoints, apiLabel, endpoint, onPricingReconciliation);
      }
  }
  if ([...modelEndpoints].some((endpoint) => !apiTables.has(endpoint)))
    throw new Error("Bedrock model card omitted API support for a supported endpoint");
  if (modelEndpoints.size === 0 && endpointEvidenceComplete)
    throw new Error("Bedrock model card contained no supported endpoint");
  return {
    modalities,
    apiEndpoints: cardApiEndpoints(body, apiEndpoints),
    runtimeApiDomain:
      runtimeComplete && modelEndpoints.has("bedrock-runtime") && runtimeApis.size
        ? [...runtimeApis]
        : undefined,
    modelEndpoints,
    endpointEvidenceComplete,
  };
}

function cardTable(
  body: string,
  onPricingReconciliation?: ParseInput["onPricingReconciliation"],
): BedrockCardSupport {
  const table =
    markdownTable(body, ["Input Modalities", "Output Modalities"]) ??
    markdownTable(body, ["Input modalities", "Output modalities"]);
  if (table === undefined) throw new Error("Bedrock model card omitted its modality table");
  const { header } = table;
  const inputIndex = header.findIndex((label) => label.toLowerCase() === "input modalities");
  const outputIndex = header.findIndex((label) => label.toLowerCase() === "output modalities");
  const apiIndex = header.findIndex((cell) => cell.includes("APIs supported"));
  const endpointIndex = header.findIndex((cell) => cell.includes("Endpoints supported"));
  // A positive list names one endpoint for the entire API list. Icon matrices below
  // instead carry one support decision per cell.
  const row = table.rows.length === 1 ? table.rows[0] : undefined;
  const endpoint = row?.[endpointIndex];
  if (row && isCardEndpoint(endpoint)) {
    const apiCells = row[apiIndex]?.split(/<br\s*\/?\s*>/i) ?? [];
    const apis = new Map<string, BedrockApiEndpoint>();
    if (!apiCells.length) throw new Error("Missing supported API list");
    const names = apiCells.map((cell) => {
      const label = cell.trim().match(/^\+ ([\w ]+)$/)?.[1];
      if (!label) throw new Error("Invalid supported API list");
      const name = label === "InvokeModel" ? "Invoke" : label;
      addSupportedApi(apis, name, endpoint, onPricingReconciliation);
      return name;
    });
    return {
      modalities: {
        input: modalitySchema.array().parse([row[inputIndex]?.toLowerCase()]),
        output: modalitySchema.array().parse([row[outputIndex]?.toLowerCase()]),
      },
      apiEndpoints: cardApiEndpoints(body, apis),
      runtimeApiDomain:
        endpoint === "bedrock-runtime" && names.every((name) => bedrockApiDefinitions.has(name))
          ? names
          : undefined,
      modelEndpoints: new Set([endpoint]),
      endpointEvidenceComplete: true,
    };
  }
  const input: Modality[] = [];
  const output: Modality[] = [];
  for (const cells of table.rows) {
    const inputValue = supportedModality(cells[inputIndex] ?? "", onPricingReconciliation);
    const outputValue = supportedModality(cells[outputIndex] ?? "", onPricingReconciliation);
    if (inputValue !== undefined) input.push(inputValue);
    if (outputValue !== undefined) output.push(outputValue);
  }
  const modalities = { input: unique(input), output: unique(output) };
  if (apiIndex < 0 || endpointIndex < 0)
    return splitCardSupport(body, modalities, onPricingReconciliation);

  const apiEndpoints = new Map<string, BedrockApiEndpoint>();
  const modelEndpoints = new Set<BedrockModelEndpoint>();
  let endpointEvidenceComplete = true;
  const supportedApis = new Set<string>();
  const apiLabels = new Set<string>();
  let apisComplete = true;
  for (const cells of table.rows) {
    const cell = cells[apiIndex] ?? "";
    const apiLabel = tableLabel(cell);
    if (
      cell !== "" &&
      (apiLabel === undefined || apiLabels.has(apiLabel) || !hasSupportDecision(cell))
    )
      apisComplete = false;
    if (apiLabel !== undefined) apiLabels.add(apiLabel);
    if (apiLabel !== undefined && supported(cell)) {
      supportedApis.add(apiLabel);
      addSupportedApi(apiEndpoints, apiLabel, undefined, onPricingReconciliation);
    }
    const endpointCell = cells[endpointIndex] ?? "";
    const endpointLabel = tableLabel(endpointCell);
    if (endpointCell !== "" && (endpointLabel === undefined || !hasSupportDecision(endpointCell)))
      apisComplete = false;
    if (endpointLabel !== undefined) {
      const isSupported = supported(endpointCell);
      if (!isCardEndpoint(endpointLabel)) {
        if (isSupported) {
          endpointEvidenceComplete = false;
          onPricingReconciliation?.({
            disposition: "unsupported",
            reason_code: "model_card_endpoint_unsupported",
            sample: endpointLabel,
          });
        }
      } else if (isSupported) modelEndpoints.add(endpointLabel);
    }
  }
  if (modelEndpoints.size === 0 && endpointEvidenceComplete)
    throw new Error("Bedrock model card contained no supported endpoint");
  return {
    modalities,
    apiEndpoints: cardApiEndpoints(body, apiEndpoints),
    runtimeApiDomain:
      apisComplete &&
      supportedApis.size &&
      endpointEvidenceComplete &&
      modelEndpoints.size === 1 &&
      modelEndpoints.has("bedrock-runtime")
        ? [...supportedApis]
        : undefined,
    modelEndpoints,
    endpointEvidenceComplete,
  };
}

function programmaticAccess(body: string, name: string, url: string): Map<string, CardId> {
  const content = bedrockProgrammaticSection(body);
  if (content === undefined)
    throw new Error(`Bedrock model card omitted Programmatic Access for ${name}`);
  const table = markdownTable(content, ["Endpoint", "Model ID"]);
  if (table === undefined) throw new Error(`Bedrock model card omitted its ID table for ${name}`);
  const { header } = table;
  const endpointIndex = header.indexOf("Endpoint");
  const idIndex = header.indexOf("Model ID");
  const result = new Map<string, CardId>();
  for (const cells of table.rows) {
    const endpoint = cells[endpointIndex];
    if (!isCardEndpoint(endpoint)) continue;
    const profiles = [...inferenceIdColumns].flatMap(([, heading]) =>
      bedrockPublicIds(cells[header.indexOf(heading)] ?? ""),
    );
    const identity = bedrockCardIdentity(url, endpoint, cells[idIndex], profiles);
    if (identity === undefined) continue;
    const { modelId } = identity;
    const current = result.get(modelId) ?? {
      aliases: new Set<string>(),
      endpoints: new Set<BedrockModelEndpoint>(),
      deploymentTypes: new Set<DeploymentType>(
        identity.idKind === "api_id" && !content.includes("In-Region inference is not supported.")
          ? ["in-region"]
          : [],
      ),
      idKind: identity.idKind,
    };
    current.endpoints.add(endpoint);
    for (const [deploymentType, heading] of inferenceIdColumns) {
      const index = header.indexOf(heading);
      if (index < 0) continue;
      const observedAliases = bedrockPublicIds(cells[index] ?? "");
      if (observedAliases.length > 0) current.deploymentTypes.add(deploymentType);
      for (const alias of observedAliases) if (alias !== modelId) current.aliases.add(alias);
    }
    result.set(modelId, current);
  }
  if (result.size === 0)
    throw new Error(`Bedrock model card omitted official model IDs for ${name}`);
  return result;
}

function kimiK3CacheWriteRates(
  card: Card,
  cardRates: readonly SourcePriceFact[],
  rates: SourcePriceFact[],
  vocabulary: ProviderAtomRegistryEntry[],
): SourcePriceFact[] {
  const header = "Cache write (30 min)";
  const writeColumns = card.pricingSection?.match(/\|\s*(?:\*\*)?Cache write\b[^|\r\n]*/gi);
  if (
    writeColumns?.length !== 1 ||
    writeColumns[0]?.slice(1).replaceAll("**", "").trim() !== header ||
    !cardRates.some(({ meter }) => meter === "cache_write_text") ||
    rates.some(
      ({ meter, conditions }) =>
        meter === "cache_write_text" && conditions.cache_ttl_seconds !== 1800,
    )
  )
    return rates;
  const { atom, signal } = bedrockCacheWriteQuantity(1800);
  vocabulary.push(atom);
  return rates.map((rate) => {
    if (rate.meter !== "cache_write_text") return rate;
    return {
      ...rate,
      charge_binding: {
        signal,
        aggregation: rate.conditions.service_tier === "batch" ? "job" : "attempt",
        observations: [
          {
            source_ref: rate.source_ref,
            locator: rate.source_locator ?? { kind: "table", value: header },
            raw: {
              label: header,
              amount: rate.raw_price ?? rate.price,
              unit: rate.raw_unit ?? rate.unit,
            },
          },
        ],
      },
    };
  });
}

function modelCardRates(
  card: Card,
  access: CardId,
  sourceId: string,
  onPricingReconciliation?: ParseInput["onPricingReconciliation"],
): SourcePriceFact[] {
  const content = card.pricingSection;
  const rowTier = content?.includes(
    "The following table shows on-demand prices per 1 million tokens.",
  );
  if (
    content === undefined ||
    !access.endpoints.has("bedrock-runtime") ||
    (!rowTier &&
      !/All prices are per 1 million tokens\. Pricing shown is for the Standard tier\./.test(
        content,
      ))
  )
    return [];
  const blocks = content.split(/^\*\*AWS GovCloud \(US\)\*\*[ \t]*\r?$/m);
  if (blocks.length > 2) throw new Error("Bedrock card repeated the GovCloud pricing heading");
  const geographies = bedrockAliasGeographies(access.aliases);
  const tokenColumns = [
    ["Input", "input_text", undefined],
    ["Output", "output_text", undefined],
    ["Cache read", "cache_read_text", undefined],
  ] as const;
  const prices: SourcePriceFact[] = [];
  for (const [index, block] of blocks.entries()) {
    const table = markdownTable(block, ["Inference option", "Input", "Output", "Cache read"]);
    if (table === undefined) continue;
    const columns = [
      ...tokenColumns,
      ...table.header.flatMap((header) => {
        const duration = header.match(/^Cache write \((?:TTL )?([1-9]\d*) (mins?|hours?)\)$/);
        if (duration === null) return [];
        const ttl = Number(duration[1]) * (duration[2]?.startsWith("min") ? 60 : 3600);
        return Number.isSafeInteger(ttl) ? [[header, "cache_write_text", ttl] as const] : [];
      }),
    ];
    for (const row of table.rows) {
      const label = row[table.header.indexOf("Inference option")];
      const option = rowTier ? label?.match(/^(.+) \(Standard tier\)$/)?.[1] : label;
      if (label && !option)
        onPricingReconciliation?.({
          disposition: "unsupported",
          reason_code: "model_card_service_tier_scope_unresolved",
          sample: label,
        });
      if (!option) continue;
      const namedGeography = option.endsWith(" CRIS")
        ? bedrockProfileGeography(option.slice(0, -" CRIS".length))
        : undefined;
      const scope =
        option === "Global CRIS"
          ? "global"
          : option === "Geo CRIS" || namedGeography !== undefined
            ? "geo"
            : undefined;
      if (scope === undefined) {
        onPricingReconciliation?.({
          disposition: "unsupported",
          reason_code: "model_card_price_route_unrecognized",
          sample: option,
        });
        continue;
      }
      if (!access.deploymentTypes.has(scope)) continue;
      const geography =
        namedGeography ?? (geographies.size === 1 ? geographies.values().next().value : undefined);
      if (scope === "geo" && (geography === undefined || !geographies.has(geography))) {
        onPricingReconciliation?.({
          disposition: "unbound",
          reason_code:
            namedGeography === undefined
              ? "model_card_price_geo_ambiguous"
              : "model_card_price_geo_unbound",
          sample: option,
        });
        continue;
      }
      const parsed = columns.flatMap(([header, meter, ttl]): SourcePriceFact[] => {
        const index = table.header.indexOf(header);
        if (index < 0) return [];
        const raw = row[index] ?? "";
        const amount = raw.match(/^\$((?:0|[1-9]\d*)(?:\.\d+)?)$/)?.[1];
        if (amount === undefined) {
          onPricingReconciliation?.({
            disposition: "unsupported",
            reason_code: "model_card_price_row_unreadable",
            sample: `${option}: ${header}: ${raw}`,
          });
          return [];
        }
        return [
          {
            meter,
            price: amount,
            currency: "USD",
            unit: "million_tokens",
            conditions: {
              endpoint: "bedrock-runtime",
              deployment_scope: scope === "global" ? "global_cross_region" : "geo_cross_region",
              service_tier: "standard",
              ...(scope === "geo" && geography !== undefined ? { inference_geo: geography } : {}),
              ...(ttl === undefined ? {} : { cache_ttl_seconds: ttl }),
            },
            source_ref: sourceId,
            derived: false,
            raw_price: raw,
            raw_unit: "1 million tokens",
          },
        ];
      });
      const regions =
        blocks.length === 1 && !rowTier
          ? [undefined]
          : unique(
              card.availability
                .filter(
                  (item) =>
                    item.deploymentType === scope &&
                    (item.programmaticEndpoint === undefined ||
                      item.programmaticEndpoint === "bedrock-runtime") &&
                    item.region.startsWith("us-gov-") === (index === 1),
                )
                .map(({ region }) => region),
            );
      prices.push(
        ...regions.flatMap((region) =>
          region === undefined
            ? parsed
            : parsed.map((rate) => ({ ...rate, conditions: { ...rate.conditions, region } })),
        ),
      );
    }
  }
  const prose = content.replaceAll("**", "").replace(/\s+/g, " ");
  if (rowTier && bedrockSharedProfileTiers(content)) {
    const standard = prices.filter(
      ({ conditions }) =>
        conditions.deployment_scope === "global_cross_region" || conditions.inference_geo === "us",
    );
    for (const tier of ["flex", "batch"] as const)
      prices.push(
        ...standard.map((rate) => ({
          ...rate,
          conditions: { ...rate.conditions, service_tier: tier },
        })),
      );
  }
  const unrestricted = prose.match(
    /Priority is billed at (\d+(?:\.\d+)?) times the Standard per-token rate \([^)]*\) and Flex at (\d+(?:\.\d+)?) times the Standard rate \([^)]*\)\. Apply these multipliers to the Standard rates shown above\./,
  );
  const apiScoped = prose.match(
    /Priority is billed at (\d+(?:\.\d+)?)x the Standard per-token rate \([^)]*\) and Flex at (\d+(?:\.\d+)?)x the Standard rate \([^)]*\); apply these multipliers to whichever Standard base rate \(Global or US CRIS\) applies to your request\./,
  );
  const premiumScoped = prose.match(
    /Priority is billed at (\d+(?:\.\d+)?)x the Standard per-token rate \([^)]*\) and Flex at (\d+(?:\.\d+)?)x the Standard rate \([^)]*\); apply these multipliers to the Standard rates shown above\./,
  );
  const tierProse = card.serviceTierSection?.replace(/\s+/g, " ");
  const restrictedApis =
    tierProse?.includes(
      "Currently, only the Responses and Chat Completions APIs support service tiers. The Converse and Invoke APIs do not support service tiers and support only Standard on-demand inference.",
    ) === true;
  const allApis =
    tierProse?.includes(
      "supports service tiers on the Responses, Chat Completions, Converse, and `InvokeModel` APIs.",
    ) === true;
  const invokeWithoutConverse =
    tierProse?.includes(
      "Priority and Flex are available on the `Responses`, `Chat Completions`, and `Invoke` APIs only",
    ) === true && tierProse.includes("API supports Standard only.");
  const apiOperations = {
    Responses: "responses",
    "Chat Completions": "chat_completions",
    Converse: "converse",
    Invoke: "invoke_model",
  } as const;
  let tierApis: (keyof typeof apiOperations)[] | undefined;
  if (invokeWithoutConverse && !restrictedApis && !allApis)
    tierApis = ["Responses", "Chat Completions", "Invoke"];
  else if (!invokeWithoutConverse && restrictedApis !== allApis)
    tierApis = restrictedApis
      ? ["Responses", "Chat Completions"]
      : ["Responses", "Chat Completions", "Converse", "Invoke"];
  else if (!invokeWithoutConverse && !restrictedApis && apiScoped === null) tierApis = [];
  const multipliers = tierApis === undefined ? null : (apiScoped ?? premiumScoped ?? unrestricted);
  if (multipliers === null && prose.includes("Priority is billed at"))
    onPricingReconciliation?.({
      disposition: "unsupported",
      reason_code: "model_card_service_tier_scope_unresolved",
      sample: "Priority/Flex API applicability",
    });
  if (multipliers?.[1] !== undefined && multipliers[2] !== undefined && tierApis !== undefined) {
    const operations = tierApis.map((api) => apiOperations[api]);
    const covered = coversPriceDomain(card.runtimeApiDomain, new Set(tierApis))
      ? operations.map((value) => ({ dimension: "operation" as const, value }))
      : undefined;
    const scopes = operations.length && !covered ? operations : [undefined];
    const standard =
      apiScoped === null
        ? [...prices]
        : prices.filter(
            ({ conditions }) =>
              conditions.deployment_scope === "global_cross_region" ||
              conditions.inference_geo === "us",
          );
    for (const [tier, multiplier] of [
      ["priority", multipliers[1]],
      ["flex", multipliers[2]],
    ] as const)
      prices.push(
        ...standard.flatMap((rate) =>
          scopes.map((operation) => ({
            ...rate,
            price: multiplyDecimal(rate.price, multiplier),
            conditions: {
              ...rate.conditions,
              service_tier: tier,
              ...(operation === undefined ? {} : { operation }),
            },
            derived: true,
            ...(covered ? { covered_categories: covered } : {}),
            derivation: `${multiplier} × model-card Standard rate`,
            raw_price: undefined,
            raw_unit: "published service-tier multiplier",
          })),
        ),
      );
  }
  return prices;
}

function openAiCardRoute(
  card: Card,
  access: CardId,
  option: string,
  profiles: ReturnType<typeof bedrockGeoProfiles>,
  billingRegions?: ReadonlySet<string>,
):
  | {
      conditions: SourcePriceFact["conditions"];
      regions: Array<{ region: string; inference_geo?: string }>;
      unresolved?: boolean;
    }
  | undefined {
  const routeLabel = option
    .replace(
      /^(?:Regional|In-Region) \(bedrock-mantle in (us-east-1|US East \(N\. Virginia\))\)$/,
      "In-Region (us-east-1)",
    )
    .replace(/^Global CRIS \(bedrock-runtime\)$/, "Global CRIS")
    .replace(/^([A-Za-z]+) CRIS \(bedrock-runtime\)$/, "$1 Geo CRIS");
  const match = routeLabel.match(
    /^(In-Region|Mantle in-Region|Global CRIS|(?:([A-Za-z]+) )?Geo CRIS)(?: \(([^()]+)\))?$/,
  );
  if (match === null) return;
  const scope =
    match[1] === "In-Region" || match[1] === "Mantle in-Region"
      ? "in-region"
      : match[1] === "Global CRIS"
        ? "global"
        : "geo";
  const endpoint = scope === "in-region" ? "bedrock-mantle" : "bedrock-runtime";
  const [, , namedGeography, qualifier] = match;
  if (namedGeography !== undefined && qualifier !== undefined) return;
  const geoLabel = namedGeography ?? qualifier;
  const geographies = bedrockAliasGeographies(access.aliases);
  let geography: string | undefined;
  if (scope === "geo") {
    if (geographies.size === 0) return;
    if (geoLabel !== undefined) {
      geography =
        bedrockProfileGeography(geoLabel) ?? bedrockProfileGeography(geoLabel.toUpperCase());
      if (geography === undefined || !geographies.has(geography)) return;
    } else if (geographies.size === 1) geography = geographies.values().next().value;
  }
  if (scope === "global" && qualifier !== undefined) return;
  const namedRegion =
    scope === "in-region" && qualifier !== "bedrock-mantle" ? qualifier : undefined;
  if (namedRegion !== undefined && !/^[a-z]{2}(?:-[a-z0-9]+)+-\d$/.test(namedRegion)) return;
  const regions =
    !access.deploymentTypes.has(scope) || !access.endpoints.has(endpoint)
      ? []
      : [
          ...new Set(
            card.availability
              .filter(
                (item) =>
                  item.deploymentType === scope &&
                  (item.programmaticEndpoint === undefined ||
                    item.programmaticEndpoint === endpoint) &&
                  (namedRegion === undefined || item.region === namedRegion) &&
                  (billingRegions === undefined
                    ? !/^(?:us-gov-|cn-)/.test(item.region)
                    : billingRegions.has(item.region)),
              )
              .map(({ region }) => region),
          ),
        ].sort();
  const conditions = {
    endpoint,
    deployment_scope:
      scope === "in-region"
        ? "in_region"
        : scope === "geo"
          ? "geo_cross_region"
          : "global_cross_region",
    ...(geography === undefined ? {} : { inference_geo: geography }),
    ...(namedRegion === undefined ? {} : { region: namedRegion }),
  };
  if (
    scope === "global" &&
    regions.length === 0 &&
    billingRegions === undefined &&
    access.deploymentTypes.has("global") &&
    access.endpoints.has("bedrock-runtime")
  ) {
    const blocks = bedrockAvailabilityBlocks(cardProse(card.regionalSection ?? "")).filter(
      (block) => block.endpoint === "bedrock-runtime",
    );
    if (blocks.length === 1 && bedrockAvailabilityScope(blocks[0]?.body ?? "")?.global)
      return { conditions, regions: [], unresolved: true };
  }
  if (scope !== "geo" || geographies.size === 1 || regions.length === 0)
    return { conditions, regions: regions.map((region) => ({ region })) };

  const regionalGeographies = geoProfileSourceRegions(
    access.aliases,
    profiles,
    geography,
    card.availability,
  ).filter(({ region }) => regions.includes(region));
  if (regionalGeographies.length > 0)
    return { conditions, regions: uniqueCanonicalValues(regionalGeographies) };
}

function geoProfileSourceRegions(
  aliases: ReadonlySet<string>,
  profiles: ReturnType<typeof bedrockGeoProfiles>,
  geography?: string,
  availability: readonly BedrockAvailability[] = [],
): Array<{ region: string; inference_geo: string }> {
  return [...aliases].flatMap((id) => {
    const profile = profiles.get(id);
    if (!profiles.has(id)) {
      const soleGeography = bedrockSoleGeoProfile(id, aliases);
      if (soleGeography === undefined || (geography !== undefined && geography !== soleGeography))
        return [];
      return availability
        .filter(
          (item) =>
            item.deploymentType === "geo" &&
            (item.programmaticEndpoint === undefined ||
              item.programmaticEndpoint === "bedrock-runtime") &&
            item.region.startsWith("us-gov-") === (soleGeography === "us-gov") &&
            !item.region.startsWith("cn-"),
        )
        .map(({ region }) => ({ region, inference_geo: soleGeography }));
    }
    if (profile === undefined || (geography !== undefined && geography !== profile.geography))
      return [];
    let table: ReturnType<typeof markdownTable>;
    try {
      table = markdownTable(profile.body, ["Source Region", "Destination Regions"]);
    } catch {
      return [];
    }
    if (table === undefined) {
      if (!profile.body.includes("The Region you call is the source Region.")) return [];
      const overview = bedrockAvailabilityTable(profile.body);
      if (!overview) return [];
      return overview.rows.flatMap((row) => {
        const region = row[overview.region]?.match(/^([a-z]{2}(?:-[a-z0-9]+)+-\d)\b/)?.[1];
        return region !== undefined && bedrockAvailabilitySupported(row[overview.geo] ?? "")
          ? [{ region, inference_geo: profile.geography }]
          : [];
      });
    }
    const sourceIndex = table.header.indexOf("Source Region");
    return table.rows.flatMap((row) => {
      const region = row[sourceIndex]?.match(/^([a-z]{2}(?:-[a-z0-9]+)+-\d)\b/)?.[1];
      return region === undefined ? [] : [{ region, inference_geo: profile.geography }];
    });
  });
}

const openAiCardMeters = new Map<string, SourcePriceFact["meter"]>([
  ["Input", "input_text"],
  ["Output", "output_text"],
  ["Input — cache read", "cache_read_text"],
  ["Input — 30m cache write", "cache_write_text"],
  ["Input — 30-minute cache write", "cache_write_text"],
]);

function supportsUltrafast(card: Card, endpoint?: string) {
  return (
    card.apiEndpoints.some(
      (api) => api.name === "Responses" && (!endpoint || api.programmaticEndpoint === endpoint),
    ) &&
    cardProse(card.serviceTierSection ?? "")
      .replaceAll("**", "")
      .replace(/\s+/g, " ")
      .includes('To request it with the Responses API, set `"service_tier": "ultrafast"`.')
  );
}

function openAiModelCardPricing(
  card: Card,
  access: CardId,
  sourceId: string,
  onPricingReconciliation?: ParseInput["onPricingReconciliation"],
): { rates: SourcePriceFact[]; rawFacts: SourceRawPricingFact[] } {
  const rates: SourcePriceFact[] = [];
  const rawFacts: SourceRawPricingFact[] = [];
  if (card.pricingSection === undefined) return { rates, rawFacts };
  const content = cardProse(card.pricingSection);
  const profiles = bedrockGeoProfiles(cardProse(card.regionalSection ?? ""));
  const headings = [...content.matchAll(/^### ([^\n]+)$/gm)];
  const sections = headings.flatMap((heading, index) => {
    const name = heading[1] ?? "";
    const body = content.slice(heading.index + heading[0].length, headings[index + 1]?.index);
    const owned = markdownSection(content, 3, name) !== undefined;
    if (!/^AWS GovCloud \(US-(?:East|West|East and US-West)\)$/.test(name))
      return [{ name, body, owned }];
    const contexts = [...body.matchAll(/^#### ((?:Short|Long) context \([^\n]+\))$/gm)];
    return contexts.map((context, i) => ({
      name: `${name} — ${context[1]?.replace(/^[SL]/, (letter) => letter.toLowerCase())}`,
      body: body.slice(context.index + context[0].length, contexts[i + 1]?.index),
      owned: owned && markdownSection(body, 4, context[1] ?? "") !== undefined,
    }));
  });
  const intro = content.slice(0, headings[0]?.index).replaceAll("**", "");
  const standardOnly =
    /^[ \t]*All prices are in USD per 1 million tokens for the Standard tier\./m.test(intro);
  const knownUnit =
    standardOnly || /^[ \t]*All prices are in USD per 1 million tokens\./m.test(intro);
  for (const { name, body: block, owned } of sections) {
    const match = name.match(
      /^(?:(Standard|Ultrafast) — )?(Commercial Regions|AWS GovCloud \(US-(?:East|West|East and US-West)\))(?: —|,) (short|long) context \(([^()]*)\)$/,
    );
    if (match === null) continue;
    const billingRegions =
      match[2] === "Commercial Regions"
        ? undefined
        : new Set(
            match[2] === "AWS GovCloud (US-East)"
              ? ["us-gov-east-1"]
              : match[2] === "AWS GovCloud (US-West)"
                ? ["us-gov-west-1"]
                : ["us-gov-east-1", "us-gov-west-1"],
          );
    const tier = match[1] === "Ultrafast" ? "ultrafast" : "standard";
    const long = match[3] === "long";
    const count = match[4]?.match(
      long ? /^more than ([^\s]+) input tokens$/ : /^([^\s]+) input tokens or fewer$/,
    )?.[1];
    const threshold = count === undefined ? undefined : wholeTokenCount(count);
    const knownContext = threshold !== undefined && (!long || threshold < Number.MAX_SAFE_INTEGER);
    const context = !knownContext
      ? {}
      : long
        ? { context_min_tokens: threshold + 1 }
        : { context_max_tokens: threshold };
    let table: ReturnType<typeof markdownTable>;
    try {
      table = markdownTable(block, ["Inference option"]);
    } catch {
      table = undefined;
    }
    if (table === undefined) {
      rawFacts.push(
        rawPricingFact(
          sourceId,
          "model_card_price",
          "base_price",
          "unknown_applicability",
          { label: name, fragment: block.trim() || name },
          { service_tier: tier, ...context },
        ),
      );
      onPricingReconciliation?.({
        disposition: "unresolved",
        reason_code: "model_card_price_scope_unresolved",
        sample: name,
      });
      continue;
    }
    for (const row of table.rows) {
      const option = row[table.header.indexOf("Inference option")] ?? "";
      const route = openAiCardRoute(card, access, option, profiles, billingRegions);
      if (route?.regions.length === 0 && route.unresolved !== true) {
        onPricingReconciliation?.({
          disposition: "excluded",
          reason_code: "model_card_price_route_not_applicable",
          sample: `${name}: ${option}`,
        });
        continue;
      }
      const knownApi =
        tier === "standard" ||
        (route !== undefined && supportsUltrafast(card, route.conditions.endpoint));
      const scopeKnown =
        owned &&
        knownContext &&
        knownApi &&
        (match[1] !== undefined || standardOnly) &&
        route?.unresolved !== true &&
        route !== undefined;
      for (const [columnIndex, column] of table.header.entries()) {
        if (column === "Inference option") continue;
        const meter =
          openAiCardMeters.get(column) ??
          (column === "Input — cache write" && card.promptCacheTtl === 1800
            ? "cache_write_text"
            : undefined);
        const raw = row[columnIndex] ?? "";
        if (raw === "—") {
          onPricingReconciliation?.({
            disposition: "excluded",
            reason_code: "price_cell_not_available",
            sample: `${name}: ${column}`,
          });
          continue;
        }
        const price = raw.match(/^\$((?:0|[1-9]\d*)(?:\.\d+)?)$/)?.[1];
        const conditions: SourcePriceFact["conditions"] = {
          ...route?.conditions,
          service_tier: tier,
          ...context,
          ...(knownApi && tier === "ultrafast" ? { operation: "responses" } : {}),
          ...(meter === "cache_write_text" ? { cache_ttl_seconds: 1800 } : {}),
        };
        const reason = !knownUnit
          ? "unknown_unit"
          : !scopeKnown
            ? "unknown_applicability"
            : meter === undefined || table.header.filter((header) => header === column).length !== 1
              ? "unknown_meter"
              : price === undefined
                ? "unsupported_structure"
                : undefined;
        if (
          reason !== undefined ||
          meter === undefined ||
          price === undefined ||
          route === undefined
        ) {
          rawFacts.push(
            rawPricingFact(
              sourceId,
              `model_card_price:${meter ?? "unknown_meter"}`,
              "base_price",
              reason ?? "unsupported_structure",
              {
                label: `${name}: ${option}`,
                ...(price === undefined ? {} : { amount: price }),
                ...(knownUnit ? { denomination: "USD", unit: "1 million tokens" } : {}),
                fragment: `${column}: ${raw}`,
              },
              conditions,
            ),
          );
          onPricingReconciliation?.({
            disposition: reason === "unknown_applicability" ? "unresolved" : "unsupported",
            reason_code:
              reason === "unknown_applicability"
                ? "model_card_price_scope_unresolved"
                : "model_card_price_cell_unreadable",
            sample: `${name}: ${option}: ${column}`,
          });
          continue;
        }
        for (const scope of route.regions)
          rates.push({
            meter,
            price,
            currency: "USD",
            unit: "million_tokens",
            conditions: { ...conditions, ...scope },
            source_ref: sourceId,
            source_locator: { kind: "table", value: `${card.name}: ${name}: ${option}: ${column}` },
            derived: false,
            raw_price: raw,
            raw_unit: "1 million tokens",
          });
        onPricingReconciliation?.({
          disposition: "normalized",
          reason_code: "model_card_price_cell_bound",
        });
      }
    }
  }
  return { rates, rawFacts };
}

function cardAvailability(
  content: string | undefined,
  observedAt: string,
  retired: boolean,
  aliases: ReadonlySet<string>,
  globalEvidence: { body: string; cardUrl: string } | undefined,
): BedrockAvailability[] {
  if (content === undefined) throw new Error("Bedrock model card omitted Regional Availability");
  const availability: BedrockAvailability[] = [];
  const expiredGeoRegions = new Set<string>();
  for (const block of bedrockAvailabilityBlocks(content)) {
    const table = bedrockAvailabilityTable(block.body);
    if (table === undefined) {
      const scope =
        block.endpoint === "bedrock-runtime" ? bedrockAvailabilityScope(block.body) : undefined;
      if (scope !== undefined) {
        const profiles = bedrockGeoProfiles(cardProse(block.body));
        if (scope.geo)
          for (const { region } of geoProfileSourceRegions(aliases, profiles, "us"))
            availability.push({
              region,
              deploymentType: "geo",
              programmaticEndpoint: "bedrock-runtime",
            });
        if (scope.global && globalEvidence !== undefined)
          for (const region of bedrockModelGlobalRegions(
            globalEvidence.body,
            globalEvidence.cardUrl,
          ) ?? [])
            availability.push({
              region,
              deploymentType: "global",
              programmaticEndpoint: "bedrock-runtime",
            });
        continue;
      }
      throw new Error("Bedrock model card omitted its regional availability table");
    }
    const columns = [
      ["in-region", table.inRegion],
      ["geo", table.geo],
      ["global", table.global],
    ] as const;
    for (const cells of table.rows) {
      const region = plain(cells[table.region] ?? "").match(/^([a-z]{2}(?:-[a-z0-9]+)+-\d)\b/)?.[1];
      if (region === undefined) throw new Error("Bedrock regional availability omitted a region");
      for (const [deploymentType, column] of columns) {
        const raw = cells[column] ?? "";
        const datedEnd = raw.match(
          /^(?:EOL: (\d{4}-\d{2}-\d{2})|Legacy \(EOL: (\d{4}-\d{2}-\d{2})\))$/,
        );
        const endDate = datedEnd?.[1] ?? datedEnd?.[2];
        if (deploymentType === "geo" && endDate !== undefined && endDate <= observedAt.slice(0, 10))
          expiredGeoRegions.add(region);
        if (
          bedrockAvailabilitySupported(raw) ||
          (endDate !== undefined && endDate > observedAt.slice(0, 10))
        )
          availability.push({
            region,
            deploymentType,
            ...(block.endpoint === undefined ? {} : { programmaticEndpoint: block.endpoint }),
          });
      }
    }
  }
  // The dedicated GovCloud CRIS table is more specific than the cards' generic
  // overview, which still marks Geo unsupported. An explicit EOL remains final.
  const regional = cardProse(content);
  if (!retired && regional.includes("**US GovCloud CRIS**")) {
    const profiles = bedrockGeoProfiles(regional);
    for (const { region } of geoProfileSourceRegions(new Set(profiles.keys()), profiles, "us-gov"))
      if (
        region.startsWith("us-gov-") &&
        !expiredGeoRegions.has(region) &&
        !availability.some((item) => item.region === region && item.deploymentType === "geo")
      )
        availability.push({
          region,
          deploymentType: "geo",
          programmaticEndpoint: "bedrock-runtime",
        });
  }
  if (availability.length === 0 && !retired)
    throw new Error("Bedrock model card contained no regional availability");
  return availability;
}

function mantleRegions(documents: z.infer<typeof linkedBundleSchema>["documents"]): Set<string> {
  const regional = exactDocument(
    documents,
    "/bedrock/latest/userguide/endpoints-region-availability.md",
  );
  const endpoints = exactDocument(documents, "/bedrock/latest/userguide/endpoints.md");
  if (regional !== undefined || endpoints !== undefined) {
    if (regional === undefined || endpoints === undefined)
      throw new Error("Bedrock Mantle endpoint companions were incomplete");
    const endpointTable = markdownTable(endpoints, ["Endpoint", "Supported APIs"]);
    if (endpointTable === undefined)
      throw new Error("Bedrock inference endpoint table was missing");
    const mantle = endpointTable.rows.filter(
      (row) => row[endpointTable.header.indexOf("Endpoint")] === "bedrock-mantle.{region}.api.aws",
    );
    if (
      mantle.length !== 1 ||
      !mantle[0]?.[endpointTable.header.indexOf("Supported APIs")]?.includes(
        "[Responses API](inference-responses-api.md)",
      )
    )
      throw new Error("Bedrock Mantle endpoint template changed");
    const regions = new Set<string>();
    const seen = new Set<string>();
    for (const geography of regional.split(/^## /m).slice(1)) {
      const table = markdownTable(geography, ["Region", "bedrock-runtime", "bedrock-mantle"]);
      if (table === undefined)
        throw new Error("Bedrock endpoint geography omitted its region table");
      for (const row of table.rows) {
        const region = row[table.header.indexOf("Region")]?.match(
          /^([a-z]{2}(?:-[a-z0-9]+)+-\d) \([^)]+\)$/,
        )?.[1];
        const cell = row[table.header.indexOf("bedrock-mantle")] ?? "";
        if (region === undefined || seen.has(region) || !hasSupportDecision(cell))
          throw new Error("Invalid Bedrock Mantle regional support row");
        seen.add(region);
        if (supported(cell)) regions.add(region);
      }
    }
    if (regions.size === 0)
      throw new Error("Bedrock Mantle endpoint contained no supported regions");
    return regions;
  }
  const document = exactDocument(documents, "/bedrock/latest/userguide/inference-responses-api.md");
  if (document === undefined) throw new Error("Bedrock catalog omitted Mantle regions");
  const content = section(document, "Supported Regions and Endpoints");
  if (content === undefined) throw new Error("Bedrock Mantle guide omitted supported regions");
  const table = markdownTable(content, ["Region", "Endpoint"]);
  if (table === undefined) throw new Error("Bedrock Mantle guide omitted its region table");
  const { header } = table;
  const regionIndex = header.indexOf("Region");
  const endpointIndex = header.indexOf("Endpoint");
  const regions = new Set<string>();
  for (const cells of table.rows) {
    const region = cells[regionIndex];
    if (
      region === undefined ||
      !/^[a-z]{2}(?:-[a-z0-9]+)+-\d$/.test(region) ||
      cells[endpointIndex] !== `bedrock-mantle.${region}.api.aws`
    )
      throw new Error("Invalid Bedrock Mantle region row");
    regions.add(region);
  }
  if (regions.size === 0) throw new Error("Bedrock Mantle guide contained no regions");
  return regions;
}

function identityTokens(value: string, publisher = ""): string[] {
  const ignored = new Set([
    "amazon",
    "bedrock",
    "edition",
    "model",
    "instruct",
    "it",
    "pt",
    "chat",
    "input",
    "output",
  ]);
  const publisherTokens = new Set(
    publisher
      .replace(/([a-z])([A-Z])/g, "$1 $2")
      .toLowerCase()
      .replace(/[^a-z0-9]+/g, " ")
      .trim()
      .split(/\s+/),
  );
  const parts = value
    .replace(/\(Amazon Bedrock Edition\)/gi, "")
    .replace(/\\?\+/g, " plus ")
    .replace(/\b(\d+)\.0\b/g, "$1")
    .replace(/([a-z])([A-Z])/g, "$1 $2")
    .replace(/([a-z])([0-9])/gi, "$1 $2")
    .replace(/([0-9])([a-z])/gi, "$1 $2")
    .toLowerCase()
    .replace(/[^a-z0-9]+/g, " ")
    .trim()
    .split(/\s+/)
    .map((part) => (/^embeddings?$/.test(part) ? "embed" : part))
    .filter(
      (part) =>
        part !== "" &&
        part !== "v" &&
        part !== "g" &&
        !ignored.has(part) &&
        !publisherTokens.has(part),
    );
  const tokens: string[] = [];
  for (let index = 0; index < parts.length; index++) {
    const part = parts[index];
    if (part === undefined) continue;
    if (part === "multi" && parts[index + 1] === "modal") {
      tokens.push("multimodal");
      index++;
    } else {
      tokens.push(part);
    }
  }
  return tokens;
}

function identityKey(value: string, publisher = ""): string {
  return identityTokens(value, publisher).sort().join(":");
}

function cardIdentityKeys(
  name: string,
  publisher: string,
  cardIds: Map<string, CardId>,
): Set<string> {
  return new Set(
    [
      identityKey(name, publisher),
      ...[...cardIds.keys()].flatMap((id) => [
        identityKey(id.replace(/:\d+$/, ""), publisher),
        identityKey(id.replace(/-v\d+:\d+$/i, ""), publisher),
      ]),
    ].filter(Boolean),
  );
}

function parseCard(
  body: string,
  url: string,
  observedAt: string,
  onPricingReconciliation?: ParseInput["onPricingReconciliation"],
  compatibility?: string,
): Card {
  body = body.replaceAll("\r\n", "\n");
  const name = plain(body.match(/^# ([^\n]+)$/m)?.[1] ?? "");
  if (name === "") throw new Error("Bedrock model card omitted its name");
  const publisher = plain(body.match(/^## .*\)\s*([^—\n]+?)\s+—\s+/m)?.[1] ?? "");
  const details =
    markdownSection(body, 2, "Model Details") ?? markdownSection(body, 2, "Model details");
  const description = details
    ?.split("\n")
    .map((line) => line.trim())
    .find(
      (line) =>
        line !== "" &&
        !line.startsWith("<a ") &&
        !/^[-+*] /.test(line) &&
        !/^\*\*(?:Important|Note|Tip|Warning)\*\*$/.test(line),
    );
  const cardSupport = cardTable(body, onPricingReconciliation);
  const documentedResponsePath =
    body.match(/available on the `([^`]+)` path on the `bedrock-mantle` endpoint/i)?.[1] ??
    body.match(/On `bedrock-mantle`, this model is served at `\/([^`]+)`/i)?.[1];
  const responsePath =
    documentedResponsePath === undefined ||
    /^(?:[a-z0-9-]+\/)*v1\/responses$/.test(documentedResponsePath)
      ? documentedResponsePath
      : undefined;
  if (documentedResponsePath !== undefined && responsePath === undefined)
    onPricingReconciliation?.({
      disposition: "unsupported",
      reason_code: "model_card_response_path_unsupported",
      sample: `${name}: ${documentedResponsePath}`,
    });
  const openAiMantleBase =
    /On `bedrock-mantle`, both APIs use the `\/openai\/v1` base path, not `\/v1`/.test(body);
  const openAiRuntimeBase =
    /base_url=f"https:\/\/bedrock-runtime\.\{region\}\.amazonaws\.com\/openai\/v1"/.test(body) ||
    /On `bedrock-runtime`, the (?:OpenAI-compatible )?base URL is ["`]?https:\/\/bedrock-runtime\.\{region\}\.amazonaws\.com\/openai\/v1/.test(
      body,
    ) ||
    /Configure your client for the `bedrock-runtime` endpoint as follows:\s*\+ Use this base URL: `https:\/\/bedrock-runtime\.\{region\}\.amazonaws\.com\/openai\/v1`\./.test(
      body,
    );
  const apiEndpoints = cardSupport.apiEndpoints.flatMap((endpoint) => {
    if (endpoint.name !== "Responses" && endpoint.name !== "Chat Completions") return [endpoint];
    if (endpoint.programmaticEndpoint === "bedrock-runtime")
      return openAiRuntimeBase ? [{ ...endpoint, path: `openai/${endpoint.path}` }] : [endpoint];
    if (endpoint.programmaticEndpoint !== "bedrock-mantle") return [endpoint];
    if (endpoint.name === "Responses" && documentedResponsePath !== undefined)
      return responsePath === undefined ? [] : [{ ...endpoint, path: responsePath }];
    return openAiMantleBase ? [{ ...endpoint, path: `openai/${endpoint.path}` }] : [endpoint];
  });
  const cardIds = programmaticAccess(body, name, url);
  const programmaticEndpoints = new Set(
    [...cardIds.values()].flatMap(({ endpoints }) => [...endpoints]),
  );
  if (
    cardSupport.endpointEvidenceComplete &&
    (programmaticEndpoints.size !== cardSupport.modelEndpoints.size ||
      [...programmaticEndpoints].some((endpoint) => !cardSupport.modelEndpoints.has(endpoint)))
  )
    onPricingReconciliation?.({
      disposition: "unsupported",
      reason_code: "model_card_endpoint_mismatch",
      sample: name,
    });
  if (apiEndpoints.some(({ name: apiName }) => apiName === "Rerank"))
    for (const access of cardIds.values()) access.endpoints.add("bedrock-agent-runtime");
  const lifecycle = fact(body, "Model lifecycle")?.toLowerCase();
  const documentedStatus: ProviderModel["status"] = lifecycle?.startsWith("active")
    ? "active"
    : lifecycle?.startsWith("preview")
      ? "active"
      : lifecycle?.startsWith("legacy")
        ? "legacy"
        : "unknown";
  const releaseStage: ProviderModel["release_stage"] = lifecycle?.startsWith("preview")
    ? "preview"
    : "unknown";
  const eol = fact(body, "Model EOL date");
  const launchDate = fact(body, "Model launch date");
  let deprecatedAt: string | undefined;
  let retiredAt: string | undefined;
  try {
    if (eol?.startsWith("Legacy:"))
      deprecatedAt = exactHumanDate(eol.slice("Legacy:".length).trim(), "legacy date");
    else if (
      eol !== undefined &&
      eol !== "N/A" &&
      eol !== "Not announced." &&
      !eol.startsWith("No sooner than")
    )
      retiredAt = exactHumanDate(eol, "EOL date");
  } catch {
    onPricingReconciliation?.({
      disposition: "unsupported",
      reason_code: "model_card_date_unsupported",
      sample: `${name}: ${eol}`,
    });
  }
  let releaseDate: string | undefined;
  try {
    if (launchDate !== undefined) releaseDate = exactHumanDate(launchDate, "launch date");
  } catch {
    onPricingReconciliation?.({
      disposition: "unsupported",
      reason_code: "model_card_date_unsupported",
      sample: `${name}: ${launchDate}`,
    });
  }
  const status: ProviderModel["status"] =
    retiredAt !== undefined && retiredAt <= observedAt.slice(0, 10) ? "retired" : documentedStatus;
  const reasoning = fact(body, "Reasoning");
  const promptCache = /\*\*Prompt caching[^\n]*\*\*[\s\S]*?\n\| Yes \|/.test(
    section(body, "Capabilities and Features") ?? "",
  );
  const computerUse = /\*\*Computer use/.test(section(body, "Capabilities and Features") ?? "");
  const capabilities = {
    ...unknownCapabilities(),
    reasoning: reasoning?.startsWith("Supported") ? true : "unknown",
    prompt_cache: promptCache ? true : "unknown",
    effort_control: reasoning?.toLowerCase().includes("effort") ? true : "unknown",
    computer_use: computerUse ? true : "unknown",
  } satisfies ProviderModel["capabilities"];
  const limits: ProviderModel["limits"] = {};
  const context = tokens(fact(body, "Context window"));
  const outputLabel = fact(body, "Max output tokens");
  const output = tokens(outputLabel?.match(/^\d+K tokens \(([\d,]+)\)$/)?.[1] ?? outputLabel);
  if (context !== undefined) limits.context_tokens = context;
  if (output !== undefined) limits.max_output_tokens = output;
  const tasks = classifyModelTasks({
    modelId: cardIds.keys().next().value ?? name,
    name,
    rawType: undefined,
    modalities: cardSupport.modalities,
    fallback: "text_generation",
  });
  const regionalSection = bedrockRegionalSection(body);
  const caching = cardProse(markdownSection(body, 3, "Prompt caching") ?? "");
  return {
    name,
    publisher,
    description: description === undefined ? undefined : plain(description),
    ids: cardIds,
    modalities: cardSupport.modalities,
    apiEndpoints,
    runtimeApiDomain: cardSupport.runtimeApiDomain,
    availability: cardAvailability(
      regionalSection,
      observedAt,
      status === "retired",
      new Set([...cardIds.values()].flatMap((access) => [...access.aliases])),
      compatibility !== undefined && regionalSection?.includes("](models-region-compatibility.md)")
        ? { body: compatibility, cardUrl: url }
        : undefined,
    ),
    capabilities,
    limits,
    releaseDate,
    deprecatedAt,
    retiredAt,
    status,
    releaseStage,
    tasks,
    identityKeys: cardIdentityKeys(name, publisher, cardIds),
    pricingSection: markdownSection(body, 2, "Pricing"),
    promptCacheTtl: caching.includes(
      "Set `prompt_cache_options.ttl` to `30m`, the only supported TTL and the default.",
    )
      ? 1800
      : undefined,
    regionalSection,
    contextPricing: modelContextPricing(body),
    serviceTierSection:
      markdownSection(body, 2, "Service Tiers") ?? markdownSection(body, 2, "Service tiers"),
  };
}

function supplementalRerankCards(documents: BedrockDocuments): Card[] {
  const body = exactDocument(documents, "/bedrock/latest/userguide/rerank-supported.md");
  if (body === undefined) return [];
  const table = markdownTable(body, [
    "Provider",
    "Model",
    "Model ID",
    "Single-region model support",
  ]);
  if (table === undefined) return [];
  const providerIndex = table.header.indexOf("Provider");
  const modelIndex = table.header.indexOf("Model");
  const idIndex = table.header.indexOf("Model ID");
  const regionsIndex = table.header.indexOf("Single-region model support");
  return table.rows.flatMap((row): Card[] => {
    const publisher = plain(row[providerIndex] ?? "");
    const name = plain(row[modelIndex] ?? "");
    const id = plain(row[idIndex] ?? "");
    const regions = [...(row[regionsIndex] ?? "").matchAll(/[a-z]{2}(?:-[a-z0-9]+)+-\d/g)].map(
      ([region]) => region,
    );
    if (
      publisher === "" ||
      name === "" ||
      !modelIdSchema.safeParse(id).success ||
      regions.length === 0
    )
      return [];
    const ids = new Map<string, CardId>([
      [
        id,
        {
          aliases: new Set(),
          endpoints: new Set(["bedrock-agent-runtime"]),
          deploymentTypes: new Set(["in-region"]),
        },
      ],
    ]);
    return [
      {
        name,
        publisher,
        description: undefined,
        ids,
        modalities: { input: ["text"], output: ["text"] },
        apiEndpoints: [rerankApi],
        runtimeApiDomain: undefined,
        availability: regions.map((region) => ({ region, deploymentType: "in-region" })),
        capabilities: { ...unknownCapabilities(), streaming: false },
        limits: {},
        releaseDate: undefined,
        deprecatedAt: undefined,
        retiredAt: undefined,
        status: "active",
        releaseStage: "unknown",
        tasks: ["reranking"],
        identityKeys: cardIdentityKeys(name, publisher, ids),
        pricingSection: undefined,
        promptCacheTtl: undefined,
        regionalSection: undefined,
        contextPricing: { short: undefined, long: undefined, scoped: false },
        serviceTierSection: undefined,
      },
    ];
  });
}

function oneModel(cards: Card[]): Card | undefined {
  const first = cards[0];
  if (first === undefined) return undefined;
  const key = (card: Card) =>
    [...card.ids]
      .map(
        ([id, access]) =>
          `${id}:${[...access.endpoints].sort().join(",")}:${[...access.deploymentTypes].sort().join(",")}`,
      )
      .sort()
      .join("\0");
  const identity = key(first);
  return cards.every((card) => key(card) === identity) ? first : undefined;
}

function productModelMatcher(cards: Card[]) {
  const identities = new Map<string, Map<string, { key: string; tokens: string[] }>>();
  function identity(value: string, publisher = "") {
    let byValue = identities.get(publisher);
    if (byValue === undefined) {
      byValue = new Map();
      identities.set(publisher, byValue);
    }
    const existing = byValue.get(value);
    if (existing !== undefined) return existing;
    const tokens = identityTokens(value, publisher);
    const created = { key: [...tokens].sort().join(":"), tokens };
    byValue.set(value, created);
    return created;
  }
  return (label: string, usage: string): Card | undefined => {
    const displayMatches = cards.filter((card) => {
      const labelKey = identity(label, card.publisher).key;
      return labelKey !== "" && labelKey === identity(card.name, card.publisher).key;
    });
    if (displayMatches.length > 0) return oneModel(displayMatches);
    const usageModel = usage.match(
      /^[A-Z0-9]+-(.+?)-(?:input|output|cache|text|image|audio|video)(?:[-_]|$)/i,
    )?.[1];
    const matches = cards.filter((card) => {
      const labelKey = identity(label, card.publisher).key;
      if (labelKey !== "" && card.identityKeys.has(labelKey)) return true;
      // Native SKU labels can abbreviate the model while the usage type preserves
      // its full published name (including VL/BF16 and the parameter count).
      if (
        usageModel !== undefined &&
        !/ Latency Optimized$/i.test(label) &&
        identity(usageModel, card.publisher).key === identity(card.name, card.publisher).key
      )
        return true;
      return [...card.ids].some(([id]) => {
        const stem = id.replace(/^[^.]+\./, "").replace(/-v\d+:\d+$/i, "");
        const value = stem.replace(/[^a-z0-9]+/gi, "[-._:]?");
        return (
          value.length >= 8 &&
          new RegExp(
            `(?:^|[-:_.])${value}(?:$|[-:_.](?:mantle|input|output|cache|provisioned|reserved|batch|priority|flex|standard|text|image|audio|video))`,
            "i",
          ).test(usage)
        );
      });
    });
    if (matches.length > 0) return oneModel(matches);
    const rerankMatches = cards.filter((card) => {
      if (!card.tasks.includes("reranking")) return false;
      const source = new Set(identity(`${label} ${usage}`, card.publisher).tokens);
      const tokens = identity(card.name, card.publisher).tokens;
      return tokens.length > 0 && tokens.every((token) => source.has(token));
    });
    if (rerankMatches.length > 0) return oneModel(rerankMatches);
    if (identity(label).key !== "") return undefined;
    const familyMatches = cards.filter((card) => {
      const source = new Set(identity(`${label} ${usage}`, card.publisher).tokens);
      const family = new Set(identity(card.name, card.publisher).tokens);
      return family.size >= 2 && [...family].every((token) => source.has(token));
    });
    return oneModel(familyMatches);
  };
}

function meter(
  text: string,
  priceText: string,
  tasks: ModelTask[],
  unit: SourcePriceFact["unit"],
): SourcePriceFact["meter"] | undefined {
  if (/provisioned|reserved|model.?units|tokens per minute|tpm/.test(text))
    return "provisioned_throughput";
  if (/cache.?read/.test(text)) {
    if (/audio/.test(text)) return "cache_read_audio";
    if (/image/.test(text)) return "cache_read_image";
    return "cache_read_text";
  }
  if (/cache.?write/.test(text)) {
    if (/audio/.test(text)) return "cache_write_audio";
    if (/image/.test(text)) return "cache_write_image";
    return "cache_write_text";
  }
  if (tasks.includes("reranking") && /search|rerank|request/.test(text)) return "rerank_request";
  if ((unit === "request" || unit === "thousand_requests") && /grounding|tool/.test(text))
    return "tool_call";
  if (tasks.includes("embeddings")) {
    if (unit === "image") return "input_image";
    if (unit === "token" || unit === "thousand_tokens" || unit === "million_tokens")
      return "input_text";
    if (unit === "second" || unit === "minute") {
      if (priceText.includes("audio")) return "input_audio";
      if (priceText.includes("video")) return "input_video";
    }
    if (/input|token|second|minute|image|request|page/.test(text)) return "embedding";
  }
  if (tasks.includes("image_generation") && /output image|created.?image|per image/.test(text))
    return "image_generation";
  if (/output.*video|video.*output/.test(text)) return "output_video";
  if (/input.*video|video.*input/.test(text)) return "input_video";
  if (/output.*image|image.*output/.test(text)) return "output_image";
  if (/input.*image|image.*input/.test(text)) return "input_image";
  if (/output.*audio|audio.*output|speech.*output/.test(text)) return "output_audio";
  if (/input.*audio|audio.*input|speech understanding input/.test(text)) return "input_audio";
  if (/text output/.test(text)) return "output_text";
  if (/text input/.test(text)) return "input_text";
  if (/rerank/.test(text)) return "rerank_request";
  if (/output|response/.test(text)) return "output_text";
  if (/input|prompt/.test(text)) return "input_text";
  if (tasks.includes("image_generation") && /image/.test(text)) return "image_generation";
  if (tasks.includes("video_generation") && /video|second/.test(text)) return "video_generation";
}

// Marketplace labels both Standard and Ultrafast as on-demand. A new or
// contradictory token suffix must not fall through to that generic label.
function marketplaceTokenTier(attributes: Record<string, string>) {
  const usage = attributes.usagetype ?? "";
  if (
    attributes.provider !== "OpenAI" ||
    !/_(?:input|output|cache_read|cache_write)_tokens_/.test(usage)
  )
    return;
  const suffix = usage.match(
    /_tokens_(?:\d+[mh]_)?(?:long_ctx_)?(?:global_)?(standard|ultrafast)-Units$/,
  )?.[1];
  if (!suffix || (suffix === "ultrafast") !== / ultrafast$/i.test(attributes.inferenceType ?? ""))
    return null;
  return suffix;
}

function tier(attributes: Record<string, string>, text: string): string | undefined {
  const imageQuality = /(?:^|\s)(?:standard|premium)$/i.test(attributes.inferenceType ?? "");
  const value =
    `${attributes.service_tier ?? ""} ${attributes.feature ?? ""} ${imageQuality ? "" : text}`.toLowerCase();
  if (/provisioned.*6.?months?/.test(value)) return "provisioned_6_month";
  if (/provisioned.*1.?months?/.test(value)) return "provisioned_1_month";
  if (/provisioned.*no.?commit/.test(value)) return "provisioned_no_commit";
  if (/reserved[^a-z0-9]*3.?month|3.?month.*reserved/.test(value)) return "reserved_3_month";
  if (/reserved[^a-z0-9]*1.?month|1.?month.*reserved/.test(value)) return "reserved_1_month";
  if (/reserved/.test(value)) return "reserved";
  if (/batch/.test(value)) return "batch";
  if (/priority/.test(value)) return "priority";
  if (/flex/.test(value)) return "flex";
  if (/standard|on-demand/.test(value)) return "standard";
  if (
    /-(?:(?:input|output)-tokens|cache-(?:read|write)-input-token-count)-cross-region-global$/i.test(
      attributes.usagetype ?? "",
    )
  )
    return "standard";
}

function nativeTokenSpeed(attributes: Record<string, string>): string | undefined {
  if (attributes.feature !== "On-demand Inference") return;
  const usage = attributes.usagetype?.match(/-(?:input|output)-tokens(-latency-optimized)?$/i);
  if (usage) return usage[1] === undefined ? "standard" : "optimized";
}

function priceDeploymentType(text: string): DeploymentType {
  const lower = text.toLowerCase();
  if (/cross-region-global|[_ -]global(?:[_ -]|$)/.test(lower)) return "global";
  if (/cross-region-geo|[_ -]geo(?:[_ -]|$)/.test(lower)) return "geo";
  return "in-region";
}

function conditions(
  attributes: Record<string, string>,
  text: string,
  priceText: string,
  endpoint: string | undefined,
  rateMeter: SourcePriceFact["meter"],
): SourcePriceFact["conditions"] {
  const lower = text.toLowerCase();
  const deploymentType = priceDeploymentType(lower);
  const deploymentScope =
    deploymentType === "global"
      ? "global_cross_region"
      : deploymentType === "geo"
        ? "geo_cross_region"
        : "in_region";
  const serviceTier = tier(attributes, lower);
  const capacity = /input.*(?:tokens per minute|tpm)|inputtpm/.test(lower)
    ? "input_tokens_per_minute"
    : /output.*(?:tokens per minute|tpm)|outputtpm/.test(lower)
      ? "output_tokens_per_minute"
      : undefined;
  const modality =
    rateMeter === "embedding"
      ? ["audio", "image", "video", "text"].find((value) => priceText.includes(value))
      : undefined;
  const duration = lower.match(
    /cache.?write(?:[ _-]*(?:input|tokens?|token.?count))*[ _-]*(\d+)(m|h)(?=\b|_)/,
  );
  const ttl = /cache.?write/.test(lower)
    ? duration?.[1] !== undefined
      ? Number(duration[1]) * (duration[2] === "h" ? 3600 : 60)
      : /1h|1 hour/.test(lower)
        ? 3_600
        : 300
    : undefined;
  const inference = attributes.inferenceType ?? "";
  const sourceModality = attributes.modality
    ?.trim()
    .toLowerCase()
    .replace(/[^a-z0-9]+/g, "_");
  const operation =
    inference.match(/\b(T2I|I2I|T2V|I2V)\b/i)?.[1]?.toUpperCase() ??
    (rateMeter === "input_image" && sourceModality !== "image"
      ? sourceModality
      : /grounding/.test(lower)
        ? "grounding"
        : undefined);
  const resolution =
    (attributes.provider === "Luma AI" && attributes.model === "Ray v2"
      ? /(?:videoMediumFps|Ray-V2-Medfps-)(StandardRes|HdRes|HDRes)(?:-Units)?$/
          .exec(attributes.usagetype ?? "")?.[1]
          ?.replace(/^StandardRes$/, "Standard")
          .replace(/^(?:HdRes|HDRes)$/, "HD")
      : undefined) ??
    inference.match(/\b(512|1024|2048)\b/)?.[1] ??
    inference.match(/\b(SD|HD|FHD)\s+Resolution\b/i)?.[1]?.toUpperCase() ??
    attributes.imageresolution;
  const quality =
    inference.match(/\b(Standard|Premium)\b/i)?.[1]?.toLowerCase() ?? attributes.imagequality;
  const resolvedSpeed = /latency.?optimized/.test(lower)
    ? "optimized"
    : nativeTokenSpeed(attributes);
  return {
    ...(attributes.regionCode === undefined ? {} : { region: attributes.regionCode }),
    ...(endpoint === undefined ? {} : { endpoint }),
    ...(deploymentScope === undefined ? {} : { deployment_scope: deploymentScope }),
    ...(serviceTier === undefined ? {} : { service_tier: serviceTier }),
    ...(resolvedSpeed === undefined ? {} : { speed: resolvedSpeed }),
    ...(ttl === undefined ? {} : { cache_ttl_seconds: ttl }),
    ...(capacity === undefined ? {} : { capacity }),
    ...(modality === undefined ? {} : { modality }),
    ...(operation === undefined ? {} : { operation }),
    ...(resolution === undefined ? {} : { resolution }),
    ...(quality === undefined ? {} : { quality }),
  };
}

function pricingText(attributes: Record<string, string>, description: string): string {
  return `${attributes.inferenceType ?? ""} ${attributes.feature ?? ""} ${attributes.usagetype ?? ""} ${description}`.toLowerCase();
}

function rate(
  attributes: Record<string, string>,
  description: string,
  unit: string,
  price: string,
  effectiveDate: string | undefined,
  tasks: ModelTask[],
  sourceId: string,
  endpoint: BedrockModelEndpoint | undefined,
  context: SourcePriceFact["conditions"],
  vocabulary: ProviderAtomRegistryEntry[],
  locator: NonNullable<SourcePriceFact["source_locator"]>,
): SourcePriceFact | undefined {
  const text = pricingText(attributes, description);
  const priceText = `${attributes.inferenceType ?? ""} ${description}`.toLowerCase();
  let normalizedUnit: SourcePriceFact["unit"] | undefined;
  let normalizedPrice = price;
  let derivation: string | undefined;
  if (/^1k tokens$/i.test(unit)) {
    normalizedUnit = "million_tokens";
    normalizedPrice = scaleDecimal(price, 3);
    derivation = "source price per 1K tokens × 1,000";
  } else if (unit === "1M tokens" || (unit === "Units" && /million .*tokens?/.test(text))) {
    normalizedUnit = "million_tokens";
  } else if (/^search units?$/i.test(unit) || (unit === "Units" && /search.?units?/.test(text))) {
    normalizedUnit = "search_unit";
  } else if (unit === "Units" && /seconds?/.test(text)) {
    normalizedUnit = "second";
  } else if (unit === "Units" && /image.*(?:count|output)|created.?image/.test(text)) {
    normalizedUnit = "image";
  } else if (unit === "Units" && /requests?/.test(text)) {
    normalizedUnit = "request";
  } else if (/^(?:image|images processed|input images)$/i.test(unit)) {
    normalizedUnit = "image";
  } else if (unit === "seconds" || unit === "Second") {
    normalizedUnit = "second";
  } else if (unit === "video") {
    normalizedUnit = "video";
  } else if (unit === "Minutes Processed") {
    normalizedUnit = "minute";
  } else if (unit === "Pages Processed") {
    normalizedUnit = "page";
  } else if (unit === "Requests" || unit === "Text Requests") {
    normalizedUnit = "request";
  } else if (unit === "Per 1000 requests") {
    normalizedUnit = "thousand_requests";
  } else if (
    unit === "1K TPM Hour" ||
    (unit === "1M TPM Hour" && /per hour per 1k .*tpm/.test(text))
  ) {
    normalizedUnit = "thousand_tokens_per_minute_hour";
    if (unit === "1M TPM Hour")
      derivation = "source dimension description identifies a 1K TPM-hour capacity unit";
  } else if (unit === "Embeddings" && /input.?token.?count/.test(text)) {
    normalizedUnit = "token";
    derivation = "source dimension description identifies an input-token unit";
  } else if (unit === "hour" || unit === "hours" || (unit === "Units" && /hour/.test(text))) {
    normalizedUnit = "unit_hour";
  }
  if (normalizedUnit === undefined) return undefined;
  const observedMeter = meter(text, priceText, tasks, normalizedUnit);
  const finalMeter =
    observedMeter ??
    (normalizedUnit === "image" && tasks.includes("image_generation")
      ? "image_generation"
      : normalizedUnit === "second" || normalizedUnit === "video"
        ? "video_generation"
        : undefined);
  if (finalMeter === undefined) return undefined;
  const rateConditions = conditions(attributes, text, priceText, endpoint, finalMeter);
  const explicitText =
    (finalMeter === "input_text" || finalMeter === "output_text") &&
    /\btext[ _-]+(?:input|output)\b|\b(?:input|output)[ _-]+text\b/.test(priceText);
  const quantity =
    explicitText && ["token", "thousand_tokens", "million_tokens"].includes(normalizedUnit)
      ? bedrockModelQuantity(finalMeter, "token", {
          factors: [{ unit: { namespace: "kmodels", value: "token" }, power: 1 }],
        })
      : undefined;
  if (
    quantity !== undefined &&
    !vocabulary.some((atom) => atom.kind === "usage_signal" && atom.key === quantity.atom.key)
  )
    vocabulary.push(quantity.atom);
  return {
    meter: finalMeter,
    price: normalizedPrice,
    currency: "USD",
    unit: normalizedUnit,
    conditions: { ...rateConditions, ...context },
    ...(quantity === undefined
      ? {}
      : {
          charge_binding: {
            signal: quantity.signal,
            aggregation:
              rateConditions.service_tier === "batch" ? ("job" as const) : ("attempt" as const),
            observations: [
              {
                source_ref: sourceId,
                locator,
                raw: {
                  label: attributes.inferenceType ?? description,
                  fragment: description,
                  amount: price,
                  unit,
                },
              },
            ],
          },
        }),
    source_ref: sourceId,
    derived: derivation !== undefined,
    ...(derivation === undefined ? {} : { derivation }),
    raw_price: price,
    raw_unit: unit,
    ...(effectiveDate === undefined ? {} : { raw_validity: effectiveDate }),
  };
}

function priceTargets(
  card: Card,
  offerCode: BedrockOfferCode,
  usage: string,
  sharedGeo = false,
): { ids: string[]; endpoint: BedrockModelEndpoint | undefined } {
  const deploymentType = priceDeploymentType(usage);
  const lower = usage.toLowerCase();
  const reranking = card.tasks.includes("reranking");
  const onDemandToken = /token/.test(lower) && !/batch|reserved|provisioned|tpm/.test(lower);
  const marketplaceToken = offerCode === "AmazonBedrockFoundationModels" && onDemandToken;
  const endpointNeutral =
    !reranking &&
    (marketplaceToken ||
      (offerCode === "AmazonBedrockService" && onDemandToken && !lower.includes("mantle")));
  const endpoint = reranking
    ? "bedrock-agent-runtime"
    : offerCode === "AmazonBedrockFoundationModels" || !lower.includes("mantle")
      ? "bedrock-runtime"
      : "bedrock-mantle";
  const ids = [...card.ids]
    .filter(
      ([, value]) =>
        (value.deploymentTypes.has(deploymentType) ||
          (sharedGeo && value.deploymentTypes.has("geo"))) &&
        (marketplaceToken || value.endpoints.has(endpoint)),
    )
    .map(([id]) => id);
  return { ids, endpoint: endpointNeutral ? undefined : endpoint };
}

function addRate(rates: Map<string, SourcePriceFact>, next: SourcePriceFact): void {
  const key = rateKey(next);
  const sameScope = [...rates.values()].filter((current) => rateKey(current) === key);
  if (sameScope.some((current) => decimalsEqual(current.price, next.price))) return;
  rates.set(sameScope.length === 0 ? key : `${key}\0${next.price}\0${rates.size}`, next);
}

function rateKey(rate: SourcePriceFact): string {
  return `${rate.meter}:${rate.currency}:${rate.unit}:${JSON.stringify(rate.conditions)}`;
}

function setReviewedPageRate(
  rates: Map<string, SourcePriceFact>,
  next: SourcePriceFact,
  raw: SourceRawPricingFact[],
): boolean {
  const selected: SourcePriceFact = {
    ...next,
    resolution_policy: next.resolution_policy ?? "bedrock_public_pricing_page_over_price_list",
  };
  const key = rateKey(selected);
  const overlaps = [...rates].filter(
    ([, current]) =>
      rateKey(current) === key && current.resolution_policy !== selected.resolution_policy,
  );
  for (const [currentKey, current] of overlaps) {
    rates.delete(currentKey);
    if (!decimalsEqual(current.price, selected.price))
      raw.push(
        rawPricingFact(
          current.source_ref,
          `superseded_price_list:${current.meter}:${current.unit}`,
          "informational",
          "superseded_value",
          {
            amount: current.raw_price ?? current.price,
            denomination: current.currency,
            meter: current.meter,
            unit: current.raw_unit ?? current.unit,
            ...(current.source_locator === undefined
              ? {}
              : { fragment: current.source_locator.value }),
            ...(current.raw_validity === undefined ? {} : { validity: current.raw_validity }),
          },
          current.conditions,
          selected.resolution_policy,
        ),
      );
  }
  addRate(rates, selected);
  return overlaps.some(([, current]) => !decimalsEqual(current.price, next.price));
}

function mergeOptionalFact<T>(
  modelId: string,
  field: string,
  current: T | undefined,
  incoming: T | undefined,
): T | undefined {
  if (current === undefined) return incoming;
  if (incoming === undefined) return current;
  if (stableJson(current) !== stableJson(incoming))
    throw new Error(`Bedrock model ID ${modelId} has conflicting ${field}`);
  return current;
}

function mergeKnownFact<T extends string>(
  modelId: string,
  field: string,
  current: T,
  incoming: T,
  unknown: T,
): T {
  if (current === unknown) return incoming;
  if (incoming === unknown) return current;
  if (current !== incoming) throw new Error(`Bedrock model ID ${modelId} has conflicting ${field}`);
  return current;
}

function mergeCapability(
  modelId: string,
  field: string,
  current: boolean | "unknown",
  incoming: boolean | "unknown",
): boolean | "unknown" {
  if (current === "unknown") return incoming;
  if (incoming === "unknown") return current;
  if (current !== incoming)
    throw new Error(`Bedrock model ID ${modelId} has conflicting capability ${field}`);
  return current;
}

function mergeBedrockModels(current: ProviderModel, incoming: ProviderModel): ProviderModel {
  const modelId = current.model_id;
  if (current.uid !== incoming.uid || current.name !== incoming.name)
    throw new Error(`Bedrock model ID ${modelId} has conflicting identity`);
  const rates = new Map<string, SourcePriceFact>();
  for (const rate of [...current.price_facts, ...incoming.price_facts]) addRate(rates, rate);
  const endpoints = new Map(
    [...(current.api_endpoints ?? []), ...(incoming.api_endpoints ?? [])].map((endpoint) => [
      apiEndpointKey(endpoint),
      endpoint,
    ]),
  );
  const availability = new Map(
    [...(current.availability ?? []), ...(incoming.availability ?? [])].map((item) => [
      `${item.region}\0${item.deployment_type}`,
      item,
    ]),
  );
  const contextTokens = mergeOptionalFact(
    modelId,
    "context token limit",
    current.limits.context_tokens,
    incoming.limits.context_tokens,
  );
  const maxInputTokens = mergeOptionalFact(
    modelId,
    "maximum input token limit",
    current.limits.max_input_tokens,
    incoming.limits.max_input_tokens,
  );
  const maxOutputTokens = mergeOptionalFact(
    modelId,
    "maximum output token limit",
    current.limits.max_output_tokens,
    incoming.limits.max_output_tokens,
  );
  const embeddingDimensions = mergeOptionalFact(
    modelId,
    "embedding dimensions",
    current.limits.embedding_dimensions,
    incoming.limits.embedding_dimensions,
  );
  const embeddingDimensionRange = mergeOptionalFact(
    modelId,
    "embedding dimension range",
    current.limits.embedding_dimension_range,
    incoming.limits.embedding_dimension_range,
  );
  const recommendedEmbeddingDimensions = mergeOptionalFact(
    modelId,
    "recommended embedding dimensions",
    current.limits.recommended_embedding_dimensions,
    incoming.limits.recommended_embedding_dimensions,
  );
  const limits: ProviderModel["limits"] = {
    ...(contextTokens === undefined ? {} : { context_tokens: contextTokens }),
    ...(maxInputTokens === undefined ? {} : { max_input_tokens: maxInputTokens }),
    ...(maxOutputTokens === undefined ? {} : { max_output_tokens: maxOutputTokens }),
    ...(embeddingDimensions === undefined ? {} : { embedding_dimensions: embeddingDimensions }),
    ...(embeddingDimensionRange === undefined
      ? {}
      : { embedding_dimension_range: embeddingDimensionRange }),
    ...(recommendedEmbeddingDimensions === undefined
      ? {}
      : { recommended_embedding_dimensions: recommendedEmbeddingDimensions }),
  };
  return {
    ...current,
    description: mergeOptionalFact(
      modelId,
      "description",
      current.description,
      incoming.description,
    ),
    aliases: [...new Set([...current.aliases, ...incoming.aliases])].sort(),
    tasks: unique([...current.tasks, ...incoming.tasks]),
    api_endpoints:
      endpoints.size === 0
        ? undefined
        : [...endpoints.values()].sort((left, right) =>
            apiEndpointKey(left).localeCompare(apiEndpointKey(right)),
          ),
    modalities: {
      input: unique([...current.modalities.input, ...incoming.modalities.input]),
      output: unique([...current.modalities.output, ...incoming.modalities.output]),
    },
    capabilities: {
      reasoning: mergeCapability(
        modelId,
        "reasoning",
        current.capabilities.reasoning,
        incoming.capabilities.reasoning,
      ),
      tool_call: mergeCapability(
        modelId,
        "tool_call",
        current.capabilities.tool_call,
        incoming.capabilities.tool_call,
      ),
      structured_output: mergeCapability(
        modelId,
        "structured_output",
        current.capabilities.structured_output,
        incoming.capabilities.structured_output,
      ),
      streaming: mergeCapability(
        modelId,
        "streaming",
        current.capabilities.streaming,
        incoming.capabilities.streaming,
      ),
      batch: mergeCapability(
        modelId,
        "batch",
        current.capabilities.batch,
        incoming.capabilities.batch,
      ),
      prompt_cache: mergeCapability(
        modelId,
        "prompt_cache",
        current.capabilities.prompt_cache,
        incoming.capabilities.prompt_cache,
      ),
      fine_tuning: mergeCapability(
        modelId,
        "fine_tuning",
        current.capabilities.fine_tuning,
        incoming.capabilities.fine_tuning,
      ),
      citations: mergeCapability(
        modelId,
        "citations",
        current.capabilities.citations,
        incoming.capabilities.citations,
      ),
      code_execution: mergeCapability(
        modelId,
        "code_execution",
        current.capabilities.code_execution,
        incoming.capabilities.code_execution,
      ),
      context_management: mergeCapability(
        modelId,
        "context_management",
        current.capabilities.context_management,
        incoming.capabilities.context_management,
      ),
      effort_control: mergeCapability(
        modelId,
        "effort_control",
        current.capabilities.effort_control,
        incoming.capabilities.effort_control,
      ),
      computer_use: mergeCapability(
        modelId,
        "computer_use",
        current.capabilities.computer_use,
        incoming.capabilities.computer_use,
      ),
    },
    limits,
    release_date: mergeOptionalFact(
      modelId,
      "release date",
      current.release_date,
      incoming.release_date,
    ),
    deprecated_at: mergeOptionalFact(
      modelId,
      "deprecation date",
      current.deprecated_at,
      incoming.deprecated_at,
    ),
    retired_at: mergeOptionalFact(
      modelId,
      "retirement date",
      current.retired_at,
      incoming.retired_at,
    ),
    status: mergeKnownFact(modelId, "lifecycle", current.status, incoming.status, "unknown"),
    release_stage: mergeKnownFact(
      modelId,
      "release stage",
      current.release_stage,
      incoming.release_stage,
      "unknown",
    ),
    pricing_state: mergeKnownFact(
      modelId,
      "pricing status",
      current.pricing_state,
      incoming.pricing_state,
      "unknown",
    ),
    price_facts: [...rates.values()].sort((left, right) =>
      `${left.meter}:${JSON.stringify(left.conditions)}`.localeCompare(
        `${right.meter}:${JSON.stringify(right.conditions)}`,
      ),
    ),
    availability:
      availability.size === 0
        ? undefined
        : [...availability.values()].sort((left, right) =>
            `${left.deployment_type}\0${left.region}`.localeCompare(
              `${right.deployment_type}\0${right.region}`,
            ),
          ),
    source_refs: [...new Set([...current.source_refs, ...incoming.source_refs])].sort(),
  };
}

function cohereEmbedMarketplaceRates(body: string, sourceId: string): SourcePriceFact[] {
  const page = load(body);
  const title = page("title").text().trim();
  if (
    title !== "AWS Marketplace: Cohere Embed 4 Model (Amazon Bedrock Edition)" &&
    !(
      title === "Cohere Embed 4 Model (Amazon Bedrock Edition) | AWS Marketplace" &&
      page("h1").text().trim() === "Cohere Embed 4 Model (Amazon Bedrock Edition)"
    )
  )
    throw new Error("Bedrock Cohere Embed 4 Marketplace identity changed");
  const contexts = page("script#vike_pageContext")
    .map((_index, element) => page(element).text())
    .get();
  if (contexts.length !== 1 || contexts[0] === undefined)
    throw new Error("Bedrock Cohere Embed 4 Marketplace state was not unique");
  const context = marketplacePageContextSchema.parse(JSON.parse(contexts[0]));
  const queries = context.dehydratedState.queries.flatMap((query) => {
    const parsed = marketplaceQuerySchema.safeParse(query);
    return parsed.success ? [parsed.data] : [];
  });
  const pricingTerms = queries.flatMap((query) =>
    query.state.data.summary.terms.flatMap((term) => {
      const parsed = marketplacePricingTermSchema.safeParse(term);
      return parsed.success ? [parsed.data] : [];
    }),
  );
  if (pricingTerms.length === 0)
    throw new Error("Bedrock Cohere Embed 4 Marketplace pricing term was missing");
  const cardSets = new Map(
    pricingTerms.map((term) => {
      const cards = [...term.rateCards].sort((left, right) =>
        left.dimensionKey.localeCompare(right.dimensionKey),
      );
      return [stableJson(cards), cards] as const;
    }),
  );
  if (cardSets.size !== 1)
    throw new Error("Bedrock Cohere Embed 4 Marketplace pricing terms disagreed");
  const cards = [...cardSets.values()][0];
  if (cards === undefined)
    throw new Error("Bedrock Cohere Embed 4 Marketplace pricing term was missing");
  const keys = new Set<string>();
  const rates = cards.map((card): SourcePriceFact => {
    const isGlobal = card.dimensionKey.endsWith("_Global");
    if (isGlobal !== card.displayName.endsWith(" Global"))
      throw new Error("Bedrock Cohere Embed 4 Marketplace scope changed");
    if (card.description !== card.displayName)
      throw new Error("Bedrock Cohere Embed 4 Marketplace description changed");
    const region = card.dimensionLabels[0].value;
    const key = `${isGlobal ? "global" : "in-region"}:${region}`;
    if (keys.has(key)) throw new Error("Bedrock Cohere Embed 4 Marketplace duplicated a region");
    keys.add(key);
    return {
      meter: "input_text",
      price: card.price,
      currency: "USD",
      unit: "million_tokens",
      conditions: {
        region,
        deployment_scope: isGlobal ? "global_cross_region" : "in_region",
      },
      source_ref: sourceId,
      source_locator: {
        kind: "table",
        value: `prodview-j3fgisven2yrs:${card.dimensionKey}`,
      },
      derived: false,
      raw_price: card.price,
      raw_unit: card.displayName,
      resolution_policy: "bedrock_marketplace_product_page_over_price_list",
    };
  });
  return rates;
}

interface BedrockPriceDimension {
  dimension: z.infer<typeof priceDimensionSchema>;
  term: z.infer<typeof priceTermSchema>;
}

interface CommercialSpec {
  bookKey: string;
  bookName: string;
  resourceKey: string;
  offerKey: string;
  offerName: string;
  termKey: string;
}

interface CommercialBuilder {
  spec: CommercialSpec;
  rawFacts: SourceRawPricingFact[];
  terms: PriceRateTerm[];
}

interface BedrockPrices {
  modelRates: Map<string, SourcePriceFact[]>;
  modelRawFacts: Map<string, SourceRawPricingFact[]>;
  commercialFacts: SourceCommercialPricingFact[];
  vocabulary: ProviderAtomRegistryEntry[];
}

function slug(value: string): string {
  return value
    .normalize("NFKC")
    .trim()
    .toLowerCase()
    .replace(/[^a-z0-9]+/g, "-")
    .replace(/^-|-$/g, "");
}

function coreCommercialSpec(
  attributes: Record<string, string>,
  unit: string,
  modelRefs: string[] = [],
): CommercialSpec | undefined {
  const operation = attributes.operation ?? "";
  const feature = attributes.feature ?? "";
  const usage = attributes.usagetype ?? "";
  const service: readonly [string, string, string] | undefined =
    operation === "ApplyGuardrail" || operation === "InvokeGuardrailChecks"
      ? ["guardrails", "Guardrails", operation === "ApplyGuardrail" ? "apply" : "invoke-checks"]
      : feature === "Prompt Router"
        ? ["prompt-routing", "Intelligent Prompt Routing", "routing"]
        : modelRefs.length === 0 &&
            (feature === "Reranker" || /AmazonRerank.*searchunits/i.test(usage))
          ? ["reranking", "Bedrock Reranking", "rerank"]
          : /Bedrock-Websearch-Queries/i.test(usage)
            ? ["web-search", "Bedrock Web Search", "query"]
            : undefined;
  if (service === undefined) return;
  const [resourceKey, bookName, offerKey] = service;
  return {
    bookKey: `service:${resourceKey}`,
    bookName,
    resourceKey,
    offerKey,
    offerName: offerKey.replaceAll("-", " "),
    termKey: slug(attributes.policyType || feature || unit),
  };
}

function commercialSpec(
  offerCode: BedrockOfferCode,
  attributes: Record<string, string>,
  unit: string,
  modelRefs: string[] = [],
): CommercialSpec | undefined {
  return offerCode === "AmazonBedrock"
    ? coreCommercialSpec(attributes, unit, modelRefs)
    : undefined;
}

function outsideInvocationScope(attributes: Record<string, string>): boolean {
  return /custom|customization|training|storage|provisioned|reserved|model evaluation|prompt optimization|optimize.?prompt|flow execution|bedrockflows|invokeflow/i.test(
    [
      attributes.feature,
      attributes.featureType,
      attributes.inferenceType,
      attributes.operation,
      attributes.usagetype,
    ]
      .filter(Boolean)
      .join(" "),
  );
}

function commercialRawFact(
  offerCode: BedrockOfferCode,
  sku: string,
  attributes: Record<string, string>,
  dimension: z.infer<typeof priceDimensionSchema>,
  price: string,
  effectiveDate: string | undefined,
  termKey: string,
  sourceId: string,
): SourceRawPricingFact {
  const evidenceAttributes = new Set([
    "batch",
    "feature",
    "featureType",
    "inferenceType",
    "instanceType",
    "modality",
    "operation",
    "policyType",
    "resource",
    "strategy",
    "tier",
    "type",
    "usagetype",
  ]);
  const entries = [
    ["offer_code", offerCode],
    ["sku", sku],
    ...Object.entries(attributes).filter(([key]) => evidenceAttributes.has(key)),
  ]
    .filter((entry): entry is [string, string] => entry[1] !== undefined && entry[1] !== "")
    .sort(([left], [right]) => left.localeCompare(right));
  return {
    term_key: termKey,
    impact: "base_price",
    reason: "unsupported_structure",
    conditions: attributes.regionCode === undefined ? {} : { region: attributes.regionCode },
    source_ref: sourceId,
    raw: {
      label: `${offerCode}:${sku}`,
      amount: price,
      denomination: "USD",
      unit: dimension.unit,
      meter: termKey,
      ...(effectiveDate === undefined ? {} : { validity: effectiveDate }),
      conditions: entries.map(([dimensionName, value]) => ({
        dimension: dimensionName,
        value,
      })),
      fragment: dimension.description,
    },
  };
}

function addCommercialRate(
  builders: Map<string, CommercialBuilder>,
  spec: CommercialSpec,
  raw: SourceRawPricingFact,
  normalized: PriceRateTerm | undefined,
): void {
  const key = `${spec.bookKey}\0${spec.offerKey}\0${spec.termKey}`;
  const current = builders.get(key);
  if (current !== undefined) {
    if (stableJson(current.spec) !== stableJson(spec))
      throw new Error(`Bedrock commercial offer ${key} changed identity`);
    if (normalized === undefined) current.rawFacts.push(raw);
    else current.terms.push(normalized);
    return;
  }
  builders.set(key, {
    spec,
    rawFacts: normalized === undefined ? [raw] : [],
    terms: normalized === undefined ? [] : [normalized],
  });
}

function commercialFacts(
  builders: ReadonlyMap<string, CommercialBuilder>,
  sourceId: string,
): SourceCommercialPricingFact[] {
  return [...builders.values()].map(({ spec, rawFacts, terms }) => ({
    source_ref: sourceId,
    book_key: spec.bookKey,
    book_name: spec.bookName,
    resource_kind: "service",
    resource_key: spec.resourceKey,
    model_refs: [],
    offer_key: spec.offerKey,
    offer_name: spec.offerName,
    billing_mode: "usage",
    pricing_state: "numeric",
    price_facts: [],
    raw_price_facts: rawFacts,
    terms,
  }));
}
function productDimensions(
  list: z.infer<typeof priceListSchema>,
  sku: string,
  onPricingReconciliation?: (item: PricingReconciliationItem) => void,
  onRejected?: () => void,
): BedrockPriceDimension[] {
  const result: BedrockPriceDimension[] = [];
  for (const [termCode, termInput] of Object.entries(list.terms.OnDemand[sku] ?? {})) {
    const term = priceTermSchema.safeParse(termInput);
    if (!term.success) {
      onRejected?.();
      onPricingReconciliation?.({
        disposition: "unsupported",
        reason_code: "price_term_rejected",
        sample: `${list.offerCode}:${sku}:${termCode}`,
      });
      continue;
    }
    for (const [dimensionCode, dimensionInput] of Object.entries(term.data.priceDimensions)) {
      const dimension = priceDimensionSchema.safeParse(dimensionInput);
      if (!dimension.success) {
        onRejected?.();
        onPricingReconciliation?.({
          disposition: "unsupported",
          reason_code: "price_dimension_rejected",
          sample: `${list.offerCode}:${sku}:${dimensionCode}`,
        });
        continue;
      }
      result.push({ dimension: dimension.data, term: term.data });
    }
  }
  return result;
}

function parsePrices(
  documents: z.infer<typeof linkedBundleSchema>["documents"],
  cards: Card[],
  sourceId: string,
  pricingInputs: readonly SourcePricingInputFact[],
  onPricingReconciliation?: (item: PricingReconciliationItem) => void,
  onPricingDependencyFailure?: (url: string) => void,
): BedrockPrices {
  // Card identities stay fixed during price interpretation. Reuse normalization
  // across regional SKUs, then release it with this parse instead of the catalog.
  const matchModel = productModelMatcher(cards);
  const byId = new Map<string, Map<string, SourcePriceFact>>();
  const modelRawFacts = new Map<string, SourceRawPricingFact[]>();
  const rawFor = (id: string): SourceRawPricingFact[] => {
    const facts = modelRawFacts.get(id) ?? [];
    modelRawFacts.set(id, facts);
    return facts;
  };
  const commercial = new Map<string, CommercialBuilder>();
  const vocabulary: ProviderAtomRegistryEntry[] = [];
  let requiredDimensions = 0;
  let handledDimensions = 0;
  const unbound = new Set<string>();
  const unsupported = new Set<string>();
  const profileRegions = new Map<CardId, ReturnType<typeof geoProfileSourceRegions>>();
  const geoPrices = new Map<string, BedrockGeoPrice>();
  const standardGeoPricing = bedrockStandardGeoPricing(documents);
  for (const read of [bedrockNovaGeoPricing, bedrockAnthropicGeoPricing]) {
    try {
      for (const [key, price] of read(documents)) geoPrices.set(key, price);
    } catch (error) {
      onPricingReconciliation?.({
        disposition: "unsupported",
        reason_code: "optional_pricing_source_drifted",
        sample: `Geographic pricing: ${error instanceof Error ? error.message : String(error)}`,
      });
    }
  }
  const seenLists = new Set<string>();
  for (const document of documents) {
    const url = new URL(document.url);
    if (url.hostname !== "pricing.us-east-1.amazonaws.com") continue;
    const offer = url.pathname.match(
      /^\/offers\/v1\.0\/aws\/(AmazonBedrock|AmazonBedrockFoundationModels|AmazonBedrockService)\/current\/index\.json$/,
    )?.[1];
    const reject = (): void => {
      if (offer !== undefined) onPricingDependencyFailure?.(document.url);
      onPricingReconciliation?.({
        disposition: "unsupported",
        reason_code: "price_list_unsupported",
        sample: document.url,
      });
    };
    if (offer === undefined || seenLists.has(document.url)) {
      reject();
      continue;
    }
    seenLists.add(document.url);
    let value: unknown;
    try {
      value = JSON.parse(document.body);
    } catch {
      reject();
      continue;
    }
    const parsedList = priceListSchema.safeParse(value);
    if (!parsedList.success || parsedList.data.offerCode !== offer) {
      reject();
      continue;
    }
    const list = parsedList.data;
    for (const [sku, productInput] of Object.entries(list.products)) {
      const product = priceProductSchema.safeParse(productInput);
      if (!product.success) {
        onPricingDependencyFailure?.(document.url);
        onPricingReconciliation?.({
          disposition: "unsupported",
          reason_code: "price_product_rejected",
          sample: `${list.offerCode}:${sku}`,
        });
        continue;
      }
      const dimensions = productDimensions(list, sku, onPricingReconciliation, () =>
        onPricingDependencyFailure?.(document.url),
      );
      if (dimensions.length === 0) continue;
      const value = product.data;
      if (value.sku !== sku) {
        onPricingDependencyFailure?.(document.url);
        for (const { dimension } of dimensions)
          onPricingReconciliation?.({
            disposition: "unsupported",
            reason_code: "price_product_sku_mismatch",
            sample: `${list.offerCode}:${sku}:${dimension.description}`,
          });
        continue;
      }
      const attributes = value.attributes;
      const explicitLabel = attributes.model ?? attributes.titanModel ?? attributes.titanModelUnit;
      const usage = attributes.usagetype ?? "";
      const nativeLabel =
        explicitLabel ??
        (list.offerCode === "AmazonBedrockFoundationModels" ? (attributes.servicename ?? "") : "");
      const identityLabel =
        nativeTokenSpeed(attributes) === "optimized"
          ? nativeLabel.replace(/ Latency Optimized$/i, "")
          : nativeLabel;
      const excludedFromInvocation = outsideInvocationScope(attributes);
      const card = excludedFromInvocation ? undefined : matchModel(identityLabel, usage);
      requiredDimensions += dimensions.length;
      const modelRefs =
        card === undefined ? [] : [...card.ids.keys()].map((id) => `amazon-bedrock/${id}`);
      for (const { dimension, term } of dimensions) {
        const spec = commercialSpec(list.offerCode, attributes, dimension.unit, modelRefs);
        if (spec !== undefined) {
          const amount = dimension.pricePerUnit.USD;
          if (amount === undefined) {
            unsupported.add(`${spec.bookName}: ${dimension.unit}`);
            onPricingReconciliation?.({
              disposition: "unsupported",
              reason_code: "commercial_dimension_non_usd",
              sample: `${spec.bookName}: ${dimension.description}`,
            });
            continue;
          }
          const raw = commercialRawFact(
            list.offerCode,
            sku,
            attributes,
            dimension,
            amount,
            term.effectiveDate,
            spec.termKey,
            sourceId,
          );
          const normalized = bedrockServiceTerm({
            ...spec,
            amount,
            unit: dimension.unit,
            attributes,
            observation: {
              source_ref: sourceId,
              locator: { kind: "sku", value: `${list.offerCode}:${sku}` },
              raw: raw.raw,
            },
            inputs: pricingInputs,
            vocabulary,
          });
          addCommercialRate(commercial, spec, raw, normalized);
          handledDimensions++;
          onPricingReconciliation?.({
            disposition: normalized === undefined ? "unsupported" : "normalized",
            reason_code:
              normalized === undefined
                ? "commercial_unit_unsupported"
                : "commercial_dimension_bound",
          });
          continue;
        }
        const label = identityLabel || usage;
        if (excludedFromInvocation) {
          handledDimensions++;
          onPricingReconciliation?.({
            disposition: "excluded",
            reason_code: "price_dimension_outside_invocation_scope",
            sample: `${label}: ${dimension.description}`,
          });
          continue;
        }
        if (card === undefined) {
          handledDimensions++;
          onPricingReconciliation?.({
            disposition: "excluded",
            reason_code: "price_product_absent_from_current_catalog",
            sample: `${label}: ${dimension.description}`,
          });
          continue;
        }
        const target = priceTargets(card, list.offerCode, usage);
        const price = dimension.pricePerUnit.USD;
        if (price === undefined) {
          unsupported.add(`${label}: ${dimension.unit}`);
          onPricingReconciliation?.({
            disposition: "unsupported",
            reason_code: "non_usd_price_dimension",
            sample: `${label}: ${dimension.description}`,
          });
          continue;
        }
        const context = priceContext(
          card.contextPricing,
          pricingText(attributes, dimension.description),
        );
        const tokenTier =
          list.offerCode === "AmazonBedrockFoundationModels"
            ? marketplaceTokenTier(attributes)
            : undefined;
        const unknownTier =
          tokenTier === null ||
          (tokenTier === "ultrafast" && !supportsUltrafast(card, target.endpoint));
        const locator = {
          kind: "sku" as const,
          // Native rate codes already contain the complete SKU as their first component.
          value: dimension.rateCode?.startsWith(sku + ".")
            ? `${list.offerCode}:${dimension.rateCode}`
            : `${list.offerCode}:${sku}:${dimension.rateCode ?? dimension.description}`,
        };
        const parsed =
          context === undefined || unknownTier
            ? undefined
            : rate(
                attributes,
                dimension.description,
                dimension.unit,
                price,
                term.effectiveDate,
                card.tasks,
                sourceId,
                target.endpoint,
                tokenTier === "ultrafast"
                  ? { ...context, service_tier: "ultrafast", operation: "responses" }
                  : context,
                vocabulary,
                locator,
              );
        if (parsed === undefined) {
          unsupported.add(`${label}: ${dimension.unit}`);
          onPricingReconciliation?.({
            disposition: context === undefined || unknownTier ? "raw" : "unsupported",
            reason_code: unknownTier
              ? "model_card_service_tier_scope_unresolved"
              : context === undefined
                ? "price_context_scope_unresolved"
                : "price_dimension_unsupported",
            sample: `${label}: ${dimension.description}`,
          });
          const raw = commercialRawFact(
            list.offerCode,
            sku,
            attributes,
            dimension,
            price,
            term.effectiveDate,
            `unclassified:${sku}:${dimension.rateCode ?? "rate"}`,
            sourceId,
          );
          const scope = conditions(
            attributes,
            pricingText(attributes, dimension.description),
            `${attributes.inferenceType ?? ""} ${dimension.description}`.toLowerCase(),
            target.endpoint,
            "input_data",
          );
          if (unknownTier) delete scope.service_tier;
          for (const id of target.ids)
            rawFor(id).push({
              ...raw,
              reason: context === undefined || unknownTier ? "unknown_applicability" : raw.reason,
              conditions: scope,
            });
          continue;
        }
        if (parsed.meter === "provisioned_throughput") {
          handledDimensions++;
          onPricingReconciliation?.({
            disposition: "excluded",
            reason_code: "price_dimension_outside_invocation_scope",
            sample: `${label}: ${dimension.description}`,
          });
          continue;
        }
        const pagePrice =
          dimension.rateCode === undefined ? undefined : geoPrices.get(dimension.rateCode);
        const pageGeo =
          pagePrice !== undefined &&
          (parsed.conditions.endpoint === undefined ||
            parsed.conditions.endpoint === "bedrock-runtime") &&
          parsed.conditions.deployment_scope === "in_region" &&
          pagePrice.meter === parsed.meter &&
          pagePrice.tier === parsed.conditions.service_tier &&
          dimension.unit === pagePrice.unit &&
          parsed.conditions.cache_ttl_seconds === pagePrice.ttl &&
          (pagePrice.speed === undefined || parsed.conditions.speed === pagePrice.speed) &&
          decimalsEqual(pagePrice.price, price) &&
          pagePrice.labels.some((label) => matchModel(label, "") === card);
        // Owned Nova/Anthropic tables qualify their tariffs more narrowly. Other models
        // use the guide's Standard geographic tariff, never its Global discount.
        const standardGeo =
          pagePrice === undefined &&
          standardGeoPricing &&
          card.publisher !== "Anthropic" &&
          card.publisher !== "Amazon" &&
          parsed.conditions.deployment_scope === "in_region" &&
          parsed.conditions.service_tier === "standard" &&
          (parsed.conditions.endpoint === undefined ||
            parsed.conditions.endpoint === "bedrock-runtime") &&
          !/in[_ -]region/i.test(usage);
        const sharedGeo = pageGeo || standardGeo;
        if (pagePrice !== undefined && !pageGeo)
          onPricingReconciliation?.({
            disposition: "unbound",
            reason_code: "geo_rate_join_unresolved",
            sample: locator.value,
          });
        const scopedTarget = priceTargets(card, list.offerCode, usage, sharedGeo);
        if (scopedTarget.ids.length === 0) {
          handledDimensions++;
          unbound.add(`${label} (${usage})`);
          onPricingReconciliation?.({
            disposition: "unbound",
            reason_code: "price_dimension_target_unbound",
            sample: `${label}: ${dimension.description}`,
          });
          continue;
        }
        handledDimensions++;
        for (const id of scopedTarget.ids) {
          const rates = byId.get(id) ?? new Map<string, SourcePriceFact>();
          const access = card.ids.get(id);
          const region = parsed.conditions.region;
          let geo: ReturnType<typeof geoProfileSourceRegions> = [];
          if (sharedGeo && access?.endpoints.has("bedrock-runtime")) {
            let published = profileRegions.get(access);
            if (published === undefined) {
              published = geoProfileSourceRegions(
                access.aliases,
                bedrockGeoProfiles(cardProse(card.regionalSection ?? "")),
                undefined,
                card.availability,
              );
              profileRegions.set(access, published);
            }
            geo = published.filter(
              (scope) =>
                scope.region === region &&
                card.availability.some(
                  (item) =>
                    item.region === region &&
                    item.deploymentType === "geo" &&
                    (item.programmaticEndpoint === undefined ||
                      item.programmaticEndpoint === "bedrock-runtime"),
                ),
            );
          }
          const inRegion =
            (!sharedGeo && target.ids.includes(id)) ||
            (access?.deploymentTypes.has("in-region") === true &&
              card.availability.some(
                (item) =>
                  item.region === region &&
                  item.deploymentType === "in-region" &&
                  (item.programmaticEndpoint === undefined ||
                    access.endpoints.has(item.programmaticEndpoint)) &&
                  (parsed.conditions.endpoint === undefined ||
                    item.programmaticEndpoint === undefined ||
                    item.programmaticEndpoint === parsed.conditions.endpoint),
              ));
          if (inRegion) addRate(rates, { ...parsed, source_locator: locator });
          for (const scope of geo)
            addRate(rates, {
              ...parsed,
              conditions: {
                ...parsed.conditions,
                ...scope,
                endpoint: "bedrock-runtime",
                deployment_scope: "geo_cross_region",
              },
              source_locator: {
                kind: "table",
                value: `${pagePrice?.locator ?? bedrockCrossRegionPricingUrl} | ${locator.value}`,
              },
            });
          if (!inRegion && geo.length === 0) {
            const conditions = { ...parsed.conditions };
            delete conditions.deployment_scope;
            rawFor(id).push({
              ...commercialRawFact(
                list.offerCode,
                sku,
                attributes,
                dimension,
                price,
                term.effectiveDate,
                `unresolved_geo:${parsed.meter}`,
                sourceId,
              ),
              reason: "unknown_applicability",
              conditions,
            });
          }
          onPricingReconciliation?.({
            disposition: inRegion || geo.length > 0 ? "normalized" : "raw",
            reason_code:
              inRegion || geo.length > 0 ? "price_dimension_bound" : "geo_source_region_unresolved",
          });
          byId.set(id, rates);
        }
      }
    }
  }
  const cohereMarketplace = documents.filter((document) => {
    const url = new URL(document.url);
    return (
      url.hostname === "aws.amazon.com" && url.pathname === "/marketplace/pp/prodview-j3fgisven2yrs"
    );
  });
  if (cohereMarketplace.length > 1)
    onPricingReconciliation?.({
      disposition: "unsupported",
      reason_code: "optional_pricing_source_duplicated",
      sample: "Cohere Embed 4 Marketplace",
    });
  const marketplaceDocument = cohereMarketplace[0];
  if (marketplaceDocument !== undefined) {
    try {
      const id = "cohere.embed-v4:0";
      if (!cards.some((card) => card.ids.has(id)))
        throw new Error("Cohere Embed 4 Marketplace model was not callable");
      const marketplaceRates = cohereEmbedMarketplaceRates(marketplaceDocument.body, sourceId);
      requiredDimensions += marketplaceRates.length;
      handledDimensions += marketplaceRates.length;
      const rates = byId.get(id) ?? new Map<string, SourcePriceFact>();
      for (const marketplaceRate of marketplaceRates) {
        const overrodePriceList = setReviewedPageRate(rates, marketplaceRate, rawFor(id));
        onPricingReconciliation?.({
          disposition: "normalized",
          reason_code: overrodePriceList
            ? "marketplace_product_rate_overrode_price_list"
            : "marketplace_product_rate_bound",
        });
      }
      byId.set(id, rates);
    } catch (error) {
      onPricingReconciliation?.({
        disposition: "unsupported",
        reason_code: "optional_pricing_source_drifted",
        sample: `Cohere Embed 4 Marketplace: ${error instanceof Error ? error.message : String(error)}`,
      });
    }
  }
  const publicPages = documents.filter(({ url }) => {
    const parsed = new URL(url);
    return parsed.hostname === "aws.amazon.com" && parsed.pathname === "/bedrock/pricing/";
  });
  if (publicPages.length > 1)
    onPricingReconciliation?.({
      disposition: "unsupported",
      reason_code: "optional_pricing_source_duplicated",
      sample: "Bedrock public pricing page",
    });
  const publicPage = publicPages[0];
  if (publicPage !== undefined) {
    try {
      const page = load(publicPage.body);
      const openAiHeading = page("h2#OpenAI").first();
      const openAiPanel = openAiHeading.closest("li[role='tabpanel']");
      const frontierPanel = openAiHeading
        .nextAll(".lb-tabs")
        .first()
        .find("li[role='tabpanel']")
        .first();
      const openAi = frontierPanel.length === 0 ? openAiPanel : frontierPanel;
      if (openAi.length === 0) throw new Error("Bedrock pricing page omitted the OpenAI panel");
      const regionNames = new Map([
        ["US East (N. Virginia)", "us-east-1"],
        ["US East (Ohio)", "us-east-2"],
        ["US West (Oregon)", "us-west-2"],
        ["AWS GovCloud (US-West)", "us-gov-west-1"],
      ]);
      let reviewedTables = 0;
      openAi.find("table").each((_tableIndex, table) => {
        const rows = page(table).find("tr");
        const rowCells = (index: number): string[] =>
          rows
            .eq(index)
            .children("th,td")
            .map((_cellIndex, cell) => page(cell).text().replace(/\s+/g, " ").trim())
            .get();
        let headers = rowCells(0);
        let dataRows = rows.slice(1);
        let contextConditions: Array<
          { label: string; contextMinTokens?: number; contextMaxTokens?: number } | undefined
        > = headers.map(() => undefined);
        const secondHeaders = rowCells(1);
        if (headers[0] === "" && secondHeaders[0] === "OpenAI models") {
          const groups = rows
            .eq(0)
            .children("th,td")
            .map((_cellIndex, cell) => ({
              label: page(cell).text().replace(/\s+/g, " ").trim(),
              colspan: Number(page(cell).attr("colspan") ?? "1"),
            }))
            .get();
          if (
            groups.length !== 3 ||
            groups[0]?.label !== "" ||
            groups[0].colspan !== 1 ||
            !groups.every(({ colspan }) => Number.isInteger(colspan) && colspan > 0)
          )
            throw new Error("Bedrock OpenAI pricing context header changed");
          const short = groups[1]?.label.match(/^Short Context Window \((\d+(?:\.\d+)?[KM])\)$/);
          const long = groups[2]?.label.match(/^Long Context Window \((\d+(?:\.\d+)?[KM])\)$/);
          const shortMaximum = tokens(short?.[1]);
          const longMaximum = tokens(long?.[1]);
          if (
            shortMaximum === undefined ||
            longMaximum === undefined ||
            shortMaximum >= longMaximum
          )
            throw new Error("Bedrock OpenAI pricing context ranges changed");
          contextConditions = groups.flatMap(({ label, colspan }, index) =>
            Array.from({ length: colspan }, () =>
              index === 0
                ? undefined
                : index === 1
                  ? { label, contextMaxTokens: shortMaximum }
                  : {
                      label,
                      contextMinTokens: shortMaximum + 1,
                      contextMaxTokens: longMaximum,
                    },
            ),
          );
          if (contextConditions.length !== secondHeaders.length)
            throw new Error("Bedrock OpenAI pricing context columns changed");
          headers = secondHeaders;
          dataRows = rows.slice(2);
        }
        if (
          headers[0] !== "OpenAI models" ||
          !headers.includes("Price per 1M input tokens") ||
          !headers.includes("Price per 1M output tokens")
        )
          return;
        reviewedTables++;
        const regionText = page(table)
          .parent()
          .prevAll(".lb-rtxt")
          .first()
          .text()
          .replace(/\s+/g, " ")
          .trim()
          .replace(/^Regions?:\s*/i, "");
        const regions = [...regionNames]
          .filter(([label]) => regionText.includes(label))
          .map(([, region]) => region);
        if (regions.length === 0)
          throw new Error(`Unsupported Bedrock OpenAI pricing region: ${regionText}`);
        const rateColumns = headers.flatMap((header, index) => {
          const meter: SourcePriceFact["meter"] | undefined =
            header === "Price per 1M input tokens"
              ? "input_text"
              : /Price per 1M input tokens \((?:30m )?cache write\)/.test(header)
                ? "cache_write_text"
                : header === "Price per 1M input tokens (cache read)" ||
                    header === "Price per 1M cached input tokens"
                  ? "cache_read_text"
                  : header === "Price per 1M output tokens"
                    ? "output_text"
                    : undefined;
          return meter === undefined
            ? []
            : [
                {
                  index,
                  meter,
                  cacheTtl: header.includes("30m cache write") ? 1_800 : undefined,
                  context: contextConditions[index],
                },
              ];
        });
        dataRows.each((_rowIndex, row) => {
          const cells = page(row)
            .children("th,td")
            .map((_index, cell) => page(cell).text().replace(/\s+/g, " ").trim())
            .get();
          const label = cells[0];
          if (label === undefined || label === "") return;
          const card = matchModel(label, "");
          const ids =
            card === undefined
              ? []
              : [...card.ids]
                  .filter(([, access]) => access.deploymentTypes.has("in-region"))
                  .map(([id]) => id);
          for (const column of rateColumns) {
            const raw = cells[column.index] ?? "";
            if (raw === "-" || raw === "N/A") {
              onPricingReconciliation?.({
                disposition: "excluded",
                reason_code: "price_cell_not_available",
                sample: `${label}: ${headers[column.index] ?? column.meter}`,
              });
              continue;
            }
            requiredDimensions++;
            if (card === undefined || ids.length === 0) {
              handledDimensions++;
              unbound.add(label);
              onPricingReconciliation?.({
                disposition: "unbound",
                reason_code: "pricing_page_model_unbound",
                sample: label,
              });
              continue;
            }
            const amount = raw.match(/^\$\s*(\d+(?:\.\d+)?)$/)?.[1];
            if (amount === undefined) {
              unsupported.add(`${label}: ${raw}`);
              onPricingReconciliation?.({
                disposition: "unsupported",
                reason_code: "pricing_page_amount_unsupported",
                sample: `${label}: ${raw}`,
              });
              continue;
            }
            handledDimensions++;
            let overrodePriceList = false;
            for (const id of ids) {
              const rates = byId.get(id) ?? new Map<string, SourcePriceFact>();
              for (const region of regions)
                overrodePriceList =
                  setReviewedPageRate(
                    rates,
                    {
                      meter: column.meter,
                      price: amount,
                      currency: "USD",
                      unit: "million_tokens",
                      conditions: {
                        region,
                        deployment_scope: "in_region",
                        service_tier: "standard",
                        ...(column.context?.contextMinTokens === undefined
                          ? {}
                          : { context_min_tokens: column.context.contextMinTokens }),
                        ...(column.context?.contextMaxTokens === undefined
                          ? {}
                          : { context_max_tokens: column.context.contextMaxTokens }),
                        ...(column.cacheTtl === undefined
                          ? {}
                          : { cache_ttl_seconds: column.cacheTtl }),
                      },
                      source_ref: sourceId,
                      derived: false,
                      raw_price: raw,
                      raw_unit:
                        column.context === undefined
                          ? headers[column.index]
                          : `${column.context.label}: ${headers[column.index] ?? column.meter}`,
                    },
                    rawFor(id),
                  ) || overrodePriceList;
              byId.set(id, rates);
            }
            onPricingReconciliation?.({
              disposition: "normalized",
              reason_code: overrodePriceList
                ? "pricing_page_cell_overrode_price_list"
                : "pricing_page_cell_bound",
            });
          }
        });
      });
      if (reviewedTables === 0)
        onPricingReconciliation?.({
          disposition: "unsupported",
          reason_code: "optional_pricing_source_drifted",
          sample: "Bedrock public pricing page: contained no reviewed OpenAI model tables",
        });

      const stability = page("h2#Stability_AI").first().closest("li[role='tabpanel']");
      if (stability.length === 0)
        throw new Error("Bedrock pricing page omitted the Stability AI panel");
      let stabilityTables = 0;
      stability.find("table").each((_tableIndex, table) => {
        const rows = page(table).find("tr");
        const headers = rows
          .first()
          .children("th,td")
          .map((_index, cell) => page(cell).text().replace(/\s+/g, " ").trim())
          .get();
        if (
          headers[0] !== "Stability AI Image Services" ||
          headers[1] !== "Price per generation for each model"
        )
          return;
        stabilityTables++;
        const regions = ["us-east-1", "us-east-2", "us-west-2"];
        rows.slice(1).each((_rowIndex, row) => {
          const cells = page(row)
            .children("th,td")
            .map((_index, cell) => page(cell).text().replace(/\s+/g, " ").trim())
            .get();
          const label = cells[0];
          const raw = cells[1];
          if (label === undefined || label === "" || raw === undefined || raw === "") return;
          requiredDimensions++;
          const card = matchModel(label, "");
          const ids =
            card === undefined
              ? []
              : [...card.ids]
                  .filter(
                    ([, access]) =>
                      access.endpoints.has("bedrock-runtime") && access.deploymentTypes.has("geo"),
                  )
                  .map(([id]) => id);
          if (card === undefined || ids.length === 0) {
            handledDimensions++;
            unbound.add(label);
            onPricingReconciliation?.({
              disposition: "unbound",
              reason_code: "pricing_page_model_unbound",
              sample: label,
            });
            return;
          }
          const amount = raw.match(/^\$\s*(\d+(?:\.\d+)?)$/)?.[1];
          if (amount === undefined) {
            unsupported.add(`${label}: ${raw}`);
            onPricingReconciliation?.({
              disposition: "unsupported",
              reason_code: "pricing_page_amount_unsupported",
              sample: `${label}: ${raw}`,
            });
            return;
          }
          handledDimensions++;
          let overrodePriceList = false;
          for (const id of ids) {
            const rates = byId.get(id) ?? new Map<string, SourcePriceFact>();
            for (const region of regions)
              overrodePriceList =
                setReviewedPageRate(
                  rates,
                  {
                    meter: "image_generation",
                    price: amount,
                    currency: "USD",
                    unit: "image",
                    conditions: {
                      region,
                      deployment_scope: "geo_cross_region",
                      service_tier: "standard",
                    },
                    source_ref: sourceId,
                    derived: false,
                    raw_price: raw,
                    raw_unit: headers[1],
                  },
                  rawFor(id),
                ) || overrodePriceList;
            byId.set(id, rates);
          }
          onPricingReconciliation?.({
            disposition: "normalized",
            reason_code: overrodePriceList
              ? "pricing_page_cell_overrode_price_list"
              : "pricing_page_cell_bound",
          });
        });
      });
      if (stabilityTables !== 1)
        throw new Error(
          `Bedrock pricing page contained ${stabilityTables} reviewed Stability AI tables`,
        );
    } catch (error) {
      onPricingReconciliation?.({
        disposition: "unsupported",
        reason_code: "optional_pricing_source_drifted",
        sample: `Bedrock public pricing page: ${error instanceof Error ? error.message : String(error)}`,
      });
    }
  }
  if (requiredDimensions === 0 || handledDimensions !== requiredDimensions)
    onPricingReconciliation?.({
      disposition: "unbound",
      reason_code: "pricing_interpretation_partial",
      sample: formatPricingInterpretationSample(
        handledDimensions,
        requiredDimensions,
        unbound,
        unsupported,
      ),
    });
  return {
    modelRawFacts,
    modelRates: new Map(
      [...byId].map(([id, rates]) => [
        id,
        [...rates.values()].sort((left, right) =>
          `${left.meter}:${JSON.stringify(left.conditions)}`.localeCompare(
            `${right.meter}:${JSON.stringify(right.conditions)}`,
          ),
        ),
      ]),
    ),
    commercialFacts: commercialFacts(commercial, sourceId),
    vocabulary,
  };
}

export function formatPricingInterpretationSample(
  handledDimensions: number,
  requiredDimensions: number,
  unbound: ReadonlySet<string>,
  unsupported: ReadonlySet<string>,
): string {
  return `${handledDimensions}/${requiredDimensions}; unbound: ${[...unbound].slice(0, 5).join(", ") || "none"}; unsupported: ${[...unsupported].slice(0, 5).join(", ") || "none"}`.slice(
    0,
    256,
  );
}

export function parseBedrockCatalog(input: ParseInput): SourceParseResult {
  if (input.source.extractor.kind !== "bedrock-catalog")
    throw new Error("Bedrock catalog parser received the wrong extractor");
  const bundle = linkedBundleSchema.parse(JSON.parse(input.body));
  let supportedMantleRegions = new Set<string>();
  try {
    supportedMantleRegions = mantleRegions(bundle.documents);
  } catch (error) {
    input.onPricingReconciliation?.({
      disposition: "unsupported",
      reason_code: "optional_catalog_source_drifted",
      sample: `Bedrock Mantle: ${error instanceof Error ? error.message : String(error)}`,
    });
  }
  const compatibility = bundle.documents.filter(
    (document) =>
      document.url ===
      "https://docs.aws.amazon.com/bedrock/latest/userguide/models-region-compatibility.md",
  );
  const compatibilityBody = compatibility.length === 1 ? compatibility[0]?.body : undefined;
  const cards = bundle.documents
    .filter((document) => {
      const url = new URL(document.url);
      return (
        url.hostname === "docs.aws.amazon.com" &&
        /^\/bedrock\/latest\/userguide\/model-card-[a-z0-9-]+\.md$/.test(url.pathname)
      );
    })
    .flatMap((document): Card[] => {
      try {
        return [
          parseCard(
            document.body,
            document.url,
            input.observedAt,
            input.onPricingReconciliation,
            compatibilityBody,
          ),
        ];
      } catch (error) {
        input.onContractFinding?.(contractExtensionEvidence([`/model-card/${document.url}`]));
        input.onPricingReconciliation?.({
          disposition: "excluded",
          reason_code: "model_card_unsupported",
          sample: `${document.url}: ${error instanceof Error ? error.message : String(error)}`,
        });
        return [];
      }
    });
  try {
    const known = new Set(cards.flatMap(({ ids }) => [...ids.keys()]));
    cards.push(
      ...supplementalRerankCards(bundle.documents).filter(
        ({ ids }) => ![...ids.keys()].some((id) => known.has(id)),
      ),
    );
  } catch (error) {
    input.onPricingReconciliation?.({
      disposition: "unsupported",
      reason_code: "optional_catalog_source_drifted",
      sample: `Bedrock rerank inventory: ${error instanceof Error ? error.message : String(error)}`,
    });
  }
  if (cards.length === 0) throw new Error("Bedrock catalog contained no model cards");
  const pricingInputs = extractBedrockPricingInputs(
    bundle.documents,
    input.source.id,
    input.onPricingReconciliation,
  );
  const prices = parsePrices(
    bundle.documents,
    cards,
    input.source.id,
    pricingInputs,
    input.onPricingReconciliation,
    input.onPricingDependencyFailure,
  );
  const models = new Map<string, ProviderModel>();
  for (const card of cards) {
    for (const [id, access] of card.ids) {
      const current = models.get(id);
      if (current !== undefined && current.name !== card.name)
        throw new Error(`Bedrock model ID ${id} has conflicting display names`);
      const listedPricing = prices.modelRates.get(id) ?? [];
      const cardRates = modelCardRates(
        card,
        access,
        input.source.id,
        input.onPricingReconciliation,
      );
      const cardPricing = openAiModelCardPricing(
        card,
        access,
        input.source.id,
        input.onPricingReconciliation,
      );
      const combinedRates = [...listedPricing, ...cardRates, ...cardPricing.rates];
      const pricing =
        id === "moonshotai.kimi-k3"
          ? kimiK3CacheWriteRates(card, cardRates, combinedRates, prices.vocabulary)
          : combinedRates;
      if (cardRates.length > 0)
        input.onPricingReconciliation?.({
          disposition: "normalized",
          reason_code: "model_card_public_rate",
          sample: id,
        });
      const apiEndpoints = [
        ...new Map(
          card.apiEndpoints
            .filter(({ programmaticEndpoint }) => access.endpoints.has(programmaticEndpoint))
            .map(({ name, path }) => {
              const endpoint = { name, path };
              return [apiEndpointKey(endpoint), endpoint];
            }),
        ).values(),
      ].sort((left, right) => apiEndpointKey(left).localeCompare(apiEndpointKey(right)));
      const availability = card.availability
        .filter(({ deploymentType }) => access.deploymentTypes.has(deploymentType))
        .flatMap(({ region, deploymentType, programmaticEndpoint }) =>
          [...access.endpoints].flatMap((endpoint) =>
            (programmaticEndpoint !== undefined && endpoint !== programmaticEndpoint) ||
            (endpoint === "bedrock-mantle" &&
              (deploymentType !== "in-region" || !supportedMantleRegions.has(region)))
              ? []
              : [{ region, deployment_type: `${endpoint}/${deploymentType}` }],
          ),
        )
        .sort((left, right) =>
          `${left.deployment_type}\0${left.region}`.localeCompare(
            `${right.deployment_type}\0${right.region}`,
          ),
        );
      const grounding = bedrockGroundingFact(`amazon-bedrock/${id}`, pricing, prices.vocabulary);
      if (grounding !== undefined) prices.commercialFacts.push(grounding);
      const modelPricing = pricing.filter(
        (rate) => rate.meter !== "tool_call" || rate.conditions.operation !== "grounding",
      );
      const incoming: ProviderModel = {
        ...baseModel({
          providerId: input.provider.id,
          id,
          name: card.name,
          sourceId: input.source.id,
          observedAt: input.observedAt,
        }),
        description: card.description,
        id_kind: access.idKind ?? "api_id",
        aliases: [...access.aliases].sort(),
        tasks: card.tasks,
        api_endpoints: apiEndpoints.length > 0 ? apiEndpoints : undefined,
        modalities: card.modalities,
        capabilities: {
          ...card.capabilities,
          batch: pricing.some((item) => item.conditions.service_tier === "batch")
            ? true
            : card.capabilities.batch,
        },
        limits: card.limits,
        release_date: card.releaseDate,
        deprecated_at: card.deprecatedAt,
        retired_at: card.retiredAt,
        status: card.status,
        release_stage: card.releaseStage,
        pricing_state: modelPricing.length > 0 ? "numeric" : "unknown",
        price_facts: modelPricing,
        raw_price_facts: [...(prices.modelRawFacts.get(id) ?? []), ...cardPricing.rawFacts],
        availability,
        scope: "regional_catalog",
      };
      models.set(id, current === undefined ? incoming : mergeBedrockModels(current, incoming));
    }
  }
  const result = [...models.values()].sort((left, right) => left.uid.localeCompare(right.uid));
  const inference = bedrockInferencePrices(input, result, bundle.documents);
  return {
    models: result,
    inference_prices: inference.inference_prices,
    commercial_facts: prices.commercialFacts,
    pricing_inputs: pricingInputs,
    vocabulary: uniqueCanonicalValues([...prices.vocabulary, ...inference.vocabulary]),
  };
}

function apiModality(value: z.infer<typeof apiModalitySchema>): Modality {
  if (value === "TEXT") return "text";
  if (value === "IMAGE") return "image";
  if (value === "EMBEDDING") return "embedding";
  if (value === "VIDEO") return "video";
  return "audio";
}

function apiModalities(values: string[] | undefined): Modality[] {
  return unique(
    (values ?? []).flatMap((value) => {
      const parsed = apiModalitySchema.safeParse(value);
      return parsed.success ? [apiModality(parsed.data)] : [];
    }),
  );
}

function fineTuning(values: string[] | undefined): ProviderModel["capabilities"]["fine_tuning"] {
  if (values === undefined) return "unknown";
  if (values.some((value) => value === "FINE_TUNING" || value === "PREFERENCE_FINE_TUNING"))
    return true;
  return values.every((value) => customizationSchema.safeParse(value).success) ? false : "unknown";
}

export function parseBedrockApi(input: ParseInput): ProviderModel[] {
  const { modelSummaries } = apiSchema.parse(JSON.parse(input.body));
  const enumObservations: ZodContractObservation[] = [];
  for (const [itemIndex, item] of modelSummaries.entries()) {
    const result = reviewedApiEnumsSchema.safeParse(item);
    if (!result.success)
      enumObservations.push({
        error: result.error,
        input: item,
        itemIndex,
        modelId: item.modelId,
      });
  }
  if (enumObservations.length > 0)
    input.onContractFinding?.(
      zodContractEvidence(enumObservations, modelSummaries.length, "accept_with_signal"),
    );
  return modelSummaries.map((item) => {
    const status: ProviderModel["status"] =
      item.modelLifecycle?.status === "ACTIVE"
        ? "active"
        : item.modelLifecycle?.status === "LEGACY"
          ? "legacy"
          : "unknown";
    return {
      ...baseModel({
        providerId: input.provider.id,
        id: item.modelId,
        name: item.modelName ?? item.modelId,
        sourceId: input.source.id,
        observedAt: input.observedAt,
      }),
      modalities: {
        input: apiModalities(item.inputModalities),
        output: apiModalities(item.outputModalities),
      },
      capabilities: {
        ...unknownCapabilities(),
        streaming: item.responseStreamingSupported ?? "unknown",
        fine_tuning: fineTuning(item.customizationsSupported),
      },
      release_date: apiDate(item.modelLifecycle?.startOfLifeTime),
      deprecated_at: apiDate(item.modelLifecycle?.legacyTime),
      retired_at: apiDate(item.modelLifecycle?.endOfLifeTime),
      status,
      scope: "regional_catalog",
    };
  });
}
