import { load } from "cheerio";
import { z } from "zod";
import { linkedBundleSchema } from "./bundle.ts";
import { pricingGuide } from "./regional-price-audit.ts";
import { scaleDecimal } from "./pricing.ts";
import { missingRetailQuotes } from "./azure-retail-publication.ts";
import { sha256, stableCompactJson } from "./io.ts";
import type { PricingReplaySource } from "./pricing-compilation.ts";
import type { SourcePriceFact } from "./pricing-source.ts";
import type { ProviderModel } from "./schema.ts";
import { contractExtensionEvidence, type SourceContractEvidence } from "./source-contract.ts";
import type { SourceParseResult } from "./source-parse.ts";

export const pricingObligationsSchema = z
  .strictObject({
    retail: z.array(z.string().min(1)).max(5000),
    duration: z.array(z.string().regex(/^[a-f0-9]{64}$/)).max(5000),
  })
  .refine((o) => o.retail.length + o.duration.length > 0);

function operationName(value?: string) {
  return value
    ?.replace(/ \(\d+P\)$/i, "")
    .toLowerCase()
    .replaceAll(" ", "_");
}

// Normalize only spelling and the resolution attached to an operation label.
function durationKey(
  uid: string,
  source: string,
  amount: string,
  currency: string,
  unit: string,
  scope: SourcePriceFact["conditions"],
  meter: SourcePriceFact["meter"],
) {
  const { operation, ...conditions } = scope;
  const suffix = operation?.match(/ \((\d+P)\)$/i);
  if (suffix?.[1] && !conditions.resolution) conditions.resolution = suffix[1].toUpperCase();
  const name = operationName(operation);
  // For named operations the sibling establishes the meter. A generic token
  // header above a duration cell cannot establish the correct usage counter.
  return sha256(
    stableCompactJson([
      uid,
      source,
      amount,
      currency,
      unit,
      name || meter === "input_audio" ? [name ?? null, meter] : null,
      conditions,
    ]),
  );
}

const duration = /\/\s*(?:1\s+(?:unit\s+)?)?(?:(hour|minute|second)s?|s)\s*$/i;

// Read the guide independently. A parser that loses an entire row emits neither a rate nor raw evidence.
function guideAudioKeys(body: string) {
  const { index } = linkedBundleSchema.parse(JSON.parse(body));
  const keys = new Set<string>();
  if (index.url !== pricingGuide) return keys;
  const $ = load(index.body);
  for (const table of $("table").toArray()) {
    const region = $(table).closest("section").children("h4").first().text().trim();
    if (region !== "China (Beijing)" && region !== "Singapore") continue;
    const rows = $(table).find("tr");
    const headers = rows
      .first()
      .children("th,td")
      .map((_, cell) => $(cell).text().trim())
      .get();
    if (headers[0] !== "Model ID") continue;
    const priceIndex = headers.indexOf("Input unit price");
    if (priceIndex !== 1 && !(priceIndex === 2 && headers[1] === "Service Deployment Scope"))
      continue;
    if (headers.slice(priceIndex + 1).some((h) => !h.startsWith("Free quota"))) continue;
    for (const row of rows.slice(1).toArray()) {
      const cells = $(row).children("td");
      const id = cells.first().text().trim();
      if (!/^(?:paraformer|[\w.-]+-asr)(?:-[\w.-]+)?$/.test(id)) continue;
      const amount = /^\$((?:0|[1-9]\d{0,10})(?:\.\d{1,12})?)\s*\/\s*(?:s|second)$/.exec(
        cells.eq(priceIndex).text().trim(),
      )?.[1];
      if (!amount) continue;
      const scope = priceIndex === 2 ? cells.eq(1).text().trim() : undefined;
      if (scope !== undefined && scope !== "International") continue;
      const conditions = { region, ...(scope && { deployment_scope: scope }) };
      keys.add(
        durationKey(
          "dashscope/" + id,
          "dashscope-pricing",
          scaleDecimal(amount, 0),
          "USD",
          "second",
          conditions,
          "input_audio",
        ),
      );
    }
  }
  return keys;
}
export function durationCoverage(
  models: readonly Pick<
    PricingReplaySource["models"][number],
    "uid" | "price_facts" | "raw_price_facts"
  >[],
) {
  const required = new Set<string>();
  const normalized = new Set<string>();
  const operations = new Map<string, SourcePriceFact["meter"] | null>();
  for (const { price_facts } of models)
    for (const { source_ref, conditions, unit, derived, meter } of price_facts) {
      if (derived || !conditions.operation || !["second", "minute", "hour"].includes(unit))
        continue;
      const key = stableCompactJson([source_ref, operationName(conditions.operation), unit]);
      if (!operations.has(key)) operations.set(key, meter);
      else if (operations.get(key) !== meter) operations.set(key, null);
    }
  for (const { uid, price_facts, raw_price_facts } of models) {
    for (const fact of price_facts) {
      if (fact.derived || !fact.raw_unit) continue;
      const match = duration.exec(fact.raw_unit);
      if (!match) continue;
      const unit = match[1]?.toLowerCase() ?? "second";
      const key = durationKey(
        uid,
        fact.source_ref,
        fact.price,
        fact.currency,
        unit,
        fact.conditions,
        fact.meter,
      );
      if (unit === fact.unit) normalized.add(key);
      else if (["token", "thousand_tokens", "million_tokens"].includes(fact.unit))
        required.add(key);
    }
    for (const { impact, reason, raw, conditions, source_ref } of raw_price_facts) {
      if (
        impact !== "base_price" ||
        reason !== "unsupported_structure" ||
        raw.denomination !== "USD" ||
        !raw.amount ||
        !raw.unit ||
        !raw.label ||
        raw.label !== conditions.operation
      )
        continue;
      const match = /(?:^|;\s*)\$(\d+(?:\.\d+)?)\s*\/\s*(hour|minute|second)$/i.exec(raw.unit);
      const unit = match?.[2]?.toLowerCase();
      if (!unit || match?.[1] !== raw.amount) continue;
      const operation = operationName(raw.label);
      const meter = operations.get(stableCompactJson([source_ref, operation, unit]));
      if (meter)
        required.add(durationKey(uid, source_ref, raw.amount, "USD", unit, conditions, meter));
    }
  }
  return { required: [...required].sort(), normalized: [...normalized].sort() };
}

// Run outside the editable parser, both during collection and on the sealed replay.
export function auditSourcePrices(
  result: SourceParseResult,
  report: (finding: SourceContractEvidence) => void,
  observedAt: string,
  catalog?: readonly ProviderModel[],
  priorRetail?: PricingReplaySource,
  dashscopeGuide?: string,
) {
  const { required, normalized } = durationCoverage(result.models);
  if (dashscopeGuide) {
    const covered = new Set(normalized);
    for (const key of guideAudioKeys(dashscopeGuide)) if (!covered.has(key)) required.push(key);
  }
  if (required.length) report(contractExtensionEvidence(["/pricing/explicit_duration"]));
  const loss =
    priorRetail && catalog ? publicRetailLoss(result, observedAt, catalog, priorRetail) : undefined;
  if (loss) report(contractExtensionEvidence(["/pricing/accepted_retail_scopes"]));
  const obligations =
    loss || required.length
      ? pricingObligationsSchema.safeParse({ retail: loss?.meters ?? [], duration: required })
      : undefined;
  return {
    normalized,
    summary: {
      ...(loss && { message: loss.message }),
      ...(obligations?.success && { pricing_obligations: obligations.data }),
    },
  };
}

function publicRetailLoss(
  result: SourceParseResult,
  observedAt: string,
  catalog: readonly ProviderModel[],
  priorRetail: PricingReplaySource,
) {
  // Only check owners visible in this public context. The final publication guard
  // independently checks the entire reconciled catalog, including retained rows.
  const owners = new Set(catalog.map((m) => m.uid));
  return missingRetailQuotes(
    { ...priorRetail, models: priorRetail.models.filter((m) => owners.has(m.uid)) },
    result.models,
    catalog,
    observedAt,
    result.azureRetailUnmatchedVersionMeters,
  );
}
