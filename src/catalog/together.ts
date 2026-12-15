import { z } from "zod";
import { linkedBundleSchema, linkedDocumentBody } from "./bundle.ts";
import { hostedInferencePrice, hostedUsageRate, usdAmount } from "./hosted-usage-rate.ts";
import { modelIdSchema } from "./identity.ts";
import { markdownProse, markdownSection, markdownTableRows } from "./markdown.ts";
import { baseModel } from "./model.ts";
import { togetherPricingCards } from "./together-metadata.ts";
import {
  decimalsEqual,
  multiplyDecimal,
  publishedRate,
  rawPricingFact,
  wholeTokenCount,
} from "./pricing.ts";
import type { ParsedProviderModel, SourcePriceFact } from "./pricing-source.ts";
import {
  assertItemCount,
  assertSourceConstraint,
  contractExtensionEvidence,
  parseSourceJson,
} from "./source-contract.ts";
import type { SourceParseInput, SourceParseResult } from "./source-parse.ts";
import type { Modality, ModelTask } from "./schema.ts";
import type { PriceSourceLocator } from "./pricing-schema.ts";

const sectionRoutes = [
  [
    "Chat models",
    "text_generation",
    "Chat completions",
    "/v1/chat/completions",
    ["text"],
    ["text"],
  ],
  [
    "Vision models",
    "text_generation",
    "Chat completions",
    "/v1/chat/completions",
    ["text", "image"],
    ["text"],
  ],
  [
    "Image models",
    "image_generation",
    "Image generation",
    "/v1/images/generations",
    ["text"],
    ["image"],
  ],
  ["Video models", "video_generation", "Video generation", "/v2/videos", [], ["video"]],
  ["Embedding models", "embeddings", "Embeddings", "/v1/embeddings", ["text"], ["embedding"]],
  ["Rerank models", "reranking", "Rerank", "/v1/rerank", ["text"], []],
  ["Moderation models", "moderation", "Moderation", "/v1/moderations", ["text"], []],
] as const satisfies readonly (readonly [
  string,
  ModelTask,
  string,
  string,
  readonly Modality[],
  readonly Modality[],
])[];

const inputColumn = "Input pricing (per 1M tokens)";
const cachedColumn = "Cached input pricing (per 1M tokens)";
const outputColumn = "Output pricing (per 1M tokens)";
const usdTokenUnit = "USD per 1M tokens";
const usdCell = /\\?\$((?:0|[1-9]\d*)(?:\.\d+)?)/u;
type Row = Map<string, string>;

function cell(row: Row, column: string): string {
  const value = row.get(column);
  if (!value) throw new Error(`Together model table omitted ${column}`);
  return value;
}

function section(body: string, heading: string, depth = 2): string {
  const value = markdownSection(body, depth, heading);
  assertSourceConstraint(
    `Together documentation omitted ${heading}`,
    value !== undefined,
    undefined,
  );
  return value;
}

function tableModelId(row: Row, idColumn: string): string {
  return modelIdSchema.parse(cell(row, idColumn).replace(/^\x60(.*)\x60$/u, "$1"));
}

function bindLifecycle(models: Map<string, ParsedProviderModel>, body: string): void {
  const history = section(section(body, "Deprecation history"), "Inference", 3);
  const scheduled = section(body, "Scheduled deprecations");
  const removalDate = z.iso.date();
  for (const row of markdownTableRows(scheduled, [
    "Model",
    "Removal date",
    "Recommended replacement",
  ])) {
    const model = models.get(tableModelId(row, "Model"));
    if (model === undefined) continue;
    model.status = "deprecated";
    model.retired_at = removalDate.parse(cell(row, "Removal date"));
    const replacement = row.get("Recommended replacement")?.match(/^`([^`]+)`$/u)?.[1];
    if (replacement !== undefined) model.replacement_model_ids = [modelIdSchema.parse(replacement)];
  }
  for (const row of markdownTableRows(history, ["Model", "Removal date"])) {
    const id = row.get("Model")?.match(/^`([^`]+)`$/u)?.[1];
    const model = id === undefined ? undefined : models.get(id);
    if (model === undefined) continue;
    const date = removalDate.parse(cell(row, "Removal date"));
    if (model.status === "retired" && model.retired_at !== undefined && date < model.retired_at)
      continue;
    model.status = "retired";
    model.retired_at = date;
    delete model.api_endpoints;
    model.price_facts = [];
    model.raw_price_facts = [];
  }
  const redirects = section(body, "Active model redirects");
  for (const row of markdownTableRows(redirects, ["Original model", "Redirects to"])) {
    const original = tableModelId(row, "Original model");
    const target = models.get(tableModelId(row, "Redirects to"));
    if (!models.has(original) && target !== undefined && target.status !== "retired")
      target.aliases.push(original);
  }
}

function bindBatchPricing(models: Map<string, ParsedProviderModel>, body: string): void {
  const supported = section(body, "Supported models");
  const discounts = section(supported, "Discounted models", 3);
  const discount = discounts.match(
    /^Selected serverless models run at (\d+)% off batch rates:$/mu,
  )?.[1];
  assertSourceConstraint(
    "Together Batch discount changed format",
    discount !== undefined && Number(discount) > 0 && Number(discount) < 100,
    undefined,
  );
  const multiplier = multiplyDecimal(String(100 - Number(discount)), "0.01");
  const discounted = new Set(
    markdownTableRows(discounts, ["Model ID"]).map((row) => tableModelId(row, "Model ID")),
  );
  for (const id of discounted) {
    const model = models.get(id);
    if (model === undefined || model.status === "retired" || !model.tasks.includes("transcription"))
      continue;
    const rate = model.price_facts.find(
      ({ meter, unit, conditions }) =>
        meter === "input_audio" &&
        unit === "minute" &&
        (conditions.operation === undefined || conditions.operation === "standard"),
    );
    assertSourceConstraint(
      "Together discounted audio model lacks a standard audio-minute rate",
      rate !== undefined,
      id,
    );
    rate.conditions = { operation: "standard" };
    model.price_facts.push(
      hostedUsageRate(
        {
          ...rate,
          price: multiplyDecimal(rate.price, multiplier),
          conditions: { operation: "batch" },
          derived: true,
          derivation: `Serverless audio-minute rate multiplied by ${multiplier}, per successful Batch response`,
          raw_price: `${discount}%`,
          raw_unit: "discount on standard rate",
        },
        { kind: "table", value: `Batch overview/Discounted models/${id}` },
        "processed_audio_seconds",
      ),
    );
    model.capabilities.batch = true;
    const audioLine = supported
      .split("\n")
      .find(
        (line) =>
          line.includes(`\x60${id}\x60`) &&
          line.includes("`/v1/audio/transcriptions`") &&
          line.includes("`/v1/audio/translations`"),
      );
    if (audioLine !== undefined) {
      model.api_endpoints?.push({ name: "Translations", path: "/v1/audio/translations" });
      model.tasks.push("translation");
    }
  }
  const prose = markdownProse(supported);
  if (
    !/support batch processing through the `\/v1\/chat\/completions` endpoint\./.test(prose) ||
    !/^Models not listed run at standard rates\.$/m.test(prose)
  )
    return;
  for (const model of models.values()) {
    if (
      model.status === "retired" ||
      !model.api_endpoints?.some(({ path }) => path === "/v1/chat/completions")
    )
      continue;
    const rateMultiplier = discounted.has(model.model_id) ? multiplier : "1";
    const tokenRates = model.price_facts.filter(
      (rate) =>
        rate.unit === "million_tokens" &&
        ["input_text", "cache_read_text", "output_text"].includes(rate.meter),
    );
    for (const rate of tokenRates) {
      rate.conditions = { ...rate.conditions, operation: "standard" };
      model.price_facts.push({
        ...rate,
        price: multiplyDecimal(rate.price, rateMultiplier),
        conditions: { ...rate.conditions, operation: "batch" },
        source_locator: {
          kind: "table",
          value: `Batch overview/Discounted models/${model.model_id}; Models not listed run at standard rates`,
        },
        derived: true,
        derivation: `${rateMultiplier} × published standard token rate under the Batch overview's exact discount/default-rate rule`,
      });
    }
  }
}

const optionalCatalogSections = ["Embedding models", "Rerank models", "Moderation models"];

function mediaSectionUnlisted(body: string, heading: string): boolean {
  if (heading !== "Image models" && heading !== "Video models") return false;
  const navigation = markdownSection(body, 2, "Models");
  if (navigation === undefined) return false;
  const prose = markdownProse(navigation);
  const cards = prose.split("\n").map((line) => line.trimEnd());
  return (
    ["Chat", "Vision", "Audio"].every((name) =>
      cards.includes(`> [card] [${name}](#${name.toLowerCase()}-models)`),
    ) && !prose.includes(`](#${heading.toLowerCase().replace(" ", "-")})`)
  );
}

function catalogRows(
  body: string,
  heading: string,
  idColumn: string,
  columns: string[] = [],
): Row[] {
  const optional = optionalCatalogSections.includes(heading);
  if (
    (optional || mediaSectionUnlisted(body, heading)) &&
    !markdownProse(body)
      .split("\n")
      .some((line) => line.trimEnd() === `## ${heading}`)
  )
    return [];
  const text = section(body, heading);
  if (
    optional &&
    /^\s*There are currently no (?:embedding|rerank|moderation) models offered via serverless\./u.test(
      text,
    )
  )
    return [];
  return markdownTableRows(text, ["Model name", idColumn, ...columns]);
}

const mediaModelIdColumn = "Model string for API";

function catalogIdColumn(task: ModelTask): string {
  return task === "image_generation" || task === "video_generation"
    ? mediaModelIdColumn
    : "API model string";
}

export function togetherCatalogIds(body: string): Set<string> {
  return new Set([
    ...sectionRoutes.flatMap(([heading, task]) => {
      const column = catalogIdColumn(task);
      return catalogRows(body, heading, column).map((row) => tableModelId(row, column));
    }),
    ...catalogRows(body, "Audio models", mediaModelIdColumn).map((row) =>
      tableModelId(row, mediaModelIdColumn),
    ),
  ]);
}

export function togetherPriceCardTargets(body: string) {
  const rows = ["Chat models", "Vision models"].flatMap((heading) =>
    catalogRows(body, heading, "API model string"),
  );
  const known = new Set(
    rows
      .filter((row) => {
        const cached = row.get(cachedColumn);
        return cached !== undefined && cached !== "-";
      })
      .map((row) => tableModelId(row, "API model string")),
  );
  const listed = new Set(rows.map((row) => cell(row, "Model name")));
  return {
    ids: new Set(
      rows.map((row) => tableModelId(row, "API model string")).filter((id) => !known.has(id)),
    ),
    unlistedUsNames: new Set([...usPriceRows(body).keys()].filter((name) => !listed.has(name))),
  };
}

function togetherModel(input: SourceParseInput, row: Row, idColumn: string): ParsedProviderModel {
  const id = tableModelId(row, idColumn);
  const name = cell(row, "Model name").replace(/\\([[\]])/gu, "$1");
  const publisher = row.get("Organization");
  return {
    ...baseModel({
      providerId: input.provider.id,
      id,
      name,
      sourceId: input.source.id,
      observedAt: input.observedAt,
    }),
    status: "active",
    ...(publisher ? { model_card: { publisher } } : {}),
  };
}

function tokenRates(
  input: SourceParseInput,
  id: string,
  values: readonly [string, string | undefined, string | undefined],
  conditions: SourcePriceFact["conditions"],
  sectionName: string | PriceSourceLocator,
  cacheLocator?: PriceSourceLocator,
): SourcePriceFact[] {
  const [standard, cached, output] = values;
  const prices = [
    [
      "input_text",
      standard,
      cached === undefined || cached === "-" ? "input_tokens" : "uncached_input_tokens",
      "Input",
    ],
    ["cache_read_text", cached, "cached_input_tokens", "Cached input"],
    ["output_text", output, "output_tokens", "Output"],
  ] as const;
  return prices.flatMap(([meter, raw, signal, label]) => {
    if (raw === undefined || raw === "-") return [];
    const amount = usdAmount(raw);
    assertSourceConstraint("Together token price changed format", amount !== undefined, undefined);
    return [
      hostedUsageRate(
        publishedRate(meter, amount, "million_tokens", input.source.id, usdTokenUnit, conditions),
        cacheLocator !== undefined && meter !== "output_text"
          ? cacheLocator
          : typeof sectionName === "string"
            ? { kind: "table", value: `${sectionName}/${id}/${label}` }
            : sectionName,
        signal,
      ),
    ];
  });
}

function hasStepPricing(body: string): boolean {
  const image = markdownSection(body, 2, "Image models");
  const formula =
    image === undefined ? undefined : markdownSection(image, 3, "Per-megapixel cost formula");
  return (
    formula !== undefined &&
    formula.includes(
      "The listed price is the rate for one megapixel at the default number of steps.",
    ) &&
    formula.includes("**only if you go above the default steps**") &&
    /^Cost = MP × Price per MP × \(Steps ÷ Default Steps\)$/mu.test(formula)
  );
}

function mediaPrice(
  model: ParsedProviderModel,
  row: Row,
  input: SourceParseInput,
  task: "image_generation" | "video_generation",
  stepPricing: boolean,
): void {
  const sourceId = input.source.id;
  const unit = task === "image_generation" ? cell(row, "Unit").replaceAll("\x60", "") : "video";
  const price = cell(row, task === "image_generation" ? "Price" : "Price per video");
  const amount = usdAmount(price.replace(/ at [1-9]\d* steps$/u, ""));
  if (unit === "megapixel" && stepPricing && amount !== undefined) {
    model.price_facts.push({
      ...publishedRate(task, amount, "step_adjusted_megapixel", sourceId, unit),
      raw_price: price,
      source_locator: { kind: "table", value: `Image models/${model.model_id}/Price` },
    });
    return;
  }
  const spec = task === "video_generation" ? row.get("Resolution / duration") : undefined;
  const varies =
    " ([varies](https://docs.together.ai/docs/serverless/overview.md#how-image-models-bill))";
  const quote = price.endsWith(varies) ? price.slice(0, -varies.length) : price;
  const image =
    task === "image_generation" && unit === "image"
      ? /^\\?\$((?:0|[1-9]\d*)(?:\.\d+)?)(\+| at (\d+×\d+|\d+K(?: or \d+K)?))$/u.exec(quote)
      : undefined;
  const video =
    spec && price !== "Free" && /^(?:-|\d+[pk] \/ \d+s)$/iu.test(spec)
      ? usdAmount(price)
      : undefined;
  const estimate = image?.[1] ?? video;
  if (estimate !== undefined) {
    const label = image?.[3] ?? (spec === "-" ? undefined : spec);
    model.raw_price_facts.push(
      rawPricingFact(sourceId, `${task}:estimate`, "base_price", "unknown_applicability", {
        amount: estimate + (image?.[2] === "+" ? "+" : ""),
        denomination: "USD",
        unit,
        ...(label && { label }),
        fragment: price,
      }),
    );
    return;
  }
  model.raw_price_facts.push(
    rawPricingFact(sourceId, task, "base_price", "unknown_applicability", {
      amount: price,
      unit,
      ...(spec && { fragment: spec }),
    }),
  );
  input.onPricingReconciliation?.({
    disposition: "unsupported",
    reason_code: "public_price_label_unsupported",
    sample: [model.model_id, unit, price, spec].filter(Boolean).join(" / ").slice(0, 256),
  });
}

function audioModel(input: SourceParseInput, row: Row): ParsedProviderModel {
  const model = togetherModel(input, row, mediaModelIdColumn);
  const modality = cell(row, "Modality");
  const speech = modality === "Text-to-Speech";
  assertSourceConstraint(
    "Unknown Together audio modality",
    speech || modality === "Speech-to-Text",
    undefined,
  );
  model.tasks = speech ? ["speech_synthesis"] : ["transcription"];
  model.modalities = speech
    ? { input: ["text"], output: ["audio"] }
    : { input: ["audio"], output: ["text"] };
  model.api_endpoints = speech
    ? [{ name: "Text to speech", path: "/v1/audio/speech" }]
    : [{ name: "Transcriptions", path: "/v1/audio/transcriptions" }];
  const raw = cell(row, "Pricing");
  const amount = raw.match(usdCell)?.[1];
  const locator = { kind: "table", value: `Audio models/${model.model_id}/Pricing` } as const;
  if (raw === "-") return model;
  if (amount !== undefined && speech && /^\\?\$[\d.]+ per 1M chars$/u.test(raw)) {
    model.price_facts.push(
      hostedUsageRate(
        publishedRate(
          "input_text",
          amount,
          "million_characters",
          input.source.id,
          "USD per 1M chars",
        ),
        locator,
        "input_characters",
      ),
    );
    return model;
  }
  if (!speech) {
    const cells = raw.split(", ");
    const rates = new Map<string, string>();
    for (const cell of cells) {
      const match = cell.match(
        /^\\?\$((?:0|[1-9]\d*)(?:\.\d+)?) per audio min(?: \((standard|realtime(?: only)?)\))?$/u,
      );
      const amount = match?.[1];
      const label = match?.[2];
      const mode = label === "realtime only" ? "realtime" : (label ?? "standard");
      if (
        amount === undefined ||
        ((label === undefined || label === "realtime only") && cells.length !== 1) ||
        rates.has(mode)
      )
        break;
      rates.set(mode, amount);
    }
    if (rates.size === cells.length) {
      const standard = rates.get("standard");
      const realtime = rates.get("realtime");
      if (standard !== undefined)
        model.price_facts.push(
          hostedUsageRate(
            publishedRate(
              "input_audio",
              standard,
              "minute",
              input.source.id,
              "USD per audio minute",
              realtime === undefined ? {} : { operation: "standard" },
            ),
            locator,
            "processed_audio_seconds",
          ),
        );
      if (realtime !== undefined) {
        if (standard === undefined) model.api_endpoints = [];
        model.api_endpoints.push({ name: "Realtime transcription", path: "/v1/realtime" });
        model.delivery_modes = ["realtime"];
        model.price_facts.push({
          ...publishedRate(
            "input_audio",
            realtime,
            "minute",
            input.source.id,
            "USD per audio minute",
            {
              operation: "realtime",
            },
          ),
          source_locator: locator,
        });
      }
      return model;
    }
  }
  model.raw_price_facts.push(
    rawPricingFact(input.source.id, "audio", "base_price", "unsupported_structure", raw),
  );
  return model;
}

function usPriceRows(body: string): Map<string, Row> {
  const usPrices = new Map<string, Row>();
  const usSection = markdownSection(body, 2, "US-only inference");
  if (usSection !== undefined) {
    for (const row of markdownTableRows(usSection, ["Model", "Input", "Cached input", "Output"])) {
      const label = cell(row, "Model").match(/^(.+) \(US-only\)$/u)?.[1];
      assertSourceConstraint(
        "Invalid or repeated Together US model label",
        label !== undefined && !usPrices.has(label),
        undefined,
      );
      usPrices.set(label, row);
    }
  }
  return usPrices;
}

function usTokenRates(input: SourceParseInput, id: string, row: Row) {
  return tokenRates(
    input,
    id,
    [cell(row, "Input"), cell(row, "Cached input"), cell(row, "Output")],
    { endpoint: "us-api.together.ai" },
    "US-only inference",
  );
}

export function parseTogetherServerless(input: SourceParseInput): SourceParseResult {
  const bundle = linkedBundleSchema.parse(
    parseSourceJson(input.body, "Together Serverless bundle"),
  );
  const docs = (path: string) =>
    linkedDocumentBody(bundle, path, `Together bundle omitted ${path}`);
  const body = bundle.index.body;
  const { cards, prices: cardPrices } = togetherPricingCards(bundle.documents);
  const models = new Map<string, ParsedProviderModel>();
  const usPrices = usPriceRows(body);
  const stepPricing = hasStepPricing(body);
  const boundUs = new Set<string>();
  for (const [heading, task, endpoint, path, inputs, outputs] of sectionRoutes) {
    const isText = task === "text_generation";
    const isMedia = task === "image_generation" || task === "video_generation";
    const idColumn = catalogIdColumn(task);
    const columns = isText ? ["Context length", inputColumn, outputColumn] : [];
    const rows = catalogRows(body, heading, idColumn, columns);
    const sectionIds = new Set<string>();
    for (const row of rows) {
      const model = togetherModel(input, row, idColumn);
      const id = model.model_id;
      assertSourceConstraint(
        "Together catalog repeated an ID within a model table",
        !sectionIds.has(id),
        undefined,
      );
      sectionIds.add(id);
      model.tasks = [task];
      model.modalities = { input: [...inputs], output: [...outputs] };
      model.api_endpoints = [{ name: endpoint, path }];
      if (isText) {
        const context = cell(row, "Context length");
        const count = wholeTokenCount(context);
        assertSourceConstraint(
          "Together context length changed format",
          count !== undefined || context === "-",
          undefined,
        );
        if (count !== undefined) model.limits.context_tokens = count;
        for (const [column, capability] of [
          ["Function calling", "tool_call"],
          ["Structured outputs", "structured_output"],
        ] as const) {
          const value = row.get(column);
          if (value === "Yes" || value === "No") model.capabilities[capability] = value === "Yes";
        }
        const existing = models.get(id);
        if (existing !== undefined) {
          assertSourceConstraint(
            "Together vision and chat catalog facts disagree",
            heading === "Vision models" &&
              existing.name === model.name &&
              existing.limits.context_tokens === count &&
              [inputColumn, outputColumn].every((column) => {
                const meter = column === inputColumn ? "input_text" : "output_text";
                const previous = existing.price_facts.find((rate) => rate.meter === meter);
                return previous?.price === usdAmount(cell(row, column));
              }),
            id,
          );
          existing.modalities.input = [...new Set([...existing.modalities.input, ...inputs])];
          continue;
        }
        const us = usPrices.get(model.name);
        const conditions = us === undefined ? {} : { endpoint: "api.together.ai" };
        let cached = row.get(cachedColumn);
        let cacheLocator: PriceSourceLocator | undefined;
        if (cached === undefined || cached === "-") {
          const card = cardPrices.get(id);
          const inputPrice = usdAmount(cell(row, inputColumn));
          const outputPrice = usdAmount(cell(row, outputColumn));
          if (
            card !== undefined &&
            inputPrice !== undefined &&
            outputPrice !== undefined &&
            decimalsEqual(inputPrice, card.input) &&
            decimalsEqual(outputPrice, card.output)
          ) {
            cached = `$${card.cached}`;
            cacheLocator = {
              kind: "provider_key",
              value: `${heading}/${id}; cache price and partition: ${card.url}`,
            };
          } else if (card !== undefined) {
            model.raw_price_facts.push(
              rawPricingFact(
                input.source.id,
                "cache_read_text",
                "base_price",
                "unknown_applicability",
                {
                  label: "Cached input",
                  amount: card.cached,
                  denomination: "USD",
                  unit: usdTokenUnit,
                  fragment: `The card's ordinary quotes disagree with the directory: ${card.url}`,
                },
                conditions,
              ),
            );
            input.onPricingReconciliation?.({
              disposition: "ambiguous",
              reason_code: "cache_card_base_quote_disagreement",
              sample: id,
            });
          }
        }
        if (cached !== undefined && cached !== "-") model.capabilities.prompt_cache = true;
        model.price_facts = tokenRates(
          input,
          id,
          [cell(row, inputColumn), cached, cell(row, outputColumn)],
          conditions,
          heading,
          cacheLocator,
        );
        if (us !== undefined) {
          assertSourceConstraint(
            "Together US label matched multiple models",
            !boundUs.has(model.name),
            undefined,
          );
          boundUs.add(model.name);
          model.price_facts.push(...usTokenRates(input, id, us));
        }
      } else if (isMedia) {
        mediaPrice(model, row, input, task, stepPricing);
      }
      assertSourceConstraint(
        "Together catalog assigned one ID to multiple product tables",
        !models.has(id),
        undefined,
      );
      models.set(id, model);
    }
  }
  for (const row of catalogRows(body, "Audio models", mediaModelIdColumn, [
    "Modality",
    "Pricing",
  ])) {
    const model = audioModel(input, row);
    assertSourceConstraint(
      "Together catalog repeated an audio ID",
      !models.has(model.model_id),
      undefined,
    );
    models.set(model.model_id, model);
  }
  for (const [name, us] of usPrices) {
    if (boundUs.has(name)) continue;
    const matches = cards.filter((card) => card.name === name && card.chat);
    const card = matches[0];
    assertSourceConstraint(
      "Together US prices did not match a unique Serverless chat model",
      matches.length === 1 &&
        card !== undefined &&
        !models.has(card.id) &&
        cards.filter((item) => item.id === card.id).length === 1,
      name,
    );
    const model = baseModel({
      providerId: input.provider.id,
      id: card.id,
      name,
      sourceId: input.source.id,
      observedAt: input.observedAt,
    });
    model.status = "active";
    model.tasks = ["text_generation"];
    model.modalities = { input: card.input, output: card.output };
    model.api_endpoints = [{ name: "Chat completions", path: "/v1/chat/completions" }];
    model.price_facts = usTokenRates(input, card.id, us);
    const standard = cardPrices.get(card.id);
    if (standard !== undefined)
      model.price_facts.push(
        ...tokenRates(
          input,
          card.id,
          [`$${standard.input}`, `$${standard.cached}`, `$${standard.output}`],
          { endpoint: "api.together.ai" },
          { kind: "provider_key", value: standard.url },
        ),
      );
    if (model.price_facts.some(({ meter }) => meter === "cache_read_text"))
      model.capabilities.prompt_cache = true;
    models.set(card.id, model);
  }
  assertItemCount("Together serverless models", models.size, 1, 500);
  bindLifecycle(models, docs("/docs/deprecations.md"));
  bindBatchPricing(models, docs("/docs/inference/batch/overview.md"));
  for (const [path, name] of [
    ["messages", "Messages"],
    ["responses", "Responses"],
  ] as const) {
    const guide = bundle.documents.find(
      ({ url }) => new URL(url).pathname === `/docs/inference/${path}-api.md`,
    );
    if (guide === undefined) continue;
    let supported: string;
    let rows: Row[];
    try {
      supported = section(guide.body, "Supported models");
      rows = markdownTableRows(supported, ["API model string"]);
    } catch {
      input.onContractFinding?.(
        contractExtensionEvidence([`/documents/${path}-api/supported-models`]),
      );
      continue;
    }
    const shared = new RegExp(
      `^These models support the ${name} API on both serverless inference and `,
      "mu",
    ).test(markdownProse(supported));
    for (const row of rows) {
      if (row.has("Serverless inference") ? row.get("Serverless inference") !== "✓" : !shared)
        continue;
      const model = models.get(tableModelId(row, "API model string"));
      model?.api_endpoints?.push({ name, path: `/v1/${path}` });
    }
  }
  const published = [...models.values()];
  return {
    models: published,
    inference_prices: published
      .filter((model) => model.price_facts.length > 0 || model.raw_price_facts.length > 0)
      .flatMap((model) => {
        const association = hostedInferencePrice(model, input.source.id, {
          kind: "table",
          value: model.model_id,
        });
        const realtime = model.price_facts.some(
          ({ conditions }) => conditions.operation === "realtime",
        );
        if (!realtime) return [association];
        const live = { ...association, offer_key: "realtime" };
        return model.price_facts.some(({ conditions }) => conditions.operation !== "realtime")
          ? [association, live]
          : [live];
      }),
  };
}

const apiModels = z
  .array(
    z.object({
      id: modelIdSchema,
      type: z.string().nullish(),
      license: z.string().trim().max(2048).nullish(),
      context_length: z.number().int().nonnegative().nullish(),
    }),
  )
  .min(1)
  .max(5_000);

const tokenContextTypes = new Set([
  "chat",
  "language",
  "code",
  "embedding",
  "rerank",
  "moderation",
]);

export function parseTogetherApi(input: SourceParseInput): ParsedProviderModel[] {
  const rows = apiModels.parse(parseSourceJson(input.body, "Together models API"));
  assertSourceConstraint(
    "Together models API repeated a model ID",
    new Set(rows.map(({ id }) => id)).size === rows.length,
    undefined,
  );
  return rows.map(({ id, type, license, context_length }) => ({
    ...baseModel({
      providerId: input.provider.id,
      id,
      name: id,
      sourceId: input.source.id,
      observedAt: input.observedAt,
    }),
    ...(license ? { model_card: { license } } : {}),
    limits:
      type !== undefined &&
      type !== null &&
      tokenContextTypes.has(type) &&
      context_length != null &&
      context_length > 1
        ? { context_tokens: context_length }
        : {},
  }));
}

// Commercial selection describes owned tariffs, independently of model capabilities.
export const togetherSelectionPolicy = {
  not_applicable: {
    batch: ["speed", "service_tier", "requested_service_tier", "served_service_tier"],
  },
  offers: {
    usage: ["request"],
    batch: ["batch"],
    realtime: ["realtime"],
  },
  values: {},
} satisfies import("./commercial-selection.ts").CommercialSelectionPolicy;
