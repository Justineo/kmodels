import { mkdir, writeFile } from "node:fs/promises";
import { join } from "node:path";
import { gzipSync } from "node:zlib";
import { maxReplayInputBytes } from "./acquisition-budget.ts";
import { receiptBody } from "./repair-receipt.ts";
import type { SourceManifest } from "./manifests.ts";
import type { PricingReplaySource } from "./pricing-compilation.ts";
import type { ProviderModel } from "./schema.ts";
import { sha256 } from "./io.ts";
import type { publicRegionalInventorySchema } from "./mistral-regional-pricing.ts";
import type { z } from "zod";

export interface ReplayCaptureContext {
  catalog_models?: readonly ProviderModel[];
  previous_catalog_models?: readonly ProviderModel[];
  previous_retail_meters?: readonly string[];
  previous_retail?: PricingReplaySource;
  inventory_models?: z.infer<typeof publicRegionalInventorySchema>;
}

let capturedBytes = 0;
async function writeReceipt(path: string, contents: Buffer) {
  await writeFile(path, contents, { flag: "wx" }).catch((error: unknown) => {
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
  const receipt = {
    source_id: id,
    scope,
    source_url: url,
    observed_at: observedAt,
    source_hash: hash,
    ...(extractorVersion === undefined ? {} : { extractor_version: extractorVersion }),
  };
  const complete =
    bytes <= maxReplayInputBytes
      ? gzipSync(JSON.stringify({ ...receipt, ...receiptBody(body) }))
      : undefined;
  const included = complete !== undefined && capturedBytes + complete.length <= 256 * 1024 * 1024;
  const archive = included
    ? complete
    : gzipSync(
        JSON.stringify({
          ...receipt,
          bytes,
          omitted: complete
            ? "Repair shard archive budget exhausted"
            : "Public response exceeds replay input limit",
        }),
      );
  if (included) capturedBytes += archive.length;
  await mkdir(directory, { recursive: true });
  await writeReceipt(join(directory, `${id}-${hash}.json.gz`), archive);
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
        replayContext.previous_retail !== undefined ||
        (replayContext.previous_retail_meters?.length ?? 0) > 0 ||
        replayContext.inventory_models !== undefined);
  if (hasContext) {
    const contextJson = JSON.stringify(replayContext);
    const contextBytes = Buffer.byteLength(contextJson);
    if (contextBytes > maxReplayInputBytes) return;
    const archived = gzipSync(contextJson);
    if (capturedBytes + archived.length > 256 * 1024 * 1024) return;
    capturedBytes += archived.length;
    await writeReceipt(join(directory, `${source.id}-${hash}.context.json.gz`), archived);
  }
  return hash;
}
