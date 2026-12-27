import { usdPerUnit, matchesUnitAmount } from "../token-rate.ts";
import { mkdir, readFile, writeFile } from "node:fs/promises";
import { join } from "node:path";
import { prepareInferencePriceLookup } from "../../src/pricing/inference.ts";
import { createPricingSnapshot } from "../../src/pricing/snapshot.ts";
import {
  inferencePriceMappingSchema,
  type InferencePriceMapping,
} from "../../src/pricing/inference-schema.ts";
import { sha256, stableCompactJson } from "../../src/catalog/io.ts";
import { fetchSource } from "../../src/catalog/fetch.ts";
import { researchPublicSource } from "../../src/catalog/public-evidence.ts";
import { auditCase } from "../publication-audits.ts";
import { documentRows, isScoped } from "../catalog-review.ts";
import type { ReviewKind } from "../semantic-contract.ts";

type Snapshot = { generatedAt: string; coreCatalogVersion: string };
export function reviewPricePartition(
  provider: string,
  prices: string,
  parsed: InferencePriceMapping,
) {
  // Unknown IDs have no result-level freshness. Verify the actual provider partition first.
  const partition = createPricingSnapshot(JSON.parse(prices));
  const { providers, snapshot } = partition.data;
  const owner = providers[0]?.snapshot;
  if (
    providers.length !== 1 ||
    owner?.provider_id !== provider ||
    (owner.publication === "fresh" && owner.observed_at !== snapshot.generatedAt)
  )
    throw Error("Missing or stale public price partition");
  const { lookup } = prepareInferencePriceLookup(partition, {
    ...parsed,
    rules: parsed.rules.filter((r) => r.provider_id === provider),
  });
  // Validate the mapping even for retained data, but never expose its rates as evidence.
  return owner.publication === "retained" ? { retained: owner, snapshot } : { lookup };
}
export function priceLookup(provider: string, prices: string, parsed: InferencePriceMapping) {
  const { lookup } = reviewPricePartition(provider, prices, parsed);
  if (!lookup) throw Error("Missing or stale public price partition");
  return lookup;
}
// Unqualified text-model rates describe ordinary requests.
export function tokenQuote(guide: string, id: string) {
  const rows = documentRows(guide).rows.filter((r) => r.id === id);
  const row = rows.length === 1 ? rows[0] : undefined;
  return row && rowQuote(guide, row);
}
export function rowQuote(guide: string, row: Parameters<typeof isScoped>[0]) {
  if (isScoped(row) || !/\b(?:chat|text|language)\b/i.test(row.context)) return;
  const rates = [];
  for (const [direction, meter] of [
    ["input", "input_text"],
    ["output", "output_text"],
  ] as const) {
    const fields = Object.entries(row.fields).filter(([field]) =>
      new RegExp("^" + direction + " pric(?:e|ing) \\(per (?:1M|million) tokens\\)$", "i").test(
        field,
      ),
    );
    const [field, value] = fields[0] ?? [];
    if (fields.length !== 1 || !field || typeof value !== "string") return;
    if (
      value !== "Free" &&
      !/\b(?:all )?(?:prices|pricing|rates) (?:are |is )?(?:in|denominated in) (?:USD|US dollars)\b/i.test(
        guide,
      )
    )
      return;
    const amount = value === "Free" ? "0" : value.replace(/^\\?\$/, "");
    if (
      (value !== "Free" && !/^\\?\$/.test(value)) ||
      !/^(?:0|[1-9]\d{0,10})(?:\.\d{1,12})?$/.test(amount)
    )
      return;
    rates.push({ field, meter, amount });
  }
  return rates;
}
export function publishedRate(
  lookup: ReturnType<typeof priceLookup>,
  provider: string,
  id: string,
  snapshot: Snapshot,
  meter: "input_text" | "output_text" | "session_runtime",
) {
  const session = meter === "session_runtime";
  const execution = session ? "realtime" : "request";
  const r = lookup({
    provider_id: provider,
    model_id: id,
    execution_mode: execution,
    meter: { namespace: "kmodels", value: meter },
  });
  if (
    r.snapshot.generatedAt !== snapshot.generatedAt ||
    r.snapshot.coreCatalogVersion !== snapshot.coreCatalogVersion
  )
    return { meter, status: "different_deployment" as const };
  if (r.reason === "unreviewed_id") return { meter, status: "missing" as const };
  const candidate = r.candidates.length === 1 ? r.candidates[0] : undefined;
  const terms =
    candidate?.offer.terms.flatMap((t) =>
      t.kind === "rate" && t.meter.namespace === "kmodels" && t.meter.value === meter
        ? t.variants
        : [],
    ) ?? [];
  const rate = terms.length === 1 ? terms[0] : undefined;
  const value = rate && usdPerUnit(rate.price, session ? "second" : "token");
  const exactScope =
    rate?.applicability.any_of.length &&
    rate.applicability.any_of.every((a) =>
      a.all_of.every(
        (c) =>
          c.kind === "categorical" &&
          c.dimension.namespace === "kmodels" &&
          c.dimension.value === "execution" &&
          c.values.length === 1 &&
          c.values[0]?.namespace === "kmodels" &&
          c.values[0]?.value === execution,
      ),
    );
  if (
    r.status !== "matched" ||
    r.freshness?.publication !== "fresh" ||
    r.freshness.observed_at !== snapshot.generatedAt ||
    candidate?.model_ref !== provider + "/" + id ||
    !rate ||
    !exactScope ||
    !value
  )
    return { meter, status: "unresolved" as const };
  return {
    meter,
    status: "matched" as const,
    value,
    sources: rate.evidence.map((e) => e.source_ref),
  };
}
export function publishedRates(
  lookup: ReturnType<typeof priceLookup>,
  provider: string,
  id: string,
  snapshot: Snapshot,
) {
  return (["input_text", "output_text"] as const).map((meter) => {
    const result = publishedRate(lookup, provider, id, snapshot, meter);
    if (result.status === "matched")
      return { meter, status: result.status, usd_per_token: result.value, sources: result.sources };
    return { meter, status: result.status === "missing" ? ("unresolved" as const) : result.status };
  });
}
function dataset(provider: string, prices: string, mapping: string) {
  return {
    lookup: priceLookup(provider, prices, inferencePriceMappingSchema.parse(JSON.parse(mapping))),
    url: "https://kmodels.void.app/pricing/lookup/providers/" + provider + ".json",
    hash: sha256(stableCompactJson([sha256(prices), sha256(mapping)])),
  };
}
export async function sealedReviewPrices(provider: string, dir: string, digest: string) {
  const [prices, mapping] = await Promise.all(
    ["prices.json", "mapping.json"].map((file) => readFile(join(dir, file), "utf8")),
  );
  if (!prices || !mapping) throw Error("Empty price evidence");
  const data = dataset(provider, prices, mapping);
  if (data.hash !== digest) throw Error("Price evidence changed");
  return data;
}
export async function captureReviewPrices(kind: ReviewKind, dir: string) {
  const { provider, source, guide } = auditCase(kind),
    host = "kmodels.void.app";
  await mkdir(dir, { recursive: true });
  async function get(path: string, name: string) {
    const url = "https://" + host + path;
    const { body } = await fetchSource({
      ...researchPublicSource(source, guide),
      url,
      allowedHosts: [host],
      format: "json",
      maxResponseBytes: 16 * 1024 * 1024,
    });
    await writeFile(join(dir, name), body);
    return body;
  }
  const url = "/pricing/lookup/providers/" + provider + ".json";
  const [prices, mapping] = await Promise.all([
    get(url, "prices.json"),
    get("/pricing/inference.json", "mapping.json"),
  ]);
  return dataset(provider, prices, mapping);
}
export function quoteMatches(
  quote: NonNullable<ReturnType<typeof tokenQuote>>,
  rates: ReturnType<typeof publishedRates>,
  source: string,
) {
  return (
    quote.length === 2 &&
    quote.every(({ meter, amount }) => {
      const rate = rates.find((r) => r.meter === meter),
        v = rate?.usd_per_token;
      if (!v || !rate?.sources?.includes(source)) return false;
      return matchesUnitAmount(v, amount, 1000000n);
    })
  );
}
