import { createHash } from "node:crypto";
import { setTimeout as wait } from "node:timers/promises";
import type { AssetPackManifest } from "../src/catalog/asset-pack.ts";
import { readPricingExport } from "../src/catalog/pricing-download.ts";
import { pagedPricingFiles } from "../src/catalog/pricing-pages.ts";
import { readPublishedAssetProfile } from "../src/catalog/published-assets.ts";

const site = "https://kmodels.void.app";
type Read = (path: string) => Promise<Response>;

export function pricingDownloads(manifest: AssetPackManifest) {
  function download(kind: keyof typeof pagedPricingFiles) {
    const path = pagedPricingFiles[kind];
    const entry = manifest.assets.find(({ file_name }) => file_name === path);
    if (!entry) throw new Error(`Missing export ${path}`);
    const { source_length, source_sha256 } = entry;
    return { kind, pair_id: manifest.pair_id, source_length, source_sha256 };
  }
  return [download("audit"), download("lookup")] as const;
}

type Download = ReturnType<typeof pricingDownloads>[number];

export function readPinnedExport(download: Download, read: Read) {
  return readPricingExport(download.kind, read, download, createHash("sha256"));
}

export async function verifyPages(download: Download, read: Read) {
  let length = 0;
  for await (const bytes of readPinnedExport(download, read)) length += bytes.byteLength;
  if (length !== download.source_length) throw new Error(`Incomplete ${download.kind} export`);
  return length;
}

async function verifyPublic(download: Download) {
  const { kind } = download;
  for (let attempt = 1; ; attempt++) {
    const controller = new AbortController();
    const timer = setTimeout(() => controller.abort(), 90_000);
    try {
      const bytes = await verifyPages(download, (path) =>
        fetch(site + path, { signal: controller.signal, redirect: "error" }),
      );
      console.log(`Verified ${kind} pages, bytes=${bytes}`);
      return;
    } catch (cause) {
      if (attempt === 2)
        throw new Error(`Public pricing verification failed for ${kind}`, { cause });
      console.warn(`Retrying ${kind} after deployment propagation`, cause);
    } finally {
      clearTimeout(timer);
      controller.abort();
    }
    await wait(5_000);
  }
}

if (process.argv[1] === import.meta.filename) {
  const { manifest } = await readPublishedAssetProfile("exports");
  for (const download of pricingDownloads(manifest)) await verifyPublic(download);
}
