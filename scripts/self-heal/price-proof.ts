import { z } from "zod";
import { validatePriceData } from "../../src/pricing/validation.ts";
import type { PriceDataProvider } from "../../src/pricing/schema.ts";
import type { PricingReplaySource } from "../../src/catalog/pricing-compilation.ts";
import { durationCoverage } from "../../src/catalog/pricing-audit.ts";
import { rateLocator } from "../../src/catalog/pricing-adapter.ts";
import { rationalFromDecimal, divideRationals } from "../../src/catalog/pricing-rational.ts";
import { stableCompactJson } from "../../src/catalog/io.ts";
import { azureRetailSourceId } from "../../src/catalog/azure-retail-publication.ts";

function* publishedRates(partition: PriceDataProvider, source: string) {
  for (const book of partition.books) {
    if (book.scope.kind !== "models") continue;
    for (const term of book.offers.flatMap((offer) => offer.terms)) {
      if (term.kind !== "rate") continue;
      for (const variant of term.variants) {
        for (const evidence of variant.evidence) {
          if (evidence.source_ref === source)
            yield {
              owners: book.scope.model_refs,
              bookKey: book.book_key,
              variant,
              locator: evidence.locator,
            };
        }
      }
    }
  }
}

// Match each obligation to one deployed rate. A provider-level "fresh" flag or
// the same native meter under a different owner cannot settle this incident.
export function publishedRetailScopes(lookup: unknown, keys: readonly string[]) {
  const partition = validatePriceData(lookup).providers.find(
    (p) => p.snapshot.provider_id === "azure",
  );
  if (!partition || partition.snapshot.publication !== "fresh" || !keys.length) return false;
  const pending = new Map<string, { uid: string; region: string }>();
  for (const key of keys) {
    const [uid, meter, region] = z
      .tuple([z.string(), z.string(), z.string()])
      .parse(JSON.parse(key));
    if (!uid.startsWith("azure/") || !meter || !region || pending.has(meter)) return false;
    pending.set(meter, { uid, region });
  }

  for (const { owners, variant, locator } of publishedRates(partition, azureRetailSourceId)) {
    if (locator.kind !== "meter") continue;
    const scope = pending.get(locator.value);
    if (!scope || !owners.includes(scope.uid)) continue;
    const app = partition.applicabilities[variant.applicability_id];
    if (
      app?.any_of.some((clause) =>
        clause.all_of.some(
          (c) =>
            c.kind === "categorical" &&
            c.dimension.value === "region" &&
            c.values.some((v) => v.value === scope.region),
        ),
      )
    )
      pending.delete(locator.value);
  }
  return pending.size === 0;
}

export function publishedDurations(
  lookup: unknown,
  source: PricingReplaySource,
  expected: readonly string[],
) {
  const partition = validatePriceData(lookup).providers.find(
    (p) =>
      p.snapshot.publication === "fresh" &&
      p.sources.some((s) => s.id === source.source_id && s.content_hash === source.content_hash),
  );
  if (!partition || !expected.length) return false;
  const locators = new Set<string>();
  for (const { owners, bookKey, variant, locator } of publishedRates(partition, source.source_id)) {
    const { per, denomination, value } = variant.price;
    const [factor] = per.factors;
    if (
      per.factors.length !== 1 ||
      factor?.unit.namespace !== "kmodels" ||
      factor.unit.value !== "second" ||
      factor.power !== 1 ||
      denomination.kind !== "fiat"
    )
      continue;
    const ids = bookKey.startsWith("base-model:") ? [bookKey.slice("base-model:".length)] : owners;
    for (const uid of ids)
      locators.add(stableCompactJson([uid, locator, denomination.currency, value]));
  }
  const hits = durationCoverage(
    source.models.map((m) => ({
      uid: m.uid,
      raw_price_facts: [],
      price_facts: m.price_facts.filter((f) => {
        if (f.unit !== "second" && f.unit !== "minute" && f.unit !== "hour") return false;
        const seconds = { second: "1", minute: "60", hour: "3600" }[f.unit];
        const price = divideRationals(rationalFromDecimal(f.price), rationalFromDecimal(seconds));
        return locators.has(stableCompactJson([m.uid, rateLocator(m.uid, f), f.currency, price]));
      }),
    })),
  );
  const matched = new Set(hits.normalized);
  return expected.every((k) => matched.has(k));
}
