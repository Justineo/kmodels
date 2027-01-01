import type { AssetSource } from "./asset-pack.ts";
import { sha256 } from "./io.ts";
import { websitePagePath, type WebsitePageManifest } from "./website-pages.ts";
import { pricingLimits } from "./pricing-constants.ts";

export function packageWebsiteChunks(
  assets: AssetSource[],
  limit: number | ((fileName: string) => number),
): AssetSource[] {
  const pages = new Map<string, AssetSource>();
  const roots = assets.map((asset) => {
    const maxBytes = typeof limit === "number" ? limit : limit(asset.fileName);
    if (!Number.isSafeInteger(maxBytes) || maxBytes < 4)
      throw new Error("Invalid website page size");
    const bytes = Buffer.byteLength(asset.source);
    if (bytes <= maxBytes) return asset;
    if (bytes > pricingLimits.coreInputBytes)
      throw new Error(`${asset.fileName} exceeds the decoded UI input budget`);
    const data = Buffer.from(asset.source);
    const manifest: WebsitePageManifest = {
      transport: "utf8-pages-v1",
      bytes,
      sha256: sha256(data),
      pages: [],
    };
    for (let start = 0; start < bytes;) {
      let end = Math.min(start + maxBytes, bytes);
      while (end < bytes && (data.readUInt8(end) & 0xc0) === 0x80) end--;
      const part = data.subarray(start, end);
      const id = sha256(part);
      manifest.pages.push(id);
      if (!pages.has(id)) pages.set(id, { fileName: websitePagePath(id), source: part.toString() });
      start = end;
    }
    const source = JSON.stringify(manifest);
    if (Buffer.byteLength(source) > maxBytes)
      throw new Error(`${asset.fileName} page manifest exceeds the size limit`);
    return { fileName: asset.fileName, source };
  });
  return [...roots, ...pages.values()];
}
