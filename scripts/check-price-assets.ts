import assert from "node:assert/strict";
import { createReadStream } from "node:fs";
import { isDeepStrictEqual } from "node:util";
import { readFile } from "node:fs/promises";
import { join } from "node:path";
import { priceDataCoverage } from "../src/catalog/pricing-coverage.ts";
import { inferenceGaps } from "../src/catalog/pricing-review.ts";
import { prepareInferencePriceLookup } from "../src/pricing/inference.ts";
import { inferencePriceMappingSchema } from "../src/pricing/inference-schema.ts";
import { indexValidatedPriceData } from "../src/pricing/snapshot.ts";
import { validatePriceData } from "../src/pricing/validation.ts";
import { pricingDownloads, verifyBody, verifyPages } from "./verify-pricing-delivery.ts";
import { readPublishedAssetProfile } from "../src/catalog/published-assets.ts";

const directory = join(import.meta.dirname, "../dist/pricing/lookup");
const { manifest } = await readPublishedAssetProfile("exports");
for (const download of pricingDownloads(manifest)) {
  const { entry } = download;
  await verifyBody(entry, createReadStream(join(directory, "../..", entry.file_name)), "identity");
  await verifyPages(
    download,
    async (path) => new Response(await readFile(join(directory, "../..", path))),
  );
}

async function readJson(file: string): Promise<unknown> {
  return JSON.parse(await readFile(join(directory, file), "utf8"));
}

const index = validatePriceData(await readJson("index.json"));
assert(
  isDeepStrictEqual(await readJson("coverage.json"), priceDataCoverage(index)),
  "Built price coverage does not match the validated index",
);
const inference = await readJson("../inference.json").catch((error: unknown) => {
  if (error instanceof Error && "code" in error && error.code === "ENOENT") return undefined;
  throw error;
});
for (const provider of index.providers) {
  const providerId = provider.snapshot.provider_id;
  const partition = await readJson(`providers/${providerId}.json`);
  assert(
    isDeepStrictEqual(partition, { ...index, providers: [provider] }),
    `Built price partition does not match the validated index: ${providerId}`,
  );
}
// Partition equality and global rule validation share the same validated price data.
if (inference !== undefined) {
  const { lookup } = prepareInferencePriceLookup(indexValidatedPriceData(index), inference);
  if (process.argv.includes("--list-inference-gaps")) {
    const { rules } = inferencePriceMappingSchema.parse(inference);
    for (const gap of inferenceGaps(lookup, rules)) console.log(JSON.stringify(gap));
  }
}
console.log(
  `Verified built price index, coverage, ${index.providers.length} partitions and inference references.`,
);
