import { linkedBundleSchema } from "../src/catalog/bundle.ts";
import { fetchSource } from "../src/catalog/fetch.ts";
import { markdownProse, markdownSection, markdownTableRows } from "../src/catalog/markdown.ts";
import { decimalsEqual, multiplyDecimal } from "../src/catalog/pricing.ts";
import { reviewedPublicSource } from "../src/catalog/public-evidence.ts";
import { cases } from "./publication-audits.ts";

const { source, guide } = cases.anthropic_token_rates;
const pricingPage = "https://platform.claude.com/docs/en/about-claude/pricing";
const tariff = pricingPage + ".md";

export async function captureAnthropicPrices() {
  const overview = reviewedPublicSource(source, "--index");
  const [index, prices] = await Promise.all([
    fetchSource(overview),
    fetchSource(reviewedPublicSource(source, tariff)),
  ]);
  return JSON.stringify({
    index: { url: overview.url, body: index.body },
    documents: [{ url: tariff, body: prices.body }],
  });
}

function unique<T>(values: T[]) {
  return values.length === 1 ? values[0] : undefined;
}

function supportsGeo(name: string, minimum: RegExpMatchArray) {
  const version = /^Claude [A-Za-z]+ (\d{1,3})(?:\.(\d{1,3}))?$/.exec(name);
  if (!version) return false;
  const major = Number(version[1]) - Number(minimum[1]);
  return major > 0 || (major === 0 && Number(version[2] ?? 0) >= Number(minimum[2]));
}

function dollars(cell: string | undefined, unit = "MTok") {
  if (!cell) return;
  const parts = cell.split(" / ");
  if (parts.length === 2 && parts[1] === unit)
    return /^\$((?:0|[1-9]\d{0,9})(?:\.\d{1,12})?)$/.exec(parts[0] ?? "")?.[1];
}

// Read the overview independently of the production model and pricing parsers.
// Its columns identify direct API models. The tariff is keyed by model name.
export function anthropicQuotes(body: string) {
  const { index, documents } = linkedBundleSchema.parse(JSON.parse(body));
  const prices = unique(documents.filter((d) => d.url === tariff))?.body;
  if (index.url !== guide || !prices) throw Error("Missing Anthropic price evidence");
  const overview = markdownProse(markdownSection(index.body, 2, "Latest models") ?? "");
  const base = markdownSection(prices, 2, "Model pricing");
  const geo = markdownProse(markdownSection(prices, 3, "Data residency pricing") ?? "");
  const minimum = unique([...geo.matchAll(/^For Claude (\d{1,3})\.(\d{1,3}) and later models,/gm)]);
  if (
    !base ||
    !markdownProse(prices).includes("All prices are in USD.") ||
    !overview.includes("Base price per million tokens.") ||
    !minimum ||
    !geo.includes("Global routing (the default) uses standard pricing.")
  )
    return [];
  const rows = markdownTableRows(overview, ["Feature"]);
  const ids = unique(rows.filter((r) => r.get("Feature") === "Claude API ID"));
  const rates = unique(rows.filter((r) => r.get("Feature") === "[Pricing](" + pricingPage + ")"));
  if (!ids || !rates) return [];
  const standard = markdownTableRows(base, ["Model", "Base input tokens", "Output tokens"]);
  const batch = markdownSection(prices, 3, "Batch processing");
  const discounted =
    batch && overview.includes("Batch API requests are 50% off")
      ? markdownTableRows(batch, ["Model", "Batch input", "Batch output"])
      : [];
  const quotes = [];
  for (const [name, cell] of ids) {
    if (!supportsGeo(name, minimum)) continue;
    const id = /^`(claude-[a-z0-9-]+)`$/.exec(cell)?.[1];
    const pair = rates.get(name)?.split(", ");
    if (!id || pair?.length !== 2 || !unique([...ids.values()].filter((v) => v === cell))) continue;
    const input = dollars(pair[0], "input MTok");
    const output = dollars(pair[1], "output MTok");
    if (!input || !output) continue;
    const regular = unique(standard.filter((r) => r.get("Model") === name));
    const batchRow = unique(discounted.filter((r) => r.get("Model") === name));
    for (const [meter, price, column, batchColumn] of [
      ["input_text", input, "Base input tokens", "Batch input"],
      ["output_text", output, "Output tokens", "Batch output"],
    ] as const) {
      const amount = dollars(regular?.get(column));
      if (!amount || !decimalsEqual(amount, price)) continue;
      quotes.push({ model_id: id, meter, amount, mode: "request" as const });
      const batchAmount = dollars(batchRow?.get(batchColumn));
      if (batchAmount && decimalsEqual(batchAmount, multiplyDecimal(amount, "0.5")))
        quotes.push({ model_id: id, meter, amount: batchAmount, mode: "batch" as const });
    }
  }
  return quotes;
}
