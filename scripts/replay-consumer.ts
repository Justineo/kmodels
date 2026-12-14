import type { ProviderResult } from "../src/catalog/collection-result.ts";
import { catalogExportAssets } from "../src/catalog/endpoints.ts";
import { compileInferencePriceMapping } from "../src/catalog/inference-pricing-compilation.ts";
import { priceDataExport } from "../src/catalog/pricing-lookup-export.ts";
import { composeCatalogPair, coreCatalogVersion } from "../src/catalog/pricing-pair-transition.ts";
import { prepareCatalogPair } from "../src/catalog/pricing-publication.ts";
import { emptyPricingCatalog } from "../src/catalog/pricing-schema.ts";
import { createInferencePriceLookup } from "../src/pricing/inference.ts";
import { modelConsumer, checkPrices } from "./audit-publication.ts";
import { auditKind, auditCase, priceAudit } from "./publication-audits.ts";
import { pairedPricing } from "./independent-evidence.ts";

export function checkAssembledConsumer(
  result: ProviderResult,
  at: string,
  input: { kind: string; guide: string; rules?: string[] | undefined },
) {
  const kind = auditKind.parse(input.kind);
  if (auditCase(kind).provider !== result.provider.id)
    throw Error("Consumer check belongs to another provider");
  const core = {
    catalog_version: coreCatalogVersion([result.provider]),
    generated_at: at,
    providers: [result.provider],
    models: result.models,
    sources: result.sources,
    coverage: [result.coverage],
    warnings: result.warnings,
  };
  function check() {
    if (!priceAudit(kind)) {
      const assets = catalogExportAssets(core);
      const asset = (name: string) =>
        JSON.parse(
          assets.find((a) => a.fileName === "providers/" + result.provider.id + "/" + name)
            ?.source ?? "null",
        );
      return modelConsumer(
        kind,
        input.guide,
        asset("models/index.json"),
        asset("index.json"),
        at,
        core.catalog_version,
        input.rules,
        input.rules?.includes(pairedPricing) ? replayLookup() : undefined,
      );
    }
    return checkPrices(kind, replayLookup(), input.guide);
  }
  function replayLookup() {
    if (!result.pricing) throw Error("Missing fresh provider pricing for consumer replay");
    const composed = composeCatalogPair(undefined, core, emptyPricingCatalog(), [
      { kind: "fresh", partition: result.pricing },
    ]);
    const pair = compileInferencePriceMapping(
      prepareCatalogPair(composed.catalog, composed.pricing),
      result.inferencePriceSources ?? [],
    );
    return createInferencePriceLookup(
      priceDataExport(pair.catalog, pair.pricing),
      pair.inference?.mapping,
    );
  }
  const { checks, complete } = check();
  if (
    !complete ||
    !checks.length ||
    result.attempt.outcome !== "accepted" ||
    result.attempt.sources.some(
      (s) =>
        s.outcome === "parse_failed" ||
        s.outcome === "fetch_failed" ||
        s.dependency_failures?.length,
    )
  )
    throw Error("Incomplete consumer replay");
  return {
    kind,
    paths: checks.map((c) => c.path).sort(),
    failed: checks
      .filter((c) => !c.ok)
      .map((c) => c.path)
      .sort(),
  };
}
