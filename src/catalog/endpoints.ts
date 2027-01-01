import type { AssetSource } from "./asset-pack.ts";
import { stableCompactJson, stableJson } from "./io.ts";
import { legacyCatalog } from "./legacy-catalog.ts";
import { catalogIdentifiers, catalogIds, catalogModels, catalogSummary } from "./publication.ts";
import { catalogProvidersSchema } from "./publication-schema.ts";
import type { PricingCatalog } from "./pricing-schema.ts";
import type { Catalog, CatalogEnvelope } from "./schema.ts";
import { websitePublication, type WebsitePublication } from "./website-data.ts";
import {
  WEBSITE_CORE_CHUNK_MAX_BYTES,
  WEBSITE_DETAIL_CHUNK_MAX_BYTES,
  websiteCoreAssets,
} from "./website-core.ts";
import { packageWebsiteChunks } from "./website-chunk-writer.ts";

function catalogEnvelope(catalog: Catalog): CatalogEnvelope {
  const metadata = {
    catalog_version: catalog.catalog_version,
    generated_at: catalog.generated_at,
  };
  return {
    ...metadata,
    data: {
      providers: catalog.providers,
      models: catalog.models,
      sources: catalog.sources,
      coverage: catalog.coverage,
    },
    warnings: catalog.warnings,
  };
}

export function catalogJson(catalog: Catalog): string {
  return stableJson(catalogEnvelope(legacyCatalog(catalog)));
}

export function catalogExportAssets(
  catalog: Catalog,
  catalogAssetSource = catalogJson(catalog),
): AssetSource[] {
  const models = catalogModels(catalog);
  const providerEntries = Object.entries(models.providers);
  const metadata = {
    catalog_version: catalog.catalog_version,
    generated_at: catalog.generated_at,
  };
  const providers = catalogProvidersSchema.parse({
    schema_version: 1,
    profile: "providers",
    ...metadata,
    providers: Object.fromEntries(
      providerEntries.map(([id, { models: _models, ...provider }]) => [id, provider]),
    ),
  });
  return [
    {
      fileName: "catalog/index.json",
      source: catalogAssetSource,
    },
    {
      fileName: "catalog/ids.json",
      source: stableCompactJson(catalogIds(catalog)),
    },
    {
      fileName: "catalog/identifiers.json",
      source: stableCompactJson(catalogIdentifiers(catalog)),
    },
    {
      fileName: "catalog/models.json",
      source: stableCompactJson(models),
    },
    {
      fileName: "catalog/summary.json",
      source: stableCompactJson(catalogSummary(catalog)),
    },
    {
      fileName: "providers/index.json",
      source: stableCompactJson(providers),
    },
    ...providerEntries.flatMap(([providerId, { models: providerModels, ...provider }]) => [
      {
        fileName: `providers/${providerId}/index.json`,
        source: stableCompactJson({
          schema_version: 1,
          profile: "provider",
          ...metadata,
          provider_id: providerId,
          provider,
        }),
      },
      {
        fileName: `providers/${providerId}/models/index.json`,
        source: stableCompactJson({
          schema_version: 1,
          profile: "provider-models",
          ...metadata,
          provider_id: providerId,
          models: providerModels,
        }),
      },
    ]),
  ];
}

export function websiteAssets(
  catalog: Catalog,
  pricing: PricingCatalog,
  dataVersion: string,
  inferencePrices?: Parameters<typeof websitePublication>[3],
): AssetSource[] {
  return websitePublicationAssets(
    websitePublication(catalog, pricing, dataVersion, inferencePrices),
  );
}

export function websitePublicationAssets(website: WebsitePublication): AssetSource[] {
  return packageWebsiteChunks(
    [
      ...websiteCoreAssets(website.catalog, website.pricing),
      ...website.details.map((detail) => ({
        fileName: `ui/details/${detail.provider_id}/${detail.chunk}.json`,
        source: JSON.stringify(detail),
      })),
      ...website.offers.map((offers) => ({
        fileName: `ui/offers/${offers.provider_id}/${offers.chunk}.json`,
        source: JSON.stringify(offers),
      })),
      ...website.providerPricing.map((detail) => ({
        fileName: `ui/providers/${detail.provider_id}/pricing/${detail.chunk}.json`,
        source: JSON.stringify(detail),
      })),
    ],
    (fileName) =>
      fileName.startsWith("ui/catalog/")
        ? WEBSITE_CORE_CHUNK_MAX_BYTES
        : WEBSITE_DETAIL_CHUNK_MAX_BYTES,
  );
}
