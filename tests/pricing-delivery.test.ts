import { readFile } from "node:fs/promises";
import { Readable } from "node:stream";
import { gzipSync } from "node:zlib";
import { expect, it } from "vite-plus/test";
import { pricingDownloads, verifyBody } from "../scripts/verify-pricing-delivery.ts";
import { createAssetPack } from "../src/catalog/asset-pack.ts";

it("opts the two legacy pricing streams out of shared static caching", async () => {
  const rules = await readFile(new URL("../public/_headers", import.meta.url), "utf8");
  for (const path of ["/pricing/index.json", "/pricing/lookup/index.json"])
    expect(rules.split("\n\n").map((rule) => rule.trim())).toContain(
      `${path}\n  Cache-Control: no-store\n  Vary: Accept-Encoding`,
    );
});

it("requires complete legacy streams including the gzip footer and accepted digest", async () => {
  const source = JSON.stringify({ name: "模型".repeat(1024) });
  const { manifest } = await createAssetPack(
    "exports",
    "1".repeat(64),
    "2".repeat(64),
    ["pricing/index.json", "pricing/lookup/index.json"].map((fileName) => ({ fileName, source })),
  );
  const compressed = gzipSync(source);
  for (const { entry } of pricingDownloads(manifest)) {
    const verify = (bytes: Uint8Array) => verifyBody(entry, Readable.from([bytes]), "gzip");
    await verifyBody(entry, Readable.from([Buffer.from(source)]), "identity");
    await verify(compressed);
    await expect(verify(compressed.subarray(0, -1))).rejects.toThrow();
    await expect(verify(gzipSync(source.slice(0, -1)))).rejects.toThrow("Incomplete");
    await expect(verify(gzipSync(source.replace("name", "rate")))).rejects.toThrow("mismatched");
    await expect(verify(gzipSync(source + " "))).rejects.toThrow("Oversized");
  }
});
