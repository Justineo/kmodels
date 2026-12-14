import { load } from "cheerio";
import { z } from "zod";
import { linkedBundleSchema } from "./bundle.ts";
import {
  applyGeminiCapabilityDetails,
  type GeminiCapabilityPage,
} from "./gemini-capability-details.ts";
import { extractGeminiCommercialFacts } from "./gemini-commercial-source.ts";
import { geminiInferencePrices } from "./gemini-inference-pricing.ts";
import { applyGeminiLimitDetails } from "./gemini-limit-details.ts";
import {
  geminiGroundingAllowance,
  geminiGroundingAllowances,
  geminiGroundingOperation,
  geminiGroundingQuantity,
  type GeminiGroundingClaim,
} from "./gemini-grounding-allowances.ts";
import { modelIdSchema } from "./identity.ts";
import { modelStateFromLabel } from "./lifecycle.ts";
import { markdownProse, markdownSection } from "./markdown.ts";
import type { SourceParseInput as Input, SourceParseResult } from "./source-parse.ts";
import { baseModel } from "./model.ts";
import { classifyModelTasks, orderedTasks } from "./task.ts";
import { multiplyDecimal, publishedRate } from "./pricing.ts";
import type { PricingReconciliationItem } from "./pricing-reconciliation.ts";
import {
  sourceRawPricingFactKey,
  type ParsedProviderModel as ProviderModel,
  type SourcePriceFact,
  type SourcePricingInputFact,
} from "./pricing-source.ts";
import { assertItemCount, recognizeItems, contractExtensionEvidence } from "./source-contract.ts";
import { modalitySchema, type Modality, type ModelTask, unknownCapabilities } from "./schema.ts";

interface Card {
  name: string;
  description: string | undefined;
  status: ProviderModel["status"];
  releaseStage: ProviderModel["release_stage"];
}

type LoadedDocument = ReturnType<typeof load>;
type Selection = ReturnType<LoadedDocument>;
type ApiEndpoint = NonNullable<ProviderModel["api_endpoints"]>[number];
interface MethodFact {
  pathField?: "model" | "batch.model";
  path?: string;
  tasks?: ModelTask[];
  streaming?: true;
  batch?: true;
}

interface PageModel {
  model: ProviderModel;
  versionIds: string[];
}

interface PriceClause {
  descriptor: string;
  segment: string;
}

interface PriceCandidate extends PriceClause {
  price: string;
  unit: SourcePriceFact["unit"];
}

interface MapsGroundingBilling {
  unscopedRequest: boolean;
  monthlyQueries: string | undefined;
}

interface SearchGroundingBilling {
  monthlyQueries: string;
  overagePrice: string;
}

interface PriceCandidates {
  values: PriceCandidate[];
  raw: (PriceClause & { reason: "unknown_unit" | "unsupported_structure" })[];
}

interface PricingInputContract {
  key: string;
  required: ReadonlyArray<readonly [schema: string, property: string]>;
  requiredEnums?: ReadonlyArray<{
    schema: string;
    property: string;
    values: readonly string[];
  }>;
  channel: SourcePricingInputFact["channel"];
  locator: SourcePricingInputFact["locator"];
  reduction?: SourcePricingInputFact["reduction"];
  absent_value?: SourcePricingInputFact["absent_value"];
  availability: SourcePricingInputFact["availability"];
  supporting_document?: "batch-api" | "embeddings-api";
}

const months = new Map([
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
const modalityOrder = new Map(modalitySchema.options.map((modality, index) => [modality, index]));
const livePath =
  "wss://generativelanguage.googleapis.com/ws/google.ai.generativelanguage.v1beta.GenerativeService.BidiGenerateContent";
const methodFacts = new Map<string, MethodFact>([
  ["asyncBatchEmbedContent", { pathField: "batch.model", tasks: ["embeddings"], batch: true }],
  ["batchEmbedContents", { pathField: "model", tasks: ["embeddings"], batch: true }],
  ["batchGenerateContent", { pathField: "batch.model", tasks: ["text_generation"], batch: true }],
  ["countTokens", { pathField: "model" }],
  ["embedContent", { pathField: "model", tasks: ["embeddings"] }],
  ["generateContent", { pathField: "model", tasks: ["text_generation"] }],
  ["predict", { pathField: "model" }],
  ["predictLongRunning", { pathField: "model" }],
  ["streamGenerateContent", { pathField: "model", tasks: ["text_generation"], streaming: true }],
  ["generateMessage", { tasks: ["text_generation"] }],
  ["bidiGenerateContent", { path: livePath, tasks: ["speech_to_speech"], streaming: true }],
]);

const apiItemSchema = z.object({
  name: z.string().regex(/^models\/[a-z0-9][a-z0-9._:/-]*$/i),
  baseModelId: modelIdSchema.optional(),
  version: z.string().min(1),
  displayName: z.string().min(1).optional(),
  description: z.string().optional(),
  inputTokenLimit: z.number().int().nonnegative().optional(),
  outputTokenLimit: z.number().int().nonnegative().optional(),
  supportedGenerationMethods: z.array(z.string().min(1)).optional(),
  thinking: z.boolean().optional(),
  temperature: z.number().finite().optional(),
  maxTemperature: z.number().finite().optional(),
  topP: z.number().finite().optional(),
  topK: z.number().int().optional(),
});
const apiListSchema = z.object({
  models: z.array(z.unknown()).min(1).max(5_000),
  nextPageToken: z.string().min(1).optional(),
});
const discoverySchema = z.object({
  rootUrl: z.literal("https://generativelanguage.googleapis.com/"),
  version: z.literal("v1beta"),
  revision: z.string().regex(/^\d{8}$/),
  schemas: z.record(z.string(), z.unknown()),
});

function unique<T>(values: T[]): T[] {
  return [...new Set(values)];
}

function modalities(values: Modality[]): Modality[] {
  return unique(values).sort(
    (left, right) => (modalityOrder.get(left) ?? 0) - (modalityOrder.get(right) ?? 0),
  );
}

function text(value: string): string {
  return value.replace(/\s+/g, " ").trim();
}

function exactHeading($: LoadedDocument, selector: "h2" | "h3", label: string): Selection {
  return $(selector)
    .filter((_index, element) => text($(element).text()) === label)
    .first();
}

function modelDate(value: string): string | undefined {
  const day = value.match(/^([A-Z][a-z]+) (\d{1,2}), (\d{4})$/);
  const month = day?.[1] === undefined ? undefined : months.get(day[1]);
  if (month !== undefined && day?.[2] !== undefined && day[3] !== undefined)
    return `${day[3]}-${month}-${day[2].padStart(2, "0")}`;
  const partial = value.match(/^([A-Z][a-z]+) (\d{4})$/);
  const partialMonth = partial?.[1] === undefined ? undefined : months.get(partial[1]);
  return partialMonth === undefined || partial?.[2] === undefined
    ? undefined
    : `${partial[2]}-${partialMonth}`;
}

function media(value: string): Modality[] {
  const lower = value.toLowerCase();
  const values: Modality[] = [];
  if (/\btext embeddings?\b/.test(lower)) values.push("embedding");
  else if (/\btext\b/.test(lower)) values.push("text");
  if (/\bimages?\b/.test(lower)) values.push("image");
  if (/\baudio\b|\bmusic\b/.test(lower)) values.push("audio");
  if (/\bvideos?\b/.test(lower)) values.push("video");
  if (/\bpdfs?\b|\bdocuments?\b/.test(lower)) values.push("pdf");
  return modalities(values);
}

function property($: LoadedDocument, table: Selection, label: RegExp): Selection | undefined {
  let result: Selection | undefined;
  table.find("tr").each((_index, element) => {
    const cells = $(element).find("th,td");
    if (result === undefined && cells.length >= 2 && label.test(text(cells.eq(0).text())))
      result = cells.eq(1);
  });
  return result;
}

function supportedData(
  $: LoadedDocument,
  cell: Selection | undefined,
): ProviderModel["modalities"] {
  if (cell === undefined) return { input: [], output: [] };
  let input: Modality[] = [];
  let output: Modality[] = [];
  cell.find("section").each((_index, section) => {
    const selection = $(section);
    const value = text(selection.text());
    const heading = text(selection.find("b").first().text()).toLowerCase();
    if (heading.startsWith("input")) input = media(value);
    if (heading.startsWith("output")) output = media(value);
  });
  if (input.length + output.length === 0) {
    const value = text(cell.text());
    const parts = value.split(/\bOutput(?:s)?\b/i);
    input = media(parts[0]?.replace(/^Inputs?\s*/i, "") ?? "");
    output = media(parts[1] ?? "");
  }
  return { input, output };
}

function token(value: string, pattern: RegExp): number | undefined {
  const raw = value.match(pattern)?.[1];
  if (raw === undefined) return undefined;
  const result = Number(raw.replaceAll(",", ""));
  return Number.isSafeInteger(result) && result > 0 ? result : undefined;
}

function modelLimits(cell: Selection | undefined): ProviderModel["limits"] {
  if (cell === undefined) return {};
  const value = text(cell.text());
  const parts = value.split(
    /\b(Input token limit|Input context window|Context window(?: \(unified input and output token limit\))?|Output token limit|Audio duration limit|Session duration limit|Maximum session duration|Client inactivity timeout|Max output|Output dimension size|Output video|Recommended:)\s*/i,
  );
  const declarations = new Map<string, string[]>();
  for (let index = 1; index < parts.length; index += 2) {
    const label = parts[index]?.toLowerCase();
    if (label === undefined) continue;
    const values = declarations.get(label) ?? [];
    values.push((parts[index + 1] ?? "").trim());
    declarations.set(label, values);
  }
  const scalar = (...labels: string[]): number | undefined => {
    const values = labels.flatMap((label) => declarations.get(label) ?? []);
    const amounts = values.map((item) =>
      token(
        item,
        /^([\d,]+)(?: tokens?)?(?: \(Gemini API serving limit\)| \(compacted at ~[\d,]+(?:\.\d+)?[km]?\))?$/i,
      ),
    );
    const first = amounts[0];
    return first !== undefined && amounts.every((amount) => amount === first) ? first : undefined;
  };
  const input = scalar("input token limit", "input context window");
  const contextLabels = ["context window", "context window (unified input and output token limit)"];
  const context = contextLabels.some((label) => declarations.has(label))
    ? scalar(...contextLabels)
    : input;
  const output = scalar("output token limit");
  const range = value.match(/(?:Flexible,\s*)?supports:\s*([\d,]+)\s*-\s*([\d,]+)/i);
  const recommended = value.match(/Recommended:\s*([\d,\s]+)/i)?.[1];
  const exact = range === null ? token(value, /Output dimension size\s*([\d,]+)/i) : undefined;
  return {
    ...(context === undefined ? {} : { context_tokens: context }),
    ...(input === undefined ? {} : { max_input_tokens: input }),
    ...(output === undefined ? {} : { max_output_tokens: output }),
    ...(exact === undefined ? {} : { embedding_dimensions: [exact] }),
    ...(range?.[1] === undefined || range[2] === undefined
      ? {}
      : {
          embedding_dimension_range: {
            min: Number(range[1].replaceAll(",", "")),
            max: Number(range[2].replaceAll(",", "")),
          },
        }),
    ...(recommended === undefined
      ? {}
      : {
          recommended_embedding_dimensions: unique(
            [...recommended.matchAll(/[\d,]+/g)]
              .map((match) => Number(match[0].replaceAll(",", "")))
              .filter((item) => Number.isSafeInteger(item) && item > 0),
          ),
        }),
  };
}

function modelCapabilitySupport(
  $: LoadedDocument,
  ...cells: (Selection | undefined)[]
): Map<string, boolean | "unknown"> {
  const result = new Map<string, boolean | "unknown">();
  for (const cell of cells)
    cell?.find("section").each((_index, section) => {
      const selection = $(section);
      const owned = (selector: string): Selection =>
        selection
          .find(selector)
          .filter((_markerIndex, marker) => $(marker).closest("section").get(0) === section);
      const labelNode = owned("b").first();
      const label = text(labelNode.text()).toLowerCase();
      if (!label) return;
      // Older HTML can put an exact status directly after the bold label.
      const following = labelNode.get(0)?.nextSibling;
      const bare = following?.type === "text" ? text(following.data).toLowerCase() : "";
      const supported =
        owned(".gemini-api-supported,.gemini-api-experimental").length > 0 ||
        bare === "supported" ||
        bare === "experimental";
      const unsupported = owned(".gemini-api-not-supported").length > 0 || bare === "not supported";
      const value =
        owned(".gemini-api-unknown").length > 0 || supported === unsupported
          ? "unknown"
          : supported;
      const key = label === "context caching" ? "caching" : label;
      const current = result.get(key);
      result.set(key, current === undefined || current === value ? value : "unknown");
    });
  return result;
}

function modelCapabilities(
  values: ReadonlyMap<string, boolean | "unknown">,
): ProviderModel["capabilities"] {
  return {
    ...unknownCapabilities(),
    prompt_cache: values.get("caching") ?? "unknown",
    code_execution: values.get("code execution") ?? "unknown",
    computer_use: values.get("computer use") ?? "unknown",
    tool_call: values.get("function calling") ?? "unknown",
    structured_output: values.get("structured outputs") ?? "unknown",
    reasoning: values.get("thinking") ?? "unknown",
    batch: values.get("batch api") ?? "unknown",
    streaming: values.get("live api") === true ? true : "unknown",
  };
}

function pageOperations(
  title: string,
  codeLabel: string,
  modelModalities: ProviderModel["modalities"],
  capabilities: ProviderModel["capabilities"],
  capabilitySupport: ReadonlyMap<string, boolean | "unknown">,
): ModelTask[] {
  const values: ModelTask[] = [];
  const lower = title.toLowerCase();
  const agent = /agent code/i.test(codeLabel);
  const live = capabilitySupport.get("live api") === true || /\blive\b|realtime/i.test(lower);
  if (agent) values.push("text_generation");
  if (!agent && modelModalities.output.includes("embedding")) values.push("embeddings");
  if (!agent && modelModalities.output.includes("video")) values.push("video_generation");
  if (!agent && modelModalities.output.includes("image")) values.push("image_generation");
  if (!agent && modelModalities.output.includes("audio")) {
    if (/lyria|music/i.test(title)) values.push("audio_generation");
    else if (/translat/i.test(title)) values.push("translation");
    else if (/tts|text-to-speech/i.test(title)) values.push("speech_synthesis");
    else if (live) values.push("speech_to_speech");
  }
  if (
    !agent &&
    modelModalities.output.includes("text") &&
    !/tts|text-to-speech|lyria|music/i.test(lower)
  )
    values.push("text_generation");
  if (capabilitySupport.get("image generation") === true) values.push("image_generation");
  if (live && modelModalities.input.includes("audio") && modelModalities.output.includes("audio"))
    values.push("speech_to_speech");
  if (capabilities.computer_use === true) values.push("text_generation");
  return orderedTasks(values);
}

function cards(body: string): Map<string, Card> {
  const markdown = geminiStudioMarkdown(body);
  if (markdown !== undefined) {
    const result = new Map<string, Card>();
    for (const match of markdown.matchAll(/{% card ([^%]*)%}([\s\S]*?){% \/card %}/g)) {
      const attributes = match[1] ?? "";
      const name = attributes.match(/\btitle="([^"]+)"/)?.[1];
      const path = (match[2] ?? "").match(/\bhref="(\/docs\/models\/[a-z0-9.-]+)"/)?.[1];
      if (name === undefined || path === undefined) continue;
      const state = modelStateFromLabel(attributes.match(/\bbadge="([^"]+)"/)?.[1] ?? "");
      result.set(path, {
        name,
        description: attributes.match(/\bdescription="([^"]+)"/)?.[1],
        status: state.status,
        releaseStage: state.release_stage,
      });
    }
    return result;
  }
  const $ = load(body);
  const result = new Map<string, Card>();
  $(".devsite-article-body a.gemini-card-centered[href], .gemini-model-row a[href]").each(
    (_index, element) => {
      const anchor = $(element);
      const href = anchor.attr("href");
      if (href === undefined) return;
      const container = anchor.hasClass("gemini-card-centered")
        ? anchor
        : anchor.closest(".gemini-model-row");
      if (container.length === 0) return;
      const heading = container.find("h3").first().clone();
      heading.find(".model-status").remove();
      const name = text(heading.text());
      if (name === "") return;
      const description =
        text(container.find(".description-centered,.gemini-model-desc").first().text()) ||
        undefined;
      const stage =
        text(container.find(".status-subtext").first().text()) ||
        text(container.find(".model-status").first().text());
      const modelStatus = modelStateFromLabel(stage);
      const current = result.get(href);
      result.set(href, {
        name: current?.name ?? name,
        description: current?.description ?? description,
        status:
          current?.status === undefined || current.status === "unknown"
            ? modelStatus.status
            : current.status,
        releaseStage:
          current?.releaseStage === undefined || current.releaseStage === "unknown"
            ? modelStatus.release_stage
            : current.releaseStage,
      });
    },
  );
  return result;
}

function description($: LoadedDocument): string | undefined {
  let result: string | undefined;
  $(".devsite-article-body > p").each((_index, element) => {
    const value = text($(element).text());
    if (result === undefined && value !== "") result = value;
  });
  return result;
}

export function geminiStudioMarkdown(body: string): string | undefined {
  if (!body.includes("https://aistudio.google.com/llms.txt")) return;
  if (body.startsWith("> ## AI Agent Context")) return body;
  const fallback = load(body, { scriptingEnabled: false })("noscript > pre");
  const markdown = fallback.text();
  if (fallback.length === 1 && markdown.startsWith("> ## AI Agent Context")) return markdown;
}

function studioSection(markdown: string, heading: string, depth = 2): string | undefined {
  return markdownSection(
    markdown.replace(/^(#{2,3} .+?)[ \t]+\{(?:% id="[^"]+" %|#[\w-]+)\}[ \t]*$/gm, "$1"),
    depth,
    heading,
  );
}

function studioMarkup(body: string, changelog = false): string {
  const inline = (value: string) =>
    value
      .replace(/&/g, "&amp;")
      .replace(/</g, "&lt;")
      .replace(/>/g, "&gt;")
      .replace(/{% badge\b([^%]*)\/%}/g, (_match, attributes: string) => {
        const types = [...attributes.matchAll(/(?:^|\s)type="([^"]*)"/g)];
        const type = types.length === 1 ? types[0]?.[1] : undefined;
        if (type === "supported") return ' <span class="gemini-api-supported">Supported</span> ';
        if (type === "not-supported")
          return ' <span class="gemini-api-not-supported">Not supported</span> ';
        if (type === "experimental")
          return ' <span class="gemini-api-experimental">Experimental</span> ';
        return ' <span class="gemini-api-unknown"></span> ';
      })
      .replace(/{% section(?: [^%]*)? %}/g, "<section>")
      .replace(/{% \/section %}/g, "</section>")
      .replace(/{%[^%]*%}/g, " ")
      .replace(/\[([^\]]+)\]\([^\s)]+\)/g, "$1")
      .replace(/`([^`\n]+)`/g, "<code>$1</code>")
      .replace(/\*\*([^*\n]+)\*\*/g, "<b>$1</b>")
      .replace(/\\+[ \t]*\r?\n[ \t]*/g, "<br>")
      .replace(/ {2,}\n[ \t]*/g, "<br>");
  const renderTable = (rows: string[][], retired: boolean) => {
    const [headers, ...values] = rows;
    if (headers === undefined || headers.length < 2) return "";
    return `<table><thead><tr>${headers.map((cell) => `<th>${inline(cell)}</th>`).join("")}</tr></thead><tbody>${values
      .filter((row) => row.length === headers.length || row.length === 1)
      .map(
        (row) =>
          `<tr${retired ? ' class="row-gray"' : ""}>${row.map((cell) => `<td>${inline(cell)}</td>`).join("")}</tr>`,
      )
      .join("")}</tbody></table>`;
  };
  const title = body.match(/^# (.+)$/m)?.[1] ?? "";
  let retired = false;
  const parts = markdownProse(body).split(
    /(<table>[\s\S]*?<\/table>|{% table[^%]*%}[\s\S]*?{% \/table %}|(?:^\|[^\n]*\n)+|^#{2,3} [^\n]*)/m,
  );
  const rendered = parts.map((part) => {
    const heading = part.match(/^(#{2,3}) (.+)$/);
    if (heading?.[2] !== undefined) {
      const level = heading[1]?.length ?? 2;
      if (level === 2) retired = /^Deprecated (?:models|agents)\b/i.test(heading[2]);
      return `<h${level}>${inline(heading[2])}</h${level}>`;
    }
    if (part.startsWith("<table>")) {
      // The noscript export also embeds Markdown cells in plain HTML tables.
      // Decode only rows and cells, then escape their contents through the same renderer.
      const table = load(part);
      const rows = table("tr")
        .toArray()
        .map((row) =>
          table(row)
            .children("td, th")
            .toArray()
            .map((cell) =>
              table(cell)
                .text()
                .trim()
                .replace(
                  /^\[\*\*([^\n*]+)\*\*]\([^)]+\)\s*\n\s*(supported|not-supported|experimental)(?: \([^\n]*\))?[ \t]*$/gim,
                  (_text, label: string, status: string) =>
                    `{% section %}**${label}** {% badge type="${status.toLowerCase()}" /%}{% /section %}`,
                ),
            ),
        );
      return renderTable(rows, retired);
    }
    if (part.startsWith("{% table")) {
      const content = part.replace(/^{% table[^%]*%}|{% \/table %}$/g, "");
      return renderTable(
        content.split(/^\s{2}---\s*$/m).map((row) =>
          row
            .split(/^ {2}\* /m)
            .slice(1)
            .map((cell) => cell.trim()),
        ),
        retired,
      );
    }
    if (part.startsWith("|")) {
      const rows = part
        .trim()
        .split("\n")
        .map((line) => line.trim().split("|").slice(1, -1));
      if (rows[1]?.every((cell) => /^\s*:?-+:?\s*$/.test(cell)) === true)
        return renderTable(
          rows.filter((_row, index) => index !== 1),
          retired,
        );
    }
    return changelog
      ? `<ul>${part
          .split(/^\s*[-*] /m)
          .slice(1)
          .map((item) => `<li>${inline(item)}</li>`)
          .join("")}</ul>`
      : "";
  });
  const intro =
    body
      .split(/^# .+$/m)[1]
      ?.trim()
      .split(/\n\s*\n/)[0] ?? "";
  return `<h1 class="devsite-page-title">${inline(title)}</h1><div class="devsite-article-body"><p>${inline(intro)}</p>${rendered.join("")}</div>`;
}

function pageModels(input: Input, body: string, card: Card | undefined): PageModel[] {
  const markdown = geminiStudioMarkdown(body);
  const $ = load(markdown === undefined ? body : studioMarkup(markdown));
  const tables = $(".devsite-article-body table").filter(
    (_index, table) => property($, $(table), /(?:Model|Agent) code$/i) !== undefined,
  );
  if (tables.length === 0) throw new Error("Gemini model page omitted its labeled code");
  const pageTitle = text($("h1.devsite-page-title").first().text());
  return tables.toArray().flatMap((element): PageModel[] => {
    const table = $(element);
    const codeCell = property($, table, /(?:Model|Agent) code$/i);
    if (codeCell === undefined) return [];
    const codeLabel = text(codeCell.parent().find("th,td").first().text());
    const ids = unique(
      codeCell
        .find("code")
        .map((_index, code) => text($(code).text()))
        .get()
        .filter((id) => modelIdSchema.safeParse(id).success),
    );
    if (ids.length === 0) throw new Error("Gemini model page published no valid model code");
    const sectionTitle = text(table.closest("section").find("h2,h3").first().text());
    const title = sectionTitle || pageTitle;
    const modelModalities = supportedData($, property($, table, /Supported data types$/i));
    const limits = modelLimits(property($, table, /(?:Token|Streaming )?limits/i));
    const capabilityCell = property($, table, /Capabilities$/i);
    const capabilitySupport = modelCapabilitySupport(
      $,
      capabilityCell,
      property($, table, /Consumption options$/i),
    );
    const capabilities = modelCapabilities(capabilitySupport);
    const updated = modelDate(text(property($, table, /Latest update$/i)?.text() ?? ""));
    const versionIds = unique(
      property($, table, /Versions$/i)
        ?.find("code")
        .map((_index, code) => text($(code).text()))
        .get()
        .filter((id) => modelIdSchema.safeParse(id).success) ?? [],
    );
    return ids.map((id) => ({
      model: {
        ...baseModel({
          providerId: input.provider.id,
          id,
          name: tables.length === 1 ? (card?.name ?? title) : title,
          sourceId: input.source.id,
          observedAt: input.observedAt,
        }),
        description: card?.description ?? description($),
        tasks: pageOperations(title, codeLabel, modelModalities, capabilities, capabilitySupport),
        modalities: modelModalities,
        capabilities,
        limits,
        updated_date: updated,
        status: card?.status ?? "unknown",
        release_stage: card?.releaseStage ?? "unknown",
      },
      versionIds,
    }));
  });
}

function sectionOperations(section: string, id: string): ModelTask[] {
  const lower = section.toLowerCase();
  const fallback: ModelTask = lower.includes("embedding")
    ? "embeddings"
    : lower.includes("imagen")
      ? "image_generation"
      : lower.includes("veo")
        ? "video_generation"
        : lower.includes("live api")
          ? "speech_to_speech"
          : lower.includes("audio")
            ? "speech_synthesis"
            : lower.includes("lyria")
              ? "audio_generation"
              : "text_generation";
  const classified = classifyModelTasks({
    modelId: id,
    name: id,
    rawType: undefined,
    modalities: { input: [], output: [] },
    fallback,
  });
  return orderedTasks(fallback === "audio_generation" ? [fallback, ...classified] : classified);
}

function ensure(
  models: Map<string, ProviderModel>,
  input: Input,
  id: string,
  modelTasks: ModelTask[],
): ProviderModel {
  const current = models.get(id);
  if (current !== undefined) return current;
  const created = {
    ...baseModel({
      providerId: input.provider.id,
      id: modelIdSchema.parse(id),
      name: id,
      sourceId: input.source.id,
      observedAt: input.observedAt,
    }),
    tasks: modelTasks,
  } satisfies ProviderModel;
  models.set(id, created);
  return created;
}

function applyLifecycle(models: Map<string, ProviderModel>, input: Input, body: string): void {
  const markdown = geminiStudioMarkdown(body);
  const $ = load(markdown === undefined ? body : studioMarkup(markdown));
  $(".devsite-article-body h2").each((_index, heading) => {
    const section = text($(heading).text());
    const siblings = $(heading).nextUntil("h2");
    const tables = siblings.filter("table").add(siblings.find("table"));
    tables.each((_tableIndex, table) => {
      let preview = false;
      $(table)
        .find("tbody tr")
        .each((_rowIndex, row) => {
          const cells = $(row).find("td");
          if (cells.length === 1 && /preview models/i.test(text(cells.eq(0).text()))) {
            preview = true;
            return;
          }
          if (cells.length < 4) return;
          const id = text(cells.eq(0).find("code").first().text());
          if (!modelIdSchema.safeParse(id).success) return;
          const item = ensure(models, input, id, sectionOperations(section, id));
          const released = modelDate(text(cells.eq(1).text()));
          const shutdownText = text(cells.eq(2).text());
          const shutdown = modelDate(shutdownText);
          const retired = $(row).hasClass("row-gray");
          const replacements = unique(
            cells
              .eq(3)
              .find("code")
              .map((_replacementIndex, element) => text($(element).text()))
              .get()
              .filter((value) => modelIdSchema.safeParse(value).success && value !== id),
          );
          item.release_date = released ?? item.release_date;
          item.retired_at = shutdown ?? item.retired_at;
          item.replacement_model_ids = unique([...item.replacement_model_ids, ...replacements]);
          const redirected =
            replacements.length > 0 &&
            /automatically routes API requests to/i.test(text(cells.eq(3).text()));
          item.status = retired
            ? "retired"
            : shutdown !== undefined || redirected
              ? "deprecated"
              : "active";
          item.release_stage = preview ? "preview" : item.release_stage;
          item.tasks = orderedTasks([...item.tasks, ...sectionOperations(section, id)]);
        });
    });
  });
}

function scaledTokenCount(value: string): number | undefined {
  const match = value.match(/^([\d.]+)\s*([KM])?$/i);
  if (match?.[1] === undefined) return undefined;
  const scale = match[2]?.toLowerCase() === "m" ? 1_000_000 : match[2] ? 1_000 : 1;
  const result = Number(match[1]) * scale;
  return Number.isSafeInteger(result) && result > 0 ? result : undefined;
}

function applyGemma(
  models: Map<string, ProviderModel>,
  input: Input,
  apiBody: string,
  cardBody: string,
): void {
  const api = load(apiBody);
  const article = api(".devsite-article-body, article.md-content__inner");
  article.find(".headerlink").remove();
  const heading = article
    .find("h2")
    .filter((_index, element) => text(api(element).text()).toLowerCase() === "supported models")
    .first();
  const ids = unique(
    heading
      .nextUntil("h2")
      .find("ul code, table code")
      .map((_index, element) => text(api(element).text()))
      .get()
      .filter((id) => /^gemma-4-[a-z0-9-]+-it$/.test(id) && modelIdSchema.safeParse(id).success),
  );
  if (ids.length !== 2) throw new Error("Gemma-on-Gemini supported-model list changed");
  const card = load(cardBody);
  for (const id of ids) {
    const item = ensure(models, input, id, ["text_generation"]);
    const needle = id.includes("26b-a4b") ? /26B A4B/i : /31B/i;
    card(".devsite-article-body table, article.md-content__inner table").each(
      (_tableIndex, table) => {
        const headers = card(table).find("tr").first().find("th,td");
        let column = -1;
        headers.each((index, cell) => {
          if (needle.test(text(card(cell).text()))) column = index;
        });
        if (column < 1) return;
        card(table)
          .find("tr")
          .each((_rowIndex, row) => {
            const cells = card(row).find("th,td");
            const label = text(cells.eq(0).text());
            const value = text(cells.eq(column).text());
            if (label === "Context Length") {
              const context = scaledTokenCount(value.replace(/\s*tokens?$/i, ""));
              if (context !== undefined)
                item.limits = {
                  ...item.limits,
                  context_tokens: context,
                };
            }
            if (label === "Supported Modalities")
              item.modalities = { input: media(value), output: ["text"] };
          });
      },
    );
    item.capabilities.reasoning = true;
    item.capabilities.tool_call = true;
    item.status = "active";
  }
}

function segments(cell: Selection): string[] {
  const html = cell.html() ?? "";
  return html
    .split(/<br\s*\/?>/i)
    .map((part) => text(load(part).text()))
    .filter(Boolean);
}

function priceUnit(
  header: string,
  descriptor: string,
  row: string,
): SourcePriceFact["unit"] | undefined {
  const value = `${descriptor} ${row}`.toLowerCase();
  if (/tokens per hour/.test(value)) return "million_tokens_per_hour";
  if (/\/\s*min\b|per minute/.test(value)) return "minute";
  if (/per second/.test(value)) return "second";
  if (/per frame/.test(value)) return "frame";
  if (/per song\b/.test(value)) return "request";
  if (/per (?:\d+(?:\.\d+)?k(?:\/\d+(?:\.\d+)?k)* )?(?:resolution )?image\b/.test(value))
    return "image";
  if (/(?:1,000|1k) search queries/.test(value)) return "thousand_search_units";
  if (/(?:1,000|1k) grounded prompts/.test(value)) return "thousand_requests";
  if (/(?:1,000|1k) requests/.test(value)) return "thousand_requests";
  const lower = header.toLowerCase();
  if (lower.includes("per image")) return "image";
  if (lower.includes("per second")) return "second";
  if (lower.includes("per request")) return "request";
  if (lower.includes("1m tokens")) return "million_tokens";
  return undefined;
}

function applyGemmaFreePricing(
  models: Map<string, ProviderModel>,
  sourceId: string,
  $: LoadedDocument,
  markdown: string | undefined,
  onPricingReconciliation?: (item: PricingReconciliationItem) => void,
): string[] {
  const gemma = [...models.values()].filter((model) => /^gemma-4-.+-it$/.test(model.model_id));
  if (gemma.length === 0) return [];
  const table =
    markdown === undefined
      ? $(".models-section h2#gemma-4")
          .first()
          .closest(".models-section")
          .nextUntil(".models-section")
          .filter("table.pricing-table")
          .first()
      : $(
          studioMarkup(
            // The AI Studio section owns the price. Its outbound model-card link can move.
            studioSection(
              markdown.replace(/^## \[Gemma 4\]\(https:\/\/[^\s)]+\)/gm, "## Gemma 4"),
              "Gemma 4",
            ) ?? "",
          ),
        ).find("table");
  const rows = new Map<string, string[]>();
  table.find("tbody tr").each((_index, row) => {
    const cells = $(row)
      .find("td")
      .map((_cellIndex, cell) => text($(cell).text()))
      .get();
    if (cells[0] !== undefined) rows.set(cells[0], cells);
  });
  const required = [
    "Input price",
    "Output price",
    "Context caching price",
    "Context caching (storage)",
  ];
  if (
    table.length !== 1 ||
    required.some(
      (label) =>
        rows.get(label)?.[1] !== "Free of charge" || rows.get(label)?.[2] !== "Not available",
    )
  ) {
    onPricingReconciliation?.({
      disposition: "unbound",
      reason_code: "public_price_shape_unsupported",
      sample: "Gemma 4: free-tier price table",
    });
    return [];
  }

  for (const label of required) {
    onPricingReconciliation?.({
      disposition: "normalized",
      reason_code: "gemma_free_tier_rate",
      sample: label,
    });
    onPricingReconciliation?.({
      disposition: "explicit_non_numeric",
      reason_code: "gemma_paid_tier_unavailable",
      sample: label,
    });
  }

  for (const model of gemma) {
    const input = model.modalities.input.filter((modality) => modality !== "pdf");
    for (const modality of input) {
      const suffix = modality === "image" ? "image" : "text";
      model.price_facts.push(
        publishedRate(
          suffix === "image" ? "input_image" : "input_text",
          "0",
          "million_tokens",
          sourceId,
          "Gemma 4 Free Tier: Input price; Free of charge",
          { account_eligibility: "free_tier" },
        ),
        publishedRate(
          suffix === "image" ? "cache_read_image" : "cache_read_text",
          "0",
          "million_tokens",
          sourceId,
          "Gemma 4 Free Tier: Context caching price; Free of charge",
          { account_eligibility: "free_tier" },
        ),
      );
    }
    model.price_facts.push(
      publishedRate(
        "cache_storage",
        "0",
        "million_tokens_per_hour",
        sourceId,
        "Gemma 4 Free Tier: Context caching (storage); Free of charge",
        { account_eligibility: "free_tier" },
      ),
      publishedRate(
        "output_text",
        "0",
        "million_tokens",
        sourceId,
        "Gemma 4 Free Tier: Output price; Free of charge",
        { account_eligibility: "free_tier" },
      ),
    );
  }
  return gemma.map(({ model_id }) => model_id);
}

function explicitModalities(value: string): Modality[] {
  // A bundled output can be mentioned alongside its billable parent in the same cell.
  const billed = value.replace(/\b(?:audio|video|image|text)\s+included\b/gi, "");
  return media(billed).filter((modality) => modality !== "embedding" && modality !== "pdf");
}

function priceModalities(row: string, descriptor: string, fallback: Modality[]): Modality[] {
  const local = explicitModalities(descriptor);
  if (local.length > 0) return local;
  const rowModalities = explicitModalities(row);
  return rowModalities.length > 0 ? rowModalities : fallback.filter((value) => value !== "pdf");
}

function conditions(
  tier: string,
  accountEligibility: "free_tier" | "paid_tier",
  descriptor: string,
  row: string,
): SourcePriceFact["conditions"] {
  const result: SourcePriceFact["conditions"] = {
    account_eligibility: accountEligibility,
  };
  const grounding = geminiGroundingOperation(row);
  if (grounding !== undefined)
    result.operation = /Web and Image Search/i.test(row) ? "google_web_image_search" : grounding;
  const normalizedTier = tier.toLowerCase();
  if (normalizedTier === "contributor")
    result.account_eligibility = `${accountEligibility}_contributor`;
  else if (normalizedTier !== "") result.service_tier = normalizedTier;
  if (/prompts?\s*(?:<=|≤)\s*200k/i.test(descriptor)) result.context_max_tokens = 200_000;
  if (/prompts?\s*>\s*200k/i.test(descriptor)) result.context_min_tokens = 200_001;
  const resolution = descriptor.match(/\b(0\.5K|1K|2K|4K|720p|1080p)\b/i)?.[1];
  if (resolution !== undefined) result.resolution = resolution;
  if (/with audio/i.test(row)) result.audio = true;
  if (accountEligibility === "paid_tier") {
    const validity = descriptor.match(
      /\b(through|starting|beginning)\s+([A-Z][a-z]+ \d{1,2}, \d{4})/i,
    );
    const date = validity?.[2] === undefined ? undefined : modelDate(validity[2]);
    if (date !== undefined) {
      if (/^through$/i.test(validity?.[1] ?? "")) result.effective_until = date;
      else result.effective_from = date;
    }
  }
  return result;
}

function meterRates(
  model: ProviderModel,
  row: string,
  descriptor: string,
  unit: SourcePriceFact["unit"],
  baseConditions: SourcePriceFact["conditions"],
): { meter: SourcePriceFact["meter"]; conditions: SourcePriceFact["conditions"] }[] {
  const lower = row.toLowerCase();
  const grounding = geminiGroundingOperation(row);
  if (grounding !== undefined)
    return [
      {
        meter: "tool_call",
        conditions: {
          ...baseConditions,
          operation: baseConditions.operation ?? grounding,
        },
      },
    ];
  if (lower.includes("image price"))
    return [{ meter: "image_generation", conditions: baseConditions }];
  if (
    /video (?:generation|price)/.test(lower) ||
    (unit === "second" && model.tasks.includes("video_generation"))
  )
    return [{ meter: "video_generation", conditions: baseConditions }];
  if (
    lower.includes("lyria") ||
    lower.includes("song") ||
    (model.tasks.includes("audio_generation") && /per song/i.test(descriptor))
  )
    return [
      {
        meter: "output_audio",
        conditions: { ...baseConditions, operation: "music_generation" },
      },
    ];
  if (lower.includes("storage") || descriptor.toLowerCase().includes("storage price")) {
    const selected = priceModalities(row, descriptor, []);
    if (selected.length === 0) return [{ meter: "cache_storage", conditions: baseConditions }];
    return selected.map((modality) => ({
      meter: "cache_storage",
      conditions: { ...baseConditions, modality },
    }));
  }
  const embedding = model.tasks.includes("embeddings");
  const input = lower.includes("input price");
  const output = lower.includes("output price");
  const cache = lower.includes("context caching price");
  if (!input && !output && !cache && !embedding) return [];
  const selected = priceModalities(
    row,
    descriptor,
    input || cache ? model.modalities.input : model.modalities.output,
  );
  const selectedOrText: Modality[] = selected.length === 0 ? ["text"] : selected;
  const rates: { meter: SourcePriceFact["meter"]; conditions: SourcePriceFact["conditions"] }[] =
    [];
  for (const modality of selectedOrText) {
    if (embedding) {
      const meter =
        modality === "audio"
          ? "input_audio"
          : modality === "image"
            ? "input_image"
            : modality === "video"
              ? "input_video"
              : "input_text";
      rates.push({ meter, conditions: baseConditions });
      continue;
    }
    if (cache) {
      const meter =
        modality === "audio"
          ? "cache_read_audio"
          : modality === "image"
            ? "cache_read_image"
            : modality === "video"
              ? "cache_read_video"
              : "cache_read_text";
      rates.push({ meter, conditions: baseConditions });
      continue;
    }
    if (unit === "image" && output) {
      rates.push({ meter: "image_generation", conditions: baseConditions });
      continue;
    }
    const meter =
      modality === "audio"
        ? input
          ? "input_audio"
          : "output_audio"
        : modality === "image"
          ? input
            ? "input_image"
            : "output_image"
          : modality === "video"
            ? input
              ? "input_video"
              : "output_video"
            : input
              ? "input_text"
              : "output_text";
    rates.push({ meter, conditions: baseConditions });
  }
  return rates;
}

function targets(codes: string[], row: string): string[] {
  if (codes.length <= 1) return codes;
  const lower = row.toLowerCase();
  for (const variant of ["fast", "ultra", "lite", "clip", "pro"]) {
    if (!new RegExp(`\\b${variant}\\b`).test(lower)) continue;
    const matched = codes.filter(
      (code) => code.includes(`-${variant}-`) || code.includes(`-${variant}`),
    );
    if (matched.length === 1) return matched;
  }
  if (/\bstandard\b|\bdefault\b/.test(lower)) {
    const base = codes.filter(
      (code) => !["-fast-", "-ultra-", "-lite-", "-clip-"].some((part) => code.includes(part)),
    );
    if (base.length === 1) return base;
  }
  return codes;
}

function candidates(
  header: string,
  row: string,
  cell: Selection,
  searchPerQuery: boolean,
): PriceCandidates {
  const values: PriceCandidate[] = [];
  const raw: PriceCandidates["raw"] = [];
  const equivalences: PriceClause[] = [];
  for (const segment of segments(cell)) {
    const equivalenceStart = segment.search(/\bEquivalent to\s+\$/i);
    const priced = equivalenceStart < 0 ? segment : segment.slice(0, equivalenceStart);
    if (equivalenceStart >= 0)
      equivalences.push({ descriptor: segment.slice(equivalenceStart), segment });
    const matches = [...priced.matchAll(/\$(\d+(?:\.\d+)?)/g)];
    const prefixes = matches.map(
      (match) =>
        segment.slice(0, match.index).match(/(?:^|[.;]\s*)([A-Za-z][A-Za-z /()-]*:\s*)$/)?.[1] ??
        "",
    );
    const descriptors = matches.map((match, index) =>
      text(
        segment.slice(
          (match.index ?? 0) + match[0].length,
          (matches[index + 1]?.index ?? priced.length) - (prefixes[index + 1]?.length ?? 0),
        ),
      ),
    );
    for (const [index, match] of matches.entries()) {
      const price = match[1];
      if (price === undefined) throw new Error("Gemini pricing amount changed");
      const ownDescriptor = descriptors[index] ?? "";
      const nativeUnit = priceUnit(header, ownDescriptor, row);
      const alternateDescriptor = descriptors[index + 1] ?? "";
      // The owned token/minute "or" quote shares qualifiers, not its alternative denominator.
      const descriptor =
        nativeUnit === "million_tokens" &&
        /^or$/i.test(ownDescriptor) &&
        priceUnit(header, alternateDescriptor, row) === "minute" &&
        prefixes[index + 1] === ""
          ? `${ownDescriptor} ${alternateDescriptor}`
          : ownDescriptor;
      // Classify this amount locally; the complete segment remains source evidence.
      const clause = { descriptor, segment };
      if (prefixes[index] !== "") {
        raw.push({ ...clause, reason: "unsupported_structure" });
        continue;
      }
      const ambiguousSearchRequest =
        geminiGroundingOperation(row) === "google_search" &&
        nativeUnit === "thousand_requests" &&
        !/grounded prompts/i.test(descriptor);
      const unit = ambiguousSearchRequest
        ? searchPerQuery
          ? "thousand_search_units"
          : undefined
        : nativeUnit;
      if (unit === undefined) raw.push({ ...clause, reason: "unknown_unit" });
      else values.push({ price, ...clause, unit });
    }
  }
  if (!values.some(({ unit }) => unit === "million_tokens" || unit === "million_tokens_per_hour"))
    raw.push(...equivalences.map((clause) => ({ ...clause, reason: "unknown_unit" as const })));
  return { values, raw };
}

function selectedCandidates(header: string, values: PriceCandidate[]): PriceCandidate[] {
  const hasTokenPrice = values.some(
    ({ unit }) => unit === "million_tokens" || unit === "million_tokens_per_hour",
  );
  return hasTokenPrice && header.toLowerCase().includes("per 1m tokens")
    ? values.filter(({ unit }) => unit === "million_tokens" || unit === "million_tokens_per_hour")
    : values;
}

function pricingModel(models: Map<string, ProviderModel>, id: string): ProviderModel | undefined {
  const exact = models.get(id);
  if (exact !== undefined) return exact;
  const aliases = [...models.values()].filter((model) => model.aliases.includes(id));
  return aliases.length === 1 ? aliases[0] : undefined;
}

function preserveRawPricing(
  model: ProviderModel,
  sourceId: string,
  tier: string,
  row: string,
  accountEligibility: "free_tier" | "paid_tier",
  fragment: string,
  reason: "unknown_unit" | "unknown_meter" | "unsupported_structure",
  onPricingReconciliation?: (item: PricingReconciliationItem) => void,
  descriptor?: string,
): void {
  const key = row
    .normalize("NFKD")
    .toLowerCase()
    .replace(/[^a-z0-9]+/g, "_")
    .replace(/^_|_$/g, "")
    .slice(0, 80);
  model.raw_price_facts.push({
    term_key: `unparsed_${accountEligibility}:${key || "pricing_row"}`,
    impact: "base_price",
    reason,
    conditions: conditions(tier, accountEligibility, descriptor ?? "", row),
    source_ref: sourceId,
    raw: {
      label: row,
      fragment,
      ...(/storage|storage price/i.test(`${row} ${descriptor ?? fragment}`)
        ? { meter: "cache_storage" }
        : {}),
    },
  });
  onPricingReconciliation?.({
    disposition: "raw",
    reason_code: `pricing_${reason}`,
    sample: `${model.model_id}: ${row}`.slice(0, 256),
  });
}

function addRates(
  model: ProviderModel,
  sourceId: string,
  header: string,
  tier: string,
  row: string,
  accountEligibility: "free_tier" | "paid_tier",
  values: PriceCandidate[],
  onPricingReconciliation?: (item: PricingReconciliationItem) => void,
  mapsRequestBilling = false,
): void {
  for (const { price, descriptor, segment, unit } of values) {
    const rates = meterRates(
      model,
      row,
      descriptor,
      unit,
      conditions(tier, accountEligibility, descriptor, row),
    );
    if (rates.length === 0) {
      preserveRawPricing(
        model,
        sourceId,
        tier,
        row,
        accountEligibility,
        segment,
        "unknown_meter",
        onPricingReconciliation,
        descriptor,
      );
      continue;
    }
    for (const rate of rates) {
      const billedUnit =
        rate.meter === "tool_call" &&
        mapsRequestBilling &&
        rate.conditions.operation === "google_maps" &&
        unit === "thousand_search_units"
          ? "thousand_requests"
          : unit;
      const fact: SourcePriceFact = {
        ...publishedRate(
          rate.meter,
          price,
          billedUnit,
          sourceId,
          accountEligibility === "free_tier"
            ? `Free Tier; ${row}; Free of charge`
            : `${header}; ${row}; ${descriptor || segment}`,
          rate.conditions,
        ),
        source_locator: {
          kind: "fragment",
          value: accountEligibility === "free_tier" ? `Free Tier; ${row}; Free of charge` : segment,
        },
      };
      model.price_facts.push(
        billedUnit === unit
          ? fact
          : {
              ...fact,
              derived: true,
              derivation:
                "The owned Maps pricing companion establishes billed requests for this native allowance row",
            },
      );
    }
    onPricingReconciliation?.({
      disposition: "normalized",
      reason_code: "pricing_rate_bound",
      sample: model.model_id,
    });
  }
}

export function studioPriceMarkup(body: string): string {
  const $ = load('<div class="devsite-article-body"></div>');
  const article = $(".devsite-article-body");
  for (const section of markdownProse(body).split(/^## /m).slice(1)) {
    const header = section.split(/{% hr \/%}|{% (?:tabs|table)\b|<table>/)[0] ?? "";
    const ids = unique(
      [
        ...header.matchAll(
          /\[`([a-z0-9][a-z0-9.-]+)`\]\(\/docs\/models\/[a-z0-9.-]+(?:#[a-z0-9._-]+)?\)/g,
        ),
      ].flatMap((match) => match[1] ?? []),
    );
    if (ids.length === 0) continue;
    const group = $('<div class="models-section"><div class="heading-group"></div></div>');
    for (const id of ids) group.children().append($("<code></code>").text(id));
    article.append(group);
    // Normalize the flat export to the same tier blocks as the template.
    const scoped = section.replace(
      /^(Standard|Batch|Flex|Priority|Contributor)[ \t]*\r?\n\s*((?:>[^\n]*\n\s*)*<table>[\s\S]*?<\/table>)/gm,
      (_match, tier: string, table: string) =>
        `{% tab title="${tier}" %}${table.replace(/^> ?/gm, "")}{% /tab %}`,
    );
    const tabs = [...scoped.matchAll(/{% tab title="([^"]+)" %}([\s\S]*?){% \/tab %}/g)];
    const blocks = tabs.length
      ? tabs.map((tab) => [tab[1] ?? "", tab[2] ?? ""] as const)
      : [["", section] as const];
    const searchNote = section.match(
      /A customer-submitted request to Gemini may result in one or\s+more queries to Google Search\. You will be charged for each individual search\s+query performed\./,
    )?.[0];
    if (searchNote !== undefined) article.append($("<p></p>").text(text(searchNote)));
    for (const [tier, block] of blocks) {
      const parsed = load(studioMarkup(block));
      const tables = parsed("table").addClass("pricing-table");
      if (tables.length === 0) continue;
      const panel = $("<section></section>");
      if (tier !== "") panel.append($("<h3></h3>").text(tier));
      const contributor = block.match(
        /Contributor Tier is offered as a private preview on an\s+invite-only basis/,
      )?.[0];
      if (contributor !== undefined) panel.append($("<p></p>").text(text(contributor)));
      panel.append(parsed.html(tables));
      article.append(panel);
    }
  }
  return $.html();
}

function scheduledCacheWrites(
  models: Map<string, ProviderModel>,
  pricing: string | undefined,
  bundle: z.infer<typeof linkedBundleSchema>,
  input: Input,
) {
  if (!pricing?.includes("cache writes on all Gemini")) return;
  const guides = bundle.documents.filter(
    (d) => d.url === "https://aistudio.google.com/docs/caching",
  );
  const guide = guides.length === 1 && guides[0] ? geminiStudioMarkdown(guides[0].body) : undefined;
  const announcement =
    /Starting ([A-Z][a-z]+ \d{1,2}, \d{4}), cache writes on all Gemini 4 models cost ([1-9]\d?(?:\.\d{1,6})?)x your service tier's base input rate\b/g;
  const [notice, other] = [...markdownProse(pricing).matchAll(announcement)];
  const date = z.iso.date().safeParse(notice?.[1] && modelDate(notice[1])).data;
  const factor = notice?.[2];
  const prose = markdownProse(guide ?? "").replace(/^> ?/gm, "");
  const eligible = studioSection(prose, "Implicit caching");
  const update = studioSection(prose, "Upcoming Gemini 4 caching and pricing changes");
  const terms = notice?.[1] && studioSection(update ?? "", "What changes on " + notice[1], 3);
  const changes = studioSection(update ?? "", "What stays the same", 3);
  const counts = new Map<string, number>();
  for (const [, id] of (eligible ?? "").matchAll(
    /^\| Gemini 4 [^|\n]+ \(\x60(gemini-4-[\w.-]+)\x60\) \|/gm,
  )) {
    if (id) counts.set(id, (counts.get(id) ?? 0) + 1);
  }
  if (
    !date ||
    !factor ||
    !notice ||
    other ||
    !prose.includes(notice[0]) ||
    !counts.size ||
    !changes?.includes("Batch jobs are not part of this change") ||
    !changes.includes("no cache-write charges") ||
    !terms?.includes(
      `Tokens written to the cache are billed at ${factor}x your service tier's base input rate.`,
    )
  ) {
    input.onPricingReconciliation?.({
      disposition: "unsupported",
      reason_code: "cache_pricing_policy_drift",
      sample: "Gemini 4 cache writes",
    });
    return;
  }
  for (const [id, count] of counts) {
    const model = models.get(id);
    if (!model || count !== 1) continue;
    for (const tier of ["standard", "priority", "flex"]) {
      const bases = model.price_facts.filter(
        (f) =>
          f.meter === "input_text" &&
          f.currency === "USD" &&
          f.unit === "million_tokens" &&
          f.conditions.account_eligibility === "paid_tier" &&
          f.conditions.service_tier === tier &&
          Object.keys(f.conditions).length === 2,
      );
      const base = bases[0];
      if (
        !base ||
        bases.length !== 1 ||
        model.price_facts.some(
          (f) => f.meter === "cache_write_text" && f.conditions.service_tier === tier,
        )
      )
        continue;
      model.price_facts.push({
        ...publishedRate(
          "cache_write_text",
          multiplyDecimal(base.price, factor),
          "million_tokens",
          input.source.id,
          "Paid Tier USD per 1M written tokens",
          { ...base.conditions, effective_from: date },
        ),
        source_locator: { kind: "fragment", value: notice[0] },
        raw_price: base.price,
        raw_validity: notice[1],
        derived: true,
        derivation:
          "Cache writes only, replacing base input on written tokens at " +
          factor +
          "x the same tier. Batch excluded.",
      });
    }
  }
}

function applyPricing(
  models: Map<string, ProviderModel>,
  sourceId: string,
  body: string,
  markdown: string | undefined,
  onPricingReconciliation: Input["onPricingReconciliation"],
  mapsBilling: MapsGroundingBilling,
  searchBilling: SearchGroundingBilling | undefined,
): { claims: GeminiGroundingClaim[]; ids: Map<string, string> } {
  const $ = load(markdown === undefined ? body : studioPriceMarkup(markdown));
  const claims: GeminiGroundingClaim[] = [];
  const ids = new Map<string, string>();
  $(".devsite-article-body .models-section").each((_index, section) => {
    const codes = unique(
      $(section)
        .find(".heading-group code")
        .map((_codeIndex, element) => text($(element).text()))
        .get()
        .filter((id) => modelIdSchema.safeParse(id).success),
    );
    if (codes.length === 0) return;
    for (const id of codes) {
      const model = pricingModel(models, id);
      if (model !== undefined) ids.set(id, model.uid);
    }
    const siblings = $(section).nextUntil(".models-section");
    const searchPerQuery =
      /A customer-submitted request to Gemini may result in one or more queries to Google Search\. You will be charged for each individual search query performed\./.test(
        text(siblings.filter("p").add(siblings.find("p")).text()),
      );
    const tables = siblings.filter("table.pricing-table").add(siblings.find("table.pricing-table"));
    tables.each((_tableIndex, table) => {
      const headers = $(table)
        .find("thead tr")
        .first()
        .find("th")
        .map((_headerIndex, element) => text($(element).text()))
        .get();
      if (headers.join("|") === "|Model|Tools") return;
      const header = headers[2];
      const tier = text($(table).closest("section").children("h3").first().text());
      const tierScope = text($(table).closest("section").text());
      const contributor = tier.toLowerCase() === "contributor";
      const contributorRule =
        !contributor ||
        (tierScope.includes(
          "Contributor Tier is offered as a private preview on an invite-only basis",
        ) &&
          $(table)
            .find("tbody tr")
            .toArray()
            .some((row) => {
              const cells = $(row).find("td");
              return (
                text(cells.eq(0).text()) === "Used to improve our products" &&
                text(cells.eq(2).text()) === "Yes"
              );
            }));
      if (
        headers[1] !== "Free Tier" ||
        header === undefined ||
        !header.startsWith("Paid Tier") ||
        !contributorRule
      ) {
        $(table)
          .find("tbody tr")
          .each((_rowIndex, rowElement) => {
            const cells = $(rowElement).find("td");
            const row = text(cells.eq(0).text());
            if (row === "" || cells.length < 2) return;
            for (const id of targets(codes, row)) {
              const model = pricingModel(models, id);
              if (model === undefined) {
                onPricingReconciliation?.({
                  disposition: "unbound",
                  reason_code: "pricing_model_unbound",
                  sample: id,
                });
                continue;
              }
              const accounts =
                contributor && text(cells.eq(1).text()) === "Free of charge"
                  ? (["free_tier", "paid_tier"] as const)
                  : (["paid_tier"] as const);
              for (const account of accounts)
                preserveRawPricing(
                  model,
                  sourceId,
                  tier,
                  row,
                  account,
                  text($(rowElement).text()),
                  "unsupported_structure",
                  onPricingReconciliation,
                );
            }
          });
        return;
      }
      $(table)
        .find("tbody tr")
        .each((_rowIndex, rowElement) => {
          const cells = $(rowElement).find("td");
          if (cells.length < 3) return;
          const row = text(cells.eq(0).text());
          if (row === "Used to improve our products") {
            onPricingReconciliation?.({
              disposition: "excluded",
              reason_code: "non_price_commercial_row",
              sample: row,
            });
            return;
          }
          const paidCell = text(cells.eq(2).text());
          const monthlySearch = paidCell.match(
            /^([\d,]+) free search requests per month \(shared across all Gemini (?:3\.x models|3 and newer models)\), then \$([\d.]+) per 1,000 requests\b/i,
          );
          const sharedSearchQueries =
            searchBilling !== undefined &&
            geminiGroundingQuantity(monthlySearch?.[1]) === searchBilling.monthlyQueries &&
            monthlySearch?.[2] === searchBilling.overagePrice;
          const parsed = candidates(
            header,
            row,
            cells.eq(2),
            searchPerQuery || sharedSearchQueries,
          );
          const paid = selectedCandidates(header, parsed.values);
          const selectedModels = targets(codes, row).flatMap((id) => {
            const model = pricingModel(models, id);
            if (model !== undefined) return [model];
            onPricingReconciliation?.({
              disposition: "unbound",
              reason_code: "pricing_model_unbound",
              sample: id,
            });
            return [];
          });
          for (const model of selectedModels) {
            const allowanceText = text(cells.eq(2).text());
            const operation = geminiGroundingOperation(row);
            const allowanceRule =
              operation === undefined
                ? undefined
                : geminiGroundingAllowance(
                    allowanceText,
                    model.uid,
                    operation,
                    mapsBilling.monthlyQueries,
                  );
            const mapsRequestBilling =
              operation === "google_maps" &&
              mapsBilling.unscopedRequest &&
              allowanceRule?.unit === "request";
            if (operation !== undefined && /\b(?:free|RPD)\b/i.test(allowanceText))
              claims.push({
                model_ref: model.uid,
                operation,
                conditions: conditions(tier, "paid_tier", "", row),
                tier_label: tier,
                fragment: allowanceText,
                rule: allowanceRule,
              });
            for (const { segment, descriptor, reason } of parsed.raw)
              preserveRawPricing(
                model,
                sourceId,
                tier,
                row,
                "paid_tier",
                segment,
                reason,
                onPricingReconciliation,
                descriptor,
              );
            if (paid.length === 0 && parsed.raw.length === 0)
              onPricingReconciliation?.({
                disposition: "explicit_non_numeric",
                reason_code: "paid_tier_not_numeric",
                sample: `${model.model_id}: ${row}`.slice(0, 256),
              });
            addRates(
              model,
              sourceId,
              header,
              tier,
              row,
              "paid_tier",
              paid,
              onPricingReconciliation,
              mapsRequestBilling,
            );
            if (text(cells.eq(1).text()) !== "Free of charge") {
              onPricingReconciliation?.({
                disposition: "explicit_non_numeric",
                reason_code: "free_tier_not_numeric",
                sample: `${model.model_id}: ${row}`.slice(0, 256),
              });
              continue;
            }
            const free = paid.map((candidate) => ({ ...candidate, price: "0" }));
            if (free.length === 0) {
              const unit = priceUnit(header, "", row);
              if (unit === undefined) {
                preserveRawPricing(
                  model,
                  sourceId,
                  tier,
                  row,
                  "free_tier",
                  text(cells.eq(1).text()),
                  "unknown_unit",
                  onPricingReconciliation,
                );
                continue;
              }
              free.push({ price: "0", descriptor: "", segment: row, unit });
            }
            addRates(
              model,
              sourceId,
              header,
              tier,
              row,
              "free_tier",
              free,
              onPricingReconciliation,
              mapsRequestBilling,
            );
          }
        });
    });
  });
  for (const id of applyGemmaFreePricing(models, sourceId, $, markdown, onPricingReconciliation)) {
    const model = models.get(id);
    if (model !== undefined) ids.set(id, model.uid);
  }
  for (const item of models.values()) {
    item.price_facts = [
      ...new Map(
        item.price_facts.map((rate) => [
          `${rate.meter}\u0000${rate.price}\u0000${rate.unit}\u0000${JSON.stringify(rate.conditions)}`,
          rate,
        ]),
      ).values(),
    ].sort((left, right) =>
      `${left.meter}\u0000${left.unit}\u0000${left.price}\u0000${JSON.stringify(left.conditions)}`.localeCompare(
        `${right.meter}\u0000${right.unit}\u0000${right.price}\u0000${JSON.stringify(right.conditions)}`,
      ),
    );
    item.raw_price_facts = [
      ...new Map(
        item.raw_price_facts.map((fact) => [sourceRawPricingFactKey(fact), fact]),
      ).values(),
    ].sort((left, right) =>
      sourceRawPricingFactKey(left).localeCompare(sourceRawPricingFactKey(right)),
    );
    if (item.price_facts.length > 0) item.pricing_state = "numeric";
  }
  if (
    ![...models.values()].some(
      (model) => model.price_facts.length > 0 || model.raw_price_facts.length > 0,
    )
  )
    throw new Error("Gemini pricing produced no usable or raw facts");
  return { claims, ids };
}

function applyChangelog(models: Map<string, ProviderModel>, body: string): void {
  const markdown = geminiStudioMarkdown(body);
  const $ = load(markdown === undefined ? body : studioMarkup(markdown, true));
  const aliases = new Map<string, string>();
  $(".devsite-article-body h2").each((_index, heading) => {
    const released = modelDate(text($(heading).text()));
    if (released === undefined) return;
    $(heading)
      .nextUntil("h2")
      .find("li")
      .each((_itemIndex, element) => {
        const item = $(element);
        const value = text(item.text());
        const codes = unique(
          item
            .find("code")
            .map((_codeIndex, code) => text($(code).text()))
            .get()
            .filter((id) => modelIdSchema.safeParse(id).success),
        );
        if (/\b(?:Released|Launched|Introduced)\b/i.test(value))
          for (const id of codes) {
            const model = models.get(id);
            if (model !== undefined && model.release_date === undefined)
              model.release_date = released;
          }
        if (/switched to|model behind/i.test(value)) {
          const alias = codes.find((id) => id.endsWith("-latest"));
          const target = codes.find((id) => id !== alias && models.has(id));
          if (alias !== undefined && target !== undefined && !aliases.has(alias))
            aliases.set(alias, target);
        }
      });
  });
  for (const [alias, target] of aliases) {
    const item = models.get(target);
    if (item !== undefined && item.status !== "retired")
      item.aliases = unique([...item.aliases, alias]);
  }
}

function document(bundle: z.infer<typeof linkedBundleSchema>, pathname: string): string {
  const value = bundle.documents.find((item) => new URL(item.url).pathname === pathname)?.body;
  if (value === undefined) throw new Error(`Gemini bundle omitted ${pathname}`);
  return value;
}

function optionalDocument(
  bundle: z.infer<typeof linkedBundleSchema>,
  pathname: string,
): string | undefined {
  const matches = bundle.documents.filter((item) => new URL(item.url).pathname === pathname);
  if (matches.length > 1) throw new Error(`Gemini bundle duplicated ${pathname}`);
  return matches[0]?.body;
}

const geminiUsageModalities = ["TEXT", "IMAGE", "VIDEO", "AUDIO", "DOCUMENT"] as const;
const expectedInteractionPricingInputs = geminiUsageModalities.length * 3 + 4 + 2;
const videoPricingInputFields = ["durationSeconds", "resolution"] as const;

function pricingInputContracts(): PricingInputContract[] {
  const usage = [
    scalarUsage("prompt.total", "promptTokenCount"),
    scalarUsage("cache.total", "cachedContentTokenCount"),
    scalarUsage("candidates.total", "candidatesTokenCount"),
    scalarUsage("thoughts", "thoughtsTokenCount"),
    serviceTierUsage(),
    ...geminiUsageModalities.flatMap((modality) => [
      modalityUsage("prompt", "promptTokensDetails", modality),
      modalityUsage("cache", "cacheTokensDetails", modality),
      modalityUsage("candidates", "candidatesTokensDetails", modality),
    ]),
  ];
  const contracts: PricingInputContract[] = [
    ...usage.flatMap(responseAndBatchContracts),
    ...responseAndBatchContracts(generatedImages()),
    ...embeddingContracts(),
    ...generateGroundingContracts(),
  ];
  return contracts;
}

function scalarUsage(key: string, property: string): PricingInputContract {
  return {
    key: `generate.${key}`,
    required: [
      ["GenerateContentResponse", "usageMetadata"],
      ["UsageMetadata", property],
    ],
    channel: "response",
    locator: { kind: "json_pointer", value: `/usageMetadata/${property}` },
    availability: "terminal_only",
  };
}

function serviceTierUsage(): PricingInputContract {
  return {
    ...scalarUsage("service_tier", "serviceTier"),
    requiredEnums: [
      {
        schema: "UsageMetadata",
        property: "serviceTier",
        values: ["unspecified", "standard", "flex", "priority"],
      },
    ],
  };
}

function modalityUsage(
  category: "prompt" | "cache" | "candidates",
  property: string,
  modality: (typeof geminiUsageModalities)[number],
): PricingInputContract {
  return {
    key: `generate.${category}.${modality.toLowerCase()}`,
    required: [
      ["GenerateContentResponse", "usageMetadata"],
      ["UsageMetadata", property],
      ["ModalityTokenCount", "modality"],
      ["ModalityTokenCount", "tokenCount"],
    ],
    requiredEnums: [{ schema: "ModalityTokenCount", property: "modality", values: [modality] }],
    channel: "response",
    locator: {
      kind: "provider_field",
      value: `GenerateContentResponse.usageMetadata.${property}[modality=${modality}].tokenCount`,
    },
    absent_value: "zero",
    availability: "terminal_only",
  };
}

function generatedImages(): PricingInputContract {
  return {
    key: "generate.output.images",
    required: [
      ["GenerateContentResponse", "candidates"],
      ["Candidate", "content"],
      ["Content", "parts"],
      ["Part", "inlineData"],
      ["Blob", "mimeType"],
    ],
    channel: "response",
    locator: {
      kind: "provider_field",
      value: "GenerateContentResponse.candidates[*].content.parts[*].inlineData[mimeType=image/*]",
    },
    reduction: { kind: "array_length" },
    absent_value: "zero",
    availability: "success_only",
  };
}

function responseAndBatchContracts(contract: PricingInputContract): PricingInputContract[] {
  const suffix =
    contract.locator.kind === "json_pointer"
      ? contract.locator.value.slice(1).replaceAll("/", ".")
      : contract.locator.value.slice("GenerateContentResponse.".length);
  const result = (target: string, required: PricingInputContract["required"]) => ({
    ...contract,
    required: [...contract.required, ...required],
    channel: "result" as const,
    locator: { kind: "provider_field" as const, value: `${target}.${suffix}` },
    availability: "success_only" as const,
  });
  return [
    contract,
    { ...contract, channel: "stream_event", availability: "terminal_only" },
    result("GenerateContentBatch.output.inlinedResponses.inlinedResponses[*].response", [
      ["GenerateContentBatch", "output"],
      ["GenerateContentBatchOutput", "inlinedResponses"],
      ["InlinedResponses", "inlinedResponses"],
      ["InlinedResponse", "response"],
    ]),
    {
      ...result("GenerateContentBatch.output.responsesFile JSONL[*]", [
        ["GenerateContentBatch", "output"],
        ["GenerateContentBatchOutput", "responsesFile"],
      ]),
      supporting_document: "batch-api",
    },
  ];
}

function embeddingContracts(): PricingInputContract[] {
  const contracts = [
    embeddingUsage("total", "promptTokenCount"),
    ...geminiUsageModalities.map((modality) =>
      embeddingUsage(modality.toLowerCase(), "promptTokenDetails", modality),
    ),
  ];
  return contracts.flatMap((contract) => {
    const suffix =
      contract.locator.kind === "json_pointer"
        ? contract.locator.value.slice(1).replaceAll("/", ".")
        : contract.locator.value.slice("EmbedContentResponse.".length);
    const result = (target: string, required: PricingInputContract["required"]) => ({
      ...contract,
      required: [...contract.required, ...required],
      channel: "result" as const,
      locator: { kind: "provider_field" as const, value: `${target}.${suffix}` },
      availability: "success_only" as const,
    });
    return [
      contract,
      result("EmbedContentBatch.output.inlinedResponses.inlinedResponses[*].response", [
        ["EmbedContentBatch", "output"],
        ["EmbedContentBatchOutput", "inlinedResponses"],
        ["InlinedEmbedContentResponses", "inlinedResponses"],
        ["InlinedEmbedContentResponse", "response"],
      ]),
      {
        ...result("EmbedContentBatch.output.responsesFile JSONL[*]", [
          ["EmbedContentBatch", "output"],
          ["EmbedContentBatchOutput", "responsesFile"],
        ]),
        supporting_document: "embeddings-api" as const,
      },
    ];
  });
}

function embeddingUsage(
  key: string,
  property: "promptTokenCount" | "promptTokenDetails",
  modality?: (typeof geminiUsageModalities)[number],
): PricingInputContract {
  const filtered = modality === undefined ? "" : `[modality=${modality}].tokenCount`;
  return {
    key: `embedding.prompt.${key}`,
    required: [
      ["EmbedContentResponse", "usageMetadata"],
      ["EmbeddingUsageMetadata", property],
      ...(modality === undefined
        ? []
        : ([
            ["ModalityTokenCount", "modality"],
            ["ModalityTokenCount", "tokenCount"],
          ] as const)),
    ],
    ...(modality === undefined
      ? {}
      : {
          requiredEnums: [
            { schema: "ModalityTokenCount", property: "modality", values: [modality] },
          ],
        }),
    channel: "response",
    locator:
      modality === undefined
        ? { kind: "json_pointer", value: "/usageMetadata/promptTokenCount" }
        : {
            kind: "provider_field",
            value: `EmbedContentResponse.usageMetadata.${property}${filtered}`,
          },
    ...(modality === undefined ? {} : { absent_value: "zero" as const }),
    availability: "terminal_only",
  };
}

function generateGroundingContracts(): PricingInputContract[] {
  const base: Pick<PricingInputContract, "required" | "channel" | "availability"> = {
    required: [
      ["GenerateContentResponse", "candidates"],
      ["Candidate", "groundingMetadata"],
    ],
    channel: "response" as const,
    availability: "terminal_only" as const,
  };
  const contracts: PricingInputContract[] = [
    {
      ...base,
      key: "generate.grounding.google_search_queries",
      required: [...base.required, ["GroundingMetadata", "webSearchQueries"]],
      locator: {
        kind: "provider_field",
        value: "GenerateContentResponse.candidates[*].groundingMetadata.webSearchQueries[*]",
      },
      reduction: { kind: "count_unique_non_empty_strings" },
      absent_value: "zero",
    },
    {
      ...base,
      key: "generate.grounding.google_search_result",
      required: [
        ...base.required,
        ["GroundingMetadata", "groundingChunks"],
        ["GroundingChunk", "web"],
        ["Web", "uri"],
      ],
      locator: {
        kind: "provider_field",
        value: "GenerateContentResponse.candidates[*].groundingMetadata.groundingChunks[*].web.uri",
      },
      reduction: { kind: "presence" },
      absent_value: "zero",
    },
    {
      ...base,
      key: "generate.grounding.google_maps_result",
      required: [...base.required, ["GroundingMetadata", "googleMapsWidgetContextToken"]],
      locator: {
        kind: "provider_field",
        value:
          "GenerateContentResponse.candidates[*].groundingMetadata.googleMapsWidgetContextToken",
      },
      reduction: { kind: "presence" },
      absent_value: "zero",
    },
  ];
  return contracts.flatMap(responseAndBatchContracts);
}

function extractPricingInputs(
  bundle: z.infer<typeof linkedBundleSchema>,
  sourceId: string,
  onReconciliation: Input["onPricingReconciliation"],
): SourcePricingInputFact[] {
  const facts: SourcePricingInputFact[] = [];
  const discoveryBody = optionalDocument(bundle, "/$discovery/rest");
  if (discoveryBody !== undefined) {
    const discovery = parseDiscovery(discoveryBody);
    if (discovery.success) {
      const contracts = pricingInputContracts();
      const supportingDocuments = availableSupportingDocuments(bundle);
      const before = facts.length;
      for (const contract of contracts)
        if (
          discoveryContractAvailable(discovery.data.schemas, contract) &&
          (contract.supporting_document === undefined ||
            supportingDocuments.has(contract.supporting_document))
        )
          facts.push(sourcePricingInput(sourceId, contract));
      if (facts.length - before !== contracts.length)
        onReconciliation?.({
          disposition: "unbound",
          reason_code: "pricing_input_contract_partial",
          sample: `${contracts.length - (facts.length - before)} Discovery/supporting-document mappings unavailable`,
        });
    } else {
      onReconciliation?.({
        disposition: "unbound",
        reason_code: "pricing_input_contract_partial",
        sample: "Gemini Discovery schema unavailable",
      });
    }
  }
  const interactions = optionalDocument(bundle, "/api/interactions-api");
  if (interactions !== undefined) {
    const inputs = interactionPricingInputs(interactions, sourceId);
    facts.push(...inputs);
    if (inputs.length !== expectedInteractionPricingInputs)
      onReconciliation?.({
        disposition: "unbound",
        reason_code: "pricing_input_contract_partial",
        sample: `${expectedInteractionPricingInputs - inputs.length} Interactions mappings unavailable`,
      });
  }
  const video = optionalDocument(bundle, "/gemini-api/docs/veo");
  if (video !== undefined) {
    const inputs = videoPricingInputs(video, sourceId);
    facts.push(...inputs);
    if (inputs.length !== videoPricingInputFields.length)
      onReconciliation?.({
        disposition: "unbound",
        reason_code: "pricing_input_contract_partial",
        sample: `${videoPricingInputFields.length - inputs.length} video mappings unavailable`,
      });
  }
  onReconciliation?.({
    disposition: facts.length === 0 ? "unbound" : "normalized",
    reason_code:
      facts.length === 0 ? "pricing_input_contract_drift" : "pricing_input_contract_bound",
    sample: `${facts.length} Gemini pricing inputs`,
  });
  return facts.sort((left, right) => JSON.stringify(left).localeCompare(JSON.stringify(right)));
}

function parseDiscovery(body: string): ReturnType<typeof discoverySchema.safeParse> {
  try {
    return discoverySchema.safeParse(JSON.parse(body));
  } catch {
    return discoverySchema.safeParse(undefined);
  }
}

function discoveryContractAvailable(
  schemas: Record<string, unknown>,
  contract: PricingInputContract,
): boolean {
  if (
    !contract.required.every(([schema, property]) =>
      Object.hasOwn(discoveryProperties(schemas[schema]), property),
    )
  )
    return false;
  return (contract.requiredEnums ?? []).every(({ schema, property, values }) => {
    const field = discoveryProperties(schemas[schema])[property];
    const parsed = z.object({ enum: z.array(z.string()) }).safeParse(field);
    return parsed.success && values.every((value) => parsed.data.enum.includes(value));
  });
}

function discoveryProperties(value: unknown): Record<string, unknown> {
  const parsed = z.object({ properties: z.record(z.string(), z.unknown()) }).safeParse(value);
  return parsed.success ? parsed.data.properties : {};
}

function availableSupportingDocuments(
  bundle: z.infer<typeof linkedBundleSchema>,
): ReadonlySet<"batch-api" | "embeddings-api"> {
  const available = new Set<"batch-api" | "embeddings-api">();
  const inspect = (
    key: "batch-api" | "embeddings-api",
    pathname: string,
    response: "GenerateContentResponse" | "EmbedContentResponse",
  ): void => {
    const body = optionalDocument(bundle, pathname);
    if (body === undefined) return;
    const markdown = geminiStudioMarkdown(body);
    if (markdown !== undefined) {
      const section = studioSection(markdown, response.replace("Response", "Batch"), 3);
      const file =
        section === undefined
          ? undefined
          : /^\s*\*\*responsesFile\*\*: `string`\s*\n\s*(Output only\.[^\n]+)$/m.exec(
              markdownProse(section),
            )?.[1];
      if (
        file?.includes("JSONL file with a single response per line") &&
        file.includes(`\`${response}\``)
      )
        available.add(key);
      return;
    }
    const codes = documentedCodes(body);
    if (codes.has("responsesFile") && codes.has(response)) available.add(key);
  };
  inspect("batch-api", "/api/batch-api", "GenerateContentResponse");
  inspect("embeddings-api", "/api/embeddings", "EmbedContentResponse");
  return available;
}

function documentedCodes(body: string): ReadonlySet<string> {
  const $ = load(body);
  return new Set(
    $(".devsite-article-body code, .devsite-article-body .signature > .field-name")
      .map((_index, element) => text($(element).text()))
      .get(),
  );
}

function sourcePricingInput(
  sourceRef: string,
  contract: PricingInputContract,
): SourcePricingInputFact {
  return {
    key: contract.key,
    channel: contract.channel,
    locator: contract.locator,
    ...(contract.reduction === undefined ? {} : { reduction: contract.reduction }),
    ...(contract.absent_value === undefined ? {} : { absent_value: contract.absent_value }),
    availability: contract.availability,
    source_ref: sourceRef,
  };
}

function interactionPricingInputs(body: string, sourceRef: string): SourcePricingInputFact[] {
  const markdown = geminiStudioMarkdown(body);
  const interaction =
    markdown === undefined ? undefined : studioSection(markdown, "Interaction", 3);
  const usage =
    /^\s*\*\*usage\*\*: `Usage`[^\n]*\n([\s\S]*?)(?=^\s*\{% hr \/%\}|(?![\s\S]))/m.exec(
      markdownProse(interaction ?? ""),
    )?.[1] ?? "";
  const codes =
    markdown === undefined
      ? documentedCodes(body)
      : new Set(
          [...usage.matchAll(/^\s*(?:\*\*([a-z_]+)\*\*:|- `([a-z_]+)`:)/gm)].map(
            (match) => match[1] ?? match[2],
          ),
        );
  const facts: SourcePricingInputFact[] = [];
  for (const [category, field] of [
    ["prompt", "input_tokens_by_modality"],
    ["cache", "cached_tokens_by_modality"],
    ["candidates", "output_tokens_by_modality"],
  ] as const)
    if (codes.has(field))
      for (const modality of geminiUsageModalities) {
        const wire = modality.toLowerCase();
        if (!codes.has(wire)) continue;
        facts.push({
          key: `interaction.${category}.${wire}`,
          channel: "response",
          locator: {
            kind: "provider_field",
            value: `Interaction.usage.${field}[modality=${wire}].tokens`,
          },
          absent_value: "zero",
          availability: "terminal_only",
          source_ref: sourceRef,
        });
      }
  for (const [key, field] of [
    ["interaction.prompt.total", "total_input_tokens"],
    ["interaction.cache.total", "total_cached_tokens"],
    ["interaction.candidates.total", "total_output_tokens"],
    ["interaction.thoughts", "total_thought_tokens"],
  ] as const)
    if (codes.has(field))
      facts.push({
        key,
        channel: "response",
        locator: { kind: "json_pointer", value: `/usage/${field}` },
        availability: "terminal_only",
        source_ref: sourceRef,
      });
  if (codes.has("grounding_tool_count"))
    for (const operation of ["google_search", "google_maps"])
      if (codes.has(operation))
        facts.push({
          key: `interaction.grounding.${operation}`,
          channel: "response",
          locator: {
            kind: "provider_field",
            value: `Interaction.usage.grounding_tool_count[type=${operation}].count`,
          },
          absent_value: "zero",
          availability: "terminal_only",
          source_ref: sourceRef,
        });
  return facts;
}

function videoPricingInputs(body: string, sourceRef: string): SourcePricingInputFact[] {
  const markdown = geminiStudioMarkdown(body);
  const parameters =
    markdown === undefined
      ? undefined
      : studioSection(markdown, "Veo API parameters and specifications");
  const codes =
    markdown === undefined
      ? documentedCodes(body)
      : new Set(
          [...markdownProse(parameters ?? "").matchAll(/^\|\s*`([A-Za-z]+)`:/gm)].map(
            (match) => match[1],
          ),
        );
  return videoPricingInputFields.flatMap((field): SourcePricingInputFact[] => {
    if (!codes.has(field)) return [];
    const value = field === "durationSeconds" ? "duration_seconds" : field;
    return [
      {
        key: `video.request.${value}`,
        channel: "request",
        locator: { kind: "provider_field", value: `GenerateVideosConfig.${field}` },
        availability: "conditional",
        source_ref: sourceRef,
      },
    ];
  });
}

function interactionPath(body: string): string {
  const markdown = geminiStudioMarkdown(body);
  if (markdown !== undefined) {
    const endpoint =
      /^\{% mark class="http-post" %\}[^\n]*`POST`\{% \/mark %\} `https:\/\/generativelanguage\.googleapis\.com(\/v1beta\/interactions)`$/m.exec(
        markdown,
      )?.[1];
    if (endpoint !== undefined) return endpoint;
  }
  const $ = load(body);
  const heading = $("h2").filter((_index, element) =>
    ["Creating an interaction", "CreateInteraction"].includes(text($(element).text())),
  );
  if (heading.length !== 1) throw new Error("Gemini Interactions create endpoint changed");
  const section = heading.nextUntil("h2");
  const method = text(section.find(".http-method").first().text()).toLowerCase();
  const raw = text(section.find(".endpoint-url").first().text());
  if (method !== "post" || raw !== "https://generativelanguage.googleapis.com/v1beta/interactions")
    throw new Error("Gemini Interactions create endpoint changed");
  return new URL(raw).pathname;
}

function applyInteractions(
  models: Map<string, ProviderModel>,
  overviewBody: string,
  apiBody: string,
): void {
  const markdown = geminiStudioMarkdown(overviewBody);
  const $ = load(markdown === undefined ? overviewBody : studioMarkup(markdown));
  const heading = exactHeading($, "h2", "Supported models & agents");
  const siblings = heading.nextUntil("h2");
  const table = siblings.filter("table").add(siblings.find("table")).first();
  const headers = table
    .find("thead th")
    .map((_index, element) => text($(element).text()))
    .get();
  if (headers.join("|") !== "Model Name|Type|Model ID")
    throw new Error("Gemini Interactions supported-model table changed");
  const supported = new Map<string, "Model" | "Agent">();
  table.find("tbody tr").each((_index, row) => {
    const cells = $(row).find("td");
    const kind = text(cells.eq(1).text());
    const id = text(cells.eq(2).find("code").first().text());
    if (
      cells.length !== 3 ||
      (kind !== "Model" && kind !== "Agent") ||
      !modelIdSchema.safeParse(id).success ||
      supported.has(id)
    )
      throw new Error("Gemini Interactions supported-model row changed");
    supported.set(id, kind);
  });
  if (supported.size < 5 || supported.size > 40)
    throw new Error("Gemini Interactions supported-model count changed");
  const endpoint = {
    name: "interactions.create",
    path: interactionPath(apiBody),
  } satisfies ApiEndpoint;
  for (const [id, kind] of supported) {
    const model = models.get(id);
    if (model === undefined) throw new Error(`Gemini Interactions references unknown model: ${id}`);
    if (kind === "Agent" && !model.tasks.includes("text_generation"))
      throw new Error(`Gemini Interactions agent classification changed: ${id}`);
    model.api_endpoints = [endpoint];
  }
}

function applyInteractionStreaming(
  models: Map<string, ProviderModel>,
  body: string,
  onFinding: Input["onContractFinding"],
): void {
  const markdown = geminiStudioMarkdown(body);
  if (markdown === undefined) return;
  const sections = markdown.split(/^## Request Body\b[^\n]*$/m);
  if (sections.length !== 2) return;
  const request = sections[1]?.split(/^## /m)[0]?.replace(/```[\s\S]*?```/g, "") ?? "";
  const declarations = [
    ...request.matchAll(
      /^\s*\*\*stream\*\*:\s*`([^`]+)`[^\n]*\n([\s\S]*?)(?=\{% hr|^\s*\*\*|\{% \/section)/gm,
    ),
  ];
  const count = [...request.matchAll(/^\s*\*\*stream\*\*:/gm)].length;
  if (count === 0) return;
  if (
    declarations.length !== count ||
    !declarations.every(
      (m) =>
        m[1] === "boolean" &&
        text(m[2] ?? "") === "Input only. Whether the interaction will be streamed.",
    )
  ) {
    onFinding?.(contractExtensionEvidence(["/interactions/request/stream"]));
    return;
  }
  for (const model of models.values())
    if (
      model.capabilities.streaming === "unknown" &&
      model.api_endpoints?.some((e) => e.path === "/v1beta/interactions")
    )
      model.capabilities.streaming = true;
}

export function parseGeminiCatalog(input: Input): ProviderModel[] {
  const extractor = input.source.extractor;
  if (extractor.kind !== "gemini-catalog") throw new Error("Wrong Gemini catalog extractor");
  const bundle = linkedBundleSchema.parse(JSON.parse(input.body));
  const indexCards = cards(bundle.index.body);
  const models = new Map<string, ProviderModel>();
  const versionIds = new Map<string, string[]>();
  const capabilityPages: GeminiCapabilityPage[] = [];
  const modelDocuments = bundle.documents
    .filter((item) =>
      /^\/(?:gemini-api\/)?docs\/(?:models\/[a-z0-9.-]+|robotics-overview)$/.test(
        new URL(item.url).pathname,
      ),
    )
    .sort((left, right) => left.url.localeCompare(right.url));
  for (const page of modelDocuments) {
    const path = new URL(page.url).pathname;
    for (const { model, versionIds: aliases } of pageModels(
      input,
      page.body,
      indexCards.get(path),
    )) {
      capabilityPages.push({ model, document: page });
      if (models.has(model.model_id)) continue;
      models.set(model.model_id, model);
      versionIds.set(model.model_id, aliases);
    }
  }
  applyGemma(
    models,
    input,
    document(bundle, "/gemma/docs/core/gemma_on_gemini_api"),
    document(bundle, "/gemma/docs/core/model_card_4"),
  );
  applyLifecycle(models, input, document(bundle, "/gemini-api/docs/deprecations"));
  // Lifecycle owns identity and routing. Unlisted cards describe the original model only.
  for (const page of bundle.documents) {
    const id = /^https:\/\/aistudio\.google\.com\/docs\/models\/([a-z0-9.-]+)\.md$/.exec(
      page.url,
    )?.[1];
    const target = id ? models.get(id) : undefined;
    if (!target || versionIds.has(target.model_id)) continue;
    try {
      const matches = pageModels(input, page.body, undefined).filter(
        ({ model }) => model.model_id === id,
      );
      if (matches.length !== 1 || !matches[0]) {
        input.onContractFinding?.(contractExtensionEvidence(["/historical-model-card/" + id]));
        continue;
      }
      const { modalities, capabilities, limits } = matches[0].model;
      Object.assign(target, { modalities, capabilities, limits });
    } catch {
      input.onContractFinding?.(contractExtensionEvidence(["/historical-model-card/" + id]));
    }
  }
  for (const [id, aliases] of versionIds) {
    const item = models.get(id);
    if (item !== undefined)
      item.aliases = unique(aliases.filter((alias) => alias !== id && !models.has(alias)));
  }
  applyChangelog(models, document(bundle, "/gemini-api/docs/changelog"));
  const researchGuide = optionalDocument(bundle, "/docs/deep-research.md");
  if (researchGuide) {
    const limits = studioSection(researchGuide, "Limitations") ?? "";
    const versions = studioSection(researchGuide, "Supported Versions") ?? "";
    if (
      /You cannot currently provide custom Function Calling tools\s+but you can use remote MCP/.test(
        limits,
      )
    )
      for (const match of versions.matchAll(/^\* \*\*[^*]+\*\* \(`([a-z0-9.-]+)`\):/gm)) {
        const model = models.get(match[1] ?? "");
        if (model?.capabilities.tool_call === "unknown") model.capabilities.tool_call = false;
      }
  }
  const interactionsOverview = document(bundle, "/gemini-api/docs/interactions-overview");
  const interactionsApi =
    optionalDocument(bundle, "/api-reference/interactions-api/create-interaction") ??
    document(bundle, "/api/interactions-api");
  applyInteractions(models, interactionsOverview, interactionsApi);
  applyInteractionStreaming(models, interactionsApi, input.onContractFinding);
  const values = [...models.values()].sort((left, right) =>
    left.model_id.localeCompare(right.model_id),
  );
  applyGeminiLimitDetails(input, values, bundle, geminiStudioMarkdown);
  applyGeminiCapabilityDetails(input, capabilityPages, bundle, geminiStudioMarkdown);
  assertItemCount("Gemini model catalog", values.length, extractor.minModels, extractor.maxModels);
  return values;
}

function billingParagraphs(body: string, heading: string): string[] | undefined {
  const markdown = geminiStudioMarkdown(body);
  if (markdown !== undefined) {
    const section = studioSection(markdown, heading);
    return section === undefined
      ? undefined
      : markdownProse(section)
          .split(/\n[ \t]*\n|\n(?=[*+-][ \t])/)
          .filter((part) => !/^\s*(?:>|\{%)/.test(part))
          .map((part) => text(part.replace(/^\s*[*+-][ \t]+/, "").replaceAll("**", "")));
  }
  const $ = load(body);
  const headings = $(".devsite-article-body h2").filter(
    (_index, element) => text($(element).text()) === heading,
  );
  if (headings.length !== 1) return;
  const section = headings.first().nextUntil("h2");
  return section
    .filter("p")
    .add(section.filter("ul").children("li"))
    .map((_index, element) => text($(element).text()))
    .get();
}

function geminiSearchBilling(
  body: string,
  onFinding: Input["onContractFinding"],
): SearchGroundingBilling | undefined {
  if (body.length === 0) return;
  const policies = (billingParagraphs(body, "Pricing") ?? []).flatMap((paragraph) => [
    ...paragraph.matchAll(
      /When you use Grounding with Google Search with Gemini 3 and newer models, your project is billed for each search query that the model decides to execute\. This per-query billing model includes ([\d,]+) free search requests per month shared across all Gemini 3 and newer models, and then costs \$([\d.]+) per 1,000 search requests\./g,
    ),
  ]);
  const policy = policies.length === 1 ? policies[0] : undefined;
  const monthlyQueries = geminiGroundingQuantity(policy?.[1]);
  const overagePrice = policy?.[2];
  if (monthlyQueries === undefined || overagePrice === undefined) {
    onFinding?.(contractExtensionEvidence(["/pricing/search/billing/monthly_queries"]));
    return;
  }
  return { monthlyQueries, overagePrice };
}

function geminiMapsBilling(
  body: string,
  onFinding: Input["onContractFinding"],
): MapsGroundingBilling {
  const absent = { unscopedRequest: false, monthlyQueries: undefined };
  if (body.length === 0) return absent;
  const paragraphs = billingParagraphs(body, "Pricing and rate limits");
  if (paragraphs === undefined) {
    onFinding?.(contractExtensionEvidence(["/pricing/maps/billing/section"]));
    return absent;
  }
  const unscopedRequest = paragraphs.some(
    (paragraph) =>
      paragraph ===
      "A request is only billed if the prompt successfully returns at least one Google Maps grounded result, regardless of how many individual search queries the model performed internally to get that result.",
  );
  const queryRules = paragraphs.filter((fragment) =>
    fragment.startsWith("Gemini 3 and newer models:"),
  );
  const quantities = queryRules.map((fragment) =>
    geminiGroundingQuantity(
      fragment.match(
        /^Gemini 3 and newer models: Your project is billed for each search query that the model decides to execute, with ([\d,]+) free requests per month shared across all Gemini 3 and newer models, and then \$[\d.]+ per 1,000 search queries\. A single search prompt \(your API request to the model\) might result in the model executing multiple search queries to find the necessary information\. Each of these queries counts as a billable use of the tool\.$/,
      )?.[1],
    ),
  );
  const monthlyQueries = quantities[0];
  const known =
    monthlyQueries !== undefined && quantities.every((quantity) => quantity === monthlyQueries);
  if (queryRules.length > 0 && !known)
    onFinding?.(contractExtensionEvidence(["/pricing/maps/billing/monthly_queries"]));
  return { unscopedRequest, monthlyQueries: known ? monthlyQueries : undefined };
}

export function parseGeminiPricing(input: Input): SourceParseResult {
  if (input.source.extractor.kind !== "gemini-pricing")
    throw new Error("Wrong Gemini pricing extractor");
  if (input.catalogModels === undefined)
    throw new Error("Gemini pricing requires the collected catalog");
  const bundle = linkedBundleSchema.parse(JSON.parse(input.body));
  const models = new Map(
    input.catalogModels.map((target) => {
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
        modalities: target.modalities ?? { input: [], output: [] },
      } satisfies ProviderModel;
      return [model.model_id, model] as const;
    }),
  );
  const mapsGuides = bundle.documents.filter(
    ({ url }) => url === "https://ai.google.dev/gemini-api/docs/maps-grounding",
  );
  const mapsBilling = geminiMapsBilling(
    mapsGuides.length === 1 ? (mapsGuides[0]?.body ?? "") : "",
    input.onContractFinding,
  );
  if (mapsGuides.length > 1)
    input.onContractFinding?.(contractExtensionEvidence(["/pricing/maps/billing/duplicate"]));
  const searchGuides = bundle.documents.filter(
    ({ url }) => url === "https://ai.google.dev/gemini-api/docs/google-search",
  );
  const searchBilling = geminiSearchBilling(
    searchGuides.length === 1 ? (searchGuides[0]?.body ?? "") : "",
    input.onContractFinding,
  );
  if (searchGuides.length > 1)
    input.onContractFinding?.(contractExtensionEvidence(["/pricing/search/billing/duplicate"]));
  const markdown = geminiStudioMarkdown(bundle.index.body);
  const { claims, ids } = applyPricing(
    models,
    input.source.id,
    bundle.index.body,
    markdown,
    input.onPricingReconciliation,
    mapsBilling,
    searchBilling,
  );
  scheduledCacheWrites(models, markdown, bundle, input);
  const commercial = geminiGroundingAllowances(
    extractGeminiCommercialFacts(models, input.source.id, claims),
    claims,
    input.source.id,
  );
  const pricingInputs = extractPricingInputs(
    bundle,
    input.source.id,
    input.onPricingReconciliation,
  );
  return {
    models: [...models.values()]
      .filter((model) => model.price_facts.length + model.raw_price_facts.length > 0)
      .map((model) => ({ ...model, aliases: [] }))
      .sort((left, right) => left.uid.localeCompare(right.uid)),
    commercial_facts: commercial.facts,
    vocabulary: commercial.vocabulary,
    pricing_inputs: pricingInputs,
    inference_prices: geminiInferencePrices(input, bundle, [...models.values()], ids),
  };
}

export function parseGeminiApi(input: Input): ProviderModel[] {
  const list = apiListSchema.parse(JSON.parse(input.body));
  if (list.nextPageToken !== undefined) throw new Error("Gemini API inventory was truncated");
  const items = recognizeItems({
    label: "Gemini API model",
    items: list.models,
    schema: apiItemSchema,
    modelId: (item) => {
      if (item === null || typeof item !== "object") return undefined;
      const name = Reflect.get(item, "name");
      return typeof name === "string" ? name.replace(/^models\//u, "") : undefined;
    },
  });
  return items.map((item) => {
    const id = modelIdSchema.parse(item.name.slice("models/".length));
    const methods = unique(item.supportedGenerationMethods ?? []);
    const facts = methods.flatMap((method) => {
      const fact = methodFacts.get(method);
      return fact === undefined ? [] : [{ method, ...fact }];
    });
    const modelTasks = facts.flatMap((fact): ModelTask[] => fact.tasks ?? []);
    const endpoints = facts.flatMap(({ method, path, pathField }): ApiEndpoint[] => {
      if (pathField !== undefined)
        return [{ name: method, path: `/v1beta/models/${id}:${method}` }];
      if (path === undefined) return [];
      return [{ name: method, path }];
    });
    return {
      ...baseModel({
        providerId: input.provider.id,
        id,
        name: item.displayName ?? id,
        sourceId: input.source.id,
        observedAt: input.observedAt,
      }),
      description: item.description,
      aliases: item.baseModelId === undefined || item.baseModelId === id ? [] : [item.baseModelId],
      tasks: orderedTasks(modelTasks),
      api_endpoints: endpoints.length === 0 ? undefined : endpoints,
      capabilities: {
        ...unknownCapabilities(),
        reasoning: item.thinking ?? "unknown",
        streaming: facts.some((fact) => fact.streaming === true) ? true : "unknown",
        batch: facts.some((fact) => fact.batch === true) ? true : "unknown",
      },
      limits: {
        context_tokens: item.inputTokenLimit,
        max_input_tokens: item.inputTokenLimit,
        max_output_tokens: item.outputTokenLimit,
      },
      scope: "runtime_observation",
    } satisfies ProviderModel;
  });
}
