import { publishedRate } from "./pricing.ts";
import type { PricingReconciliationItem } from "./pricing-reconciliation.ts";
import type { SourcePriceFact, SourceRawPricingFact } from "./pricing-source.ts";
import type { ModelTask } from "./schema.ts";
import { openAiTextQuantity } from "./openai-commercial-source.ts";

export type OpenAiPricingTier = "standard" | "batch" | "flex" | "fast" | "ultrafast";
export type OpenAiUltrafastPeriod = "promotion" | "list";
export interface OpenAiPricingTable {
  section: string;
  tier?: OpenAiPricingTier;
  ultrafastPeriod?: OpenAiUltrafastPeriod;
  shortAudioContext?: true;
  headers: string[];
  rows: string[][];
}
export interface OpenAiPricingCell {
  label: string;
  value: string;
  meter?: SourcePriceFact["meter"];
  unit?: SourcePriceFact["unit"];
  rawUnit: string;
  textTokens?: boolean;
  tokenModalityUnspecified?: true;
  conditions: SourcePriceFact["conditions"];
  excluded?: "commercial_fact_outside_invocation_scope" | "price_estimate_not_billing_basis";
}
export interface OpenAiPricingClaim {
  item: PricingReconciliationItem;
  rate?: SourcePriceFact;
  raw?: SourceRawPricingFact;
}

export function parseOpenAiPricingCell(
  cell: OpenAiPricingCell,
  sourceId: string,
  validity?: { label: string; conditions?: SourcePriceFact["conditions"] },
): OpenAiPricingClaim {
  const sample = (cell.label + ": " + cell.value).slice(0, 256);
  const item = (disposition: PricingReconciliationItem["disposition"], reason_code: string) => ({
    disposition,
    reason_code,
    sample,
  });
  if (cell.excluded !== undefined) {
    const excluded = item("excluded", cell.excluded);
    if (
      cell.excluded !== "price_estimate_not_billing_basis" ||
      cell.meter !== "input_audio" ||
      cell.unit !== "minute" ||
      validity ||
      cell.conditions.service_tier !== "standard"
    )
      return { item: excluded };
    const amount = cell.value.match(/^\$((?:0|[1-9]\d*)(?:\.\d+)?) \/ minute$/)?.[1];
    if (!amount) return { item: item("unsupported", "public_price_shape_unsupported") };
    return {
      item: excluded,
      raw: {
        term_key: "transcription:estimate",
        impact: "informational",
        reason: "unknown_applicability",
        source_ref: sourceId,
        conditions: cell.conditions,
        raw: {
          label: cell.label,
          fragment: cell.value,
          amount,
          unit: "minute",
          denomination: "USD",
        },
      },
    };
  }
  if (cell.value === "-" || cell.value === "")
    return { item: item("excluded", "pricing_cell_not_quoted") };
  const amount =
    cell.value === "Free"
      ? "0"
      : cell.value.match(/^\$((?:0|[1-9]\d*)(?:\.\d+)?)(?: \/ (?:minute|1M characters))?$/)?.[1];
  const unitAgrees = cell.value.endsWith(" / minute")
    ? cell.unit === "minute"
    : cell.value.endsWith(" / 1M characters")
      ? cell.unit === "million_characters"
      : true;
  const conditions = { ...cell.conditions, ...validity?.conditions };
  const unresolvedValidity = validity !== undefined && validity.conditions === undefined;
  if (
    amount !== undefined &&
    cell.meter !== undefined &&
    cell.unit !== undefined &&
    unitAgrees &&
    !unresolvedValidity
  ) {
    const rate = publishedRate(cell.meter, amount, cell.unit, sourceId, cell.rawUnit, conditions);
    if (validity !== undefined) rate.raw_validity = validity.label;
    if (cell.value === "Free") rate.raw_price = "Free";
    const quantity =
      cell.textTokens === true && cell.unit === "million_tokens"
        ? openAiTextQuantity(cell.meter)
        : undefined;
    if (quantity !== undefined)
      rate.charge_binding = {
        signal: quantity.signal,
        aggregation: "request",
        observations: [
          {
            source_ref: sourceId,
            locator: { kind: "table", value: `Text tokens: ${cell.label}` },
            raw: { label: `Text tokens: ${cell.label}`, amount: cell.value, unit: cell.rawUnit },
          },
        ],
      };
    return {
      rate,
      item: item(
        cell.value === "Free" ? "explicit_non_numeric" : "normalized",
        cell.value === "Free" ? "free_pricing_cell_bound" : "pricing_cell_bound",
      ),
    };
  }
  return {
    raw: {
      term_key:
        "unparsed:" +
        (cell.meter ??
          cell.label
            .toLowerCase()
            .replace(/[^a-z0-9]+/g, "-")
            .slice(0, 80)),
      impact: "base_price",
      reason: unresolvedValidity
        ? "unsupported_structure"
        : cell.meter === undefined
          ? "unknown_meter"
          : cell.unit === undefined || !unitAgrees
            ? "unknown_unit"
            : "unknown_amount",
      conditions,
      source_ref: sourceId,
      raw: {
        label: cell.label,
        amount: cell.value,
        meter: cell.meter ?? cell.label,
        unit: cell.rawUnit,
        ...(cell.value.startsWith("$") ? { denomination: "USD" } : {}),
        ...(validity === undefined ? {} : { validity: validity.label }),
      },
    },
    item: unresolvedValidity
      ? {
          ...item("unsupported", "public_price_shape_unsupported"),
          sample: `${validity.label}: ${sample}`.slice(0, 256),
        }
      : item(
          "raw",
          cell.tokenModalityUnspecified === true && amount !== undefined && unitAgrees
            ? "transcription_token_modality_not_published"
            : "unsupported_pricing_cell_preserved",
        ),
  };
}

function missing(value: string): boolean {
  return value === "" || value === "-";
}

const modalityMeters = new Map<string, readonly SourcePriceFact["meter"][]>([
  ["Text", ["input_text", "cache_read_text", "output_text"]],
  ["Audio", ["input_audio", "cache_read_audio", "output_audio"]],
  ["Image", ["input_image", "cache_read_image", "output_image"]],
]);

export function openAiModelPriceCells(
  table: OpenAiPricingTable,
  row: readonly string[],
  tasks: readonly ModelTask[],
): OpenAiPricingCell[] | undefined {
  const cell = (header: string) => row[table.headers.indexOf(header)] ?? "";
  const conditions = { service_tier: table.tier ?? "standard" };
  const make = (
    label: string,
    meter: SourcePriceFact["meter"] | undefined,
    unit: SourcePriceFact["unit"] | undefined = "million_tokens",
    scope: SourcePriceFact["conditions"] = conditions,
  ): OpenAiPricingCell => {
    const value = cell(label);
    return {
      label,
      value,
      ...(meter === undefined ? {} : { meter }),
      ...(unit === undefined ? {} : { unit }),
      conditions: scope,
      rawUnit:
        unit === "million_tokens"
          ? "per 1M tokens"
          : unit === "million_characters"
            ? "per 1M characters"
            : unit === undefined
              ? label
              : "per " + unit,
    };
  };
  const headers = table.headers.join("|");
  const hasColumns = (...columns: string[]) =>
    table.headers.length === columns.length &&
    columns.every((column) => table.headers.includes(column));
  if (table.section === "GPT-Live sessions") {
    if (headers === "Model|Price per minute")
      return [make("Price per minute", "session_runtime", "minute", {})];
    const states = hasColumns("Model", "Active audio", "Active audio and video", "Standby")
      ? {
          "Active audio": "active_audio",
          "Active audio and video": "active_audio_and_video",
          Standby: "webrtc_standby",
        }
      : hasColumns("Model", "Active rate", "Standby rate")
        ? { "Active rate": "active", "Standby rate": "webrtc_standby" }
        : undefined;
    if (states !== undefined)
      return Object.entries(states).map(([label, session_state]) => {
        const quote = make(label, "session_runtime", "minute", { session_state });
        if (!quote.value.endsWith(" / minute")) {
          delete quote.unit;
          quote.rawUnit = label;
        }
        return quote;
      });
  }
  if (headers.startsWith("Model|Short context input|")) {
    return table.headers.slice(1).map((header) => {
      const match = header.match(/^(?:(Short|Long) context )?(.+)$/);
      const meter =
        match?.[2] === "input"
          ? "input_text"
          : match?.[2] === "cached input"
            ? "cache_read_text"
            : ["cache writes", "30m write", "12h write"].includes(match?.[2] ?? "")
              ? "cache_write_text"
              : match?.[2] === "output"
                ? "output_text"
                : undefined;
      const context =
        match?.[1] === undefined
          ? {}
          : match[1] === "Short"
            ? { context_max_tokens: 272000 }
            : { context_min_tokens: 272001 };
      return make(header, meter, meter === undefined ? undefined : "million_tokens", {
        ...conditions,
        ...context,
        ...(match?.[2] === "30m write"
          ? { cache_ttl_seconds: 1800 }
          : match?.[2] === "12h write"
            ? { cache_ttl_seconds: 43200 }
            : {}),
      });
    });
  }
  if (
    hasColumns("Model", "Modality", "Input", "Cached input", "Output") ||
    hasColumns("Model", "Modality", "Input", "Cached input", "Output / cost")
  ) {
    const modality = cell("Modality");
    return [
      "Input",
      "Cached input",
      table.headers.includes("Output") ? "Output" : "Output / cost",
    ].map((header, index) => {
      const duration = cell(header).endsWith(" / minute");
      const characters = cell(header).endsWith(" / 1M characters");
      const meter = !modalityMeters.has(modality)
        ? undefined
        : duration
          ? tasks.some((task) => task === "transcription" || task === "translation")
            ? "input_audio"
            : "output_audio"
          : characters
            ? "output_audio"
            : modalityMeters.get(modality)?.[index];
      return {
        ...make(
          header,
          meter,
          duration ? "minute" : characters ? "million_characters" : "million_tokens",
        ),
        ...(modality === "Text" && !duration && !characters ? { textTokens: true } : {}),
      };
    });
  }
  if (headers === "Model|Size|Portrait|Landscape|Price per second")
    return [
      make("Price per second", "video_generation", "second", {
        ...conditions,
        resolution: cell("Size"),
      }),
    ];
  if (
    table.section === "Audio understanding" &&
    table.shortAudioContext === true &&
    (table.tier === undefined || table.tier === "standard") &&
    hasColumns("Model", "Modality", "Input", "Cached input") &&
    cell("Modality") === "Audio"
  ) {
    const scope = { service_tier: "standard", context_max_tokens: 272000 };
    return [
      make("Input", "input_audio", "million_tokens", scope),
      make("Cached input", "cache_read_audio", "million_tokens", scope),
    ];
  }
  if (table.section === "Speech and transcription") {
    const split = hasColumns(
      "Model",
      "Use case",
      "Audio input",
      "Text input",
      "Text output",
      "Estimated cost",
    );
    const modality = hasColumns("Model", "Modality", "Input", "Output", "Estimated cost");
    if (split || modality || hasColumns("Model", "Details", "Input", "Output", "Estimated cost")) {
      const details = cell(split ? "Use case" : modality ? "Modality" : "Details");
      const transcription =
        !modality &&
        [
          "Live translation",
          "Live transcription",
          "Transcription",
          "Transcription + diarization",
        ].includes(details);
      const rates = split
        ? [
            make("Audio input", "input_audio"),
            { ...make("Text input", "input_text"), textTokens: true },
            { ...make("Text output", "output_text"), textTokens: true },
          ]
        : (["Input", "Output"] as const).map((header) => {
            if (details === "Text") {
              if (header === "Input" && cell(header).endsWith(" / 1M characters"))
                return make(header, "output_audio", "million_characters");
              return {
                ...make(header, header === "Input" ? "input_text" : "output_text"),
                textTokens: true,
              };
            }
            if (details === "Audio")
              return make(header, header === "Input" ? "input_audio" : "output_audio");
            const quote = make(header, undefined);
            if (details !== "") quote.label = `${details}: ${header}`;
            if (transcription) quote.tokenModalityUnspecified = true;
            return quote;
          });
      const estimate = make("Estimated cost", transcription ? "input_audio" : undefined, "minute");
      if (!modality && rates.some(({ value }) => !missing(value)) && !missing(estimate.value))
        estimate.excluded = "price_estimate_not_billing_basis";
      if (!estimate.value.endsWith(" / minute")) {
        delete estimate.unit;
        estimate.rawUnit = estimate.label;
      }
      return [...rates, estimate];
    }
  }
  if (headers === "Model|Use case|Input|Output|Estimated cost") {
    const native = !missing(cell("Input")) || !missing(cell("Output"));
    return [
      make("Input", "input_audio"),
      make("Output", "output_audio"),
      {
        ...make("Estimated cost", "input_audio", "minute"),
        ...(native ? { excluded: "price_estimate_not_billing_basis" as const } : {}),
      },
    ];
  }
  if (
    table.section === "Specialized models" &&
    hasColumns("Category", "Model", "Input", "Output", "Cached input", "30m write", "12h write")
  ) {
    const model = cell("Model");
    const context = model.endsWith(" (short context)")
      ? { context_max_tokens: 272000 }
      : model.endsWith(" (long context)")
        ? { context_min_tokens: 272001 }
        : {};
    const scope = { ...conditions, ...context };
    const write = (header: string, cacheTtl: number) => ({
      ...make(header, "cache_write_text", "million_tokens", {
        ...scope,
        cache_ttl_seconds: cacheTtl,
      }),
    });
    return [
      make(
        "Input",
        cell("Category") === "Embedding" ? "embedding" : "input_text",
        "million_tokens",
        scope,
      ),
      make("Output", "output_text", "million_tokens", scope),
      make("Cached input", "cache_read_text", "million_tokens", scope),
      write("30m write", 1800),
      write("12h write", 43200),
    ];
  }
  if (
    hasColumns("Category", "Model", "Input", "Cached input", "Output") ||
    hasColumns("Model", "Input", "Cached input", "Output")
  )
    return [
      make("Input", cell("Category") === "Embedding" ? "embedding" : "input_text"),
      make("Cached input", "cache_read_text"),
      make("Output", "output_text"),
    ];
  if (
    table.section === "Finetuning" &&
    ["Model", "Training", "Input", "Cached input", "Output"].every((header) =>
      table.headers.includes(header),
    )
  ) {
    const dataSharing = cell("Model").endsWith(" (data sharing)");
    const scope = { ...conditions, account_eligibility: dataSharing ? "data_sharing" : "default" };
    return [
      { ...make("Training", undefined), excluded: "commercial_fact_outside_invocation_scope" },
      make("Input", "input_text", "million_tokens", scope),
      make("Cached input", "cache_read_text", "million_tokens", scope),
      make("Output", "output_text", "million_tokens", scope),
    ];
  }
  return undefined;
}
