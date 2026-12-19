import { load } from "cheerio";
import { z } from "zod";
import { maxPagedRows } from "./acquisition-budget.ts";
import {
  armCostMeterId,
  azureArmSkuSchema,
  azurePriceAmountSchema,
  type AzureArmCost,
  type AzureArmSku,
} from "./azure-commercial.ts";
import { azureCommercialFacts } from "./azure-commercial-source.ts";
import { azureRetailMeterKey, azureRetailModelRetired } from "./azure-retail-publication.ts";
import { anthropicPromptScope } from "./anthropic-price-row.ts";
import { linkedBundleSchema } from "./bundle.ts";
import { htmlText } from "./html.ts";
import { modelIdSchema } from "./identity.ts";
import { stableCompactJson } from "./io.ts";
import { apiEndpointKey, baseModel, modelUid } from "./model.ts";
import { decimalsEqual, multiplyDecimal } from "./pricing.ts";
import {
  divideRationals,
  multiplyRationals,
  rationalFromDecimal,
  rationalToFiniteDecimal,
} from "./pricing-rational.ts";
import type { SourceParseInput as Input, SourceParseResult } from "./source-parse.ts";
import type { PricingReconciliationItem } from "./pricing-reconciliation.ts";
import {
  sourcePriceFactKey,
  type ParsedProviderModel as ProviderModel,
  type SourcePriceFact,
} from "./pricing-source.ts";
import {
  assertItemCount,
  contractExtensionEvidence,
  parseSourceJson,
  recognizeItems,
  recognizeValue,
} from "./source-contract.ts";
import { classifyModelTasks, orderedTasks } from "./task.ts";
import { type Modality, type ModelTask, unknownCapabilities } from "./schema.ts";

type RetailCatalogModel = Pick<
  ProviderModel,
  "aliases" | "model_id" | "name" | "service_families" | "tasks" | "version"
> &
  Partial<Pick<ProviderModel, "availability" | "status">>;

interface MarkdownTable {
  section: string;
  subsection: string;
  detail: string;
  headers: string[];
  rows: string[][];
}

interface CatalogFact {
  id: string;
  version: string | undefined;
  rawType: string;
  details: string;
  serviceFamily: ServiceFamily;
  apiEndpoints: ProviderModel["api_endpoints"];
  availability: ProviderModel["availability"];
  limits: ProviderModel["limits"];
  status: ProviderModel["status"];
  releaseStage: ProviderModel["release_stage"];
}

const serviceFamilies = {
  openAi: "Azure OpenAI",
  sold: "Foundry Models sold by Azure",
  partner: "Foundry Models from partners and community",
} as const;
type ServiceFamily = (typeof serviceFamilies)[keyof typeof serviceFamilies];
const retailServiceFamilies = new Set<string>(Object.values(serviceFamilies));
const retailProductScopes = new Map<string, readonly string[]>([
  ["Azure BFL Flux Models", ["flux"]],
  ["Azure Deepseek Models", ["deepseek"]],
  ["Azure Fireworks Models", ["fw"]],
  ["Azure Grok Models", ["grok"]],
  ["Azure Kimi", ["kimi"]],
  ["Azure Llama Models", ["llama"]],
  ["Azure Mistral Models", ["mistral", "codestral", "ministral"]],
  ["Azure Phi Models", ["phi"]],
  ["Cohere Models", ["cohere", "command", "embed", "rerank"]],
  ["MAI Models", ["mai"]],
  ["Qwen models", ["qwen"]],
]);

interface AzureApiEndpoint {
  path: string;
  operationId: string;
}

const azureApiEndpoints = {
  batch: {
    path: "openai/v1/batches",
    operationId: "createBatch",
  },
  chat: {
    path: "openai/v1/chat/completions",
    operationId: "createChatCompletion",
  },
  completion: {
    path: "openai/v1/completions",
    operationId: "createCompletion",
  },
  embedding: {
    path: "openai/v1/embeddings",
    operationId: "createEmbedding",
  },
  realtime: {
    path: "openai/v1/realtime/sessions",
    operationId: "createRealtimeSession",
  },
  response: {
    path: "openai/v1/responses",
    operationId: "createResponse",
  },
  speech: {
    path: "openai/v1/audio/speech",
    operationId: "createSpeech",
  },
  transcription: {
    path: "openai/v1/audio/transcriptions",
    operationId: "createTranscription",
  },
  translation: {
    path: "openai/v1/audio/translations",
    operationId: "createTranslation",
  },
  image: {
    path: "openai/v1/images/generations",
    operationId: "createImage",
  },
  video: {
    path: "openai/v1/videos",
    operationId: "Videos_Create",
  },
} as const satisfies Record<string, AzureApiEndpoint>;

const azureModelSchema = z.object({
  kind: z.string().optional(),
  description: z.string().optional(),
  model: z.object({
    name: modelIdSchema,
    version: z.string().min(1).optional(),
    format: z.string().optional(),
    capabilities: z.record(z.string(), z.string().nullable()).optional(),
    deprecation: z
      .object({ fineTune: z.string().optional(), inference: z.string().optional() })
      .optional(),
    lifecycleStatus: z.string().min(1).optional(),
    skus: z.array(azureArmSkuSchema).optional(),
  }),
});

const retailPriceSchema = z.object({
  currencyCode: z.string().min(1),
  retailPrice: azurePriceAmountSchema,
  armRegionName: z.string(),
  effectiveStartDate: z.string().min(1).optional(),
  effectiveEndDate: z.string().min(1).optional(),
  meterId: z.string().min(1),
  meterName: z.string().min(1),
  productName: z.string().min(1),
  skuName: z.string().min(1),
  serviceName: z.literal("Foundry Models"),
  unitOfMeasure: z.string().min(1),
  type: z.literal("Consumption").optional(),
});
type RetailPrice = z.infer<typeof retailPriceSchema>;
type RetailIdentity = Pick<RetailPrice, "productName" | "skuName">;

const azureApiBundleSchema = z.object({
  regions: z
    .array(
      z.object({
        location: z.string().regex(/^[a-z0-9-]+$/i),
        models: z.array(z.unknown()),
      }),
    )
    .min(1)
    .superRefine((regions, context) => {
      const locations = new Set<string>();
      for (const [index, region] of regions.entries()) {
        if (locations.has(region.location))
          context.addIssue({
            code: "custom",
            path: [index, "location"],
            message: "Azure API bundle contains a duplicate location",
          });
        locations.add(region.location);
      }
    }),
  prices: z.array(z.unknown()).optional(),
});

const azureRetailBundleSchema = z.object({
  prices: z.array(z.unknown()).min(1).max(maxPagedRows),
});
const publicRetailPriceSchema = retailPriceSchema.extend({
  currencyCode: z.literal("USD"),
  type: z.literal("Consumption"),
});

const azurePortalTaskMap: Readonly<Record<string, readonly ModelTask[]>> = {
  "audio-generation": ["audio_generation"],
  "automatic-speech-recognition": ["transcription"],
  "chat-completion": ["text_generation"],
  completions: ["text_generation"],
  "data-generation": ["text_generation"],
  embeddings: ["embeddings"],
  "image-classification": ["classification"],
  "image-to-image": ["image_generation"],
  "image-to-text": ["text_generation"],
  responses: ["text_generation"],
  "speech-to-text": ["transcription"],
  "speech-translation": ["translation"],
  summarization: ["text_generation"],
  "text-classification": ["classification"],
  "text-generation": ["text_generation"],
  "text-to-image": ["image_generation"],
  "text-to-speech": ["speech_synthesis"],
  translation: ["translation"],
  "zero-shot-classification": ["classification"],
};
const azurePortalDateSchema = z.iso.datetime({ offset: true }).nullable().optional();
const azurePortalModelSchema = z.object({
  entityResourceName: z.string().min(1),
  entityId: z.string().min(1),
  kind: z.string().min(1),
  properties: z.object({
    id: z.string().min(3),
    name: modelIdSchema,
    isAnonymous: z.boolean(),
  }),
  annotations: z.object({
    archived: z.boolean(),
    description: z.string().nullable().optional(),
    labels: z.array(z.string()),
    tags: z.object({
      deploymentOptions: z.string(),
    }),
    systemCatalogData: z.object({
      publisher: z.string().min(1).nullable().optional(),
      displayName: z.string().min(1),
      summary: z.string().min(1).nullable().optional(),
      inferenceTasks: z.array(z.string().min(1)).min(1),
      inputModalities: z.array(z.string().min(1)).nullable().optional(),
      outputModalities: z.array(z.string().min(1)).nullable().optional(),
      modelCapabilities: z.array(z.string().min(1)).nullable().optional(),
      featuresSupported: z.array(z.string().min(1)).nullable().optional(),
      supportsToolCalling: z.boolean().nullable().optional(),
      enableBatch: z.boolean().nullable().optional(),
      textContextWindow: z.number().int().positive().nullable().optional(),
      maxInputTokens: z.number().int().positive().nullable().optional(),
      maxOutputTokens: z.number().int().positive().nullable().optional(),
      lifecycle: z.string().min(1).nullable().optional(),
      preview: z.boolean().nullable().optional(),
      inferenceLegacyDate: azurePortalDateSchema,
      inferenceDeprecationDate: azurePortalDateSchema,
      inferenceRetirementDate: azurePortalDateSchema,
      isDirectFromAzure: z.boolean().nullable().optional(),
      deploymentOptions: z.array(z.string().min(1)).nullable().optional(),
      deploymentSku: z
        .array(
          z.object({
            name: z.string().min(1),
            locations: z.array(z.string().regex(/^[A-Za-z0-9-]+$/)),
          }),
        )
        .nullable()
        .optional(),
      azureOpenAIModelName: z.string().min(1).nullable().optional(),
      azureOpenAIVersion: z.string().min(1).nullable().optional(),
    }),
  }),
});
type AzurePortalModel = z.infer<typeof azurePortalModelSchema>;
const azurePortalBundleSchema = z.object({ models: z.array(z.unknown()).min(1) });

const azurePublicPriceAmountSchema = z.object({
  regional: z.record(z.string().min(1), azurePriceAmountSchema),
});

function azurePublicAmounts(raw: string): z.infer<typeof azurePublicPriceAmountSchema> | undefined {
  try {
    const result = azurePublicPriceAmountSchema.safeParse(JSON.parse(raw));
    return result.success ? result.data : undefined;
  } catch {
    return;
  }
}

function unique<T>(values: T[]): T[] {
  return [...new Set(values)];
}

function plain(value: string): string {
  return value
    .replace(/\[([^\]]+)]\([^)]+\)/g, "$1")
    .replace(/<br\s*\/?>/gi, " ")
    .replace(/<[^>]+>/g, " ")
    .replace(/&nbsp;/gi, " ")
    .replace(/&amp;/gi, "&")
    .replace(/[*`]/g, "")
    .replace(/\s+/g, " ")
    .trim();
}

function markdownCells(line: string): string[] {
  return line
    .trim()
    .replace(/^\||\|$/g, "")
    .split("|")
    .map((cell) => cell.trim());
}

function tables(body: string): MarkdownTable[] {
  const lines = body.split(/\r?\n/);
  const results: MarkdownTable[] = [];
  let section = "";
  let subsection = "";
  let detail = "";
  for (let index = 0; index < lines.length; index += 1) {
    const line = lines[index] ?? "";
    if (line.startsWith("## ")) {
      section = plain(line.slice(3));
      subsection = "";
      detail = "";
      continue;
    }
    if (line.startsWith("### ")) {
      subsection = plain(line.slice(4));
      detail = "";
      continue;
    }
    if (line.startsWith("#### ")) {
      detail = plain(line.slice(5));
      continue;
    }
    const separator = lines[index + 1];
    if (!line.startsWith("|") || separator === undefined || !separator.startsWith("|")) continue;
    const headers = markdownCells(line).map(plain);
    const dividers = markdownCells(separator).map((cell) => cell.replace(/\s+/g, ""));
    if (
      headers.length < 2 ||
      headers.length !== dividers.length ||
      !dividers.every((cell) => /^:?-{2,}:?$/.test(cell))
    )
      continue;
    const rows: string[][] = [];
    index += 2;
    while (index < lines.length && lines[index]?.startsWith("|")) {
      const row = markdownCells(lines[index] ?? "");
      if (row.length === headers.length) rows.push(row);
      index += 1;
    }
    index -= 1;
    results.push({ section, subsection, detail, headers, rows });
  }
  return results;
}

function headerIndex(table: MarkdownTable, label: RegExp): number {
  return table.headers.findIndex((header) => label.test(header));
}

function modelId(value: string): string | undefined {
  const code = value.match(/`([^`]+)`/)?.[1]?.trim();
  const candidate = code ?? plain(value);
  if (modelIdSchema.safeParse(candidate).success) return candidate;
  const annotated = candidate.replace(/\s+\([^)]*\)$/, "").trim();
  return modelIdSchema.safeParse(annotated).success ? annotated : undefined;
}

function modelReferences(cell: string): { id: string; version: string | undefined }[] {
  const matches = [...cell.matchAll(/`([^`]+)`/g)];
  return matches.flatMap((match, index) => {
    const id = match[1]?.trim();
    if (id === undefined || !modelIdSchema.safeParse(id).success) return [];
    const previousEnd =
      index === 0 ? 0 : (matches[index - 1]?.index ?? 0) + (matches[index - 1]?.[0].length ?? 0);
    if (/\bversion\s*:?\s*$/i.test(plain(cell.slice(previousEnd, match.index)))) return [];
    const start = (match.index ?? 0) + match[0].length;
    const end = matches[index + 1]?.index ?? cell.length;
    const tail = plain(cell.slice(start, end));
    const rawVersion =
      tail.match(/\((?:version\s+)?([a-z0-9][a-z0-9._-]*)\)/i)?.[1] ??
      (/\bversion\s*:?\s*$/i.test(tail) ? matches[index + 1]?.[1]?.trim() : undefined);
    const version =
      rawVersion === undefined || /^(?:preview|ga|new)$/i.test(rawVersion) ? undefined : rawVersion;
    return [{ id, version }];
  });
}

function modelIds(cell: string): string[] {
  const references = modelReferences(cell).map(({ id }) => id);
  if (references.length > 0) return unique(references);
  return unique(
    cell.split(/<br\s*\/?>|,|\bor\b/gi).flatMap((value) => {
      const id = modelId(value.replace(/\s+version\s*:.*$/i, ""));
      return id === undefined ? [] : [id];
    }),
  );
}

function count(value: string | undefined): number | undefined {
  const raw = value?.match(/[\d,]+/)?.[0];
  if (raw === undefined) return undefined;
  const parsed = Number(raw.replaceAll(",", ""));
  return Number.isSafeInteger(parsed) && parsed >= 0 ? parsed : undefined;
}

function labeledTokens(value: string, label: "Input" | "Output"): number | undefined {
  const raw = value.match(
    new RegExp(`${label}:\\s*[^\\d]{0,40}([\\d,]+)\\s*(?:max\\s+)?tokens?`, "i"),
  )?.[1];
  return count(raw);
}

function limits(table: MarkdownTable, row: string[], details: string): ProviderModel["limits"] {
  const contextIndex = headerIndex(table, /^Context window$/i);
  const outputIndex = headerIndex(table, /^Max output tokens$/i);
  const requestIndex = headerIndex(table, /^Max request \(tokens\)$/i);
  const dimensionsIndex = headerIndex(table, /^Output dimensions$/i);
  const contextCell = contextIndex < 0 ? undefined : plain(row[contextIndex] ?? "");
  const requestCell = requestIndex < 0 ? "" : plain(row[requestIndex] ?? "");
  const explicitContext = details.match(/Context window:\s*([\d,]+)/i)?.[1];
  const input =
    labeledTokens(details, "Input") ?? count(requestCell.match(/Input:\s*([\d,]+)/i)?.[1]);
  const output =
    (outputIndex < 0 ? undefined : count(plain(row[outputIndex] ?? ""))) ??
    labeledTokens(details, "Output") ??
    count(requestCell.match(/Output:\s*([\d,]+)/i)?.[1]);
  const dimension =
    (dimensionsIndex < 0 ? undefined : count(plain(row[dimensionsIndex] ?? ""))) ??
    count(details.match(/([\d,]+)\s*(?:dim\.|dimensions?)/i)?.[1]);
  return {
    context_tokens:
      count(explicitContext) ?? count(contextCell) ?? (requestIndex < 0 ? undefined : input),
    max_input_tokens: input,
    max_output_tokens: output,
    embedding_dimensions: dimension === undefined ? undefined : [dimension],
  };
}

function modalityValues(value: string): Modality[] {
  const normalized = value.toLowerCase();
  const values: Modality[] = [];
  if (/\b(?:text|code)\b/.test(normalized)) values.push("text");
  if (/\b(?:image|images|vision)\b/.test(normalized)) values.push("image");
  if (/\b(?:audio|speech)\b/.test(normalized)) values.push("audio");
  if (/\bvideo\b/.test(normalized)) values.push("video");
  if (/\bpdf\b/.test(normalized)) values.push("pdf");
  if (/\b(?:vector|embedding)\b/.test(normalized)) values.push("embedding");
  return unique(values);
}

function labeledValue(value: string, label: "Input" | "Output"): string | undefined {
  return value.match(
    new RegExp(
      `${label}:\\s*(.*?)(?=\\b(?:Input|Output|Languages?|Tool calling|Response formats?|Key features?|Context window):|$)`,
      "i",
    ),
  )?.[1];
}

function modelModalities(
  rawType: string,
  details: string,
  tasks: ModelTask[],
): ProviderModel["modalities"] {
  const evidence = `${rawType} ${details}`;
  const inputValue = labeledValue(evidence, "Input");
  const outputValue = labeledValue(evidence, "Output");
  const input = modalityValues(inputValue ?? "");
  const output = modalityValues(outputValue ?? "");
  if (input.length === 0) {
    const phrase = evidence.match(
      /((?:text|image|audio|video)(?: and (?:text|image|audio|video))*) input/i,
    )?.[1];
    if (phrase !== undefined) input.push(...modalityValues(phrase));
    if (/text in/i.test(evidence)) input.push("text");
  }
  if (/text and image processing/i.test(evidence)) input.push("text", "image");
  if (output.length === 0) {
    const phrase = evidence.match(
      /((?:text|image|audio|video)(?: and (?:text|image|audio|video))*) output/i,
    )?.[1];
    if (phrase !== undefined) output.push(...modalityValues(phrase));
    if (/text out/i.test(evidence)) output.push("text");
  }
  if (tasks.includes("embeddings")) {
    if (input.length === 0) input.push("text");
    output.push("embedding");
  }
  if (tasks.includes("image_generation")) output.push("image");
  if (tasks.includes("video_generation")) output.push("video");
  if (tasks.includes("speech_synthesis")) {
    if (input.length === 0) input.push("text");
    output.push("audio");
  }
  if (tasks.includes("transcription") || tasks.includes("translation")) {
    input.push("audio");
    if (output.length === 0) output.push("text");
  }
  if (tasks.includes("speech_to_speech")) {
    input.push("audio");
    output.push("audio");
  }
  if (tasks.includes("text_generation")) {
    if (input.length === 0) input.push("text");
    if (output.length === 0) output.push("text");
  }
  return { input: unique(input), output: unique(output) };
}

function explicitOperations(rawType: string, details: string): ModelTask[] {
  const value = `${rawType} ${details}`.toLowerCase();
  const tasks: ModelTask[] = [];
  if (/chat[- ]completion|messages|responses api|completions api/.test(value))
    tasks.push("text_generation");
  if (/assistants/.test(value)) tasks.push("text_generation");
  if (/embedding/.test(rawType.toLowerCase())) tasks.push("embeddings");
  if (/text classification/.test(value)) tasks.push("classification");
  if (/rerank/.test(value)) tasks.push("reranking");
  if (/image generation|image-to-image|text-to-image/.test(value)) tasks.push("image_generation");
  if (/image-to-text|document ai|\bocr\b/.test(value)) tasks.push("ocr");
  if (/video generation/.test(value)) tasks.push("video_generation");
  if (/speech-to-text|speech to text/.test(value)) tasks.push("transcription");
  if (/speech translation/.test(value)) tasks.push("translation");
  if (/text-to-speech|text to speech/.test(value)) tasks.push("speech_synthesis");
  if (/\baudio\b.*(?:real-?time|\brealtime\b)|(?:real-?time|\brealtime\b).*\baudio\b/.test(value))
    tasks.push("speech_to_speech");
  if (/audio and text generation|audio generation/.test(value))
    tasks.push("text_generation", "speech_synthesis");
  return orderedTasks(tasks);
}

function modelTasks(id: string, rawType: string, details: string): ModelTask[] {
  const explicit = explicitOperations(rawType, details);
  const classified = classifyModelTasks({
    modelId: id,
    name: id,
    rawType: undefined,
    modalities: { input: [], output: [] },
    fallback: "text_generation",
  });
  return orderedTasks(
    explicit.length === 0
      ? classified
      : [
          ...explicit,
          ...classified.filter(
            (operation) => operation !== "text_generation" || explicit.includes(operation),
          ),
        ],
  );
}

function capabilities(details: string): ProviderModel["capabilities"] {
  const value = details.toLowerCase();
  const yesNo = (label: string): boolean | "unknown" => {
    if (new RegExp(`${label}:\\s*no`, "i").test(details)) return false;
    if (new RegExp(`${label}:\\s*yes`, "i").test(details)) return true;
    return "unknown";
  };
  const tool = yesNo("Tool calling");
  return {
    ...unknownCapabilities(),
    reasoning: /\breasoning\b/.test(value) ? true : "unknown",
    tool_call:
      tool !== "unknown"
        ? tool
        : /function calling|functions(?:, tools)?|functions? & tools?|\btools\b/.test(value)
          ? true
          : "unknown",
    structured_output: /structured outputs?|response formats?:[^.]*\bjson\b|json mode/.test(value)
      ? true
      : "unknown",
    streaming: /streaming:\s*no/.test(value)
      ? false
      : /\bstreaming\b/.test(value)
        ? true
        : "unknown",
    prompt_cache: /prompt cach|cacheable prompt/.test(value) ? true : "unknown",
    fine_tuning: /fine[- ]tun/.test(value) ? true : "unknown",
    citations: /\bcitations?\b/.test(value) ? true : "unknown",
    code_execution: /code execution/.test(value) ? true : "unknown",
    context_management: /context management/.test(value) ? true : "unknown",
    effort_control: /reasoning_effort|reasoning effort/.test(value) ? true : "unknown",
    computer_use: /computer use/.test(value) ? true : "unknown",
  };
}

function endpoint(value: AzureApiEndpoint): NonNullable<ProviderModel["api_endpoints"]>[number] {
  return { name: value.operationId, path: value.path };
}

function endpointsFor(rawType: string, details: string): ProviderModel["api_endpoints"] {
  const evidence = `${rawType} ${details}`;
  const values: NonNullable<ProviderModel["api_endpoints"]> = [];
  if (/Chat Completions API/i.test(evidence)) values.push(endpoint(azureApiEndpoints.chat));
  if (/Completions API/i.test(evidence.replace(/Chat Completions API/gi, "")))
    values.push(endpoint(azureApiEndpoints.completion));
  if (/Responses API/i.test(evidence)) values.push(endpoint(azureApiEndpoints.response));
  if (
    /Realtime API/i.test(evidence) ||
    (/Audio models GPT-4o audio models/i.test(rawType) && /\breal-?time\b/i.test(details))
  )
    values.push(endpoint(azureApiEndpoints.realtime));
  if (/\bEmbeddings?\b/i.test(rawType)) values.push(endpoint(azureApiEndpoints.embedding));
  if (/Image generation models?/i.test(rawType)) values.push(endpoint(azureApiEndpoints.image));
  if (/Video generation models?/i.test(rawType)) values.push(endpoint(azureApiEndpoints.video));
  if (/Speech-to-text models?/i.test(rawType))
    values.push(endpoint(azureApiEndpoints.transcription));
  if (/Speech translation models?/i.test(rawType))
    values.push(endpoint(azureApiEndpoints.translation));
  if (/Text-to-speech models?/i.test(rawType)) values.push(endpoint(azureApiEndpoints.speech));
  if (values.length === 0) return undefined;
  return [...new Map(values.map((value) => [apiEndpointKey(value), value])).values()].sort(
    (left, right) => apiEndpointKey(left).localeCompare(apiEndpointKey(right)),
  );
}

function catalogFacts(body: string, serviceFamily: ServiceFamily): CatalogFact[] {
  const facts: CatalogFact[] = [];
  for (const table of tables(body)) {
    const modelIndex = headerIndex(table, /^Model(?: ID)?$/i);
    if (modelIndex < 0) continue;
    const typeIndex = headerIndex(table, /^Type(?: & API endpoint)?$/i);
    const descriptionIndex = headerIndex(table, /^(?:Description|Capabilities)$/i);
    for (const row of table.rows) {
      const references = modelReferences(row[modelIndex] ?? "");
      if (references.length === 0) continue;
      const rawType =
        typeIndex < 0
          ? `${table.section} ${table.subsection} ${table.detail}`.trim()
          : plain(row[typeIndex] ?? "");
      const details = `${rawType} ${
        descriptionIndex < 0 ? "" : plain(row[descriptionIndex] ?? "")
      }`.trim();
      const rowEvidence = plain(row.join(" "));
      const rowLimits = limits(table, row, details);
      const preview = /\bpreview\b/i.test(`${row[modelIndex] ?? ""} ${details}`);
      for (const reference of references)
        facts.push({
          ...reference,
          rawType,
          details,
          serviceFamily,
          apiEndpoints:
            serviceFamily === serviceFamilies.openAi ? endpointsFor(rawType, details) : undefined,
          availability: rowEvidence.includes("US (Hosted on Azure for Data Zone Standard)")
            ? [{ region: "US", deployment_type: "DataZoneStandard" }]
            : undefined,
          limits: rowLimits,
          status: "active",
          releaseStage: preview ? "preview" : "unknown",
        });
    }
  }
  return facts;
}

function base(input: Input, id: string, version?: string): ProviderModel {
  return {
    ...baseModel({
      providerId: input.provider.id,
      id,
      ...(version === undefined ? {} : { version }),
      name: id,
      sourceId: input.source.id,
      observedAt: input.observedAt,
    }),
    scope: "regional_catalog",
  };
}

function mergeKnown<T>(left: T | "unknown", right: T | "unknown"): T | "unknown" {
  if (left === "unknown") return right;
  if (right === "unknown" || left === right) return left;
  return "unknown";
}

function mergeModel(left: ProviderModel, right: ProviderModel): ProviderModel {
  const availability = [
    ...new Map(
      [...(left.availability ?? []), ...(right.availability ?? [])].map((item) => [
        `${item.region}\u0000${item.deployment_type}`,
        item,
      ]),
    ).values(),
  ].sort((a, b) =>
    `${a.deployment_type}\u0000${a.region}`.localeCompare(`${b.deployment_type}\u0000${b.region}`),
  );
  const serviceFamilyValues = unique([
    ...(left.service_families ?? []),
    ...(right.service_families ?? []),
  ]).sort();
  const endpointValues = [
    ...new Map(
      [...(left.api_endpoints ?? []), ...(right.api_endpoints ?? [])].map((item) => [
        apiEndpointKey(item),
        item,
      ]),
    ).values(),
  ].sort((a, b) => apiEndpointKey(a).localeCompare(apiEndpointKey(b)));
  return {
    ...left,
    raw_type: left.raw_type ?? right.raw_type,
    service_families: serviceFamilyValues.length === 0 ? undefined : serviceFamilyValues,
    api_endpoints: endpointValues.length === 0 ? undefined : endpointValues,
    tasks: orderedTasks([
      ...left.tasks.filter(
        (operation) =>
          right.raw_type === undefined ||
          operation !== "text_generation" ||
          right.tasks.includes(operation),
      ),
      ...right.tasks,
    ]),
    modalities: {
      input: unique([...left.modalities.input, ...right.modalities.input]),
      output: unique([...left.modalities.output, ...right.modalities.output]),
    },
    capabilities: {
      reasoning: mergeKnown(left.capabilities.reasoning, right.capabilities.reasoning),
      tool_call: mergeKnown(left.capabilities.tool_call, right.capabilities.tool_call),
      structured_output: mergeKnown(
        left.capabilities.structured_output,
        right.capabilities.structured_output,
      ),
      streaming: mergeKnown(left.capabilities.streaming, right.capabilities.streaming),
      batch: mergeKnown(left.capabilities.batch, right.capabilities.batch),
      prompt_cache: mergeKnown(left.capabilities.prompt_cache, right.capabilities.prompt_cache),
      fine_tuning: mergeKnown(left.capabilities.fine_tuning, right.capabilities.fine_tuning),
      citations: mergeKnown(left.capabilities.citations, right.capabilities.citations),
      code_execution: mergeKnown(
        left.capabilities.code_execution,
        right.capabilities.code_execution,
      ),
      context_management: mergeKnown(
        left.capabilities.context_management,
        right.capabilities.context_management,
      ),
      effort_control: mergeKnown(
        left.capabilities.effort_control,
        right.capabilities.effort_control,
      ),
      computer_use: mergeKnown(left.capabilities.computer_use, right.capabilities.computer_use),
    },
    limits: {
      ...left.limits,
      ...Object.fromEntries(
        Object.entries(right.limits).filter(([, value]) => value !== undefined),
      ),
    },
    availability: availability.length === 0 ? undefined : availability,
    source_refs: unique([...left.source_refs, ...right.source_refs]),
  };
}

function upsert(models: Map<string, ProviderModel>, incoming: ProviderModel): void {
  const current = models.get(incoming.uid);
  models.set(incoming.uid, current === undefined ? incoming : mergeModel(current, incoming));
}

function lifecycleServiceFamily(table: MarkdownTable): ServiceFamily {
  if (table.section === serviceFamilies.partner) return serviceFamilies.partner;
  if (table.section === serviceFamilies.sold)
    return table.subsection === serviceFamilies.openAi
      ? serviceFamilies.openAi
      : serviceFamilies.sold;
  throw new Error(`Unsupported Azure lifecycle service family: ${table.section}`);
}

function lifecycle(models: Map<string, ProviderModel>, input: Input, body: string): void {
  for (const table of tables(body)) {
    const modelIndex = headerIndex(table, /^Model$/i);
    const versionIndex = headerIndex(table, /^Version$/i);
    const lifecycleIndex = headerIndex(table, /^Lifecycle$/i);
    const retirementIndex = headerIndex(table, /^Retirement date$/i);
    const replacementIndex = headerIndex(table, /^Replacement$/i);
    if (
      [modelIndex, versionIndex, lifecycleIndex, retirementIndex, replacementIndex].some(
        (i) => i < 0,
      )
    )
      continue;
    const serviceFamily = lifecycleServiceFamily(table);
    for (const row of table.rows) {
      const id = modelId(row[modelIndex] ?? "");
      if (id === undefined) throw new Error("Azure lifecycle table contained an invalid model ID");
      const rawVersion = plain(row[versionIndex] ?? "");
      const version = rawVersion === "—" || rawVersion === "-" ? undefined : rawVersion;
      const stage = plain(row[lifecycleIndex] ?? "").toLowerCase();
      const documentedStatus: ProviderModel["status"] =
        stage === "preview"
          ? "active"
          : stage === "ga" || stage === "stable" || stage === "generallyavailable"
            ? "active"
            : stage === "legacy"
              ? "legacy"
              : stage === "deprecated"
                ? "deprecated"
                : stage === "retired"
                  ? "retired"
                  : "unknown";
      if (documentedStatus === "unknown")
        throw new Error(`Unsupported Azure lifecycle stage: ${stage}`);
      const releaseStage: ProviderModel["release_stage"] =
        stage === "preview"
          ? "preview"
          : stage === "ga" || stage === "stable" || stage === "generallyavailable"
            ? "stable"
            : "unknown";
      const retiredAt = plain(row[retirementIndex] ?? "");
      const exactRetiredAt = z.iso.date().safeParse(retiredAt);
      const status: ProviderModel["status"] =
        exactRetiredAt.success && exactRetiredAt.data <= input.observedAt.slice(0, 10)
          ? "retired"
          : documentedStatus;
      const replacements = modelIds(row[replacementIndex] ?? "");
      const existing = models.get(modelUid(input.provider.id, id, version));
      const tasks = modelTasks(id, table.section, "");
      const incoming = {
        ...base(input, id, version),
        tasks,
        modalities: modelModalities(table.section, "", tasks),
        service_families: [serviceFamily],
        status,
        release_stage: releaseStage,
        retired_at: retiredAt === "—" || retiredAt === "-" ? undefined : retiredAt,
        replacement_model_ids: unique(replacements),
      } satisfies ProviderModel;
      upsert(models, existing === undefined ? incoming : { ...incoming, name: existing.name });
      const merged = models.get(incoming.uid);
      if (merged !== undefined)
        models.set(incoming.uid, {
          ...merged,
          status,
          release_stage: releaseStage,
          retired_at: incoming.retired_at,
          replacement_model_ids: incoming.replacement_model_ids,
        });
    }
  }
}

function retiredHistory(models: Map<string, ProviderModel>, input: Input, body: string): void {
  for (const table of tables(body)) {
    const modelIndex = headerIndex(table, /^Model$/i);
    const versionIndex = headerIndex(table, /^Version$/i);
    const retirementIndex = headerIndex(table, /^Retirement date$/i);
    const replacementIndex = headerIndex(table, /^Suggested replacement$/i);
    if (modelIndex < 0 || retirementIndex < 0 || replacementIndex < 0) continue;
    for (const row of table.rows) {
      const ids = modelIds(row[modelIndex] ?? "");
      const rawVersion = versionIndex < 0 ? undefined : plain(row[versionIndex] ?? "");
      const version =
        rawVersion === undefined || rawVersion === "—" || rawVersion === "-"
          ? undefined
          : rawVersion;
      const retiredAt = plain(row[retirementIndex] ?? "");
      const replacements = modelIds(row[replacementIndex] ?? "");
      for (const id of ids) {
        let current: ProviderModel | undefined;
        if (version === undefined) {
          const candidates = [...models.values()].filter((model) => model.model_id === id);
          current = candidates.length === 1 ? candidates[0] : undefined;
        } else current = models.get(modelUid(input.provider.id, id, version));
        if (current === undefined) continue;
        models.set(current.uid, {
          ...current,
          status: "retired",
          retired_at: retiredAt,
          replacement_model_ids: unique(replacements),
        });
      }
    }
  }
}

function availability(models: Map<string, ProviderModel>, input: Input, body: string): void {
  for (const table of tables(body)) {
    const modelIndex = headerIndex(table, /^Model$/i);
    const versionIndex = headerIndex(table, /^Version$/i);
    if (modelIndex < 0 || versionIndex < 0) continue;
    const serviceFamily = /^Availability for Azure OpenAI in Foundry Models$/i.test(table.detail)
      ? serviceFamilies.openAi
      : /^Availability for other Foundry Models sold by Azure$/i.test(table.detail)
        ? serviceFamilies.sold
        : undefined;
    for (const row of table.rows) {
      const id = modelId(row[modelIndex] ?? "");
      const version = plain(row[versionIndex] ?? "");
      if (id === undefined || version === "" || version === "—")
        throw new Error("Azure availability table contained an invalid model tuple");
      const regions = table.headers
        .slice(2)
        .flatMap((region, index) => (plain(row[index + 2] ?? "") === "✅" ? [region] : []));
      if (regions.length === 0) continue;
      const tasks = modelTasks(id, table.section, "");
      upsert(models, {
        ...base(input, id, version),
        tasks,
        modalities: modelModalities(table.section, "", tasks),
        service_families: serviceFamily === undefined ? undefined : [serviceFamily],
        api_endpoints:
          serviceFamily === serviceFamilies.openAi && /batch/i.test(table.section)
            ? [endpoint(azureApiEndpoints.batch)]
            : undefined,
        capabilities: {
          ...unknownCapabilities(),
          batch: /batch/i.test(table.section) ? true : "unknown",
        },
        status: "active",
        availability: regions.map((region) => ({ region, deployment_type: table.section })),
      });
    }
  }
}

function assistants(models: Map<string, ProviderModel>, input: Input, body: string): void {
  for (const table of tables(body)) {
    if (!/^Assistants\b/i.test(table.section) || !/^Region$/i.test(table.headers[0] ?? ""))
      continue;
    for (let index = 1; index < table.headers.length; index += 1) {
      const match = table.headers[index]?.match(/^([^,]+),\s*(.+)$/);
      const id = match?.[1]?.trim();
      const version = match?.[2]?.trim();
      if (
        id === undefined ||
        version === undefined ||
        !modelIdSchema.safeParse(id).success ||
        !table.rows.some((row) => plain(row[index] ?? "") === "✅")
      )
        continue;
      const regions = table.rows.flatMap((row) =>
        plain(row[index] ?? "") === "✅" ? [plain(row[0] ?? "")] : [],
      );
      upsert(models, {
        ...base(input, id, version),
        tasks: orderedTasks([...modelTasks(id, "Assistants", ""), "text_generation"]),
        service_families: [serviceFamilies.openAi],
        availability: regions.map((region) => ({ region, deployment_type: "Standard/Regional" })),
        status: "active",
      });
    }
  }
}

function document(bundle: z.infer<typeof linkedBundleSchema>, ...suffixes: string[]): string {
  return (
    bundle.documents.find((candidate) =>
      suffixes.some((suffix) => new URL(candidate.url).pathname.endsWith(suffix)),
    )?.body ?? ""
  );
}

function catalogPivot(body: string, pivot: string): string {
  const sections = [
    ...body.matchAll(/^::: zone pivot="([a-z-]+)"\r?\n([\s\S]*?)^::: zone-end\s*$/gm),
  ].filter((match) => match[1] === pivot);
  const content = sections[0]?.[2];
  if (sections.length !== 1 || content === undefined)
    throw new Error(`Azure Learn catalog omitted or duplicated its ${pivot} pivot`);
  return content;
}

export function parseAzureCatalog(input: Input): SourceParseResult {
  const extractor = input.source.extractor;
  if (extractor.kind !== "azure-catalog") throw new Error("Wrong Azure catalog extractor");
  const bundle = linkedBundleSchema.parse(JSON.parse(input.body));
  const learn = new URL(bundle.index.url).hostname === "learn.microsoft.com";
  const openAi = learn ? catalogPivot(bundle.index.body, "azure-openai") : bundle.index.body;
  const others = learn
    ? catalogPivot(bundle.index.body, "azure-direct-others")
    : document(bundle, "/models-azure-direct-others.md");
  const partners = document(bundle, "/models-partners.md", "/models-from-partners");
  const models = new Map<string, ProviderModel>();

  lifecycle(
    models,
    input,
    document(
      bundle,
      "/concepts-model-retirement-schedule-content.md",
      "/model-retirement-schedule",
    ),
  );
  for (const suffix of [
    "/deployments-standard.md",
    "/deployments-provisioned.md",
    "/deployments-batch.md",
  ])
    availability(models, input, document(bundle, suffix));
  availability(
    models,
    input,
    document(bundle, "/models-sold-directly-by-azure-region-availability"),
  );

  for (const fact of [
    ...catalogFacts(openAi, serviceFamilies.openAi),
    ...catalogFacts(others, serviceFamilies.sold),
    ...catalogFacts(partners, serviceFamilies.partner),
  ]) {
    const candidates = [...models.values()].filter(
      (model) =>
        model.model_id.toLowerCase() === fact.id.toLowerCase() &&
        (fact.version === undefined || model.version === fact.version) &&
        model.status !== "retired" &&
        model.status !== "deprecated",
    );
    const exact = candidates.filter((model) => model.model_id === fact.id);
    const eligible = exact.length === 0 ? candidates : exact;
    const target = eligible.length === 1 ? eligible[0] : undefined;
    const id = target?.model_id ?? fact.id;
    const version = target?.version ?? fact.version;
    const tasks = modelTasks(id, fact.rawType, fact.details);
    upsert(models, {
      ...base(input, id, version),
      raw_type: fact.rawType,
      service_families: [fact.serviceFamily],
      api_endpoints: fact.apiEndpoints,
      availability: fact.availability,
      tasks,
      modalities: modelModalities(fact.rawType, fact.details, tasks),
      capabilities: capabilities(`${fact.rawType} ${fact.details}`),
      limits: fact.limits,
      status: target?.status ?? fact.status,
      release_stage: target?.release_stage ?? fact.releaseStage,
      pricing_state: "unknown",
    });
  }
  assistants(models, input, openAi);
  retiredHistory(
    models,
    input,
    document(bundle, "/concepts-retired-models-content.md", "/retired-models"),
  );

  const values = [...models.values()].map((model) => ({
    ...model,
    capabilities:
      model.availability?.some((item) => /batch/i.test(item.deployment_type)) === true
        ? { ...model.capabilities, batch: true }
        : model.capabilities,
  }));
  assertItemCount("Azure model catalog", values.length, extractor.minModels, extractor.maxModels);
  return { models: values.sort((left, right) => left.uid.localeCompare(right.uid)) };
}

function azurePortalModelId(item: unknown): string | undefined {
  if (item === null || typeof item !== "object") return undefined;
  const properties = Reflect.get(item, "properties");
  if (properties === null || typeof properties !== "object") return undefined;
  const name = Reflect.get(properties, "name");
  return typeof name === "string" ? name : undefined;
}

function azurePortalIdentity(item: AzurePortalModel): { id: string; version: string } {
  const separator = item.properties.id.lastIndexOf(":");
  if (separator < 1 || separator === item.properties.id.length - 1)
    throw new Error("Azure portal model ID omitted its exact version");
  const id = item.properties.id.slice(0, separator);
  const version = item.properties.id.slice(separator + 1);
  if (
    !modelIdSchema.safeParse(id).success ||
    !/^[A-Za-z0-9][A-Za-z0-9._-]*$/.test(version) ||
    item.properties.name !== id
  )
    throw new Error("Azure portal model identity changed shape");
  return { id, version };
}

function azurePortalServiceFamilies(
  catalogModels: readonly RetailCatalogModel[],
  id: string,
  version: string,
): string[] | undefined {
  const candidates = catalogModels.filter((model) => model.model_id === id);
  const exact = candidates.filter((model) => model.version === version);
  const versioned = candidates.filter((model) => model.version !== undefined);
  const eligible = exact.some((model) => model.service_families !== undefined)
    ? exact
    : versioned.some((model) => model.service_families !== undefined)
      ? versioned
      : candidates;
  const families = new Map<string, string[]>();
  for (const candidate of eligible) {
    if (candidate.service_families === undefined) continue;
    const value = [...new Set(candidate.service_families)].sort();
    families.set(stableCompactJson(value), value);
  }
  return families.size === 1 ? [...families.values()][0] : undefined;
}

function azurePortalFeatureSet(item: AzurePortalModel): Set<string> {
  const catalog = item.annotations.systemCatalogData;
  return new Set(
    [...(catalog.modelCapabilities ?? []), ...(catalog.featuresSupported ?? [])].map((value) =>
      value.toLowerCase().replaceAll("_", "-"),
    ),
  );
}

function azurePortalBoolean(
  explicit: boolean | null | undefined,
  observed: boolean,
): boolean | "unknown" {
  if (explicit === null || explicit === undefined) return observed ? true : "unknown";
  return observed && !explicit ? "unknown" : explicit;
}

function azurePortalDate(value: string | null | undefined): string | undefined {
  return value === null || value === undefined ? undefined : value.slice(0, 10);
}

function azurePortalStatus(
  item: AzurePortalModel,
  observedAt: string,
): Pick<ProviderModel, "deprecated_at" | "release_stage" | "retired_at" | "status"> {
  const catalog = item.annotations.systemCatalogData;
  const legacyAt = azurePortalDate(catalog.inferenceLegacyDate);
  const deprecatedAt = azurePortalDate(catalog.inferenceDeprecationDate);
  const retiredAt = azurePortalDate(catalog.inferenceRetirementDate);
  const today = observedAt.slice(0, 10);
  let status: ProviderModel["status"] = "unknown";
  let releaseStage: ProviderModel["release_stage"] = "unknown";
  if (catalog.lifecycle === "Generally Available" || catalog.lifecycle === "Generally available") {
    status = "active";
    releaseStage = "stable";
  } else if (catalog.lifecycle === "Preview" || catalog.preview === true) {
    status = "active";
    releaseStage = "preview";
  } else if (catalog.lifecycle === "Legacy") {
    status = "legacy";
  } else if (catalog.lifecycle === "Deprecated") {
    status = "deprecated";
  } else if (catalog.lifecycle === "Retired") {
    status = "retired";
  }
  if (legacyAt !== undefined && legacyAt <= today) status = "legacy";
  if (deprecatedAt !== undefined && deprecatedAt <= today) status = "deprecated";
  if (retiredAt !== undefined && retiredAt <= today) status = "retired";
  return {
    status,
    release_stage: releaseStage,
    ...(deprecatedAt === undefined ? {} : { deprecated_at: deprecatedAt }),
    ...(retiredAt === undefined ? {} : { retired_at: retiredAt }),
  };
}

export function parseAzurePortalCatalog(input: Input): SourceParseResult {
  const extractor = input.source.extractor;
  if (extractor.kind !== "azure-portal-catalog")
    throw new Error("Wrong Azure portal catalog extractor");
  if (input.catalogModels === undefined)
    throw new Error("Azure portal supplement requires the public catalog");
  const bundle = azurePortalBundleSchema.parse(JSON.parse(input.body));
  const rows = recognizeItems({
    label: "Azure portal model",
    items: bundle.models,
    schema: azurePortalModelSchema,
    modelId: azurePortalModelId,
    skipInvalidItems: true,
    ...(input.onContractFinding === undefined ? {} : { onFinding: input.onContractFinding }),
  });
  const models = new Map<string, ProviderModel>();
  const extensions = new Set<string>();
  for (const item of rows) {
    const deploymentOptions = item.annotations.tags.deploymentOptions
      .split(",")
      .map((value) => value.trim());
    if (
      item.kind !== "Versioned" ||
      item.properties.isAnonymous ||
      item.annotations.archived ||
      !item.annotations.labels.includes("latest") ||
      !deploymentOptions.includes("UnifiedEndpointMaaS")
    )
      continue;
    const { id, version } = azurePortalIdentity(item);
    const documented = input.catalogModels.some(
      (model) => model.model_id === id && model.version === version,
    );
    const serviceFamilyValues = azurePortalServiceFamilies(input.catalogModels, id, version);
    if (serviceFamilyValues === undefined) continue;
    const catalog = item.annotations.systemCatalogData;
    const lifecycle = documented
      ? ({
          status: "unknown",
          release_stage: "unknown",
        } satisfies Pick<ProviderModel, "release_stage" | "status">)
      : azurePortalStatus(item, input.observedAt);
    const featureSet = azurePortalFeatureSet(item);
    const hasFeature = (...values: string[]): boolean =>
      values.some((value) => featureSet.has(value));
    const tasks = orderedTasks(
      item.annotations.systemCatalogData.inferenceTasks.flatMap((task) => {
        const mapped = azurePortalTaskMap[task];
        if (mapped !== undefined) return [...mapped];
        extensions.add(`/annotations/systemCatalogData/inferenceTasks/${task}`);
        return [];
      }),
    );
    const modality = (value: string, output: boolean): Modality | undefined => {
      if (value === "audio" || value === "image" || value === "pdf" || value === "text")
        return value;
      if (output && value === "embeddings") return "embedding";
      if (output && value === "json") return;
      extensions.add(
        `/annotations/systemCatalogData/${output ? "outputModalities" : "inputModalities"}/${value}`,
      );
    };
    const modalities = {
      input: unique(
        (catalog.inputModalities ?? [])
          .map((value) => modality(value, false))
          .filter((value): value is Modality => value !== undefined),
      ),
      output: unique(
        (catalog.outputModalities ?? [])
          .map((value) => modality(value, true))
          .filter((value): value is Modality => value !== undefined),
      ),
    };
    const availability = [
      ...new Map(
        (catalog.deploymentSku ?? []).flatMap(({ name, locations }) =>
          locations.map((region): [string, NonNullable<ProviderModel["availability"]>[number]] => [
            `${name}\0${region.toLowerCase()}`,
            { region: region.toLowerCase(), deployment_type: name },
          ]),
        ),
      ).values(),
    ].sort((left, right) =>
      `${left.deployment_type}\0${left.region}`.localeCompare(
        `${right.deployment_type}\0${right.region}`,
      ),
    );
    const model: ProviderModel = {
      ...base(input, id, version),
      name: catalog.displayName,
      description: catalog.summary ?? item.annotations.description ?? undefined,
      service_families: serviceFamilyValues,
      tasks,
      modalities,
      capabilities: {
        ...unknownCapabilities(),
        reasoning: hasFeature("reasoning") ? true : "unknown",
        tool_call: azurePortalBoolean(
          catalog.supportsToolCalling,
          hasFeature("tool-calling", "function-calling"),
        ),
        structured_output: catalog.outputModalities?.includes("json") === true ? true : "unknown",
        streaming: hasFeature("streaming") ? true : "unknown",
        batch: azurePortalBoolean(catalog.enableBatch, hasFeature("batch")),
        fine_tuning: hasFeature("fine-tuning") ? true : "unknown",
        computer_use: hasFeature("computer-use") ? true : "unknown",
      },
      limits: {
        ...(catalog.textContextWindow === undefined || catalog.textContextWindow === null
          ? {}
          : { context_tokens: catalog.textContextWindow }),
        ...(catalog.maxInputTokens === undefined || catalog.maxInputTokens === null
          ? {}
          : { max_input_tokens: catalog.maxInputTokens }),
        ...(catalog.maxOutputTokens === undefined || catalog.maxOutputTokens === null
          ? {}
          : { max_output_tokens: catalog.maxOutputTokens }),
      },
      ...lifecycle,
      pricing_state: "unknown",
      ...(availability.length === 0 ? {} : { availability }),
    };
    upsert(models, model);
  }
  if (extensions.size > 0) input.onContractFinding?.(contractExtensionEvidence([...extensions]));
  const values = [...models.values()].sort((left, right) => left.uid.localeCompare(right.uid));
  assertItemCount(
    "Azure portal catalog supplement",
    values.length,
    extractor.minModels,
    extractor.maxModels,
  );
  return { models: values };
}

const azureClaudeMonths = new Map([
  ["January", "01"],
  ["February", "02"],
  ["March", "03"],
  ["April", "04"],
  ["May", "05"],
  ["June", "06"],
  ["July", "07"],
  ["August", "08"],
  ["September", "09"],
  ["October", "10"],
  ["November", "11"],
  ["December", "12"],
]);

function azureClaudeDate(value: string): string | undefined {
  const match = value.match(/^([A-Z][a-z]+) (\d{1,2}), (\d{4})$/);
  const month = match?.[1] === undefined ? undefined : azureClaudeMonths.get(match[1]);
  if (month === undefined || match?.[2] === undefined || match[3] === undefined) return;
  const date = `${match[3]}-${month}-${match[2].padStart(2, "0")}`;
  return z.iso.date().safeParse(date).success ? date : undefined;
}

function azureClaudeIdentity(label: string):
  | {
      id: string;
      conditions: SourcePriceFact["conditions"] | undefined;
    }
  | undefined {
  const scoped = anthropicPromptScope(plain(label));
  let scopeKnown = scoped !== undefined;
  const value = (scoped?.label ?? plain(label))
    .replace(/\s+\(([^)]*)\)/g, (_match, annotation: string) => {
      if (!/^(?:limited availability|legacy|deprecated|retired(?:, except .*)?)$/i.test(annotation))
        scopeKnown = false;
      return "";
    })
    .trim();
  const validity = value.match(/\s+(through|starting) ([A-Z][a-z]+ \d{1,2}, \d{4})$/);
  const date = validity?.[2] === undefined ? undefined : azureClaudeDate(validity[2]);
  if (validity !== null && date === undefined) scopeKnown = false;
  const name = value.slice(0, validity?.index ?? value.length).trim();
  if (!/^Claude [A-Za-z]+ \d+(?:[.]\d+)?$/.test(name)) return;
  const id = modelIdSchema.safeParse(
    name
      .toLowerCase()
      .replace(/[.]/g, "-")
      .replace(/[^a-z0-9]+/g, "-")
      .replace(/^-|-$/g, ""),
  );
  if (!id.success) return;
  return {
    id: id.data,
    conditions: scopeKnown
      ? {
          ...scoped?.conditions,
          ...(validity?.[1] === "through" && date !== undefined
            ? { effective_until: date, promotion: true }
            : validity?.[1] === "starting" && date !== undefined
              ? { effective_from: date }
              : {}),
        }
      : undefined,
  };
}

function azureClaudeAmount(value: string): string | undefined {
  return plain(value.replace(/<sup>\d+<\/sup>$/i, "")).match(
    /^\$((?:0|[1-9]\d*)(?:[.]\d+)?)(?: USD)? \/ MTok$/,
  )?.[1];
}

function azureClaudeRate(
  meter: SourcePriceFact["meter"],
  price: string,
  conditions: SourcePriceFact["conditions"],
  sourceRef: string,
  cacheTtlSeconds?: number,
): SourcePriceFact {
  return {
    meter,
    price,
    currency: "USD",
    unit: "million_tokens",
    conditions: {
      ...conditions,
      deployment_scope: "GlobalStandard",
      ...(cacheTtlSeconds === undefined ? {} : { cache_ttl_seconds: cacheTtlSeconds }),
    },
    source_ref: sourceRef,
    derived: false,
    raw_price: price,
    raw_unit: "MTok",
  };
}

function azureClaudeDataZoneRates(rates: readonly SourcePriceFact[]): SourcePriceFact[] {
  return rates.map((rate) => ({
    ...rate,
    price: multiplyDecimal(rate.price, "1.1"),
    conditions: {
      ...rate.conditions,
      deployment_scope: "DataZoneStandard",
      inference_geo: "us",
    },
    derived: true,
    derivation: "1.1 × published Claude rate for US Data Zone Standard",
    raw_price: undefined,
    raw_unit: "published Microsoft Foundry US Data Zone multiplier",
  }));
}

function azureClaudeFoundryContract(body: string, parsedTables: readonly MarkdownTable[]): boolean {
  const foundry = parsedTables.find(
    (table) =>
      table.section === "Claude in Microsoft Foundry pricing" &&
      headerIndex(table, /^Concept$/i) >= 0 &&
      headerIndex(table, /^Details$/i) >= 0,
  );
  const conceptColumn = foundry === undefined ? -1 : headerIndex(foundry, /^Concept$/i);
  const detailsColumn = foundry === undefined ? -1 : headerIndex(foundry, /^Details$/i);
  const conversion = foundry?.rows.find((row) => plain(row[conceptColumn] ?? "") === "Conversion");
  const rawDetails = conversion?.[detailsColumn] ?? "";
  const details = plain(rawDetails);
  const section = body.split(/^## Claude in Microsoft Foundry pricing\s*$/m)[1]?.split(/^## /m)[0];
  return (
    /standard per-model, per-feature rates/i.test(details) &&
    (/\[[^\]]+\]\((?:https:\/\/platform\.claude\.com\/docs\/en\/about-claude\/pricing(?:\.md)?)?#model-pricing\)/i.test(
      rawDetails,
    ) ||
      (!/\]\(/.test(rawDetails) && /same as Claude API pricing/i.test(details))) &&
    section !== undefined &&
    /US Data Zone Standard/i.test(section) &&
    /1\.1x pricing multiplier/i.test(section)
  );
}

function azureClaudeSupportsDataZone(id: string): boolean {
  const version = id.match(/^claude-[a-z]+-(\d+)(?:-(\d+))?$/);
  if (version?.[1] === undefined) return false;
  const major = Number(version[1]);
  const minor = Number(version[2] ?? 0);
  return major > 4 || (major === 4 && minor >= 6);
}

export function parseAzureClaudePricing(input: Input): SourceParseResult {
  const extractor = input.source.extractor;
  if (extractor.kind !== "azure-claude-pricing")
    throw new Error("Wrong Azure Claude pricing extractor");
  const catalogModels = input.catalogModels;
  if (catalogModels === undefined || catalogModels.length === 0)
    throw new Error("Azure Claude pricing requires the public catalog");
  const bundle = input.body.trimStart().startsWith("{")
    ? linkedBundleSchema.parse(JSON.parse(input.body))
    : undefined;
  const body = bundle?.index.body ?? input.body;
  const parsedTables = tables(body);
  if (!azureClaudeFoundryContract(body, parsedTables))
    throw new Error("Azure Claude delegated-pricing contract drifted");
  const priceColumns = [
    [/^Base input tokens$/i, "input_text", undefined],
    [/^5m cache writes$/i, "cache_write_text", 300],
    [/^1h cache writes$/i, "cache_write_text", 3_600],
    [/^Cache hits (?:&|and) refreshes$/i, "cache_read_text", undefined],
    [/^Output tokens$/i, "output_text", undefined],
  ] as const;
  const table = parsedTables.find(
    (candidate) =>
      candidate.section === "Model pricing" &&
      headerIndex(candidate, /^Model$/i) >= 0 &&
      priceColumns.every(([header]) => headerIndex(candidate, header) >= 0),
  );
  if (table === undefined || table.rows.length === 0)
    throw new Error("Azure Claude pricing page omitted the model price table");
  const modelColumn = headerIndex(table, /^Model$/i);
  const columns = priceColumns.map(([header, meter, ttl]) => ({
    index: headerIndex(table, header),
    meter,
    ttl,
  }));

  const models = new Map<string, ProviderModel>();
  for (const row of table.rows) {
    const identity = azureClaudeIdentity(row[modelColumn] ?? "");
    if (identity === undefined) {
      input.onPricingReconciliation?.({
        disposition: "unsupported",
        reason_code: "claude_price_label_unsupported",
        sample: plain(row[0] ?? "").slice(0, 256),
      });
      continue;
    }
    const candidates = catalogModels.filter(
      (model) =>
        model.model_id === identity.id &&
        model.status !== "retired" &&
        model.service_families?.includes(serviceFamilies.partner) === true,
    );
    if (candidates.length === 0) {
      input.onPricingReconciliation?.({
        disposition: "excluded",
        reason_code: "claude_price_model_not_offered",
        sample: identity.id,
      });
      continue;
    }
    const rates = columns.flatMap(({ index, meter, ttl }) => {
      const price = azureClaudeAmount(row[index] ?? "");
      if (price !== undefined)
        return [azureClaudeRate(meter, price, identity.conditions ?? {}, input.source.id, ttl)];
      input.onPricingReconciliation?.({
        disposition: "unsupported",
        reason_code: "claude_price_cell_unreadable",
        sample: `${identity.id}: ${meter}${ttl === undefined ? "" : `:${ttl}`}`,
      });
      return [];
    });
    if (rates.length === 0) continue;
    if (
      azureClaudeSupportsDataZone(identity.id) &&
      candidates.every((candidate) =>
        candidate.availability?.some(({ deployment_type }) =>
          /^data ?zone ?standard$/i.test(deployment_type),
        ),
      )
    )
      rates.push(...azureClaudeDataZoneRates(rates));
    const uid = modelUid(input.provider.id, identity.id);
    const current =
      models.get(uid) ??
      ({
        ...base(input, identity.id),
        pricing_state: "numeric",
        price_facts: [],
      } satisfies ProviderModel);
    if (identity.conditions === undefined) {
      current.raw_price_facts.push(
        ...rates.map((rate) => ({
          term_key: `unparsed:${rate.meter}${rate.conditions.cache_ttl_seconds === undefined ? "" : `:${rate.conditions.cache_ttl_seconds}`}`,
          impact: "base_price" as const,
          reason: "unknown_applicability" as const,
          conditions: rate.conditions,
          source_ref: input.source.id,
          raw: {
            label: plain(row[modelColumn] ?? ""),
            amount: rate.price,
            denomination: rate.currency,
            meter: rate.meter,
            unit: "MTok",
            ...(rate.derivation === undefined ? {} : { formula: rate.derivation }),
          },
        })),
      );
    } else current.price_facts.push(...rates);
    current.pricing_state = current.price_facts.length > 0 ? "numeric" : "unknown";
    models.set(uid, current);
    input.onPricingReconciliation?.({
      disposition: identity.conditions === undefined ? "unresolved" : "normalized",
      reason_code:
        identity.conditions === undefined
          ? "claude_price_scope_unresolved"
          : "claude_public_rate_row",
      sample: identity.id,
    });
  }

  const fastDocuments =
    bundle?.documents.filter(
      (d) =>
        new URL(d.url).origin === "https://platform.claude.com" &&
        new URL(d.url).pathname === "/docs/en/build-with-claude/fast-mode.md",
    ) ?? [];
  if (fastDocuments.length > 1)
    input.onContractFinding?.(contractExtensionEvidence(["/documents/fast-mode"]));
  const fastDocument = fastDocuments.length === 1 ? fastDocuments[0] : undefined;
  if (fastDocument !== undefined) {
    try {
      applyAzureClaudeFast(input, body, fastDocument.body, parsedTables, models, catalogModels);
    } catch {
      input.onContractFinding?.(contractExtensionEvidence(["/documents/fast-mode"]));
    }
  }
  const values = [...models.values()].map((model) => ({
    ...model,
    price_facts: [
      ...new Map(
        model.price_facts.map((rate) => [
          `${rate.meter}\0${rate.price}\0${rate.unit}\0${JSON.stringify(rate.conditions)}`,
          rate,
        ]),
      ).values(),
    ],
  }));
  assertItemCount(
    "Azure Claude-priced models",
    values.length,
    extractor.minModels,
    extractor.maxModels,
  );
  return {
    models: values.sort((left, right) => left.uid.localeCompare(right.uid)),
    inference_prices: [],
  };
}

function applyAzureClaudeFast(
  input: Input,
  pricingBody: string,
  fastBody: string,
  pricingTables: readonly MarkdownTable[],
  models: Map<string, ProviderModel>,
  catalog: NonNullable<Input["catalogModels"]>,
): void {
  const mappings = tables(fastBody).filter(
    (t) => t.headers.join("|") === "Model|Fast mode model ID",
  );
  const prices = pricingTables.filter(
    (t) =>
      (t.section === "Fast mode pricing" || t.subsection === "Fast mode pricing") &&
      t.headers.join("|") === "Model|Input|Output",
  );
  if (
    mappings.length !== 1 ||
    prices.length !== 1 ||
    !/On \[Claude in Microsoft Foundry\]\(https:\/\/platform\.claude\.com\/docs\/en\/build-with-claude\/claude-in-microsoft-foundry\), fast mode has its own model IDs, and the deployment sets the speed\./.test(
      fastBody,
    ) ||
    !/leave out `speed`/.test(fastBody)
  )
    throw new Error("Unknown Foundry Fast identity contract");
  const cachePolicy =
    /\[Prompt caching multipliers\]\([^\n]+\) apply on top of fast mode pricing\./.test(
      pricingBody,
    );
  const seen = new Set<string>();
  const staged: ProviderModel[] = [];
  for (const row of mappings[0]?.rows ?? []) {
    const identity = azureClaudeIdentity(row[0] ?? "");
    const id = modelIdSchema.safeParse(plain(row[1] ?? ""));
    if (!identity || !id.success || seen.has(id.data))
      throw new Error("Ambiguous Foundry Fast mapping");
    seen.add(id.data);
    const candidates = catalog.filter(
      (m) =>
        m.model_id === id.data &&
        m.status !== "retired" &&
        m.service_families?.includes(serviceFamilies.partner),
    );
    if (candidates.length === 0) continue;
    const rows = prices[0]?.rows.filter((r) => plain(r[0] ?? "") === plain(row[0] ?? "")) ?? [];
    if (rows.length !== 1) {
      input.onPricingReconciliation?.({
        disposition: "unresolved",
        reason_code: "claude_fast_price_not_unique",
        sample: id.data,
      });
      continue;
    }
    const rates: SourcePriceFact[] = [];
    for (const [index, meter] of [
      [1, "input_text"],
      [2, "output_text"],
    ] as const) {
      const price = azureClaudeAmount(rows[0]?.[index] ?? "");
      if (price !== undefined)
        rates.push(azureClaudeRate(meter, price, { speed: "fast" }, input.source.id));
      else
        input.onPricingReconciliation?.({
          disposition: "unsupported",
          reason_code: "claude_fast_price_cell_unreadable",
          sample: `${id.data}:${meter}`,
        });
    }
    const fastInput = rates.find((r) => r.meter === "input_text");
    const base = models.get(modelUid(input.provider.id, identity.id));
    const inputs =
      base?.price_facts.filter(
        (r) =>
          r.meter === "input_text" &&
          r.conditions.deployment_scope === "GlobalStandard" &&
          Object.keys(r.conditions).length === 1,
      ) ?? [];
    const standardInput = inputs.length === 1 ? inputs[0] : undefined;
    if (cachePolicy && fastInput && standardInput && !decimalsEqual(standardInput.price, "0")) {
      for (const rate of base?.price_facts ?? []) {
        if (
          !["cache_read_text", "cache_write_text"].includes(rate.meter) ||
          rate.conditions.deployment_scope !== "GlobalStandard" ||
          Object.keys(rate.conditions).some(
            (k) => !["deployment_scope", "cache_ttl_seconds"].includes(k),
          )
        )
          continue;
        const price = rationalToFiniteDecimal(
          multiplyRationals(
            rationalFromDecimal(fastInput.price),
            divideRationals(
              rationalFromDecimal(rate.price),
              rationalFromDecimal(standardInput.price),
            ),
          ),
        );
        if (price === undefined) continue;
        rates.push({
          ...rate,
          price,
          conditions: { ...rate.conditions, speed: "fast" },
          derived: true,
          raw_price: undefined,
          raw_unit: "published prompt-cache multiplier applied to Fast input",
          derivation: `${fastInput.price} × (${rate.price} / ${standardInput.price})`,
        });
      }
    }
    if (rates.length === 0) continue;
    if (
      candidates.every((m) =>
        m.availability?.some((a) => /^data ?zone ?standard$/i.test(a.deployment_type ?? "")),
      )
    )
      rates.push(...azureClaudeDataZoneRates(rates));
    staged.push({
      ...baseModel({
        providerId: input.provider.id,
        id: id.data,
        name: id.data,
        sourceId: input.source.id,
        observedAt: input.observedAt,
      }),
      pricing_state: "numeric",
      price_facts: rates,
    });
  }
  for (const model of staged) {
    models.set(model.uid, model);
    input.onPricingReconciliation?.({
      disposition: "normalized",
      reason_code: "claude_fast_public_rate_row",
      sample: model.model_id,
    });
  }
}

function booleanCapability(values: Map<string, string>, keys: string[]): boolean | "unknown" {
  for (const key of keys) {
    const value = values.get(key.toLowerCase())?.toLowerCase();
    if (value === "true") return true;
    if (value === "false") return false;
  }
  return "unknown";
}

function integerCapability(values: Map<string, string>, keys: string[]): number | undefined {
  for (const key of keys) {
    const raw = values.get(key.toLowerCase());
    if (raw === undefined || !/^\d+$/.test(raw)) continue;
    const value = Number(raw);
    if (Number.isSafeInteger(value)) return value;
  }
}

function apiStatus(
  value: z.infer<typeof azureModelSchema>["model"]["lifecycleStatus"],
  retiredAt: string | undefined,
  observedAt: string,
): Pick<ProviderModel, "status" | "release_stage"> {
  if (retiredAt !== undefined && retiredAt <= observedAt.slice(0, 10))
    return { status: "retired", release_stage: "unknown" };
  if (value === "Preview") return { status: "active", release_stage: "preview" };
  if (value === "Stable" || value === "GenerallyAvailable")
    return { status: "active", release_stage: "stable" };
  if (value === "Legacy") return { status: "legacy", release_stage: "unknown" };
  if (value === "Deprecating") return { status: "deprecated", release_stage: "unknown" };
  if (value === "Deprecated") return { status: "retired", release_stage: "unknown" };
  return { status: "unknown", release_stage: "unknown" };
}

function retailWords(value: string): string {
  return value
    .toLowerCase()
    .replace(/[^a-z0-9]+/g, " ")
    .trim();
}

const retailQualifierTokens = new Set([
  "az",
  "audio",
  "batch",
  "cache",
  "cached",
  "cchd",
  "cd",
  "completion",
  "context",
  "creation",
  "data",
  "datazone",
  "dzone",
  "dz",
  "dzn",
  "diarization",
  "gl",
  "glbl",
  "global",
  "image",
  "in",
  "inp",
  "inpt",
  "input",
  "long",
  "longco",
  "million",
  "minute",
  "minutes",
  "opt",
  "out",
  "outp",
  "outpt",
  "output",
  "pp",
  "preview",
  "prompt",
  "processing",
  "regional",
  "regnl",
  "rg",
  "rgnl",
  "second",
  "seconds",
  "shortco",
  "short",
  "speech",
  "standard",
  "std",
  "text",
  "thousand",
  "token",
  "tokens",
  "txt",
  "video",
  "wr",
  "write",
  "zone",
]);

const retailIdentityTokenAliases: Readonly<Record<string, string>> = {
  aud: "audio",
  ccchd: "cached",
  doc: "document",
  img: "image",
  mn: "mini",
  prvw: "preview",
  rt: "realtime",
  sp: "speciale",
  tcrb: "transcribe",
  trb: "turbo",
  trscb: "transcribe",
};

function retailIdentityTokens(value: string): string[] {
  const expanded = value
    .toLowerCase()
    .replace(/\bgpt[- ]?3[.]5\b/g, "gpt35")
    .replace(/\bgpt4omini\b/g, "gpt 4o mini")
    .replace(/\bgpt4o\b/g, "gpt 4o")
    .replace(/\bgpt35\b/g, "gpt 35")
    .replace(/\brealtimeprvw\b/g, "realtime preview")
    .replace(/\bv(\d+(?:[.]\d+)*)\b/g, "v $1")
    .replace(/\bturbo(?=\d)/g, "turbo ")
    .replace(/\b(?:aud|audio|text|txt)(?=\d{4,8}\b)/g, "$& ");
  const tokens = retailWords(expanded)
    .split(/\s+/)
    .filter(Boolean)
    .map((token) => retailIdentityTokenAliases[token] ?? token);
  return tokens.map((token, index) =>
    token === "d" && tokens[index - 1] === "transcribe" ? "diarize" : token,
  );
}

function versionMarkers(version: string | undefined): string[] {
  if (version === undefined) return [];
  const normalized = retailWords(version);
  const digits = version.replace(/\D/g, "");
  const date = version.match(/^(\d{4})-(\d{2})-(\d{2})$/);
  const semantic = version.match(/^[a-z]+(?=[-_])/i)?.[0]?.toLowerCase();
  return unique([
    ...(normalized === "" || /^\d{1,3}$/.test(version) ? [] : [normalized]),
    ...(digits.length >= 4 ? [digits, digits.slice(-4)] : []),
    ...(date === null ? [] : [`${date[2]}${date[3]}${date[1]}`, `${date[1]} ${date[2]}${date[3]}`]),
    ...(semantic === undefined || semantic === "preview" ? [] : [semantic]),
  ]);
}

function markerPresent(tokens: readonly string[], marker: string): boolean {
  const markerTokens = marker.split(/\s+/);
  if (markerTokens.length === 1) return tokens.includes(marker);
  return ` ${tokens.join(" ")} `.includes(` ${marker} `);
}

function retailCatalogQualifier(token: string): boolean {
  return retailQualifierTokens.has(token) || /^\d+(?:k|m|p|s)$/.test(token);
}

function identityWeight(token: string): number {
  if (["gpt", "mini", "preview"].includes(token)) return 1;
  if (["audio", "image", "text"].includes(token)) return 2;
  if (/^\d/.test(token)) return 3;
  return 4;
}

interface CatalogIdentityMatch {
  model: RetailCatalogModel;
  score: number;
  markers: string[];
}

function isRetailPricedModel(model: RetailCatalogModel): boolean {
  return model.service_families?.some((family) => retailServiceFamilies.has(family)) === true;
}

function signatureMatch(
  signature: readonly string[],
  sku: readonly string[],
  markers: readonly string[],
  legacyVersionQualifiers: boolean,
): number | undefined {
  const matched = new Set<number>();
  let cursor = 0;
  let skipped = 0;
  let score = 0;
  for (const token of signature) {
    const index = sku.indexOf(token, cursor);
    if (index < 0) return;
    skipped += index - cursor;
    matched.add(index);
    cursor = index + 1;
    score += identityWeight(token);
  }
  const markerTokens = new Set(
    markers.filter((marker) => markerPresent(sku, marker)).flatMap((marker) => marker.split(/\s+/)),
  );
  if (
    sku.some(
      (token, index) =>
        !matched.has(index) &&
        !markerTokens.has(token) &&
        !retailCatalogQualifier(token) &&
        !(legacyVersionQualifiers && /^\d{4,8}$/.test(token)),
    )
  )
    return;
  return score * 100 + signature.length * 10 - skipped;
}

function withoutReleaseSuffix(tokens: readonly string[]): string[] | undefined {
  const last = tokens.at(-1);
  const penultimate = tokens.at(-2);
  if (last === undefined) return;
  if (/^\d{4}$/.test(last) && penultimate !== undefined && /^(?:0?[1-9]|1[0-2])$/.test(penultimate))
    return tokens.slice(0, -2);
  if (/^(?:20\d{2}|2[4-9]\d{2})$/.test(last)) return tokens.slice(0, -1);
}

function withoutMinorZero(tokens: readonly string[]): string[] | undefined {
  const index = tokens.findIndex(
    (token, candidate) =>
      token === "0" &&
      candidate > 0 &&
      /^\d+$/.test(tokens[candidate - 1] ?? "") &&
      (candidate === tokens.length - 1 || !/^\d+$/.test(tokens[candidate + 1] ?? "")),
  );
  return index < 0 ? undefined : [...tokens.slice(0, index), ...tokens.slice(index + 1)];
}

function modelSignatures(model: RetailCatalogModel, productScope: readonly string[]): string[][] {
  const signatures = [model.model_id, model.name, ...model.aliases].flatMap((value) => {
    const tokens = retailIdentityTokens(value);
    const withoutPreview = tokens.at(-1) === "preview" ? [tokens.slice(0, -1)] : [];
    const withoutPublisher = productScope.includes(tokens[0] ?? "") ? [tokens.slice(1)] : [];
    const withoutInstruct =
      productScope.includes("llama") && tokens.at(-1) === "instruct" ? [tokens.slice(0, -1)] : [];
    const baseVariants = [tokens, ...withoutPreview, ...withoutPublisher, ...withoutInstruct];
    const releaseVariants = baseVariants.flatMap((candidate) => {
      const withoutRelease = withoutReleaseSuffix(candidate);
      return withoutRelease === undefined ? [] : [withoutRelease];
    });
    const minorVariants = [...baseVariants, ...releaseVariants].flatMap((candidate) => {
      const withoutMinor = withoutMinorZero(candidate);
      return withoutMinor === undefined ? [] : [withoutMinor];
    });
    return [...baseVariants, ...releaseVariants, ...minorVariants];
  });
  signatures.push(
    ...signatures.flatMap((tokens) => (tokens[0] === "gpt" ? [tokens.slice(1)] : [])),
  );
  return [
    ...new Map(
      signatures.filter((tokens) => tokens.length > 0).map((tokens) => [tokens.join("\0"), tokens]),
    ).values(),
  ];
}

function retailProductCandidates(
  price: RetailIdentity,
  catalogModels: readonly RetailCatalogModel[],
): { models: RetailCatalogModel[]; scope: readonly string[] } {
  if (price.productName.startsWith("Azure OpenAI"))
    return { models: catalogModels.filter(isOpenAiRetailModel), scope: [] };
  const scope = retailProductScopes.get(price.productName) ?? [];
  const models = catalogModels.filter(
    (model) =>
      isRetailPricedModel(model) &&
      !isOpenAiRetailModel(model) &&
      (scope.length === 0 ||
        retailIdentityTokens(`${model.model_id} ${model.name}`).some((token) =>
          scope.includes(token),
        )),
  );
  return { models, scope };
}

function isOpenAiRetailModel(model: RetailCatalogModel): boolean {
  return model.service_families?.includes(serviceFamilies.openAi) === true;
}

function catalogRetailModelIdentity(
  price: RetailIdentity,
  catalogModels: readonly RetailCatalogModel[],
  legacyVersionQualifiers = false,
): { id: string; version?: string } | undefined {
  const openAi = price.productName.startsWith("Azure OpenAI");
  const label = openAi
    ? openAiRetailLabel(price.skuName)
    : price.productName === "Azure Mistral Models"
      ? price.skuName.replace(/^MM(?=\d)/, "Mistral Medium ")
      : price.skuName;
  const sku = retailIdentityTokens(label).filter((token) => !openAi || token !== "flex");
  const candidates = retailProductCandidates(price, catalogModels);
  const matches = candidates.models.flatMap((model): CatalogIdentityMatch[] => {
    const markers = versionMarkers(model.version);
    const score = Math.max(
      ...modelSignatures(model, candidates.scope).map(
        (signature) =>
          signatureMatch(signature, sku, markers, legacyVersionQualifiers) ??
          Number.NEGATIVE_INFINITY,
      ),
    );
    return Number.isFinite(score) ? [{ model, score, markers }] : [];
  });
  const explicitlyVersioned = matches.filter(({ markers }) =>
    markers.some((marker) => markerPresent(sku, marker)),
  );
  const eligible = explicitlyVersioned.length > 0 ? explicitlyVersioned : matches;
  const bestScore = Math.max(...eligible.map(({ score }) => score));
  const best = eligible.filter(({ score }) => score === bestScore);
  const modelIds = unique(best.map(({ model }) => model.model_id));
  if (modelIds.length !== 1) return;
  const id = modelIds[0];
  if (id === undefined) return;
  if (explicitlyVersioned.length === 0) return { id };
  const versions = unique(best.map(({ model }) => model.version));
  if (versions.length === 1 && versions[0] !== undefined) return { id, version: versions[0] };
}

function bindRetailModelIdentity(
  identity: { id: string; version?: string },
  catalogModels: readonly RetailCatalogModel[],
): { id: string; version?: string } | undefined {
  const candidates = catalogModels.filter(
    (model) => model.model_id === identity.id && isRetailPricedModel(model),
  );
  if (identity.version !== undefined)
    return candidates.some(({ version }) => version === identity.version) ? identity : undefined;
  if (candidates.some(({ version }) => version === undefined)) return identity;
  const candidate = candidates.length === 1 ? candidates[0] : undefined;
  return candidate === undefined
    ? undefined
    : {
        id: candidate.model_id,
        ...(candidate.version === undefined ? {} : { version: candidate.version }),
      };
}

function retailUnit(value: string, label = value): SourcePriceFact["unit"] | undefined {
  const unit = value.toLowerCase();
  const description = `${unit} ${label.toLowerCase()}`;
  if (/\b(?:1m|million)\b/.test(unit) && /\btokens?\b/.test(description)) return "million_tokens";
  if (/\b(?:1k|thousand)\b/.test(unit) && /\btokens?\b/.test(description)) return "thousand_tokens";
  if (/\btokens?\b/.test(description)) return "token";
  if (/\b(?:1k|thousand)\b/.test(unit) && /\b(?:calls?|requests?)\b/.test(description))
    return "thousand_requests";
  if (/\b(?:calls?|requests?|sessions?)\b/.test(description)) return "request";
  if (/\b(?:1k|thousand)\b/.test(unit) && /\bsearch(?:es)?\b/.test(description))
    return "thousand_search_units";
  if (/\bsearch(?:es)?\b/.test(description)) return "search_unit";
  if (/\b(?:1k|thousand)\b/.test(unit) && /\bpages?\b/.test(description)) return "thousand_pages";
  if (/\bpages?\b/.test(description)) return "page";
  if (/\bmegapixels?\b/.test(description)) return "million_pixels";
  if (/\bimages?\b/.test(description)) return "image";
  if (/\bseconds?\b/.test(description)) return "second";
  if (/\bminutes?\b/.test(description)) return "minute";
  if (/\bhours?\b/.test(description)) return "unit_hour";
}

function retailMeter(
  label: string,
  unit: SourcePriceFact["unit"],
): SourcePriceFact["meter"] | undefined {
  const value = ` ${retailWords(label)} `;
  const input = /\b(?:in|inp|inpt|input|prompt)\b/.test(value);
  const output = /\b(?:opt|out|outp|outpt|output|completion)\b/.test(value);
  const cache = /\b(?:cache|cached|ccchd|cchd|cd)\b/.test(value);
  const cacheWrite = cache && /\b(?:writes?|wr|creation)\b/.test(value);
  const text = /\b(?:text|txt)(?:\b|(?=\d))/.test(value);
  const image = !text && /\b(?:img|image)(?:\b|(?=\d))/.test(value);
  const audio = !text && !image && /\b(?:aud|audio|speech)(?:\b|(?=\d))/.test(value);
  const video = /\bvideo\b/.test(value);
  if (
    (unit === "page" || unit === "thousand_pages") &&
    /\b(?:document ai|doc ai|ocr)\b/.test(value)
  )
    return "input_image";
  if (unit === "unit_hour" && /provisioned|\bptu\b/.test(value)) return "provisioned_throughput";
  if (cacheWrite && audio) return "cache_write_audio";
  if (cacheWrite && image) return "cache_write_image";
  if (cacheWrite) return "cache_write_text";
  if (cache && audio) return "cache_read_audio";
  if (cache && image) return "cache_read_image";
  if (cache) return "cache_read_text";
  if (/embedding/.test(value)) return "embedding";
  if (/rerank/.test(value)) return "rerank_request";
  if (video && input) return "input_video";
  if (video && output) return "output_video";
  if (video) return "video_generation";
  if (image && input) return "input_image";
  if (image && output) return "output_image";
  if (image) return "image_generation";
  if (audio && output) return "output_audio";
  if (audio && (input || unit === "unit_hour")) return "input_audio";
  if (output) return "output_text";
  if (input) return "input_text";
}

function retailConditions(price: RetailPrice): SourcePriceFact["conditions"] {
  const openAi = price.productName.startsWith("Azure OpenAI");
  return retailLabelConditions(
    openAi ? openAiRetailLabel(price.skuName) : price.skuName,
    price.armRegionName,
    openAi,
  );
}

// Native GPT SKUs abbreviate both the model number and the processing/context class.
// Keep this expansion inside Azure OpenAI: Flex is also a BFL model identity.
function openAiRetailLabel(label: string): string {
  return label
    .replace(
      /\b(54|55|56|61)(?=\s|luna|sol|terra)/gi,
      (digits) => `${digits.slice(0, 1)}.${digits.slice(1)} `,
    )
    .replace(/\bShCo\b/gi, "ShortCo")
    .replace(/\bLoCo\b/gi, "LongCo")
    .replace(/\bFl\b/gi, "Flex");
}

function retailLabelConditions(
  label: string,
  region: string,
  openAi = false,
): SourcePriceFact["conditions"] {
  const sku = ` ${retailWords(label)} `;
  const batch = /\bbatch\b/.test(sku);
  const priority = /\b(?:pp|priority processing)\b/.test(sku);
  const flex = openAi && /\bflex\b/.test(sku);
  const global = /\b(?:global|glbl|gl)\b/.test(sku);
  const dataZone = /\b(?:data zone|datazone|dzone|dz|dzn)\b/.test(sku);
  const regional = /\b(?:regional|regnl|rgnl|rg)\b/.test(sku);
  const deployment =
    global || dataZone || regional
      ? `${global ? "Global" : dataZone ? "DataZone" : ""}${batch ? "Batch" : "Standard"}`
      : undefined;
  return {
    ...(region === "" ? {} : { region }),
    ...(deployment === undefined ? {} : { deployment_scope: deployment }),
    ...(batch
      ? { service_tier: "batch" }
      : priority
        ? { service_tier: "priority" }
        : flex
          ? { service_tier: "flex" }
          : openAi || /\bstandard (?:pricing|processing)\b/.test(sku)
            ? { service_tier: "standard" }
            : {}),
    ...(/\b(?:longco|long context)\b/.test(sku)
      ? { context_tier: "long_context" }
      : /\b(?:shortco|short context)\b/.test(sku)
        ? { context_tier: "short_context" }
        : {}),
  };
}

function isBaseRetailPrice({ productName, skuName }: RetailIdentity): boolean {
  if (
    [
      "Azure OpenAI Free Meter",
      "Azure OpenAI PP FT GPT4s",
      "Foundry Local Azure Open AI",
      "Managed Compute",
    ].includes(productName)
  )
    return false;
  const sku = ` ${retailWords(skuName)} `;
  return (
    !/\b(?:available|fine tuned|finetuned|ft|grader|grdr|hosting|hstng|overage|provisioned|rft|training|trng)\b/.test(
      sku,
    ) && !/\b(?:assistants?|code interpreter|file search)\b/.test(sku)
  );
}

function retailValidity(price: RetailPrice): string | undefined {
  return (
    [price.effectiveStartDate, price.effectiveEndDate]
      .filter((value) => value !== undefined)
      .join(" – ") || undefined
  );
}

// Offline transcription charges for the supplied audio. The realtime rows establish
// duration but do not say which session clock or response field to use.
function azureAudioDurationMeter(id: string) {
  if (id === "gpt-transcribe") return "input_audio";
  if (["gpt-realtime-whisper", "gpt-realtime-translate", "gpt-live-transcribe"].includes(id))
    return "inference";
}

function retailDurationMeter(price: RetailPrice) {
  if (
    price.productName !== "Azure OpenAI Media" ||
    price.meterName !== price.skuName + " Unit" ||
    price.unitOfMeasure !== "1 Hour"
  )
    return;
  if (/^(?:Live 1 (?:Gl|DZ)|gpt-live-1\.1 (?:Gl|Dz))$/.test(price.skuName))
    return "session_runtime";
  const id =
    /^(gpt-realtime-(?:whisper|translate)) Opt Gl$/.exec(price.skuName)?.[1] ??
    /^(gpt-(?:live-)?transcribe) (?:Gl|Dz)$/.exec(price.skuName)?.[1];
  if (id) return azureAudioDurationMeter(id);
}

function retailPriceFact(
  price: RetailPrice,
  label: string,
  conditions: SourcePriceFact["conditions"],
  sourceRef: string,
  defaultMeter?: SourcePriceFact["meter"],
): SourcePriceFact | undefined {
  const duration = retailDurationMeter(price);
  const unit = duration ? "hour" : retailUnit(price.unitOfMeasure, label);
  if (unit === undefined) return;
  // Embedding SKUs distinguish the modality of the billed input tokens.
  const embeddingSku =
    defaultMeter === "embedding" &&
    price.productName === "Cohere Models" &&
    price.meterName === price.skuName + " Tokens" &&
    ["token", "thousand_tokens", "million_tokens"].includes(unit)
      ? /^Embed .+ (Img|Txt) (?:Glbl|DZ)$/i.exec(price.skuName)?.[1]?.toLowerCase()
      : undefined;
  const modality = embeddingSku === "img" ? "image" : embeddingSku === "txt" ? "text" : undefined;
  // Microsoft's Decision 1 price table places this exact SKU's tariff in the input column.
  const decisionInput =
    price.productName === "Microsoft Decision Models" &&
    price.skuName === "Microsoft Decision 1" &&
    price.meterName === "Microsoft Decision 1 1M Tokens" &&
    price.unitOfMeasure === "1M";
  const meter = modality
    ? "embedding"
    : (duration ?? retailMeter(label, unit) ?? (decisionInput ? "input_text" : defaultMeter));
  if (meter === undefined) return;
  const rawValidity = retailValidity(price);
  return {
    meter,
    price: price.retailPrice,
    currency: price.currencyCode,
    unit,
    conditions: {
      ...conditions,
      ...(modality && { modality }),
      ...(price.effectiveStartDate === undefined
        ? {}
        : { effective_from: price.effectiveStartDate }),
    },
    source_ref: sourceRef,
    source_locator: { kind: "meter", value: price.meterId },
    derived: false,
    raw_price: price.retailPrice,
    raw_unit: price.unitOfMeasure,
    ...(rawValidity === undefined ? {} : { raw_validity: rawValidity }),
  };
}

function retailDefaultMeter(
  identity: { id: string; version?: string },
  catalogModels: readonly RetailCatalogModel[],
): SourcePriceFact["meter"] | undefined {
  const candidates = catalogModels.filter(
    (model) =>
      model.model_id === identity.id &&
      isRetailPricedModel(model) &&
      (identity.version === undefined || model.version === identity.version),
  );
  const meters = unique(
    candidates.flatMap(({ tasks }) =>
      tasks.flatMap((task): SourcePriceFact["meter"][] => {
        switch (task) {
          case "embeddings":
            return ["embedding"];
          case "image_generation":
            return ["image_generation"];
          case "ocr":
            return ["input_image"];
          case "reranking":
            return ["rerank_request"];
          case "speech_synthesis":
            return ["output_audio"];
          case "transcription":
          case "translation":
            return ["input_audio"];
          case "video_generation":
            return ["video_generation"];
          default:
            return [];
        }
      }),
    ),
  );
  return meters.length === 1 ? meters[0] : undefined;
}

export function parseAzureRetailPrices(input: Input): SourceParseResult {
  const extractor = input.source.extractor;
  if (extractor.kind !== "azure-retail-prices")
    throw new Error("Wrong Azure Retail Prices extractor");
  const label = "Azure Retail Prices";
  const bundle = recognizeValue(label, azureRetailBundleSchema, parseSourceJson(input.body, label));
  const prices = recognizeItems({
    label: "Azure retail price",
    items: bundle.prices,
    schema: publicRetailPriceSchema,
    skipInvalidItems: true,
    ...(input.onContractFinding === undefined ? {} : { onFinding: input.onContractFinding }),
  });
  const currentCatalog = input.catalogModels;
  if (currentCatalog === undefined || currentCatalog.length === 0)
    throw new Error("Azure Retail Prices require the public catalog");
  const currentIds = new Set(
    currentCatalog.flatMap(({ model_id, aliases }) => [model_id, ...aliases]),
  );
  const previousCatalog = input.previousCatalogModels ?? [];
  const previousVersions = new Set(previousCatalog.map(({ uid }) => uid));
  // A missing unversioned tuple and a newly introduced version have different implications.
  // Keep the verified family owner for unqualified SKUs if the current versions were already known.
  const stableFamilies = new Set(currentCatalog.map((model) => model.model_id));
  for (const model of currentCatalog) {
    if (model.version === undefined || !previousVersions.has(model.uid))
      stableFamilies.delete(model.model_id);
    for (const alias of model.aliases) stableFamilies.delete(alias);
  }
  // Learn family names and registry names can differ only in capitalization.
  // Fold for this join, keeping the native IDs for both publication and version checks.
  const currentSpellings = [...currentIds];
  const currentFolded = new Set(currentSpellings.map((id) => id.toLowerCase()));
  const priorFamilies = new Map<string, Pick<ProviderModel, "uid" | "model_id">>();
  const stableVersions = new Map<string, typeof currentCatalog>();
  for (const id of stableFamilies) {
    const folded = id.toLowerCase();
    if (currentSpellings.some((other) => other !== id && other.toLowerCase() === folded)) continue;
    const versions = currentCatalog.filter((m) => m.model_id === id && isRetailPricedModel(m));
    if (versions.length > 1) stableVersions.set(id, versions);
    const owners = previousCatalog.filter(
      (m) => m.version === undefined && m.model_id.toLowerCase() === folded,
    );
    const [owner] = owners;
    if (
      owners.length === 1 &&
      owner &&
      !owner.aliases.some((alias) => currentFolded.has(alias.toLowerCase())) &&
      !azureRetailModelRetired(owner, input.observedAt)
    )
      priorFamilies.set(id, owner);
  }
  const catalogModels = [
    ...currentCatalog,
    ...previousCatalog.filter(
      (model) =>
        !currentIds.has(model.model_id) &&
        !model.aliases.some((alias) => currentIds.has(alias)) &&
        !azureRetailModelRetired(model, input.observedAt),
    ),
  ];
  const familyOwners = new Set([...priorFamilies.values()].map((model) => model.uid));
  const matchingModels = catalogModels.filter((model) => !familyOwners.has(model.uid));
  const previousIds = new Set(
    previousCatalog.flatMap(({ model_id, aliases }) => [model_id, ...aliases]),
  );
  const changedVersionSubjects = new Set(
    currentCatalog.flatMap(({ uid, model_id, aliases, version }) =>
      version !== undefined &&
      !previousVersions.has(uid) &&
      [model_id, ...aliases].some((id) => previousIds.has(id))
        ? [uid]
        : [],
    ),
  );

  const models = new Map<string, ProviderModel>();
  const unmatchedVersionMeters = new Set<string>();
  const unsupportedSamples = new Set<string>();
  const remainingDiagnostics: PricingReconciliationItem[] = [];
  for (const price of prices) {
    const sample = `${price.productName} / ${price.skuName} / ${price.meterName}`.slice(0, 256);
    if (!isBaseRetailPrice(price)) {
      input.onPricingReconciliation?.({
        disposition: "excluded",
        reason_code: "non_base_consumption_row",
        sample,
      });
      continue;
    }
    const parsedIdentity = catalogRetailModelIdentity(price, matchingModels);
    if (parsedIdentity === undefined) {
      // The same native row can disqualify an older binding that discarded its version marker.
      const hasVersionMarker = retailIdentityTokens(price.skuName).some((token) =>
        /^\d{4,8}$/.test(token),
      );
      const formerIdentity = hasVersionMarker
        ? catalogRetailModelIdentity(price, matchingModels, true)
        : undefined;
      const formerBinding =
        formerIdentity === undefined
          ? undefined
          : bindRetailModelIdentity(formerIdentity, catalogModels);
      if (formerBinding !== undefined)
        unmatchedVersionMeters.add(
          azureRetailMeterKey(
            modelUid(input.provider.id, formerBinding.id, formerBinding.version),
            price.meterId,
            price.armRegionName,
          ),
        );
      remainingDiagnostics.push({
        disposition: "unbound",
        reason_code:
          formerBinding === undefined
            ? "retail_identity_not_unique"
            : "retail_version_marker_unmatched",
        sample,
      });
      continue;
    }
    const accepted = ({ uid }: { uid: string }) =>
      input.previousRetailMeters?.has(azureRetailMeterKey(uid, price.meterId, price.armRegionName));
    const family =
      parsedIdentity.version === undefined ? priorFamilies.get(parsedIdentity.id) : undefined;
    let identity =
      family && accepted(family)
        ? { id: family.model_id }
        : bindRetailModelIdentity(parsedIdentity, catalogModels);
    // Returning portal versions can make an unchanged, unqualified SKU ambiguous.
    // A receipt names one version only for this exact native meter and region.
    if (!identity && parsedIdentity.version === undefined) {
      const [owner, other] = stableVersions.get(parsedIdentity.id)?.filter(accepted) ?? [];
      if (owner?.version && !other && !azureRetailModelRetired(owner, input.observedAt))
        identity = { id: owner.model_id, version: owner.version };
    }
    if (
      identity === undefined ||
      (parsedIdentity.version === undefined &&
        changedVersionSubjects.has(modelUid(input.provider.id, identity.id, identity.version)))
    ) {
      remainingDiagnostics.push({
        disposition: "ambiguous",
        reason_code: "retail_version_not_unique",
        sample,
      });
      continue;
    }
    const fact = retailPriceFact(
      price,
      `${price.meterName} ${price.skuName}`,
      retailConditions(price),
      input.source.id,
      retailDefaultMeter(identity, catalogModels),
    );
    if (fact === undefined) {
      const diagnostic: PricingReconciliationItem = {
        disposition: "unsupported",
        reason_code: "retail_meter_or_unit_unsupported",
        repair_subject: [
          identity.id,
          identity.version ?? "",
          price.meterId,
          price.armRegionName,
          price.unitOfMeasure,
        ],
        sample,
      };
      if (unsupportedSamples.has(sample)) remainingDiagnostics.push(diagnostic);
      else {
        unsupportedSamples.add(sample);
        input.onPricingReconciliation?.(diagnostic);
      }
      continue;
    }
    input.onPricingReconciliation?.({
      disposition: "normalized",
      reason_code: "retail_row_bound",
    });
    const uid = modelUid(input.provider.id, identity.id, identity.version);
    const current =
      models.get(uid) ??
      ({
        ...base(input, identity.id, identity.version),
        pricing_state: "numeric",
        price_facts: [],
      } satisfies ProviderModel);
    current.price_facts.push(fact);
    models.set(uid, current);
  }

  const values = [...models.values()].map((model) => ({
    ...model,
    price_facts: [
      ...new Map(
        model.price_facts.map((rate) => [
          `${rate.meter}\0${rate.price}\0${rate.currency}\0${rate.unit}\0${JSON.stringify(rate.conditions)}`,
          rate,
        ]),
      ).values(),
    ],
  }));
  assertItemCount(
    "Azure retail-priced models",
    values.length,
    extractor.minModels,
    extractor.maxModels,
  );
  for (const entry of remainingDiagnostics) input.onPricingReconciliation?.(entry);
  return {
    models: values.sort((left, right) => left.uid.localeCompare(right.uid)),
    inference_prices: [],
    ...(unmatchedVersionMeters.size === 0
      ? {}
      : { azureRetailUnmatchedVersionMeters: [...unmatchedVersionMeters].sort() }),
  };
}

interface AzurePublicPricingPage {
  kind: "model" | "commercial";
  name: string;
  productName: string;
}

const azurePublicPricingPages = new Map<string, AzurePublicPricingPage>([
  [
    "/en-us/pricing/details/azure-openai/",
    { kind: "model", name: "Azure OpenAI", productName: "Azure OpenAI" },
  ],
  [
    "/en-us/pricing/details/ai-foundry-models/model-router/",
    { kind: "model", name: "Model Router", productName: "Azure OpenAI" },
  ],
  [
    "/en-us/pricing/details/ai-foundry-models/deepseek/",
    { kind: "model", name: "DeepSeek", productName: "Azure Deepseek Models" },
  ],
  [
    "/en-us/pricing/details/ai-foundry-models/microsoft/",
    { kind: "model", name: "Microsoft", productName: "Azure Phi Models" },
  ],
  [
    "/en-us/pricing/details/ai-foundry-models/grok/",
    { kind: "model", name: "Grok", productName: "Azure Grok Models" },
  ],
  [
    "/en-us/pricing/details/ai-foundry-models/llama/",
    { kind: "model", name: "Llama", productName: "Azure Llama Models" },
  ],
  [
    "/en-us/pricing/details/ai-foundry-models/black-forest-labs/",
    { kind: "model", name: "Black Forest Labs", productName: "Azure BFL Flux Models" },
  ],
  [
    "/en-us/pricing/details/ai-foundry-models/mistral-ai/",
    { kind: "model", name: "Mistral AI", productName: "Azure Mistral Models" },
  ],
  [
    "/en-us/pricing/details/ai-foundry-models/cohere/",
    { kind: "model", name: "Cohere", productName: "Cohere Models" },
  ],
  [
    "/en-us/pricing/details/ai-foundry-models/kimi/",
    { kind: "model", name: "Kimi", productName: "Azure Kimi" },
  ],
  [
    "/en-us/pricing/details/ai-foundry-models/fireworks/",
    { kind: "model", name: "Fireworks", productName: "Azure Fireworks Models" },
  ],
]);

const azurePublicModelAliases = new Map<string, string>([
  ["cohere embedded v4", "embed-v-4-0"],
  ["kimi k2 5 thinking", "Kimi-K2.5"],
  ["kimi k2 6 thinking", "Kimi-K2.6"],
  ["llama 3 3 70b", "Llama-3.3-70B-Instruct"],
  ["llama4 maverick 17b", "Llama-4-Maverick-17B-128E-Instruct-FP8"],
  ["llama4 mavrick 17b", "Llama-4-Maverick-17B-128E-Instruct-FP8"],
  ["mai image 2 efficient", "MAI-Image-2e"],
  ["mistral ocr 4", "mistral-ocr-4-0"],
  ["model router in azure ai foundry", "model-router"],
  ["phi 4 mini", "Phi-4-mini-instruct"],
  ["phi 4 multimodal audio", "Phi-4-multimodal-instruct"],
  ["phi 4 multimodal text and image", "Phi-4-multimodal-instruct"],
]);

function azurePublicPage(rawUrl: string): AzurePublicPricingPage {
  const url = new URL(rawUrl);
  if (
    url.protocol !== "https:" ||
    url.hostname !== "azure.microsoft.com" ||
    url.search !== "" ||
    url.hash !== ""
  )
    throw new Error("Azure public pricing bundle contained an unknown page");
  const page = azurePublicPricingPages.get(url.pathname);
  if (page !== undefined) return page;
  const family = url.pathname.match(
    /^\/en-us\/pricing\/details\/ai-foundry-models\/([a-z0-9]+(?:-[a-z0-9]+)*)\/$/,
  )?.[1];
  if (family === undefined || ["aoai", "fine-tuning-models"].includes(family))
    throw new Error("Azure public pricing bundle contained an unknown page");
  return { kind: "model", name: family, productName: "" };
}

function azurePublicAlias(label: string): string | undefined {
  const key = retailWords(label)
    .replace(/\b(?:data zone|datazone|global|regional)$/, "")
    .replace(/\b(?:long|short) context\b/g, "")
    .replace(/\s+/g, " ")
    .trim();
  return azurePublicModelAliases.get(key);
}

function azurePublicProductName(page: AzurePublicPricingPage, label: string): string {
  return page.name === "Microsoft" && /^MAI\b/i.test(label) ? "MAI Models" : page.productName;
}

function azurePublicIdentity(
  page: AzurePublicPricingPage,
  label: string,
  qualifiedLabel: string,
  catalogModels: readonly RetailCatalogModel[],
): { id: string; version?: string } | undefined {
  const alias = azurePublicAlias(label);
  if (
    alias !== undefined &&
    catalogModels.some((model) => model.model_id === alias && isRetailPricedModel(model))
  )
    return { id: alias };
  return catalogRetailModelIdentity(
    {
      productName: azurePublicProductName(page, qualifiedLabel),
      skuName: qualifiedLabel,
    },
    catalogModels,
  );
}

const azurePublicRegionAliases: Readonly<Record<string, string>> = {
  "asia-pacific-east": "eastasia",
  "asia-pacific-southeast": "southeastasia",
  "europe-north": "northeurope",
  "europe-west": "westeurope",
  "united-kingdom-south": "uksouth",
  "united-kingdom-west": "ukwest",
  "us-central": "centralus",
  "us-east": "eastus",
  "us-east-2": "eastus2",
  "us-north-central": "northcentralus",
  "us-south-central": "southcentralus",
  "us-west": "westus",
  "us-west-2": "westus2",
  "us-west-3": "westus3",
  "us-west-central": "westcentralus",
};

function azurePublicRegion(value: string): string | undefined {
  if (!/^[a-z0-9-]+$/.test(value)) return;
  return azurePublicRegionAliases[value] ?? value.replaceAll("-", "");
}

function azurePublicUnit(
  rawUnit: string,
): { unit: SourcePriceFact["unit"]; scale?: string } | undefined {
  const normalized = rawUnit.replace(/1,000,000/gi, "1M").replace(/1,000/gi, "1K");
  const unit = retailUnit(normalized, normalized);
  if (unit === undefined) return;
  const scale = /\b(?:1k|thousand)\s+images?\b/i.test(normalized)
    ? "0.001"
    : /\b100\s+images?\b/i.test(normalized)
      ? "0.01"
      : undefined;
  return { unit, ...(scale === undefined ? {} : { scale }) };
}

function azurePublicQuote(
  table: string,
  identity: { id: string; version?: string },
  rawUnit: string,
  qualifiedLabel: string,
  catalogModels: readonly RetailCatalogModel[],
): (Pick<SourcePriceFact, "unit" | "meter"> & { scale?: string }) | undefined {
  if (table === "Speech Models") {
    if (identity.id === "whisper" && /\/hour$/i.test(rawUnit))
      return { meter: "input_audio", unit: "hour" };
    if ((identity.id === "tts" || identity.id === "tts-hd") && /\/1M characters$/i.test(rawUnit))
      return { meter: "output_audio", unit: "million_characters" };
    return;
  }
  if (table === "Audio Models" && /\/(?:1 Unit )?Hour$/i.test(rawUnit)) {
    const meter = azureAudioDurationMeter(identity.id);
    return meter && { meter, unit: "hour" };
  }
  const unit = azurePublicUnit(rawUnit);
  if (!unit) return;
  const meter =
    retailMeter(`${qualifiedLabel} ${rawUnit}`, unit.unit) ??
    retailDefaultMeter(identity, catalogModels);
  return meter && { ...unit, meter };
}

function azurePublicConditions(
  label: string,
  segment: string,
  region: string,
  tier?: "standard" | "flex",
): SourcePriceFact["conditions"] | undefined {
  const normalizedRegion = azurePublicRegion(region);
  if (normalizedRegion === undefined) return;
  const conditions = retailLabelConditions(`${label} ${segment}`, normalizedRegion);
  const resolution = `${label} ${segment}`.match(/\b\d{2,5}\s*[x×]\s*\d{2,5}\b/i)?.[0];
  const quality = `${label} ${segment}`.match(/\b(?:low|medium|high|hd)\b/i)?.[0];
  const modality = segment.match(/^\s*(text|image|audio|video)\b/i)?.[1]?.toLowerCase();
  return {
    ...conditions,
    ...(tier === undefined ? {} : { service_tier: tier }),
    ...(resolution === undefined ? {} : { resolution: resolution.replace(/\s+/g, "") }),
    ...(quality === undefined ? {} : { quality: quality.toLowerCase() }),
    ...(modality === undefined ? {} : { modality }),
  };
}

function azurePublicSample(...parts: string[]): string {
  return parts.filter(Boolean).join(" / ").slice(0, 256);
}

function isAzurePublicBaseTable(label: string): boolean {
  return !/managed compute|provisioned|fine-tuning|built-in tools/i.test(label);
}

export function parseAzurePublicPricing(input: Input): SourceParseResult {
  const extractor = input.source.extractor;
  if (extractor.kind !== "azure-public-pricing")
    throw new Error("Wrong Azure public pricing extractor");
  const bundle = linkedBundleSchema.parse(JSON.parse(input.body));
  const catalogModels = input.catalogModels;
  if (catalogModels === undefined || catalogModels.length === 0)
    throw new Error("Azure public pricing requires the public catalog");

  const models = new Map<string, ProviderModel>();
  const conflicts = new Set<string>();
  const seenPages = new Set<string>();
  for (const document of [bundle.index, ...bundle.documents]) {
    const url = new URL(document.url);
    const page = azurePublicPage(document.url);
    if (seenPages.has(url.pathname))
      throw new Error("Azure public pricing bundle duplicated a page");
    seenPages.add(url.pathname);
    const $ = load(document.body);
    let baseItems = 0;
    for (const table of $("table").toArray()) {
      if ($(table).find("[data-amount]").length === 0) continue;
      const tableLabel =
        $(table).attr("aria-label") ??
        htmlText($(table).closest("section").find("h2").first().text());
      const baseTable = isAzurePublicBaseTable(tableLabel);
      const headers = $(table)
        .find("thead tr")
        .first()
        .find("th")
        .map((_index, header) => htmlText($(header).text()))
        .get();
      const hasFlexColumn =
        page.name === "Azure OpenAI" && headers.includes("Flex Pricing (1M Tokens)");
      const contextTable = page.name === "Azure OpenAI" && headers.includes("Pricing (1M Tokens)");
      const speech = page.name === "Azure OpenAI" && tableLabel === "Speech Models";
      for (const row of $(table).find("tbody tr").toArray()) {
        const cells = $(row).find("td").toArray();
        const priceCells = cells.map((cell) => $(cell).find("[data-amount]").toArray());
        const firstPriceCell = priceCells.findIndex((prices) => prices.length > 0);
        if (firstPriceCell < 0) continue;
        const rowLabel = htmlText($(cells[0]).text());
        const qualifiedLabel = cells
          .slice(0, firstPriceCell)
          .map((cell) => htmlText($(cell).text()))
          .filter(Boolean)
          .join(" ");
        const baseRow =
          baseTable &&
          isBaseRetailPrice({
            productName: azurePublicProductName(page, qualifiedLabel),
            skuName: `${qualifiedLabel} ${tableLabel}`,
          });
        const band =
          contextTable &&
          headers.includes("Priority Processing (1M Tokens)") &&
          rowLabel.match(/ \(([<>])([1-9]\d{0,5})k context length\)(?= (?:Global|Data Zone)$)/);
        if (baseRow && contextTable && /context length/i.test(rowLabel) && !band) {
          input.onPricingReconciliation?.({
            disposition: "unsupported",
            reason_code: "pricing_context_scope_unresolved",
            repair_subject: [page.name, tableLabel, rowLabel],
            sample: azurePublicSample(page.name, tableLabel, rowLabel),
          });
          continue;
        }
        const modelLabel =
          speech && qualifiedLabel === "TTS (Text to Speech)" ? "TTS" : qualifiedLabel;
        const identity = baseRow
          ? azurePublicIdentity(
              page,
              rowLabel,
              band ? qualifiedLabel.replace(band[0], "") : modelLabel,
              catalogModels,
            )
          : undefined;
        for (const [cellIndex, prices] of priceCells.entries()) {
          const header = headers[cellIndex] ?? "";
          const tier =
            hasFlexColumn && header === "Flex Pricing (1M Tokens)"
              ? "flex"
              : (hasFlexColumn || band) && header === "Pricing (1M Tokens)"
                ? "standard"
                : undefined;
          for (const priceElement of prices) {
            if (!baseRow) {
              if (page.kind === "model" && url.pathname !== "/en-us/pricing/details/azure-openai/")
                input.onPricingReconciliation?.({
                  disposition: "excluded",
                  reason_code: "non_base_public_price",
                  sample: azurePublicSample(page.name, tableLabel, rowLabel, header),
                });
              continue;
            }
            const contents = $(priceElement).parent().contents().toArray();
            const elementIndex = contents.indexOf(priceElement);
            let start = elementIndex;
            while (start > 0) {
              const previous = contents[start - 1];
              if (previous?.type === "tag" && previous.name === "br") break;
              start -= 1;
            }
            let end = elementIndex + 1;
            while (end < contents.length) {
              const next = contents[end];
              if (next?.type === "tag" && next.name === "br") break;
              end += 1;
            }
            const segment = htmlText(
              contents
                .slice(start, end)
                .map((part) => $(part).text())
                .join(" "),
            );
            const modality = contents
              .slice(0, start)
              .reverse()
              .map((part) => htmlText($(part).text()))
              .find((value) => /^(?:text|image|audio|video)$/i.test(value));
            const priceLabel = modality === undefined ? segment : `${modality} ${segment}`.trim();
            const sample = azurePublicSample(page.name, tableLabel, rowLabel, header, priceLabel);
            const rawAmount = $(priceElement).attr("data-amount");
            const amounts = rawAmount === undefined ? undefined : azurePublicAmounts(rawAmount);
            if (amounts === undefined) {
              input.onPricingReconciliation?.({
                disposition: "unsupported",
                reason_code: "public_price_amount_unreadable",
                sample,
              });
              continue;
            }
            baseItems += 1;
            if (Object.keys(amounts.regional).length === 0) {
              input.onPricingReconciliation?.({
                disposition: "explicit_non_numeric",
                reason_code: "public_price_unavailable",
              });
              continue;
            }
            if (identity === undefined) {
              input.onPricingReconciliation?.({
                disposition: "unbound",
                reason_code: "public_price_identity_not_unique",
                sample,
              });
              continue;
            }
            const rawUnit = `${header} ${priceLabel}`.trim();
            const quote = azurePublicQuote(
              page.name === "Azure OpenAI" ? tableLabel : "",
              identity,
              rawUnit,
              qualifiedLabel,
              catalogModels,
            );
            if (quote === undefined) {
              input.onPricingReconciliation?.({
                disposition: "unsupported",
                reason_code: speech
                  ? "public_price_label_unsupported"
                  : "public_price_meter_or_unit_unsupported",
                ...(speech && {
                  repair_subject: [page.name, tableLabel, rowLabel, header, modality ?? ""],
                }),
                sample,
              });
              continue;
            }
            const { scale, unit, meter } = quote;
            const locator = {
              kind: "table" as const,
              value: azurePublicSample(url.href, tableLabel, rowLabel, header, priceLabel),
            };
            const rates: SourcePriceFact[] = Object.entries(amounts.regional).flatMap(
              ([region, amount]) => {
                const conditions = azurePublicConditions(
                  speech ? header : `${qualifiedLabel} ${header}`,
                  priceLabel,
                  region,
                  tier,
                );
                if (conditions === undefined) {
                  input.onPricingReconciliation?.({
                    disposition: "unsupported",
                    reason_code: "public_price_region_unsupported",
                    sample: `${sample} / ${region}`.slice(0, 256),
                  });
                  return [];
                }
                if (band) {
                  const boundary = Number(band[2]) * 1000;
                  if (band[1] === "<") conditions.context_max_tokens = boundary - 1;
                  else conditions.context_min_tokens = boundary + 1;
                }
                return [
                  {
                    meter,
                    price: scale === undefined ? amount : multiplyDecimal(amount, scale),
                    currency: "USD",
                    unit,
                    conditions,
                    source_ref: input.source.id,
                    source_locator: locator,
                    derived: scale !== undefined,
                    ...(scale === undefined ? {} : { derivation: `${amount} × ${scale}` }),
                    raw_price: amount,
                    raw_unit: rawUnit,
                  },
                ];
              },
            );
            const uid = modelUid(input.provider.id, identity.id, identity.version);
            const current =
              models.get(uid) ??
              ({
                ...base(input, identity.id, identity.version),
                pricing_state: "numeric",
              } satisfies ProviderModel);
            for (const fact of rates) {
              const key = sourcePriceFactKey(fact);
              const siblings = current.price_facts.filter(
                (candidate) => sourcePriceFactKey(candidate) === key,
              );
              if (siblings.some((candidate) => decimalsEqual(candidate.price, fact.price)))
                continue;
              const conflictKey = `${uid}\0${key}`;
              if (siblings.length > 0 && !conflicts.has(conflictKey)) {
                input.onPricingReconciliation?.({
                  disposition: "unresolved",
                  reason_code: "public_price_conflict",
                  sample,
                });
                conflicts.add(conflictKey);
              }
              current.price_facts.push(fact);
            }
            models.set(uid, current);
            if (rates.length > 0)
              input.onPricingReconciliation?.({
                disposition: "normalized",
                reason_code: "public_price_bound",
              });
          }
        }
      }
    }
    if (page.kind === "model" && baseItems === 0)
      input.onPricingReconciliation?.({
        disposition: "unsupported",
        reason_code: "public_price_page_unreadable",
        sample: page.name,
      });
  }

  const values = [...models.values()].sort((left, right) => left.uid.localeCompare(right.uid));
  const commercial = azureCommercialFacts({
    documents: [bundle.index, ...bundle.documents],
    sourceId: input.source.id,
    region: azurePublicRegion,
    ...(input.onPricingReconciliation === undefined
      ? {}
      : { onPricingReconciliation: input.onPricingReconciliation }),
  });
  assertItemCount(
    "Azure public-priced models",
    values.length,
    extractor.minModels,
    extractor.maxModels,
  );
  // Published model tariffs do not resolve private deployment names or Instant Access billing.
  return { models: values, commercial_facts: commercial, inference_prices: [] };
}

function commercialWords(value: string): string {
  return value
    .replace(/([a-z0-9])([A-Z])/g, "$1 $2")
    .toLowerCase()
    .replace(/[^a-z0-9]+/g, " ")
    .trim();
}

function isBaseArmCost(sku: AzureArmSku, cost: AzureArmCost): boolean {
  const value = commercialWords(`${sku.name} ${sku.usageName ?? ""} ${cost.name ?? ""}`);
  return !/\b(?:fine tune|finetune|grader|hosting|provisioned|training)\b/.test(value);
}

function structuredArmMeter(
  sku: AzureArmSku,
  cost: AzureArmCost,
  tasks: readonly ModelTask[],
): SourcePriceFact["meter"] | undefined {
  const name = commercialWords(cost.name ?? "").replaceAll(" ", "");
  if (name.includes("nocachedcontexttoken")) return "input_text";
  if (name.includes("cachedcontexttoken")) return "cache_read_text";
  if (name.includes("generatedtoken")) return "output_text";
  if (
    tasks.includes("embeddings") &&
    (name.includes("totaltoken") || name.includes("contexttoken"))
  )
    return "embedding";
  if (name.includes("contexttoken") && commercialWords(sku.name).includes("batch"))
    return "input_text";
}

function armCostConditions(
  sku: AzureArmSku,
  cost: AzureArmCost,
): Pick<SourcePriceFact["conditions"], "context_tier" | "service_tier"> {
  const skuName = commercialWords(sku.name);
  const costName = commercialWords(cost.name ?? "");
  return {
    ...(costName.includes("priority")
      ? { service_tier: "priority" }
      : skuName.includes("batch")
        ? { service_tier: "batch" }
        : {}),
    ...(costName.includes("long context")
      ? { context_tier: "long_context" }
      : costName.includes("short context")
        ? { context_tier: "short_context" }
        : {}),
  };
}

function pricesFor(
  item: z.infer<typeof azureModelSchema>,
  pricesByMeter: ReadonlyMap<string, readonly RetailPrice[]>,
  location: string,
  sourceId: string,
  tasks: readonly ModelTask[],
  onReconciliation: Input["onPricingReconciliation"],
): SourcePriceFact[] {
  const rates: SourcePriceFact[] = [];
  for (const sku of item.model.skus ?? []) {
    for (const cost of sku.costs) {
      const sample = `${item.model.name}${item.model.version === undefined ? "" : `@${item.model.version}`} / ${sku.name} / ${cost.name ?? "unnamed cost"}`;
      if (!isBaseArmCost(sku, cost)) {
        onReconciliation?.({
          disposition: "excluded",
          reason_code: "non_base_arm_cost_component",
          sample,
        });
        continue;
      }
      const meterId = armCostMeterId(cost);
      if (meterId === undefined) {
        onReconciliation?.({
          disposition: "unbound",
          reason_code: "arm_meter_missing",
          sample,
        });
        continue;
      }
      const prices = pricesByMeter.get(meterId) ?? [];
      if (prices.length === 0) {
        onReconciliation?.({
          disposition: "unbound",
          reason_code: "retail_meter_missing",
          sample,
        });
        continue;
      }
      const structuredMeter = structuredArmMeter(sku, cost, tasks);
      const structuredUnit =
        cost.unit === undefined ? undefined : retailUnit(cost.unit, cost.name ?? cost.unit);
      const costRates: SourcePriceFact[] = [];
      let conflict = false;
      let unsupported = false;
      for (const price of prices) {
        const label = `${cost.name ?? ""} ${price.meterName} ${price.productName} ${price.skuName}`;
        const fact = retailPriceFact(
          price,
          label,
          {
            ...retailConditions(price),
            region: price.armRegionName || location,
            deployment_scope: sku.name,
            ...armCostConditions(sku, cost),
          },
          sourceId,
          structuredMeter,
        );
        if (fact === undefined) {
          unsupported = true;
          continue;
        }
        if (
          (structuredMeter !== undefined && fact.meter !== structuredMeter) ||
          (structuredUnit !== undefined && fact.unit !== structuredUnit)
        ) {
          conflict = true;
          continue;
        }
        costRates.push(fact);
      }
      if (conflict) {
        onReconciliation?.({
          disposition: "unresolved",
          reason_code: "arm_retail_semantic_conflict",
          sample,
        });
        continue;
      }
      if (unsupported || costRates.length === 0) {
        onReconciliation?.({
          disposition: "unsupported",
          reason_code: "arm_cost_component_unsupported",
          sample,
        });
        continue;
      }
      rates.push(...costRates);
      onReconciliation?.({
        disposition: "normalized",
        reason_code: "arm_direct_meter_bound",
      });
    }
  }
  return [...new Map(rates.map((rate) => [stableCompactJson(rate), rate])).values()];
}

function azureApiModelId(item: unknown): string | undefined {
  if (item === null || typeof item !== "object") return undefined;
  const model = Reflect.get(item, "model");
  if (model === null || typeof model !== "object") return undefined;
  const name = Reflect.get(model, "name");
  return typeof name === "string" ? name : undefined;
}

function uniqueAzureApiModels(models: z.infer<typeof azureModelSchema>[]) {
  return [...new Map(models.map((item) => [stableCompactJson(item), item])).values()];
}

function mergeScopedOptional<T>(values: readonly (T | undefined)[]): T | undefined {
  const known = values.filter((value): value is T => value !== undefined);
  const first = known[0];
  if (first === undefined) return;
  const key = stableCompactJson(first);
  return known.every((value) => stableCompactJson(value) === key) ? first : undefined;
}

function mergeAzureApiModels(models: ProviderModel[]): ProviderModel[] {
  const groups = new Map<string, ProviderModel[]>();
  for (const model of models) groups.set(model.uid, [...(groups.get(model.uid) ?? []), model]);
  return [...groups.values()]
    .flatMap((observed): ProviderModel[] => {
      const [first, ...rest] = observed;
      if (first === undefined) return [];
      const merged = rest.reduce(mergeModel, first);
      const prices = [
        ...new Map(
          observed.flatMap(({ price_facts }) =>
            price_facts.map((fact) => [stableCompactJson(fact), fact] as const),
          ),
        ).values(),
      ].sort((left, right) => stableCompactJson(left).localeCompare(stableCompactJson(right)));
      const capability = (key: keyof ProviderModel["capabilities"]): boolean | "unknown" =>
        mergeScopedOptional(
          observed.map(({ capabilities }) =>
            capabilities[key] === "unknown" ? undefined : capabilities[key],
          ),
        ) ?? "unknown";
      return [
        {
          ...merged,
          description: mergeScopedOptional(observed.map(({ description }) => description)),
          raw_type: mergeScopedOptional(observed.map(({ raw_type }) => raw_type)),
          tasks: orderedTasks(observed.flatMap(({ tasks }) => tasks)),
          capabilities: {
            reasoning: capability("reasoning"),
            tool_call: capability("tool_call"),
            structured_output: capability("structured_output"),
            streaming: capability("streaming"),
            batch: capability("batch"),
            prompt_cache: capability("prompt_cache"),
            fine_tuning: capability("fine_tuning"),
            citations: capability("citations"),
            code_execution: capability("code_execution"),
            context_management: capability("context_management"),
            effort_control: capability("effort_control"),
            computer_use: capability("computer_use"),
          },
          limits: {
            context_tokens: mergeScopedOptional(
              observed.map(({ limits }) => limits.context_tokens),
            ),
            max_output_tokens: mergeScopedOptional(
              observed.map(({ limits }) => limits.max_output_tokens),
            ),
          },
          retired_at: mergeScopedOptional(observed.map(({ retired_at }) => retired_at)),
          status:
            mergeScopedOptional(
              observed.map(({ status }) => (status === "unknown" ? undefined : status)),
            ) ?? "unknown",
          release_stage:
            mergeScopedOptional(
              observed.map(({ release_stage }) =>
                release_stage === "unknown" ? undefined : release_stage,
              ),
            ) ?? "unknown",
          pricing_state: prices.length === 0 ? "unknown" : "numeric",
          price_facts: prices,
        },
      ];
    })
    .sort((left, right) => left.uid.localeCompare(right.uid));
}

export function parseAzureApi(input: Input): SourceParseResult {
  const bundle = azureApiBundleSchema.parse(JSON.parse(input.body));
  const prices = recognizeItems({
    label: "Azure API retail price",
    items: bundle.prices ?? [],
    schema: retailPriceSchema,
    skipInvalidItems: true,
    ...(input.onContractFinding === undefined ? {} : { onFinding: input.onContractFinding }),
  });
  const pricesByMeter = new Map<string, RetailPrice[]>();
  for (const price of prices)
    pricesByMeter.set(price.meterId, [...(pricesByMeter.get(price.meterId) ?? []), price]);
  const models: ProviderModel[] = bundle.regions.flatMap(({ location, models: rawModels }) => {
    const regionModels = uniqueAzureApiModels(
      recognizeItems({
        label: `Azure API model (${location})`,
        items: rawModels,
        schema: azureModelSchema,
        modelId: azureApiModelId,
        skipInvalidItems: true,
        ...(input.onContractFinding === undefined ? {} : { onFinding: input.onContractFinding }),
      }),
    );
    return regionModels.map((item) => {
      const raw = new Map(
        Object.entries(item.model.capabilities ?? {}).flatMap(([key, value]) =>
          value === null ? [] : [[key.toLowerCase(), value]],
        ),
      );
      const supports = (keys: string[]): boolean => booleanCapability(raw, keys) === true;
      const tasks: ModelTask[] = [];
      if (supports(["chatCompletion", "completion", "responses"])) tasks.push("text_generation");
      if (supports(["assistants", "agentsV2"])) tasks.push("text_generation");
      if (supports(["realtime"])) tasks.push("speech_to_speech");
      const rawType = item.kind ?? item.model.format ?? "";
      const classified = modelTasks(item.model.name, rawType, "");
      const modelTasksValue = orderedTasks(
        tasks.length === 0 ? classified : [...tasks, ...classified],
      );
      const retirement = item.model.deprecation?.inference?.slice(0, 10);
      const retiredAt =
        retirement !== undefined && z.iso.date().safeParse(retirement).success
          ? retirement
          : undefined;
      if (retirement !== undefined && retiredAt === undefined)
        input.onContractFinding?.(contractExtensionEvidence(["/model/deprecation/inference"]));
      const status = apiStatus(item.model.lifecycleStatus, retiredAt, input.observedAt);
      const rates =
        bundle.prices === undefined
          ? []
          : pricesFor(
              item,
              pricesByMeter,
              location,
              input.source.id,
              modelTasksValue,
              input.onPricingReconciliation,
            );
      return {
        ...base(input, item.model.name, item.model.version),
        description: item.description,
        tasks: modelTasksValue,
        modalities: modelModalities(rawType, "", modelTasksValue),
        capabilities: {
          ...unknownCapabilities(),
          tool_call: booleanCapability(raw, ["toolCalling", "functionCalling"]),
          structured_output: booleanCapability(raw, ["jsonSchemaResponse", "jsonObjectResponse"]),
          streaming: booleanCapability(raw, ["streaming"]),
          batch: booleanCapability(raw, ["batch"]),
          prompt_cache: booleanCapability(raw, ["promptCaching"]),
          fine_tuning: booleanCapability(raw, ["fineTune", "globalFineTune"]),
          reasoning: booleanCapability(raw, ["reasoning"]),
          computer_use: booleanCapability(raw, ["computerUse"]),
        },
        limits: {
          context_tokens: integerCapability(raw, ["maxContextToken"]),
          max_output_tokens: integerCapability(raw, ["maxOutputToken"]),
        },
        retired_at: retiredAt,
        ...status,
        pricing_state: rates.length === 0 ? "unknown" : "numeric",
        price_facts: rates,
        availability: (item.model.skus ?? []).map((sku) => ({
          region: location,
          deployment_type: sku.name,
        })),
        scope: "runtime_observation" as const,
      };
    });
  });
  return { models: mergeAzureApiModels(models) };
}
