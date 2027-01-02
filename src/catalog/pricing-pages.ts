import { createHash } from "node:crypto";
import { Readable } from "node:stream";
import { promisify } from "node:util";
import { createGunzip, gzip as compress } from "node:zlib";
import { compressedAsset, normalizeGzipHeader, type AssetPackEntry } from "./asset-pack.ts";
import { sha256 } from "./io.ts";
import { pricingLimits } from "./pricing-constants.ts";
import {
  PRICING_MANIFEST_BYTES,
  PRICING_MANIFEST_PATH,
  PRICING_PAGE_BYTES,
  pricingExportIdentity,
  pricingPagePath,
  type PricingExportKind,
} from "./pricing-download.ts";
import type { PublishedAssetProfile } from "./published-assets.ts";

const gzip = promisify(compress);
type Emit = (path: string, bytes: Uint8Array) => Promise<void>;

// These are private pack entries. Only their verified pages are served over HTTP.
export const pagedPricingFiles = {
  audit: "pricing/index.json",
  lookup: "pricing/lookup/index.json",
} as const;

export function isPagedPricingFile(fileName: string) {
  return fileName === pagedPricingFiles.audit || fileName === pagedPricingFiles.lookup;
}

async function* pageBytes(pack: Uint8Array, entry: AssetPackEntry) {
  if (entry.source_length < 1 || entry.source_length > pricingLimits.pricingInputBytes)
    throw new Error(`Invalid pricing download length for ${entry.file_name}`);
  const source = Readable.from([compressedAsset(pack, entry)]).pipe(createGunzip());
  const hash = createHash("sha256");
  let remaining = entry.source_length;
  let page = Buffer.allocUnsafe(Math.min(remaining, PRICING_PAGE_BYTES));
  let used = 0;
  for await (const chunk of source) {
    if (!(chunk instanceof Uint8Array) || chunk.byteLength > remaining)
      throw new Error(`Unexpected pricing download bytes for ${entry.file_name}`);
    hash.update(chunk);
    let offset = 0;
    while (offset < chunk.byteLength) {
      const count = Math.min(page.length - used, chunk.byteLength - offset);
      page.set(chunk.subarray(offset, offset + count), used);
      offset += count;
      used += count;
      remaining -= count;
      if (used === page.length) {
        yield page;
        page = Buffer.allocUnsafe(Math.min(remaining, PRICING_PAGE_BYTES));
        used = 0;
      }
    }
  }
  if (remaining !== 0 || hash.digest("hex") !== entry.source_sha256)
    throw new Error(`Pricing download source mismatch for ${entry.file_name}`);
}

/** Generate directly from the verified export pack, including snapshots predating this format. */
export async function generatePricingPages(published: PublishedAssetProfile, emit: Emit) {
  const {
    manifest: { assets, pair_id },
    pack,
  } = published;
  const written = new Set<string>();
  async function descriptor(kind: PricingExportKind, entry: AssetPackEntry) {
    const pages: string[] = [];
    // Bound temporary input to four pages while keeping the libuv compression pool busy.
    const pending: Buffer[] = [];
    async function flush() {
      const batch = await Promise.all(pending.map((bytes) => gzip(bytes)));
      pending.length = 0;
      for (const compressed of batch) {
        normalizeGzipHeader(compressed);
        const id = sha256(compressed);
        pages.push(id);
        if (written.has(id)) continue;
        await emit(pricingPagePath(id), compressed);
        written.add(id);
      }
    }
    for await (const bytes of pageBytes(pack, entry)) {
      pending.push(bytes);
      if (pending.length === 4) await flush();
    }
    await flush();
    const result = {
      source_length: entry.source_length,
      source_sha256: entry.source_sha256,
      pages,
    };
    return { ...result, id: sha256(pricingExportIdentity(pair_id, kind, result)) };
  }

  const audit = assets.find(({ file_name }) => file_name === pagedPricingFiles.audit);
  const lookup = assets.find(({ file_name }) => file_name === pagedPricingFiles.lookup);
  if (!audit) throw new Error("Pricing export is missing");
  const exports = {
    audit: await descriptor("audit", audit),
    ...(lookup ? { lookup: await descriptor("lookup", lookup) } : {}),
  };
  const root = Buffer.from(JSON.stringify({ schema_version: 1, pair_id, exports }));
  if (root.length > PRICING_MANIFEST_BYTES)
    throw new Error("Pricing download manifest exceeds its byte limit");
  await emit(PRICING_MANIFEST_PATH, root);
}
