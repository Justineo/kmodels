import { createHash } from "node:crypto";
import { createWriteStream } from "node:fs";
import { mkdir, readFile, rename, rm } from "node:fs/promises";
import { dirname, join } from "node:path";
import { Readable, Transform } from "node:stream";
import { pipeline } from "node:stream/promises";
import { createGunzip } from "node:zlib";
import {
  compressedAsset,
  decodeAssetPack,
  type AssetPackEntry,
  type AssetPackManifest,
} from "./asset-pack.ts";
import { mapConcurrent } from "./concurrency.ts";
import { catalogPairId } from "./pair-identity.ts";
import { inferencePricingPath } from "./inference-pricing.ts";
import { defaultProjectionPaths, type ProjectionPaths } from "./projection-paths.ts";
import { generatePricingPages, isPagedPricingFile, pagedPricingFiles } from "./pricing-pages.ts";
import { atomicWrite } from "./io.ts";

export interface PublishedAssetProfile {
  manifest: AssetPackManifest;
  pack: Uint8Array;
}

export interface PublishedAssets {
  ui: PublishedAssetProfile;
  exports: PublishedAssetProfile;
}

export async function readPublishedAssetProfile(
  profile: "ui" | "exports",
  paths: ProjectionPaths = defaultProjectionPaths,
): Promise<PublishedAssetProfile> {
  const manifestPath = profile === "ui" ? paths.uiManifest : paths.exportManifest;
  const packPath = profile === "ui" ? paths.uiPack : paths.exportPack;
  const [manifestBytes, pack] = await Promise.all([readFile(manifestPath), readFile(packPath)]);
  const { manifest } = decodeAssetPack(profile, manifestBytes, pack);
  if (profile === "exports") validateExportIdentity(manifest);
  return { manifest, pack };
}

export async function readPublishedAssets(
  paths: ProjectionPaths = defaultProjectionPaths,
): Promise<PublishedAssets> {
  const [ui, exports] = await Promise.all([
    readPublishedAssetProfile("ui", paths),
    readPublishedAssetProfile("exports", paths),
  ]);
  if (ui.manifest.pair_id !== exports.manifest.pair_id)
    throw new Error("UI and export assets do not belong to the same accepted pair");
  return { ui, exports };
}

export function readCompressedProfileAsset(
  published: PublishedAssetProfile,
  path: string,
): Uint8Array | undefined {
  const entry = published.manifest.assets.find(({ file_name }) => `/${file_name}` === path);
  return entry === undefined ? undefined : compressedAsset(published.pack, entry);
}

export async function materializePublishedAssets(
  published: PublishedAssets,
  outputDirectory: string,
): Promise<void> {
  const tasks = [published.ui, published.exports].flatMap((source) =>
    source.manifest.assets
      .filter((entry) => !isPagedPricingFile(entry.file_name))
      .map((entry) => ({ pack: source.pack, entry })),
  );
  const directories = new Set(
    tasks.map(({ entry }) => dirname(join(outputDirectory, entry.file_name))),
  );
  await Promise.all([...directories].map((directory) => mkdir(directory, { recursive: true })));
  await mapConcurrent(tasks, 4, ({ pack, entry }) =>
    materializeEntry(pack, entry, outputDirectory),
  );
  await generatePricingPages(published.exports, (path, bytes) =>
    atomicWrite(join(outputDirectory, path), bytes),
  );
}

function requiredEntry(manifest: AssetPackManifest, fileName: string): AssetPackEntry {
  const entry = manifest.assets.find(({ file_name }) => file_name === fileName);
  if (entry === undefined) throw new Error(`Published assets are missing ${fileName}`);
  return entry;
}

function validateExportIdentity(manifest: AssetPackManifest): void {
  if (manifest.data_version !== manifest.pair_id)
    throw new Error("Export assets have an invalid data version");
  const catalog = requiredEntry(manifest, "catalog/index.json");
  const pricing = requiredEntry(manifest, pagedPricingFiles.audit);
  const inference = manifest.assets.find(({ file_name }) => file_name === inferencePricingPath);
  const pairId = catalogPairId({
    catalog_asset_sha256: catalog.source_sha256,
    pricing_asset_sha256: pricing.source_sha256,
    ...(inference === undefined ? {} : { inference_asset_sha256: inference.source_sha256 }),
  });
  if (pairId !== manifest.pair_id)
    throw new Error("Export assets do not match their accepted-pair identity");
}

async function materializeEntry(
  pack: Uint8Array,
  entry: AssetPackEntry,
  outputDirectory: string,
): Promise<void> {
  const outputPath = join(outputDirectory, entry.file_name);
  const temporaryPath = `${outputPath}.${process.pid}.tmp`;
  const hash = createHash("sha256");
  let sourceLength = 0;
  const verifySource = new Transform({
    transform(chunk: Buffer, _encoding, callback) {
      hash.update(chunk);
      sourceLength += chunk.byteLength;
      callback(undefined, chunk);
    },
  });
  try {
    await pipeline(
      Readable.from([compressedAsset(pack, entry)]),
      createGunzip(),
      verifySource,
      createWriteStream(temporaryPath),
    );
    if (sourceLength !== entry.source_length)
      throw new Error(`${entry.file_name} does not match its decoded length`);
    if (hash.digest("hex") !== entry.source_sha256)
      throw new Error(`${entry.file_name} does not match its decoded hash`);
    await rename(temporaryPath, outputPath);
  } catch (error) {
    await rm(temporaryPath, { force: true });
    throw error;
  }
}
