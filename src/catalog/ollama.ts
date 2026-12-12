import { load } from "cheerio";
import { z } from "zod";
import { modelIdSchema } from "./identity.ts";
import { markdownProse, markdownSection } from "./markdown.ts";
import { baseModel } from "./model.ts";
import type { SourceParseInput as ParseInput, SourceParseResult } from "./source-parse.ts";
import { extractOllamaPricingInputs } from "./ollama-accounting.ts";
import { applyOllamaPublicPricing, ollamaPricingUrl } from "./ollama-pricing.ts";
import { publishedRate } from "./pricing.ts";
import type { ParsedProviderModel as ProviderModel, SourcePriceFact } from "./pricing-source.ts";
import {
  assertItemCount,
  contractExtensionEvidence,
  recognizeItems,
  zodContractEvidence,
} from "./source-contract.ts";
import { classifyModelTasks, orderedTasks } from "./task.ts";
import { type Modality, type ModelTask, unknownCapabilities } from "./schema.ts";

const badgeSchema = z.enum([
  "audio",
  "cloud",
  "decision",
  "embedding",
  "thinking",
  "tools",
  "vision",
]);
const capabilitySchema = z.enum([
  "audio",
  "completion",
  "decision",
  "embedding",
  "image",
  "insert",
  "thinking",
  "tools",
  "vision",
]);
const thinkingSchema = z.object({
  values: z.array(z.union([z.boolean(), z.string().min(1)])).min(1),
  default: z.union([z.boolean(), z.string().min(1)]),
});
const listItemSchema = z.object({ model: modelIdSchema }).passthrough();
const listSchema = z.object({ models: z.array(z.unknown()) }).passthrough();
const detailSchema = z
  .object({
    model: modelIdSchema,
    status: z.union([z.literal(200), z.literal(404), z.literal(410)]),
    body: z.unknown(),
  })
  .passthrough();
const pageEntrySchema = z
  .object({ model: modelIdSchema, url: z.url(), body: z.unknown() })
  .passthrough();
const documentSchema = z.object({ url: z.url(), body: z.string().min(1) }).passthrough();
const pageRateSchema = z
  .object({
    billing_period: z
      .string()
      .regex(/^[a-z][a-z0-9_-]*$/)
      .optional(),
    input: z.unknown().optional(),
    cached: z.unknown().optional(),
    output: z.unknown().optional(),
  })
  .passthrough();
const pageCostSchema = z
  .object({ unit: z.literal("1M tokens"), variants: z.array(z.unknown()).min(1) })
  .passthrough();
const bundleSchema = z
  .object({
    list: z.unknown(),
    catalog: z.object({ url: z.url(), body: z.string() }).passthrough().optional(),
    pages: z.array(z.unknown()).default([]),
    details: z.array(z.unknown()).default([]),
    documents: z.array(z.unknown()).default([]),
  })
  .passthrough();

const months = new Map(
  ["Jan", "Feb", "Mar", "Apr", "May", "Jun", "Jul", "Aug", "Sep", "Oct", "Nov", "Dec"].map(
    (month, index) => [month, String(index + 1).padStart(2, "0")],
  ),
);
const fullMonths = new Map(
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
  ].map((month, index) => [month, String(index + 1).padStart(2, "0")]),
);

interface LibraryItem {
  id: string;
  localOnly: boolean;
  description?: string;
  badges: z.infer<typeof badgeSchema>[];
  updated?: string;
}

interface ListClaims {
  modified?: string;
}

interface ShowClaims {
  capabilities: Set<z.infer<typeof capabilitySchema>>;
  effortControl?: boolean;
  modelInfo: Record<string, unknown>;
  modified?: string;
  retirement?: string;
}

interface Retirement {
  date: string;
  replacement?: string;
}

const cloudFamily = "Ollama Cloud";
const libraryFamily = "Ollama Library";

function diagnostic(
  input: ParseInput,
  path: string,
  kind: "unknown_field" | "unknown_value" = "unknown_value",
): void {
  input.onContractFinding?.(contractExtensionEvidence([path], kind));
}

function recognizedRows<T>(
  input: ParseInput,
  items: readonly unknown[],
  schema: z.ZodType<T>,
  modelId: (item: unknown) => string | undefined,
): T[] {
  return recognizeItems({
    label: "Ollama rows",
    items,
    schema,
    modelId,
    skipInvalidItems: true,
    ...(input.onContractFinding === undefined ? {} : { onFinding: input.onContractFinding }),
  });
}

function rawModelId(value: unknown): string | undefined {
  if (value === null || typeof value !== "object") return;
  const model = Reflect.get(value, "model");
  return typeof model === "string" ? model : undefined;
}

function exactDate(value: string): string | undefined {
  const match = value.match(
    /^(Jan|Feb|Mar|Apr|May|Jun|Jul|Aug|Sep|Oct|Nov|Dec) (\d{1,2}), (\d{4}) \d{1,2}:\d{2} (?:AM|PM) UTC$/,
  );
  const month = match?.[1] === undefined ? undefined : months.get(match[1]);
  return match?.[2] === undefined || match[3] === undefined || month === undefined
    ? undefined
    : `${match[3]}-${month}-${match[2].padStart(2, "0")}`;
}

function englishDate(value: string): string | undefined {
  const match = value.match(/^([A-Z][a-z]+) (\d{1,2}), (\d{4})$/);
  const month = match?.[1] === undefined ? undefined : fullMonths.get(match[1]);
  return match?.[2] === undefined || match[3] === undefined || month === undefined
    ? undefined
    : `${match[3]}-${month}-${match[2].padStart(2, "0")}`;
}

function libraryItems(body: string, input: ParseInput): LibraryItem[] {
  const $ = load(body);
  const items = new Map<string, LibraryItem>();
  $('a[href^="/library/"]').each((index, element) => {
    const anchor = $(element);
    const match = anchor.attr("href")?.match(/^\/library\/([a-z0-9][a-z0-9._-]*)$/i);
    if (match?.[1] === undefined) return;
    const parsedId = modelIdSchema.safeParse(match[1]);
    if (!parsedId.success) return;
    const id = parsedId.data;
    const intro = anchor.children("div").first();
    const title = intro.find("h2").first().text().replace(/\s+/g, " ").trim();
    const description = (intro.children("p").first().text() || anchor.children("p").first().text())
      .replace(/\s+/g, " ")
      .trim();
    const badgeValues = anchor
      .find('span[class*="bg-indigo"], span[class*="bg-cyan"]')
      .map((_badgeIndex, badge) => $(badge).text().trim())
      .get();
    const badges = badgeValues.flatMap((value) => {
      const parsed = badgeSchema.safeParse(value);
      if (parsed.success) return [parsed.data];
      diagnostic(input, `/library/cards/${index}/badges`);
      return [];
    });
    const updateTitles = anchor
      .find("span[title]")
      .filter((_spanIndex, span) => $(span).text().includes("Updated"))
      .map((_spanIndex, span) => $(span).attr("title"))
      .get();
    const updated = updateTitles.length === 1 ? exactDate(updateTitles[0] ?? "") : undefined;
    if (title !== id) diagnostic(input, `/library/cards/${index}/title`);
    if (description === "") diagnostic(input, `/library/cards/${index}/description`);
    if (updateTitles.length > 0 && updated === undefined)
      diagnostic(input, `/library/cards/${index}/updated`);
    const labels = anchor
      .find("span")
      .map((_i, node) => $(node).text().trim())
      .get();
    const item: LibraryItem = {
      id,
      localOnly:
        title === id &&
        badges.length === badgeValues.length &&
        !labels.some((label) => /^cloud$/i.test(label)) &&
        labels.some((label) => /^[1-9]\d*\s+Tags?$/u.test(label)),
      badges: [...new Set(badges)],
      ...(description === "" ? {} : { description }),
      ...(updated === undefined ? {} : { updated }),
    };
    const previous = items.get(id);
    if (previous === undefined) items.set(id, item);
    else if (JSON.stringify(previous) !== JSON.stringify(item)) {
      previous.localOnly = false;
      diagnostic(input, `/library/cards/${index}/duplicate`);
    }
  });
  return [...items.values()].sort((left, right) => left.id.localeCompare(right.id));
}

function facts(
  item: LibraryItem,
): Pick<ProviderModel, "capabilities" | "modalities" | "service_families" | "tasks"> &
  Partial<Pick<ProviderModel, "description" | "updated_date">> {
  const badges = new Set(item.badges);
  const embedding = badges.has("embedding");
  const decision = badges.has("decision");
  const speech = new RegExp(
    `^${item.id.replace(/[.*+?^${}()|[\]\\]/g, "\\$&")} is [^.]{0,80}\\btext-to-speech (?:family|model)\\.`,
    "i",
  ).test(item.description ?? "");
  const input: Modality[] = ["text"];
  if (badges.has("vision")) input.push("image");
  if (badges.has("audio")) input.push("audio");
  const modalities: ProviderModel["modalities"] = {
    input,
    output: embedding ? ["embedding"] : decision ? [] : speech ? ["audio"] : ["text"],
  };
  return {
    ...(item.description === undefined ? {} : { description: item.description }),
    service_families: [libraryFamily],
    tasks: speech
      ? ["speech_synthesis"]
      : decision
        ? orderedTasks(embedding ? ["embeddings", "classification"] : ["classification"])
        : classifyModelTasks({
            modelId: item.id,
            name: item.id,
            rawType: embedding ? "embedding" : "language",
            modalities,
            fallback: embedding ? "embeddings" : "text_generation",
          }),
    modalities,
    capabilities: {
      ...unknownCapabilities(),
      reasoning: badges.has("thinking") ? true : "unknown",
      tool_call: badges.has("tools") ? true : "unknown",
      structured_output: decision ? true : "unknown",
    },
    ...(item.updated === undefined ? {} : { updated_date: item.updated }),
  };
}

function libraryModel(input: ParseInput, item: LibraryItem): ProviderModel {
  return {
    ...baseModel({
      providerId: input.provider.id,
      id: item.id,
      name: item.id,
      sourceId: input.source.id,
      observedAt: input.observedAt,
    }),
    ...facts(item),
    pricing_state: item.localOnly ? "not_applicable" : "unknown",
    status: "active",
  };
}

export function parseOllamaLibrary(input: ParseInput): SourceParseResult {
  if (input.source.extractor.kind !== "ollama-library")
    throw new Error("Invalid Ollama library extractor");
  const items = libraryItems(input.body, input);
  const { minModels, maxModels } = input.source.extractor;
  assertItemCount("Ollama library models", items.length, minModels, maxModels);
  return { models: items.map((item) => libraryModel(input, item)) };
}

function validDateTime(value: unknown): string | undefined {
  const parsed = z.iso.datetime({ offset: true }).safeParse(value);
  return parsed.success ? parsed.data : undefined;
}

function listClaims(input: ParseInput, item: z.infer<typeof listItemSchema>): ListClaims {
  const known = new Set([
    "name",
    "model",
    "remote_model",
    "remote_host",
    "modified_at",
    "size",
    "digest",
    "details",
    "capabilities",
  ]);
  for (const key of Object.keys(item))
    if (!known.has(key)) diagnostic(input, `/list/${key}`, "unknown_field");
  const name = Reflect.get(item, "name");
  if (name !== undefined && name !== item.model) diagnostic(input, "/list/name");
  const modified = validDateTime(Reflect.get(item, "modified_at"));
  if (Reflect.get(item, "modified_at") !== undefined && modified === undefined)
    diagnostic(input, "/list/modified_at");
  return modified === undefined ? {} : { modified };
}

function showClaims(input: ParseInput, id: string, raw: unknown): ShowClaims | undefined {
  if (raw === null || typeof raw !== "object") {
    diagnostic(input, "/show");
    return;
  }
  const known = new Set([
    "parameters",
    "license",
    "modified_at",
    "details",
    "template",
    "capabilities",
    "thinking",
    "model_info",
    "retirement_on",
  ]);
  for (const key of Object.keys(raw))
    if (!known.has(key)) diagnostic(input, `/show/${key}`, "unknown_field");
  const details = Reflect.get(raw, "details");
  const parent =
    details !== null && typeof details === "object"
      ? Reflect.get(details, "parent_model")
      : undefined;
  if (parent !== undefined && parent !== id) {
    diagnostic(input, "/show/details/parent_model");
    return;
  }
  if (details !== null && typeof details === "object") {
    const knownDetails = new Set([
      "parent_model",
      "format",
      "family",
      "families",
      "parameter_size",
      "quantization_level",
    ]);
    for (const key of Object.keys(details))
      if (!knownDetails.has(key)) diagnostic(input, `/show/details/${key}`, "unknown_field");
  }
  const rawCapabilities = Reflect.get(raw, "capabilities");
  const capabilities = new Set<z.infer<typeof capabilitySchema>>();
  if (Array.isArray(rawCapabilities))
    for (const value of rawCapabilities) {
      const parsed = capabilitySchema.safeParse(value);
      if (parsed.success) capabilities.add(parsed.data);
      else diagnostic(input, "/show/capabilities");
    }
  else if (rawCapabilities !== undefined) diagnostic(input, "/show/capabilities");
  const rawThinking = Reflect.get(raw, "thinking");
  const thinking = rawThinking === undefined ? undefined : thinkingSchema.safeParse(rawThinking);
  if (rawThinking !== undefined && !thinking?.success) diagnostic(input, "/show/thinking");
  const rawInfo = Reflect.get(raw, "model_info");
  const parsedInfo = z.record(z.string(), z.unknown()).safeParse(rawInfo);
  const modelInfo = parsedInfo.success ? parsedInfo.data : {};
  if (rawInfo !== undefined && !parsedInfo.success) diagnostic(input, "/show/model_info");
  const modified = validDateTime(Reflect.get(raw, "modified_at"));
  const retirement = validDateTime(Reflect.get(raw, "retirement_on"));
  if (Reflect.get(raw, "modified_at") !== undefined && modified === undefined)
    diagnostic(input, "/show/modified_at");
  if (Reflect.get(raw, "retirement_on") !== undefined && retirement === undefined)
    diagnostic(input, "/show/retirement_on");
  return {
    capabilities,
    ...(thinking?.success && thinking.data.values.some((value) => typeof value === "string")
      ? { effortControl: true }
      : {}),
    modelInfo,
    ...(modified === undefined ? {} : { modified }),
    ...(retirement === undefined ? {} : { retirement: retirement.slice(0, 10) }),
  };
}

function positiveInteger(info: Record<string, unknown>, key: string): number | undefined {
  const value = info[key];
  return typeof value === "number" && Number.isSafeInteger(value) && value > 0 ? value : undefined;
}

function latestDate(...values: (string | undefined)[]): string | undefined {
  const times = values.filter((value): value is string => value !== undefined).map(Date.parse);
  return times.length === 0 ? undefined : new Date(Math.max(...times)).toISOString().slice(0, 10);
}

function cloudModel(
  input: ParseInput,
  id: string,
  listed: ListClaims | undefined,
  show: ShowClaims | undefined,
  library: LibraryItem | undefined,
  retirement: Retirement | undefined,
): ProviderModel {
  const capabilities = show?.capabilities ?? new Set<z.infer<typeof capabilitySchema>>();
  const architecture = show?.modelInfo["general.architecture"];
  const context =
    typeof architecture === "string"
      ? positiveInteger(show?.modelInfo ?? {}, `${architecture}.context_length`)
      : undefined;
  const dimension =
    capabilities.has("embedding") && typeof architecture === "string"
      ? positiveInteger(show?.modelInfo ?? {}, `${architecture}.embedding_length`)
      : undefined;
  const modalityInput: Modality[] = ["text"];
  if (capabilities.has("vision")) modalityInput.push("image");
  if (capabilities.has("audio")) modalityInput.push("audio");
  const output: Modality[] = [];
  if (capabilities.has("completion")) output.push("text");
  if (capabilities.has("embedding")) output.push("embedding");
  if (capabilities.has("image")) output.push("image");
  const tasks: ModelTask[] = [];
  if (capabilities.has("completion")) tasks.push("text_generation");
  if (capabilities.has("embedding")) tasks.push("embeddings");
  if (capabilities.has("image")) tasks.push("image_generation");
  if (capabilities.has("decision")) tasks.push("classification");
  const libraryFacts = library === undefined ? undefined : facts(library);
  const retirementDate = show?.retirement ?? retirement?.date;
  const currentLibrary = library !== undefined;
  const retired = retirementDate !== undefined && retirementDate <= input.observedAt.slice(0, 10);
  const endpoints = [
    ...(capabilities.has("completion")
      ? [
          { name: "Generate", path: "/api/generate" },
          { name: "Chat", path: "/api/chat" },
        ]
      : []),
    ...(capabilities.has("embedding") ? [{ name: "Embed", path: "/api/embed" }] : []),
    ...(capabilities.has("decision") ? [{ name: "System One", path: "/v1/systemone" }] : []),
  ];
  const updatedDate = latestDate(show?.modified, listed?.modified, library?.updated);
  return {
    ...baseModel({
      providerId: input.provider.id,
      id,
      name: id,
      sourceId: input.source.id,
      observedAt: input.observedAt,
    }),
    ...(libraryFacts?.description === undefined ? {} : { description: libraryFacts.description }),
    tasks: tasks.length > 0 ? tasks : (libraryFacts?.tasks ?? []),
    service_families: currentLibrary ? [cloudFamily, libraryFamily] : [cloudFamily],
    modalities:
      output.length > 0
        ? { input: modalityInput, output }
        : (libraryFacts?.modalities ?? { input: [], output: [] }),
    ...(endpoints.length === 0 ? {} : { api_endpoints: endpoints }),
    capabilities: {
      ...unknownCapabilities(),
      ...libraryFacts?.capabilities,
      effort_control: show?.effortControl ?? libraryFacts?.capabilities.effort_control ?? "unknown",
      reasoning: capabilities.has("thinking")
        ? true
        : (libraryFacts?.capabilities.reasoning ?? "unknown"),
      tool_call: capabilities.has("tools")
        ? true
        : (libraryFacts?.capabilities.tool_call ?? "unknown"),
      streaming: capabilities.has("completion") || capabilities.has("image") ? true : "unknown",
      structured_output: capabilities.has("decision") ? true : "unknown",
    },
    limits: {
      ...(context === undefined ? {} : { context_tokens: context }),
      ...(dimension === undefined ? {} : { embedding_dimensions: [dimension] }),
    },
    ...(updatedDate === undefined ? {} : { updated_date: updatedDate }),
    status:
      currentLibrary || retirementDate === undefined
        ? "active"
        : retired
          ? "retired"
          : "deprecated",
    ...(currentLibrary || retirementDate === undefined ? {} : { retired_at: retirementDate }),
    ...(currentLibrary || retirement?.replacement === undefined
      ? {}
      : { replacement_model_ids: [retirement.replacement] }),
    pricing_state: "unknown",
  };
}

function pagePricing(
  input: ParseInput,
  pages: readonly z.infer<typeof pageEntrySchema>[],
  listed: ReadonlyMap<string, ListClaims>,
): {
  pricing: Map<string, SourcePriceFact[]>;
  pageModels: Set<string>;
  priceAliases: Map<string, string>;
  inputOnlyModels: Set<string>;
} {
  const pricing = new Map<string, SourcePriceFact[]>();
  const pageModels = new Set<string>();
  const priceAliases = new Map<string, string>();
  const inputOnlyModels = new Set<string>();
  for (const page of pages) {
    const url = new URL(page.url);
    if (
      url.origin !== "https://ollama.com" ||
      url.username !== "" ||
      url.password !== "" ||
      url.pathname !== `/library/${page.model}`
    ) {
      diagnostic(input, "/pages/url_identity");
      continue;
    }
    if (page.body === null || typeof page.body !== "object") {
      diagnostic(input, "/pages/body");
      continue;
    }
    const bodyModel = Reflect.get(page.body, "model");
    if (bodyModel !== page.model) {
      diagnostic(input, "/pages/model_identity");
      continue;
    }
    const title = Reflect.get(page.body, "title");
    if (title !== page.model) {
      diagnostic(input, "/pages/title_identity");
      continue;
    }
    const apiModel = Reflect.get(page.body, "apiModel");
    const pageId = page.model.endsWith("-cloud")
      ? page.model.slice(0, -"-cloud".length)
      : page.model;
    const taggedPage = pageId !== page.model;
    if (taggedPage && (!listed.has(pageId) || apiModel !== pageId)) continue;
    pageModels.add(pageId);
    if (Reflect.get(page.body, "billing") === "total_input_tokens_only")
      inputOnlyModels.add(pageId);
    const tags = Reflect.get(page.body, "tags");
    const tagged = new Set<string>();
    if (Array.isArray(tags))
      for (const tag of tags) {
        if (tag === null || typeof tag !== "object") {
          diagnostic(input, "/pages/tags");
          continue;
        }
        const parsedId = modelIdSchema.safeParse(Reflect.get(tag, "model"));
        if (!parsedId.success) {
          diagnostic(input, "/pages/tags/model");
          continue;
        }
        pageModels.add(parsedId.data);
        tagged.add(parsedId.data);
      }
    else if (tags !== undefined) diagnostic(input, "/pages/tags");
    const pricedApiModel =
      !taggedPage &&
      typeof apiModel === "string" &&
      apiModel !== page.model &&
      apiModel.startsWith(`${page.model}:`) &&
      tagged.has(apiModel) &&
      listed.has(apiModel)
        ? apiModel
        : undefined;
    const rawCost = Reflect.get(page.body, "cost");
    if (rawCost === undefined) continue;
    const cost = pageCostSchema.safeParse(rawCost);
    if (!cost.success) {
      diagnostic(input, "/pages/cost");
      continue;
    }
    const value: SourcePriceFact[] = [];
    if (pricedApiModel !== undefined) {
      priceAliases.set(page.model, pricedApiModel);
    }
    const variants = recognizedRows(input, cost.data.variants, pageRateSchema, () => undefined);
    for (const variant of variants) {
      const conditions =
        variant.billing_period === undefined ? {} : { billing_period: variant.billing_period };
      for (const [field, meter] of [
        ["input", "input_text"],
        ["cached", "cache_read_text"],
        ["output", "output_text"],
      ] as const) {
        const amount = variant[field];
        if (typeof amount === "string" && /^(?:0|[1-9]\d*)(?:\.\d+)?$/.test(amount))
          value.push(
            publishedRate(
              meter,
              amount,
              "million_tokens",
              input.source.id,
              "1M tokens",
              conditions,
            ),
          );
        else if (amount !== undefined) diagnostic(input, `/pages/cost/variants/${field}`);
      }
    }
    pricing.set(pageId, [...(pricing.get(pageId) ?? []), ...value]);
    if (pricedApiModel !== undefined)
      pricing.set(pricedApiModel, [...(pricing.get(pricedApiModel) ?? []), ...value]);
  }
  return { pricing, pageModels, priceAliases, inputOnlyModels };
}

function applyPagePricing(
  model: ProviderModel,
  pricing: SourcePriceFact[] | undefined,
): ProviderModel {
  if (pricing === undefined) return model;
  return {
    ...model,
    pricing_state: pricing.length > 0 ? "numeric" : "unknown",
    price_facts: [...model.price_facts, ...pricing],
  };
}

function documents(input: ParseInput, bundle: z.infer<typeof bundleSchema>): Map<string, string> {
  const rows = recognizedRows(input, bundle.documents, documentSchema, () => undefined);
  const result = new Map<string, string>();
  for (const item of rows) {
    if (result.has(item.url)) diagnostic(input, "/documents/duplicate");
    else result.set(item.url, item.body);
  }
  return result;
}

function retirementRows(body: string): Map<string, Retirement> {
  const result = new Map<string, Retirement>();
  let pastDate: string | undefined;
  const sections = ["Upcoming retirements", "Past retirements"].flatMap(
    (name) => markdownSection(body, 2, name) ?? markdownSection(body, 3, name) ?? [],
  );
  for (const rawLine of markdownProse(sections.join("\n")).split("\n")) {
    const line = rawLine.replace(/^> ?/, "");
    const title =
      line.match(/^\[accordion\] ([A-Z][a-z]+ \d{1,2}, \d{4})$/)?.[1] ??
      line.match(/<Accordion title="([A-Z][a-z]+ \d{1,2}, \d{4})">/)?.[1];
    if (title !== undefined) pastDate = englishDate(title);
    const upcoming = line.match(
      /^\|\s*([A-Z][a-z]+ \d{1,2}, \d{4})\s*\|\s*`([^`]+)`\s*\|\s*(?:`([^`]+)`)?\s*\|$/,
    );
    const past = line.match(/^\|\s*`([^`]+)`\s*\|\s*(?:`([^`]+)`)?\s*\|$/);
    const date = upcoming?.[1] === undefined ? pastDate : englishDate(upcoming[1]);
    const rawId = upcoming?.[2] ?? past?.[1];
    const rawReplacement = upcoming?.[3] ?? past?.[2];
    const id = modelIdSchema.safeParse(rawId);
    const replacement = modelIdSchema.safeParse(rawReplacement);
    if (date === undefined || !id.success) continue;
    result.set(id.data, {
      date,
      ...(replacement.success ? { replacement: replacement.data } : {}),
    });
  }
  return result;
}

function retirementResponse(id: string, raw: unknown): Retirement | undefined {
  if (raw === null || typeof raw !== "object") return;
  const error = Reflect.get(raw, "error");
  if (typeof error !== "string") return;
  const match = error.match(/^(.+?) was retired at (\d{4}-\d{2}-\d{2}) /);
  return match?.[1] === id && match[2] !== undefined ? { date: match[2] } : undefined;
}

export function parseOllamaCloud(input: ParseInput): SourceParseResult {
  if (input.source.extractor.kind !== "ollama-cloud")
    throw new Error("Invalid Ollama cloud extractor");
  const bundle = bundleSchema.parse(JSON.parse(input.body));
  const list = listSchema.safeParse(bundle.list);
  if (!list.success)
    input.onContractFinding?.(
      zodContractEvidence(
        [{ error: list.error, input: bundle.list, itemIndex: 0 }],
        1,
        "accept_with_signal",
      ),
    );
  const listItems = recognizedRows(
    input,
    list.success ? list.data.models : [],
    listItemSchema,
    rawModelId,
  );
  const listed = new Map<string, ListClaims>();
  for (const item of listItems) {
    if (listed.has(item.model)) diagnostic(input, "/list/duplicate");
    else listed.set(item.model, listClaims(input, item));
  }
  const catalogItems =
    bundle.catalog?.url === "https://ollama.com/search?c=cloud"
      ? libraryItems(bundle.catalog.body, input)
      : [];
  if (bundle.catalog !== undefined && bundle.catalog.url !== "https://ollama.com/search?c=cloud")
    diagnostic(input, "/catalog/url");
  const catalog = new Map(catalogItems.map((item) => [item.id, item]));
  const { minModels, maxModels } = input.source.extractor;
  assertItemCount("Ollama cloud list upper bound", listed.size, 0, maxModels);
  assertItemCount("Ollama cloud catalog upper bound", catalog.size, 0, maxModels);
  assertItemCount(
    "Ollama cloud independent inventory",
    Math.max(listed.size, catalog.size),
    minModels,
    maxModels,
  );

  const pageRows = recognizedRows(input, bundle.pages, pageEntrySchema, rawModelId);
  const { pricing, pageModels, priceAliases, inputOnlyModels } = pagePricing(
    input,
    pageRows,
    listed,
  );
  const detailRows = recognizedRows(input, bundle.details, detailSchema, rawModelId);
  const details = new Map<string, z.infer<typeof detailSchema>>();
  for (const detail of detailRows) {
    if (details.has(detail.model)) diagnostic(input, "/details/duplicate");
    else details.set(detail.model, detail);
  }
  const docs = documents(input, bundle);
  const retirements = new Map([
    ...retirementRows(docs.get("https://docs.ollama.com/cloud.md") ?? ""),
    ...retirementRows(docs.get("https://docs.ollama.com/cloud/model-lifecycle.md") ?? ""),
  ]);
  for (const detail of detailRows) {
    if (detail.status !== 410) continue;
    const retirement = retirementResponse(detail.model, detail.body);
    if (retirement === undefined) diagnostic(input, "/details/retirement");
    else if (!retirements.has(detail.model)) retirements.set(detail.model, retirement);
  }

  const ids = new Set([...listed.keys(), ...catalog.keys(), ...pageModels]);
  const models = [...ids].map((id) => {
    const detail = details.get(id);
    const show = detail?.status === 200 ? showClaims(input, id, detail.body) : undefined;
    return cloudModel(input, id, listed.get(id), show, catalog.get(id), retirements.get(id));
  });
  const result = models
    .map((model) => applyPagePricing(model, pricing.get(model.model_id)))
    .sort((left, right) => left.uid.localeCompare(right.uid));
  const pricingInputs = extractOllamaPricingInputs({
    documents: docs,
    sourceRef: input.source.id,
    ...(input.onContractFinding === undefined ? {} : { onFinding: input.onContractFinding }),
    ...(input.onPricingReconciliation === undefined
      ? {}
      : { onReconciliation: input.onPricingReconciliation }),
  });
  const publicPricing = docs.get(ollamaPricingUrl);
  const vocabulary =
    publicPricing === undefined
      ? []
      : applyOllamaPublicPricing(input, result, publicPricing, priceAliases, inputOnlyModels);
  for (const model of result)
    input.onPricingReconciliation?.(
      model.price_facts.length > 0
        ? {
            disposition: "normalized",
            reason_code: "model_token_rate_card",
            sample: model.model_id,
          }
        : {
            disposition: "unbound",
            reason_code: "public_model_rate_unavailable",
            sample: model.model_id,
          },
    );
  const scheduledPeriods = new Set(
    vocabulary.flatMap((atom) =>
      atom.kind === "categorical_value" && atom.schedule !== undefined ? [atom.key] : [],
    ),
  );
  for (const model of result) {
    const periods = new Set(
      model.price_facts.flatMap((fact) => fact.conditions.billing_period ?? []),
    );
    if (periods.size > 1 && [...periods].some((period) => !scheduledPeriods.has(period)))
      input.onPricingReconciliation?.({
        disposition: "unbound",
        reason_code: "billing_period_selector_unavailable",
        sample: model.model_id,
      });
  }
  return {
    models: result,
    pricing_inputs: pricingInputs,
    vocabulary,
    inference_prices: result
      .filter((model) => {
        const retirement = retirements.get(model.model_id);
        return (
          listed.has(model.model_id) &&
          model.status !== "retired" &&
          (retirement === undefined || retirement.date > input.observedAt.slice(0, 10))
        );
      })
      .map((model) => ({
        model_id: model.model_id,
        model_ref: model.uid,
        source_ref: input.source.id,
        offer_key: "cloud-inference",
        fixed_selectors: [],
        evidence: [
          {
            source_ref: input.source.id,
            locator: { kind: "provider_key" as const, value: model.model_id },
          },
        ],
      })),
  };
}
