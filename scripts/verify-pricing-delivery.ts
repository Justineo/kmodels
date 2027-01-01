import { createHash } from "node:crypto";
import { get } from "node:https";
import type { IncomingMessage } from "node:http";
import { Writable, type Readable } from "node:stream";
import { pipeline } from "node:stream/promises";
import { setTimeout as wait } from "node:timers/promises";
import { createGunzip } from "node:zlib";
import type { AssetPackEntry, AssetPackManifest } from "../src/catalog/asset-pack.ts";
import { readPricingExport, type PricingExportKind } from "../src/catalog/pricing-download.ts";
import { readPublishedAssetProfile } from "../src/catalog/published-assets.ts";

const site = "https://kmodels.void.app";
type Encoding = "identity" | "gzip";
type Read = (path: string) => Promise<Response>;

export async function verifyBody(entry: AssetPackEntry, source: Readable, encoding: Encoding) {
  const hash = createHash("sha256");
  let length = 0;
  const sink = new Writable({
    write(chunk: Buffer, _encoding, done) {
      length += chunk.byteLength;
      if (length > entry.source_length) return done(new Error("Oversized pricing download"));
      hash.update(chunk);
      done();
    },
  });
  // Require the trailer too. Some transparent fetch decoders accept a missing gzip footer.
  if (encoding === "gzip") await pipeline(source, createGunzip(), sink);
  else await pipeline(source, sink);
  if (length !== entry.source_length || hash.digest("hex") !== entry.source_sha256)
    throw new Error(`Incomplete or mismatched ${entry.file_name} (${length} bytes)`);
}

export function pricingDownloads(manifest: AssetPackManifest) {
  const files: [PricingExportKind, string][] = [
    ["audit", "pricing/index.json"],
    ["lookup", "pricing/lookup/index.json"],
  ];
  return files.map(([kind, path]) => {
    const entry = manifest.assets.find(({ file_name }) => file_name === path);
    if (!entry) throw new Error(`Missing export ${path}`);
    return { kind, entry, pair_id: manifest.pair_id };
  });
}

export async function verifyPages(
  { kind, entry, pair_id }: ReturnType<typeof pricingDownloads>[number],
  read: Read,
) {
  const pin = { pair_id, ...entry };
  let length = 0;
  for await (const bytes of readPricingExport(kind, read, pin, createHash("sha256")))
    length += bytes.byteLength;
  if (length !== entry.source_length) throw new Error(`Incomplete paged ${entry.file_name}`);
}

async function publicBody(entry: AssetPackEntry, encoding: Encoding, signal: AbortSignal) {
  const response = await new Promise<IncomingMessage>((resolve, reject) => {
    get(
      `${site}/${entry.file_name}`,
      {
        headers: { "accept-encoding": encoding },
        signal,
      },
      resolve,
    ).on("error", reject);
  });
  const actual = response.headers["content-encoding"] ?? "identity";
  if (response.statusCode !== 200 || (actual !== "identity" && actual !== encoding)) {
    response.destroy();
    throw new Error(`Unexpected response ${response.statusCode} (${actual})`);
  }
  await verifyBody(entry, response, actual);
  console.log(
    `Verified ${entry.file_name} requested=${encoding} received=${actual} bytes=${entry.source_length}`,
  );
}

async function verifyPublic(label: string, check: (signal: AbortSignal) => Promise<void>) {
  for (let attempt = 1; ; attempt++) {
    const controller = new AbortController();
    const timer = setTimeout(() => controller.abort(), 90_000);
    try {
      await check(controller.signal);
      return;
    } catch (cause) {
      if (attempt === 2)
        throw new Error(`Public pricing verification failed for ${label}`, { cause });
      console.warn(`Retrying ${label} after deployment propagation`, cause);
    } finally {
      clearTimeout(timer);
      controller.abort();
    }
    await wait(5_000);
  }
}

if (process.argv[1] === import.meta.filename) {
  const { manifest } = await readPublishedAssetProfile("exports");
  for (const download of pricingDownloads(manifest)) {
    const { entry, kind } = download;
    await verifyPublic(`${kind} pages`, (signal) =>
      verifyPages(download, (path) => fetch(site + path, { signal, redirect: "error" })),
    );
    for (const encoding of ["gzip", "identity"] as const)
      await verifyPublic(`${kind} ${encoding}`, (signal) => publicBody(entry, encoding, signal));
  }
}
