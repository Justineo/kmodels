import { load, type CheerioAPI } from "cheerio";
import { linkedBundleSchema, linkedDocumentBody } from "./bundle.ts";
import { baseModel } from "./model.ts";
import { decimalsEqual, scaleDecimal } from "./pricing.ts";
import type { ParsedProviderModel, SourcePriceFact } from "./pricing-source.ts";
import type { SourceParseInput, SourceParseResult } from "./source-parse.ts";
import type { UsageSignal } from "./pricing-schema.ts";
import type { AtomicProviderPricing } from "./pricing-assembly.ts";
import { assertItemCount } from "./source-contract.ts";
import { applyMetaModelMetadata } from "./meta-model-metadata.ts";
import {
  bindMetaRates,
  extractMetaPricingInputs,
  metaRealtimeProtocol,
} from "./meta-accounting.ts";

const modelsUrl = "https://dev.meta.ai/docs/models";
const pricingUrl = "https://dev.meta.ai/docs/pricing-rate-limits";
const tokenMeters = new Map<
  string,
  {
    meter: SourcePriceFact["meter"];
    signal: "uncached_input_tokens" | "cached_input_tokens" | "output_tokens";
    rawUnit: string;
  }
>([
  [
    "Input",
    {
      meter: "input_text",
      signal: "uncached_input_tokens",
      rawUnit: "Uncached input tokens; per 1M tokens",
    },
  ],
  [
    "Cached input",
    {
      meter: "cache_read_text",
      signal: "cached_input_tokens",
      rawUnit: "Cached input tokens; per 1M tokens",
    },
  ],
  [
    "Output",
    {
      meter: "output_text",
      signal: "output_tokens",
      rawUnit: "Output tokens; per 1M tokens",
    },
  ],
]);

function optionalSection($: CheerioAPI, id: string): CheerioAPI | undefined {
  const main = $("main,[role='main']");
  if (main.length !== 1) throw new Error("Meta page main region changed");
  const heading = main.find(`h2#${id},h3#${id}`);
  if (heading.length === 0) return;
  if (heading.length !== 1) throw new Error(`Duplicate Meta section ${id}`);
  return load(
    heading
      .nextUntil("h2,h3")
      .toArray()
      .map((node) => $.html(node))
      .join("\n"),
  );
}

function section($: CheerioAPI, id: string): CheerioAPI {
  const result = optionalSection($, id);
  if (result === undefined) throw new Error(`Missing Meta section ${id}`);
  return result;
}

function table($: CheerioAPI, headers: string[]): string[][] {
  const tables = $("table");
  const rows = tables
    .find("tr")
    .toArray()
    .map((row) =>
      $(row)
        .find("th,td")
        .toArray()
        .map((cell) => $(cell).text().trim()),
    );
  const [header, ...body] = rows;
  if (
    tables.length !== 1 ||
    header?.length !== headers.length ||
    headers.some((label, index) => header[index] !== label) ||
    body.some((row) => row.length !== headers.length)
  )
    throw new Error("Meta pricing or model table changed");
  return body;
}

function priceTable(
  $: CheerioAPI,
  headers: readonly string[],
  tables = $("table"),
): { label: string; price: (header: string) => string }[] {
  const rows = tables
    .find("tr")
    .toArray()
    .map((row) =>
      $(row)
        .find("th,td")
        .toArray()
        .map((cell) => $(cell).text().trim()),
    );
  const [header, ...body] = rows;
  const expected = ["Usage", ...headers];
  if (
    tables.length !== 1 ||
    header?.length !== expected.length ||
    new Set(header).size !== header.length ||
    expected.some((label) => !header.includes(label)) ||
    body.some((row) => row.length !== expected.length)
  )
    throw new Error("Meta token pricing table changed");
  const positions = new Map(header.map((label, position) => [label, position] as const));
  return body.map((row) => ({
    label: row[0] ?? "",
    price: (label) => {
      const position = positions.get(label);
      if (position === undefined) throw new Error("Meta token pricing column changed");
      return row[position] ?? "";
    },
  }));
}

function requireText($: CheerioAPI, text: string): void {
  if (!$.text().includes(text)) throw new Error(`Meta commercial rule changed: ${text}`);
}

function usd(value: string | undefined): string {
  const amount = value?.match(/^\$(\d+(?:\.\d+)?)$/)?.[1];
  if (amount === undefined) throw new Error("Meta USD price changed");
  return amount;
}

export function parseMetaModelApi(input: SourceParseInput): SourceParseResult {
  const bundle = linkedBundleSchema.parse(JSON.parse(input.body));
  if (bundle.index.url !== modelsUrl) throw new Error("Unexpected Meta model source");
  const catalog = load(bundle.index.body);
  const pricing = load(
    linkedDocumentBody(bundle, "/docs/pricing-rate-limits", "Missing Meta prices"),
  );
  const models: ParsedProviderModel[] = [];
  const availabilityLocators = new Map<string, string>();
  const tokenNotes = section(pricing, "token-pricing-notes");
  requireText(tokenNotes, "you pay the cached-input rate for those tokens");
  requireText(
    tokenNotes,
    "you pay the same rate whether your context window is mostly empty or almost full",
  );
  const standardMode = section(pricing, "standard-mode");
  requireText(standardMode, "your content is not used to train Meta models");
  const standardOnly = standardMode.text().includes("on Model API it's the only mode.");
  requireText(
    section(pricing, "contributor-mode"),
    standardOnly
      ? "Contributor mode is available only in Muse Code, with a subscription."
      : "in exchange for permission to use your content to train future Meta models",
  );

  function model(id: string, name: string): ParsedProviderModel {
    if (!/^[a-z][a-z0-9.-]*$/.test(id) || models.some(({ model_id }) => model_id === id))
      throw new Error("Meta model identity changed");
    const result = baseModel({
      providerId: input.provider.id,
      id,
      name,
      sourceId: input.source.id,
      observedAt: input.observedAt,
    });
    result.status = "active";
    models.push(result);
    return result;
  }

  function rate(
    meter: SourcePriceFact["meter"],
    price: string,
    unit: SourcePriceFact["unit"],
    sectionId: string,
    signal: UsageSignal,
    rawUnit: string,
    conditions: SourcePriceFact["conditions"] = {},
    aggregation: NonNullable<SourcePriceFact["charge_binding"]>["aggregation"] = "request",
  ): SourcePriceFact {
    const locator = { kind: "fragment" as const, value: `${pricingUrl}#${sectionId}` };
    return {
      meter,
      price,
      unit,
      currency: "USD",
      conditions,
      source_ref: input.source.id,
      source_locator: locator,
      derived: false,
      raw_unit: rawUnit,
      charge_binding: {
        signal,
        aggregation,
        observations: [
          {
            source_ref: input.source.id,
            locator,
            raw: { label: rawUnit },
          },
        ],
      },
    };
  }

  for (const family of ["muse-wonder", "muse-spark"] as const) {
    const path = `/docs/${family}`;
    const modelPage = load(linkedDocumentBody(bundle, path, `Missing Meta model page ${path}`));
    const listing = section(modelPage, "availability");
    const prices = section(pricing, `${family}-pricing`);
    const rows = table(listing, [
      family === "muse-wonder" ? "Variant" : "Version",
      "Model API (pay-as-you-go)",
      "Muse Code",
    ]);
    const tariffs = priceTable(
      prices,
      standardOnly
        ? ["Standard mode (per 1M tokens)"]
        : ["Standard mode (per 1M tokens)", "Contributor mode (per 1M tokens)"],
    );
    if (tariffs.length !== 3 || new Set(tariffs.map(({ label }) => label)).size !== 3)
      throw new Error("Meta token meters changed");
    const declaration = prices("p").first();
    const clauses = declaration.text().split(";");
    const priceIds = new Set(
      declaration
        .find("code")
        .toArray()
        .map((node) => prices(node).text()),
    );
    for (const row of rows) {
      const [identity, mode] = row;
      if (mode === "Not available") continue;
      const match = identity?.match(/^(.+) \(([^()]+)\)$/);
      if (!match?.[1] || !match[2]) throw new Error("Meta hosted model identity changed");
      const item = model(match[2], match[1]);
      availabilityLocators.set(item.model_id, `https://dev.meta.ai${path}#availability`);
      const modeColumn =
        mode === "Contributor mode"
          ? "Contributor"
          : mode === "Standard mode" || mode === "Available (Standard mode only)"
            ? "Standard"
            : undefined;
      if (modeColumn === undefined || (standardOnly && modeColumn !== "Standard"))
        throw new Error("Meta pricing mode changed");
      if (!priceIds.delete(item.model_id)) continue;
      // Mode comes from the exact availability row, never from an ID suffix heuristic.
      if (family === "muse-spark") {
        const clause = clauses.find((part) => part.includes(`in ${modeColumn} mode`));
        if (!clause?.match(/[a-z][a-z0-9.-]+/g)?.includes(item.model_id))
          throw new Error("Meta model-to-price mode association changed");
      }
      item.description =
        modeColumn === "Contributor"
          ? "Contributor mode allows Meta to use submitted content and responses to train future models."
          : "Standard mode does not use submitted content to train Meta models.";
      const column = `${modeColumn} mode (per 1M tokens)`;
      item.price_facts = tariffs.map(({ label, price: cell }) => {
        const price = usd(cell(column));
        const meter = tokenMeters.get(label);
        if (meter === undefined) throw new Error("Unreviewed Meta token meter");
        return rate(
          meter.meter,
          price,
          "million_tokens",
          `${family}-pricing`,
          { namespace: "kmodels", value: meter.signal },
          meter.rawUnit,
        );
      });
    }
    if (standardOnly && priceIds.size > 0)
      throw new Error("Meta Standard-only price declaration names an unavailable model");
  }

  const ember = section(catalog, "muse-ember");
  requireText(ember, "On Model API, Muse Ember runs in Standard mode only");
  const emberIdentities = table(ember, ["Model ID", "Input", "Output"]);
  const emberIds = emberIdentities[0]?.[0]?.split(/,\s*/) ?? [];
  const ember10 = "muse-ember-1.0";
  const ember11 = "muse-ember-1.1";
  if (
    emberIdentities.length !== 1 ||
    !emberIds.includes(ember10) ||
    new Set(emberIds).size !== emberIds.length ||
    emberIds.some((id) => id !== ember10 && id !== ember11)
  )
    throw new Error("Meta Muse Ember identity changed");
  const versionedEmber = emberIds.includes(ember11);
  const emberPricing = section(pricing, "muse-ember-pricing");
  const emberParts = emberPricing("body").children();
  const declaration = emberParts.eq(0).filter("p");
  const declaredIds = declaration
    .find("code")
    .map((_, node) => emberPricing(node).text())
    .get();
  const declarationText = versionedEmber
    ? `Models: ${declaredIds.join(" and ")}, in Standard mode only.`
    : `Model: ${ember10}, in Standard mode only.`;
  if (
    declaredIds.length !== emberIds.length ||
    !emberIds.every((id) => declaredIds.includes(id)) ||
    declaration.text() !== declarationText
  )
    throw new Error("Meta Muse Ember Standard-mode declaration changed");

  function emberModel(id: string, name: string): ParsedProviderModel {
    const item = model(id, name);
    availabilityLocators.set(id, `${modelsUrl}#muse-ember`);
    item.description =
      "Efficient execution model for high-volume, repeated work. Standard mode only.";
    return item;
  }

  function emberRates(
    tableIndex: number,
    columns: readonly { header: string; conditions: SourcePriceFact["conditions"] }[],
  ): SourcePriceFact[] {
    const tablePart = emberParts.eq(tableIndex);
    const tariffs = priceTable(
      emberPricing,
      columns.map(({ header }) => header),
      tablePart.filter("table").add(tablePart.find("table")),
    );
    if (tariffs.length !== 3 || new Set(tariffs.map(({ label }) => label)).size !== 3)
      throw new Error("Meta Muse Ember token meters changed");
    return tariffs.flatMap(({ label, price: cell }) => {
      const meter = tokenMeters.get(label);
      if (meter === undefined) throw new Error("Unreviewed Meta Muse Ember token meter");
      return columns.map(({ header, conditions }) =>
        rate(
          meter.meter,
          usd(cell(header)),
          "million_tokens",
          "muse-ember-pricing",
          { namespace: "kmodels", value: meter.signal },
          `${label} tokens; ${header}`,
          conditions,
        ),
      );
    });
  }

  const hasLaunchNotice = versionedEmber && emberParts.eq(1).is("div");
  const flatRuleIndex = hasLaunchNotice ? 2 : 1;
  const tierIndex = versionedEmber ? flatRuleIndex + 3 : 1;
  const tierRules = emberParts.eq(tierIndex).filter("p").text();
  const tierOwner = versionedEmber ? `Muse Ember 1.0 (${ember10})` : "Muse Ember";
  const shortColumn = versionedEmber ? 'the "Up to 200K input tokens" column' : "the first column";
  if (
    emberParts.length !== tierIndex + 2 ||
    !tierRules.startsWith(
      `${tierOwner} has two price tiers, and the input tokens in your API request set the tier, cached tokens included.`,
    ) ||
    !tierRules.includes(
      `A request with up to 200K input tokens is billed at the rates in ${shortColumn}.`,
    ) ||
    !tierRules.includes(
      "A request with more is billed at the long-context rates in full, not only for the tokens past 200K.",
    )
  )
    throw new Error("Meta Muse Ember long-context pricing rule changed");
  const emberTiers = [
    {
      header: "Up to 200K input tokens (per 1M tokens)",
      conditions: { context_max_tokens: 200_000 },
    },
    {
      header: "Over 200K input tokens (per 1M tokens)",
      conditions: { context_min_tokens: 200_001 },
    },
  ];
  emberModel(ember10, versionedEmber ? "Muse Ember 1.0" : "Muse Ember").price_facts = emberRates(
    tierIndex + 1,
    emberTiers,
  );

  if (versionedEmber) {
    if (
      emberPricing("table").length !== 2 ||
      emberParts.eq(flatRuleIndex).filter("p").text() !==
        `Muse Ember 1.0 (${ember10}) bills requests with more than 200K input tokens at higher long-context rates. Muse Ember 1.1 has no long-context rates: it charges the same rate at any context length.` ||
      emberParts
        .eq(flatRuleIndex + 1)
        .filter("p")
        .text() !== `Muse Ember 1.1 (${ember11}) rates:`
    )
      throw new Error("Meta Muse Ember 1.1 flat-rate rule changed");
    const paidRates = emberRates(flatRuleIndex + 2, [
      { header: "Standard mode (per 1M tokens)", conditions: {} },
    ]);
    const item = emberModel(ember11, "Muse Ember 1.1");
    if (hasLaunchNotice) {
      const callout = emberParts.eq(1).find("p");
      const launchNotice = callout
        .text()
        .replace(
          / While it's free, muse-ember-1\.1 is rate limited to [\d,]+ RPM and [\d,]+ TPM\.$/,
          "",
        );
      if (
        callout.length !== 1 ||
        launchNotice !==
          `Muse Ember 1.1 (${ember11}) is free on Model API from December 8 until 11:59pm Pacific Time on December 15, 2026. After that, the rates below apply.`
      )
        throw new Error("Meta Muse Ember 1.1 launch pricing changed");

      // The notice gives a date for the start, but a Pacific Time instant for the change to list rates.
      const cutoff = "2026-12-15T23:59:00-08:00";
      item.price_facts = paidRates.flatMap((paid) => [
        {
          ...paid,
          price: "0",
          raw_price: "free",
          raw_validity: launchNotice,
          conditions: {
            effective_from: "2026-12-08",
            effective_until: cutoff,
            effective_until_exclusive: true,
          },
        },
        { ...paid, raw_validity: launchNotice, conditions: { effective_from: cutoff } },
      ]);
    } else {
      item.price_facts = paidRates;
    }
  } else if (emberPricing("table").length !== 1) {
    throw new Error("Meta Muse Ember pricing table changed");
  }

  const image = section(pricing, "image-generation");
  const image1 = "muse-image-1.0";
  const image2 = "muse-image-2.0";
  const imageIds = table(section(catalog, "muse-image"), ["Model ID", "Input", "Output"]).map(
    ([id]) => id,
  );
  if (imageIds.length === 0) throw new Error("Missing Meta Muse Image model identities");
  const versionedImages = image("table tr").first().find("th,td").first().text().trim() === "Model";
  const imageRows = table(
    image,
    versionedImages ? ["Model", "Usage", "Price"] : ["Usage", "Price"],
  );
  if (
    !versionedImages &&
    (imageIds.length !== 1 || imageIds[0] !== image1 || imageRows.length !== 1)
  )
    throw new Error("Meta single-model tariff scope changed");
  const imageRates = new Map<string, { cell: string; amount: string }>();
  for (const row of imageRows) {
    const [id, label, cell] = versionedImages ? row : [image1, ...row];
    if (id === undefined || !imageIds.includes(id) || imageRates.has(id))
      throw new Error("Meta Muse Image tariff scope changed");
    if (label !== "Generated image" || cell === undefined || !cell.endsWith(" per image"))
      throw new Error("Meta Muse Image meter changed");
    imageRates.set(id, { cell, amount: usd(cell.slice(0, -" per image".length)) });
  }
  const image1Amount = imageRates.get(image1)?.amount;
  const image2Amount = imageRates.get(image2)?.amount;
  if (
    image1Amount !== undefined &&
    image2Amount !== undefined &&
    image.text().includes("at the same rate as Muse Image 1.") &&
    !decimalsEqual(image1Amount, image2Amount)
  )
    throw new Error("Meta Muse Image parity statement conflicts with its tariffs");
  for (const id of imageIds) {
    if (id !== image1 && id !== image2) throw new Error("Unreviewed Meta Muse Image model");
    const original = id === image1;
    const item = model(id, versionedImages ? `Muse Image ${original ? "1" : "2"}` : "Muse Image");
    availabilityLocators.set(id, `${modelsUrl}#muse-image`);
    const quote = imageRates.get(id);
    if (quote === undefined) continue;
    if (original) {
      requireText(image, "only for images the model successfully generates and returns");
      requireText(
        image,
        "The price is the same regardless of prompt length, reasoning_strength, or the tools the model uses during generation",
      );
      requireText(image, "isn't charged separately");
      item.description =
        "Only successfully generated and returned images are billed. Built-in search is included.";
    } else {
      requireText(image, "Muse Image 2 is billed per image returned");
      item.description = "Billed per returned image.";
    }
    item.price_facts = [
      {
        ...rate(
          "image_generation",
          quote.amount,
          "image",
          "image-generation",
          { namespace: "kmodels", value: "generated_images" },
          original
            ? "Successfully generated and returned images; per image"
            : "Returned images; per image",
        ),
        raw_price: quote.cell,
      },
    ];
  }

  const mediaVocabulary: NonNullable<SourceParseResult["vocabulary"]> = [];
  const video = optionalSection(catalog, "muse-video");
  const videoPricing = optionalSection(pricing, "muse-video-pricing");
  if (video !== undefined || videoPricing !== undefined) {
    const id = "muse-video-2.0";
    const identities = video === undefined ? [] : table(video, ["Model ID", "Input", "Output"]);
    if (identities.length !== 1 || identities[0]?.[0] !== id)
      throw new Error("Unreviewed Meta Muse Video identity");
    const item = model(id, "Muse Video 2");
    availabilityLocators.set(id, `${modelsUrl}#muse-video`);
    if (videoPricing !== undefined) {
      if (!standardOnly || videoPricing("p").first().text() !== `Model: ${id}.`)
        throw new Error("Meta Muse Video tariff scope changed");
      requireText(
        videoPricing,
        "billed per second of video generated: the request's duration, which the job reports as seconds.",
      );
      requireText(videoPricing, "The audio track and reference images are included.");
      requireText(
        videoPricing,
        "A request that sends input video, whether a clip to edit (reference_videos) or one to continue (previous_video), is also billed for each second of it.",
      );
      const seen = new Set<string>();
      for (const [label, cell] of table(videoPricing, ["Usage", "Price"])) {
        const amount = cell?.match(/^(\$\d+(?:\.\d+)?) per second$/)?.[1];
        if (
          (label !== "Generated video" && label !== "Input video") ||
          seen.has(label) ||
          cell === undefined ||
          amount === undefined
        )
          throw new Error("Meta Muse Video tariff row changed");
        seen.add(label);
        const generated = label === "Generated video";
        item.price_facts.push({
          ...rate(
            generated ? "video_generation" : "input_video",
            usd(amount),
            "second",
            "muse-video-pricing",
            generated
              ? { namespace: "kmodels", value: "generated_seconds" }
              : {
                  namespace: "provider",
                  provider_id: input.provider.id,
                  value: "input_video_seconds",
                },
            generated
              ? "Generated video; per second (audio track and reference images included)"
              : "Input video (reference_videos or previous_video); per second",
            {},
            "job",
          ),
          raw_price: cell,
        });
      }
      if (seen.has("Input video"))
        mediaVocabulary.push({
          kind: "usage_signal",
          key: "input_video_seconds",
          resolution_phase: "request",
          definition: "Billable duration of input video sent to edit or continue a Muse Video clip",
          unit: { factors: [{ unit: { namespace: "kmodels", value: "second" }, power: 1 }] },
        });
    }
  }

  const realtime = optionalSection(catalog, "muse-realtime-voice");
  const tariff = optionalSection(pricing, "muse-realtime-voice-pricing");
  if (realtime || tariff) {
    const rows = realtime ? table(realtime, ["Model ID", "Input", "Output"]) : [];
    const id = rows[0]?.[0];
    if (rows.length !== 1 || !id) throw new Error("Unreviewed Meta realtime voice identity");
    const item = model(id, "Muse Realtime Voice");
    availabilityLocators.set(id, modelsUrl + "#muse-realtime-voice");
    const protocol = metaRealtimeProtocol(bundle, id);
    if (protocol?.includes("wss://api.meta.ai/v1/voice/realtime")) {
      item.api_endpoints = [{ name: "Realtime voice", path: "/v1/voice/realtime" }];
      item.capabilities.streaming = true;
    }
    if (tariff && protocol) {
      const quotes = table(tariff, ["Usage", "Price"]);
      const [label, cell] = quotes[0] ?? [];
      const amount = cell?.match(/^(\$\d+(?:\.\d+)?) per minute$/)?.[1];
      if (!standardOnly || quotes.length !== 1 || label !== "Session time" || !amount || !cell)
        throw new Error("Meta realtime session tariff changed");
      requireText(
        tariff,
        "Muse Realtime Voice is billed by session time: the wall-clock time a session is connected, from the handshake until the socket closes, metered per second. The time when nobody is speaking counts too.",
      );
      requireText(
        tariff,
        "the Muse model's calls are billed separately: tokens at the chosen model's token prices, and each web_search query at the web search rate.",
      );
      item.description =
        "Connected time includes silence and is metered per second. Delegated model calls and web search are billed separately.";
      item.price_facts.push({
        ...rate(
          "session_runtime",
          usd(amount),
          "minute",
          "muse-realtime-voice-pricing",
          { namespace: "provider", provider_id: input.provider.id, value: "connected_seconds" },
          "Connected session time including silence, metered per second",
          {},
          "session",
        ),
        raw_price: cell,
      });
      mediaVocabulary.push({
        kind: "usage_signal",
        key: "connected_seconds",
        resolution_phase: "outcome",
        definition: "Billable WebSocket seconds from handshake to close, including silence",
        unit: { factors: [{ unit: { namespace: "kmodels", value: "second" }, power: 1 }] },
      });
    }
  }

  const voice = section(pricing, "muse-voice-transcribe-pricing");
  requireText(voice, "rounded down to whole seconds");
  requireText(voice, "Streaming and non-streaming transcription are priced the same");
  requireText(voice, "Zero data retention (ZDR) is priced at parity with Standard mode");
  const segmentation = section(pricing, "sam-pricing");
  requireText(segmentation, "at least 50 frames");
  requireText(
    segmentation,
    "usage.video_frames_processed reports the frames billed for that request",
  );

  for (const [sectionId, name, priceSection, page] of [
    ["muse-voice-transcribe", "Muse Voice Transcribe", "muse-voice-transcribe-pricing", voice],
    ["sam-3", "Segment Anything Model 3.1", "sam-pricing", segmentation],
  ] as const) {
    const identities = table(section(catalog, sectionId), ["Model ID", "Input", "Output"]);
    const id = identities[0]?.[0];
    if (identities.length !== 1 || id === undefined)
      throw new Error("Meta single-model tariff scope changed");
    if (
      sectionId === "sam-3" &&
      (id !== "sam-3.1" || pricing(`#${priceSection}`).text() !== "Segment Anything Model 3.1")
    )
      throw new Error("Meta segmentation tariff version changed");
    const item = model(id, name);
    item.description =
      sectionId === "sam-3"
        ? "Image and video segmentation. Each video request is billed for at least 50 frames."
        : "Transcription is billed by audio processed, rounded down to whole seconds.";
    const rows = table(page, ["Usage", "Price"]);
    if (
      rows.length !== (sectionId === "sam-3" ? 2 : 1) ||
      new Set(rows.map(([label]) => label)).size !== rows.length
    )
      throw new Error("Meta media meters changed");
    item.price_facts = rows.map(([label, value]) => {
      const parts = value?.match(/^(\$\d+(?:\.\d+)?) per (hour|1,000 images|1,000 frames)$/);
      if (!parts) throw new Error("Meta media price unit changed");
      const amount = usd(parts[1]);
      if (
        sectionId === "muse-voice-transcribe" &&
        label === "Audio processed" &&
        parts[2] === "hour"
      )
        return rate(
          "input_audio",
          amount,
          "hour",
          priceSection,
          { namespace: "kmodels", value: "processed_audio_seconds" },
          "Audio processed, rounded down to whole seconds; per hour",
        );
      if (sectionId === "sam-3" && label === "Image segmentation" && parts[2] === "1,000 images")
        return rate(
          "input_image",
          scaleDecimal(amount, -3),
          "image",
          priceSection,
          { namespace: "kmodels", value: "processed_images" },
          value ?? "",
        );
      if (sectionId === "sam-3" && label === "Video segmentation" && parts[2] === "1,000 frames")
        return rate(
          "input_video",
          scaleDecimal(amount, -3),
          "frame",
          priceSection,
          { namespace: "provider", provider_id: input.provider.id, value: "billed_video_frames" },
          "Billed video frames (minimum 50 per request); per 1,000 frames",
        );
      throw new Error("Unreviewed Meta media meter");
    });
  }
  const search = tokenNotes
    .text()
    .match(
      /Web search grounding: (\$\d+(?:\.\d+)?) per 1,000 search queries, in addition to the request's token cost/,
    );
  if (!search) throw new Error("Meta search tariff changed");
  const listedIds = table(section(pricing, "rate-limits"), [
    "Model",
    "Requests per minute (RPM)",
    "Tokens per minute (TPM)",
    "Other limits",
  ]).map(([id]) => id);
  if (listedIds.some((id) => !models.some(({ model_id }) => model_id === id)))
    throw new Error("Unreviewed Meta hosted model");
  if (input.source.extractor.kind !== "meta-model-api")
    throw new Error("Unexpected Meta extractor");
  assertItemCount(
    "Meta Model API",
    models.length,
    input.source.extractor.minModels,
    input.source.extractor.maxModels,
  );
  for (const item of models) if (item.price_facts.length > 0) item.pricing_state = "numeric";
  applyMetaModelMetadata(bundle, models);
  const pricingInputs = extractMetaPricingInputs(
    bundle,
    input.source.id,
    input.onPricingReconciliation,
  );
  bindMetaRates(bundle, models, pricingInputs);
  return {
    models,
    pricing_inputs: pricingInputs,
    vocabulary: [
      ...mediaVocabulary,
      {
        kind: "usage_signal",
        key: "billed_video_frames",
        resolution_phase: "outcome",
        definition:
          "Meta billed video frames reported as usage.video_frames_processed, including the minimum of 50 per video request",
        unit: { factors: [{ unit: { namespace: "kmodels", value: "frame" }, power: 1 }] },
      },
      {
        kind: "usage_signal",
        key: "search_queries",
        resolution_phase: "outcome",
        definition:
          "Billable Meta text-model web-search queries, excluding Muse Image 1's included search",
        unit: { factors: [{ unit: { namespace: "kmodels", value: "request" }, power: 1 }] },
      },
    ],
    commercial_facts: [
      {
        source_ref: input.source.id,
        book_key: "web-search",
        book_name: "Meta web search",
        resource_kind: "service",
        resource_key: "web-search",
        model_refs: [],
        offer_key: "usage",
        offer_name: "Text-model web search",
        billing_mode: "usage",
        pricing_state: "numeric",
        price_facts: [
          rate(
            "web_search",
            usd(search[1]),
            "thousand_requests",
            "token-pricing-notes",
            { namespace: "provider", provider_id: input.provider.id, value: "search_queries" },
            "Text-model web search; per 1,000 search queries",
          ),
        ],
        raw_price_facts: [],
      },
    ],
    inference_prices: models
      .filter(({ price_facts }) => price_facts.length > 0)
      .map((item) => ({
        model_id: item.model_id,
        model_ref: item.uid,
        offer_key: item.price_facts.some((r) => r.meter === "session_runtime")
          ? "realtime"
          : "usage",
        source_ref: input.source.id,
        fixed_selectors: [],
        evidence: [
          {
            source_ref: input.source.id,
            locator: {
              kind: "fragment",
              value: availabilityLocators.get(item.model_id) ?? `${modelsUrl}#models`,
            },
          },
          {
            source_ref: input.source.id,
            locator: { kind: "fragment", value: `${pricingUrl}#pricing` },
          },
        ],
      })),
  };
}

export function applyMetaCommercialTopology(input: AtomicProviderPricing) {
  for (const book of input.books) {
    if (book.scope.kind !== "models") continue;
    for (const offer of book.offers)
      if (offer.terms.some((t) => t.kind === "rate" && t.meter.value === "session_runtime"))
        offer.offer_key = "realtime";
  }
  return input;
}

// Commercial selection describes owned tariffs, independently of model capabilities.
export const meta_model_apiSelectionPolicy = {
  offers: {
    usage: ["request"],
    realtime: ["realtime"],
  },
  values: {},
} satisfies import("./commercial-selection.ts").CommercialSelectionPolicy;
