import { mkdir, readFile, writeFile } from "node:fs/promises";
import { join, resolve } from "node:path";
import { fileURLToPath } from "node:url";
import { z } from "zod";
import { fetchSource } from "../src/catalog/fetch.ts";
import { researchPublicSource } from "../src/catalog/public-evidence.ts";
import { sha256 } from "../src/catalog/io.ts";
import {
  audioModel,
  auditRegions,
  pricingGuide,
  regionalQuotes,
  type RegionalQuote,
} from "../src/catalog/regional-price-audit.ts";
import { createInferencePriceLookup } from "../src/pricing/inference.ts";
import { inferencePriceMappingSchema } from "../src/pricing/inference-schema.ts";
import type { Selector } from "../src/pricing/schema.ts";

const paths = {
  guide: pricingGuide,
  prices: "https://kmodels.void.app/pricing/lookup/providers/dashscope.json",
  mapping: "https://kmodels.void.app/pricing/inference.json",
};
const names = ["guide", "prices", "mapping"] as const;

async function capture(dir: string) {
  await mkdir(dir, { recursive: true });
  // Only these three anonymous URLs can be acquired. Source text cannot introduce another request.
  const source = researchPublicSource("dashscope-pricing", pricingGuide);
  const entries = await Promise.all(
    names.map(async (name) => {
      const url = paths[name];
      const request =
        name === "guide"
          ? source
          : {
              ...source,
              url,
              allowedHosts: ["kmodels.void.app"],
              format: "json" as const,
              maxResponseBytes: 16 * 1024 * 1024,
            };
      const { body } = await fetchSource(request);
      await writeFile(join(dir, name), body, { flag: "wx" });
      return [name, sha256(body)];
    }),
  );
  await writeFile(
    join(dir, "capture.json"),
    JSON.stringify({ observed_at: new Date().toISOString(), hashes: Object.fromEntries(entries) }),
    { flag: "wx" },
  );
}

function select(dimension: "region" | "deployment_scope", value: string): Selector {
  return {
    kind: "categorical",
    dimension: { namespace: "kmodels", value: dimension },
    value: { namespace: "provider", provider_id: "dashscope", value },
  };
}

export function checkConsumer(
  lookup: ReturnType<typeof createInferencePriceLookup>,
  quote: RegionalQuote,
) {
  const selectors = [select("region", quote.region)];
  if (quote.region === "Singapore") selectors.push(select("deployment_scope", "International"));
  const result = lookup({
    provider_id: "dashscope",
    model_id: audioModel,
    meter: { namespace: "kmodels", value: quote.meter },
    selectors,
  });
  const rates = result.candidates.flatMap(({ offer }) =>
    offer.terms.flatMap((t) =>
      t.kind === "rate" && t.meter.namespace === "kmodels" && t.meter.value === quote.meter
        ? t.variants
        : [],
    ),
  );
  const [whole, fraction = ""] = quote.amount.split(".");
  const ok =
    result.status === "matched" &&
    result.freshness?.publication === "fresh" &&
    result.freshness.observed_at === result.snapshot.generatedAt &&
    rates.length === 1 &&
    rates.every(({ price, applicability, evidence }) => {
      const [factor] = price.per.factors;
      return (
        price.denomination.kind === "fiat" &&
        price.denomination.currency === "USD" &&
        price.per.factors.length === 1 &&
        factor?.power === 1 &&
        factor.unit.namespace === "kmodels" &&
        factor.unit.value === "token" &&
        BigInt(price.value.numerator) * 1_000_000n * 10n ** BigInt(fraction.length) ===
          BigInt(whole + fraction) * BigInt(price.value.denominator) &&
        evidence.some((e) => e.source_ref === "dashscope-pricing") &&
        applicability.any_of.length > 0 &&
        applicability.any_of.every(({ all_of }) =>
          selectors.every(
            (s) =>
              s.kind === "categorical" &&
              all_of.some(
                (c) =>
                  c.kind === "categorical" &&
                  c.dimension.namespace === "kmodels" &&
                  c.dimension.value === s.dimension.value &&
                  c.values.length === 1 &&
                  c.values[0]?.namespace === "provider" &&
                  c.values[0].provider_id === "dashscope" &&
                  c.values[0].value === s.value.value,
              ),
          ),
        )
      );
    });
  return {
    ...quote,
    ok,
    status: result.status,
    prices: rates.map((r) => r.price),
    snapshot: result.snapshot,
  };
}

const hash = z.string().regex(/^[a-f0-9]{64}$/);
async function verify(dir: string) {
  const metadata = z
    .object({
      observed_at: z.iso.datetime(),
      hashes: z.object({ guide: hash, mapping: hash, prices: hash }),
    })
    .parse(JSON.parse(await readFile(join(dir, "capture.json"), "utf8")));
  async function load(name: (typeof names)[number]) {
    const body = await readFile(join(dir, name), "utf8");
    if (sha256(body) !== metadata.hashes[name]) throw new Error("Capture digest mismatch: " + name);
    return body;
  }
  const [guide, prices, mapping] = await Promise.all(names.map(load));
  if (!guide || !prices || !mapping) throw new Error("Incomplete capture");
  const quotes = regionalQuotes({ url: pricingGuide, body: guide });
  const published = inferencePriceMappingSchema.parse(JSON.parse(mapping));
  const pinned = inferencePriceMappingSchema.parse(
    JSON.parse(await readFile("data/inference-pricing.json", "utf8")),
  );
  if (
    pinned.core_catalog_version !== published.core_catalog_version ||
    pinned.pricing_data_version !== published.pricing_data_version
  )
    throw new Error("Site and checked-out snapshot differ");
  const lookup = createInferencePriceLookup(JSON.parse(prices), {
    ...published,
    rules: published.rules.filter((rule) => rule.provider_id === "dashscope"),
  });
  const checks = quotes.map((q) => checkConsumer(lookup, q));
  const refreshed = z
    .object({
      generated_at: z.iso.datetime(),
      catalog_version: hash,
      providers: z.array(
        z.object({
          provider_id: z.string(),
          publication: z.string(),
          pricing_publication: z.string(),
          attempt: z
            .object({
              outcome: z.string(),
              pricing: z.object({ outcome: z.string() }).optional(),
              sources: z.array(z.object({ source_id: z.string(), outcome: z.string() })),
            })
            .optional(),
        }),
      ),
    })
    .parse(JSON.parse(await readFile("data/refresh-summary.json", "utf8")));
  const provider = refreshed.providers.find((p) => p.provider_id === "dashscope");
  const accepted =
    refreshed.catalog_version === published.core_catalog_version &&
    provider?.publication === "accepted" &&
    provider.pricing_publication === "accepted" &&
    provider.attempt?.outcome === "accepted" &&
    provider.attempt.pricing?.outcome === "accepted" &&
    provider.attempt.sources.some(
      (s) => s.source_id === "dashscope-pricing" && ["changed", "unchanged"].includes(s.outcome),
    ) &&
    checks.every((c) => c.snapshot.generatedAt === refreshed.generated_at);
  const complete = auditRegions.every((region) =>
    ["input_audio", "output_text"].every(
      (meter) => checks.filter((c) => c.region === region && c.meter === meter).length === 1,
    ),
  );
  return {
    status:
      !complete || !accepted ? "inconclusive" : checks.every((c) => c.ok) ? "verified" : "mismatch",
    source: paths.guide,
    model_id: audioModel,
    ...metadata,
    checks,
  };
}

if (process.argv[1] && resolve(process.argv[1]) === fileURLToPath(import.meta.url)) {
  const [, , mode, dir] = process.argv;
  if (!dir) throw new Error("Expected capture or verify and a directory");
  if (mode === "capture") await capture(dir);
  else if (mode === "verify") {
    const report = await verify(dir);
    console.log(JSON.stringify(report, null, 2));
    if (report.status !== "verified") process.exitCode = 1;
  } else throw new Error("Unknown audit mode");
}
