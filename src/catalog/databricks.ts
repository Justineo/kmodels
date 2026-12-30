import { load } from "cheerio";
import { z } from "zod";
import { linkedBundleSchema } from "./bundle.ts";
import { extractDatabricksPricingInputs } from "./databricks-accounting.ts";
import { geminiStudioMarkdown, studioPriceMarkup } from "./gemini-studio.ts";
import { modelIdSchema } from "./identity.ts";
import type { SourceParseInput as Input, SourceParseResult } from "./source-parse.ts";
import { baseModel } from "./model.ts";
import { decimalsEqual, multiplyDecimal, scaleDecimal } from "./pricing.ts";
import type { PricingReconciliationItem } from "./pricing-reconciliation.ts";
import {
  sourcePriceFactKey,
  sourcePriceMeters,
  type ParsedProviderModel as ProviderModel,
  type SourcePriceFact,
} from "./pricing-source.ts";
import { assertItemCount, contractExtensionEvidence, recognizeItems } from "./source-contract.ts";
import { modalitySchema, type Modality, unknownCapabilities } from "./schema.ts";
import { classifyModelTasks, normalizeModelTasks } from "./task.ts";

type Document = ReturnType<typeof load>;
type Selection = ReturnType<Document>;

const endpointSchema = z.object({
  name: modelIdSchema,
  task: z.string().optional(),
  endpoint_type: z.string().optional(),
  capabilities: z.unknown().optional(),
});
const endpointListSchema = z.object({ endpoints: z.array(z.unknown()).min(1) });

const months = new Map<string, string>(
  [
    "January",
    "February",
    "March",
    "April",
    "May",
    "June",
    "July",
    "August",
    "September",
    "October",
    "November",
    "December",
  ].flatMap((name, index) => {
    const value = String(index + 1).padStart(2, "0");
    return [
      [name, value],
      [name.slice(0, 3), value],
    ];
  }),
);

function text(value: string): string {
  return value
    .replace(/[\u200B-\u200D\uFEFF]/g, "")
    .replace(/\s+/g, " ")
    .trim();
}

function date(value: string): string | undefined {
  const match = value.match(/([A-Z][a-z]+) (\d{1,2}), (\d{4})/);
  const month = match?.[1] === undefined ? undefined : months.get(match[1]);
  if (month === undefined || match?.[2] === undefined || match[3] === undefined) return undefined;
  const result = `${match[3]}-${month}-${match[2].padStart(2, "0")}`;
  const parsed = new Date(`${result}T00:00:00Z`);
  return !Number.isNaN(parsed.valueOf()) && parsed.toISOString().slice(0, 10) === result
    ? result
    : undefined;
}

function count(value: string): number | undefined {
  const match = value.trim().match(/^~?([\d,.]+)\s*(k|m|thousand|million)?$/i);
  if (match?.[1] === undefined) return undefined;
  const scale = /^(?:m|million)$/i.test(match[2] ?? "")
    ? 1_000_000
    : /^(?:k|thousand)$/i.test(match[2] ?? "")
      ? 1_000
      : 1;
  const parsed = Number(match[1].replace(/,/g, "")) * scale;
  return Number.isSafeInteger(parsed) ? parsed : undefined;
}

const amount = String.raw`~?[\d,.]+\s*(?:[kKmM]|thousand|million)?`;

function tokenLimit(value: string, patterns: string[]): number | undefined {
  const normalized = value
    .replace(/(\d)-(million|thousand)-token/gi, "$1 $2 token")
    .replace(/(\d)-token/gi, "$1 token");
  for (const pattern of patterns) {
    const raw = normalized.match(new RegExp(pattern, "i"))?.[1];
    if (raw !== undefined) {
      const parsed = count(raw);
      if (parsed !== undefined) return parsed;
    }
  }
  return undefined;
}

function contextLimit(value: string): number | undefined {
  return tokenLimit(value, [
    `(${amount})\\s+(?:total\\s+)?token context window`,
    `context(?: window| length)?(?: of| up to)?\\s+(${amount})\\s+tokens`,
    `handles long contexts up to\\s+(${amount})\\s+tokens`,
    `embedding window of\\s+(${amount})\\s+tokens`,
    `up to (?:a )?(${amount})\\s+token context`,
  ]);
}

function outputLimit(value: string): number | undefined {
  return tokenLimit(value, [
    `(${amount})\\s+maximum output tokens`,
    `up to\\s+(${amount})\\s+output tokens`,
    `(${amount})\\s+output token (?:capabilities|limit)`,
  ]);
}

function modalities(value: string): Modality[] {
  return [
    ...new Set(
      value.split(/\s*,\s*|\s+and\s+/).flatMap((item) => {
        const result = modalitySchema.safeParse(item.toLowerCase());
        return result.success ? [result.data] : [];
      }),
    ),
  ];
}

function description(paragraphs: readonly string[]): string | undefined {
  const supported = paragraphs.findIndex((value) => value.startsWith("Supported inputs:"));
  return paragraphs
    .slice(supported + 1)
    .find(
      (value) =>
        value !== "" &&
        !/^(?:Endpoint name:|Supported inputs:|AI models|As with other large language models|This endpoint is hosted)/.test(
          value,
        ),
    );
}

function dimensions(value: string): number[] | undefined {
  const raw = value.match(/([\d,]+)-dimension embedding vector/i)?.[1];
  if (raw === undefined) return undefined;
  const parsed = Number(raw.replace(/,/g, ""));
  return Number.isSafeInteger(parsed) && parsed > 0 ? [parsed] : undefined;
}

function parseModels(input: Input) {
  const $ = load(input.body);
  const catalogText = text($("main").text());
  if (
    !/For OpenAI, Google Gemini, and Anthropic models, the context window and maximum output tokens match the values published by the respective model provider/i.test(
      catalogText,
    )
  )
    throw new Error("Databricks partner-model limit boundary changed");
  const models: ProviderModel[] = [];
  const anchors = new Map<string, string>();
  const alternate: ProviderModel[] = [];
  const details = $("main h2#foundation-model-apis-model-details");
  const headings = details.length > 0 ? details.nextUntil("h2").filter("h3") : $("main h2");
  headings.each((_index, element) => {
    const heading = $(element);
    const section = heading.nextUntil(heading.is("h3") ? "h2, h3" : "h2");
    const content = text(section.text());
    const paragraphs = section
      .filter("p, li")
      .add(section.find("p, li"))
      .map((_paragraphIndex, paragraph) => text($(paragraph).text()))
      .get();
    const endpoints = paragraphs.filter((p) => p.startsWith("Endpoint name:"));
    const names = paragraphs.filter((p) => p.startsWith("Model service name:"));
    if (endpoints.length > 1 || names.length > 1)
      throw new Error("Databricks repeated a labeled address in one model section");
    const id = endpoints[0]?.slice("Endpoint name:".length).trim();
    const service = /^Model service name:\s*(system\.ai\.[a-z0-9-]+)$/.exec(names[0] ?? "")?.[1];
    const unityOnly = content.includes("available only through Unity Gateway");
    const blocked =
      id &&
      (unityOnly || content.includes(`Queries to the ${id} serving endpoint are not supported`));
    const gateway =
      service &&
      (unityOnly ||
        content.includes(
          `Query this model through Unity Gateway using the model service name ${service}`,
        ));
    if (!id && !(details.length === 1 && gateway)) return;
    const primary = id && !blocked ? id : service;
    if (
      !primary ||
      !modelIdSchema.safeParse(primary).success ||
      (id && !modelIdSchema.safeParse(id).success)
    )
      return;
    for (const element of heading.add(heading.find("a[id]")).toArray()) {
      const anchor = $(element).attr("id");
      if (anchor) anchors.set(anchor, primary);
    }
    const name = text(heading.text());
    const inputText = paragraphs
      .find((value) => value.startsWith("Supported inputs:"))
      ?.slice("Supported inputs:".length)
      .trim();
    if (name === "") throw new Error(`Databricks model section omitted labeled fields for ${id}`);
    const generation = paragraphs.find((value) =>
      value.includes("accepts text and image inputs and generates text"),
    );
    const inputModalities =
      inputText !== undefined ? modalities(inputText) : generation ? modalities("text, image") : [];
    if (inputText !== undefined && inputModalities.length === 0)
      throw new Error(`Databricks model section omitted modalities for ${id}`);
    const summary = generation ?? description(paragraphs);
    const outputModalities: Modality[] = /generated images alongside text|image output/i.test(
      content,
    )
      ? ["text", "image"]
      : /embedding/i.test(`${primary} ${name} ${content}`)
        ? ["embedding"]
        : ["text"];
    const modelModalities = { input: inputModalities, output: outputModalities };
    const tasks = classifyModelTasks({
      modelId: primary,
      name,
      rawType: undefined,
      modalities: modelModalities,
      fallback: "text_generation",
    });
    const deprecated = /\bis deprecated\b|\bwill be retired\b|\bplanned for retirement\b/i.test(
      content,
    );
    const preview = /\bPublic Preview\b|\bis in Preview\b/i.test(content);
    const contextTokens = contextLimit(content);
    const maxOutputTokens = outputLimit(content);
    const embeddingDimensions = dimensions(content);
    const address = (modelId: string): ProviderModel => ({
      ...baseModel({
        providerId: input.provider.id,
        id: modelId,
        name,
        sourceId: input.source.id,
        observedAt: input.observedAt,
      }),
      description: summary,
      tasks,
      modalities: modelModalities,
      capabilities: {
        ...unknownCapabilities(),
        reasoning:
          /reasoning model|reasoning capabilities|hybrid reasoning|reasoning-only|optimized for (?:long-horizon )?reasoning/i.test(
            content,
          )
            ? true
            : "unknown",
        tool_call: /doesn't support function calling/i.test(content)
          ? false
          : /function calling|complex tool use|tool-use|tool use/i.test(content)
            ? true
            : "unknown",
        structured_output: /structured output/i.test(content) ? true : "unknown",
        prompt_cache: /prompt caching|cached tensors/i.test(content) ? true : "unknown",
        effort_control: /reasoning effort|effort level/i.test(content) ? true : "unknown",
      },
      limits: {
        ...(contextTokens === undefined ? {} : { context_tokens: contextTokens }),
        ...(maxOutputTokens === undefined ? {} : { max_output_tokens: maxOutputTokens }),
        ...(embeddingDimensions === undefined ? {} : { embedding_dimensions: embeddingDimensions }),
      },
      status: deprecated ? "deprecated" : "active",
      release_stage: preview ? "preview" : "unknown",
      scope: "regional_catalog",
    });
    // Match each commercial label once. A second address on a card proves
    // identity only and must not inherit a route or a tariff.
    models.push(address(primary));
    if (id && service) {
      if (blocked)
        alternate.push({
          ...address(id),
          status: "unknown",
          model_card: { access: "Serving endpoint not supported" },
        });
      else alternate.push(address(service));
    }
  });
  const extractor = input.source.extractor;
  if (extractor.kind !== "databricks-catalog") throw new Error("Wrong Databricks extractor");
  assertItemCount(
    "Databricks model sections",
    models.length,
    extractor.minModels,
    extractor.maxModels,
  );
  const ids = new Set([...models, ...alternate].map((m) => m.model_id));
  if (ids.size !== models.length + alternate.length)
    throw new Error("Databricks catalog repeated an endpoint ID");
  return {
    models: models.sort((left, right) => left.uid.localeCompare(right.uid)),
    anchors,
    alternate,
  };
}

function document(bundle: z.infer<typeof linkedBundleSchema>, path: string): string | undefined {
  const matches = bundle.documents.filter(({ url }) => new URL(url).pathname === path);
  if (matches.length > 1) throw new Error(`Databricks bundle repeated ${path}`);
  return matches[0]?.body;
}

function addressIds(
  $: Document,
  selection: Selection,
  scope: "endpoint" | "regional" = "endpoint",
): string[] {
  return [
    ...new Set(
      selection
        .find("code")
        .map((_index, element) => text($(element).text()))
        .get()
        .filter(
          (value) =>
            /^databricks-[a-z0-9._-]+$/i.test(value) ||
            (scope === "regional" && /^system\.ai\.[a-z0-9-]+$/.test(value)),
        ),
    ),
  ];
}

function applyApiSupport(models: ProviderModel[], tasksBody: string, referenceBody: string): void {
  const reference = load(referenceBody);
  const headings = new Set(
    reference("main h2")
      .map((_index, element) => text(reference(element).text()))
      .get(),
  );
  const referenceText = text(reference("main").text());
  if (
    !headings.has("Chat Completions API") ||
    !headings.has("Embeddings API") ||
    !/Chat and completion endpoints support streaming responses\./i.test(referenceText)
  )
    throw new Error("Databricks API reference changed");
  const $ = load(tasksBody);
  if (
    !$("main a")
      .map((_index, element) => text($(element).text()))
      .get()
      .includes("POST /serving-endpoints/{name}/invocations")
  )
    throw new Error("Databricks invocation route changed");

  const tasks = new Map<string, string[]>();
  $("main table").each((_tableIndex, table) => {
    const headers = $(table)
      .find("thead th")
      .map((_index, element) => text($(element).text()))
      .get();
    if (
      headers.join("|") !==
      "Task type|Description|Supported models|When to use? Recommended use cases"
    )
      return;
    $(table)
      .find("tbody tr")
      .each((_rowIndex, row) => {
        const cells = $(row).children("td");
        const task = text(cells.eq(0).text());
        if (task !== "General purpose" && task !== "Embeddings") return;
        const ids = addressIds($, cells.eq(2)).sort();
        const previous = tasks.get(task);
        if (ids.length === 0 || (previous !== undefined && previous.join() !== ids.join()))
          throw new Error(`Databricks ${task} task matrix changed`);
        tasks.set(task, ids);
      });
  });
  const general = tasks.get("General purpose");
  const embeddings = tasks.get("Embeddings");
  if (general === undefined || embeddings === undefined)
    throw new Error("Databricks task matrix changed");

  const catalog = new Set(models.map((model) => model.model_id));
  const assigned = new Set([...general, ...embeddings]);
  for (const id of assigned)
    if (!catalog.has(id))
      throw new Error(`Databricks task matrix named unknown catalog model ${id}`);
  const generalIds = new Set(general);
  const embeddingIds = new Set(embeddings);
  for (const model of models) {
    if (model.status === "unknown" || !assigned.has(model.model_id)) continue;
    const taskOperations: ProviderModel["tasks"] = [];
    if (generalIds.has(model.model_id)) taskOperations.push("text_generation");
    if (embeddingIds.has(model.model_id)) taskOperations.push("embeddings");
    model.tasks = normalizeModelTasks({
      ...model,
      tasks: [...taskOperations, ...model.tasks],
    }).tasks;
    model.capabilities.streaming = taskOperations.includes("text_generation") ? true : "unknown";
    model.api_endpoints = [
      {
        name: "Invocations",
        path: `/serving-endpoints/${model.model_id}/invocations`,
      },
    ];
  }
}

function applyFunctionCalling(models: ProviderModel[], body: string): void {
  const $ = load(body);
  const heading = $("main h2#supported-models");
  if (heading.length !== 1) throw new Error("Databricks function-calling owner changed");
  const copies: string[] = [];
  let staged = new Set<string>();
  const scope = heading.nextUntil("h2");
  scope
    .filter("table")
    .add(scope.find("table"))
    .each((_index, table) => {
      const headers = $(table)
        .find("thead th")
        .map((_i, cell) => text($(cell).text()))
        .get();
      if (headers.join("|") !== "Model|Made available using model serving feature|Notes") return;
      const rows = $(table).find("tbody tr");
      if (rows.length === 0 || rows.length > 256)
        throw new Error("Databricks function-calling table bound changed");
      staged = new Set<string>();
      rows.each((_i, row) => {
        const cells = $(row).children("td");
        if (cells.length !== 3) throw new Error("Databricks function-calling row changed");
        if (
          text(cells.eq(1).text()) !== "Foundation Model APIs" ||
          !/pay-per-token|Supported through Unity Gateway/.test(text(cells.eq(2).text()))
        )
          return;
        for (const model of matched(models, text(cells.eq(0).text()), false))
          staged.add(model.model_id);
      });
      copies.push([...staged].sort().join("\n"));
    });
  if (copies.length === 0 || staged.size === 0 || copies.some((copy) => copy !== copies[0]))
    throw new Error("Databricks function-calling copies were missing or conflicting");
  for (const model of models)
    if (staged.has(model.model_id) && model.capabilities.tool_call === "unknown")
      model.capabilities.tool_call = true;
}

function applyBatch(models: ProviderModel[], body: string, input: Input): void {
  const $ = load(body);
  const payPerToken = new Set<string>();
  const batch = new Set<string>();
  let hasMatrix = false;
  $("main table").each((_tableIndex, table) => {
    const headers = $(table)
      .find("thead th")
      .map((_index, cell) => text($(cell).text()))
      .get();
    const pay = headers.findIndex((value) => value.includes("pay-per-token"));
    const aiFunctions = headers.findIndex((value) => value.includes("AI Functions"));
    if (headers[0] !== "Region" || pay < 0 || aiFunctions < 0) return;
    hasMatrix = true;
    $(table)
      .find("tbody tr")
      .each((_rowIndex, row) => {
        const cells = $(row).children("td");
        const payCell = cells.eq(pay);
        const batchCell = cells.eq(aiFunctions);
        for (const id of addressIds($, payCell, "regional")) payPerToken.add(id);
        for (const id of addressIds($, batchCell, "regional")) batch.add(id);
      });
  });
  if (!hasMatrix) {
    input.onContractFinding?.(contractExtensionEvidence(["/regional-model-support"]));
    return;
  }
  assertItemCount(
    "Databricks regional model IDs",
    payPerToken.size,
    Math.max(0, Math.min(30, models.length - 1)),
  );
  const catalog = new Set(models.map((model) => model.model_id));
  for (const id of new Set([...payPerToken, ...batch]))
    if (!catalog.has(id))
      throw new Error(`Databricks regional matrix named unknown catalog model ${id}`);
  for (const model of models)
    if (model.status !== "unknown")
      model.capabilities.batch = batch.has(model.model_id)
        ? true
        : payPerToken.has(model.model_id)
          ? false
          : "unknown";
}

const ignoredIdentityTokens = new Set([
  "ai",
  "alibaba",
  "anthropic",
  "beta",
  "cloud",
  "en",
  "google",
  "instruct",
  "labs",
  "machine",
  "meta",
  "openai",
  "preview",
  "public",
  "thinking",
  "zhipu",
]);

function identity(value: string): string[] {
  const label = value.replace(/^Moonshot AI\s+(?=Kimi\b)/i, "");
  return (label.toLowerCase().match(/[a-z]+|\d+(?:\.\d+)*/g) ?? [])
    .map((token) => (/^\d+(?:\.\d+)*$/.test(token) ? token.replace(/(?:\.0)+$/, "") : token))
    .filter((token) => !ignoredIdentityTokens.has(token));
}

function alternatives(value: string): string[] {
  if (value.includes(",")) {
    const [first = "", ...rest] = value.replace(/[＊*⌖]/g, "").split(/\s*,\s*/);
    const prefix = first.match(/^(.*?)(\d+(?:\.\d+)*)(.*)$/);
    if (prefix?.[1] !== undefined) return [first, ...rest.map((part) => `${prefix[1]}${part}`)];
  }
  const parts = value.replace(/\*/g, "").split(/\s*\/\s*/);
  if (parts.length < 2) return [value.replace(/\*/g, "")];
  const first = parts[0]?.match(/^(.*?)(\d+(?:\.\d+)*)\s*$/);
  const last = parts.at(-1)?.match(/^(\d+(?:\.\d+)*)(.*)$/);
  if (first?.[1] === undefined || last?.[2] === undefined) return [value.replace(/\*/g, "")];
  const versions = parts.map((part) => part.match(/\d+(?:\.\d+)*/)?.[0]);
  if (versions.some((version) => version === undefined)) return [value.replace(/\*/g, "")];
  return versions.flatMap((version) =>
    version === undefined ? [] : [`${first[1]}${version}${last[2]}`],
  );
}

function matched(models: ProviderModel[], label: string, loose: boolean): ProviderModel[] {
  const variants = alternatives(label);
  const resolve = (value: string, relaxed: boolean): ProviderModel[] => {
    const expected = identity(value);
    if (!expected.length) return [];
    const endpoint = "databricks-" + value.toLowerCase().replaceAll(".", "-");
    const candidates = models.filter((model) => {
      // A legacy suffix is lifecycle metadata only for the exact endpoint.
      const legacy = loose && model.status === "deprecated" && model.model_id === endpoint;
      const actual = identity(legacy ? model.name.replace(/ \(legacy\)$/i, "") : model.name);
      return (
        expected.every((token) => actual.includes(token)) &&
        ((relaxed && expected[0] !== "kimi") || actual.every((token) => expected.includes(token)))
      );
    });
    if (candidates.length > 1)
      throw new Error(
        `Databricks model label is ambiguous: ${value} -> ${candidates
          .map((model) => model.model_id)
          .join(", ")}`,
      );
    return candidates;
  };
  const exact = [
    ...new Map(
      variants.flatMap((value) => resolve(value, false)).map((model) => [model.uid, model]),
    ).values(),
  ];
  if (!loose || exact.length > 0) return exact;
  return [
    ...new Map(
      variants.flatMap((value) => resolve(value, true)).map((model) => [model.uid, model]),
    ).values(),
  ];
}

interface Span {
  value: string;
  remaining: number;
}

function rows($: Document, table: Selection, width: number): string[][] {
  const spans: (Span | undefined)[] = [];
  const result: string[][] = [];
  table.find("tbody tr").each((_rowIndex, rowElement) => {
    const row: string[] = [];
    for (const [column, span] of spans.entries()) {
      if (span === undefined) continue;
      row[column] = span.value;
      span.remaining -= 1;
      if (span.remaining === 0) spans[column] = undefined;
    }
    let column = 0;
    $(rowElement)
      .children("th,td")
      .each((_cellIndex, cellElement) => {
        while (row[column] !== undefined) column += 1;
        const cell = $(cellElement);
        const value = text(cell.text());
        const colspan = Number(cell.attr("colspan") ?? "1");
        const rowspan = Number(cell.attr("rowspan") ?? "1");
        if (
          !Number.isSafeInteger(colspan) ||
          colspan < 1 ||
          colspan > width - column ||
          !Number.isSafeInteger(rowspan) ||
          rowspan < 1
        )
          throw new Error("Databricks pricing table contains an invalid cell span");
        for (let offset = 0; offset < colspan; offset += 1) {
          if (row[column + offset] !== undefined)
            throw new Error("Databricks pricing table contains overlapping cell spans");
          row[column + offset] = value;
          if (rowspan > 1) spans[column + offset] = { value, remaining: rowspan - 1 };
        }
        column += colspan;
      });
    if (Array.from({ length: row.length }, (_value, index) => row[index]).includes(undefined))
      throw new Error("Databricks pricing table contains a non-rectangular row");
    result.push(row);
  });
  if (spans.some((span) => span !== undefined))
    throw new Error("Databricks pricing table contains an incomplete row span");
  return result;
}

function decimal(value: string): string | undefined {
  const normalized = value.replace(/,/g, "").trim();
  if (!/^(?:0|[1-9]\d*)(?:\.\d+)?$/.test(normalized)) return undefined;
  const [whole = "0", fraction = ""] = normalized.split(".");
  const trimmed = fraction.replace(/0+$/, "");
  return trimmed === "" ? whole : `${whole}.${trimmed}`;
}

function rate(
  meter: SourcePriceFact["meter"],
  rawPrice: string,
  unit: SourcePriceFact["unit"],
  sourceId: string,
  rawUnit: string,
  conditions: SourcePriceFact["conditions"],
): SourcePriceFact | undefined {
  if (rawPrice === "" || /^(?:n\/a|coming soon)$/i.test(rawPrice)) return undefined;
  const price = decimal(rawPrice);
  if (price === undefined) return undefined;
  return {
    meter,
    price,
    currency: "DBU",
    unit,
    conditions,
    source_ref: sourceId,
    derived: false,
    raw_price: rawPrice,
    raw_unit: rawUnit,
  };
}

function add(
  rates: Map<string, Map<string, SourcePriceFact>>,
  id: string,
  value: SourcePriceFact,
): void {
  const modelRates = rates.get(id) ?? new Map<string, SourcePriceFact>();
  const key = sourcePriceFactKey(value);
  const current = modelRates.get(key);
  if (current === undefined || decimalsEqual(current.price, value.price))
    modelRates.set(key, value);
  else modelRates.set(`${key}\0conflict:${value.price}`, value);
  rates.set(id, modelRates);
}

function cacheWriteStart(marker: string, label: string, notes: string[]): string | undefined {
  const matching = notes.filter((note) => note.match(/^\*+/)?.[0] === marker);
  if (matching.length !== 1) return;
  const note = matching[0]?.match(
    /^\*+ Cache write pricing for (.+) is effective as of ([A-Z][a-z]+ \d{1,2}, \d{4})\.?$/,
  );
  const name = label.replace(/⌖/g, "").trim();
  if (!note?.[1]?.split(" and ").includes(name)) return;
  return date(note[2] ?? "");
}

/** Named tiers remain selectors when the pricing page does not publish a token threshold. */
function tieredVariants(
  value: SourcePriceFact,
  label: string,
  modelName: string,
  qualifier: string,
  column: string,
  notes: string[],
  cacheAlternatives: boolean,
): SourcePriceFact[] | undefined {
  const conditions = { ...value.conditions };
  if (/^(Short|Long) context$/.test(qualifier))
    conditions.context_tier = qualifier.startsWith("Short") ? "short" : "long";
  else if (/^(Text|Image|Audio) tokens$/.test(qualifier))
    conditions.modality = qualifier.split(" ")[0]?.toLowerCase();
  else if (qualifier !== "") return;
  if (column.startsWith("Cache write") && cacheAlternatives)
    conditions.cache_retention = column === "Cache write (1hr)" ? "1h" : "default";
  const modalityMeter =
    conditions.modality === undefined
      ? value.meter
      : sourcePriceMeters.find(
          (meter) => meter === value.meter.replace(/_text$/, `_${conditions.modality}`),
        );
  if (modalityMeter === undefined) return;
  value = { ...value, meter: modalityMeter };
  let variants = [{ ...value, conditions }];
  const marker = label.match(/\*+/)?.[0];
  if (marker !== undefined) {
    const modelTokens = identity(modelName);
    // A family note is local to its table section; a named note must match this model.
    const applies = (note: string): boolean => {
      const family = note.match(/DBU rates for these (.+?) models/)?.[1];
      if (family !== undefined) return identity(family).every((part) => modelTokens.includes(part));
      const named = note
        .replace(/^\*+\s*(?:NOTE:\s*)?(?:The\s+)?/, "")
        .match(/^(.+?) (?:DBU )?rates shown here/)?.[1];
      return (
        named !== undefined &&
        named
          .replace(/,\s*and\s+/g, ", ")
          .split(/\s+and\s+/)
          .flatMap(alternatives)
          .some((name) => {
            const tokens = identity(name);
            return tokens.length > 0 && tokens.every((part) => modelTokens.includes(part));
          })
      );
    };
    const exact = notes.filter((note) => note.match(/^\*+/)?.[0] === marker && applies(note));
    // A published row marker can be a prefix of the note that names it: one table marks
    // Gemini 3.6/3.7/3.8 Flash rows `**` while their promotion note is `***`.
    const matching =
      exact.length > 0 ? exact : notes.filter((note) => note.startsWith(marker) && applies(note));
    const selected = matching.length === 1 ? matching[0] : undefined;
    if (selected === undefined) return;
    const discount = selected.match(
      /do not include a promotional discount of (\d+)%.*?expires on ([A-Z][a-z]+ \d{1,2}, \d{4})/,
    );
    const through = selected.match(/in effect through ([A-Z][a-z]+ \d{1,2}, \d{4})/);
    const until = date(discount?.[2] ?? through?.[1] ?? "");
    if (until === undefined) return;
    let currentFactor = "1";
    let futureFactor: string;
    if (discount?.[1] !== undefined) {
      const percent = Number(discount[1]);
      if (percent <= 0 || percent >= 100) return;
      currentFactor = scaleDecimal(String(100 - percent), -2);
      futureFactor = "1";
    } else {
      const increases = selected.match(
        /input, cache, and Batch rates will be (\d+)% higher.*?output rates will be (\d+)% higher/,
      );
      const percent = increases?.[column === "Output" ? 2 : 1];
      if (percent !== undefined) futureFactor = scaleDecimal(String(100 + Number(percent)), -2);
      else if (/reflect a 50% promotion.*?standard rates, twice those shown/.test(selected))
        futureFactor = "2";
      else return;
    }
    variants = [
      promotional(
        { ...value, conditions },
        currentFactor,
        until,
        `Published DBU rate × ${currentFactor}; ${selected}`,
      ),
      {
        ...value,
        conditions: { ...conditions, effective_from: nextDate(until) },
        price: multiplyDecimal(value.price, futureFactor),
        derived: true,
        derivation: `Published DBU rate × ${futureFactor}; ${selected}`,
      },
    ];
  }
  if (label.includes("⌖")) {
    const uplift = [
      ...new Set(
        notes.flatMap(
          (note) => note.match(/regional processing.*?(\d+)% uplift applied/)?.[1] ?? [],
        ),
      ),
    ];
    if (uplift.length !== 1) return;
    const factor = scaleDecimal(String(100 + Number(uplift[0])), -2);
    variants = variants.flatMap((variant) => [
      {
        ...variant,
        conditions: { ...variant.conditions, deployment_scope: "non_regional_processing" },
      },
      {
        ...variant,
        conditions: { ...variant.conditions, deployment_scope: "regional_processing" },
        price: multiplyDecimal(variant.price, factor),
        derived: true,
        derivation: `${variant.derivation ?? "Published DBU rate"}; regional processing × ${factor}`,
      },
    ]);
  }
  return variants;
}

function tieredPrices(
  inputModels: ProviderModel[],
  $: Document,
  sourceId: string,
  targetRates: Map<string, Map<string, SourcePriceFact>>,
  prioritySupport: ReadonlyMap<string, SourcePriceFact["conditions"]>,
  onPricingReconciliation?: (item: PricingReconciliationItem) => void,
): Set<string> | undefined {
  const tables = $("main table");
  if (!/Pay Per Token \(DBU Per 1M Tokens\)/.test(tables.find("thead").text())) return undefined;
  const models = inputModels.map<ProviderModel>((model) => ({ ...model, raw_price_facts: [] }));
  const rates = new Map<string, Map<string, SourcePriceFact>>();
  const pageNotes = $("main p, main li")
    .filter((_index, element) => $(element).closest("table").length === 0)
    .map((_index, element) => text($(element).text()))
    .get()
    .filter((value) => /⌖|promotion|discount|token modalities|cache write pricing/i.test(value));
  const exactPriority = new Set<string>();
  let tokenTables = 0;
  tables.each((_index, element) => {
    const table = $(element);
    const section = table.closest(".rich-text-body");
    const notes =
      section.length === 0
        ? pageNotes
        : section
            .find("p, li")
            .filter((_index, node) => $(node).closest("table").length === 0)
            .map((_index, node) => text($(node).text()))
            .get();
    const headerCells = table.find("thead th");
    const headers = headerCells.map((_index, cell) => text($(cell).text())).get();
    const flexibleReserved =
      headers[0] === "Flexible Reserved Provisioned Throughput (DBU Per Hour Per 50 Model Units)";
    if (!flexibleReserved && headers[0] !== "Model")
      throw new Error("Databricks tiered pricing header changed");
    const separateQualifier = headers[1] === "";
    const modelColumns = headerCells.first().attr("colspan") ?? "1";
    if (
      !flexibleReserved &&
      (!["1", "2"].includes(modelColumns) || (modelColumns === "2" && separateQualifier))
    )
      throw new Error("Databricks tiered pricing model header span changed");
    const qualifier = separateQualifier || modelColumns === "2";
    const headingIndex = flexibleReserved ? 0 : separateQualifier ? 2 : 1;
    const heading = headers[headingIndex] ?? "";
    if (
      flexibleReserved ||
      /^(?:(?:On-Demand )?Provisioned Throughput|Batch Inference) \(DBU Per Hour(?: Per \d+ Model Units)?\)$/.test(
        heading,
      )
    ) {
      onPricingReconciliation?.({
        disposition: "excluded",
        reason_code: "account_compute_pricing",
        sample: heading,
      });
      return;
    }
    const tier =
      heading.match(/^(?:(Standard|Priority) )?Pay Per Token \(DBU Per 1M Tokens\)$/)?.[1] ??
      (heading === "Pay Per Token (DBU Per 1M Tokens)" ? "Standard" : undefined);
    const columns = headers.slice(headingIndex + 1);
    if (
      tier === undefined ||
      ![
        "Input",
        "Input|Output|Cache read",
        "Input|Output|Cache read|Cache write",
        "Input|Output|Cache read|Cache write|Cache write (1hr)",
      ].includes(columns.join("|"))
    )
      throw new Error("Databricks tiered token pricing columns changed");
    tokenTables += 1;
    const width = 1 + Number(qualifier) + columns.length;
    for (const row of rows($, table, width)) {
      if (row.length !== width) throw new Error("Databricks tiered token pricing row changed");
      const label = row[0] ?? "";
      const targets = matched(models, label, true);
      if (targets.length === 0) {
        onPricingReconciliation?.({
          disposition: "excluded",
          reason_code: "price_row_outside_reviewed_catalog",
          sample: label,
        });
        continue;
      }
      const context = qualifier ? (row[1] ?? "") : "";
      let added = 0;
      let raw = 0;
      for (const model of targets) {
        for (const [index, column] of columns.entries()) {
          const amount = row[1 + Number(qualifier) + index] ?? "";
          if (amount === "" || /^(?:-|n\/a|coming soon)$/i.test(amount)) continue;
          const conditions =
            tier === "Priority"
              ? (prioritySupport.get(model.model_id) ?? { service_tier: "priority" })
              : { service_tier: "standard" };
          const meter =
            column === "Input"
              ? model.tasks.includes("embeddings")
                ? "embedding"
                : "input_text"
              : column === "Output"
                ? "output_text"
                : column === "Cache read"
                  ? "cache_read_text"
                  : "cache_write_text";
          const marker = column === "Cache write" ? amount.match(/\*+$/)?.[0] : undefined;
          const start = marker && cacheWriteStart(marker, label, notes);
          const value = rate(
            meter,
            start && marker ? amount.slice(0, -marker.length) : amount,
            "million_tokens",
            sourceId,
            `DBU / 1M ${column} tokens`,
            start ? { ...conditions, effective_from: start } : conditions,
          );
          if (value && start) value.raw_price = amount;
          const variants =
            value === undefined
              ? undefined
              : tieredVariants(
                  value,
                  label,
                  model.name,
                  context,
                  column,
                  notes,
                  columns.includes("Cache write (1hr)"),
                );
          if (variants === undefined) {
            raw += 1;
            model.raw_price_facts.push({
              term_key: `${meter}_${index}`,
              impact: "base_price",
              reason: decimal(amount) === undefined ? "unknown_amount" : "unknown_applicability",
              conditions,
              source_ref: sourceId,
              raw: {
                label,
                amount,
                denomination: "DBU",
                unit: "1M tokens",
                meter: column,
                conditions: [
                  { dimension: "service_tier", value: tier },
                  ...(context === "" ? [] : [{ dimension: "row_qualifier", value: context }]),
                ],
                ...(notes.length === 0 ? {} : { fragment: notes.join("\n") }),
              },
            });
          } else {
            for (const variant of variants) add(rates, model.model_id, variant);
          }
          added += 1;
          if (tier === "Priority") exactPriority.add(model.model_id);
        }
      }
      onPricingReconciliation?.({
        disposition: added === 0 ? "explicit_non_numeric" : raw > 0 ? "raw" : "normalized",
        reason_code: added === 0 ? "non_numeric_price_row" : "tiered_model_price_row",
        sample: label,
      });
    }
  });
  if (tokenTables === 0) throw new Error("Databricks tiered token pricing tables are missing");
  for (const model of inputModels) {
    const parsed = models.find(({ uid }) => uid === model.uid);
    if (parsed !== undefined) model.raw_price_facts.push(...parsed.raw_price_facts);
    for (const value of rates.get(model.model_id)?.values() ?? [])
      add(targetRates, model.model_id, value);
  }
  return exactPriority;
}

function openPrices(
  models: ProviderModel[],
  body: string,
  sourceId: string,
  rates: Map<string, Map<string, SourcePriceFact>>,
  prioritySupport: ReadonlyMap<string, SourcePriceFact["conditions"]>,
  onPricingReconciliation?: (item: PricingReconciliationItem) => void,
): Set<string> {
  const $ = load(body);
  const tiered = tieredPrices(models, $, sourceId, rates, prioritySupport, onPricingReconciliation);
  if (tiered !== undefined) return tiered;
  const table = $("main table").first();
  if (table.length === 0) throw new Error("Databricks open-model pricing table is missing");
  const headers = table
    .find("thead th")
    .map((_index, element) => text($(element).text()))
    .get();
  if (
    headers.map((value) => value.replace(/\s/g, "")).join("|") !==
    "Model|Pay-Per-Token|ProvisionedThroughput|DBU/Minputtokens|DBU/Moutputtokens|DBU/Mcachereadtokens|DBU/hour(entrycapacity)|DBU/hour(scalingcapacity)"
  )
    throw new Error("Databricks open-model pricing table changed shape");
  const exactPriority = new Set<string>();
  for (const values of rows($, table, headers.length)) {
    const label = values[0];
    if (label === undefined) continue;
    const priority = /\s+\(Priority\)$/i.test(label);
    const normalizedLabel = label.replace(/\s+\(Priority\)$/i, "");
    const targets = matched(models, normalizedLabel, true);
    if (targets.length === 0) {
      onPricingReconciliation?.({
        disposition: "excluded",
        reason_code: "price_row_outside_reviewed_catalog",
        sample: label,
      });
      continue;
    }
    let added = 0;
    for (const model of targets) {
      const priorityConditions = prioritySupport.get(model.model_id);
      let payPerTokenConditions: SourcePriceFact["conditions"] = { service_tier: "standard" };
      if (priority) {
        payPerTokenConditions = priorityConditions ?? { service_tier: "priority" };
        if (priorityConditions === undefined)
          onPricingReconciliation?.({
            disposition: "normalized",
            reason_code: "priority_price_without_support_listing",
            sample: model.model_id,
          });
      }
      const embedding = model.tasks.includes("embeddings");
      const input = rate(
        embedding ? "embedding" : "input_text",
        values[1] ?? "",
        "million_tokens",
        sourceId,
        "DBU / M input tokens",
        payPerTokenConditions,
      );
      const output = rate(
        "output_text",
        values[2] ?? "",
        "million_tokens",
        sourceId,
        "DBU / M output tokens",
        payPerTokenConditions,
      );
      const cacheRead = rate(
        "cache_read_text",
        values[3] ?? "",
        "million_tokens",
        sourceId,
        "DBU / M cache read tokens",
        payPerTokenConditions,
      );
      for (const value of [input, output, cacheRead])
        if (value !== undefined) {
          add(rates, model.model_id, value);
          added += 1;
        }
      if (priority && added > 0) exactPriority.add(model.model_id);
    }
    onPricingReconciliation?.({
      disposition: added > 0 ? "normalized" : "explicit_non_numeric",
      reason_code: added > 0 ? "open_model_price_row" : "non_numeric_price_row",
      sample: label,
    });
  }
  const accountBoundary = text($("main").text());
  if (!/committed-use discounts or custom requirements/i.test(accountBoundary))
    throw new Error("Databricks account-specific pricing boundary changed");
  onPricingReconciliation?.({
    disposition: "excluded",
    reason_code: "account_specific_discount",
    sample: "Committed-use discount or custom requirements",
  });
  return exactPriority;
}

function endpoint(value: string): string {
  return (
    value
      .toLowerCase()
      .replace(/\s*\/\s*/g, " or ")
      .match(/[a-z0-9]+/g)
      ?.join("_") ?? "unknown"
  );
}

function contextConditions(value: string, hasLongTier: boolean): SourcePriceFact["conditions"] {
  const normalized = value.toLowerCase();
  const contextTier = normalized.startsWith("short")
    ? "short"
    : normalized.startsWith("long")
      ? "long"
      : "all";
  return {
    context_tier: contextTier,
    ...(normalized.includes(">200k")
      ? { context_min_tokens: 200_001 }
      : contextTier === "short" && hasLongTier
        ? { context_max_tokens: 200_000 }
        : {}),
  };
}

function promotional(
  value: SourcePriceFact,
  factor: string,
  until: string,
  reason: string,
): SourcePriceFact {
  const conditions = { ...value.conditions };
  delete conditions.effective_from;
  return {
    ...value,
    price: multiplyDecimal(value.price, factor),
    conditions: {
      ...conditions,
      effective_until: until,
    },
    derived: true,
    derivation: reason,
  };
}

function nextDate(value: string): string {
  const result = new Date(`${value}T00:00:00Z`);
  result.setUTCDate(result.getUTCDate() + 1);
  return result.toISOString().slice(0, 10);
}

function equalRates(
  left: Map<string, SourcePriceFact>,
  right: Map<string, SourcePriceFact>,
): boolean {
  return (
    left.size === right.size &&
    [...left].every(([key, value]) => {
      const other = right.get(key);
      return other !== undefined && decimalsEqual(value.price, other.price);
    })
  );
}

function applyPriceNotes(
  $: Document,
  models: ProviderModel[],
  rates: Map<string, Map<string, SourcePriceFact>>,
  pricedModels: Set<string>,
  starred: Set<string>,
  onPricingReconciliation?: (item: PricingReconciliationItem) => void,
): void {
  const notes = $("main p, main li")
    .map((_index, element) => text($(element).text()))
    .get()
    .join("\n");
  const covered = new Set<string>();
  const launch = notes.match(
    /The (.+?) DBU rates shown here reflect .*? pricing, in effect through ([A-Z][a-z]+ \d{1,2}, \d{4})\. Afterwards, the standard .*? equivalent to (.+?) DBU rates/i,
  );
  if (launch !== null) {
    const targetLabel = launch[1];
    const until = date(launch[2] ?? "");
    const standardLabel = launch[3];
    if (targetLabel === undefined || until === undefined || standardLabel === undefined)
      throw new Error("Databricks launch-pricing note changed");
    const targets = matched(models, targetLabel, true);
    const standards = matched(models, standardLabel, true);
    const standardRates = standards.map((model) => rates.get(model.model_id));
    const standard = standardRates[0];
    if (
      targets.length === 0 ||
      standards.length === 0 ||
      standard === undefined ||
      standardRates.some((values) => values === undefined || !equalRates(values, standard))
    )
      throw new Error(
        `Databricks launch-pricing models or rates changed for ${targetLabel} or ${standardLabel}`,
      );
    for (const target of targets) {
      const launchRates = rates.get(target.model_id);
      if (launchRates === undefined)
        throw new Error("Databricks launch-pricing target omitted rates");
      rates.delete(target.model_id);
      for (const value of launchRates.values())
        add(rates, target.model_id, {
          ...value,
          conditions: { ...value.conditions, effective_until: until },
          raw_validity: launch[0],
        });
      for (const value of standard.values())
        add(rates, target.model_id, {
          ...value,
          conditions: { ...value.conditions, effective_from: nextDate(until) },
          raw_validity: launch[0],
          derived: true,
          derivation: `${targetLabel} standard rate = published ${standardLabel} rate`,
        });
      covered.add(target.model_id);
    }
    onPricingReconciliation?.({
      disposition: "normalized",
      reason_code: "launch_price_note",
      sample: targetLabel,
    });
  }

  const discount = notes.match(
    /DBU rates for these (.+?) models do not include a promotional discount of (\d+)%.*?promotion expires on ([A-Z][a-z]+ \d{1,2}, \d{4})/i,
  );
  if (discount !== null) {
    const family = identity(discount[1] ?? "");
    const percent = Number(discount[2]);
    const until = date(discount[3] ?? "");
    if (
      family.length === 0 ||
      !Number.isInteger(percent) ||
      percent <= 0 ||
      percent >= 100 ||
      until === undefined
    )
      throw new Error("Databricks promotional-pricing note changed");
    const promoted = models.filter(
      (model) =>
        pricedModels.has(model.model_id) &&
        family.every((token) => identity(model.name).includes(token)),
    );
    if (promoted.length === 0) throw new Error("Databricks promotional-pricing models changed");
    const factor = scaleDecimal(String(100 - percent), -2);
    for (const model of promoted) {
      const published = rates.get(model.model_id);
      if (published === undefined)
        throw new Error("Databricks promotional-pricing model omitted rates");
      rates.delete(model.model_id);
      for (const value of published.values()) {
        const quoted = { ...value, raw_validity: discount[0] };
        add(rates, model.model_id, {
          ...quoted,
          conditions: { ...value.conditions, effective_from: nextDate(until) },
        });
        add(
          rates,
          model.model_id,
          promotional(quoted, factor, until, `${value.meter} = published DBU rate × ${factor}`),
        );
      }
      covered.add(model.model_id);
    }
    onPricingReconciliation?.({
      disposition: "normalized",
      reason_code: "promotional_discount_note",
      sample: family.join(" "),
    });
  }

  const uncovered = [...starred].filter((id) => !covered.has(id));
  if (uncovered.length > 0)
    throw new Error(`Databricks pricing notes omitted starred models: ${uncovered.join(", ")}`);
}

function partnerPrices(
  models: ProviderModel[],
  body: string,
  sourceId: string,
  rates: Map<string, Map<string, SourcePriceFact>>,
  prioritySupport: ReadonlyMap<string, SourcePriceFact["conditions"]>,
  onPricingReconciliation?: (item: PricingReconciliationItem) => void,
): Set<string> {
  const $ = load(body);
  const tiered = tieredPrices(models, $, sourceId, rates, prioritySupport, onPricingReconciliation);
  if (tiered !== undefined) return tiered;
  const tables = $("main table");
  if (tables.length < 3 || tables.length > 4)
    throw new Error("Databricks partner pricing tables changed shape");
  const providers = new Set<string>();
  const requiredProviders = new Set(["OpenAI", "Anthropic", "Google"]);
  const pricedModels = new Set<string>();
  const starred = new Set<string>();
  tables.each((_tableIndex, tableElement) => {
    const tableRows = rows($, $(tableElement), 8);
    const provider = tableRows[0]?.[0];
    if (
      provider !== "OpenAI" &&
      provider !== "Anthropic" &&
      provider !== "Google" &&
      provider !== "SpacexAI"
    )
      throw new Error("Databricks partner pricing group changed");
    providers.add(provider);
    const values = tableRows.filter((row) => row.length === 8 && new Set(row).size > 1);
    const long = new Set(
      values.filter((row) => row[2]?.includes(">200k")).map((row) => row[0] ?? ""),
    );
    for (const row of values) {
      const label = row[0];
      if (label === undefined) continue;
      const targets = matched(models, label, true);
      if (targets.length === 0) {
        onPricingReconciliation?.({
          disposition: "excluded",
          reason_code: "price_row_outside_reviewed_catalog",
          sample: label,
        });
        continue;
      }
      let added = 0;
      for (const model of targets) {
        pricedModels.add(model.model_id);
        if (label.includes("*")) starred.add(model.model_id);
        const common = {
          endpoint: endpoint(row[1] ?? ""),
          service_tier: "standard",
          ...contextConditions(row[2] ?? "", long.has(label)),
        };
        const valuesToAdd = [
          rate("input_text", row[3] ?? "", "million_tokens", sourceId, "DBU / 1M Tokens", common),
          rate("output_text", row[4] ?? "", "million_tokens", sourceId, "DBU / 1M Tokens", common),
          rate(
            "cache_write_text",
            row[5] ?? "",
            "million_tokens",
            sourceId,
            "DBU / 1M Tokens",
            common,
          ),
          rate(
            "cache_read_text",
            row[6] ?? "",
            "million_tokens",
            sourceId,
            "DBU / 1M Tokens",
            common,
          ),
        ].flatMap((value) => (value === undefined ? [] : [value]));
        for (const value of valuesToAdd) {
          add(rates, model.model_id, value);
          added += 1;
        }
      }
      onPricingReconciliation?.({
        disposition: added > 0 ? "normalized" : "explicit_non_numeric",
        reason_code: added > 0 ? "partner_model_price_row" : "non_numeric_price_row",
        sample: label,
      });
    }
  });
  if (providers.size !== tables.length)
    throw new Error("Databricks partner pricing groups changed");
  if ([...requiredProviders].some((provider) => !providers.has(provider)))
    throw new Error("Databricks partner pricing groups omitted a required provider");
  applyPriceNotes($, models, rates, pricedModels, starred, onPricingReconciliation);
  const accountBoundary = text($("main").text());
  if (!/committed-use discounts or custom requirements/i.test(accountBoundary))
    throw new Error("Databricks account-specific pricing boundary changed");
  onPricingReconciliation?.({
    disposition: "excluded",
    reason_code: "account_specific_discount",
    sample: "Committed-use discount or custom requirements",
  });
  return new Set();
}

function priorityModels(
  models: ProviderModel[],
  body: string,
): Map<string, SourcePriceFact["conditions"]> {
  const $ = load(body);
  const main = text($("main").text());
  if (
    !/service_tier parameter set to "priority"/i.test(main) ||
    !/requests are served at standard pay-per-token availability and billed at standard pay-per-token rates/i.test(
      main,
    )
  )
    throw new Error("Databricks priority request or fallback contract changed");
  const catalog = new Map(models.map((model) => [model.model_id, model]));
  const support = new Map<string, SourcePriceFact["conditions"]>();
  $("main table").each((_tableIndex, table) => {
    const header = $(table)
      .find("thead th")
      .map((_index, cell) => text($(cell).text()))
      .get()
      .join("|");
    if (
      header !== "Provider|Model|Endpoint name|Notes" &&
      header !== "Provider|Model|Endpoint or model service name|Notes"
    )
      return;
    $(table)
      .find("tbody tr")
      .each((_rowIndex, row) => {
        const cells = $(row).children("td");
        const ids = addressIds($, cells.eq(2));
        const note = text(cells.eq(3).text());
        const service = text(cells.eq(2).text());
        if (
          !ids.length &&
          /^system\.ai\.[a-z0-9-]+$/u.test(service) &&
          note === "Query through Unity Gateway."
        ) {
          if (!catalog.has(service)) return;
          ids.push(service);
        }
        if (ids.length !== 1) throw new Error("Databricks priority row omitted its endpoint ID");
        const id = ids[0];
        if (id === undefined || !catalog.has(id))
          throw new Error(`Databricks priority table named unknown catalog model ${id ?? ""}`);
        const conditions: SourcePriceFact["conditions"] = {
          service_tier: "priority",
          ...(/global endpoint only/i.test(note) ? { endpoint: "global" } : {}),
          ...(/ap-south-1 region/i.test(note) ? { region: "ap_south_1" } : {}),
        };
        const current = support.get(id);
        if (current !== undefined && JSON.stringify(current) !== JSON.stringify(conditions))
          throw new Error(`Databricks priority model conditions conflict for ${id}`);
        support.set(id, conditions);
      });
  });
  const minimum = Math.max(1, Math.min(10, Math.floor(models.length / 4)));
  assertItemCount("Databricks priority model IDs", support.size, minimum, models.length);
  return support;
}

function applyPriorityPricing(
  models: ProviderModel[],
  support: ReadonlyMap<string, SourcePriceFact["conditions"]>,
  exact: ReadonlySet<string>,
  sourceId: string,
  onPricingReconciliation?: (item: PricingReconciliationItem) => void,
): void {
  const byId = new Map(models.map((model) => [model.model_id, model]));
  for (const [id, conditions] of support) {
    if (exact.has(id)) {
      onPricingReconciliation?.({
        disposition: "normalized",
        reason_code: "priority_price_row",
        sample: id,
      });
      continue;
    }
    const model = byId.get(id);
    if (model === undefined) throw new Error(`Databricks priority model disappeared: ${id}`);
    model.raw_price_facts.push({
      term_key: "priority_pay_per_token",
      impact: "base_price",
      reason: "unknown_amount",
      conditions,
      source_ref: sourceId,
      raw: {
        label: "Priority pay-per-token",
        fragment:
          "Priority requires no capacity commitment and is billed at a higher per-token rate than standard. Capacity fallback is billed at standard rates.",
      },
    });
    onPricingReconciliation?.({
      disposition: "raw",
      reason_code: "priority_amount_not_published",
      sample: id,
    });
  }
}

interface ImagePassThroughPrice {
  input: string;
  outputText: string;
  outputImage: string;
}

function imagePassThroughPrice($: Document, googleId: string): ImagePassThroughPrice {
  const modelSection = $(".models-section").filter((_index, element) =>
    $(element)
      .find("h2, .heading-group code")
      .toArray()
      .some(
        (heading) =>
          $(heading).attr("id") === googleId ||
          (heading.tagName === "code" && $(heading).text() === googleId),
      ),
  );
  if (modelSection.length !== 1)
    throw new Error(`Google pass-through pricing section changed for ${googleId}`);
  const panels = modelSection.nextUntil(".models-section");
  const standard = panels
    .filter("section")
    .add(panels.find("section"))
    .filter((_index, section) => text($(section).find("h3").first().text()) === "Standard");
  if (standard.length !== 1)
    throw new Error(`Google standard pass-through price changed for ${googleId}`);
  const table = standard.find("table.pricing-table");
  const headers = table
    .find("thead th")
    .map((_index, cell) => text($(cell).text()))
    .get();
  if (
    table.length !== 1 ||
    ![
      "|Free Tier|Paid Tier, per 1M tokens in USD",
      "Feature|Free Tier|Paid Tier, per 1M tokens in USD",
    ].includes(headers.join("|"))
  )
    throw new Error(`Google pass-through pricing table changed for ${googleId}`);
  const values = new Map<string, string>();
  table.find("tbody tr").each((_index, row) => {
    const cells = $(row).children("td");
    const label = text(cells.eq(0).text());
    if (values.has(label)) throw new Error(`Google pass-through pricing repeated ${label}`);
    values.set(label, text(cells.eq(2).text()));
  });
  const input = decimal(
    values.get("Input price")?.match(/^\$((?:0|[1-9]\d*)(?:\.\d+)?) \(text\s*\/\s*image\)/i)?.[1] ??
      "",
  );
  const output = values.get("Output price") ?? "";
  const outputText = decimal(
    output.match(/\$((?:0|[1-9]\d*)(?:\.\d+)?) \(text and thinking\)/i)?.[1] ?? "",
  );
  const outputImage = decimal(output.match(/\$((?:0|[1-9]\d*)(?:\.\d+)?) \(images\)/i)?.[1] ?? "");
  if (input === undefined || outputText === undefined || outputImage === undefined)
    throw new Error(`Google pass-through prices were not machine-readable for ${googleId}`);
  return { input, outputText, outputImage };
}

function applyImagePassThroughPricing(
  models: ProviderModel[],
  catalogBody: string,
  pricingBody: string,
  sourceId: string,
  rates: Map<string, Map<string, SourcePriceFact>>,
  onPricingReconciliation?: (item: PricingReconciliationItem) => void,
): void {
  const catalog = load(catalogBody);
  const markdown = geminiStudioMarkdown(pricingBody);
  const pricing = load(markdown === undefined ? pricingBody : studioPriceMarkup(markdown));
  const byId = new Map(models.map((model) => [model.model_id, model]));
  const targets = [
    ["databricks-gemini-3-1-flash-image", "gemini-3.1-flash-image"],
    ["databricks-gemini-3-pro-image", "gemini-3-pro-image"],
  ] as const;
  for (const [id, googleId] of targets) {
    const model = byId.get(id);
    if (model === undefined) throw new Error(`Databricks catalog omitted image model ${id}`);
    const heading = catalog("main h2").filter((_index, element) =>
      catalog(element).nextUntil("h2").text().includes(`Endpoint name: ${id}`),
    );
    const section = heading.nextUntil("h2");
    const hrefs = section
      .find("a[href]")
      .map((_index, element) => catalog(element).attr("href") ?? "")
      .get();
    const expected = `https://ai.google.dev/gemini-api/docs/pricing#${googleId}`;
    const content = text(section.text());
    if (
      heading.length !== 1 ||
      !hrefs.includes(expected) ||
      !/Google uses pass-through pricing for this model/i.test(content) ||
      !/only available through Foundation Model APIs pay-per-token/i.test(content)
    )
      throw new Error(`Databricks image pass-through contract changed for ${id}`);
    const price = imagePassThroughPrice(pricing, googleId);
    const conditions = { endpoint: "global", service_tier: "standard" } as const;
    const values: [SourcePriceFact["meter"], string][] = [
      ["input_text", price.input],
      ["input_image", price.input],
      ["output_text", price.outputText],
      ["output_image", price.outputImage],
    ];
    for (const [meter, amount] of values)
      add(rates, id, {
        meter,
        price: amount,
        currency: "USD",
        unit: "million_tokens",
        conditions,
        source_ref: sourceId,
        derived: false,
        raw_price: `$${amount}`,
        raw_unit: "Google pass-through price per 1M tokens",
      });
    onPricingReconciliation?.({
      disposition: "normalized",
      reason_code: "official_pass_through_price",
      sample: id,
    });
  }
}

function applyLifecycle(models: ProviderModel[], body: string, observedAt: string): void {
  const $ = load(body);
  const endpoints = models.filter(
    (m) => m.status !== "unknown" && !m.model_id.startsWith("system.ai."),
  );
  const services = models.filter((m) => m.model_id.startsWith("system.ai."));
  const seen = new Set<string>();
  $("main table").each((_tableIndex, table) => {
    const headers = $(table)
      .find("thead th")
      .map((_index, element) => text($(element).text()))
      .get();
    if (headers[0] !== "Partner model" && headers[0] !== "Open model") return;
    $(table)
      .find("tbody tr")
      .each((_rowIndex, row) => {
        const values = $(row)
          .children("td")
          .map((_index, cell) => text($(cell).text()))
          .get();
        const label = values[0];
        const retirement = values[1];
        if (label === undefined || retirement === undefined) return;
        const key = `${label}:${retirement}`;
        if (seen.has(key)) return;
        seen.add(key);
        const payPerToken = retirement.match(/Pay-per-token:\s*([A-Z][a-z]+ \d{1,2}, \d{4})/)?.[1];
        if (payPerToken === undefined) return;
        const announcedRetirement = date(payPerToken);
        if (announcedRetirement === undefined)
          throw new Error(`Databricks lifecycle contains an invalid retirement date for ${label}`);
        const redirectDate = (values[2] ?? "").match(
          /between [A-Z][a-z]+ \d{1,2}, \d{4} and ([A-Z][a-z]+ \d{1,2}, \d{4}), API calls .* temporarily redirected/i,
        )?.[1];
        const redirectEnd = redirectDate === undefined ? undefined : date(redirectDate);
        if (redirectDate !== undefined && redirectEnd === undefined)
          throw new Error(`Databricks lifecycle contains an invalid redirect date for ${label}`);
        const retiredAt = redirectEnd ?? announcedRetirement;
        const replacements = (values[2] ?? "").replace(/\. To allow.*$/i, "").split(/\s+or\s+/i);
        for (const family of [endpoints, services]) {
          for (const model of matched(family, label, false)) {
            model.retired_at = retiredAt;
            model.status = retiredAt <= observedAt.slice(0, 10) ? "retired" : "deprecated";
            const targets = replacements.flatMap((value) => {
              const same = matched(family, value, false);
              // A Gateway-only successor has no usable serving endpoint.
              return same.length || family === services ? same : matched(services, value, false);
            });
            model.replacement_model_ids = [...new Set(targets.map((t) => t.model_id))].sort();
          }
        }
      });
  });
}

function applyOutputLimits(models: ProviderModel[], body: string): void {
  const $ = load(body);
  $("main table").each((_tableIndex, table) => {
    const headers = $(table)
      .find("thead th")
      .map((_index, element) => text($(element).text()))
      .get();
    if (headers.join("|") !== "Model|Output token limit") return;
    $(table)
      .find("tbody tr")
      .each((_rowIndex, row) => {
        const values = $(row)
          .children("td")
          .map((_index, cell) => text($(cell).text()))
          .get();
        const limit = values[1] === undefined ? undefined : count(values[1]);
        if (values[0] === undefined || limit === undefined) return;
        for (const model of matched(models, values[0], false))
          if (model.limits.max_output_tokens === undefined) model.limits.max_output_tokens = limit;
      });
  });
}

function applyReleases(models: ProviderModel[], body: string): void {
  const $ = load(body, { xmlMode: true });
  let observed = 0;
  $("item").each((_itemIndex, item) => {
    const published = new Date($(item).find("pubDate").text());
    if (Number.isNaN(published.valueOf())) return;
    const released = published.toISOString().slice(0, 10);
    const description = load($(item).find("description").text());
    const summary = text(description.root().text());
    if (!/Model Serving now supports (?!function calling|structured output)/i.test(summary)) return;
    description("a[href]").each((_linkIndex, link) => {
      const href = description(link).attr("href");
      if (!href?.includes("/machine-learning/foundation-model-apis/supported-models#")) return;
      const label = text(description(link).text());
      for (const model of matched(models, label, false)) {
        if (model.release_date === undefined || released < model.release_date)
          model.release_date = released;
        observed += 1;
      }
    });
  });
  if (observed === 0) throw new Error("Databricks release feed contained no matching models");
}

function applyUnityReleases(
  models: ProviderModel[],
  body: string,
  anchors: ReadonlyMap<string, string>,
): void {
  const $ = load(body);
  let observed = 0;
  $("main h2, main h3").each((_index, heading) => {
    const name = text($(heading).text()).match(/^(.+) is now available on Unity Gateway$/i)?.[1];
    if (!name) return;
    const announced = matched(models, name, false);
    const scope = $(heading).nextUntil(":header");
    const dateText = text(scope.filter("p").first().text());
    if (!/^[A-Z][a-z]+ \d{1,2}, \d{4}$/.test(dateText)) return;
    const released = date(dateText);
    if (released === undefined) return;
    scope.find("a[href]").each((_i, link) => {
      const href = $(link).attr("href") ?? "";
      const url = new URL(href, "https://docs.databricks.com");
      if (
        url.origin !== "https://docs.databricks.com" ||
        url.pathname !== "/aws/en/machine-learning/foundation-model-apis/supported-models" ||
        !url.hash
      )
        return;
      for (const model of matched(announced, text($(link).text()), false)) {
        if (anchors.get(url.hash.slice(1)) !== model.model_id) continue;
        if (model.release_date === undefined || released < model.release_date)
          model.release_date = released;
        observed++;
      }
    });
  });
  if (observed === 0)
    throw new Error("Databricks Unity release notes contained no owned model launch");
}

export function parseDatabricksCatalog(input: Input): SourceParseResult {
  const bundle = linkedBundleSchema.parse(JSON.parse(input.body));
  const apiReference = document(
    bundle,
    "/aws/en/machine-learning/foundation-model-apis/api-reference",
  );
  const { models, anchors, alternate } = parseModels({ ...input, body: bundle.index.body });
  const addresses = [...models, ...alternate];
  try {
    const calling = document(bundle, "/aws/en/machine-learning/model-serving/function-calling");
    if (calling !== undefined) applyFunctionCalling(models, calling);
  } catch {
    input.onContractFinding?.(contractExtensionEvidence(["/documents/function-calling"]));
  }
  const modelTypes = document(
    bundle,
    "/aws/en/machine-learning/model-serving/score-foundation-models",
  );
  if (apiReference !== undefined && modelTypes !== undefined) {
    try {
      applyApiSupport(addresses, modelTypes, apiReference);
    } catch {
      input.onContractFinding?.(contractExtensionEvidence(["/documents/api-support"]));
    }
  }
  const regions =
    document(bundle, "/aws/en/unity-gateway/model-region-availability") ??
    document(bundle, "/aws/en/machine-learning/model-serving/foundation-model-overview");
  if (regions !== undefined) applyBatch(addresses, regions, input);
  const lifecycle = document(bundle, "/aws/en/machine-learning/retired-models-policy");
  if (lifecycle !== undefined) applyLifecycle(addresses, lifecycle, input.observedAt);
  const limits = document(bundle, "/aws/en/machine-learning/foundation-model-apis/limits");
  if (limits !== undefined) applyOutputLimits(models, limits);
  const releases = document(bundle, "/aws/en/feed.xml");
  if (releases !== undefined) applyReleases(models, releases);
  try {
    const unity = document(bundle, "/aws/en/release-notes/unity-gateway/");
    if (unity !== undefined) applyUnityReleases(models, unity, anchors);
  } catch {
    input.onContractFinding?.(contractExtensionEvidence(["/documents/unity-releases"]));
  }
  const priorityBody = document(
    bundle,
    "/aws/en/machine-learning/foundation-model-apis/priority-mode",
  );
  let priority = new Map<string, SourcePriceFact["conditions"]>();
  if (priorityBody !== undefined) {
    try {
      priority = priorityModels(models, priorityBody);
    } catch {
      input.onContractFinding?.(contractExtensionEvidence(["/documents/priority-mode"]));
    }
  }
  const rates = new Map<string, Map<string, SourcePriceFact>>();
  let exactPriority = new Set<string>();
  const open = document(bundle, "/product/pricing/foundation-model-serving");
  if (open !== undefined)
    try {
      exactPriority = openPrices(
        models,
        open,
        input.source.id,
        rates,
        priority,
        input.onPricingReconciliation,
      );
    } catch (error) {
      input.onPricingReconciliation?.({
        disposition: "unsupported",
        reason_code: "open_model_pricing_rejected",
        sample: error instanceof Error ? error.message : "Unknown open-model pricing error",
      });
    }
  const partner = document(bundle, "/product/pricing/proprietary-foundation-model-serving");
  if (partner !== undefined)
    try {
      for (const id of partnerPrices(
        models,
        partner,
        input.source.id,
        rates,
        priority,
        input.onPricingReconciliation,
      ))
        exactPriority.add(id);
    } catch (error) {
      input.onPricingReconciliation?.({
        disposition: "unsupported",
        reason_code: "partner_model_pricing_rejected",
        sample: error instanceof Error ? error.message : "Unknown partner-model pricing error",
      });
    }
  const google = document(bundle, "/docs/pricing") ?? document(bundle, "/gemini-api/docs/pricing");
  if (google !== undefined)
    try {
      applyImagePassThroughPricing(
        models,
        bundle.index.body,
        google,
        input.source.id,
        rates,
        input.onPricingReconciliation,
      );
    } catch (error) {
      input.onPricingReconciliation?.({
        disposition: "unsupported",
        reason_code: "pass_through_pricing_rejected",
        sample: error instanceof Error ? error.message : "Unknown pass-through pricing error",
      });
    }
  applyPriorityPricing(
    models,
    priority,
    exactPriority,
    input.source.id,
    input.onPricingReconciliation,
  );
  const result: ProviderModel[] = models.map((model) => {
    const pricing = [...(rates.get(model.model_id)?.values() ?? [])].sort((left, right) =>
      `${left.meter}:${JSON.stringify(left.conditions)}`.localeCompare(
        `${right.meter}:${JSON.stringify(right.conditions)}`,
      ),
    );
    return {
      ...model,
      capabilities: {
        ...model.capabilities,
        prompt_cache: pricing.some((value) => value.meter.startsWith("cache_"))
          ? true
          : model.capabilities.prompt_cache,
      },
      pricing_state: pricing.length > 0 ? "numeric" : "unknown",
      price_facts: pricing,
    };
  });
  const pricingInputs =
    apiReference === undefined
      ? []
      : extractDatabricksPricingInputs(
          apiReference,
          input.source.id,
          input.onContractFinding,
          input.onPricingReconciliation,
        );
  return {
    models: [...result, ...alternate].sort((a, b) => a.uid.localeCompare(b.uid)),
    pricing_inputs: pricingInputs,
    inference_prices: result
      .filter((model) => model.price_facts.length + model.raw_price_facts.length > 0)
      .map((model) => ({
        model_id: model.model_id,
        model_ref: model.uid,
        offer_key: "pay-per-token",
        source_ref: input.source.id,
        fixed_selectors: [],
        evidence: [
          {
            source_ref: input.source.id,
            locator: {
              kind: "provider_key" as const,
              value: `${model.model_id.startsWith("system.ai.") ? "Model service name" : "Endpoint name"}: ${model.model_id}`,
            },
          },
        ],
      })),
  };
}

function apiTask(value: string | undefined): {
  operation?: ProviderModel["tasks"][number];
  modalities: ProviderModel["modalities"];
} {
  if (value?.toLowerCase().includes("embedding"))
    return { operation: "embeddings", modalities: { input: ["text"], output: ["embedding"] } };
  if (/\b(?:chat|completions?|responses?)\b/i.test(value ?? ""))
    return { operation: "text_generation", modalities: { input: ["text"], output: ["text"] } };
  return { modalities: { input: [], output: [] } };
}

export function parseDatabricksApi(input: Input): SourceParseResult {
  const list = endpointListSchema.parse(JSON.parse(input.body));
  const endpoints = recognizeItems({
    label: "Databricks serving endpoint",
    items: list.endpoints,
    schema: endpointSchema,
    modelId: "name",
  });
  return {
    models: endpoints.map((endpoint, index) => {
      const task = apiTask(endpoint.task);
      const model = baseModel({
        providerId: input.provider.id,
        id: endpoint.name,
        name: endpoint.name,
        sourceId: input.source.id,
        observedAt: input.observedAt,
      });
      const native =
        endpoint.endpoint_type === "FOUNDATION_MODEL_API" && endpoint.capabilities !== undefined
          ? z.record(z.string(), z.unknown()).safeParse(endpoint.capabilities)
          : undefined;
      const report = (field: string) =>
        input.onContractFinding?.(
          contractExtensionEvidence([`/endpoints/${index}/capabilities${field}`]),
        );
      if (native && !native.success) report("");
      const positive = (field: string) => {
        const value = native?.success ? native.data[field] : undefined;
        if (value !== undefined && typeof value !== "boolean") report(`/${field}`);
        return value === true;
      };
      if (positive("function_calling")) model.capabilities.tool_call = true;
      return {
        ...model,
        tasks: task.operation === undefined ? [] : [task.operation],
        modalities: {
          input: [
            ...new Set<Modality>([
              ...task.modalities.input,
              ...(positive("image_input") ? ["image" as const] : []),
            ]),
          ],
          output: [
            ...new Set<Modality>([
              ...task.modalities.output,
              ...(positive("image_output") ? ["image" as const] : []),
            ]),
          ],
        },
        scope: "runtime_observation",
      };
    }),
  };
}
