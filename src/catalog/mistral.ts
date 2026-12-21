import * as ts from "typescript";
import { load } from "cheerio";
import { z } from "zod";
import { linkedBundleSchema, linkedDocumentBody } from "./bundle.ts";
import { modelIdSchema } from "./identity.ts";
import { extractMistralPricingInputs } from "./mistral-accounting.ts";
import {
  applyMistralPricingPolicy,
  parseMistralPricingPolicy,
  mistralCurrencyUrl,
  mistralPriorityUrl,
} from "./mistral-pricing-policy.ts";
import {
  extractMistralCommercialFacts,
  type MistralPricingCard,
  parseMistralPricingCards,
} from "./mistral-commercial-source.ts";
import { apiEndpointKey, baseModel } from "./model.ts";
import { classifyModelTasks, orderedTasks } from "./task.ts";
import { decimalsEqual, multiplyDecimal, publishedRate, rawPricingFact } from "./pricing.ts";
import type { PricingReconciliationItem } from "./pricing-reconciliation.ts";
import {
  type ParsedProviderModel as ProviderModel,
  type SourcePriceFact,
  type SourceRawPricingFact,
  sourcePriceFactKey,
} from "./pricing-source.ts";
import { assertItemCount, contractExtensionEvidence, recognizeItems } from "./source-contract.ts";
import { type Modality, type ModelTask, unknownCapabilities } from "./schema.ts";
import type { SourceParseInput as Input, SourceParseResult } from "./source-parse.ts";
import { regionalMistralPrices } from "./mistral-regional-pricing.ts";
import { mistralModelProps } from "./mistral-documents.ts";

type Direction = "input" | "output";
type SourcePriceKind = Direction | "cached_input";

interface SourcePrice {
  kind: SourcePriceKind;
  price: string;
  denominator: string;
}

interface SourcePricing {
  free: boolean;
  prices: SourcePrice[];
  unsupported: number;
  valid: boolean;
  // A Markdown card omits `Pricing:` for models the vendor publishes without a rate.
  // Absence is an unknown price, not an unreadable price shape.
  absent?: true;
}

interface Draft {
  sourceSlug: string;
  name: string;
  description?: string;
  releaseDate?: string;
  version?: string;
  catalogType: string;
  status: "active" | "preview" | "deprecated" | "retired" | "unknown";
  apiNames: string[];
  input: string[];
  output: string[];
  features: string[];
  contextTokens?: number;
  maxOutputTokens?: number;
  pricing: SourcePricing;
  deprecatedAt?: string;
  retiredAt?: string;
  replacement?: string;
  replacementSlug?: string;
}

type Reconcile = Input["onPricingReconciliation"];

interface DiscountPolicy {
  batch: boolean;
  cache: boolean;
}

const publicPriceSuffixes = new Map<string, string | null>([
  ["Input (/M tokens)", null],
  ["Cached input (/M tokens)", null],
  ["Cached input (/M chars)", null],
  ["Cached input (/Min)", null],
  ["Cached input (/1000 pages)", "/ 1000 pages"],
  ["Output (/M tokens)", null],
  ["Input (/M chars)", null],
  ["Output (/M chars)", null],
  ["OCR", "/ 1000 pages"],
  ["Document AI", "/ 1000 pages"],
  ["Audio generation", "per 1k characters"],
  ["Audio Input/min", null],
  ["Audio Input (per min / per M tok)", ""],
  ["Text Input (per min / per M tok)", ""],
]);

const apiCapabilitiesSchema = z.object({
  completion_chat: z.boolean().optional(),
  function_calling: z.boolean().optional(),
  reasoning: z.boolean().optional(),
  completion_fim: z.boolean().optional(),
  fine_tuning: z.boolean().optional(),
  vision: z.boolean().optional(),
  ocr: z.boolean().optional(),
  classification: z.boolean().optional(),
  moderation: z.boolean().optional(),
  audio: z.boolean().optional(),
  audio_transcription: z.boolean().optional(),
  audio_transcription_realtime: z.boolean().optional(),
  audio_speech: z.boolean().optional(),
  unified_resources: z.boolean().optional(),
});
const apiDateSchema = z.union([z.iso.date(), z.iso.datetime({ offset: true })]);
const apiCommonShape = {
  id: modelIdSchema,
  object: z.literal("model").optional(),
  created: z.number().int().nonnegative().optional(),
  owned_by: z.string().min(1).optional(),
  capabilities: apiCapabilitiesSchema,
  name: z.string().min(1).nullable().optional(),
  description: z.string().min(1).nullable().optional(),
  max_context_length: z.number().int().positive().optional(),
  aliases: z.array(modelIdSchema).optional(),
  deprecation: apiDateSchema.nullable().optional(),
  deprecation_replacement_model: modelIdSchema.nullable().optional(),
  default_model_temperature: z.number().finite().nullable().optional(),
  billing_model_name: z.unknown().optional(),
};
const apiBaseSchema = z.object({
  ...apiCommonShape,
  type: z.literal("base").default("base"),
});
const apiFineTunedSchema = z.object({
  ...apiCommonShape,
  type: z.literal("fine-tuned").default("fine-tuned"),
  job: z.string().min(1),
  root: z.string().min(1),
  archived: z.boolean().optional(),
});
const apiItemSchema = z.union([apiFineTunedSchema, apiBaseSchema]);
const apiListSchema = z.object({
  object: z.literal("list").optional(),
  data: z.array(z.unknown()).min(1),
});
const apiRootKeys = new Set(["object", "data"]);
const apiCapabilityKeys = new Set(Object.keys(apiCapabilitiesSchema.shape));

const monthNumbers = new Map(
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

function unique<T>(values: T[]): T[] {
  return [...new Set(values)];
}

function unwrap(expression: ts.Expression): ts.Expression {
  let current = expression;
  while (
    ts.isParenthesizedExpression(current) ||
    ts.isAsExpression(current) ||
    ts.isSatisfiesExpression(current) ||
    ts.isTypeAssertionExpression(current)
  )
    current = current.expression;
  return current;
}

function objectValue(
  expression: ts.Expression | undefined,
  label: string,
): ts.ObjectLiteralExpression {
  if (expression === undefined) throw new Error(`Mistral model omitted ${label}`);
  const value = unwrap(expression);
  if (!ts.isObjectLiteralExpression(value)) throw new Error(`Mistral ${label} was not an object`);
  return value;
}

function propertyName(name: ts.PropertyName): string | undefined {
  return ts.isIdentifier(name) || ts.isStringLiteralLike(name) ? name.text : undefined;
}

function property(object: ts.ObjectLiteralExpression, name: string): ts.Expression | undefined {
  for (const item of object.properties)
    if (ts.isPropertyAssignment(item) && propertyName(item.name) === name) return item.initializer;
  return undefined;
}

function stringValue(expression: ts.Expression | undefined): string | undefined {
  if (expression === undefined) return undefined;
  const value = unwrap(expression);
  if (value.kind === ts.SyntaxKind.NullKeyword) return undefined;
  return ts.isStringLiteralLike(value) ? value.text : undefined;
}

function requiredString(object: ts.ObjectLiteralExpression, name: string): string {
  const value = stringValue(property(object, name));
  if (value === undefined || value.trim() === "") throw new Error(`Mistral model omitted ${name}`);
  return value;
}

function booleanValue(expression: ts.Expression | undefined, label: string): boolean {
  const value = expression === undefined ? undefined : unwrap(expression);
  if (value?.kind === ts.SyntaxKind.TrueKeyword) return true;
  if (value?.kind === ts.SyntaxKind.FalseKeyword) return false;
  throw new Error(`Mistral ${label} was not a boolean`);
}

function numberText(expression: ts.Expression | undefined, label: string): string {
  const value = expression === undefined ? undefined : unwrap(expression);
  if (!value || !ts.isNumericLiteral(value) || !/^(?:0|[1-9]\d*)(?:\.\d+)?$/.test(value.text))
    throw new Error(`Mistral ${label} was not a non-negative decimal`);
  return value.text;
}

function stringArray(expression: ts.Expression | undefined, label: string): string[] {
  if (expression === undefined) throw new Error(`Mistral model omitted ${label}`);
  const value = unwrap(expression);
  if (!ts.isArrayLiteralExpression(value)) throw new Error(`Mistral ${label} was not an array`);
  return value.elements.map((item) => {
    const parsed = stringValue(item);
    if (parsed === undefined) throw new Error(`Mistral ${label} contained a non-string`);
    return parsed;
  });
}

function normalizeDate(value: string | undefined): string | undefined {
  if (value === undefined || value.trim() === "") return undefined;
  if (/^\d{4}-\d{2}-\d{2}$/.test(value)) return value;
  const match = value.match(/^([A-Z][a-z]+) (\d{1,2}), (\d{4})$/);
  const month = match?.[1] === undefined ? undefined : monthNumbers.get(match[1]);
  const day = match?.[2] === undefined ? undefined : Number(match[2]);
  if (month === undefined || day === undefined || day < 1 || day > 31 || match?.[3] === undefined)
    throw new Error(`Mistral published an invalid model date: ${value}`);
  return `${match[3]}-${month}-${String(day).padStart(2, "0")}`;
}

function tokens(value: string | undefined): number | undefined {
  if (value === undefined || value === "--") return undefined;
  const match = value.match(/^(\d+(?:\.\d+)?)([kKmM])?$/);
  if (match?.[1] === undefined)
    throw new Error(`Mistral published an invalid token limit: ${value}`);
  const multiplier = match[2]?.toLowerCase() === "m" ? 1_000_000 : match[2] ? 1_000 : 1;
  const result = Number(match[1]) * multiplier;
  if (!Number.isSafeInteger(result) || result <= 0)
    throw new Error(`Mistral published an invalid token limit: ${value}`);
  return result;
}

function returnedObject(
  expression: ts.Expression | undefined,
): ts.ObjectLiteralExpression | undefined {
  if (expression === undefined) return undefined;
  const value = unwrap(expression);
  if (!ts.isArrowFunction(value) && !ts.isFunctionExpression(value)) return undefined;
  const body = value.body;
  if (!ts.isBlock(body)) {
    const result = unwrap(body);
    return ts.isObjectLiteralExpression(result) ? result : undefined;
  }
  for (const statement of body.statements)
    if (ts.isReturnStatement(statement) && statement.expression !== undefined) {
      const result = unwrap(statement.expression);
      if (ts.isObjectLiteralExpression(result)) return result;
    }
  return undefined;
}

function description(object: ts.ObjectLiteralExpression): string | undefined {
  const result = returnedObject(property(object, "describe"));
  const expression = result === undefined ? undefined : property(result, "description");
  const value = expression === undefined ? undefined : unwrap(expression);
  if (value === undefined) return undefined;
  if (ts.isCallExpression(value)) return stringValue(value.arguments[0]);
  return stringValue(value);
}

function sourcePricing(object: ts.ObjectLiteralExpression): SourcePricing {
  try {
    const pricing = objectValue(property(object, "pricing"), "pricing");
    const type = requiredString(pricing, "type");
    const free = booleanValue(property(pricing, "free"), "pricing.free");
    const result = (prices: SourcePrice[], unsupported = 0): SourcePricing => ({
      free,
      prices,
      unsupported,
      valid: !free || (unsupported === 0 && prices.every(({ price }) => price === "0")),
    });
    if (type === "flat")
      return result([
        {
          kind: "input",
          price: numberText(property(pricing, "price"), "pricing.price"),
          denominator: requiredString(pricing, "denominator"),
        },
      ]);
    if (type === "range")
      return result(
        (["input", "output"] as const).map((direction) => ({
          kind: direction,
          price: numberText(property(pricing, direction), `pricing.${direction}`),
          denominator: requiredString(pricing, "denominator"),
        })),
      );
    if (type !== "custom") return { free: false, prices: [], unsupported: 0, valid: false };
    let unsupported = 0;
    return result(
      (["input", "output"] as const).flatMap((direction) => {
        const expression = property(pricing, direction);
        const value = expression === undefined ? undefined : unwrap(expression);
        if (!value || !ts.isArrayLiteralExpression(value))
          throw new Error(`Mistral pricing.${direction} was not an array`);
        return value.elements.flatMap((item) => {
          try {
            const rate = objectValue(item, `pricing.${direction} rate`);
            const rateType = requiredString(rate, "type");
            if (rateType !== "flat" && rateType !== "range")
              throw new Error("Unsupported Mistral price shape");
            const label = stringValue(property(rate, "label"));
            const kind = sourcePriceKind(direction, label);
            return [
              {
                kind,
                price: numberText(property(rate, "price"), "pricing rate price"),
                denominator: requiredString(rate, "denominator"),
              },
            ];
          } catch {
            unsupported += 1;
            return [];
          }
        });
      }),
      unsupported,
    );
  } catch {
    return { free: false, prices: [], unsupported: 0, valid: false };
  }
}

function sourcePriceKind(direction: Direction, label: string | undefined): SourcePriceKind {
  if (label === undefined || label === (direction === "input" ? "Input" : "Output"))
    return direction;
  if (direction === "input" && label === "Cached input") return "cached_input";
  throw new Error(`Mistral published an unsupported pricing label: ${label}`);
}

function parseDraft(sourceSlug: string, body: string): Draft | undefined {
  const source = ts.createSourceFile(`${sourceSlug}.ts`, body, ts.ScriptTarget.Latest, false);
  let exported: ts.ObjectLiteralExpression | undefined;
  source.forEachChild((node) => {
    if (ts.isExportAssignment(node)) {
      const value = unwrap(node.expression);
      if (ts.isObjectLiteralExpression(value)) exported = value;
    }
  });
  const object = exported;
  if (object === undefined) throw new Error(`Mistral ${sourceSlug} omitted its static export`);
  const identifiers = objectValue(property(object, "identifiers"), "identifiers");
  const apiNames = stringArray(property(identifiers, "apiNames"), "identifiers.apiNames").map(
    (id) => modelIdSchema.parse(id),
  );
  // Weights-only definitions do not supply hosted API claims. Do not validate their unused facets.
  if (apiNames.length === 0) return;
  const slug = requiredString(object, "slug");
  if (slug !== sourceSlug)
    throw new Error(`Mistral model path and slug disagree for ${sourceSlug}`);
  const catalogType = requiredString(object, "type");
  const rawStatus = requiredString(object, "status");
  let status: Draft["status"];
  switch (rawStatus) {
    case "GA":
      status = "active";
      break;
    case "PublicPreview":
      status = "preview";
      break;
    case "Deprecated":
      status = "deprecated";
      break;
    case "Retired":
      status = "retired";
      break;
    default:
      status = "unknown";
  }
  const capabilities = objectValue(property(object, "capabilities"), "capabilities");
  const metadata = objectValue(property(object, "metadata"), "metadata");
  const modelDescription = description(object);
  const releaseDate = normalizeDate(stringValue(property(object, "releaseDate")));
  const version = stringValue(property(object, "version"));
  const contextTokens = tokens(stringValue(property(object, "contextLength")));
  const maxOutputTokens = tokens(stringValue(property(object, "outputTokenLimit")));
  const deprecatedAt = normalizeDate(stringValue(property(metadata, "deprecationDate")));
  const retiredAt = normalizeDate(stringValue(property(metadata, "retirementDate")));
  const replacement = stringValue(property(metadata, "replacement"));
  const pricing = sourcePricing(object);
  return {
    sourceSlug,
    name: requiredString(object, "name"),
    ...(modelDescription === undefined ? {} : { description: modelDescription }),
    ...(releaseDate === undefined ? {} : { releaseDate }),
    ...(version === undefined ? {} : { version }),
    catalogType,
    status,
    apiNames: unique(apiNames),
    input: stringArray(property(capabilities, "input"), "capabilities.input"),
    output: stringArray(property(capabilities, "output"), "capabilities.output"),
    features: stringArray(property(capabilities, "features"), "capabilities.features"),
    ...(contextTokens === undefined ? {} : { contextTokens }),
    ...(maxOutputTokens === undefined ? {} : { maxOutputTokens }),
    pricing,
    ...(deprecatedAt === undefined ? {} : { deprecatedAt }),
    ...(retiredAt === undefined ? {} : { retiredAt }),
    ...(replacement === undefined ? {} : { replacement }),
  };
}

function indexSlugs(body: string): Set<string> {
  if (body.startsWith("# Models Overview")) {
    const slugs = [...body.matchAll(/^\|\s*\[[^\]]+\]\(\/models\/([a-z0-9-]+)\)\s*\|/gm)].flatMap(
      (match) => match[1] ?? [],
    );
    if (slugs.length === 0 || new Set(slugs).size !== slugs.length)
      throw new Error("Mistral model inventory has missing or duplicate identities");
    return new Set(slugs);
  }
  const source = ts.createSourceFile("index.ts", body, ts.ScriptTarget.Latest, false);
  const imports = new Map<string, string>();
  let modelArray: ts.ArrayLiteralExpression | undefined;
  source.forEachChild((node) => {
    if (ts.isImportDeclaration(node) && ts.isStringLiteralLike(node.moduleSpecifier)) {
      const local = node.importClause?.name?.text;
      const target = node.moduleSpecifier.text.match(/^\.\/([a-z0-9-]+)$/)?.[1];
      if (local !== undefined && target !== undefined) imports.set(local, target);
    }
    if (!ts.isVariableStatement(node)) return;
    for (const declaration of node.declarationList.declarations) {
      if (!ts.isIdentifier(declaration.name) || declaration.name.text !== "MODELS") continue;
      const initializer =
        declaration.initializer === undefined ? undefined : unwrap(declaration.initializer);
      if (!initializer || !ts.isCallExpression(initializer)) continue;
      const argument =
        initializer.arguments[0] === undefined ? undefined : unwrap(initializer.arguments[0]);
      if (argument && ts.isArrayLiteralExpression(argument)) modelArray = argument;
    }
  });
  if (modelArray === undefined) throw new Error("Mistral index omitted the MODELS array");
  const slugs = modelArray.elements.map((element) => {
    const value = unwrap(element);
    const slug = ts.isIdentifier(value) ? imports.get(value.text) : undefined;
    if (slug === undefined) throw new Error("Mistral MODELS contained an unreviewed expression");
    return slug;
  });
  if (slugs.length !== imports.size || new Set(slugs).size !== slugs.length)
    throw new Error("Mistral imports and MODELS array disagree");
  return new Set(slugs);
}

const catalogIdentitySchema = z.object({
  slug: z.string().regex(/^[a-z0-9-]+$/u),
  modelIds: z.array(modelIdSchema),
});
const catalogModelSchema = catalogIdentitySchema.extend({
  name: z.string().min(1),
  version: z.string().min(1).nullish(),
  status: z.enum(["ga", "publicPreview", "deprecated", "retired"]),
  catalogGroup: z.string().min(1),
  description: z.string().nullable(),
  releasedAt: z.iso.datetime().nullable(),
  deprecatedAt: z.iso.datetime().nullable(),
  retiredAt: z.iso.datetime().nullable(),
  replacedBy: z.object({ slug: catalogIdentitySchema.shape.slug }).nullable(),
  inputs: z.array(z.string()),
  outputs: z.array(z.string()),
  features: z.array(z.string()),
  contextWindow: z.number().int().positive().nullable(),
  maxOutputTokens: z.number().int().positive().nullable(),
  isFree: z.boolean(),
  pricing: z.array(z.unknown()).nullable(),
});
const catalogPriceSchema = z.object({
  label: z.string(),
  direction: z.enum(["input", "output"]),
  priceUsd: z.number().nonnegative(),
  unit: z.string(),
});

function renderedCatalogDrafts(body: string, signal: (path: string) => void) {
  const rows = new Map<string, unknown>();
  const references = new Set<string>();
  for (const props of mistralModelProps(body)) {
    // The retired table owns its models array. A live card owns one model and its href.
    // Fields such as relatedModels and replacedBy are not independent inventory entries.
    const candidates = props.models ?? (props.model === undefined ? [] : [props.model]);
    for (const row of candidates) {
      if (
        props.models === undefined &&
        typeof row === "string" &&
        /^\$[a-f0-9]+:props:/u.test(row)
      ) {
        const slug = props.href?.match(/^\/models\/([a-z0-9-]+)$/u)?.[1];
        if (slug === undefined)
          throw new Error("Mistral documentation model reference omitted its href");
        references.add(slug);
        continue;
      }
      const identity = catalogIdentitySchema.safeParse(row);
      if (!identity.success)
        throw new Error("Mistral documentation model row omitted its identity");
      const { slug } = identity.data;
      if (props.models === undefined && props.href !== `/models/${slug}`)
        throw new Error("Mistral documentation card href and model slug disagree");
      const prior = rows.get(slug);
      if (prior !== undefined && JSON.stringify(prior) !== JSON.stringify(row))
        throw new Error(`Mistral documentation repeated conflicting model ${slug}`);
      rows.set(slug, row);
    }
  }
  if ([...references].some((slug) => !rows.has(slug)))
    throw new Error("Mistral documentation referenced an unobserved model");
  const statuses: Record<z.infer<typeof catalogModelSchema>["status"], Draft["status"]> = {
    ga: "active",
    publicPreview: "preview",
    deprecated: "deprecated",
    retired: "retired",
  };
  let definitions = 0;
  const drafts = [...rows].flatMap(([slug, row]): Draft[] => {
    if (catalogIdentitySchema.parse(row).modelIds.length === 0) return [];
    // Count API-bearing definitions before checking the facets used for publication.
    definitions += 1;
    const parsed = catalogModelSchema.safeParse(row);
    if (!parsed.success) {
      signal(`/models/${slug}`);
      return [];
    }
    const model = parsed.data;
    const prices: SourcePrice[] = [];
    let unsupported = 0;
    for (const item of model.pricing ?? []) {
      const price = catalogPriceSchema.safeParse(item);
      if (!price.success) {
        unsupported += 1;
        continue;
      }
      const { label, direction, unit, priceUsd } = price.data;
      try {
        prices.push({
          kind: sourcePriceKind(direction, label),
          price: String(priceUsd),
          denominator: unit,
        });
      } catch {
        unsupported += 1;
      }
    }
    const releaseDate = model.releasedAt?.slice(0, 10);
    const deprecatedAt = model.deprecatedAt?.slice(0, 10);
    const retiredAt = model.retiredAt?.slice(0, 10);
    return [
      {
        sourceSlug: slug,
        name: model.name,
        catalogType: model.catalogGroup,
        status: statuses[model.status],
        apiNames: unique(model.modelIds),
        input: model.inputs,
        output: model.outputs,
        features: model.features.map((feature) =>
          feature === "transcriptions" && /\brealtime\b/i.test(model.name)
            ? "realtime-transcriptions"
            : feature,
        ),
        ...(model.description ? { description: model.description } : {}),
        ...(model.version == null ? {} : { version: model.version }),
        ...(model.contextWindow === null ? {} : { contextTokens: model.contextWindow }),
        ...(model.maxOutputTokens === null ? {} : { maxOutputTokens: model.maxOutputTokens }),
        ...(releaseDate === undefined ? {} : { releaseDate }),
        ...(deprecatedAt === undefined ? {} : { deprecatedAt }),
        ...(retiredAt === undefined ? {} : { retiredAt }),
        ...(model.replacedBy === null ? {} : { replacementSlug: model.replacedBy.slug }),
        pricing: {
          free: model.isFree,
          prices,
          unsupported,
          valid: model.isFree || prices.length > 0,
          ...(!model.isFree && !model.pricing?.length ? { absent: true } : {}),
        },
      },
    ];
  });
  return { drafts, definitions };
}

function markdownDraft(sourceSlug: string, body: string): Draft | undefined {
  const fields = new Map<string, string>();
  for (const match of body.matchAll(/^- ([^:\n]+): ?(.*)$/gm)) {
    const key = match[1];
    const value = match[2];
    if (key === undefined || value === undefined || fields.has(key))
      throw new Error("Mistral model card has duplicate fields");
    fields.set(key, value);
  }
  const required = (key: string): string => {
    const value = fields.get(key);
    if (value === undefined) throw new Error(`Mistral model card omits ${key}`);
    return value;
  };
  const apiNames = required("API names")
    .split(",")
    .filter((value) => value.trim() !== "")
    .map((value) => modelIdSchema.parse(value.trim().replace(/^`([^`]+)`$/, "$1")));
  if (apiNames.length === 0) return;
  const name = body.match(/^# ([^\n]+)\n/)?.[1];
  if (name === undefined) throw new Error("Mistral model card omits title");
  const statuses = new Map<string, Draft["status"]>([
    ["GA", "active"],
    ["Public Preview", "preview"],
    ["PublicPreview", "preview"],
    ["Deprecated", "deprecated"],
    ["Retired", "retired"],
  ]);
  const list = (key: string): string[] =>
    required(key)
      .split(",")
      .map((value) => value.trim())
      .filter(Boolean);
  const prices: SourcePrice[] = [];
  let unsupported = 0;
  const priceText = fields.get("Pricing");
  for (const part of priceText?.split(";") ?? []) {
    if (
      part.trim() === "Free" ||
      (priceText === "Free; $0 /M Tokens" && part.trim() === "$0 /M Tokens")
    )
      continue;
    const match = part.trim().match(/^(Input|Cached input|Output) \$(\d+(?:\.\d+)?) (\/[^;]+)$/);
    if (match?.[1] === undefined || match[2] === undefined || match[3] === undefined) {
      unsupported += 1;
      continue;
    }
    prices.push({
      kind: match[1] === "Input" ? "input" : match[1] === "Output" ? "output" : "cached_input",
      price: match[2],
      denominator: match[3],
    });
  }
  const releaseDate = normalizeDate(fields.get("Release date"));
  const deprecatedAt = normalizeDate(fields.get("Deprecation date"));
  const retiredAt = normalizeDate(fields.get("Retirement date"));
  const contextTokens = tokens(fields.get("Context length"));
  const maxOutputTokens = tokens(fields.get("Output token limit"));
  const version = fields.get("Version");
  const replacementSlug = fields
    .get("Replacement")
    ?.match(/^\[[^\]]+\]\(\/models\/([a-z0-9-]+)\)$/)?.[1];
  return {
    sourceSlug,
    name,
    apiNames,
    catalogType: required("Type"),
    description: body.split("\n\n")[1] ?? name,
    status: statuses.get(required("Status")) ?? "unknown",
    input: list("Input"),
    output: list("Output"),
    features: (!fields.has("Features") && ["Retired", "Deprecated"].includes(required("Status"))
      ? []
      : list("Features")
    ).map((feature) =>
      feature === "transcriptions" &&
      /streaming session over WebSocket|live transcription purposes only/i.test(
        body.split("\n\n")[1] ?? "",
      )
        ? "realtime-transcriptions"
        : feature,
    ),
    ...(version === undefined ? {} : { version }),
    ...(releaseDate === undefined ? {} : { releaseDate }),
    ...(contextTokens === undefined ? {} : { contextTokens }),
    ...(maxOutputTokens === undefined ? {} : { maxOutputTokens }),
    ...(deprecatedAt === undefined ? {} : { deprecatedAt }),
    ...(retiredAt === undefined ? {} : { retiredAt }),
    ...(replacementSlug === undefined ? {} : { replacementSlug }),
    pricing: {
      free: priceText === "Free" || priceText === "Free; $0 /M Tokens",
      prices,
      unsupported,
      valid: priceText !== undefined,
      ...(priceText === undefined ? { absent: true as const } : {}),
    },
  };
}

// Reviewed feature routes displayed on the official model cards. New feature names stay
// unresolved; a card's feature declaration is still required for every published endpoint.
function markdownFeatureEndpoints(): Map<string, ApiEndpoint[]> {
  const chat = { name: "Chat / Completions", path: "/v1/chat/completions" };
  const conversation = { name: "Conversations", path: "/v1/conversations" };
  const agents = { name: "Agents", path: "/v1/agents" };
  const ocr = { name: "OCR", path: "/v1/ocr" };
  const audio = { name: "Audio Transcriptions", path: "/v1/audio/transcriptions" };
  const speech = { name: "Audio Speech", path: "/v1/audio/speech" };
  return new Map<string, ApiEndpoint[]>([
    ["chat-completions", [chat]],
    ...[
      "function-calling",
      "structured-outputs",
      "predicted-outputs",
      "prefix",
      "document-qna",
    ].map((feature): [string, ApiEndpoint[]] => [feature, [chat, conversation]]),
    ["agents-conversations", [agents, conversation]],
    ["connectors", [agents, conversation]],
    ...["ocr", "annotations-structured-ocr", "bbox-extraction"].map(
      (feature): [string, ApiEndpoint[]] => [feature, [ocr]],
    ),
    ["fim", [{ name: "Fim / Completions", path: "/v1/fim/completions" }]],
    ["embeddings", [{ name: "Embeddings", path: "/v1/embeddings" }]],
    ["moderations", [{ name: "Moderations", path: "/v1/moderations" }]],
    ["chat-moderations", [{ name: "Chat / Moderations", path: "/v1/chat/moderations" }]],
    ["transcriptions", [audio]],
    [
      "realtime-transcriptions",
      [{ name: "Realtime Audio Transcriptions", path: "/v1/audio/transcriptions/realtime" }],
    ],
    ["timestamps", [audio]],
    ["tts", [speech]],
    ["voice-cloning", [speech]],
    ["batching", [{ name: "Batch", path: "/v1/batch" }]],
  ]);
}

function exportedObject(body: string, file: string, name: string): ts.ObjectLiteralExpression {
  const source = ts.createSourceFile(file, body, ts.ScriptTarget.Latest, false);
  let result: ts.ObjectLiteralExpression | undefined;
  source.forEachChild((node) => {
    if (!ts.isVariableStatement(node)) return;
    for (const declaration of node.declarationList.declarations) {
      if (!ts.isIdentifier(declaration.name) || declaration.name.text !== name) continue;
      const value =
        declaration.initializer === undefined ? undefined : unwrap(declaration.initializer);
      if (!value || !ts.isObjectLiteralExpression(value))
        throw new Error(`Mistral ${name} was not a static object`);
      if (result !== undefined) throw new Error(`Mistral declared ${name} more than once`);
      result = value;
    }
  });
  if (result === undefined) throw new Error(`Mistral omitted ${name}`);
  return result;
}

function objectEntries(
  object: ts.ObjectLiteralExpression,
  label: string,
): [string, ts.ObjectLiteralExpression][] {
  const seen = new Set<string>();
  return object.properties.map((item) => {
    if (!ts.isPropertyAssignment(item))
      throw new Error(`Mistral ${label} contained an unreviewed property`);
    const key = propertyName(item.name);
    if (key === undefined) throw new Error(`Mistral ${label} contained an unreviewed property`);
    if (seen.has(key)) throw new Error(`Mistral ${label} duplicated ${key}`);
    seen.add(key);
    return [key, objectValue(item.initializer, `${label}.${key}`)];
  });
}

type ApiEndpoint = NonNullable<ProviderModel["api_endpoints"]>[number];

function featureEndpoints(
  schemaBody: string,
  endpointsBody: string,
  signal: (path: string) => void,
): Map<string, ApiEndpoint[]> {
  const endpoints = new Map<string, ApiEndpoint>();
  for (const [key, value] of objectEntries(
    exportedObject(endpointsBody, "endpoints.ts", "AVAILABLE_ENDPOINTS"),
    "AVAILABLE_ENDPOINTS",
  )) {
    try {
      const name = requiredString(value, "name");
      const path = requiredString(value, "path");
      if (!/^\/(?!\/)[^?#\s]+$/.test(path)) throw new Error("invalid path");
      endpoints.set(key, { name, path });
    } catch {
      signal(`/available_endpoints/${key}`);
    }
  }
  const features = new Map<string, ApiEndpoint[]>();
  for (const [feature, value] of objectEntries(
    exportedObject(schemaBody, "schema.ts", "AVAILABLE_FEATURES"),
    "AVAILABLE_FEATURES",
  )) {
    try {
      const keys = stringArray(property(value, "endpoints"), `${feature}.endpoints`);
      if (keys.length === 0 || unique(keys).length !== keys.length)
        throw new Error("invalid references");
      const resolved = keys.flatMap((key) => {
        const endpoint = endpoints.get(key);
        if (endpoint === undefined) {
          signal(`/available_features/${feature}/endpoints/${key}`);
          return [];
        }
        return [endpoint];
      });
      features.set(feature, resolved);
    } catch {
      signal(`/available_features/${feature}`);
    }
  }
  return features;
}

function modalities(draft: Draft, signal: (path: string) => void): ProviderModel["modalities"] {
  const map = (value: string): Modality[] => {
    if (value === "text") return ["text"];
    if (value === "image" || value === "vision") return ["image"];
    if (value === "audio") return ["audio"];
    if (value === "document") return ["pdf"];
    if (value === "embeddings") return ["embedding"];
    if (value === "reasoning" || value === "scores") return [];
    signal(`/models/*/capabilities/modalities/${value}`);
    return [];
  };
  return {
    input: unique(draft.input.flatMap(map)),
    output: unique(draft.output.flatMap(map)),
  };
}

const featureOperations = new Map<string, ModelTask[]>([
  ["chat-completions", ["text_generation"]],
  ["function-calling", []],
  ["agents-conversations", ["text_generation"]],
  ["connectors", ["text_generation"]],
  ["structured-outputs", []],
  ["predicted-outputs", []],
  ["prefix", []],
  ["ocr", ["ocr"]],
  ["annotations-structured-ocr", ["ocr"]],
  ["bbox-extraction", ["ocr"]],
  ["document-qna", ["text_generation"]],
  ["fim", ["text_generation"]],
  ["embeddings", ["embeddings"]],
  ["moderations", ["moderation"]],
  ["chat-moderations", ["moderation"]],
  ["transcriptions", ["transcription"]],
  ["realtime-transcriptions", ["transcription"]],
  ["tts", ["speech_synthesis"]],
  ["voice-cloning", []],
  ["timestamps", ["transcription"]],
  ["batching", []],
]);

function tasks(
  draft: Draft,
  observedModalities: ProviderModel["modalities"],
  signal: (path: string) => void,
): ModelTask[] {
  const result: ModelTask[] = [];
  const fallback: ModelTask | undefined = observedModalities.output.includes("text")
    ? "text_generation"
    : undefined;
  for (const feature of draft.features) {
    const observed = featureOperations.get(feature);
    if (observed === undefined) {
      signal(`/models/*/capabilities/features/${feature}`);
      continue;
    }
    result.push(...observed);
  }
  result.push(
    ...classifyModelTasks({
      modelId: draft.apiNames[0] ?? draft.sourceSlug,
      name: draft.name,
      rawType: undefined,
      modalities: observedModalities,
      ...(fallback === undefined ? {} : { fallback }),
    }),
  );
  return orderedTasks(result);
}

function modelEndpoints(
  draft: Draft,
  endpointsByFeature: Map<string, ApiEndpoint[]>,
  signal: (path: string) => void,
): ApiEndpoint[] {
  const endpoints = new Map<string, ApiEndpoint>();
  for (const feature of draft.features) {
    const observed = endpointsByFeature.get(feature);
    if (observed === undefined) {
      signal(`/models/*/capabilities/features/${feature}`);
      continue;
    }
    for (const endpoint of observed) endpoints.set(apiEndpointKey(endpoint), endpoint);
  }
  return [...endpoints.values()].sort((left, right) =>
    apiEndpointKey(left).localeCompare(apiEndpointKey(right)),
  );
}

function directRate(
  price: SourcePrice,
  modelTasks: ModelTask[],
  sourceId: string,
): SourcePriceFact {
  const conditions: SourcePriceFact["conditions"] = { billing_currency: "USD" };
  let unit: SourcePriceFact["unit"];
  let meter: SourcePriceFact["meter"];
  if (price.denominator === "/M Tokens") {
    unit = "million_tokens";
    meter =
      price.kind === "output"
        ? "output_text"
        : price.kind === "cached_input"
          ? "cache_read_text"
          : modelTasks.includes("embeddings")
            ? "embedding"
            : "input_text";
  } else if (price.denominator === "/M Chars") {
    unit = "million_characters";
    meter =
      price.kind === "cached_input"
        ? "cache_read"
        : price.kind === "output"
          ? "output_audio"
          : "input_text";
  } else if (price.denominator === "/Min") {
    unit = "minute";
    meter =
      price.kind === "cached_input"
        ? "cache_read"
        : price.kind === "output"
          ? "output_audio"
          : "input_audio";
    if (modelTasks.includes("transcription") && !modelTasks.includes("text_generation"))
      conditions.operation = "transcription";
    else if (modelTasks.includes("text_generation")) conditions.operation = "chat_completions";
  } else if (price.denominator === "/1000 Pages" || price.denominator === "/1000 Annotated Pages") {
    unit = "thousand_pages";
    meter = price.kind === "cached_input" ? "cache_read" : "input_image";
    conditions.operation =
      price.denominator === "/1000 Annotated Pages" ? "document_annotation" : "ocr";
  } else {
    throw new Error(`Mistral published an unknown pricing denominator: ${price.denominator}`);
  }
  return publishedRate(meter, price.price, unit, sourceId, price.denominator, conditions);
}

function derivedPricing(
  direct: readonly SourcePriceFact[],
  batch: boolean,
  cache: boolean,
): SourcePriceFact[] {
  const derived: SourcePriceFact[] = [];
  if (batch)
    derived.push(
      ...direct.flatMap((rate): SourcePriceFact[] =>
        rate.meter === "cache_read_text"
          ? []
          : [
              {
                ...rate,
                price: multiplyDecimal(rate.price, "0.5"),
                conditions: { ...rate.conditions, service_tier: "batch" },
                derived: true,
                derivation: "0.5 × published standard rate for Batch API",
                raw_price: undefined,
                raw_unit: "published 50% Batch API discount",
              },
            ],
      ),
    );
  if (cache && !direct.some(({ meter }) => meter === "cache_read_text"))
    derived.push(
      ...direct.flatMap((rate): SourcePriceFact[] =>
        rate.meter !== "input_text"
          ? []
          : [
              {
                ...rate,
                meter: "cache_read_text",
                price: multiplyDecimal(rate.price, "0.1"),
                derived: true,
                derivation: "0.1 × published standard input rate for cached prompt tokens",
                raw_price: undefined,
                raw_unit: "published 10% prompt-cache rate",
              },
            ],
      ),
    );
  return derived;
}

function pricing(
  draft: Draft,
  modelTasks: ModelTask[],
  sourceId: string,
  discounts: DiscountPolicy,
  signal: (path: string) => void,
  reconcile: Reconcile,
): SourcePriceFact[] {
  if (draft.status === "retired") return [];
  if (!draft.pricing.valid) {
    if (draft.pricing.absent !== true) signal(`/models/${draft.sourceSlug}/pricing`);
    return [];
  }
  const direct = draft.pricing.prices.flatMap((price) => {
    try {
      const rate = directRate(price, modelTasks, sourceId);
      reconcile?.({ disposition: "normalized", reason_code: "normalized_repository_price" });
      return [rate];
    } catch {
      signal(`/models/${draft.sourceSlug}/pricing/${price.denominator}`);
      reconcile?.({
        disposition: "unsupported",
        reason_code: "repository_price_unit_unsupported",
        sample: `${draft.sourceSlug}: ${price.denominator}`,
      });
      return [];
    }
  });
  return [
    ...direct,
    ...derivedPricing(
      direct,
      discounts.batch && draft.features.includes("batching"),
      discounts.cache &&
        draft.features.some((feature) => feature === "chat-completions" || feature === "fim"),
    ),
  ];
}

function sourceModel(
  input: Input,
  draft: Draft,
  replacementId: string | undefined,
  endpointsByFeature: Map<string, ApiEndpoint[]>,
  discounts: DiscountPolicy,
  signal: (path: string) => void,
): ProviderModel | undefined {
  const id = draft.apiNames[0];
  if (id === undefined) return undefined;
  const observedModalities = modalities(draft, signal);
  const modelTasks = tasks(draft, observedModalities, signal);
  const apiEndpoints = modelEndpoints(draft, endpointsByFeature, signal);
  const rates = pricing(
    draft,
    modelTasks,
    input.source.id,
    discounts,
    signal,
    input.onPricingReconciliation,
  );
  const active = draft.status === "active" || draft.status === "preview";
  const feature = (name: string): boolean | "unknown" =>
    draft.features.includes(name) ? true : active ? false : "unknown";
  const model = {
    ...baseModel({
      providerId: input.provider.id,
      id,
      name: draft.name,
      sourceId: input.source.id,
      observedAt: input.observedAt,
      ...(draft.version === undefined ? {} : { version: draft.version }),
    }),
    ...(draft.description === undefined ? {} : { description: draft.description }),
    aliases: draft.apiNames.slice(1),
    tasks: modelTasks,
    raw_type: draft.catalogType,
    ...(apiEndpoints.length === 0 ? {} : { api_endpoints: apiEndpoints }),
    modalities: observedModalities,
    capabilities: {
      ...unknownCapabilities(),
      reasoning: draft.output.includes("reasoning") ? true : active ? false : "unknown",
      tool_call: feature("function-calling"),
      structured_output: feature("structured-outputs"),
      batch: feature("batching"),
      prompt_cache: rates.some((rate) => rate.meter === "cache_read_text") ? true : "unknown",
    },
    limits: {
      ...(draft.contextTokens === undefined ? {} : { context_tokens: draft.contextTokens }),
      ...(draft.maxOutputTokens === undefined ? {} : { max_output_tokens: draft.maxOutputTokens }),
    },
    ...(draft.releaseDate === undefined ? {} : { release_date: draft.releaseDate }),
    ...(draft.deprecatedAt === undefined ? {} : { deprecated_at: draft.deprecatedAt }),
    ...(draft.retiredAt === undefined ? {} : { retired_at: draft.retiredAt }),
    status: draft.status === "preview" ? "active" : draft.status,
    release_stage:
      draft.status === "preview" ? "preview" : draft.status === "active" ? "stable" : "unknown",
    replacement_model_ids:
      replacementId === undefined || replacementId === id ? [] : [replacementId],
    pricing_state:
      draft.status === "retired"
        ? "not_applicable"
        : rates.length > 0
          ? "numeric"
          : draft.pricing.valid &&
              draft.pricing.unsupported === 0 &&
              draft.pricing.prices.length === 0 &&
              draft.pricing.free
            ? "free"
            : "unknown",
    price_facts: rates,
  } satisfies ProviderModel;
  return model;
}

function pageRate(
  model: ProviderModel,
  label: string,
  price: string,
  suffix: string | null,
  currency: "EUR" | "USD",
  sourceId: string,
): SourcePriceFact | undefined {
  if (suffix !== publicPriceSuffixes.get(label)) return undefined;
  let meter: SourcePriceFact["meter"];
  let unit: SourcePriceFact["unit"];
  let normalizedPrice = price;
  const conditions: SourcePriceFact["conditions"] = { billing_currency: currency };
  if (label === "Input (/M tokens)") {
    meter = model.tasks.includes("embeddings") ? "embedding" : "input_text";
    unit = "million_tokens";
  } else if (label === "Cached input (/M tokens)") {
    meter = "cache_read_text";
    unit = "million_tokens";
  } else if (label === "Cached input (/M chars)") {
    meter = "cache_read";
    unit = "million_characters";
  } else if (label === "Cached input (/Min)") {
    meter = "cache_read";
    unit = "minute";
    conditions.operation = model.tasks.includes("text_generation")
      ? "chat_completions"
      : "transcription";
  } else if (label === "Cached input (/1000 pages)") {
    meter = "cache_read";
    unit = "thousand_pages";
    conditions.operation = "ocr";
  } else if (label === "Input (/M chars)") {
    meter = "input_text";
    unit = "million_characters";
  } else if (label === "Output (/M chars)") {
    meter = "output_audio";
    unit = "million_characters";
  } else if (label === "Output (/M tokens)") {
    meter = "output_text";
    unit = "million_tokens";
  } else if (label === "OCR") {
    meter = "input_image";
    unit = "thousand_pages";
    conditions.operation = "ocr";
  } else if (label === "Document AI") {
    meter = "input_image";
    unit = "thousand_pages";
    conditions.operation = "document_annotation";
  } else if (label === "Audio generation") {
    meter = "output_audio";
    unit = "million_characters";
    normalizedPrice = multiplyDecimal(price, "1000");
  } else if (label === "Audio Input/min") {
    meter = "input_audio";
    unit = "minute";
    conditions.operation = model.tasks.includes("text_generation")
      ? "chat_completions"
      : "transcription";
  } else if (label === "Audio Input (per min / per M tok)") {
    meter = "input_audio";
    unit = "minute";
    conditions.operation = "chat_completions";
  } else if (label === "Text Input (per min / per M tok)") {
    meter = "input_text";
    unit = "million_tokens";
  } else {
    return undefined;
  }
  return {
    ...publishedRate(meter, normalizedPrice, unit, sourceId, label, conditions),
    currency,
    raw_price: price,
  };
}

function pageTargets(models: readonly ProviderModel[], id: string): number[] {
  const exact = models.flatMap((model, index) => (model.model_id === id ? [index] : []));
  const matches =
    exact.length > 0
      ? exact
      : models.flatMap((model, index) => (model.aliases.includes(id) ? [index] : []));
  const active = matches.filter((index) => models[index]?.status === "active");
  return active.length > 0 ? active : matches;
}

function reconcileMany(reconcile: Reconcile, count: number, item: PricingReconciliationItem): void {
  for (let index = 0; index < count; index += 1) reconcile?.(item);
}

function reconcileDrafts(drafts: readonly Draft[], reconcile: Reconcile): void {
  for (const draft of drafts) {
    if (draft.status === "retired") {
      reconcileMany(reconcile, draft.pricing.prices.length + draft.pricing.unsupported, {
        disposition: "excluded",
        reason_code: "historical_retired_price",
      });
      reconcile?.({
        disposition: "explicit_non_numeric",
        reason_code: "not_applicable",
      });
      continue;
    }
    if (!draft.pricing.valid) {
      if (draft.pricing.absent === true) {
        reconcile?.({
          disposition: "excluded",
          reason_code: "repository_price_not_published",
          sample: draft.sourceSlug,
        });
        continue;
      }
      reconcile?.({
        disposition: "unsupported",
        reason_code: "repository_price_shape_unsupported",
        sample: draft.sourceSlug,
      });
      continue;
    }
    reconcileMany(reconcile, draft.pricing.unsupported, {
      disposition: "unsupported",
      reason_code: "repository_price_shape_unsupported",
      sample: draft.sourceSlug,
    });
    if (draft.pricing.free)
      reconcile?.({ disposition: "explicit_non_numeric", reason_code: "free" });
  }
}

function publicPricing(
  input: Input,
  models: ProviderModel[],
  cards: readonly MistralPricingCard[],
  discounts: DiscountPolicy,
  observedModels: Set<string>,
): void {
  for (const { id, rows, free } of cards) {
    if (id === "" || id.startsWith("Classifier API model")) continue;
    const targets = pageTargets(models, id);
    if (rows.length === 0) {
      if (!free) {
        input.onPricingReconciliation?.({
          disposition: "unsupported",
          reason_code: "public_model_price_without_rate",
          sample: id,
        });
        continue;
      }
      const targetIndex = targets.length === 1 ? targets[0] : undefined;
      const target = targetIndex === undefined ? undefined : models[targetIndex];
      if (targetIndex === undefined || target === undefined || target.status === "retired") {
        input.onPricingReconciliation?.({
          disposition: targets.length === 0 ? "unbound" : "ambiguous",
          reason_code:
            targets.length === 0 ? "public_free_model_unbound" : "public_free_model_conflict",
          sample: id,
        });
      } else if (target.price_facts.some(({ price }) => !decimalsEqual(price, "0"))) {
        models[targetIndex] = {
          ...target,
          pricing_state: "free",
          price_facts: [],
          raw_price_facts: [
            ...target.raw_price_facts,
            ...target.price_facts.map((rate) => supersededPrice(rate, input.source.id, "Free")),
          ],
        };
        input.onPricingReconciliation?.({
          disposition: "raw",
          reason_code: "first_party_price_conflict_resolved",
          sample: `${id}: Free`,
        });
        input.onPricingReconciliation?.({
          disposition: "explicit_non_numeric",
          reason_code: "free",
        });
      } else if (target.pricing_state === "free" || target.price_facts.length > 0) {
        input.onPricingReconciliation?.({
          disposition: "excluded",
          reason_code: "duplicate_free_evidence",
        });
      } else {
        models[targetIndex] = { ...target, pricing_state: "free" };
        input.onPricingReconciliation?.({
          disposition: "explicit_non_numeric",
          reason_code: "free",
        });
      }
      if (target !== undefined) observedModels.add(target.uid);
      continue;
    }

    for (const row of rows) {
      const { label } = row;
      if (row.prefix !== null) {
        input.onPricingReconciliation?.({
          disposition: "unsupported",
          reason_code: "public_price_shape_unsupported",
          sample: `${id}: ${label}`,
        });
        continue;
      }
      const possible = targets.flatMap((index) => {
        const model = models[index];
        if (model === undefined) return [];
        const rate = pageRate(model, label, row.priceUsd, row.suffix, "USD", input.source.id);
        return rate === undefined ? [] : [{ index, model, rate }];
      });
      const withExistingRate = possible.filter(({ model, rate }) =>
        model.price_facts.some(
          (current) => sourcePriceFactKey(current) === sourcePriceFactKey(rate),
        ),
      );
      const candidates = withExistingRate.length > 0 ? withExistingRate : possible;
      const candidate = candidates.length === 1 ? candidates[0] : undefined;
      if (candidate === undefined) {
        const targetIndex = targets.length === 1 ? targets[0] : undefined;
        const target = targetIndex === undefined ? undefined : models[targetIndex];
        const preserveCachedQuote =
          possible.length === 0 &&
          target !== undefined &&
          target.status !== "retired" &&
          label.startsWith("Cached input (");
        if (preserveCachedQuote) {
          for (const [currency, amount] of [
            ["USD", row.priceUsd],
            ["EUR", row.priceEur],
          ] as const)
            if (amount !== undefined)
              target.raw_price_facts.push(
                rawPricingFact(
                  input.source.id,
                  `public_price:${label}`,
                  "base_price",
                  publicPriceSuffixes.has(label) ? "unknown_unit" : "unknown_meter",
                  {
                    label,
                    amount,
                    denomination: currency,
                    unit: row.suffix ?? label,
                  },
                  { billing_currency: currency },
                ),
              );
          observedModels.add(target.uid);
        }
        input.onPricingReconciliation?.({
          disposition:
            targets.length === 0
              ? "unbound"
              : possible.length === 0
                ? preserveCachedQuote
                  ? "raw"
                  : "unsupported"
                : "ambiguous",
          reason_code:
            targets.length === 0
              ? "public_price_model_unbound"
              : possible.length === 0
                ? "public_price_label_unsupported"
                : "public_price_model_ambiguous",
          sample: `${id}: ${label}`,
        });
        continue;
      }
      if (candidate.model.status === "retired") {
        input.onPricingReconciliation?.({
          disposition: "ambiguous",
          reason_code: "public_price_retired_model_conflict",
          sample: `${id}: ${label}`,
        });
        continue;
      }
      let merged = candidate.model;
      const rates = [candidate.rate];
      if (row.priceEur !== undefined) {
        const eur = pageRate(
          candidate.model,
          label,
          row.priceEur,
          row.suffix,
          "EUR",
          input.source.id,
        );
        if (eur === undefined) throw new Error("Mistral public price mapping was inconsistent");
        rates.push(eur);
      }
      for (const rate of rates)
        merged = selectPublicRate(
          merged,
          rate,
          label,
          input.source.id,
          input.onPricingReconciliation,
          discounts,
        );
      models[candidate.index] = merged;
      observedModels.add(candidate.model.uid);
      reconcileMany(input.onPricingReconciliation, rates.length, {
        disposition: "normalized",
        reason_code: "normalized_public_currency_price",
      });
    }
  }
}

function selectPublicRate(
  model: ProviderModel,
  rate: SourcePriceFact,
  label: string,
  sourceId: string,
  reconcile: Reconcile,
  discounts: DiscountPolicy,
): ProviderModel {
  const current = model.price_facts.find(
    (candidate) => sourcePriceFactKey(candidate) === sourcePriceFactKey(rate),
  );
  const sameAmount = current !== undefined && decimalsEqual(current.price, rate.price);
  const samePage = current?.source_ref === sourceId && !current.derived;
  if (samePage && sameAmount) return model;
  const superseded = current === undefined || sameAmount || samePage ? [] : [current];
  const remaining = model.price_facts.filter(
    (candidate) =>
      samePage || !relatedRate(candidate, rate) || candidate.currency !== rate.currency,
  );
  const selected: SourcePriceFact = {
    ...rate,
    resolution_policy: "mistral_public_price_page_over_repository",
  };
  const hasExplicitCache = model.price_facts.some(
    (candidate) =>
      candidate.meter === "cache_read_text" &&
      !candidate.derived &&
      candidate.currency === selected.currency &&
      candidate.conditions.operation === selected.conditions.operation,
  );
  const additions = [
    selected,
    ...(selected.meter === "cache_read_text"
      ? []
      : derivedPricing(
          [selected],
          discounts.batch && model.capabilities.batch === true,
          discounts.cache && model.capabilities.prompt_cache === true && !hasExplicitCache,
        )),
  ];
  if (superseded.length > 0)
    reconcile?.({
      disposition: "raw",
      reason_code: "first_party_price_conflict_resolved",
      sample: `${model.model_id}: ${label}`,
    });
  return {
    ...model,
    pricing_state: "numeric",
    price_facts: [...remaining, ...additions],
    raw_price_facts: [
      ...model.raw_price_facts,
      ...superseded.map((old) => supersededPrice(old, sourceId, label)),
    ],
  };
}

function supersededPrice(
  rate: SourcePriceFact,
  sourceId: string,
  label: string,
): SourceRawPricingFact {
  return {
    term_key: `repository_price_superseded:${rate.meter}:${rate.currency}`,
    impact: "informational",
    reason: "superseded_value",
    resolution_policy: "mistral_public_price_page_over_repository",
    conditions: rate.conditions,
    source_ref: sourceId,
    raw: {
      label: `Repository price superseded by the dedicated Mistral API pricing page (${label})`,
      amount: rate.price,
      denomination: rate.currency,
      unit: rate.raw_unit ?? rate.unit,
    },
  };
}

function relatedRate(candidate: SourcePriceFact, selected: SourcePriceFact): boolean {
  if (candidate.conditions.operation !== selected.conditions.operation) return false;
  if (candidate.meter === selected.meter && candidate.unit === selected.unit) return true;
  return (
    selected.meter === "input_text" && candidate.meter === "cache_read_text" && candidate.derived
  );
}

function historicalCatalogDrafts(
  bundle: z.infer<typeof linkedBundleSchema>,
  markdown: boolean,
  reconcile: Reconcile,
  signal: (path: string) => void,
) {
  const expected = indexSlugs(bundle.index.body);
  const inventoryIds = new Map(
    [
      ...bundle.index.body.matchAll(/^\|\s*\[[^\]]+\]\(\/models\/([a-z0-9-]+)\)\s*\|([^|]*)\|/gm),
    ].flatMap((match): [string, string][] =>
      match[1] === undefined || match[2] === undefined
        ? []
        : [[match[1], match[2].trim().replace(/^`([^`]+)`$/, "$1")]],
    ),
  );
  const modelDocuments = bundle.documents.flatMap((document) => {
    const match = new URL(document.url).pathname.match(
      markdown
        ? /^\/models\/([a-z0-9-]+)\.md$/
        : /^\/mistralai\/platform-docs-public\/main\/src\/schema\/models\/models\/([a-z0-9-]+)\.ts$/,
    );
    return match?.[1] === undefined ? [] : [{ slug: match[1], body: document.body }];
  });
  const observed = new Set(modelDocuments.map(({ slug }) => slug));
  if (
    modelDocuments.length !== expected.size ||
    observed.size !== modelDocuments.length ||
    [...expected].some((slug) => !observed.has(slug))
  )
    throw new Error("Mistral index and model documents disagree");
  const drafts = modelDocuments.flatMap(({ slug, body }): Draft[] => {
    try {
      const draft = markdown
        ? inventoryIds.get(slug) === ""
          ? undefined
          : markdownDraft(slug, body)
        : parseDraft(slug, body);
      if (markdown && draft !== undefined && draft.apiNames[0] !== inventoryIds.get(slug))
        throw new Error("Mistral model card and inventory API identity disagree");
      if (draft !== undefined) return [draft];
      reconcile?.({
        disposition: "excluded",
        reason_code: "definition_without_api_name",
        sample: slug,
      });
      return [];
    } catch {
      signal(`/models/${slug}`);
      return [];
    }
  });
  return { drafts, definitions: modelDocuments.length };
}

export function parseMistralCatalog(input: Input): SourceParseResult {
  if (input.source.extractor.kind !== "mistral-catalog")
    throw new Error("Wrong Mistral catalog extractor");
  const bundle = linkedBundleSchema.parse(JSON.parse(input.body));
  const html = bundle.index.url === "https://docs.mistral.ai/models";
  const markdown = bundle.index.body.startsWith("# Models Overview");
  const publicDocs = html || markdown;
  const document = (path: string): string =>
    linkedDocumentBody(bundle, path, `Mistral bundle did not contain exactly one ${path}`);
  const optionalDocument = (path: string): string | undefined => {
    const matches = bundle.documents.filter(({ url }) => new URL(url).pathname === path);
    if (matches.length > 1) throw new Error(`Mistral bundle contained repeated ${path}`);
    return matches[0]?.body;
  };
  const extensions = new Set<string>();
  const signal = (path: string): void => {
    extensions.add(path);
  };
  const { drafts, definitions } = html
    ? renderedCatalogDrafts(bundle.index.body, signal)
    : historicalCatalogDrafts(bundle, markdown, input.onPricingReconciliation, signal);
  const endpointsByFeature = publicDocs
    ? markdownFeatureEndpoints()
    : featureEndpoints(
        document("/mistralai/platform-docs-public/main/src/schema/models/schema.ts"),
        document("/mistralai/platform-docs-public/main/src/schema/models/endpoints.ts"),
        signal,
      );
  if (
    publicDocs &&
    !optionalDocument("/studio/audio/speech-to-text/transcribe-in-realtime.md")?.includes(
      "wss://api.mistral.ai/v1/audio/transcriptions/realtime?model=",
    )
  )
    endpointsByFeature.delete("realtime-transcriptions");
  const companion = (path: string, markdownPath: string, previousPath?: string): string =>
    (
      optionalDocument(publicDocs ? markdownPath : path) ??
      (publicDocs && previousPath !== undefined ? optionalDocument(previousPath) : undefined) ??
      ""
    ).replace(/\s+/g, " ");
  const discounts = {
    cache: companion(
      "/mistralai/platform-docs-public/main/src/content/en/docs/studio/conversations/advanced/prompt-caching/page.mdx",
      "/inference/conversations/advanced/prompt-caching.md",
      "/studio/conversations/advanced/prompt-caching.md",
    ).includes("Cached prompt tokens are billed at 10% of the standard input token price"),
    batch: /50% discount/i.test(
      companion(
        "/mistralai/platform-docs-public/main/src/content/en/docs/studio/batch-processing/page.mdx",
        "/inference/batch-processing.md",
      ),
    ),
  };
  reconcileMany(input.onPricingReconciliation, Number(discounts.cache) + Number(discounts.batch), {
    disposition: "normalized",
    reason_code: "normalized_discount_policy",
  });
  for (const [key, valid] of Object.entries(discounts))
    if (!valid)
      input.onPricingReconciliation?.({
        disposition: "unbound",
        reason_code: "discount_policy_drift",
        sample: key,
      });
  const currentByName = new Map<string, string | null>();
  const bySlug = new Map<string, string>();
  for (const draft of drafts) {
    const id = draft.apiNames[0];
    if (id === undefined) continue;
    const active = draft.status === "active" || draft.status === "preview";
    if (active || draft.status === "deprecated") bySlug.set(draft.sourceSlug, id);
    if (!active) continue;
    const current = currentByName.get(draft.name);
    currentByName.set(draft.name, current === undefined || current === id ? id : null);
  }
  const models = drafts.flatMap((draft): ProviderModel[] => {
    const replacement =
      draft.replacementSlug === undefined
        ? currentByName.get(draft.replacement ?? "")
        : bySlug.get(draft.replacementSlug);
    if (replacement === null) signal(`/models/${draft.sourceSlug}/metadata/replacement`);
    const model = sourceModel(
      input,
      draft,
      replacement ?? undefined,
      endpointsByFeature,
      discounts,
      signal,
    );
    return model === undefined ? [] : [model];
  });
  reconcileDrafts(drafts, input.onPricingReconciliation);
  if (extensions.size > 0) input.onContractFinding?.(contractExtensionEvidence([...extensions]));
  const modelCount = new Set(models.map((model) => model.uid)).size;
  assertItemCount(
    "Mistral model definitions",
    definitions,
    input.source.extractor.minModels,
    input.source.extractor.maxModels,
  );
  if (modelCount === 0) throw new Error("Mistral catalog contained no callable models");
  return {
    models: models.sort((left, right) => left.uid.localeCompare(right.uid)),
    inference_prices: models
      .filter((model) => model.status !== "retired")
      .flatMap((model) =>
        [...new Set([model.model_id, ...model.aliases])].flatMap((model_id) =>
          (["sync", "batch"] as const).map((offer_key) => ({
            model_id,
            model_ref: model.uid,
            source_ref: input.source.id,
            offer_key,
            fixed_selectors: [],
            evidence: [
              {
                source_ref: input.source.id,
                locator: {
                  kind: "provider_key" as const,
                  value: JSON.stringify([model.model_id, model_id]),
                },
              },
            ],
          })),
        ),
      ),
  };
}

function pricingModel(
  input: Input,
  target: NonNullable<Input["catalogModels"]>[number],
): ProviderModel {
  return {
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
    api_endpoints: target.api_endpoints,
    capabilities: { ...target.capabilities },
    status: target.status,
  };
}

function catalogRates(target: NonNullable<Input["catalogModels"]>[number]): SourcePriceFact[] {
  if (target.price_facts === undefined)
    throw new Error("Mistral pricing requires parsed catalog-price context");
  return target.price_facts.map((rate) => ({ ...rate }));
}

function catalogDiscountPolicy(models: readonly ProviderModel[]): DiscountPolicy {
  return {
    cache: models.some(({ price_facts }) =>
      price_facts.some(({ meter }) => meter === "cache_read_text"),
    ),
    batch: models.some(({ price_facts }) =>
      price_facts.some(({ conditions }) => conditions.service_tier === "batch"),
    ),
  };
}

export function parseMistralPricing(input: Input): SourceParseResult {
  if (input.source.extractor.kind !== "mistral-pricing")
    throw new Error("Wrong Mistral pricing extractor");
  const catalogModels = input.catalogModels;
  if (catalogModels === undefined) throw new Error("Mistral pricing requires the catalog");
  const bundle = linkedBundleSchema.parse(JSON.parse(input.body));
  const documents = new Map<string, string | null>();
  for (const { url, body } of bundle.documents)
    documents.set(url, documents.has(url) ? null : body);
  const parsedCards = parseMistralPricingCards(bundle.index.body, input.onPricingReconciliation);
  assertItemCount(
    "Mistral pricing cards",
    parsedCards.length,
    input.source.extractor.minCards,
    input.source.extractor.maxCards,
  );
  const cards = parsedCards
    .filter((card) => {
      if (!card.nonHosted) return true;
      input.onPricingReconciliation?.({
        disposition: "excluded",
        reason_code: "price_row_outside_reviewed_catalog",
        sample: card.title,
      });
      return false;
    })
    .map((card) => {
      if (card.id !== "") return card;
      const linkedIds = new Set(
        card.modelUrls.flatMap((url) => {
          const body = documents.get(url);
          if (body == null) return [];
          const $ = load(body);
          if ($('h1[data-slot="heading-title"]').length !== 1) return [];
          const ids = [
            ...new Set(
              $('button[data-slot="badge"][title^="Click to copy: "]')
                .toArray()
                .flatMap((element) => {
                  const id = $(element).attr("title")?.slice("Click to copy: ".length);
                  return id !== undefined &&
                    modelIdSchema.safeParse(id).success &&
                    $(element).text().trim() === id
                    ? [id]
                    : [];
                }),
            ),
          ];
          return ids.length === 1 ? ids : [];
        }),
      );
      if (linkedIds.size > 0) {
        const [id] = linkedIds;
        if (linkedIds.size !== 1 || id === undefined) return card;
        const targets = catalogModels.filter(
          (model) =>
            model.status !== "retired" && (model.model_id === id || model.aliases.includes(id)),
        );
        return targets.length === 1 && targets[0] !== undefined
          ? { ...card, id: targets[0].model_id }
          : card;
      }
      // The page no longer exposes clipboard IDs. Only a unique, exact active catalog title
      // can replace that identity evidence; do not derive an API ID from a documentation slug.
      const matches = catalogModels.filter(
        (model) => model.status === "active" && model.name === card.title,
      );
      return matches.length === 1 && matches[0] !== undefined
        ? { ...card, id: matches[0].model_id }
        : card;
    });
  const models = catalogModels.map((target) => {
    if (target.pricing_state === undefined)
      throw new Error("Mistral pricing requires parsed catalog-price context");
    const model = pricingModel(input, target);
    model.pricing_state = target.pricing_state;
    model.price_facts = catalogRates(target);
    return model;
  });
  const observedModels = new Set<string>();
  publicPricing(input, models, cards, catalogDiscountPolicy(models), observedModels);
  const page = load(bundle.index.body);
  const tabular = page("mistral-block-card-model").length === 0;
  const hasPolicyDocuments = bundle.documents.some(
    ({ url }) => url === mistralCurrencyUrl || url === mistralPriorityUrl,
  );
  const policy =
    tabular || hasPolicyDocuments
      ? parseMistralPricingPolicy(bundle, input.source.id, input.onPricingReconciliation)
      : undefined;
  const regionalScope =
    bundle.documents.some(
      ({ url }) => url === "https://docs.mistral.ai/inference/regional-inference.md",
    ) || (input.inventoryModels?.length ?? 0) > 0;
  if (tabular && /Regional inference/i.test(page.text()) && !regionalScope)
    input.onPricingReconciliation?.({
      disposition: "excluded",
      reason_code: "regional_pricing_requires_model_availability",
    });
  let missingEuroPolicy = false;
  for (const model of models) {
    const regionalContext = {
      ...model,
      price_facts: model.price_facts.map((rate) => ({ ...rate })),
      raw_price_facts: [...model.raw_price_facts],
    };
    if (policy !== undefined) applyMistralPricingPolicy(regionalContext, policy, undefined);
    const regional = regionalMistralPrices(input, regionalContext, policy);
    if (regional.rates.length > 0 || regional.raw.length > 0)
      input.onPricingReconciliation?.({
        disposition: regional.rates.length > 0 ? "normalized" : "unbound",
        reason_code:
          regional.rates.length > 0 ? "normalized_regional_price" : "regional_policy_unavailable",
        sample: model.model_id,
      });
    model.price_facts = model.price_facts.filter(
      ({ source_ref }) => source_ref === input.source.id,
    );
    model.raw_price_facts = model.raw_price_facts.filter(
      ({ source_ref }) => source_ref === input.source.id,
    );
    if (!observedModels.has(model.uid)) model.pricing_state = "unknown";
    if (
      policy !== undefined &&
      applyMistralPricingPolicy(model, policy, input.onPricingReconciliation)
    )
      missingEuroPolicy = true;
    model.price_facts.push(...regional.rates);
    model.raw_price_facts.push(...regional.raw);
    if (regional.rates.length > 0) model.pricing_state = "numeric";
  }
  if (missingEuroPolicy)
    input.onPricingReconciliation?.({
      disposition: "unbound",
      reason_code: "pricing_policy_unavailable",
      sample: "currency",
    });
  const commercialFacts = extractMistralCommercialFacts(
    {
      models,
      sourceId: input.source.id,
      documents: bundle.documents,
      ...(input.onPricingReconciliation === undefined
        ? {}
        : { reconcile: input.onPricingReconciliation }),
    },
    cards,
  );
  const pricingInputs = [
    ...extractMistralPricingInputs(
      bundle.documents,
      input.source.id,
      input.onContractFinding,
      input.onPricingReconciliation,
    ),
    ...(policy?.inputs ?? []),
  ];
  return {
    models: models
      .filter(
        ({ pricing_state, price_facts, raw_price_facts }) =>
          pricing_state !== "unknown" || price_facts.length > 0 || raw_price_facts.length > 0,
      )
      .sort((left, right) => left.uid.localeCompare(right.uid)),
    commercial_facts: commercialFacts,
    pricing_inputs: pricingInputs,
    ...(regionalScope ||
    models.some(({ price_facts, raw_price_facts }) =>
      [...price_facts, ...raw_price_facts].some(
        ({ conditions }) => conditions.region !== undefined,
      ),
    )
      ? {
          vocabulary: ["global", "eu", "us"].map((region) => ({
            kind: "categorical_value" as const,
            key: region,
            dimension: { namespace: "kmodels" as const, value: "region" as const },
            definition: `Provider-published region value "${region}"`,
            label: region === "global" ? "Global endpoint" : `${region.toUpperCase()} endpoint`,
          })),
        }
      : {}),
  };
}

function apiOperations(capabilities: z.infer<typeof apiCapabilitiesSchema>): ModelTask[] {
  const result: ModelTask[] = [];
  if (capabilities.completion_chat || capabilities.completion_fim) result.push("text_generation");
  if (capabilities.classification) result.push("classification");
  if (capabilities.moderation) result.push("moderation");
  if (capabilities.ocr) result.push("ocr");
  if (capabilities.audio_transcription || capabilities.audio_transcription_realtime)
    result.push("transcription");
  if (capabilities.audio_speech) result.push("speech_synthesis");
  return result;
}

function apiModalities(
  capabilities: z.infer<typeof apiCapabilitiesSchema>,
): ProviderModel["modalities"] {
  const input: Modality[] = [];
  const output: Modality[] = [];
  if (
    capabilities.completion_chat ||
    capabilities.completion_fim ||
    capabilities.classification ||
    capabilities.moderation ||
    capabilities.audio_speech
  )
    input.push("text");
  if (capabilities.vision) input.push("image");
  if (capabilities.ocr) input.push("image", "pdf");
  if (
    capabilities.audio ||
    capabilities.audio_transcription ||
    capabilities.audio_transcription_realtime
  )
    input.push("audio");
  if (
    capabilities.completion_chat ||
    capabilities.completion_fim ||
    capabilities.ocr ||
    capabilities.audio_transcription ||
    capabilities.audio_transcription_realtime
  )
    output.push("text");
  if (capabilities.audio_speech) output.push("audio");
  return { input: unique(input), output: unique(output) };
}

function flag(value: boolean | undefined): boolean | "unknown" {
  return value ?? "unknown";
}

export function parseMistralApi(input: Input): ProviderModel[] {
  const raw: unknown = JSON.parse(input.body);
  const list = apiListSchema.parse(raw);
  const extensions = new Set<string>();
  if (raw !== null && typeof raw === "object")
    for (const key of Object.keys(raw)) if (!apiRootKeys.has(key)) extensions.add(`/${key}`);
  for (const item of list.data) {
    if (item === null || typeof item !== "object") continue;
    const capabilities = Reflect.get(item, "capabilities");
    if (capabilities === null || typeof capabilities !== "object") continue;
    for (const key of Object.keys(capabilities))
      if (!apiCapabilityKeys.has(key)) extensions.add(`/models/*/capabilities/${key}`);
  }
  if (extensions.size > 0) input.onContractFinding?.(contractExtensionEvidence([...extensions]));
  const publicIds =
    input.catalogModels === undefined
      ? undefined
      : new Set(input.catalogModels.flatMap(({ model_id, aliases }) => [model_id, ...aliases]));
  const publicItems =
    publicIds === undefined
      ? list.data
      : list.data.filter((item) => {
          const id =
            item !== null && typeof item === "object" ? Reflect.get(item, "id") : undefined;
          return typeof id !== "string" || publicIds.has(id);
        });
  const items = recognizeItems({
    label: "Mistral API model",
    items: publicItems,
    schema: apiItemSchema,
    modelId: "id",
    rootKeys: [
      ...Object.keys(apiCommonShape),
      "type",
      ...(input.source.extractor.kind === "mistral-api"
        ? (input.source.extractor.knownFields ?? [])
        : []),
    ],
    skipInvalidItems: true,
    ...(input.onContractFinding === undefined ? {} : { onFinding: input.onContractFinding }),
  });
  const models = items.flatMap((value): ProviderModel[] => {
    if (value.type !== "base") return [];
    const region =
      input.source.extractor.kind === "mistral-api" ? input.source.extractor.region : undefined;
    const publicModel =
      region === undefined
        ? undefined
        : input.catalogModels?.find(({ model_id }) => model_id === value.id);
    if (region !== undefined) {
      if (publicModel === undefined) return [];
      if (items.filter(({ id }) => id === value.id).length !== 1) {
        input.onContractFinding?.(contractExtensionEvidence(["/models/*/id"]));
        return [];
      }
      const billing = modelIdSchema.nullish().safeParse(value.billing_model_name);
      if (
        !billing.success ||
        (billing.data != null &&
          input.catalogModels?.some(
            (other) =>
              other.model_id !== publicModel.model_id &&
              [other.model_id, ...other.aliases].includes(billing.data ?? ""),
          ))
      ) {
        input.onContractFinding?.(contractExtensionEvidence(["/models/*/billing_model_name"]));
        return [];
      }
    }
    const deprecation = value.deprecation?.slice(0, 10);
    const deprecated =
      deprecation === undefined ? false : deprecation <= input.observedAt.slice(0, 10);
    return [
      {
        ...baseModel({
          providerId: input.provider.id,
          id: value.id,
          name: value.name ?? value.id,
          sourceId: input.source.id,
          observedAt: input.observedAt,
        }),
        ...(value.description == null ? {} : { description: value.description }),
        aliases:
          region === undefined
            ? unique((value.aliases ?? []).filter((alias) => alias !== value.id))
            : [],
        ...(region === undefined
          ? {}
          : {
              availability: [{ region, deployment_type: "managed_api" }],
              api_endpoints: [
                ...(value.capabilities.completion_chat === true
                  ? [{ name: "Chat Completions", path: "/v1/chat/completions" }]
                  : []),
                ...(value.capabilities.completion_fim === true
                  ? [{ name: "FIM", path: "/v1/fim/completions" }]
                  : []),
                ...(publicModel?.tasks.includes("embeddings")
                  ? [{ name: "Embeddings", path: "/v1/embeddings" }]
                  : []),
                ...(value.capabilities.ocr === true ? [{ name: "OCR", path: "/v1/ocr" }] : []),
                ...(value.capabilities.audio_transcription === true
                  ? [{ name: "Audio Transcriptions", path: "/v1/audio/transcriptions" }]
                  : []),
                ...(value.capabilities.audio_transcription_realtime === true
                  ? [
                      {
                        name: "Realtime Audio Transcriptions",
                        path: "/v1/audio/transcriptions/realtime",
                      },
                    ]
                  : []),
                ...(value.capabilities.audio_speech === true
                  ? [{ name: "Audio Speech", path: "/v1/audio/speech" }]
                  : []),
              ],
            }),
        tasks: apiOperations(value.capabilities),
        raw_type: value.type,
        modalities: apiModalities(value.capabilities),
        capabilities: {
          ...unknownCapabilities(),
          reasoning: flag(value.capabilities.reasoning),
          tool_call: flag(value.capabilities.function_calling),
          fine_tuning: flag(value.capabilities.fine_tuning),
        },
        limits:
          value.max_context_length === undefined
            ? {}
            : { context_tokens: value.max_context_length },
        ...(deprecation === undefined ? {} : { deprecated_at: deprecation }),
        status: value.deprecation === undefined ? "unknown" : deprecated ? "deprecated" : "active",
        replacement_model_ids:
          value.deprecation_replacement_model == null ? [] : [value.deprecation_replacement_model],
      },
    ];
  });
  return models.sort((left, right) => left.uid.localeCompare(right.uid));
}
