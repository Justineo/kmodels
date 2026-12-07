import { load } from "cheerio";
import { z } from "zod";
import { commercialResource, decimalsEqual, publishedRate, rawPricingFact } from "./pricing.ts";
import { mistralModelProps } from "./mistral-documents.ts";
import type { PricingReconciliationItem } from "./pricing-reconciliation.ts";
import type {
  ParsedProviderModel,
  SourceCommercialPricingFact,
  SourcePriceFact,
} from "./pricing-source.ts";

interface Input {
  models: readonly Pick<ParsedProviderModel, "api_endpoints" | "status" | "uid">[];
  reconcile?: (item: PricingReconciliationItem) => void;
  sourceId: string;
  documents?: readonly { url: string; body: string }[];
}

export interface MistralPricingRow {
  label: string;
  priceEur?: string;
  priceUsd: string;
  prefix: string | null;
  suffix: string | null;
}

export interface MistralPricingCard {
  id: string;
  modelUrls: string[];
  title: string;
  text: string;
  rows: MistralPricingRow[];
  free: boolean;
  nonHosted?: true;
}

const priceSchema = z.object({
  priceEur: z.number().nonnegative(),
  priceUsd: z.number().nonnegative(),
  prefix: z.string().nullable().default(null),
  suffix: z.string().nullable().default(null),
});
const renderedTableModelSchema = z.object({
  href: z.string().regex(/^\/models\/[a-z0-9-]+$/u),
  slug: z.unknown().optional(),
  modelIds: z.unknown().optional(),
  pricing: z.array(z.unknown()).nullable(),
});
const renderedAmount = z
  .number()
  .nonnegative()
  .transform(String)
  .pipe(z.string().regex(/^(?:0|[1-9]\d*)(?:\.\d+)?$/u));
const renderedTableRateSchema = z.object({
  direction: z.string().optional(),
  label: z.string(),
  unit: z.string(),
  priceUsd: renderedAmount,
  priceEur: renderedAmount,
});

function renderedTableModels(body: string) {
  const byHref = new Map<
    string,
    { rates: z.infer<typeof renderedTableRateSchema>[]; nonHosted: boolean }
  >();
  try {
    for (const { models } of mistralModelProps(body)) {
      for (const candidate of models ?? []) {
        const model = renderedTableModelSchema.safeParse(candidate);
        if (!model.success) continue;
        const { href, slug, modelIds, pricing } = model.data;
        const entry = byHref.get(href) ?? { rates: [], nonHosted: true };
        entry.nonHosted &&=
          slug === href.slice("/models/".length) &&
          Array.isArray(modelIds) &&
          modelIds.length === 0;
        for (const price of pricing ?? []) {
          const rate = renderedTableRateSchema.safeParse(price);
          if (rate.success) entry.rates.push(rate.data);
        }
        byHref.set(href, entry);
      }
    }
  } catch {
    // The independently visible USD rows remain readable if the client payload changes.
    byHref.clear();
  }
  return byHref;
}

function priceUnit(value: string): string {
  return value.replace(/\s+/gu, "").toLowerCase();
}

const serviceTitles = [
  "Enterprise APIs",
  "Agent API",
  "Libraries",
  "Code execution",
  "Web search",
  "Images",
  "Premium news",
  "Data capture",
] as const;

export function parseMistralPricingCards(
  body: string,
  reconcile?: Input["reconcile"],
): MistralPricingCard[] {
  const $ = load(body);
  const cards: MistralPricingCard[] = [];
  const seen = new Set<string>();
  const reviewedFreeRows = new Set<unknown>();
  for (const card of $("mistral-block-card-model").toArray()) {
    const element = $(card);
    const id = compact(element.find("mistral-atom-button-copy-clipboard").attr("data-text") ?? "");
    const text = compact(element.text());
    const heading = compact(element.find("h1,h2,h3,h4,h5,h6").first().text());
    const labels = element
      .find("p")
      .toArray()
      .map((paragraph) => compact($(paragraph).text()));
    const reviewedTitle =
      serviceTitles.find((candidate) => labels.includes(candidate)) ??
      labels.find((candidate) => /^Classifier API model \((?:3B|8B)\)$/i.test(candidate));
    const title =
      heading || reviewedTitle || labels[0] || (id.startsWith("Classifier API model") ? id : "");
    const rows: MistralPricingRow[] = [];
    for (const priceElement of element.find("mistral-atom-text-price").toArray()) {
      const price = $(priceElement);
      const label = compact(price.parent().children("p").first().text());
      const parsed = parseJson(price.attr("data-prices"), priceSchema);
      if (parsed === undefined) {
        reconcile?.({
          disposition: "unsupported",
          reason_code: "public_price_shape_unsupported",
          sample: `${id || title}: ${label}`,
        });
        continue;
      }
      rows.push({
        label,
        priceEur: decimal(parsed.priceEur),
        priceUsd: decimal(parsed.priceUsd),
        prefix: parsed.prefix,
        suffix: parsed.suffix,
      });
    }
    const free = labels.includes("Free");
    const modelUrls = [
      ...new Set(
        element
          .find("a[href]")
          .toArray()
          .flatMap((link) => {
            const href = $(link).attr("href");
            if (href === undefined) return [];
            try {
              const url = new URL(href);
              return url.origin === "https://docs.mistral.ai" &&
                /^\/models\/(?:model-cards\/)?[a-z0-9-]+\/?$/.test(url.pathname)
                ? [url.href]
                : [];
            } catch {
              return [];
            }
          }),
      ),
    ];
    const parsed = { id, modelUrls, title, text, rows, free };
    const fingerprint = JSON.stringify(id === "" ? parsed : { id, rows, free });
    if (seen.has(fingerprint)) {
      reconcileMany(reconcile, rows.length + Number(free), {
        disposition: "excluded",
        reason_code: "duplicate_public_price_card",
      });
      continue;
    }
    seen.add(fingerprint);
    cards.push(parsed);
  }
  if (cards.length === 0) {
    const renderedModels = renderedTableModels(body);
    for (const table of $("table").toArray()) {
      const headers = $(table)
        .find("tr")
        .first()
        .find("th")
        .toArray()
        .map((cell) => compact($(cell).text()));
      const singlePrice =
        headers.length === 2 && headers[0] === "Model" && /^price$/iu.test(headers[1] ?? "");
      if (!singlePrice && !reviewedPriceTable(headers)) continue;
      // The current page declares the row unit in the table's section heading instead of in
      // every cell, so a bare amount would otherwise inherit the token default.
      const sectionUnit = $(table)
        .closest("section")
        .find("span")
        .toArray()
        .map((node) => compact($(node).text()))
        .find((text) => /^Prices\b/u.test(text));
      const sectionSuffix = sectionUnit === "Prices /1000 Pages" ? "/ 1000 pages" : undefined;
      for (const row of $(table).find("tr").slice(1).toArray()) {
        const cells = $(row).find("td").toArray();
        if (cells.length !== headers.length) continue;
        const modelCell = $(cells[0]);
        const title = compact(modelCell.find("a").first().text()).replace(/\s*↗$/u, "");
        const href = modelCell.find("a").first().attr("href");
        if (title === "" || href === undefined || !/^\/models\/[a-z0-9-]+\/?$/u.test(href))
          continue;
        const renderedModel = renderedModels.get(href);
        const free = cells
          .slice(1)
          .every((cell) => compact($(cell).text()).toLowerCase() === "free");
        if (singlePrice) {
          if (!free) continue;
          reviewedFreeRows.add(row);
        }
        const rows = cells.slice(1).flatMap((cell, index): MistralPricingRow[] => {
          const content = $(cell).clone();
          const sale = content.find("ins");
          const original = content.find("del");
          if (
            (sale.length > 0 || original.length > 0) &&
            (sale.length !== 1 || original.length !== 1)
          ) {
            reconcile?.({
              disposition: "unsupported",
              reason_code: "public_price_shape_unsupported",
              sample: `${title}: ${headers[index + 1]}`,
            });
            return [];
          }
          // The page labels its struck-through amount as the original, superseded price.
          content.find("del,.sr-only").remove();
          const value = compact(content.text());
          if (value === "-" || value === "—" || value.toLowerCase() === "free") return [];
          const match = value.match(
            /^\$(\d+(?:\.\d+)?)(?:\s*(\/\s*1000\s*pages|\/\s*min|\/\s*m\s*chars|\/\s*m\s*tokens))?$/iu,
          );
          const priceUsd = match?.[1];
          if (priceUsd === undefined) {
            reconcile?.({
              disposition: "unsupported",
              reason_code: "public_price_shape_unsupported",
              sample: `${title}: ${headers[index + 1]}`,
            });
            return [];
          }
          const suffix = match?.[2]
            ? match[2]
                .toLowerCase()
                .replace(/^\/\s*/u, "/ ")
                .replace(/\s+/g, " ")
            : sectionSuffix;
          const column = headers[index + 1];
          if (column === undefined) return [];
          const prices = new Set(
            (renderedModel?.rates ?? [])
              .filter(
                (rate) =>
                  (rate.direction === undefined
                    ? rate.label === column
                    : rate.direction === renderedPriceDirections[index]) &&
                  priceUnit(rate.unit) === priceUnit(suffix ?? "/M Tokens") &&
                  decimalsEqual(rate.priceUsd, priceUsd),
              )
              .map(({ priceEur }) => priceEur),
          );
          const priceEur = prices.size === 1 ? prices.values().next().value : undefined;
          const label =
            suffix === "/ 1000 pages"
              ? column === "Input"
                ? "OCR"
                : `${column} (/1000 pages)`
              : suffix === "/ min"
                ? column === "Input"
                  ? "Audio Input/min"
                  : `${column} (/Min)`
                : suffix === "/ m chars"
                  ? `${column} (/M chars)`
                  : `${column} (/M tokens)`;
          return [
            {
              label,
              priceUsd,
              ...(priceEur === undefined ? {} : { priceEur }),
              prefix: null,
              suffix: suffix === "/ 1000 pages" ? "/ 1000 pages" : null,
            },
          ];
        });
        cards.push({
          id: "",
          modelUrls: [new URL(href, "https://docs.mistral.ai").href],
          title,
          text: compact($(row).text()),
          rows,
          free,
          ...(renderedModel?.nonHosted === true ? { nonHosted: true } : {}),
        });
      }
    }
  }
  // The page can price a section outside the reviewed Model/Input/Cached input/Output shape,
  // such as the Voice Agents API table that bills conversation minutes. Signal those published
  // amounts instead of dropping them silently; no reviewed meter exists for their quantity.
  for (const table of $("table").toArray()) {
    const headers = $(table)
      .find("tr")
      .first()
      .find("th")
      .toArray()
      .map((cell) => compact($(cell).text()));
    if (reviewedPriceTable(headers)) continue;
    for (const row of $(table).find("tr").slice(1).toArray()) {
      if (reviewedFreeRows.has(row)) continue;
      const [title, ...amounts] = $(row)
        .find("td")
        .toArray()
        .map((cell) => compact($(cell).text()));
      const priced = amounts.filter((amount) => /(?:[$€£]\s*\d|^free$)/iu.test(amount));
      if (title === undefined || title === "" || priced.length === 0) continue;
      reconcile?.({
        disposition: "unsupported",
        reason_code: "public_price_shape_unsupported",
        sample: `${title}: ${priced.join(" ")}`,
      });
    }
  }
  if (cards.length === 0)
    reconcile?.({ disposition: "unbound", reason_code: "commercial_companion_drift" });
  return cards;
}

const reviewedPriceHeaders = ["Model", "Input", "Cached input", "Output"] as const;
// The table's currency toggle selects its columns by direction, not by label.
const renderedPriceDirections = ["input", "inputCached", "output"] as const;

function reviewedPriceTable(headers: readonly string[]): boolean {
  return (
    headers.length === reviewedPriceHeaders.length &&
    headers.every((header, index) => header === reviewedPriceHeaders[index])
  );
}

export function extractMistralCommercialFacts(
  input: Input,
  cards: readonly MistralPricingCard[],
): SourceCommercialPricingFact[] {
  const facts: SourceCommercialPricingFact[] = [];
  const agentModels = input.models
    .filter(
      ({ api_endpoints, status }) =>
        status !== "retired" && api_endpoints?.some(({ path }) => path === "/v1/agents"),
    )
    .map(({ uid }) => uid)
    .sort();
  for (const card of cards) addCard(input, facts, card, agentModels);
  // The successor price page omits tool prices, while current tool guides still establish
  // the services. Preserve that independent uncertainty instead of retaining obsolete model
  // prices for the entire provider or claiming that a missing service tariff is free/withdrawn.
  const services = [
    ["code-execution", "Code execution", "agents/agent-tools/code_interpreter", "code_interpreter"],
    ["web-search", "Web search", "agents/agent-tools/websearch", "web_search"],
    ["premium-news", "Premium news", "agents/agent-tools/websearch", "web_search_premium"],
    [
      "image-generation",
      "Image generation",
      "agents/agent-tools/image_generation",
      "image_generation",
      "Images",
    ],
    [
      "library-retrieval",
      "Document Library retrieval",
      "search/libraries",
      "document_library",
      "Libraries",
    ],
  ] as const;
  for (const [key, name, path, marker, legacyTitle = name] of services) {
    if (facts.some((fact) => fact.resource_key === key)) continue;
    const guide = `https://docs.mistral.ai/studio/${path}.md`;
    const documents =
      input.documents?.filter(({ url }) => url === guide || url === guide.replaceAll("_", "-")) ??
      [];
    if (documents.length !== 1 || !documents[0]?.body.includes(marker)) continue;
    facts.push({
      ...commercialResource(
        input.sourceId,
        `service:${key}`,
        name,
        "service",
        key,
        agentModels,
        "usage",
      ),
      offer_key: "usage",
      offer_name: name,
      pricing_state: "unknown",
      price_facts: [],
      raw_price_facts: [
        rawPricingFact(
          input.sourceId,
          `service:${key}:unresolved`,
          "base_price",
          "unsupported_structure",
          {
            label: `Current ${name} documentation establishes the service but the current price page does not establish its tariff`,
          },
        ),
      ],
    });
    const hasReviewedCard = cards.some((card) => card.id === "" && card.title === legacyTitle);
    unresolved(
      input,
      `service:${key}`,
      hasReviewedCard ? "pricing_policy_unavailable" : "service_tariff_unknown",
    );
  }
  return facts;
}

function addCard(
  input: Input,
  facts: SourceCommercialPricingFact[],
  card: MistralPricingCard,
  agentModels: string[],
): void {
  const title = card.title || card.id;
  if (card.id !== "" && !card.id.startsWith("Classifier API model")) return;
  if (
    title === "Enterprise APIs" ||
    title === "Agent API" ||
    title === "Data capture" ||
    title.startsWith("Classifier API model")
  )
    return;
  const simple = serviceDefinition(title);
  if (simple !== undefined) {
    const row = card.rows[0];
    const rates = row === undefined ? undefined : serviceRates(input.sourceId, simple, row);
    if (rates === undefined) {
      unresolved(input, title);
      return;
    }
    facts.push({
      ...commercialResource(
        input.sourceId,
        `service:${simple.key}`,
        simple.name,
        "service",
        simple.key,
        agentModels,
        "usage",
      ),
      offer_key: "usage",
      offer_name: simple.name,
      pricing_state: "numeric",
      price_facts: rates,
      raw_price_facts: [],
    });
    normalized(input, rates.length);
    return;
  }
  if (title === "Libraries") addLibraryRetrieval(input, facts, card, agentModels);
  else if (card.id === "")
    unresolved(input, title || card.text.slice(0, 128), "unknown_public_pricing_card");
}

interface ServiceDefinition {
  key: string;
  name: string;
  meter: SourcePriceFact["meter"];
  unit: SourcePriceFact["unit"];
  expected: RegExp;
  operation?: string;
}

function serviceDefinition(title: string): ServiceDefinition | undefined {
  if (title === "Code execution")
    return {
      key: "code-execution",
      name: title,
      meter: "code_execution",
      unit: "thousand_requests",
      expected: /1K calls/i,
    };
  if (title === "Web search")
    return {
      key: "web-search",
      name: title,
      meter: "web_search",
      unit: "thousand_requests",
      expected: /1K calls/i,
      operation: "web_search",
    };
  if (title === "Premium news")
    return {
      key: "premium-news",
      name: title,
      meter: "web_search",
      unit: "thousand_requests",
      expected: /1K calls/i,
      operation: "web_search_premium",
    };
  if (title === "Images")
    return {
      key: "image-generation",
      name: "Image generation",
      meter: "image_generation",
      unit: "thousand_items",
      expected: /1K images/i,
      operation: "image_generation",
    };
}

function serviceRates(
  sourceId: string,
  service: ServiceDefinition,
  row: MistralPricingRow,
): SourcePriceFact[] | undefined {
  if (row.prefix !== null || !service.expected.test(`${row.label} ${row.suffix ?? ""}`)) return;
  return rowRates(
    sourceId,
    row,
    service.meter,
    service.unit,
    service.operation === undefined ? {} : { operation: service.operation },
  );
}

function addLibraryRetrieval(
  input: Input,
  facts: SourceCommercialPricingFact[],
  card: MistralPricingCard,
  modelRefs: string[],
): void {
  const row = card.rows.find((candidate) =>
    /Call.*call/i.test(`${candidate.label} ${candidate.suffix ?? ""}`),
  );
  if (row === undefined || row.prefix !== null) {
    unresolved(input, "Libraries: retrieval");
    return;
  }
  facts.push({
    ...commercialResource(
      input.sourceId,
      "service:library-retrieval",
      "Document Library retrieval",
      "service",
      "library-retrieval",
      modelRefs,
      "usage",
    ),
    offer_key: "usage",
    offer_name: "Document Library retrieval",
    pricing_state: "numeric",
    price_facts: rowRates(input.sourceId, row, "retrieval", "request"),
    raw_price_facts: [],
  });
  normalized(input, row.priceEur === undefined ? 1 : 2);
}

function rowRates(
  sourceId: string,
  row: Pick<MistralPricingRow, "label" | "priceEur" | "priceUsd">,
  meter: SourcePriceFact["meter"],
  unit: SourcePriceFact["unit"],
  conditions: SourcePriceFact["conditions"] = {},
): SourcePriceFact[] {
  return (["USD", "EUR"] as const).flatMap((currency) => {
    const price = currency === "USD" ? row.priceUsd : row.priceEur;
    if (price === undefined) return [];
    return {
      ...publishedRate(meter, price, unit, sourceId, row.label, {
        ...conditions,
        billing_currency: currency,
      }),
      currency,
      raw_price: price,
    };
  });
}

function parseJson<T>(value: string | undefined, schema: z.ZodType<T>): T | undefined {
  try {
    return schema.parse(JSON.parse(value ?? "null"));
  } catch {
    return;
  }
}

function decimal(value: number): string {
  const result = String(value);
  if (!/^(?:0|[1-9]\d*)(?:\.\d+)?$/.test(result))
    throw new Error(`Unsupported Mistral price: ${result}`);
  return result;
}

function compact(value: string): string {
  return value.replace(/\s+/g, " ").trim();
}

function normalized(input: Input, count: number): void {
  reconcileMany(input.reconcile, count, {
    disposition: "normalized",
    reason_code: "normalized_provider_service_price",
  });
}

function unresolved(
  input: Input,
  sample: string,
  reason_code = "provider_service_pricing_unbound",
): void {
  input.reconcile?.({ disposition: "unbound", reason_code, sample });
}

function reconcileMany(
  reconcile: Input["reconcile"],
  count: number,
  item: PricingReconciliationItem,
): void {
  for (let index = 0; index < count; index += 1) reconcile?.(item);
}
