import { load } from "cheerio";
import { assertSourceConstraint } from "./source-contract.ts";
import type { ParsedProviderModel } from "./pricing-source.ts";
import { decimalsEqual } from "./pricing.ts";

export const audioModel = "qwen-audio-3.1-understanding";
export const pricingGuide = "https://www.alibabacloud.com/help/en/model-studio/model-pricing";
export const auditRegions = ["Singapore", "China (Beijing)"] as const;
type Region = (typeof auditRegions)[number];

export interface RegionalQuote {
  region: Region;
  meter: "input_audio" | "output_text";
  header: string;
  amount: string;
}

// Read direct cells independently of the collector's table expansion and header classifiers.
export function regionalQuotes(doc: { url: string; body: string }): RegionalQuote[] {
  if (doc.url !== pricingGuide || !doc.body.includes(audioModel)) return [];
  const $ = load(doc.body);
  const quotes: RegionalQuote[] = [];
  for (const row of $("tr").get()) {
    const cells = $(row).children("td");
    if (cells.first().text().trim() !== audioModel) continue;
    const table = $(row).closest("table");
    const heading = table.closest("section").children("h4").first().text().trim();
    const region = auditRegions.find((r) => r === heading);
    if (!region) continue;
    const headers = table
      .find("tr")
      .first()
      .children("th,td")
      .map((_, e) => $(e).text().trim())
      .get();
    if (headers[0] !== "Model ID") continue;
    for (const [i, header] of headers.entries()) {
      const direction = /^(Input|Output) \(USD(?: per|\/Per) million tokens\)$/i
        .exec(header)?.[1]
        ?.toLowerCase();
      const amount = cells.eq(i).text().trim();
      if (!direction || !/^\d{1,12}(?:\.\d{1,12})?$/.test(amount)) continue;
      quotes.push({
        region,
        meter: direction === "input" ? "input_audio" : "output_text",
        header,
        amount,
      });
    }
  }
  return quotes;
}

export function verifyExtractedQuotes(
  quotes: RegionalQuote[],
  models: readonly ParsedProviderModel[],
) {
  const facts = models.find((m) => m.model_id === audioModel)?.price_facts ?? [];
  for (const quote of quotes) {
    const matches = facts.filter(
      (fact) =>
        fact.meter === quote.meter &&
        fact.conditions.region === quote.region &&
        fact.conditions.deployment_scope ===
          (quote.region === "Singapore" ? "International" : undefined) &&
        Object.keys(fact.conditions).length === (quote.region === "Singapore" ? 2 : 1),
    );
    assertSourceConstraint(
      "DashScope regional price audit",
      matches.length === 1 &&
        matches.every(
          (f) =>
            f.source_ref === "dashscope-pricing" &&
            f.currency === "USD" &&
            f.unit === "million_tokens" &&
            decimalsEqual(f.price, quote.amount),
        ),
      [quote.region, audioModel, quote.header, quote.amount],
      ["regional_prices", audioModel, quote.region, quote.meter],
    );
  }
}
