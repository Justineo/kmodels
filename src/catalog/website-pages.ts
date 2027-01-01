import { mapConcurrent } from "./concurrency.ts";
import { boundedBytes, digest, isDigest } from "./download-bytes.ts";
import { pricingLimits } from "./pricing-constants.ts";

export interface WebsitePageManifest {
  transport: "utf8-pages-v1";
  bytes: number;
  sha256: string;
  pages: string[];
}

export function websitePagePath(digest: string): string {
  return `ui/pages/${digest}.txt`;
}

const decoder = new TextDecoder("utf-8", { fatal: true, ignoreBOM: true });
const concurrency = 4;

// A branch only contains hashes of leaves. A UTF-8 cut moves back at most three bytes,
// so even the largest allowed input has a bounded fan-out and a small, flat manifest.
export async function readWebsiteChunk(
  source: Uint8Array,
  read: (path: string) => Promise<Uint8Array>,
  maxBytes: number,
): Promise<unknown> {
  if (source.byteLength > maxBytes) throw new Error("Website chunk exceeds the size limit");
  const value: unknown = JSON.parse(decoder.decode(source));
  if (typeof value !== "object" || value === null || !("transport" in value)) return value;
  if (
    value.transport !== "utf8-pages-v1" ||
    Object.keys(value).length !== 4 ||
    !("bytes" in value) ||
    typeof value.bytes !== "number" ||
    !Number.isSafeInteger(value.bytes) ||
    value.bytes <= maxBytes ||
    value.bytes > pricingLimits.coreInputBytes ||
    !("sha256" in value) ||
    !isDigest(value.sha256) ||
    !("pages" in value) ||
    !Array.isArray(value.pages) ||
    value.pages.length < Math.ceil(value.bytes / maxBytes) ||
    value.pages.length > Math.ceil(value.bytes / (maxBytes - 3)) ||
    !value.pages.every(isDigest)
  )
    throw new Error("Invalid website page manifest");
  const { bytes, pages, sha256 } = value;
  const parts = new Map(
    await mapConcurrent([...new Set(pages)], concurrency, async (id) => {
      const part = await read(`/${websitePagePath(id)}`);
      if (
        part.byteLength === 0 ||
        part.byteLength > maxBytes ||
        (await digest(new Uint8Array(part))) !== id
      )
        throw new Error("Invalid website page");
      return [id, part] as const;
    }),
  );
  const joined = new Uint8Array(bytes);
  let offset = 0;
  for (const [index, id] of pages.entries()) {
    const part = parts.get(id);
    if (!part || (index < pages.length - 1 && part.byteLength < maxBytes - 3))
      throw new Error("Invalid website page");
    if (offset + part.byteLength > bytes)
      throw new Error("Website pages do not match the declared length");
    joined.set(part, offset);
    offset += part.byteLength;
  }
  if (offset !== bytes) throw new Error("Website pages do not match the declared length");
  if ((await digest(joined)) !== sha256) throw new Error("Website pages do not match the digest");
  return JSON.parse(decoder.decode(joined));
}

// Preloading many visible rows must not multiply the per-manifest page concurrency.
const waiting: (() => void)[] = [];
let active = 0;
export async function fetchWebsiteBytes(
  url: string,
  maxBytes: number,
  init?: Pick<RequestInit, "cache">,
): Promise<Uint8Array> {
  if (active >= concurrency) await new Promise<void>((resolve) => waiting.push(resolve));
  else active++;
  try {
    // Start the deadline on admission. Stalled preloads must eventually release
    // their slots, including when the server only sent headers.
    const response = await fetch(url, { ...init, signal: AbortSignal.timeout(30_000) });
    if (response.status !== 200 || !response.body) {
      await response.body?.cancel();
      throw new Error(`Website asset request failed with ${response.status}`);
    }
    return await boundedBytes(response.body, maxBytes, "Website asset exceeds the size limit");
  } finally {
    const next = waiting.shift();
    if (next) next();
    else active--;
  }
}
