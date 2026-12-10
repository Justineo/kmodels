import { manifests, type SourceManifest } from "../src/catalog/manifests.ts";

export type CatalogReview = `catalog_${string}`;
function catalogKey(id: string): CatalogReview {
  return `catalog_${id}`;
}
const registered = new Map(
  manifests.map(({ provider, sources }) => {
    const source: SourceManifest | undefined = sources.find(
      (s: SourceManifest) =>
        s.role === "catalog" &&
        s.access === "public" &&
        !s.auth &&
        !s.headers?.some((h) => h.name.toLowerCase() !== "accept-language"),
    );
    if (!source) throw Error("No public discovery source for " + provider.id);
    return [
      catalogKey(provider.id),
      { provider: provider.id, source: source.id, guide: source.url },
    ];
  }),
);
export const catalogKinds = [...registered.keys()];
export function isCatalogReview(kind: string): kind is CatalogReview {
  return catalogKinds.some((key) => key === kind);
}
export function catalogCase(key: CatalogReview) {
  const entry = registered.get(key);
  if (!entry) throw Error("Unknown catalog review: " + key);
  return entry;
}
