import { mapConcurrent } from "./concurrency.ts";
import { boundedBytes, digest, isDigest } from "./download-bytes.ts";
import { pricingLimits } from "./pricing-constants.ts";

// Fixed decoded intervals give a bounded manifest (104 pages per 416 MiB export).
export const PRICING_PAGE_BYTES = 4 * 1024 * 1024;
export const PRICING_MANIFEST_PATH = "/pricing/manifest.json";
export const PRICING_MANIFEST_BYTES = 64 * 1024;
export type PricingExportKind = "audit" | "lookup";

export interface PricingExport {
  source_length: number;
  source_sha256: string;
  pages: string[];
}

export function pricingPagePath(sha256: string): string {
  // Some static servers assign Content-Encoding to .gz and transparently change
  // the bytes covered by the page digest. Keep compression inside the format.
  return `/pricing/pages/${sha256}.bin`;
}

// Bind the order to the accepted pair even for readers without incremental SHA-256.
export function pricingExportIdentity(
  pairId: string,
  kind: PricingExportKind,
  entry: PricingExport,
) {
  return JSON.stringify([pairId, kind, entry.source_length, entry.source_sha256, entry.pages]);
}

type Read = (path: string) => Promise<Response>;
type Expected = string | { pair_id: string; source_sha256: string; source_length: number };
interface IncrementalHash {
  update(bytes: Uint8Array): void;
  digest(encoding: "hex"): string;
}

function record(value: unknown): value is Record<string, unknown> {
  return typeof value === "object" && value !== null && !Array.isArray(value);
}

const oversizeMessage = "Pricing download exceeds its byte limit";

async function download(read: Read, path: string, limit: number) {
  const response = await read(path);
  if (response.status !== 200 || !response.body) {
    await response.body?.cancel();
    throw new Error(`Pricing download failed for ${path} (${response.status})`);
  }
  return boundedBytes(response.body, limit, oversizeMessage);
}

async function readDescriptor(kind: PricingExportKind, read: Read, expected?: Expected) {
  const expectedPairId = typeof expected === "string" ? expected : expected?.pair_id;
  const bytes = await download(read, PRICING_MANIFEST_PATH, PRICING_MANIFEST_BYTES);
  const value: unknown = JSON.parse(new TextDecoder("utf-8", { fatal: true }).decode(bytes));
  if (
    !record(value) ||
    value.schema_version !== 1 ||
    !isDigest(value.pair_id) ||
    (expectedPairId !== undefined && expectedPairId !== value.pair_id) ||
    !record(value.exports)
  )
    throw new Error("Invalid pricing download manifest or catalog pair");
  const item = value.exports[kind];
  if (
    !record(item) ||
    typeof item.source_length !== "number" ||
    !Number.isSafeInteger(item.source_length) ||
    item.source_length < 1 ||
    item.source_length > pricingLimits.pricingInputBytes ||
    !isDigest(item.source_sha256) ||
    !Array.isArray(item.pages) ||
    item.pages.length !== Math.ceil(item.source_length / PRICING_PAGE_BYTES) ||
    !item.pages.every(isDigest)
  )
    throw new Error(`Invalid pricing download descriptor for ${kind}`);
  const entry = {
    source_length: item.source_length,
    source_sha256: item.source_sha256,
    pages: item.pages,
  };
  if (
    typeof expected === "object" &&
    (entry.source_length !== expected.source_length ||
      entry.source_sha256 !== expected.source_sha256)
  )
    throw new Error("Pricing download does not match the expected export");
  const identity = pricingExportIdentity(value.pair_id, kind, entry);
  if ((await digest(new TextEncoder().encode(identity))) !== item.id)
    throw new Error("Pricing download descriptor digest mismatch");
  return entry;
}

/** Consume to EOF before committing output. Page boundaries can split a UTF-8 character. */
export async function* readPricingExport(
  kind: PricingExportKind,
  read: Read,
  expected?: Expected,
  hash?: IncrementalHash,
): AsyncGenerator<Uint8Array<ArrayBuffer>> {
  if (typeof expected === "object" && !hash)
    throw new Error("A pinned pricing source requires an incremental SHA-256 verifier");
  const entry = await readDescriptor(kind, read, expected);
  const concurrency = 4;
  for (let start = 0; start < entry.pages.length; start += concurrency) {
    const pages = entry.pages.slice(start, start + concurrency);
    const decoded = await mapConcurrent(pages, concurrency, async (id) => {
      const compressed = await download(read, pricingPagePath(id), PRICING_PAGE_BYTES + 65536);
      if ((await digest(compressed)) !== id) throw new Error("Pricing page digest mismatch");
      const body = new Blob([compressed]).stream().pipeThrough(new DecompressionStream("gzip"));
      return boundedBytes(body, PRICING_PAGE_BYTES, oversizeMessage);
    });
    for (const [index, bytes] of decoded.entries()) {
      const remaining = entry.source_length - (start + index) * PRICING_PAGE_BYTES;
      if (bytes.byteLength !== Math.min(PRICING_PAGE_BYTES, remaining))
        throw new Error("Pricing page length mismatch");
      hash?.update(bytes);
      yield bytes;
    }
  }
  if (hash && hash.digest("hex") !== entry.source_sha256)
    throw new Error("Pricing download source digest mismatch");
}
