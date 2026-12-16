import { load } from "cheerio";
import { linkedBundleSchema, linkedDocumentBody, type LinkedBundle } from "./bundle.ts";
import { modelIdSchema } from "./identity.ts";
import { markdownProse, markdownSection } from "./markdown.ts";
import type { SourceManifest } from "./manifests.ts";
import { baseModel } from "./model.ts";
import { openApiYamlSchemaReader } from "./openapi-yaml.ts";
import { yamlPath } from "./yaml.ts";
import { decimalsEqual, multiplyDecimal } from "./pricing.ts";
import type { PricingReconciliationItem } from "./pricing-reconciliation.ts";
import type {
  ParsedProviderModel,
  SourcePriceFact,
  SourcePricingInputFact,
} from "./pricing-source.ts";
import { isPublishedTime } from "./pricing-time.ts";
import type { Modality, Provider } from "./schema.ts";
import {
  assertItemCount,
  contractExtensionEvidence,
  type SourceContractEvidence,
} from "./source-contract.ts";
import type { SourceParseResult } from "./source-parse.ts";
import { typesafeOfferKey } from "./typesafe-commercial.ts";

interface Input {
  provider: Provider;
  source: SourceManifest;
  body: string;
  observedAt: string;
  onContractFinding?: (finding: SourceContractEvidence) => void;
  onPricingReconciliation?: (item: PricingReconciliationItem) => void;
}

interface Table {
  header: string[];
  rows: string[][];
}

interface ModelRecord {
  name: string;
  idCell: string;
  fields: Map<string, string>;
}

function section(body: string, title: string): string {
  const content = markdownSection(body, 2, title);
  if (content === undefined) throw new Error(`TypeSafe ${title} section is missing or ambiguous`);
  return content;
}

function cells(line: string): string[] {
  return line
    .trim()
    .replace(/^\|/, "")
    .replace(/\|$/, "")
    .split("|")
    .map((cell) => cell.trim());
}

function tables(body: string): Table[] {
  const lines = body.split(/\r?\n/);
  const result: Table[] = [];
  for (let index = 0; index < lines.length; index += 1) {
    const line = lines[index] ?? "";
    if (!line.trim().startsWith("|")) continue;
    const header = cells(line);
    const separator = cells(lines[++index] ?? "");
    if (header.length !== separator.length || !separator.every((cell) => /^:?-+:?$/.test(cell)))
      throw new Error("TypeSafe table header changed");
    const rows: string[][] = [];
    while ((lines[index + 1] ?? "").trim().startsWith("|")) {
      const row = cells(lines[++index] ?? "");
      if (row.length !== header.length) throw new Error("TypeSafe table row changed");
      rows.push(row);
    }
    result.push({ header, rows });
  }
  return result;
}

function codeId(value: string | undefined): string {
  const id = value?.match(/^`([^`]+)`$/)?.[1];
  return modelIdSchema.parse(id);
}

function modelRecords(table: Table): ModelRecord[] {
  const [first, second] = table.header;
  if (table.header.length === 2 && first !== undefined && first !== "") {
    if (second === undefined) throw new Error("TypeSafe model table changed");
    const fields = new Map<string, string>();
    for (const row of table.rows) {
      const [key, value] = row;
      if (!key || !value || fields.has(key)) throw new Error("TypeSafe model field changed");
      fields.set(key, value);
    }
    return [{ name: first, idCell: second, fields }];
  }
  if (first !== "" || table.header.length < 2 || table.header.slice(1).some((name) => !name))
    throw new Error("TypeSafe model table changed");
  const records = table.header.slice(1).map((name) => ({
    name,
    fields: new Map<string, string>(),
  }));
  for (const row of table.rows) {
    const key = row[0];
    if (!key) throw new Error("TypeSafe model field changed");
    for (const [index, value] of row.slice(1).entries()) {
      const record = records[index];
      if (record === undefined || !value || record.fields.has(key))
        throw new Error("TypeSafe model field changed");
      record.fields.set(key, value);
    }
  }
  return records.map((record) => {
    const idCell = record.fields.get("Model ID");
    if (idCell === undefined) throw new Error("TypeSafe model field changed");
    return { ...record, idCell };
  });
}

function signal(input: Input, path: string): void {
  input.onContractFinding?.(contractExtensionEvidence([path]));
}

const priceField = "Price (per Btok / per Mtok)";
const standardPriceField = "Standard price (per Btok / per Mtok)";
const reviewedModelFields = new Set([
  "Model ID",
  priceField,
  standardPriceField,
  "Long-term support",
  "Rate limits",
  "Context length",
  "Input",
  "Question types",
]);

// The `Input` row publishes the accepted input kinds; the modality vocabulary has no separate
// label for reading images from the request.
const reviewedInputs = new Map<string, Modality[]>([
  ["Text", ["text"]],
  ["Text, images", ["text", "image"]],
]);

// `Box` publishes a box-callout answer, which has no exact canonical task family yet.
const reviewedQuestionTypes = new Set(["Noul", "Choice", "Score", "Box"]);

function inputModalities(label: string | undefined): Modality[] | undefined {
  if (label === undefined) return undefined;
  // Older revisions published the negative constraints inline instead of a label list.
  if (label.startsWith("Text only.")) return ["text"];
  return reviewedInputs.get(label);
}

function questionTypes(value: string | undefined): string[] | undefined {
  if (value === undefined) return undefined;
  const types = value
    .split(",")
    .map((type) => type.trim())
    .filter((type) => type !== "");
  return types.length > 0 && types.every((type) => reviewedQuestionTypes.has(type))
    ? types
    : undefined;
}

function calendarDate(month: string, day: string, year: string): string | undefined {
  const index =
    "January February March April May June July August September October November December"
      .split(" ")
      .indexOf(month);
  if (index < 0) return undefined;
  const date = `${year}-${String(index + 1).padStart(2, "0")}-${day.padStart(2, "0")}`;
  return isPublishedTime(date, "date") ? date : undefined;
}

function modelReleaseDates(
  input: Input,
  current: string,
  models: Iterable<ParsedProviderModel>,
): void {
  const records = [...models];
  const dates = new Map<ParsedProviderModel, Set<string>>();
  for (const match of current.matchAll(
    /^([^\n]+?) is the newest Jev release, available from ([A-Z][a-z]+) ([1-9]\d?), (\d{4})\.$/gmu,
  )) {
    const [, name, month, day, year] = match;
    const targets = records.filter((model) => model.name === name);
    if (targets.length === 0) continue;
    const target = targets[0];
    const value = calendarDate(month ?? "", day ?? "", year ?? "");
    if (targets.length !== 1 || target === undefined || value === undefined) {
      signal(input, "/models/release-date");
      continue;
    }
    const observed = dates.get(target) ?? new Set<string>();
    observed.add(value);
    dates.set(target, observed);
  }
  for (const [model, values] of dates) {
    if (values.size === 1) model.release_date = [...values][0];
    else signal(input, "/models/release-date");
  }
}

function introductoryRate(current: string) {
  if (!/^> .*API usage through |^> The introductory rate /m.test(current)) return undefined;
  const headings = [
    ...current.matchAll(
      /^> \*\*(\d+)% off (.+?) API usage through ([A-Z][a-z]+) (\d{1,2}), (\d{4}) \(UTC\)\.\*\*$/gm,
    ),
  ];
  const statements = [
    ...current.matchAll(
      /^> The introductory rate for (`[^`]+`) is ((?:\\)?\$(\d+(?:\.\d+)?)) per million input tokens\. The standard rate of (?:\\)?\$(\d+(?:\.\d+)?) per million input tokens applies automatically starting ([A-Z][a-z]+) (\d{1,2}), (\d{4}) at 00:00 UTC\. Output tokens remain free\.$/gm,
    ),
  ];
  const [heading] = headings;
  const [statement] = statements;
  const [, discount, name, endMonth, endDay, endYear] = heading ?? [];
  const [, id, raw, amount, standard, month, day, year] = statement ?? [];
  const through = calendarDate(endMonth ?? "", endDay ?? "", endYear ?? "");
  const from = calendarDate(month ?? "", day ?? "", year ?? "");
  if (
    headings.length !== 1 ||
    statements.length !== 1 ||
    heading === undefined ||
    statement === undefined ||
    amount === undefined ||
    standard === undefined ||
    raw === undefined ||
    through === undefined ||
    from === undefined ||
    Date.parse(from) - Date.parse(through) !== 86_400_000 ||
    Number(discount) <= 0 ||
    Number(discount) >= 100 ||
    !decimalsEqual(
      multiplyDecimal(amount, "100"),
      multiplyDecimal(standard, String(100 - Number(discount))),
    )
  )
    throw new Error("TypeSafe introductory price contract changed");
  return {
    id: codeId(id),
    name,
    amount,
    standard,
    raw,
    cutoff: `${from}T00:00:00.000Z`,
    validity: `${heading[0]}\n${statement[0]}`,
  };
}

function regionalTariff(prose: string) {
  if (!/^## Regional endpoints[ \t]*$/m.test(prose)) return undefined;
  const regional = section(prose, "Regional endpoints");
  const automatic =
    /^By default, `(api\.typesafe\.ai)` routes requests based on your location and current service load\. Processing regions can vary between requests\.$/m.exec(
      regional,
    );
  const us =
    /^For US-only processing, use `(api\.us\.typesafe\.ai)`\. (Requests to this endpoint cost \*\*(\d+(?:\.\d+)?)× the model’s rate\*\*\.)(?: |$)/m.exec(
      regional,
    );
  if (
    automatic?.[1] === undefined ||
    us?.[1] === undefined ||
    us[2] === undefined ||
    us[3] === undefined
  )
    throw new Error("TypeSafe regional endpoint tariff changed");
  return { automatic: automatic[1], us: us[1], quote: us[2], multiplier: us[3] };
}

function tokenRates(
  input: Input,
  id: string,
  rawPrice: string,
  million: string,
  outputQuote: string,
  intro: ReturnType<typeof introductoryRate>,
  regional: ReturnType<typeof regionalTariff>,
): SourcePriceFact[] {
  const standard: SourcePriceFact = {
    meter: "input_text",
    price: million,
    raw_price: rawPrice,
    raw_unit: "per Mtok",
    currency: "USD",
    unit: "million_tokens",
    conditions: {},
    source_ref: input.source.id,
    source_locator: { kind: "provider_key", value: id },
    derived: false,
  };
  const rates: SourcePriceFact[] = [
    standard,
    { ...standard, meter: "output_data", price: "0", raw_price: outputQuote },
  ];
  if (intro !== undefined) {
    rates.push({
      ...standard,
      price: intro.amount,
      raw_price: intro.raw,
      raw_unit: "per million input tokens",
      conditions: { effective_until: intro.cutoff, effective_until_exclusive: true },
      raw_validity: intro.validity,
    });
    standard.conditions = { effective_from: intro.cutoff };
    standard.raw_validity = intro.validity;
  }
  if (regional === undefined) return rates;
  return rates.flatMap((rate) => [
    { ...rate, conditions: { ...rate.conditions, endpoint: regional.automatic } },
    {
      ...rate,
      price: multiplyDecimal(rate.price, regional.multiplier),
      conditions: { ...rate.conditions, endpoint: regional.us },
      derived: true,
      derivation: regional.quote,
    },
  ]);
}

function reviewIndex(bundle: LinkedBundle): void {
  const body = linkedDocumentBody(bundle, "/llms.txt", "TypeSafe documentation index is missing");
  const paths = new Set(
    [...body.matchAll(/\]\((https:\/\/docs\.typesafe\.ai\/[^)]+)\)/g)].map(
      (match) => new URL(match[1] ?? "").pathname,
    ),
  );
  if (!paths.has("/models.md") || !(paths.has("/api.md") || paths.has("/api/system-one.md")))
    throw new Error("TypeSafe index omitted catalog or API documentation");
  for (const path of paths) {
    // SDK usage pages describe client mechanics; they are not commercial surfaces.
    if (path.startsWith("/sdk/") || path.startsWith("/cookbooks/")) continue;
    if (/(?:pricing|billing|cost|usage|account|credits|plans|batch|caching)/i.test(path))
      throw new Error("TypeSafe index contains an unreviewed commercial document");
  }
}

function schemaRefs(
  block: string | undefined,
  indentation: number,
  sequence = false,
): string[] | undefined {
  const prefix = " ".repeat(indentation) + (sequence ? "- $ref:" : "$ref:");
  if (block === undefined) return;
  const refs: string[] = [];
  for (const line of block.split(/\r?\n/)) {
    if (!line.startsWith(prefix)) continue;
    const ref = line
      .slice(prefix.length)
      .trim()
      .match(/^(['"])(#[^'"]+)\1$/)?.[2];
    if (ref === undefined) return;
    refs.push(ref);
  }
  return refs;
}

function systemOneSpec(body: string): string | undefined {
  const content = markdownSection(body, 2, "OpenAPI");
  if (content === undefined) return;
  const blocks = [
    ...content.matchAll(
      /^(`{3,})yaml https:\/\/api\.typesafe\.ai\/openapi\.json post \/v1\/systemone\r?\n([\s\S]*?)^\1[ \t]*$/gm,
    ),
  ];
  return blocks.length === 1 ? blocks[0]?.[2] : undefined;
}

function operationSchema(spec: string, side: "request" | "response"): string | undefined {
  const path = [
    "paths",
    "/v1/systemone",
    "post",
    ...(side === "request" ? ["requestBody"] : ["responses", "200"]),
    "content",
    "application/json",
    "schema",
  ];
  const refs = schemaRefs(yamlPath(spec, path), path.length * 2);
  return refs?.length === 1
    ? refs[0]?.match(/^#\/components\/schemas\/([A-Za-z0-9_-]+)$/)?.[1]
    : undefined;
}

function typedQuestions(spec: string): boolean {
  const request = operationSchema(spec, "request");
  const response = operationSchema(spec, "response");
  if (request === undefined || response === undefined) return false;
  const read = openApiYamlSchemaReader(spec);
  const answers = read(response, ["answers"], "map_value");
  if (answers.length !== 1 || answers[0] !== "object") return false;
  const questions = yamlPath(spec, [
    "components",
    "schemas",
    request,
    "properties",
    "questions",
    "additionalProperties",
  ]);
  const requestRefs = schemaRefs(questions, 12);
  if (requestRefs?.length !== 1 || requestRefs[0] !== "#/components/schemas/Question") return false;
  const union = yamlPath(spec, ["components", "schemas", "Question", "oneOf"]);
  const alternatives = schemaRefs(union, 8, true);
  return ["Noul", "Choice", "Score"].every((name) => {
    const type = yamlPath(spec, ["components", "schemas", `${name}Question`, "properties", "type"]);
    const constants = type?.split(/\r?\n/).filter((line) => line.startsWith("          const:"));
    const types = read(`${name}Question`, ["type"]);
    return (
      alternatives?.filter((ref) => ref === `#/components/schemas/${name}Question`).length === 1 &&
      types.length === 1 &&
      types[0] === "string" &&
      constants?.length === 1 &&
      constants[0] === `          const: ${name.toLowerCase()}`
    );
  });
}

function usageInput(
  sourceRef: string,
  key: "input_tokens" | "output_tokens",
): SourcePricingInputFact {
  return {
    key: `systemone.${key}`,
    channel: "response",
    locator: { kind: "json_pointer", value: `/usage/${key}` },
    availability: "conditional",
    source_ref: sourceRef,
  };
}

function accounting(
  input: Input,
  body: string | undefined,
  spec: string | undefined,
): SourcePricingInputFact[] {
  if (body === undefined) return [];
  if (/^## OpenAPI\s*$/m.test(body)) {
    const read = spec === undefined ? undefined : openApiYamlSchemaReader(spec);
    const response = spec === undefined ? undefined : operationSchema(spec, "response");
    return (["input_tokens", "output_tokens"] as const).flatMap((key) => {
      const types = response === undefined ? undefined : read?.(response, ["usage", key]);
      if (types?.length !== 1 || types[0] !== "integer") {
        signal(input, `/api/usage/${key}`);
        return [];
      }
      return [usageInput(input.source.id, key)];
    });
  }
  if (!/^## Response body\s*$/m.test(body)) {
    signal(input, "/api/response-body");
    return [];
  }
  // MDX self-closing fields must not acquire later fields as children during HTML recovery.
  const $ = load(section(body, "Response body"), { xml: { lowerCaseTags: true } });
  const usage = $('responsefield[name="usage"][type="object"]').filter(
    (_index, field) => $(field).parents("responsefield").length === 0,
  );
  return (["input_tokens", "output_tokens"] as const).flatMap((key) => {
    const fields = usage
      .find(`responsefield[name="${key}"]`)
      .filter((_index, field) => $(field).parents("responsefield").first().is(usage));
    if (usage.length !== 1 || fields.length !== 1 || fields.attr("type") !== "integer") {
      signal(input, `/api/usage/${key}`);
      return [];
    }
    return [usageInput(input.source.id, key)];
  });
}

export function parseTypesafeCatalog(input: Input): SourceParseResult {
  if (input.source.extractor.kind !== "typesafe-catalog")
    throw new Error("Wrong TypeSafe extractor");
  const bundle = linkedBundleSchema.parse(JSON.parse(input.body));
  reviewIndex(bundle);
  const body = markdownProse(bundle.index.body.replace(/\r\n/g, "\n"));
  const current = section(body, "Current models");
  const introduction = body.split(/^## /m, 1)[0] ?? "";
  const linkedOperation =
    /(?:^|\. )Use the `model` field in \[`POST \/v1\/systemone`\]\(https:\/\/docs\.typesafe\.ai\/api\) to select a model\.$/m.test(
      introduction,
    );
  if (
    !linkedOperation &&
    !/Every model on this page is served by the same endpoint, `POST \/v1\/systemone`/.test(
      introduction,
    )
  )
    throw new Error("TypeSafe model endpoint contract changed");
  const outputQuote =
    /^[-*] \*\*Price:\*\* (?:Charged|You pay) per input token\. (Output tokens are free\.) A Btok is a billion tokens and an Mtok is a million tokens\.$/m.exec(
      current,
    )?.[1];
  if (outputQuote === undefined) throw new Error("TypeSafe token billing contract changed");
  const intro = introductoryRate(current);
  const regional = regionalTariff(body);
  if (regional !== undefined)
    input.onPricingReconciliation?.({
      disposition: "normalized",
      reason_code: "regional_endpoint_multiplier_applied",
      sample: regional.us,
    });
  const apiDocuments = bundle.documents.filter(
    ({ url }) =>
      url === "https://docs.typesafe.ai/api/system-one.md" ||
      url === "https://docs.typesafe.ai/api.md",
  );
  const api = apiDocuments.length === 1 ? apiDocuments[0]?.body : undefined;
  const spec = api === undefined ? undefined : systemOneSpec(api);
  const pricingInputs = accounting(input, api, spec);
  const typed =
    api !== undefined &&
    (/^## OpenAPI\s*$/m.test(api)
      ? spec !== undefined && typedQuestions(spec)
      : /Picks one option from a set you define\./.test(api) &&
        ["noul", "choice", "score"].every((type) => api.includes(`type="&#x22;${type}&#x22;"`)));
  if (!typed) signal(input, "/api/question-types");
  const byId = new Map<string, ParsedProviderModel>();
  for (const table of tables(current)) {
    for (const { name, idCell, fields } of modelRecords(table)) {
      const id = codeId(idCell);
      if (byId.has(id)) throw new Error("Duplicate TypeSafe model ID");
      for (const key of fields.keys()) {
        if (reviewedModelFields.has(key)) continue;
        if (/price|cost|billing|discount|cache/i.test(key))
          throw new Error("Unreviewed TypeSafe price field");
        signal(input, "/models/fields/extension");
      }
      const legacyPrice = fields.get(priceField);
      const standardPrice = fields.get(standardPriceField);
      if (standardPrice !== undefined && regional === undefined)
        throw new Error("TypeSafe regional endpoint tariff is missing");
      const rawPrice = standardPrice ?? legacyPrice;
      const prices = rawPrice?.match(/^(?:\\)?\$(\d+(?:\.\d+)?)\s*\/\s*(?:\\)?\$(\d+(?:\.\d+)?)$/);
      const billion = prices?.[1];
      const million = prices?.[2];
      if (
        rawPrice === undefined ||
        (standardPrice !== undefined && legacyPrice !== undefined) ||
        million === undefined ||
        billion === undefined ||
        !decimalsEqual(multiplyDecimal(million, "1000"), billion)
      )
        throw new Error("TypeSafe token prices are missing or inconsistent");
      const modelIntro = intro?.id === id ? intro : undefined;
      if (modelIntro !== undefined) {
        if (
          standardPrice === undefined ||
          modelIntro.name !== name ||
          !decimalsEqual(modelIntro.standard, million)
        )
          throw new Error("TypeSafe introductory price does not match its model's standard price");
      }
      const model = baseModel({
        providerId: input.provider.id,
        id,
        name,
        sourceId: input.source.id,
        observedAt: input.observedAt,
      });
      model.status = "active";
      model.api_endpoints = [{ name: "System One", path: "/v1/systemone" }];
      const rawQuestionTypes = fields.get("Question types");
      const types = questionTypes(rawQuestionTypes);
      if (rawQuestionTypes !== undefined && types === undefined)
        signal(input, "/models/question-types");
      // A published question-type row is the most exact per-model evidence; the shared API
      // contract remains the fallback for tables that omit the row.
      if (types === undefined ? typed : types.some((type) => type !== "Noul"))
        model.capabilities.structured_output = true;
      if (types === undefined ? typed : types.includes("Choice")) {
        model.tasks = ["classification"];
        model.task_evidence = [
          {
            task: "classification",
            source_ref: input.source.id,
            namespace: "typesafe.question_type",
            raw_value: "choice",
            kind: "provider_type",
          },
        ];
      }
      const modalities = inputModalities(fields.get("Input"));
      if (modalities === undefined) signal(input, "/models/input");
      else model.modalities.input = [...modalities];
      const context = fields.get("Context length");
      if (context !== undefined) {
        model.model_card = { context_window: context.replace(/`/g, "") };
        const total = context.match(/^(\d+)k(?: tokens per request;| per-request(?: \/|$))/)?.[1];
        if (total !== undefined) model.limits.context_tokens = Number(total) * 1000;
        else signal(input, "/models/context-length");
      }
      model.pricing_state = "numeric";
      model.price_facts = tokenRates(
        input,
        id,
        rawPrice,
        million,
        outputQuote,
        modelIntro,
        regional,
      );
      for (const { meter, derived } of model.price_facts) {
        if (derived) continue;
        input.onPricingReconciliation?.({
          disposition: "normalized",
          reason_code: "exact_model_token_rate",
          sample: `${id}:${meter}`,
        });
      }
      if (fields.has("Rate limits"))
        input.onPricingReconciliation?.({
          disposition: "excluded",
          reason_code: "rate_limits_not_billable_usage",
        });
      byId.set(id, model);
    }
  }
  if (intro !== undefined && !byId.has(intro.id))
    throw new Error("TypeSafe introductory price is not bound to a current model");
  modelReleaseDates(input, current, byId.values());
  const aliasSection = section(body, "Aliases");
  const aliases = tables(aliasSection);
  if (aliases.length !== 1 || aliases[0]?.header.join("|") !== "Alias|Points to|Meaning")
    throw new Error("TypeSafe alias table changed");
  const aliasIds = new Set<string>();
  for (const [aliasCell, targetCell, meaning] of aliases[0].rows) {
    const alias = codeId(aliasCell);
    const target = byId.get(codeId(targetCell));
    if (target === undefined || byId.has(alias) || aliasIds.has(alias))
      throw new Error("TypeSafe alias is ambiguous or unbound");
    aliasIds.add(alias);
    target.aliases.push(alias);
    if (
      meaning?.startsWith("The most recent stable, official release.") ||
      meaning?.startsWith("The latest stable release and the default in our client SDKs.")
    )
      target.release_stage = "stable";
  }
  for (const model of byId.values()) model.aliases.sort();
  assertItemCount(
    "TypeSafe current models",
    byId.size,
    input.source.extractor.minModels,
    input.source.extractor.maxModels,
  );
  const models = [...byId.values()].sort((left, right) =>
    left.model_id.localeCompare(right.model_id),
  );
  const requestIds =
    linkedOperation ||
    /The request's `model` field selects which one handles (?:it|the call)[.;]/.test(introduction);
  const requestAliases =
    /An alias is a model name that (?:resolves to|points to) a versioned model ID\./.test(
      aliasSection,
    ) && /Send it in the `model` field/.test(aliasSection);
  if (!requestIds) signal(input, "/models/request-id-meaning");
  if (!requestAliases) signal(input, "/models/alias-meaning");
  return {
    models,
    inference_prices: models.flatMap((model) =>
      [...(requestIds ? [model.model_id] : []), ...(requestAliases ? model.aliases : [])].map(
        (model_id) => ({
          model_id,
          model_ref: model.uid,
          source_ref: input.source.id,
          offer_key: typesafeOfferKey,
          fixed_selectors: [],
          evidence: [
            {
              source_ref: input.source.id,
              locator: {
                kind: "fragment" as const,
                value: `https://docs.typesafe.ai/models#${model_id === model.model_id ? "current-models" : "aliases"}`,
              },
            },
          ],
        }),
      ),
    ),
    pricing_inputs: pricingInputs,
  };
}
