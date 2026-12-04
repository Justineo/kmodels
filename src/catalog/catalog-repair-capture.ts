import { mkdir, writeFile } from "node:fs/promises";
import { join } from "node:path";
import { gzipSync } from "node:zlib";
import type { SourceManifest } from "./manifests.ts";
import type { ProviderModel } from "./schema.ts";
import { sha256 } from "./io.ts";
import type { publicRegionalInventorySchema } from "./mistral-regional-pricing.ts";
import type { z } from "zod";

export interface ReplayCaptureContext {
  catalog_models?: readonly ProviderModel[];
  previous_catalog_models?: readonly ProviderModel[];
  previous_retail_meters?: readonly string[];
  inventory_models?: z.infer<typeof publicRegionalInventorySchema>;
}

let capturedBytes = 0;
async function writeReceipt(path: string, contents: string) {
  await writeFile(path, gzipSync(contents), { flag: "wx" }).catch((error: unknown) => {
    if (!(error instanceof Error && "code" in error && error.code === "EEXIST")) throw error;
  });
}
async function captureRepairBody(
  id: string,
  url: string,
  body: string,
  observedAt: string,
  scope: "source" | "acquisition" | "provider",
  extractorVersion?: string,
) {
  const directory = process.env.KMODELS_REPAIR_CAPTURE_DIRECTORY;
  if (!directory) return;
  if (!/^[a-z0-9-]+$/.test(id)) throw new Error("Invalid evidence source ID");
  const bytes = Buffer.byteLength(body);
  const hash = sha256(body);
  const encodedBytes = Buffer.byteLength(JSON.stringify(body));
  const included =
    encodedBytes <= 32 * 1024 * 1024 && capturedBytes + encodedBytes <= 256 * 1024 * 1024;
  if (included) capturedBytes += encodedBytes;
  const receipt = {
    source_id: id,
    scope,
    source_url: url,
    observed_at: observedAt,
    source_hash: hash,
    ...(extractorVersion === undefined ? {} : { extractor_version: extractorVersion }),
    ...(included
      ? { body }
      : { omitted: "Public response exceeds repair capture byte budget", bytes }),
  };
  await mkdir(directory, { recursive: true });
  await writeReceipt(join(directory, `${id}-${hash}.json.gz`), JSON.stringify(receipt));
  return { directory, hash, included };
}

export async function captureRepairProvider(
  id: string,
  url: string,
  body: string,
  observedAt: string,
) {
  const capture = await captureRepairBody(id, url, body, observedAt, "provider");
  return capture?.included === true ? capture.hash : undefined;
}

/** Capture public bytes before parsing; authenticated bodies never enter repair artifacts. */
export async function captureRepairSource(
  source: SourceManifest,
  body: string,
  observedAt: string,
  replayContext?: readonly ProviderModel[] | ReplayCaptureContext,
  scope: "source" | "acquisition" = "source",
): Promise<string | undefined> {
  if (source.access !== "public" || source.auth) return;
  const capture = await captureRepairBody(
    source.id,
    source.url,
    body,
    observedAt,
    scope,
    source.extractorVersion,
  );
  if (capture?.included !== true) return;
  const { directory, hash } = capture;
  const isReplayArray = (
    value: readonly ProviderModel[] | ReplayCaptureContext,
  ): value is readonly ProviderModel[] => Array.isArray(value);
  const hasContext =
    replayContext !== undefined &&
    (isReplayArray(replayContext)
      ? replayContext.length > 0
      : (replayContext.catalog_models?.length ?? 0) > 0 ||
        (replayContext.previous_catalog_models?.length ?? 0) > 0 ||
        (replayContext.previous_retail_meters?.length ?? 0) > 0 ||
        replayContext.inventory_models !== undefined);
  if (hasContext) {
    const contextJson = JSON.stringify(replayContext);
    const contextBytes = Buffer.byteLength(contextJson);
    if (contextBytes <= 32 * 1024 * 1024 && capturedBytes + contextBytes <= 256 * 1024 * 1024) {
      capturedBytes += contextBytes;
      await writeReceipt(join(directory, `${source.id}-${hash}.context.json.gz`), contextJson);
    }
  }
  return hash;
}
