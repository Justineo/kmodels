import { load } from "cheerio";
import { z } from "zod";
import { linkedBundleSchema } from "./bundle.ts";
import { extractVertexPricingInputs } from "./vertex-accounting.ts";
import { managedClaudeRows, vertexInferencePrices } from "./vertex-inference-pricing.ts";
import { claudeContextSkuPair, vertexPricingSkus, vertexSkuSource } from "./vertex-pricing-skus.ts";
import { extractVertexCommercialFacts } from "./vertex-commercial-source.ts";
import {
  vertexGroundingAllowance,
  vertexGroundingAllowances,
  type VertexGroundingClaim,
} from "./vertex-grounding-allowances.ts";
import { modelIdSchema } from "./identity.ts";
import { modelStateFromLabel } from "./lifecycle.ts";
import { apiEndpointKey, baseModel } from "./model.ts";
import { orderedTasks } from "./task.ts";
import {
  decimalsEqual,
  multiplyDecimal,
  publishedRate,
  scaleDecimal,
  wholeTokenCount,
} from "./pricing.ts";
import {
  sourceRawPricingFactKey,
  sourcePriceFactKey,
  type ParsedProviderModel as ProviderModel,
  type SourcePriceFact,
} from "./pricing-source.ts";
import { assertItemCount, recognizeItems } from "./source-contract.ts";
import { type Modality, type ModelTask, unknownCapabilities } from "./schema.ts";
import type { SourceParseInput as Input, SourceParseResult } from "./source-parse.ts";

interface Evidence {
  model: ProviderModel;
  names: Set<string>;
}

interface PageTokenEquivalence {
  inputTokensPerPage: number;
  outputTokensPerPage: number;
}

interface PricingEvidence {
  pageTokenEquivalences: ReadonlyMap<string, PageTokenEquivalence>;
  skus: ReturnType<typeof vertexPricingSkus>;
}

interface LabeledPrice {
  label: string;
  price: string;
  index: number;
}

type LoadedDocument = ReturnType<typeof load>;
type Selection = ReturnType<LoadedDocument>;
interface PricingTableContext {
  section?: string;
  labels: string[];
  location: string | undefined;
  processingTier: string | undefined;
  notes: string[];
}
type PricingTableContexts = ReadonlyMap<NonNullable<Selection[0]>, PricingTableContext>;
type PriceQuoteIssue = "context" | "context_dispute" | "location" | "model" | "account_credit";
interface ModelPriceQuote {
  model: ProviderModel;
  label: string;
  conditions: SourcePriceFact["conditions"];
  issue: PriceQuoteIssue | undefined;
}
type ApiEndpoint = NonNullable<ProviderModel["api_endpoints"]>[number];
type LinkedDocument = { url: string; body: string };
type Reconcile = Input["onPricingReconciliation"];

const endpoints = {
  generate: {
    name: "generateContent",
    path: "/v1/projects/{project}/locations/{location}/publishers/google/models/{model}:generateContent",
  },
  embedding: {
    name: "embedContent",
    path: "/v1/projects/{project}/locations/{location}/publishers/google/models/{model}:embedContent",
  },
  predict: {
    name: "predict",
    path: "/v1/projects/{project}/locations/{location}/publishers/google/models/{model}:predict",
  },
  video: {
    name: "predictLongRunning",
    path: "/v1/projects/{project}/locations/{location}/publishers/google/models/{model}:predictLongRunning",
  },
  claude: {
    name: "rawPredict",
    path: "/v1/projects/{project}/locations/{location}/publishers/anthropic/models/{model}:rawPredict",
  },
  claudeStream: {
    name: "streamRawPredict",
    path: "/v1/projects/{project}/locations/{location}/publishers/anthropic/models/{model}:streamRawPredict",
  },
  grok: {
    name: "Responses",
    path: "/v1/projects/{project}/locations/global/endpoints/openapi/responses",
  },
  llama: {
    name: "Chat Completions",
    path: "/v1beta1/projects/{project}/locations/{location}/endpoints/openapi/chat/completions",
  },
  open: {
    name: "Chat Completions",
    path: "/v1/projects/{project}/locations/{location}/endpoints/openapi/chat/completions",
  },
} as const satisfies Record<string, ApiEndpoint>;
const endpointReferences: Readonly<
  Record<string, readonly (readonly [string, readonly RegExp[]])[]>
> = {
  "vertex-google-models": [
    [
      "/gemini-enterprise-agent-platform/models/start",
      [
        /\/v1\/projects\/\$\{GOOGLE_CLOUD_PROJECT\}\/locations\/\$\{GOOGLE_CLOUD_LOCATION\}\/publishers\/google\/models\/\$\{MODEL_ID\}:generateContent\b/,
      ],
    ],
    [
      "/gemini-enterprise-agent-platform/models/start",
      [
        /GENERATE_CONTENT_API\s*=\s*"generateContent"/,
        /publishers\/google\/models\/\$\{MODEL_ID\}:\$\{GENERATE_CONTENT_API\}/,
      ],
    ],
    [
      "/gemini-enterprise-agent-platform/models/embeddings/get-multimodal-embeddings",
      [/publishers\/google\/models\/gemini-embedding-2:embedContent/],
    ],
    [
      "/gemini-enterprise-agent-platform/models/embeddings/get-text-embeddings",
      [/publishers\/google\/models\/\$\{MODEL_ID\}:predict/],
    ],
    [
      "/vertex-ai/generative-ai/docs/image/generate-images",
      [/publishers\/google\/models\/MODEL_VERSION:predict/],
    ],
    [
      "/gemini-enterprise-agent-platform/models/video/generate-videos-from-text",
      [/publishers\/google\/models\/MODEL_ID:predictLongRunning/],
    ],
    [
      "/gemini-enterprise-agent-platform/models/music/generate-music",
      [/publishers\/google\/models\/lyria-002:predict/],
    ],
  ],
  "vertex-partner-models": [
    [
      "/gemini-enterprise-agent-platform/models/partner-models/claude/use-claude",
      [
        /publishers\/anthropic\/models\/MODEL:rawPredict/,
        /publishers\/anthropic\/models\/MODEL:streamRawPredict/,
        /"usage".*"input_tokens".*"output_tokens"/,
      ],
    ],
    [
      "/gemini-enterprise-agent-platform/models/partner-models/grok/responses",
      [
        /\/v1\/projects\/PROJECT_ID\/locations\/global\/endpoints\/openapi\/responses/,
        /input_tokens_details.*cached_tokens/,
        /output_tokens_details.*reasoning_tokens/,
        /traffic_type.*ON_DEMAND/,
      ],
    ],
    [
      "/gemini-enterprise-agent-platform/models/partner-models/llama/use-llama",
      [
        /\/v1beta1\/projects\/PROJECT_ID\/locations\/LOCATION\/endpoints\/openapi\/chat\/completions/,
      ],
    ],
  ],
  "vertex-open-models": [
    [
      "/gemini-enterprise-agent-platform/models/maas/call-open-model-apis",
      [
        /\/v1\/projects\/PROJECT_ID\/locations\/LOCATION\/endpoints\/openapi\/chat\/completions/,
        /completion_tokens/,
        /prompt_tokens/,
        /total_tokens/,
        /There is no price difference with the regional endpoints when you use the global endpoint/,
      ],
    ],
    [
      "/gemini-enterprise-agent-platform/models/embeddings/get-text-embeddings",
      [/publishers\/google\/models\/\$\{MODEL_ID\}:predict/],
    ],
  ],
};

const months = new Map([
  ["Jan", "01"],
  ["Feb", "02"],
  ["Mar", "03"],
  ["Apr", "04"],
  ["May", "05"],
  ["Jun", "06"],
  ["Jul", "07"],
  ["Aug", "08"],
  ["Sep", "09"],
  ["Oct", "10"],
  ["Nov", "11"],
  ["Dec", "12"],
]);
const apiItemSchema = z.object({
  name: z.string().regex(/^publishers\/[a-z0-9-]+\/models\/[a-z0-9][a-z0-9._:/@-]*$/i),
  launchStage: z.string().optional(),
  versionState: z.string().optional(),
});
const apiBundleSchema = z.object({
  publishers: z
    .array(
      z.object({
        publisher: z.string().min(1),
        models: z.array(z.unknown()),
      }),
    )
    .min(1),
});

function text(value: string): string {
  return value.replace(/\s+/g, " ").trim();
}

function cellText(cell: Selection): string {
  const clone = cell.clone();
  clone.find("br").replaceWith(" ");
  clone.find("p").append(" ");
  return text(clone.text());
}

function texts($: LoadedDocument, selection: Selection): string[] {
  return selection.map((_index, element) => text($(element).text())).get();
}

function tableHeaders($: LoadedDocument, table: Selection): string[] {
  return texts($, table.find("tr").first().find("th,td"));
}

function pricingTableContext($: LoadedDocument, table: Selection): PricingTableContext {
  const panel = table.closest('[role="tabpanel"]');
  let location: string | undefined = "";
  let processingTier: string | undefined;
  let labels: string[] = [];
  if (panel.length > 0) {
    const labelId = panel.attr("aria-labelledby");
    labels = $('[role="tab"][id]')
      .toArray()
      .filter(
        (node) =>
          $(node).attr("id") === labelId &&
          $(node).closest("blockquote,pre,code,template").length === 0,
      )
      .map((node) => text($(node).text()));
    location = labelId !== undefined && labels.length === 1 ? labels[0] : undefined;
    if (location === "") location = undefined;
    const label = location?.toLowerCase();
    if (
      [
        "standard model",
        "standard",
        "priority",
        "batch",
        "flex/batch",
        "deferred",
        "batch / deferred",
      ].includes(label ?? "")
    ) {
      processingTier = label === "standard model" ? "standard" : label;
      location = "";
    } else if (label === "token-based pricing" || label === "modality-based pricing") location = "";
  }
  const notesFor = (paragraphs: Selection) =>
    paragraphs
      .toArray()
      .filter(
        (node) =>
          $(node).closest("table,blockquote,pre,code,template").length === 0 &&
          (panel.length === 0 || $(node).closest('[role="tabpanel"]').get(0) === panel.get(0)),
      )
      .map((node) => text($(node).text()));
  let notes = notesFor(table.nextUntil("table,h1,h2,h3,h4").filter("p"));
  if (panel.length > 0) {
    const containers = [...table.parentsUntil('[role="tabpanel"]').toArray(), ...panel.toArray()];
    for (const node of containers) {
      const owner = $(node);
      const ownedTables = owner
        .find("table")
        .toArray()
        .filter(
          (node) =>
            $(node).closest("blockquote,pre,code,template").length === 0 &&
            $(node).closest('[role="tabpanel"]').get(0) === panel.get(0),
        );
      if (ownedTables.length !== 1) break;
      const ownedNotes = notesFor(owner.find("p"));
      if (ownedNotes.some((note) => /^\*+|query input context|long context rates/i.test(note))) {
        notes = ownedNotes;
        break;
      }
    }
  } else {
    const section = table.closest(".cws-jump-section[data-cws-menu-text]");
    const ownedTables = section
      .find("table")
      .filter(
        (_index, node) =>
          $(node).closest("blockquote,pre,code,template").length === 0 &&
          $(node).closest(".cws-jump-section[data-cws-menu-text]").get(0) === section.get(0),
      );
    if (ownedTables.length === 1) notes = notesFor(section.find("p"));
  }
  return { labels, location, processingTier, notes };
}

function pricingDocument(body: string): { $: LoadedDocument; tableContexts: PricingTableContexts } {
  const source = load(body);
  const tableContexts = new Map<NonNullable<Selection[0]>, PricingTableContext>();
  const existingArticle = source(".devsite-article-body");
  const elements =
    existingArticle.length > 0
      ? existingArticle.find("h1,h2,h3,h4,table")
      : source("h1,h2,h3,h4,table");
  let section = "";
  elements.each((_index, node) => {
    const item = source(node);
    if (item.closest("blockquote,pre,code,template").length > 0) return;
    if (node.tagName !== "table") {
      section = text(item.text());
      return;
    }
    tableContexts.set(node, { ...pricingTableContext(source, item), section });
  });
  if (existingArticle.length > 0) return { $: source, tableContexts };
  const normalized = load('<main><div class="devsite-article-body"></div></main>');
  const article = normalized(".devsite-article-body");
  source("h1,h2,h3,h4,table").each((_index, element) => {
    const item = source(element);
    if (element.tagName !== "table") {
      const label = text(item.text());
      if (label !== "" && !/Consumption model ID:/i.test(label)) article.append(item.clone());
      return;
    }
    if (item.closest("blockquote,pre,code,template").length > 0) return;
    const table = item.clone();
    const node = table.get(0);
    if (node !== undefined) {
      const context = tableContexts.get(element);
      if (context !== undefined) tableContexts.set(node, context);
    }
    table.find('button,[role="status"]').remove();
    const headers = table.find("tr").first().find("th,td");
    const omitted = new Set<number>();
    headers.each((index, cell) => {
      if (/Flexible Savings Plan/i.test(text(source(cell).text()))) omitted.add(index);
    });
    if (omitted.size > 0)
      table.find("tr").each((_rowIndex, row) => {
        const cells = source(row).find("th,td");
        const offset = Math.max(0, headers.length - cells.length);
        cells.each((cellIndex, cell) => {
          if (omitted.has(cellIndex + offset)) source(cell).remove();
        });
      });
    article.append(table);
  });
  return { $: normalized, tableContexts };
}

function unique<T>(values: T[]): T[] {
  return [...new Set(values)];
}

function reviewedEndpointReferences(
  sourceId: string,
  documents: LinkedDocument[],
): ReadonlySet<string> {
  const reviewed = new Set<string>();
  for (const [path, patterns] of endpointReferences[sourceId] ?? []) {
    const document = documents.find((item) => new URL(item.url).pathname === path);
    const value = document === undefined ? "" : text(load(document.body)("main").text());
    if (document !== undefined && patterns.every((pattern) => pattern.test(value)))
      reviewed.add(path);
  }
  return reviewed;
}

function modelDate(value: string): string | undefined {
  const iso = value.match(/\b(\d{4}-\d{2}-\d{2})\b/)?.[1];
  if (iso !== undefined) return iso;
  const match = value.match(/\b([A-Z][a-z]{2,8}) (\d{1,2}), (\d{4})\b/);
  const month = match?.[1] === undefined ? undefined : months.get(match[1].slice(0, 3));
  return month === undefined || match?.[2] === undefined || match[3] === undefined
    ? undefined
    : `${match[3]}-${month}-${match[2].padStart(2, "0")}`;
}

function rowCell($: LoadedDocument, table: Selection, label: RegExp): Selection | undefined {
  let result: Selection | undefined;
  table.find("tr").each((_index, row) => {
    const cells = $(row).find("th,td");
    if (result === undefined && cells.length >= 2 && label.test(text(cells.eq(0).text())))
      result = cells.slice(1);
  });
  return result;
}

function section($: LoadedDocument, heading: Selection): Selection {
  if (heading.length === 0) return $(".devsite-article-body");
  const level = Number(heading.prop("tagName")?.slice(1));
  const boundary = Number.isInteger(level)
    ? Array.from({ length: Math.max(level - 1, 1) }, (_value, index) => `h${index + 2}`).join(",")
    : "h2";
  return heading.add(heading.nextUntil(boundary));
}

function media(value: string): Modality[] {
  const lower = value.toLowerCase();
  const result: Modality[] = [];
  if (/\btext\b|\bcode\b/.test(lower)) result.push("text");
  if (/\bimages?\b|\bvision\b/.test(lower)) result.push("image");
  if (/\baudio\b|\bmusic\b/.test(lower)) result.push("audio");
  if (/\bvideos?\b/.test(lower)) result.push("video");
  if (/\bpdfs?\b|\bdocuments?\b/.test(lower)) result.push("pdf");
  if (/\bembeddings?\b/.test(lower)) result.push("embedding");
  return unique(result);
}

function modalities($: LoadedDocument, table: Selection): ProviderModel["modalities"] {
  const cell =
    rowCell($, table, /^Modalities$/i) ?? rowCell($, table, /^Supported inputs? & outputs?$/i);
  if (cell === undefined) return { input: [], output: [] };
  const input: Modality[] = [];
  const output: Modality[] = [];
  cell.find(".geap-modality").each((_index, element) => {
    const item = $(element);
    const modality = media(text(item.find(".geap-modality-label").first().text()));
    const support = text(item.find(".geap-supported-modality").first().text()).toLowerCase();
    if (support.includes("input only") || support.includes("input and output"))
      input.push(...modality);
    if (support.includes("output only") || support.includes("input and output"))
      output.push(...modality);
  });
  if (input.length + output.length === 0) {
    const value = text(cell.text());
    const parts = value.split(/\bOutputs?:/i);
    input.push(...media(parts[0]?.replace(/^Inputs?:/i, "") ?? ""));
    output.push(...media(parts[1] ?? ""));
  }
  return { input: unique(input), output: unique(output) };
}

function number(value: string, pattern: RegExp): number | undefined {
  const raw = value.match(pattern)?.[1];
  if (raw === undefined) return undefined;
  const result = Number(raw.replaceAll(",", ""));
  return Number.isSafeInteger(result) && result > 0 ? result : undefined;
}

function tokens(value: string, pattern: RegExp): number | undefined {
  const match = value.match(pattern);
  if (match === null) return undefined;
  const raw = match[1];
  if (raw === undefined) return undefined;
  const capturedUnit = match[2]?.toLowerCase();
  const next = value[(match.index ?? 0) + match[0].length];
  const unit =
    capturedUnit?.length === 1 && next !== undefined && /[a-z]/i.test(next)
      ? undefined
      : capturedUnit;
  const scale =
    unit === "k" || unit === "thousand"
      ? 1_000
      : unit === "m" || unit === "million"
        ? 1_000_000
        : 1;
  const result = Number(raw.replaceAll(",", "")) * scale;
  return Number.isSafeInteger(result) && result > 0 ? result : undefined;
}

function limits($: LoadedDocument, table: Selection): ProviderModel["limits"] {
  const outputCell = rowCell($, table, /^Maximum output tokens$/i);
  const sequenceCell = rowCell($, table, /^Maximum sequence length$/i);
  const value = text(
    [
      rowCell($, table, /^Token limits$/i),
      rowCell($, table, /^Quotas?(?: limits?)?$/i),
      sequenceCell,
      outputCell,
      rowCell($, table, /^Output dimensions$/i),
    ]
      .flatMap((cell) => (cell === undefined ? [] : [cell.text()]))
      .join(" "),
  );
  const context =
    tokens(text(sequenceCell?.text() ?? ""), /([\d,.]+)\s*(K|M|thousand|million)?/i) ??
    tokens(
      value,
      /([\d,.]+)\s*(K|M|thousand|million)?\s+(?:context length|maximum input tokens)/i,
    ) ??
    tokens(
      value,
      /(?:Context window|Context length|Maximum input tokens|Maximum sequence length)\s*(?:is|of|:|-)?\s*([\d,.]+)\s*(K|M|thousand|million)?/i,
    );
  const input =
    tokens(value, /([\d,.]+)\s*(K|M|thousand|million)?\s+maximum input tokens/i) ??
    tokens(value, /Maximum input tokens\s*(?:is|of|:|-)?\s*([\d,.]+)\s*(K|M|thousand|million)?/i) ??
    context;
  const output =
    tokens(text(outputCell?.text() ?? ""), /([\d,.]+)\s*(K|M|thousand|million)?/i) ??
    tokens(
      value,
      /(?:Maximum output tokens|Max output)\s*(?:is|of|:|-)?\s*([\d,.]+)\s*(K|M|thousand|million)?/i,
    ) ??
    tokens(
      value,
      /([\d,.]+)\s*(K|M|thousand|million)?\s+(?:maximum output tokens|maximum output|max output)/i,
    );
  const dimensions = number(value, /Output dimensions?\D*([\d,]+)/i);
  return {
    ...(context === undefined ? {} : { context_tokens: context }),
    ...(input === undefined ? {} : { max_input_tokens: input }),
    ...(output === undefined ? {} : { max_output_tokens: output }),
    ...(/\bUp to\b/i.test(value) || dimensions === undefined
      ? {}
      : { embedding_dimensions: [dimensions] }),
  };
}

function support(
  $: LoadedDocument,
  cell: Selection | undefined,
  labels: RegExp,
): boolean | "unknown" {
  if (cell === undefined) return "unknown";
  let featureResult: boolean | "unknown" = "unknown";
  cell.find(".geap-feature").each((_index, feature) => {
    const item = $(feature);
    if (!labels.test(text(item.text()))) return;
    featureResult = item.find(".geap-not-supported").length > 0 ? false : true;
  });
  if (featureResult !== "unknown") return featureResult;
  if (
    cell
      .find(".geap-capabilities-supported")
      .filter((_index, section) => labels.test(text($(section).text()))).length > 0
  )
    return true;
  if (
    cell
      .find(".geap-capabilities-not-supported")
      .filter((_index, section) => labels.test(text($(section).text()))).length > 0
  )
    return false;
  const sections = cell.find("section");
  let result: boolean | "unknown" = "unknown";
  sections.each((_index, section) => {
    const item = text($(section).text());
    if (!labels.test(item)) return;
    if (/not supported/i.test(item)) result = false;
    else if (/supported/i.test(item)) result = true;
  });
  if (result !== "unknown") return result;
  const value = text(cell.text());
  const split = value.search(/\bNot supported\b/i);
  const match = value.search(labels);
  if (match < 0) return "unknown";
  return split < 0 || match < split;
}

function capabilities($: LoadedDocument, table: Selection): ProviderModel["capabilities"] {
  const capability = rowCell($, table, /^Capabilities$/i);
  const consumption = rowCell($, table, /^(?:Consumption options|Usage types)$/i) ?? capability;
  return {
    ...unknownCapabilities(),
    reasoning: support($, capability, /\b(?:Thinking|Reasoning|Extended thinking)\b/i),
    tool_call: support($, capability, /\bFunction calling\b/i),
    structured_output: support($, capability, /\bStructured outputs?\b/i),
    streaming: support($, capability, /\b(?:Gemini )?Live API\b/i),
    batch: support($, consumption, /\bBatch (?:inference|predictions?)\b/i),
    prompt_cache: support($, capability, /\b(?:Prompt|Context) cach(?:e|ing)\b/i),
    code_execution: support($, capability, /\bCode execution\b/i),
    computer_use: support($, capability, /\bComputer use\b/i),
  };
}

function modelTasks(
  id: string,
  name: string,
  observed: ProviderModel["modalities"],
  features: ProviderModel["capabilities"],
): ModelTask[] {
  const value = `${id} ${name}`.toLowerCase();
  const result: ModelTask[] = [];
  const ocr = /\bocr\b/.test(value);
  const live =
    observed.input.includes("audio") &&
    observed.output.includes("audio") &&
    /\blive\b|\brealtime\b|\bomni\b/.test(value);
  if (observed.output.includes("embedding") || /\bembedding/.test(value)) result.push("embeddings");
  if (observed.output.includes("video")) result.push("video_generation");
  if (observed.output.includes("image")) result.push("image_generation");
  if (observed.output.includes("audio")) {
    if (/\blyria\b|\bmusic\b/.test(value)) result.push("audio_generation");
    else if (live) result.push("speech_to_speech");
    else if (/\btts\b|text-to-speech/.test(value)) result.push("speech_synthesis");
  }
  if (ocr) result.push("ocr");
  else if (observed.output.includes("text")) result.push("text_generation");
  if (features.computer_use === true) result.push("text_generation");
  return orderedTasks(result);
}

function regions($: LoadedDocument, table: Selection): ProviderModel["availability"] {
  const values: string[] = [];
  table.find("tr").each((_index, row) => {
    const cells = $(row).find("th,td");
    if (
      cells.length < 2 ||
      !/^(?:Supported regions|Model availability)(?:\s*\(.*\))?$/i.test(text(cells.eq(0).text()))
    )
      return;
    const cell = cells.slice(1);
    const groups = cell.find(".geap-region");
    if (groups.length > 0) {
      groups.each((_groupIndex, group) => {
        const item = $(group);
        const area = text(item.children("li").first().text()).toLowerCase();
        item.find("code").each((_codeIndex, code) => {
          const value = text($(code).text());
          if (/^global endpoint$/i.test(value)) values.push("global");
          else if (/^multi-region$/i.test(value) && area === "united states") values.push("us");
          else if (/^multi-region$/i.test(value) && area === "europe") values.push("eu");
          else if (/^(?:global|us|eu|[a-z]+-[a-z]+\d)$/i.test(value)) values.push(value);
        });
      });
      return;
    }
    cell.find("code").each((_codeIndex, code) => {
      const value = text($(code).text());
      if (/^global endpoint$/i.test(value)) values.push("global");
      else if (/^(?:global|us|eu|[a-z]+-[a-z]+\d)$/i.test(value)) values.push(value);
    });
  });
  const observed = unique(values);
  return observed.length === 0
    ? undefined
    : observed.map((region) => ({ region, deployment_type: "managed_api" }));
}

function pageName(title: string, heading: string, count: number): string {
  title = title.replace(/\s+\(?Preview\)?$/i, "");
  heading = heading.replace(/\s+\(?Preview\)?$/i, "");
  if (count === 1 || heading === "") return title;
  const media = title.match(/^(Imagen|Veo)(?:\s+(\d+(?:\.\d+)?))?$/i);
  const generation = heading.match(
    /^(?:(\d+(?:\.\d+)?)\s+)?(?:(Fast|Ultra|Lite)\s+)?Generate(?:\s+\d+)?$/i,
  );
  const version = generation?.[1] ?? media?.[2];
  if (media !== null && generation !== null && version !== undefined)
    return `${media[1]} ${version}${generation[2] === undefined ? "" : ` ${generation[2]}`}`;
  if (/deprecations?|\bmodels$/i.test(title)) return heading;
  const first = title.split(" ")[0] ?? title;
  return /^\d/.test(heading) ? `${first} ${heading}` : `${title} ${heading}`;
}

function description($: LoadedDocument, heading: Selection): string | undefined {
  const scoped = section($, heading).filter("p").first();
  const value = text(scoped.text()) || text($(".devsite-article-body > p").first().text());
  return value || undefined;
}

function publisherFamily(
  $: LoadedDocument,
  sourceId: string,
  scope: Selection,
): ProviderModel["service_families"] {
  if (sourceId === "vertex-google-models") return ["publishers/google"];
  const publishers = unique(
    scope
      .find("a[href]")
      .addBack("a[href]")
      .map(
        (_index, element) =>
          ($(element).attr("href") ?? "").match(
            /^https:\/\/console\.cloud\.google\.com\/agent-platform\/publishers\/([a-z0-9-]+)\/model-garden\//,
          )?.[1],
      )
      .get()
      .filter((value): value is string => value !== undefined),
  );
  if (publishers.length > 1) throw new Error("Agent Platform model card publisher drifted");
  return publishers[0] === undefined ? undefined : [`publishers/${publishers[0]}`];
}

function modelEndpoints(
  sourceId: string,
  path: string,
  $: LoadedDocument,
  model: ProviderModel,
  table: Selection,
  references: ReadonlySet<string>,
): ProviderModel["api_endpoints"] {
  if (sourceId === "vertex-google-models") {
    if (/\/models\/gemini\//.test(path)) {
      if (
        $(".devsite-article-body a[href]").is(
          '[href="/gemini-enterprise-agent-platform/models/embeddings/get-multimodal-embeddings"], [href="/gemini/platform/models/embeddings/get-multimodal-embeddings"]',
        )
      )
        return references.has(
          "/gemini-enterprise-agent-platform/models/embeddings/get-multimodal-embeddings",
        )
          ? [endpoints.embedding]
          : undefined;
      const apis = rowCell($, table, /^APIs$/i);
      const canGenerate =
        apis === undefined
          ? !model.tasks.includes("speech_to_speech")
          : apis
              .find(".geap-feature")
              .filter((_index, feature) =>
                /^GenerateContent API Supported$/i.test(text($(feature).text())),
              ).length === 1;
      return canGenerate && references.has("/gemini-enterprise-agent-platform/models/start")
        ? [endpoints.generate]
        : undefined;
    }
    if (
      /\/models\/veo\//.test(path) &&
      references.has("/gemini-enterprise-agent-platform/models/video/generate-videos-from-text")
    )
      return [endpoints.video];
    if (
      /\/models\/lyria\//.test(path) &&
      references.has("/gemini-enterprise-agent-platform/models/music/generate-music")
    )
      return [endpoints.predict];
    if (
      /\/models\/imagen\//.test(path) &&
      references.has("/vertex-ai/generative-ai/docs/image/generate-images")
    )
      return [endpoints.predict];
  }
  if (sourceId === "vertex-partner-models") {
    if (
      /\/partner-models\/claude\//.test(path) &&
      references.has("/gemini-enterprise-agent-platform/models/partner-models/claude/use-claude")
    )
      return [endpoints.claude, endpoints.claudeStream];
    if (
      /\/partner-models\/grok\//.test(path) &&
      references.has("/gemini-enterprise-agent-platform/models/partner-models/grok/responses")
    )
      return [endpoints.grok];
    if (
      /\/partner-models\/llama\//.test(path) &&
      references.has("/gemini-enterprise-agent-platform/models/partner-models/llama/use-llama")
    )
      return [endpoints.llama];
  }
  return undefined;
}

function mergeEndpoints(...values: ProviderModel["api_endpoints"][]): ApiEndpoint[] {
  return [
    ...new Map(
      values
        .flatMap((value) => value ?? [])
        .map((endpoint) => [apiEndpointKey(endpoint), endpoint]),
    ).values(),
  ].sort((left, right) => apiEndpointKey(left).localeCompare(apiEndpointKey(right)));
}

function mergeAvailability(
  ...values: ProviderModel["availability"][]
): NonNullable<ProviderModel["availability"]> {
  return [
    ...new Map(
      values
        .flatMap((value) => value ?? [])
        .map((item) => [`${item.region}\0${item.deployment_type}`, item]),
    ).values(),
  ];
}

function mergeEvidence(current: Evidence | undefined, incoming: Evidence): Evidence {
  if (current === undefined) return incoming;
  const model = current.model;
  const next = incoming.model;
  model.name =
    model.name === model.model_id && next.name !== next.model_id ? next.name : model.name;
  model.description ??= next.description;
  model.tasks = orderedTasks([...model.tasks, ...next.tasks]);
  if (model.modalities.input.length + model.modalities.output.length === 0)
    model.modalities = next.modalities;
  const known = <T extends boolean | "unknown">(left: T, right: T): T =>
    left === "unknown" ? right : left;
  model.capabilities = {
    reasoning: known(model.capabilities.reasoning, next.capabilities.reasoning),
    tool_call: known(model.capabilities.tool_call, next.capabilities.tool_call),
    structured_output: known(
      model.capabilities.structured_output,
      next.capabilities.structured_output,
    ),
    streaming: known(model.capabilities.streaming, next.capabilities.streaming),
    batch: known(model.capabilities.batch, next.capabilities.batch),
    prompt_cache: known(model.capabilities.prompt_cache, next.capabilities.prompt_cache),
    fine_tuning: known(model.capabilities.fine_tuning, next.capabilities.fine_tuning),
    citations: known(model.capabilities.citations, next.capabilities.citations),
    code_execution: known(model.capabilities.code_execution, next.capabilities.code_execution),
    context_management: known(
      model.capabilities.context_management,
      next.capabilities.context_management,
    ),
    effort_control: known(model.capabilities.effort_control, next.capabilities.effort_control),
    computer_use: known(model.capabilities.computer_use, next.capabilities.computer_use),
  };
  model.limits = { ...next.limits, ...model.limits };
  model.release_date ??= next.release_date;
  model.deprecated_at ??= next.deprecated_at;
  model.retired_at ??= next.retired_at;
  if (
    next.status === "retired" ||
    (next.status === "deprecated" && model.status !== "retired") ||
    model.status === "unknown"
  )
    model.status = next.status;
  if (model.release_stage === "unknown") model.release_stage = next.release_stage;
  model.replacement_model_ids = unique([
    ...model.replacement_model_ids,
    ...next.replacement_model_ids,
  ]);
  const families = unique([
    ...(model.service_families ?? []),
    ...(next.service_families ?? []),
  ]).sort();
  model.service_families = families.length === 0 ? undefined : families;
  const endpointValues = mergeEndpoints(model.api_endpoints, next.api_endpoints);
  model.api_endpoints = endpointValues.length === 0 ? undefined : endpointValues;
  model.availability = mergeAvailability(model.availability, next.availability);
  return { model, names: new Set([...current.names, ...incoming.names]) };
}

function add(models: Map<string, Evidence>, evidence: Evidence): void {
  models.set(evidence.model.model_id, mergeEvidence(models.get(evidence.model.model_id), evidence));
}

function parseIndexInventory(
  models: Map<string, Evidence>,
  input: Input,
  body: string,
  managedInventory: boolean,
): void {
  if (input.source.id === "vertex-google-models") return;
  const $ = load(body);
  const managedTables = $(".devsite-article-body table").filter(
    (_index, table) =>
      tableHeaders($, $(table)).join("|") === "Model name|Modality|Description|Quickstart",
  );
  const managedRows = managedTables.find("tr").slice(1).toArray();
  const exactLinks = new Map<Selection[number], number>(managedRows.map((row) => [row, 0]));
  if (managedInventory && (managedTables.length !== 1 || managedRows.length === 0))
    throw new Error("Agent Platform managed open model inventory is missing or ambiguous");
  const rows = new Map<
    string,
    { publisher: string; name: string; cells: string[]; headers: string[] }[]
  >();
  $(".devsite-article-body a[href]").each((_index, element) => {
    const match = ($(element).attr("href") ?? "").match(
      /^https:\/\/console\.cloud\.google\.com\/agent-platform\/publishers\/([a-z0-9-]+)\/model-garden\/([a-z0-9][a-z0-9._@-]*)$/,
    );
    const publisher = match?.[1];
    const id = match?.[2];
    if (publisher === undefined || id === undefined || !modelIdSchema.safeParse(id).success) return;
    const row = $(element).closest("tr");
    const cells = texts($, row.find("th,td"));
    const name = cells[0];
    if (name === undefined || name === "") return;
    const headers = tableHeaders($, row.closest("table"));
    if (managedInventory) {
      const cell = $(element).closest("td");
      const rowElement = row.get(0);
      if (
        rowElement === undefined ||
        !id.endsWith("-maas") ||
        headers[cell.index()] !== "Quickstart"
      )
        return;
      const links = exactLinks.get(rowElement);
      if (links !== undefined) exactLinks.set(rowElement, links + 1);
      else if (!headers.includes("Output dimensions")) return;
    }
    const current = rows.get(id) ?? [];
    current.push({ publisher, name, cells, headers });
    rows.set(id, current);
  });
  if (managedInventory && [...exactLinks.values()].some((count) => count !== 1))
    throw new Error("Agent Platform managed open model rows need one exact Model Garden link each");
  for (const [id, candidates] of rows) {
    const identities = unique(candidates.map(({ publisher, name }) => `${publisher}\0${name}`));
    if (identities.length !== 1) continue;
    const candidate = candidates[0];
    if (candidate === undefined) continue;
    const modalityIndex = candidate.headers.findIndex((value) => /^Modality$/i.test(value));
    const type = modalityIndex < 0 ? "" : (candidate.cells[modalityIndex] ?? "");
    const isEmbedding = candidate.headers.some((value) => /^Output dimensions$/i.test(value));
    const modelInput: Modality[] = [];
    if (/\bLanguage\b|\bCode\b/i.test(type) || isEmbedding) modelInput.push("text");
    if (/\bVision\b/i.test(type)) modelInput.push("image");
    const observedModalities: ProviderModel["modalities"] = {
      input: modelInput,
      output: isEmbedding ? ["embedding"] : /\bLanguage\b|\bCode\b/i.test(type) ? ["text"] : [],
    };
    const observedCapabilities = unknownCapabilities();
    const descriptionIndex = candidate.headers.findIndex((value) => /^Description$/i.test(value));
    const model = {
      ...baseModel({
        providerId: input.provider.id,
        id,
        name: candidate.name,
        sourceId: input.source.id,
        observedAt: input.observedAt,
      }),
      description:
        descriptionIndex < 0 ? undefined : candidate.cells[descriptionIndex] || undefined,
      tasks: modelTasks(id, candidate.name, observedModalities, observedCapabilities),
      service_families: [`publishers/${candidate.publisher}`],
      modalities: observedModalities,
      capabilities: observedCapabilities,
      scope: "regional_catalog",
    } satisfies ProviderModel;
    add(models, { model, names: new Set([id, candidate.name]) });
  }
}

function applyReplacementTables(models: Map<string, Evidence>, $: LoadedDocument): void {
  $(".devsite-article-body table").each((_index, tableElement) => {
    const table = $(tableElement);
    const headers = tableHeaders($, table);
    if (
      !/^Discontinued (?:model )?endpoints?$/i.test(headers[0] ?? "") ||
      !/^(?:Recommended )?(?:endpoint )?(?:migration|replacement)$/i.test(headers[1] ?? "")
    )
      return;
    table
      .find("tr")
      .slice(1)
      .each((_rowIndex, row) => {
        const cells = $(row).find("th,td");
        const id = text(cells.eq(0).find("code").first().text());
        const replacement = text(cells.eq(1).find("code").first().text());
        const model = models.get(id)?.model;
        if (
          model === undefined ||
          replacement === id ||
          !modelIdSchema.safeParse(replacement).success
        )
          return;
        model.replacement_model_ids = unique([...model.replacement_model_ids, replacement]);
      });
  });
}

function parseModelTables(
  models: Map<string, Evidence>,
  input: Input,
  path: string,
  $: LoadedDocument,
  endpointEvidence: ReadonlySet<string>,
): boolean {
  const tables = $(".devsite-article-body table").filter((_index, table) => {
    const cells = $(table).find("tr").first().find("th,td");
    return /^Model ID$/i.test(text(cells.eq(0).text()));
  });
  const title = text($("h1").first().clone().children().remove().end().text());
  let parsed = false;
  tables.each((_index, tableElement) => {
    const table = $(tableElement);
    const idCell = rowCell($, table, /^Model ID$/i);
    const id = text(idCell?.find("code").first().text() ?? idCell?.text() ?? "");
    if (!modelIdSchema.safeParse(id).success) return;
    const heading = table.prevAll("h2,h3,h4").first();
    const headingText = text(heading.clone().children().remove().end().text());
    const publisherScope = tables.length === 1 ? $(".devsite-article-body") : section($, heading);
    const name = pageName(title || id, headingText, tables.length);
    const observedModalities = modalities($, table);
    const observedCapabilities = capabilities($, table);
    const versionText = text(rowCell($, table, /^Versions$/i)?.text() ?? "");
    const launchText = `${text(rowCell($, table, /^Launch stage$/i)?.text() ?? "")} ${versionText}`;
    const modelStatus = modelStateFromLabel(launchText);
    const model = {
      ...baseModel({
        providerId: input.provider.id,
        id,
        name,
        sourceId: input.source.id,
        observedAt: input.observedAt,
      }),
      description: description($, heading),
      tasks: modelTasks(id, name, observedModalities, observedCapabilities),
      service_families: publisherFamily($, input.source.id, publisherScope),
      modalities: observedModalities,
      capabilities: observedCapabilities,
      limits: limits($, table),
      release_date: modelDate(versionText),
      ...modelStatus,
      availability: regions($, table),
      scope: "regional_catalog",
    } satisfies ProviderModel;
    model.api_endpoints = modelEndpoints(input.source.id, path, $, model, table, endpointEvidence);
    const sectionText = text(section($, heading).text());
    const deprecated =
      versionText.match(/Deprecation date\s*:?\s*([A-Z][a-z]{2,8} \d{1,2}, \d{4})/i)?.[1] ??
      sectionText.match(/deprecated as of ([A-Z][a-z]{2,8} \d{1,2}, \d{4})/i)?.[1];
    const retired =
      versionText.match(
        /(?:Discontinuation|Retirement|Shutdown) date\s*:?\s*([A-Z][a-z]{2,8} \d{1,2}, \d{4})/i,
      )?.[1] ??
      sectionText.match(
        /(?:shut down|shutdown|discontinued) (?:on|as of) ([A-Z][a-z]{2,8} \d{1,2}, \d{4})/i,
      )?.[1];
    if (deprecated !== undefined) model.deprecated_at = modelDate(deprecated);
    if (retired !== undefined) model.retired_at = modelDate(retired);
    if (model.retired_at !== undefined && model.retired_at <= input.observedAt.slice(0, 10))
      model.status = "retired";
    else if (model.deprecated_at !== undefined) model.status = "deprecated";
    const versionNames = versionText
      ? (rowCell($, table, /^Versions$/i)
          ?.find("code")
          .map((_codeIndex, code) => text($(code).text()))
          .get()
          .filter((value) => modelIdSchema.safeParse(value).success) ?? [])
      : [];
    add(models, {
      model,
      names: new Set([name, ...(tables.length > 1 ? [headingText] : []), ...versionNames]),
    });
    parsed = true;
  });
  applyReplacementTables(models, $);
  return parsed;
}

function lifecycleOperations(section: string): ModelTask[] {
  const lower = section.toLowerCase();
  if (lower.includes("embedding")) return ["embeddings"];
  if (lower.includes("image")) return ["image_generation"];
  if (lower.includes("veo")) return ["video_generation"];
  return ["text_generation"];
}

function ensure(
  models: Map<string, Evidence>,
  input: Input,
  id: string,
  tasks: ModelTask[],
): Evidence {
  const current = models.get(id);
  if (current !== undefined) return current;
  const model = {
    ...baseModel({
      providerId: input.provider.id,
      id,
      name: id,
      sourceId: input.source.id,
      observedAt: input.observedAt,
    }),
    tasks,
    service_families:
      input.source.id === "vertex-google-models" ? ["publishers/google"] : undefined,
    scope: "regional_catalog",
  } satisfies ProviderModel;
  const evidence = { model, names: new Set([id]) };
  models.set(id, evidence);
  return evidence;
}

// A retired partner card can be replaced by a notice with a literal request ID.
function applyPartnerRetirementNotices(
  models: Map<string, Evidence>,
  input: Input,
  $: LoadedDocument,
): void {
  $(".devsite-article-body p").each((_index, paragraph) => {
    const p = $(paragraph);
    const id = text(p.children("code").first().text());
    if (!modelIdSchema.safeParse(id).success) return;
    const [name, notice] = text(p.text()).split(` on Google Cloud (${id}) was deprecated as of `);
    const dates = notice?.match(
      /^([A-Z][a-z]+ \d{1,2}, \d{4}) and shut down on ([A-Z][a-z]+ \d{1,2}, \d{4})\./,
    );
    if (!name || !dates?.[1] || !dates[2]) return;
    const retired = modelDate(dates[2]);
    if (!retired || retired > input.observedAt.slice(0, 10)) return;
    const model = ensure(models, input, id, []).model;
    model.name = name;
    model.status = "retired";
    model.deprecated_at = modelDate(dates[1]);
    model.retired_at = retired;
  });
}

function applyLifecycle(models: Map<string, Evidence>, input: Input, $: LoadedDocument): boolean {
  let observedDates = false;
  $(".devsite-article-body table").each((_index, tableElement) => {
    const table = $(tableElement);
    const headers = tableHeaders($, table);
    if (headers[0] !== "Model ID") return;
    const releaseIndex = headers.findIndex((value) => /^Release date$/i.test(value));
    const retirementIndex = headers.findIndex((value) =>
      /^(?:Retirement|Shutdown) date$/i.test(value),
    );
    const deprecatedIndex = headers.findIndex((value) => /^Deprecation date$/i.test(value));
    const replacementIndex = headers.findIndex((value) =>
      /Replacement|upgrade|alternative/i.test(value),
    );
    if (releaseIndex < 0 && retirementIndex < 0 && deprecatedIndex < 0) return;
    const section = text(table.prevAll("h2,h3,h4").first().text());
    table
      .find("tr")
      .slice(1)
      .each((_rowIndex, row) => {
        const cells = $(row).find("th,td");
        const id = text(cells.eq(0).find("code").first().text() || cells.eq(0).text());
        if (!modelIdSchema.safeParse(id).success) return;
        const item = ensure(models, input, id, lifecycleOperations(section)).model;
        const released =
          releaseIndex < 0 ? undefined : modelDate(text(cells.eq(releaseIndex).text()));
        const retirementText = retirementIndex < 0 ? "" : text(cells.eq(retirementIndex).text());
        const retired = modelDate(retirementText);
        const deprecated =
          deprecatedIndex < 0 ? undefined : modelDate(text(cells.eq(deprecatedIndex).text()));
        observedDates ||=
          released !== undefined || retired !== undefined || deprecated !== undefined;
        const replacements =
          replacementIndex < 0
            ? []
            : cells
                .eq(replacementIndex)
                .find("code")
                .map((_codeIndex, code) => text($(code).text()))
                .get()
                .filter((value) => value !== id && modelIdSchema.safeParse(value).success);
        item.release_date ??= released;
        const exactRetirement = /or later|no sooner/i.test(retirementText) ? undefined : retired;
        item.retired_at ??= exactRetirement;
        item.deprecated_at ??= deprecated;
        item.replacement_model_ids = unique([...item.replacement_model_ids, ...replacements]);
        const pastRetirement =
          exactRetirement !== undefined && exactRetirement <= input.observedAt.slice(0, 10);
        if (deprecated !== undefined || pastRetirement || /retired/i.test(section)) {
          item.status = pastRetirement || /retired/i.test(section) ? "retired" : "deprecated";
        } else if (item.status === "unknown") {
          item.status = "active";
        }
      });
  });
  return observedDates;
}

function priceName(value: string): string {
  return value
    .replace(/\s*\[\d+\]\s*$/, "")
    .replace(/\((?:Promotional Price|Standard Price|Deprecated)[^)]*\)/gi, " ")
    .replace(
      /\s*\(?\*?\s*(?:through|beginning|starting)\s+[A-Z][a-z]+ \d{1,2}(?:st|nd|rd|th)?, \d{4}\s*\)?\s*$/i,
      " ",
    )
    .replace(/\bon Google Cloud\b/gi, " ")
    .replace(
      /\bGemini (\d+(?:\.\d+)?) Flash with Gemini Live API native audio\b/gi,
      "Gemini Live $1 Flash Native Audio",
    )
    .replace(/\bwith Gemini Live API\b/gi, "Live API")
    .replace(/^Gemini (\d+(?:\.\d+)?) Live API$/i, "Gemini $1 Live")
    .replace(/\b(\d+)\.0\b/g, "$1")
    .replace(/[^a-z0-9]+/gi, "")
    .toLowerCase();
}

function priceNames(value: string): string[] {
  return unique([
    priceName(value),
    priceName(
      value.replace(/\(([^)]*)\)/g, (match, inner: string) => (/\d/.test(inner) ? match : " ")),
    ),
  ]).filter((item) => item !== "");
}

function priceKeys(item: Evidence): Set<string> {
  const values = new Set(item.names);
  values.add(item.model.model_id);
  return new Set([...values].flatMap(priceNames));
}

function priceTargets(models: Map<string, Evidence>, label: string, hint = ""): ProviderModel[] {
  const labelKeys = priceNames(label);
  if (labelKeys.length === 0) return [];
  const entries = [...models.values()].map((item) => ({ item, keys: priceKeys(item) }));
  let candidates = entries.filter(({ keys }) => labelKeys.some((key) => keys.has(key)));
  const hintKey =
    priceName(hint) ||
    ["fast", "ultra", "lite", "clip", "pro"].find((variant) =>
      new RegExp(`\\b${variant}\\b`, "i").test(label),
    ) ||
    "";
  if (hintKey !== "" && candidates.length > 1) {
    const hinted = candidates.filter(({ keys }) =>
      [...keys].some((candidate) => candidate.includes(hintKey)),
    );
    if (hinted.length > 0) candidates = hinted;
  } else if (candidates.length > 1) {
    const base = candidates.filter(
      ({ item }) => !/(?:^|-)(?:fast|ultra|lite|clip)(?:-|$)/.test(item.model.model_id),
    );
    if (base.length > 0) candidates = base;
  }
  return candidates.map(({ item }) => item.model);
}

function applyEmbeddingReference(models: Map<string, Evidence>, body: string): void {
  const $ = load(body);
  $(".devsite-article-body table").each((_index, tableElement) => {
    const table = $(tableElement);
    const headers = tableHeaders($, table);
    const sequenceIndex = headers.findIndex((value) =>
      /^Max(?:imum)? sequence length$/i.test(value),
    );
    if (!/^Model name$/i.test(headers[0] ?? "") || sequenceIndex < 0) return;
    table
      .find("tr")
      .slice(1)
      .each((_rowIndex, row) => {
        const cells = $(row).find("th,td");
        const label = text(cells.eq(0).find("code").first().text() || cells.eq(0).text());
        const targets = priceTargets(models, label).filter((model) =>
          model.tasks.includes("embeddings"),
        );
        if (targets.length === 0) return;
        const context = tokens(
          text(cells.eq(sequenceIndex).text()),
          /([\d,.]+)\s*(K|M|thousand|million)?/i,
        );
        for (const model of targets) {
          if (context !== undefined) {
            model.limits.context_tokens ??= context;
            model.limits.max_input_tokens ??= context;
          }
          model.api_endpoints = mergeEndpoints(model.api_endpoints, [endpoints.predict]);
        }
      });
  });
  $(".devsite-article-body pre").each((_index, element) => {
    const value = text($(element).text());
    for (const match of value.matchAll(
      /https:\/\/[a-z0-9-]*aiplatform\.googleapis\.com\/v1\/projects\/[^/]+\/locations\/(global|[a-z]+-[a-z]+\d)\/publishers\/google\/models\/([a-z0-9][a-z0-9._@-]*):predict/gi,
    )) {
      const region = match[1];
      const id = match[2];
      const model = id === undefined ? undefined : models.get(id)?.model;
      if (region === undefined || model === undefined || !model.tasks.includes("embeddings"))
        continue;
      model.availability = mergeAvailability(model.availability, [
        { region, deployment_type: "managed_api" },
      ]);
    }
  });
}

function meters(descriptor: string, cache?: "read" | "write"): SourcePriceFact["meter"][] {
  const value = descriptor.toLowerCase();
  if (/\bcache write\b/.test(value)) return ["cache_write_text"];
  if (/\bcache (?:hit|read)\b|\bcached input\b/.test(value)) return ["cache_read_text"];
  const input = /\binput\b/.test(value);
  const output = /\boutput\b|response|reasoning/.test(value);
  if (!cache && !input && !output) return [];
  const pricedModalities: ("text" | "image" | "audio" | "video")[] = [
    "text",
    "image",
    "audio",
    "video",
  ];
  const modalities = pricedModalities.filter((modality) =>
    new RegExp(`\\b${modality}\\b`).test(value),
  );
  if (!modalities.length) modalities.push("text");
  return modalities.map((modality) => {
    if (cache && !output) return `cache_${cache}_${modality}` as const;
    if (modality === "audio") return input ? "input_audio" : "output_audio";
    if (modality === "image") return input ? "input_image" : "output_image";
    if (modality === "video") return input ? "input_video" : "output_video";
    return input ? "input_text" : "output_text";
  });
}

function pageTokenEquivalence(value: string): PageTokenEquivalence | undefined {
  if (!/\b(?:1|one) page\s*=/i.test(value)) return undefined;
  const inputTokensPerPage = tokens(value, /([\d,.]+)\s*(K|M|thousand|million)?\s+input tokens/i);
  const outputTokensPerPage = tokens(value, /([\d,.]+)\s*(K|M|thousand|million)?\s+output tokens/i);
  return inputTokensPerPage === undefined || outputTokensPerPage === undefined
    ? undefined
    : { inputTokensPerPage, outputTokensPerPage };
}

function pricingEvidence(documents: LinkedDocument[]): PricingEvidence {
  const pageTokenEquivalences = new Map<string, PageTokenEquivalence>();
  const [sku, duplicateSku] = documents.filter(({ url }) => url === vertexSkuSource);
  const [ocr, duplicateOcr] = documents.filter(
    ({ url }) =>
      url ===
      "https://docs.cloud.google.com/gemini-enterprise-agent-platform/models/partner-models/mistral/mistral-ocr",
  );
  if (ocr !== undefined && duplicateOcr === undefined) {
    const $ = load(ocr.body);
    $(".devsite-article-body table").each((_index, tableElement) => {
      const table = $(tableElement);
      const idCell = rowCell($, table, /^Model ID$/i);
      const quotaCell = rowCell($, table, /^Quotas?(?: limits?)?$/i);
      const id = text(idCell?.find("code").first().text() ?? idCell?.text() ?? "");
      const equivalence = pageTokenEquivalence(text(quotaCell?.text() ?? ""));
      if (modelIdSchema.safeParse(id).success && equivalence !== undefined)
        pageTokenEquivalences.set(id, equivalence);
    });
  }
  return {
    pageTokenEquivalences,
    skus: sku === undefined || duplicateSku !== undefined ? new Map() : vertexPricingSkus(sku.body),
  };
}

function money(
  value: string,
): { price: string; scope?: string; serviceTier?: string; unit?: SourcePriceFact["unit"] }[] {
  const results: {
    price: string;
    scope?: string;
    serviceTier?: string;
    unit?: SourcePriceFact["unit"];
  }[] = [];
  for (const match of value.matchAll(
    /(?:(Batch|Flex|Online)(?: requests?)?:\s*)?\$(\d+(?:\.\d+)?)(?:\s*\((Global|Non-global)\))?/gi,
  )) {
    if (match[2] === undefined) continue;
    const serviceTier =
      match[1] === undefined
        ? undefined
        : match[1].toLowerCase() === "online"
          ? "standard"
          : match[1].toLowerCase();
    results.push({
      price: match[2],
      ...(/^\s*\/\s*(?:seconds?|sec)\b/i.test(value.slice(match.index + match[0].length))
        ? { unit: "second" }
        : {}),
      ...(match[3] === undefined ? {} : { scope: match[3].toLowerCase() }),
      ...(serviceTier === undefined ? {} : { serviceTier }),
    });
  }
  return results;
}

function addRate(model: ProviderModel, rate: SourcePriceFact, reconcile?: Reconcile): void {
  const key = sourcePriceFactKey(rate);
  const duplicate = model.price_facts.some(
    (item) => sourcePriceFactKey(item) === key && decimalsEqual(item.price, rate.price),
  );
  if (!duplicate) model.price_facts.push(rate);
  reconcile?.({
    disposition: duplicate ? "excluded" : "normalized",
    reason_code: duplicate ? "duplicate_pricing_binding" : "pricing_rate_bound",
    sample: `${model.model_id}: ${rate.meter}`,
  });
}

function addPriceQuote(
  model: ProviderModel,
  rate: SourcePriceFact,
  fragment: string,
  issue: PriceQuoteIssue | undefined,
  context: PricingTableContext,
  reconcile?: Reconcile,
  dispute?: ContextDispute,
  skus?: PricingEvidence["skus"],
): void {
  if (issue === undefined) {
    // Retired cards may only retain the exact billing name and ID from a shutdown notice.
    // The SKU pair separately binds that identity to the meter, region and both ranges.
    const namedRetiredClaude =
      model.status === "retired" &&
      model.service_families === undefined &&
      /^Claude (?:Haiku|Sonnet|Opus|Fable) \d+(?:\.\d+)?$/.test(model.name) &&
      model.name.toLowerCase().replace(/[ .]/g, "-") === model.model_id;
    const skuPair =
      dispute?.headerMatchesSkuPartition &&
      skus !== undefined &&
      (model.service_families?.includes("publishers/anthropic") || namedRetiredClaude)
        ? claudeContextSkuPair(skus, model.model_id, rate, dispute.count)
        : undefined;
    if (skuPair !== undefined && dispute !== undefined) {
      addRate(
        model,
        {
          ...rate,
          conditions: {
            ...rate.conditions,
            ...(rate.conditions.context_max_tokens === undefined
              ? {}
              : { context_max_tokens: dispute.count }),
          },
          source_locator: { kind: "provider_key", value: skuPair },
        },
        reconcile,
      );
      return;
    }
    addRate(model, rate, reconcile);
    if (dispute !== undefined)
      addPriceQuote(
        model,
        {
          ...rate,
          conditions: {
            ...rate.conditions,
            context_min_tokens: dispute.count,
            context_max_tokens: dispute.count,
          },
        },
        fragment,
        "context_dispute",
        context,
        reconcile,
      );
    return;
  }
  model.raw_price_facts.push({
    term_key:
      issue === "account_credit" && rate.unit === "million_tokens"
        ? "credit_adjusted_per_million_tokens"
        : "unparsed_base_rate",
    impact: "base_price",
    reason: issue === "account_credit" ? "unsupported_structure" : "unknown_applicability",
    source_ref: rate.source_ref,
    conditions: rate.conditions,
    raw: {
      fragment: [fragment, ...context.labels, ...context.notes].join("\n").slice(0, 4096),
      amount: rate.raw_price ?? rate.price,
      denomination: rate.currency,
      unit: rate.raw_unit ?? rate.unit,
      meter: rate.meter,
    },
  });
  reconcile?.({
    disposition: issue === "account_credit" || issue === "context_dispute" ? "raw" : "unresolved",
    reason_code:
      issue === "account_credit"
        ? "account_credit_effective_price"
        : issue === "context_dispute"
          ? "pricing_context_boundary_disputed"
          : `pricing_${issue}_scope_unresolved`,
    sample: `${model.model_id}: ${rate.meter}: ${rate.raw_unit ?? rate.unit}`.slice(0, 256),
  });
}

function tiers(
  table: Selection,
  header: string,
  headers: string[],
  descriptor = "",
  scope = "",
  processingTier?: string,
): (string | undefined)[] {
  if (/\bPriority\b/i.test(header)) return ["priority"];
  if (/\bFlex\s*\/\s*Batch\b/i.test(header)) {
    if (/\(Batch\)/i.test(scope)) return ["batch"];
    if (/\(Flex\)/i.test(scope)) return ["flex"];
    return ["flex", "batch"];
  }
  if (/Batch API/i.test(header)) return ["batch"];
  if (headers.some((value) => /Batch API/i.test(value)) && /^Price$/i.test(header))
    return ["standard"];
  if (/\bBatch\b/i.test(descriptor)) return ["batch"];
  if (/\bFlex\b/i.test(descriptor)) return ["flex"];
  if (/\bPriority\b/i.test(descriptor)) return ["priority"];
  if (/\bOnline\b/i.test(descriptor)) return ["standard"];
  const value = processingTier ?? text(table.prevAll("h3,h4").first().text()).toLowerCase();
  if (["standard", "priority", "batch", "deferred"].includes(value)) return [value];
  if (value === "flex/batch") return ["flex", "batch"];
  if (value === "batch / deferred") return ["batch", "deferred"];
  return [undefined];
}

function column(cells: Selection, columnCount: number, index: number): Selection | undefined {
  if (index < 0) return undefined;
  const cellIndex = index - Math.max(0, columnCount - cells.length);
  return cellIndex < 0 || cellIndex >= cells.length ? undefined : cells.eq(cellIndex);
}

function deploymentScope(value: string): string | undefined {
  const scope = text(value.replace(/\*/g, " ").replace(/\((?:Batch|Flex)\)/gi, " "));
  return /^(?:Global|Non-global)$/i.test(scope) ? scope.toLowerCase() : undefined;
}

function pricingScope(
  rowScope: string,
  context: PricingTableContext,
): { label: string; conditions: SourcePriceFact["conditions"] } | undefined {
  const label = normalizePricingScope(rowScope || context.location || "");
  if (rowScope !== "") {
    const deployment = deploymentScope(label);
    if (deployment !== undefined) return { label, conditions: { deployment_scope: deployment } };
  } else if (context.location === undefined) return;
  const location = label.replace(/\s*\((?:Batch|Flex)\)/gi, "").toLowerCase();
  if (location === "") return { label, conditions: {} };
  if (/^(?:global|us|eu|[a-z]+-[a-z]+\d)$/.test(location))
    return { label, conditions: { region: location } };
}

function normalizePricingScope(value: string): string {
  const scope = text(value);
  const multiRegion = scope.match(/^(US|EU) Multi-Region(?: \((US|EU)\))?$/i);
  if (
    multiRegion?.[1] !== undefined &&
    (multiRegion[2] === undefined || multiRegion[1].toLowerCase() === multiRegion[2].toLowerCase())
  )
    return multiRegion[1].toLowerCase();
  return /^[a-z]+-[a-z]+\s+\d$/i.test(scope) ? scope.replace(/\s+/g, "") : scope;
}

function pageAlternativeVerified(
  raw: string,
  meter: SourcePriceFact["meter"],
  equivalence: PageTokenEquivalence | undefined,
): boolean {
  const match = raw.match(
    /\$(\d+(?:\.\d+)?)\s*(?:\/\s*(?:1M|million)\s*tokens?)?\s*\(\s*or\s*\$(\d+(?:\.\d+)?)\s*\/\s*page\s*\)/i,
  );
  if (match?.[1] === undefined || match[2] === undefined || equivalence === undefined) return false;
  const tokensPerPage = meter.startsWith("input_")
    ? equivalence.inputTokensPerPage
    : meter.startsWith("output_")
      ? equivalence.outputTokensPerPage
      : undefined;
  return (
    tokensPerPage !== undefined &&
    decimalsEqual(scaleDecimal(multiplyDecimal(match[1], String(tokensPerPage)), -6), match[2])
  );
}

interface ContextDispute {
  count: number;
  headerMatchesSkuPartition: boolean;
}

function contextTokenBounds(
  header: string,
  notes: readonly string[],
): { conditions: SourcePriceFact["conditions"]; disputed?: ContextDispute } | undefined {
  const matches = [
    ...header.matchAll(/(<=|=<|>=|=>|≤|≥|<|>)\s*([^\s]+)\s+(?:(?:cached )?input )?tokens?\b/gi),
  ];
  const match = matches[0];
  if (matches.length === 0) return /[<>=≤≥]/.test(header) ? undefined : { conditions: {} };
  if (matches.length !== 1 || match?.[1] === undefined || match[2] === undefined) return;
  const count = wholeTokenCount(match[2].toUpperCase());
  if (count === undefined) return;
  const lower = [">", ">=", "=>", "≥"].includes(match[1]);
  const inclusive = ["<=", "=<", "≤", ">=", "=>", "≥"].includes(match[1]);
  const boundary = lower ? count + (inclusive ? 0 : 1) : count - (inclusive ? 0 : 1);
  if (!Number.isSafeInteger(boundary) || boundary < 0) return;
  const marker = header.match(/\*+\s*$/)?.[0]?.trim();
  const ownedNotes =
    marker === undefined
      ? notes.filter((note) => /query input context|long context rates/i.test(note))
      : notes.filter((note) => note.match(/^\*+/)?.[0] === marker);
  if (marker !== undefined && ownedNotes.length === 0) return;
  let agreedBoundary = boundary;
  let disputed: ContextDispute | undefined;
  for (const note of ownedNotes) {
    const rule = note.match(
      /^(\*+)\s*If a query input context is longer than( or equal to)? ([^\s]+) tokens, all tokens \(input and output\) are charged at long context rates\.?$/i,
    );
    const noteCount = rule?.[3] === undefined ? undefined : wholeTokenCount(rule[3].toUpperCase());
    if (marker === undefined && noteCount !== count) continue;
    if (rule === null || noteCount !== count) return;
    const longMin = noteCount + (rule[2] === undefined ? 1 : 0);
    const noteBoundary = lower ? longMin : longMin - 1;
    if (!Number.isSafeInteger(longMin) || Math.abs(boundary - noteBoundary) > 1) return;
    if (boundary !== noteBoundary) {
      disputed = { count, headerMatchesSkuPartition: boundary === (lower ? count + 1 : count) };
      agreedBoundary = lower
        ? Math.max(agreedBoundary, noteBoundary)
        : Math.min(agreedBoundary, noteBoundary);
    }
  }
  if (agreedBoundary < 0) return;
  return {
    conditions: lower
      ? { context_min_tokens: agreedBoundary }
      : { context_max_tokens: agreedBoundary },
    ...(disputed === undefined ? {} : { disputed }),
  };
}

function pricingValidity(label: string): SourcePriceFact["conditions"] {
  const match = label.match(
    /\b(through|beginning|starting)\s+([A-Z][a-z]+ \d{1,2}(?:st|nd|rd|th)?, \d{4})/i,
  );
  const date =
    match?.[2] === undefined ? undefined : modelDate(match[2].replace(/(\d)(?:st|nd|rd|th)/, "$1"));
  return {
    ...(/\b(?:beginning|starting)\b/i.test(match?.[1] ?? "") && date !== undefined
      ? { effective_from: date }
      : {}),
    ...(/\bthrough\b/i.test(match?.[1] ?? "") && date !== undefined
      ? { effective_until: date }
      : {}),
    ...(/promotional/i.test(label) ? { promotion: true } : {}),
  };
}

function modelQuoteIssue(label: string, notes: readonly string[]): PriceQuoteIssue | undefined {
  const markers = unique([...label.matchAll(/\*+/g)].map(([marker]) => marker));
  if (markers.length === 0) return;
  if (markers.length !== 1) return "model";
  const owned = notes.filter((note) => note.match(/^\*+/)?.[0] === markers[0]);
  if (owned.length !== 1) return "model";
  const credit = owned[0]?.match(
    /^\* Promotional pricing provided through (\d+(?:\.\d+)?)% credits back on net spend on (?:select models|the same model) within a given period\.(?: Promotional pricing does not apply to ([^.]+)\.)?$/i,
  );
  if (credit?.[1] === undefined || Number(credit[1]) <= 0 || Number(credit[1]) > 100)
    return "model";
  if (credit[2] !== undefined && priceName(credit[2]) === priceName(label)) return "model";
  return "account_credit";
}

function validPriceDate(value: string | undefined) {
  const date = value === undefined ? undefined : modelDate(value);
  if (date === undefined) return;
  const parsed = new Date(`${date}T00:00:00.000Z`);
  if (Number.isFinite(parsed.getTime()) && parsed.toISOString().slice(0, 10) === date)
    return parsed;
}

function postPreviewValidity(
  label: string,
  notes: readonly string[],
): SourcePriceFact["conditions"] | undefined {
  const markers = unique([...label.matchAll(/\*+/g)].map(([marker]) => marker));
  if (markers.length !== 1) return;
  const owned = notes.filter((note) => note.match(/^\*+/)?.[0] === markers[0]);
  if (owned.length !== 1) return;
  const value = owned[0]?.match(
    /^\*+ Available at no charge until ([A-Z][a-z]{2,8} \d{1,2}, \d{4})\.$/,
  )?.[1];
  const parsed = validPriceDate(value);
  if (!parsed) return;
  // "Until" does not establish the cutover day's inclusivity. Admit the listed paid tariff
  // only from the following calendar date, preserving date precision and leaving that day open.
  parsed.setUTCDate(parsed.getUTCDate() + 1);
  return { effective_from: parsed.toISOString().slice(0, 10) };
}

function modelPriceQuotes(
  models: Map<string, Evidence>,
  label: string,
  context: PricingTableContext,
  reconcile?: Reconcile,
): ModelPriceQuote[] {
  const labels = label.split(/,\s*(?=Gemini\b)/i);
  return labels.flatMap((label) => {
    if (label.trim() === "") return [];
    const claudeFamilyLabel =
      /^Anthropic[’']s Claude models$/i.test(context.section ?? "") &&
      /^(?:Fable|Haiku|Opus|Sonnet) \d+(?:\.\d+)?$/i.test(label.trim());
    const targets = claudeFamilyLabel
      ? priceTargets(models, `Claude ${label.trim()}`).filter((model) =>
          model.service_families?.includes("publishers/anthropic"),
        )
      : priceTargets(models, label);
    if (targets.length === 0)
      reconcile?.({
        disposition: "unbound",
        reason_code: "pricing_model_unbound",
        sample: label.trim().slice(0, 256),
      });
    const previewValidity = postPreviewValidity(label, context.notes);
    const conditions = { ...pricingValidity(label), ...previewValidity };
    const issue = previewValidity === undefined ? modelQuoteIssue(label, context.notes) : undefined;
    return targets.map((model) => ({
      model,
      label: label.trim(),
      conditions,
      issue,
    }));
  });
}

function excludedPricingTable(table: Selection, headers: string[]): boolean {
  const section = text(table.prevAll("h2,h3,h4").first().text());
  return (
    table.closest("blockquote,pre,code,template").length > 0 ||
    /^(?:Agents|CodeMender|Model Tuning|AlphaEvolve|Agent Platform Model Optimizer|Provisioned Throughput|Context Cache Storage)/i.test(
      section,
    ) ||
    headers.some((header) => /training|storage|GSU/i.test(header)) ||
    /\btraining\b/i.test(text(table.text()))
  );
}

function cacheStorageTables(
  models: Map<string, Evidence>,
  sourceId: string,
  $: LoadedDocument,
  tableContexts: PricingTableContexts,
  reconcile?: Reconcile,
): void {
  $(".devsite-article-body table").each((_index, tableElement) => {
    const table = $(tableElement);
    const context = tableContexts.get(tableElement) ?? pricingTableContext($, table);
    const headers = tableHeaders($, table);
    const dedicated = /^Context Cache Storage price for Explicit Caching$/i.test(
      context.section ?? "",
    );
    const featureIndex = headers.indexOf("Feature");
    if (!dedicated && featureIndex < 0) return;
    if (headers[0] !== "Model") return;
    table
      .find("tr")
      .slice(1)
      .each((_rowIndex, row) => {
        const cells = $(row).find("th,td");
        if (!dedicated && cellText(cells.eq(featureIndex)) !== "Context Cache Storage") return;
        const label = cellText(cells.eq(0));
        const quotes = modelPriceQuotes(models, label, context, reconcile).filter(({ model }) => {
          if (model.status !== "retired") return true;
          reconcile?.({
            disposition: "excluded",
            reason_code: "historical_retired_price",
            sample: model.model_id,
          });
          return false;
        });
        for (let index = 1; index < headers.length; index += 1) {
          const header = headers[index] ?? "";
          if (header === "Type" || header === "Feature") continue;
          const raw = cellText(cells.eq(index));
          if (raw === "" || /^(?:N\/?A|Not available)$/i.test(raw)) continue;
          const price = raw.match(/^\$(\d+(?:\.\d+)?)(?: \(\/M Tok\/hr\))?$/)?.[1];
          const tokenHour = dedicated && /^Price\s+Tok\/hr\s*(?:[<>=≤≥]|$)/i.test(header);
          const millionTokenHour = !dedicated && raw.endsWith("(/M Tok/hr)");
          const bounds = contextTokenBounds(header, context.notes);
          const scope = pricingScope("", context);
          for (const quote of quotes) {
            const conditions = { ...quote.conditions, ...bounds?.conditions, ...scope?.conditions };
            if ((!tokenHour && !millionTokenHour) || price === undefined) {
              quote.model.raw_price_facts.push({
                term_key: "cache_storage",
                impact: "base_price",
                reason: price === undefined ? "unknown_amount" : "unknown_unit",
                source_ref: sourceId,
                conditions,
                raw: {
                  label,
                  amount: raw,
                  denomination: "USD",
                  meter: "cache_storage",
                  unit: header,
                },
              });
              reconcile?.({
                disposition: "raw",
                reason_code: "unsupported_pricing_cell_preserved",
                repair_subject: [quote.model.model_id, "cache_storage", header, conditions],
                sample: `${label}; ${header}; ${raw}`.slice(0, 256),
              });
              continue;
            }
            addPriceQuote(
              quote.model,
              {
                ...publishedRate(
                  "cache_storage",
                  tokenHour ? scaleDecimal(price, 6) : price,
                  "million_tokens_per_hour",
                  sourceId,
                  `${header}; ${raw}`,
                  conditions,
                ),
                raw_price: price,
              },
              `${label}; ${header}; ${raw}`,
              scope === undefined ? "location" : bounds === undefined ? "context" : quote.issue,
              context,
              reconcile,
            );
          }
        }
      });
  });
}

function abbreviatedTokenTable(headers: string[], section: string): boolean {
  return (
    headers.join("|") === "Model|Type|Price /1M (USD)" &&
    /^(?:Deepseek's|MiniMax's|Moonshot's|Qwen's|GLM's|OpenAI's|Meta's Llama|Mistral AI[’']s) models$/i.test(
      section,
    )
  );
}

function cacheWriteStart(raw: string, notes: readonly string[]) {
  const marker = raw.match(/(\*+)$/)?.[1];
  if (!marker) return;
  const owned = notes.filter((note) => note.match(/^\*+/)?.[0] === marker);
  if (owned.length !== 1) return;
  const date = owned[0]?.match(
    /^\*+ Pricing for cache write effective ([A-Z][a-z]+ \d{1,2}, \d{4})\.?$/,
  )?.[1];
  return validPriceDate(date)?.toISOString().slice(0, 10);
}

function deferredEligibility(context: PricingTableContext, reconcile?: Reconcile) {
  const ids = new Set<string>();
  if (context.processingTier !== "batch / deferred") return ids;
  const notes = context.notes.filter((note) => note.startsWith("On Gemini 4, the Deferred tier"));
  const names =
    notes.length === 1 &&
    notes[0]?.match(
      /^On Gemini 4, the Deferred tier supports Global endpoints for Gemini 4 (.+?)\. Non-global endpoints /,
    )?.[1];
  if (names) {
    const items = names.split(/, (?:and )?/);
    if (items.every((name) => /^[A-Z][a-z]+(?: Cyber Permissive)?$/.test(name))) {
      for (const name of items) ids.add("gemini-4-" + name.toLowerCase().replaceAll(" ", "-"));
      return ids;
    }
  }
  reconcile?.({
    disposition: "unsupported",
    reason_code: "pricing_model_scope_unresolved",
    sample: "Batch / Deferred: missing or ambiguous Global model list",
  });
  return ids;
}

function tokenTables(
  models: Map<string, Evidence>,
  sourceId: string,
  $: LoadedDocument,
  tableContexts: PricingTableContexts,
  evidence: PricingEvidence,
  reconcile?: Reconcile,
): void {
  $(".devsite-article-body table").each((_index, tableElement) => {
    const table = $(tableElement);
    const headers = tableHeaders($, table);
    const value = text(table.text());
    const section = text(table.prevAll("h2,h3,h4").first().text());
    const abbreviatedTokenHeader = abbreviatedTokenTable(headers, section);
    const geminiTokenHeader =
      section === "Gemini 2.5" &&
      headers.join("|") ===
        "Model|Type|Token Price <= 200K tokens|Price > 200K tokens|Price <= 200K cached input tokens|Price > 200K cached input tokens";
    const omniTokenHeader =
      section === "Gemini Omni" && headers.join("|") === "Model|Type|Token Price /1M (USD)";
    if (
      excludedPricingTable(table, headers) ||
      (!abbreviatedTokenHeader &&
        !geminiTokenHeader &&
        !omniTokenHeader &&
        !headers.some((header) => /1M tokens|million tokens/i.test(header)) &&
        !/\b1M (?:input|output).*\btokens\b/i.test(value))
    )
      return;
    const modelIndex = headers.findIndex((header) =>
      /^(?:Open Source )?Model(?: name)?$/i.test(header),
    );
    const typeIndex = headers.findIndex((header) => /^Type$/i.test(header));
    const regionIndex = headers.findIndex((header) => /^Region$/i.test(header));
    const requestTypeIndex = headers.findIndex((header) => /^Request Type$/i.test(header));
    const tableContext = tableContexts.get(tableElement) ?? pricingTableContext($, table);
    const deferredModels = deferredEligibility(tableContext, reconcile);
    let current: ModelPriceQuote[] = [];
    let descriptor = "";
    table
      .find("tr")
      .slice(1)
      .each((_rowIndex, row) => {
        const cells = $(row).find("th,td");
        const featureIndex = headers.indexOf("Feature");
        if (featureIndex >= 0 && cellText(cells.eq(featureIndex)) === "Context Cache Storage")
          return;
        if (cells.length === 1) {
          const label = cellText(cells.eq(0));
          current = modelPriceQuotes(models, label, tableContext, reconcile);
          return;
        }
        const modelCell = column(cells, headers.length, modelIndex);
        const modelLabel = modelCell === undefined ? "" : cellText(modelCell);
        const direct = modelPriceQuotes(models, modelLabel, tableContext, reconcile);
        if (direct.length > 0) {
          current = direct;
          descriptor = "";
        } else if (modelLabel !== "") {
          current = [];
          descriptor = "";
        }
        if (current.length === 0) return;
        const offset = headers.length - cells.length;
        const rowDescriptor = text(column(cells, headers.length, typeIndex)?.text() ?? "");
        if (
          modelLabel === "" &&
          /^(?:Input|Output)$/i.test(rowDescriptor) &&
          /\b(?:Batch )?Cache (?:Hit|Write)\b/i.test(descriptor)
        ) {
          current = [];
          descriptor = "";
          reconcile?.({
            disposition: "unbound",
            reason_code: "pricing_model_unbound",
            sample: `${rowDescriptor}: ${cellText($(row))}`.slice(0, 256),
          });
          return;
        }
        if (rowDescriptor !== "") descriptor = rowDescriptor;
        const requestType = text(column(cells, headers.length, requestTypeIndex)?.text() ?? "");
        const scope = pricingScope(
          text(column(cells, headers.length, regionIndex)?.text() ?? ""),
          tableContext,
        );
        cells.each((cellIndex, cell) => {
          const logicalIndex = cellIndex + offset;
          if (
            logicalIndex === modelIndex ||
            logicalIndex === typeIndex ||
            logicalIndex === regionIndex ||
            logicalIndex === requestTypeIndex
          )
            return;
          const header = headers[logicalIndex] ?? "";
          const context = contextTokenBounds(header, tableContext.notes);
          const cache = /cache write$/i.test(header)
            ? "write"
            : /\bcached\b|cache read$/i.test(header)
              ? "read"
              : undefined;
          const raw = cellText($(cell));
          // Preserve the partner table's literal Type in the evidence below.
          const grokInput =
            descriptor === "Inputk" &&
            modelLabel === "Grok 4.6" &&
            direct.length === 1 &&
            direct[0]?.model.model_id === "grok-4.6";
          const unknownCache = !cache && /cache/i.test(header);
          const rateMeters = unknownCache ? [] : meters(grokInput ? "Input" : descriptor, cache);
          if (!rateMeters.length) {
            if (
              (unknownCache || (modelLabel && descriptor)) &&
              /1M tokens|million tokens/i.test(header) &&
              money(raw).length
            )
              reconcile?.({
                disposition: "unsupported",
                reason_code: "public_price_label_unsupported",
                repair_subject: [modelLabel || current[0]?.label || section, descriptor, header],
                sample:
                  `${modelLabel || current[0]?.label}: ${descriptor}: ${header}: ${raw}`.slice(
                    0,
                    256,
                  ),
              });
            return;
          }
          const alternative = raw.search(/\(\s*or\s*\$/i);
          const prices = /^(?:No charge|Free)$/i.test(raw)
            ? [{ price: "0" }]
            : money(alternative < 0 ? raw : raw.slice(0, alternative));
          const mixedBillingUnits =
            prices.some(({ unit }) => unit === "second") &&
            prices.some(({ unit }) => unit === undefined);
          if (prices.length === 0 && /^(?:N\/?A|Not available)$/i.test(raw))
            for (const { model: target } of current)
              for (const rateMeter of rateMeters)
                reconcile?.({
                  disposition: "explicit_non_numeric",
                  reason_code: "pricing_cell_not_available",
                  sample: `${target.model_id}: ${rateMeter}`,
                });
          const write = rateMeters.some((m) => m.startsWith("cache_write_")) && cache === "write";
          const start = write ? cacheWriteStart(raw, tableContext.notes) : undefined;
          const columnIssue = !scope
            ? "location"
            : !context
              ? "context"
              : write && !start
                ? "model"
                : undefined;
          for (const item of prices)
            for (const serviceTier of item.serviceTier === undefined
              ? tiers(
                  table,
                  header,
                  headers,
                  `${descriptor} ${requestType}`,
                  scope?.label,
                  tableContext.processingTier,
                )
              : [item.serviceTier])
              for (const { model: target, label, conditions: validity, issue } of current)
                for (const rateMeter of rateMeters) {
                  if (
                    serviceTier === "deferred" &&
                    tableContext.processingTier === "batch / deferred" &&
                    (scope?.conditions.deployment_scope !== "global" ||
                      !deferredModels.has(target.model_id))
                  )
                    continue;
                  const conditions = {
                    ...scope?.conditions,
                    ...context?.conditions,
                    service_tier: serviceTier,
                    ...(/\b5m\b/i.test(descriptor) ? { cache_ttl_seconds: 300 } : {}),
                    ...(/\b1h\b/i.test(descriptor) ? { cache_ttl_seconds: 3600 } : {}),
                    ...validity,
                    ...(start && (!validity.effective_from || start > validity.effective_from)
                      ? { effective_from: start }
                      : {}),
                  };
                  addPriceQuote(
                    target,
                    publishedRate(
                      rateMeter,
                      item.price,
                      item.unit ?? "million_tokens",
                      sourceId,
                      `${header}; ${descriptor}; ${raw}`,
                      {
                        ...(mixedBillingUnits
                          ? { billing_unit: item.unit === "second" ? "second" : "token" }
                          : {}),
                        ...conditions,
                        ...(item.scope === undefined ? {} : { deployment_scope: item.scope }),
                      },
                    ),
                    `${label}; ${raw}`,
                    columnIssue ?? issue,
                    tableContext,
                    reconcile,
                    context?.disputed,
                    evidence.skus,
                  );
                }
          if (alternative >= 0)
            for (const { model: target, label, conditions: validity } of current)
              for (const rateMeter of rateMeters)
                if (
                  !pageAlternativeVerified(
                    raw,
                    rateMeter,
                    evidence.pageTokenEquivalences.get(target.model_id),
                  )
                )
                  rawRate(
                    target,
                    sourceId,
                    `${label}; ${header}`,
                    raw,
                    {
                      ...scope?.conditions,
                      ...context?.conditions,
                      ...validity,
                    },
                    "base_price",
                    reconcile,
                  );
        });
      });
  });
}

function rawRate(
  model: ProviderModel,
  sourceId: string,
  label: string,
  fragment: string,
  conditions: SourcePriceFact["conditions"],
  impact: "base_price" | "informational" = "base_price",
  reconcile?: Reconcile,
): void {
  model.raw_price_facts.push({
    term_key: "unparsed_base_rate",
    impact,
    reason: impact === "base_price" ? "unknown_applicability" : "unsupported_structure",
    conditions,
    source_ref: sourceId,
    raw: { label, fragment },
  });
  reconcile?.({
    disposition: "raw",
    reason_code: impact === "base_price" ? "unparsed_base_rate" : "informational_price_note",
    sample: model.model_id,
  });
}

function groundingNote(
  model: ProviderModel,
  sourceId: string,
  termKey: string,
  label: string,
  fragment: string,
  conditions: SourcePriceFact["conditions"],
  reconcile?: Reconcile,
): void {
  model.raw_price_facts.push({
    term_key: termKey,
    impact: "informational",
    reason: "unsupported_structure",
    conditions,
    source_ref: sourceId,
    raw: { label, fragment },
  });
  reconcile?.({
    disposition: "raw",
    reason_code: "grounding_billing_note",
    sample: model.model_id,
  });
}

const labeledPricePattern =
  /(5m Batch Cache Write|1h Batch Cache Write|Batch Cache Write|Batch Cache Hit|Batch Input|Batch Output|5m Cache Write|1h Cache Write|Cache Write|Cache Hit|Input|Output):\s*\$(\d+(?:\.\d+)?)/gi;

function labeledCellKey(modelLabel: string, header: string): string {
  return `${priceName(modelLabel)}\0${text(header).toLowerCase()}`;
}

function labeledPrices(fragment: string): LabeledPrice[] {
  return [...fragment.matchAll(labeledPricePattern)].flatMap((match) => {
    const label = match[1];
    const price = match[2];
    return label === undefined || price === undefined || match.index === undefined
      ? []
      : [{ label, price, index: match.index }];
  });
}

function dominantLabeledSequences($: LoadedDocument): ReadonlyMap<string, readonly string[]> {
  const counts = new Map<string, Map<string, { count: number; labels: string[] }>>();
  $(".devsite-article-body table").each((_index, tableElement) => {
    const table = $(tableElement);
    const headers = tableHeaders($, table);
    if (headers[0] !== "Model" || headers.length > 3 || excludedPricingTable(table, headers))
      return;
    table
      .find("tr")
      .slice(1)
      .each((_rowIndex, row) => {
        const cells = $(row).find("th,td");
        const modelLabel = text(cells.eq(0).text());
        cells.slice(1).each((cellIndex, cell) => {
          const header = headers[cellIndex + 1] ?? "";
          const labels = labeledPrices(cellText($(cell))).map(({ label }) => label.toLowerCase());
          if (labels.length === 0) return;
          const key = labeledCellKey(modelLabel, header);
          const signature = labels.join("\0");
          const signatures = counts.get(key) ?? new Map();
          const current = signatures.get(signature);
          signatures.set(signature, { count: (current?.count ?? 0) + 1, labels });
          counts.set(key, signatures);
        });
      });
  });
  const result = new Map<string, readonly string[]>();
  for (const [key, signatures] of counts) {
    const ranked = [...signatures.values()].sort((left, right) => right.count - left.count);
    const best = ranked[0];
    if (best !== undefined && best.count >= 2 && best.count > (ranked[1]?.count ?? 0))
      result.set(key, best.labels);
  }
  return result;
}

function canonicalLabeledFragment(
  fragment: string,
  expected: readonly string[] | undefined,
): { fragment: string; ignoredSuffix?: string } {
  if (expected === undefined) return { fragment };
  const matches = labeledPrices(fragment);
  const labels = matches.map(({ label }) => label.toLowerCase());
  if (
    matches.length <= expected.length ||
    matches.length !== (fragment.match(/\$/g) ?? []).length ||
    !expected.every((label, index) => labels[index] === label) ||
    !labels.slice(expected.length).every((label) => expected.includes(label))
  )
    return { fragment };
  const splitAt = matches[expected.length]?.index;
  if (splitAt === undefined) return { fragment };
  return {
    fragment: text(fragment.slice(0, splitAt)),
    ignoredSuffix: text(fragment.slice(splitAt)),
  };
}

function exactPageAlternatives(fragment: string, equivalence: PageTokenEquivalence): boolean {
  const matches = [
    ...fragment.matchAll(
      /\b(Input|Output):\s*\$(\d+(?:\.\d+)?)\s*\/\s*million tokens\s*\(or\s*\$(\d+(?:\.\d+)?)\s*\/\s*page\)/gi,
    ),
  ];
  return (
    matches.length === 2 &&
    new Set(matches.map((match) => match[1]?.toLowerCase())).size === 2 &&
    matches.every((match) => {
      const label = match[1]?.toLowerCase();
      const tokenPrice = match[2];
      const pagePrice = match[3];
      if (label === undefined || tokenPrice === undefined || pagePrice === undefined) return false;
      const tokensPerPage =
        label === "input" ? equivalence.inputTokensPerPage : equivalence.outputTokensPerPage;
      const expected = scaleDecimal(multiplyDecimal(tokenPrice, String(tokensPerPage)), -6);
      return decimalsEqual(expected, pagePrice);
    })
  );
}

function verifiedDefaultCacheDuplicate(matches: LabeledPrice[]): boolean {
  const bare = matches.filter(({ label }) => /^Cache Write$/i.test(label));
  const fiveMinute = matches.filter(({ label }) => /^5m Cache Write$/i.test(label));
  const oneHour = matches.filter(({ label }) => /^1h Cache Write$/i.test(label));
  return (
    bare.length === 1 &&
    fiveMinute.length === 1 &&
    oneHour.length === 1 &&
    bare[0] !== undefined &&
    fiveMinute[0] !== undefined &&
    decimalsEqual(bare[0].price, fiveMinute[0].price)
  );
}

function labeledTables(
  models: Map<string, Evidence>,
  sourceId: string,
  $: LoadedDocument,
  tableContexts: PricingTableContexts,
  evidence: PricingEvidence,
  reconcile?: Reconcile,
): void {
  const dominantSequences = dominantLabeledSequences($);
  $(".devsite-article-body table").each((_index, tableElement) => {
    const table = $(tableElement);
    const headers = tableHeaders($, table);
    if (
      headers[0] !== "Model" ||
      headers.length > 3 ||
      excludedPricingTable(table, headers) ||
      !/(?:Input|Output|Cache (?:Write|Hit)):\s*\$/i.test(text(table.text()))
    )
      return;
    const heading = text(table.prevAll("h2,h3,h4").first().text());
    // These cells have an explicit token column and are already handled by tokenTables.
    if (abbreviatedTokenTable(headers, heading)) return;
    const tableContext = tableContexts.get(tableElement) ?? pricingTableContext($, table);
    const legacyLocation = /^(?:Global|US Multi-Region|EU Multi-Region|[a-z]+-[a-z]+\d)$/i.test(
      heading,
    )
      ? heading
      : "";
    const scope = pricingScope("", {
      ...tableContext,
      location: tableContext.location === "" ? legacyLocation : tableContext.location,
    });
    table
      .find("tr")
      .slice(1)
      .each((_rowIndex, row) => {
        const cells = $(row).find("th,td");
        const modelLabel = cellText(cells.eq(0));
        const targets = modelPriceQuotes(models, modelLabel, tableContext, reconcile);
        if (targets.length === 0) return;
        cells.slice(1).each((cellIndex, cell) => {
          const header = headers[cellIndex + 1] ?? "";
          const context = contextTokenBounds(header, tableContext.notes);
          const originalFragment = cellText($(cell));
          const canonical = canonicalLabeledFragment(
            originalFragment,
            dominantSequences.get(labeledCellKey(modelLabel, header)),
          );
          const fragment = canonical.fragment;
          const matches = labeledPrices(fragment);
          const counts = new Map<string, number>();
          for (const { label } of matches) {
            const key = label.toLowerCase();
            counts.set(key, (counts.get(key) ?? 0) + 1);
          }
          for (const { label: rateLabel, price } of matches) {
            if (
              (/^Cache Write$/i.test(rateLabel) && /\b(?:5m|1h) Cache Write:/i.test(fragment)) ||
              (counts.get(rateLabel.toLowerCase()) ?? 0) > 1
            )
              continue;
            const lower = rateLabel.toLowerCase();
            const rateMeter: SourcePriceFact["meter"] = lower.includes("cache write")
              ? "cache_write_text"
              : lower.includes("cache hit")
                ? "cache_read_text"
                : lower.includes("output")
                  ? "output_text"
                  : "input_text";
            for (const { model, conditions: validity, issue } of targets) {
              addPriceQuote(
                model,
                publishedRate(
                  rateMeter,
                  price,
                  "million_tokens",
                  sourceId,
                  `${header}; ${rateLabel}`,
                  {
                    ...scope?.conditions,
                    service_tier: lower.includes("batch") ? "batch" : undefined,
                    ...context?.conditions,
                    cache_ttl_seconds: lower.startsWith("5m")
                      ? 300
                      : lower.startsWith("1h")
                        ? 3600
                        : undefined,
                    ...validity,
                  },
                ),
                `${modelLabel}; ${fragment}`,
                scope === undefined ? "location" : context === undefined ? "context" : issue,
                tableContext,
                reconcile,
                context?.disputed,
                evidence.skus,
              );
            }
          }
          const cacheDuplicate =
            matches.some(({ label }) => /^Cache Write$/i.test(label)) &&
            /\b(?:5m|1h) Cache Write:/i.test(fragment);
          const incomplete =
            [...counts.values()].some((count) => count > 1) ||
            (cacheDuplicate && !verifiedDefaultCacheDuplicate(matches));
          const dollarCount = (fragment.match(/\$/g) ?? []).length;
          for (const { model, conditions: validity } of targets) {
            const conditions = { ...scope?.conditions, ...context?.conditions, ...validity };
            const pageTokenRelation = evidence.pageTokenEquivalences.get(model.model_id);
            const pageAlternativesVerified =
              pageTokenRelation !== undefined && exactPageAlternatives(fragment, pageTokenRelation);
            const accountedDollarCount = matches.length + (pageAlternativesVerified ? 2 : 0);
            if (incomplete || accountedDollarCount !== dollarCount)
              rawRate(
                model,
                sourceId,
                `${modelLabel}; ${header}`,
                fragment,
                conditions,
                "base_price",
                reconcile,
              );
            if (matches.length === 0 && /^(?:N\/?A|Not available)$/i.test(fragment))
              reconcile?.({
                disposition: "explicit_non_numeric",
                reason_code: "pricing_cell_not_available",
                sample: `${model.model_id}: ${header}`.slice(0, 256),
              });
            if (canonical.ignoredSuffix !== undefined)
              rawRate(
                model,
                sourceId,
                `${modelLabel}; ${header}; structurally rejected suffix`,
                canonical.ignoredSuffix,
                conditions,
                "informational",
                reconcile,
              );
          }
        });
      });
  });
}

function mediaPriceUnit(value: string): SourcePriceFact["unit"] | undefined {
  if (/per image|\/\s*(?:1\s+)?image/i.test(value)) return "image";
  if (/\bsong\b|per \d+ seconds?/i.test(value)) return "request";
  if (/(?:second|\/\s*sec\b)/i.test(value)) return "second";
  if (/frame/i.test(value)) return "frame";
  if (/1M tokens/i.test(value)) return "million_tokens";
  if (/1,000 input tokens/i.test(value)) return "thousand_tokens";
  if (/1,000 characters|1k characters/i.test(value)) return "thousand_characters";
}

function veoCountUnit(
  model: ProviderModel,
  section: string,
  operation: string,
  raw: string,
): "second" | undefined {
  // The public Cloud calculator defines generated seconds for these exact managed models.
  // Its generic count label does not establish that contract for other models or operations.
  if (
    section === "Veo" &&
    /^Video(?: \+ Audio)? generation$/.test(operation) &&
    /^\$\d+(?:\.\d+)? \/ 1 count$/.test(raw) &&
    model.service_families?.includes("publishers/google") === true &&
    ((model.model_id === "veo-3.1-generate-001" && model.name === "Veo 3.1") ||
      (model.model_id === "veo-3.1-fast-generate-001" && model.name === "Veo 3.1 Fast"))
  )
    return "second";
}

function mediaTables(
  models: Map<string, Evidence>,
  sourceId: string,
  $: LoadedDocument,
  tableContexts: PricingTableContexts,
  skus: PricingEvidence["skus"],
  reconcile?: Reconcile,
): void {
  $(".devsite-article-body table").each((_index, tableElement) => {
    const table = $(tableElement);
    const headers = tableHeaders($, table);
    const section = tableContexts.get(tableElement)?.section ?? "";
    if (
      !/^(?:Model|Open Source Model)$/.test(headers[0] ?? "") ||
      !/(Imagen|Veo|Lyria|Embedding)/i.test(section) ||
      (/Embedding/i.test(section) &&
        headers.some((header) => /1M tokens|million tokens/i.test(header))) ||
      embeddingCountRows($, table) !== undefined
    )
      return;
    let current: ProviderModel[] = [];
    let operation = "";
    table
      .find("tr")
      .slice(1)
      .each((_rowIndex, row) => {
        const cells = $(row).find("th,td");
        if (cells.length < 2) return;
        const label = text(cells.eq(0).text());
        const featureIndex = headers.findIndex((value) => /^Feature$/i.test(value));
        const regionIndex = headers.findIndex((value) => /^Region$/i.test(value));
        const resolutionIndex = headers.findIndex((value) => /^Output Resolution$/i.test(value));
        const fullRow = cells.length === headers.length;
        const feature = featureIndex >= 0 && fullRow ? text(cells.eq(featureIndex).text()) : "";
        const hinted = /30 second|clip/i.test(`${feature} ${text($(row).text())}`) ? "clip" : "";
        const rowOperation =
          feature ||
          (/generation|upscal|editing|caption|q&a|recontext|try-on/i.test(label) ? label : "");
        const targets = /Embeddings for Text\s*\(Excluding Gemini Embedding\)/i.test(label)
          ? [...models.values()]
              .map(({ model }) => model)
              .filter(
                (model) =>
                  model.tasks.includes("embeddings") &&
                  model.service_families?.includes("publishers/google") === true &&
                  !model.model_id.startsWith("gemini-embedding"),
              )
          : priceTargets(models, label, hinted);
        if (targets.length > 0) current = targets;
        else if (fullRow && label !== "") {
          current = [];
          reconcile?.({
            disposition: "unbound",
            reason_code: "pricing_model_unbound",
            sample: label.slice(0, 256),
          });
        }
        if (rowOperation !== "") operation = rowOperation;
        if (current.length === 0) return;
        const raw = cellText(cells.last());
        const rowText = text($(row).text());
        const imagenCount =
          section === "Imagen" &&
          fullRow &&
          /^Imagen [34](?: Fast| Ultra)?$/.test(label) &&
          headers.at(-1) === "Price / 1 count (USD)" &&
          /^\$\d+(?:\.\d+)?$/.test(raw) &&
          headers.at(-2) === "Output" &&
          text(cells.eq(-2).text()) === "Image";
        const outputSku = !imagenCount
          ? undefined
          : feature === "Image generation"
            ? skus.get(`${label} Generation (output)`)
            : feature === "Upscaling"
              ? skus.get(`${label} Upscale (Output)`)
              : undefined;
        const lyriaCount = section === "Lyria" && /^\$[\d.]+ \/ 1 count$/.test(raw);
        const explicitUnit: SourcePriceFact["unit"] | undefined = lyriaCount
          ? "thousand_items"
          : (mediaPriceUnit(raw) ??
            (/\/|\bper\b/i.test(raw) ? undefined : mediaPriceUnit(headers.at(-1) ?? "")));
        const rateMeter: SourcePriceFact["meter"] = /Imagen/i.test(section)
          ? "image_generation"
          : /Veo/i.test(section)
            ? "video_generation"
            : /Lyria/i.test(section)
              ? "output_audio"
              : "embedding";
        const resolutionText =
          resolutionIndex >= 0 && fullRow
            ? text(cells.eq(resolutionIndex).text())
            : text(cells.eq(-2).text());
        const resolutions = unique(
          [...resolutionText.matchAll(/\b(4k|1080p|720p)\b/gi)].flatMap((match) =>
            match[1] === undefined ? [] : [match[1].toLowerCase()],
          ),
        );
        for (const item of money(raw))
          for (const resolution of resolutions.length === 0 ? [undefined] : resolutions)
            for (const model of current) {
              const sku = model.service_families?.includes("publishers/google") && outputSku;
              const unit =
                explicitUnit ?? (sku ? "image" : veoCountUnit(model, section, operation, raw));
              const conditions: SourcePriceFact["conditions"] = {
                operation: operation || undefined,
                resolution,
                region:
                  regionIndex >= 0 && fullRow
                    ? text(cells.eq(regionIndex).text()) || undefined
                    : undefined,
                service_tier: item.serviceTier,
                audio: /video \+ audio/i.test(operation) || undefined,
                modality:
                  /input (text|image|video|audio)/i.exec(rowText)?.[1]?.toLowerCase() ??
                  (/Embeddings for Text/i.test(label) ? "text" : undefined),
              };
              if (unit === undefined) {
                model.raw_price_facts.push({
                  term_key: "unparsed_base_rate",
                  impact: "base_price",
                  reason: "unknown_unit",
                  conditions,
                  source_ref: sourceId,
                  raw: {
                    fragment: `${label}; ${headers.at(-1) ?? ""}; ${raw}`.slice(0, 4096),
                    amount: item.price,
                    denomination: "USD",
                    meter: rateMeter,
                    unit: /\/|\bper\b/i.test(raw) ? raw : `${headers.at(-1) ?? ""}; ${raw}`,
                  },
                });
                reconcile?.({
                  disposition: "raw",
                  reason_code: imagenCount
                    ? "public_price_label_unsupported"
                    : "pricing_unknown_unit",
                  ...(imagenCount && { repair_subject: [model.model_id, rateMeter, conditions] }),
                  sample: `${model.model_id}: ${rateMeter}: ${raw}`.slice(0, 256),
                });
                continue;
              }
              const rate = publishedRate(
                rateMeter,
                lyriaCount ? multiplyDecimal(item.price, "1000") : item.price,
                unit,
                sourceId,
                sku ? `${headers.at(-1)}; ${raw}` : raw,
                conditions,
              );
              if (sku) rate.source_locator = { kind: "provider_key", value: sku };
              addRate(model, rate, reconcile);
            }
      });
  });
}

function embeddingCountRows(
  $: LoadedDocument,
  table: Selection,
): NonNullable<Selection[0]>[] | undefined {
  if (
    tableHeaders($, table).join("|") !== "Model|Type|Region|Request Type|Price / 1,000 count (USD)"
  )
    return;
  const rows = table.find("tr").slice(1).toArray();
  if (rows.length !== 8) return;
  const labels = rows.map((row) => text($(row).find("td").eq(0).text()));
  if (
    labels.join("|") !== "Gemini Embedding||||Embeddings for Text (Excluding Gemini Embedding)|||"
  )
    return;
  return rows;
}

function embeddingCountTables(
  models: Map<string, Evidence>,
  sourceId: string,
  $: LoadedDocument,
  reconcile?: Reconcile,
): void {
  let parsed = false;
  $(".devsite-article-body table").each((_index, element) => {
    if (parsed) return;
    const table = $(element);
    const rows = embeddingCountRows($, table);
    if (rows === undefined) return;
    parsed = true;
    for (let index = 0; index < rows.length; index += 1) {
      const cells = $(rows[index]).find("td");
      if (cells.length !== 5) continue;
      const gemini = index < 4;
      const targets = [...models.values()]
        .map(({ model }) => model)
        .filter(
          (model) =>
            model.tasks.includes("embeddings") &&
            model.service_families?.includes("publishers/google") === true &&
            (gemini
              ? model.model_id === "gemini-embedding-001"
              : /^(?:text-embedding-|text-multilingual-embedding-)/.test(model.model_id)),
        );
      const type = text(cells.eq(1).text()) || (index % 4 < 2 ? "Input" : "Output");
      const region = text(cells.eq(2).text());
      const request = text(cells.eq(3).text());
      const amount = text(cells.eq(4).text());
      if (region !== (index % 2 === 0 ? "Global" : "")) continue;
      if (type !== (index % 4 < 2 ? "Input" : "Output")) continue;
      if (!/^(?:Online requests|Batch requests)$/.test(request)) continue;
      if (!/^(?:\$\d+(?:\.\d+)?|No charge)$/.test(amount)) continue;
      for (const model of targets)
        rawRate(
          model,
          sourceId,
          `${type}; ${request}; Price / 1,000 count (USD)`,
          amount,
          { service_tier: request === "Batch requests" ? "batch" : "standard" },
          "base_price",
          reconcile,
        );
    }
  });
}

function inlineUnitTables(
  models: Map<string, Evidence>,
  sourceId: string,
  $: LoadedDocument,
  reconcile?: Reconcile,
): void {
  $(".devsite-article-body table").each((_index, tableElement) => {
    const table = $(tableElement);
    const headers = tableHeaders($, table);
    if (headers.join("\0") !== "Model\0Type\0Price") return;
    let current: ProviderModel[] = [];
    table
      .find("tr")
      .slice(1)
      .each((_rowIndex, row) => {
        const cells = $(row).find("th,td");
        if (cells.length === 1) {
          current = priceTargets(models, text(cells.eq(0).text()));
          return;
        }
        if (current.length === 0) return;
        const descriptor = text(cells.eq(0).text());
        const rateMeters = meters(descriptor);
        if (rateMeters.length === 0) return;
        const raw = cellText(cells.last());
        const matches = [...raw.matchAll(/\$(\d+(?:\.\d+)?)/g)];
        const prices: { price: string; unit: SourcePriceFact["unit"] }[] = [];
        for (const [index, match] of matches.entries()) {
          const price = match[1];
          if (price === undefined) continue;
          const start = (match.index ?? 0) + match[0].length;
          const unitText = raw.slice(start, matches[index + 1]?.index ?? raw.length);
          const unit: SourcePriceFact["unit"] | undefined = /1M .*tokens/i.test(unitText)
            ? "million_tokens"
            : /second/i.test(unitText)
              ? "second"
              : undefined;
          if (unit === undefined) continue;
          prices.push({ price, unit });
        }
        const mixedBillingUnits =
          prices.some(({ unit }) => unit === "second") &&
          prices.some(({ unit }) => unit === "million_tokens");
        for (const model of current)
          for (const meter of rateMeters) {
            for (const { price, unit } of prices)
              addRate(
                model,
                publishedRate(
                  meter,
                  price,
                  unit,
                  sourceId,
                  raw,
                  mixedBillingUnits ? { billing_unit: unit === "second" ? "second" : "token" } : {},
                ),
                reconcile,
              );
          }
      });
  });
}

type GeminiPricingGeneration = "gemini-4" | "gemini-3" | "gemini-2.5" | "gemini-2.0";
type GroundingReferences = Readonly<
  Record<"search" | "maps" | "data", string> & {
    enterprise?: string;
  }
>;

function geminiPricingGeneration(
  $: LoadedDocument,
  table: Selection,
): GeminiPricingGeneration | undefined {
  const headings = table.prevAll("h2,h3");
  for (let index = 0; index < headings.length; index += 1) {
    const heading = text($(headings[index]).text());
    if (/^(?:Agents|CodeMender|Gemini Omni|AlphaEvolve)$/i.test(heading)) return undefined;
    if (/^Gemini 4$/i.test(heading)) return "gemini-4";
    if (/^Gemini 3$/i.test(heading)) return "gemini-3";
    if (/^Gemini 2\.5$/i.test(heading)) return "gemini-2.5";
    if (/^Gemini 2\.0$/i.test(heading)) return "gemini-2.0";
    if (/^Gemini\b/i.test(heading)) return undefined;
  }
  return undefined;
}

function groundingOperations(label: string): string[] {
  if (/Web Search and Image Search.*Web Grounding/i.test(label))
    return ["google_search", "google_image_search", "web_grounding_enterprise"];
  if (/Google Search.*Web Grounding/i.test(label))
    return ["google_search", "web_grounding_enterprise"];
  if (/Web Grounding/i.test(label)) return ["web_grounding_enterprise"];
  if (/Google Maps/i.test(label)) return ["google_maps"];
  if (/your data/i.test(label)) return ["grounding_with_your_data"];
  if (/Google Search/i.test(label)) return ["google_search"];
  return [];
}

function belongsToPricingGeneration(modelId: string, generation: GeminiPricingGeneration): boolean {
  if (generation === "gemini-2.5") return /^gemini-(?:live-)?2\.5(?:[.-])/.test(modelId);
  const pattern = new RegExp(`^${generation.replace(".", "\\.")}(?:[.-])`);
  return pattern.test(modelId);
}

function groundingReferenceTargets(
  models: Map<string, Evidence>,
  body: string,
  reference: string,
  reconcile?: Reconcile,
): ProviderModel[] {
  const $ = load(body);
  const heading = $("h2").filter(
    (_index, element) => text($(element).text()) === "Supported models",
  );
  if (heading.length !== 1) {
    reconcile?.({
      disposition: "unsupported",
      reason_code: "grounding_supported_model_reference_changed",
      sample: reference,
    });
    return [];
  }
  const labels = heading
    .first()
    .nextUntil("h2")
    .find("li")
    .map((_index, item) => text($(item).text()).replace(/\s+preview$/i, " Preview"))
    .get();
  if (labels.length === 0) {
    reconcile?.({
      disposition: "unsupported",
      reason_code: "grounding_supported_model_list_empty",
      sample: reference,
    });
    return [];
  }
  const targets = new Map<string, ProviderModel>();
  for (const label of labels) {
    const matches = priceTargets(models, label).filter(
      (model) =>
        model.status !== "retired" &&
        model.service_families?.includes("publishers/google") === true,
    );
    if (matches.length === 0) {
      reconcile?.({
        disposition: "unbound",
        reason_code: "grounding_supported_model_unbound",
        sample: `${reference}: ${label}`.slice(0, 256),
      });
      continue;
    }
    for (const model of matches) targets.set(model.model_id, model);
  }
  return [...targets.values()];
}

function googleGroundingTables(
  models: Map<string, Evidence>,
  sourceId: string,
  $: LoadedDocument,
  references: GroundingReferences,
  claims: VertexGroundingClaim[],
  reconcile?: Reconcile,
): void {
  const referenceTargets = {
    search: groundingReferenceTargets(models, references.search, "Google Search", reconcile),
    maps: groundingReferenceTargets(models, references.maps, "Google Maps", reconcile),
    data: groundingReferenceTargets(models, references.data, "customer data", reconcile),
    enterprise:
      references.enterprise === undefined
        ? []
        : groundingReferenceTargets(
            models,
            references.enterprise,
            "Web Grounding for Enterprise",
            reconcile,
          ),
  };
  $(".devsite-article-body table").each((_tableIndex, tableElement) => {
    const table = $(tableElement);
    const generation = geminiPricingGeneration($, table);
    if (generation === undefined) return;
    const headers = tableHeaders($, table);
    const usageColumn = headers.indexOf("Usage");
    table
      .find("tr")
      .slice(1)
      .each((_rowIndex, row) => {
        const cells = $(row).find("th,td");
        const label = text(cells.eq(0).text());
        const operations = groundingOperations(label);
        if (operations.length === 0) return;
        const fragment = cellText(usageColumn < 0 ? cells.last() : cells.eq(usageColumn));
        const rowText = cellText($(row));
        const match = rowText.match(
          /\$(\d+(?:\.\d+)?)\s+per\s+(?:1,?000|1000)\s+(?:Grounding |search )?(queries|grounded prompts|prompts|requests)/i,
        );
        const prices = [...rowText.matchAll(/\$(\d+(?:\.\d+)?)/g)]
          .flatMap((candidate) => (candidate[1] === undefined ? [] : [candidate[1]]))
          .filter((candidate) => !decimalsEqual(candidate, "0"));
        const price = match?.[1] ?? prices.at(-1);
        if (price === undefined) {
          reconcile?.({
            disposition: "explicit_non_numeric",
            reason_code: "grounding_price_not_numeric",
            sample: `${generation}: ${label}`.slice(0, 256),
          });
          return;
        }
        for (const operation of operations) {
          const targets = (
            operation === "google_maps"
              ? referenceTargets.maps
              : operation === "grounding_with_your_data"
                ? referenceTargets.data
                : operation === "web_grounding_enterprise"
                  ? referenceTargets.enterprise
                  : referenceTargets.search
          ).filter((model) => belongsToPricingGeneration(model.model_id, generation));
          if (targets.length === 0) {
            reconcile?.({
              disposition: "excluded",
              reason_code: "grounding_generation_outside_current_catalog",
              sample: `${generation}: ${operation}`,
            });
            continue;
          }
          for (const model of targets) {
            const conditions = { operation };
            if (match?.[2] === undefined) {
              model.raw_price_facts.push({
                term_key: "grounding_base_rate",
                impact: "base_price",
                reason: "unknown_unit",
                conditions,
                source_ref: sourceId,
                raw: { label, fragment: rowText },
              });
              reconcile?.({
                disposition: "raw",
                reason_code: "grounding_unit_unresolved",
                sample: model.model_id,
              });
            } else {
              addRate(
                model,
                publishedRate(
                  "tool_call",
                  price,
                  /^queries$/i.test(match[2]) ? "thousand_search_units" : "thousand_requests",
                  sourceId,
                  `${label}; ${fragment}`,
                  conditions,
                ),
                reconcile,
              );
            }
            if (/at no (?:additional )?charge|at no extra cost/i.test(fragment))
              claims.push({
                model_ref: model.uid,
                operation,
                label,
                fragment,
                rule: vertexGroundingAllowance(fragment, model.uid, operation),
              });
            if (
              /charged for each individual|only when a prompt successfully returns|Input tokens .* are not charged/i.test(
                fragment,
              )
            )
              groundingNote(
                model,
                sourceId,
                "grounding_billing_rule",
                label,
                fragment,
                conditions,
                reconcile,
              );
          }
        }
      });
  });
  const legacySuccessRule = text($(".devsite-article-body").text()).match(
    /Grounding with Google Search and Web Grounding for enterprise is billed only when a prompt successfully returns web results.*?Gemini model usage fees apply separately\./i,
  )?.[0];
  if (legacySuccessRule === undefined) return;
  for (const [operation, targets] of [
    ["google_search", referenceTargets.search],
    ["web_grounding_enterprise", referenceTargets.enterprise],
  ] as const)
    for (const model of targets.filter((candidate) =>
      belongsToPricingGeneration(candidate.model_id, "gemini-2.5"),
    ))
      groundingNote(
        model,
        sourceId,
        "grounding_billing_rule",
        "Legacy successful-grounding billing",
        legacySuccessRule,
        { operation },
        reconcile,
      );
}

function claudeWebSearchPricing(
  models: Map<string, Evidence>,
  sourceId: string,
  $: LoadedDocument,
  referenceBody: string,
  reconcile?: Reconcile,
): void {
  const rows = $(".devsite-article-body table")
    .filter((_index, table) => {
      const headers = tableHeaders($, $(table));
      return headers[0] === "Tool" && /^(?:Price|Price \(USD\))$/.test(headers[1] ?? "");
    })
    .find("tr")
    .slice(1)
    .filter((_index, row) => /^Web Search Request$/i.test(text($(row).find("th,td").eq(0).text())));
  if (rows.length !== 1) {
    reconcile?.({
      disposition: "unsupported",
      reason_code: "claude_web_search_pricing_table_changed",
      sample: "Web Search Request",
    });
    return;
  }
  const raw = cellText(rows.first().find("th,td").last());
  const price = raw.match(/\$(\d+(?:\.\d+)?)\s+per\s+1,?000\s+searches/i)?.[1];
  if (price === undefined) {
    reconcile?.({
      disposition: "unsupported",
      reason_code: "claude_web_search_price_changed",
      sample: raw.slice(0, 256),
    });
    return;
  }

  const reference = load(referenceBody);
  const supportedHeading = reference("h2").filter(
    (_index, heading) => text(reference(heading).text()) === "Supported models",
  );
  if (supportedHeading.length !== 1) {
    reconcile?.({
      disposition: "unsupported",
      reason_code: "claude_web_search_supported_model_reference_changed",
      sample: "Supported models",
    });
    return;
  }
  const labels = supportedHeading
    .first()
    .nextUntil("h2")
    .find("li")
    .map((_index, item) => text(reference(item).text()))
    .get();
  if (labels.length === 0) {
    reconcile?.({
      disposition: "unsupported",
      reason_code: "claude_web_search_supported_model_list_empty",
      sample: "Supported models",
    });
    return;
  }
  const targets = new Map<string, ProviderModel>();
  for (const label of labels) {
    const matches = priceTargets(models, label).filter(
      (model) => model.service_families?.includes("publishers/anthropic") === true,
    );
    if (matches.length === 0) {
      reconcile?.({
        disposition: "unbound",
        reason_code: "claude_web_search_model_unbound",
        sample: label,
      });
      continue;
    }
    for (const model of matches) targets.set(model.model_id, model);
  }
  for (const model of targets.values())
    addRate(
      model,
      publishedRate("tool_call", price, "thousand_search_units", sourceId, raw, {
        operation: "web_search",
      }),
      reconcile,
    );
}

function applyPricing(
  models: Map<string, Evidence>,
  sourceId: string,
  { $, tableContexts }: ReturnType<typeof pricingDocument>,
  evidence: PricingEvidence,
  groundingReferences: GroundingReferences | undefined,
  reconcile?: Reconcile,
): VertexGroundingClaim[] {
  const claims: VertexGroundingClaim[] = [];
  cacheStorageTables(models, sourceId, $, tableContexts, reconcile);
  tokenTables(models, sourceId, $, tableContexts, evidence, reconcile);
  labeledTables(models, sourceId, $, tableContexts, evidence, reconcile);
  mediaTables(models, sourceId, $, tableContexts, evidence.skus, reconcile);
  embeddingCountTables(models, sourceId, $, reconcile);
  inlineUnitTables(models, sourceId, $, reconcile);
  if (groundingReferences !== undefined)
    googleGroundingTables(models, sourceId, $, groundingReferences, claims, reconcile);
  else
    reconcile?.({
      disposition: "unsupported",
      reason_code: "grounding_references_missing",
      sample: sourceId,
    });
  for (const { model } of models.values()) {
    model.price_facts.sort((left, right) =>
      `${left.meter}\0${left.unit}\0${left.price}\0${JSON.stringify(left.conditions)}`.localeCompare(
        `${right.meter}\0${right.unit}\0${right.price}\0${JSON.stringify(right.conditions)}`,
      ),
    );
    model.raw_price_facts = [
      ...new Map(
        model.raw_price_facts.map((fact) => [sourceRawPricingFactKey(fact), fact]),
      ).values(),
    ].sort((left, right) =>
      sourceRawPricingFactKey(left).localeCompare(sourceRawPricingFactKey(right)),
    );
    if (model.price_facts.length > 0) model.pricing_state = "numeric";
  }
  return claims;
}

function applyOpenExamples(models: Map<string, Evidence>, documents: LinkedDocument[]): void {
  for (const document of documents) {
    const $ = load(document.body);
    $("pre").each((_index, element) => {
      const value = text($(element).text());
      if (!/\/endpoints\/openapi\/chat\/completions/.test(value)) return;
      for (const match of value.matchAll(
        /\bmodel["']?\s*(?::|=)\s*["']([a-z0-9-]+)\/([a-z0-9][a-z0-9._@-]*)["']/gi,
      )) {
        const publisher = match[1];
        const id = match[2];
        const model = id === undefined ? undefined : models.get(id)?.model;
        if (publisher === undefined || model === undefined) continue;
        model.service_families = unique([
          ...(model.service_families ?? []),
          `endpoints/openapi/${publisher}`,
        ]).sort();
        model.api_endpoints = [endpoints.open];
      }
    });
  }
}

export function parseVertexCatalog(input: Input): SourceParseResult {
  const extractor = input.source.extractor;
  if (extractor.kind !== "vertex-catalog")
    throw new Error("Wrong Agent Platform catalog extractor");
  const bundle = linkedBundleSchema.parse(JSON.parse(input.body));
  const endpointEvidence = reviewedEndpointReferences(input.source.id, bundle.documents);
  const models = new Map<string, Evidence>();
  parseIndexInventory(models, input, bundle.index.body, extractor.managedInventory === true);
  const configured = new Set(
    input.source.linkedDocuments?.documents?.map(({ url }) => new URL(url).href) ?? [],
  );
  let modelDocuments = 0;
  let managedLifecycleRead = false;
  for (const document of bundle.documents) {
    const url = new URL(document.url);
    const path = url.pathname;
    if (path.endsWith("/generative-ai/pricing")) continue;
    const $ = load(document.body);
    const hasModelCard = parseModelTables(models, input, path, $, endpointEvidence);
    if (hasModelCard && !configured.has(url.href)) modelDocuments += 1;
    if (/model-versions|\/deprecations\//.test(path)) {
      const observedDates = applyLifecycle(models, input, $);
      if (path.endsWith("/deprecations/partner-models"))
        applyPartnerRetirementNotices(models, input, $);
      if (path.endsWith("/deprecations/open-models")) managedLifecycleRead = observedDates;
    }
  }
  if (extractor.managedInventory && !managedLifecycleRead)
    throw new Error("Agent Platform managed open model lifecycle table is missing or unreadable");
  if (
    input.source.id === "vertex-open-models" &&
    endpointEvidence.has("/gemini-enterprise-agent-platform/models/maas/call-open-model-apis")
  )
    applyOpenExamples(models, bundle.documents);
  const embedding = bundle.documents.find(
    (document) =>
      new URL(document.url).pathname ===
      "/gemini-enterprise-agent-platform/models/embeddings/get-text-embeddings",
  );
  if (
    embedding !== undefined &&
    endpointEvidence.has("/gemini-enterprise-agent-platform/models/embeddings/get-text-embeddings")
  )
    applyEmbeddingReference(models, embedding.body);
  const values = [...models.values()]
    .map((item) => item.model)
    .sort((left, right) => left.model_id.localeCompare(right.model_id));
  assertItemCount(
    "Agent Platform model catalog",
    values.length,
    extractor.minModels,
    extractor.maxModels,
  );
  assertItemCount(
    "Agent Platform model-card documents",
    modelDocuments,
    extractor.minModelDocuments,
    extractor.maxModelDocuments,
  );
  const inference_prices = vertexInferencePrices(input, bundle, values);
  if (input.source.id === "vertex-partner-models") {
    // The publisher's Google-managed table can identify restricted and historical
    // request spellings, but cannot grant a regional route or a Google price.
    for (const { id, label } of managedClaudeRows(input, bundle)) {
      const [base] = id.split("@");
      if (!base || models.has(base)) continue;
      const match = /^(Claude [\w. ]+) \((limited availability|deprecated)\)$/.exec(label);
      if (!match?.[1] || !match[2]) continue;
      values.push({
        ...baseModel({
          providerId: input.provider.id,
          id,
          name: match[1],
          sourceId: input.source.id,
          observedAt: input.observedAt,
        }),
        scope: "regional_catalog",
        model_card: { access: match[2] },
        status: match[2] === "deprecated" ? "deprecated" : "unknown",
      });
    }
    values.sort((a, b) => a.model_id.localeCompare(b.model_id));
  }
  return { models: values, inference_prices };
}

export function parseVertexPricing(input: Input): SourceParseResult {
  if (input.source.extractor.kind !== "vertex-pricing")
    throw new Error("Wrong Agent Platform pricing extractor");
  if (input.catalogModels === undefined)
    throw new Error("Agent Platform pricing requires the collected catalog");
  const bundle = linkedBundleSchema.parse(JSON.parse(input.body));
  const models = new Map<string, Evidence>();
  for (const target of input.catalogModels) {
    const model = {
      ...baseModel({
        providerId: input.provider.id,
        id: target.model_id,
        ...(target.version === undefined ? {} : { version: target.version }),
        name: target.name,
        sourceId: input.source.id,
        observedAt: input.observedAt,
      }),
      aliases: [...target.aliases],
      tasks: [...target.tasks],
      status: target.status,
      service_families:
        target.service_families === undefined ? undefined : [...target.service_families],
    } satisfies ProviderModel;
    models.set(model.model_id, {
      model,
      names: new Set([model.name, model.model_id, ...model.aliases]),
    });
  }
  const document = (path: string): LinkedDocument | undefined =>
    bundle.documents.find((item) => new URL(item.url).pathname === path);
  const groundingSearch = document(
    "/gemini-enterprise-agent-platform/models/grounding/grounding-with-google-search",
  )?.body;
  const groundingMaps = document(
    "/gemini-enterprise-agent-platform/models/grounding/grounding-with-google-maps",
  )?.body;
  const groundingData = document(
    "/gemini-enterprise-agent-platform/models/grounding/grounding-with-vertex-ai-search",
  )?.body;
  const groundingEnterprise = document(
    "/gemini-enterprise-agent-platform/models/grounding/web-grounding-enterprise",
  )?.body;
  const groundingReferences =
    groundingSearch === undefined || groundingMaps === undefined || groundingData === undefined
      ? undefined
      : {
          search: groundingSearch,
          maps: groundingMaps,
          data: groundingData,
          ...(groundingEnterprise === undefined ? {} : { enterprise: groundingEnterprise }),
        };
  const evidence = pricingEvidence(bundle.documents);
  const partnerPrices = bundle.documents.filter(
    ({ url }) => url === "https://cloud.google.com/model-garden/partner-models/pricing",
  );
  const partnerPriceLink =
    load(bundle.index.body)(
      'a[href="/model-garden/partner-models/pricing"],a[href="https://cloud.google.com/model-garden/partner-models/pricing"]',
    ).length > 0;
  if (partnerPrices.length > 1 || (partnerPriceLink && partnerPrices.length !== 1))
    throw new Error("Agent Platform partner pricing companion is missing or duplicated");
  const claudeSearch = document(
    "/gemini-enterprise-agent-platform/models/partner-models/claude/web-search",
  )?.body;
  const claudeSearchOwner = partnerPrices[0] ?? bundle.index;
  const claims = [bundle.index, ...partnerPrices].flatMap((page) => {
    const pricing = pricingDocument(page.body);
    if (page === claudeSearchOwner) {
      if (claudeSearch === undefined)
        input.onPricingReconciliation?.({
          disposition: "unsupported",
          reason_code: "claude_web_search_reference_missing",
          sample: input.source.id,
        });
      else
        claudeWebSearchPricing(
          models,
          input.source.id,
          pricing.$,
          claudeSearch,
          input.onPricingReconciliation,
        );
    }
    return applyPricing(
      models,
      input.source.id,
      pricing,
      evidence,
      groundingReferences,
      input.onPricingReconciliation,
    );
  });
  const values = [...models.values()].map(({ model }) => model);
  const commercial = vertexGroundingAllowances(
    extractVertexCommercialFacts(values, input.source.id),
    claims,
    input.source.id,
    input.onPricingReconciliation,
  );
  const pricingInputs = extractVertexPricingInputs(
    bundle.documents,
    input.source.id,
    input.onContractFinding,
    input.onPricingReconciliation,
  );
  return {
    models: values
      .filter((model) => model.price_facts.length + model.raw_price_facts.length > 0)
      .map((model) => ({ ...model, aliases: [] }))
      .sort((left, right) => left.uid.localeCompare(right.uid)),
    commercial_facts: commercial.facts,
    vocabulary: commercial.vocabulary,
    pricing_inputs: pricingInputs,
    inference_prices: vertexInferencePrices(
      input,
      bundle,
      values.filter((model) => model.service_families?.includes("publishers/anthropic")),
    ),
  };
}

export function parseVertexApi(input: Input): ProviderModel[] {
  const bundle = apiBundleSchema.parse(JSON.parse(input.body));
  const models = new Map<string, ProviderModel>();
  for (const publisher of bundle.publishers) {
    const items = recognizeItems({
      label: "Agent Platform Model Garden model",
      items: publisher.models,
      schema: apiItemSchema,
      modelId: (item) => {
        if (item === null || typeof item !== "object") return undefined;
        const name = Reflect.get(item, "name");
        return typeof name === "string"
          ? name.split("/models/")[1]?.replace(/@\d+$/u, "")
          : undefined;
      },
    });
    for (const item of items) {
      const resource = item.name.match(/^publishers\/([^/]+)\/models\/(.+)$/);
      const resourcePublisher = resource?.[1];
      const id = resource?.[2]?.replace(/@\d+$/, "");
      if (
        resourcePublisher !== publisher.publisher ||
        id === undefined ||
        !modelIdSchema.safeParse(id).success
      )
        throw new Error("Agent Platform Model Garden API returned an invalid resource name");
      const modelStatus = modelStateFromLabel(
        `${item.launchStage ?? ""} ${item.versionState ?? ""}`,
      );
      models.set(id, {
        ...baseModel({
          providerId: input.provider.id,
          id,
          name: id,
          sourceId: input.source.id,
          observedAt: input.observedAt,
        }),
        service_families: [`publishers/${resourcePublisher}`],
        ...modelStatus,
        scope: "runtime_observation",
      });
    }
  }
  if (models.size === 0) throw new Error("Agent Platform Model Garden API returned no models");
  return [...models.values()].sort((left, right) => left.model_id.localeCompare(right.model_id));
}
