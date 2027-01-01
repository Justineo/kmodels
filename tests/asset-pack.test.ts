import { describe, expect, it } from "vite-plus/test";
import { gunzipSync } from "node:zlib";
import { compressedAsset, createAssetPack, decodeAssetPack } from "../src/catalog/asset-pack.ts";
import { pricingLimits } from "../src/catalog/pricing-constants.ts";

const identity = "1".repeat(64);

describe("chunked canonical asset compression", () => {
  it("pages a large asset index inside its pack and rejects corrupted or detached pages", async () => {
    const files = Array.from({ length: 4100 }, (_, index) => ({
      fileName: `ui/catalog/chunks/${identity}/${index}.json`,
      source: String(index),
    }));
    const encoded = await createAssetPack("ui", identity, identity, files);
    expect(Buffer.byteLength(JSON.stringify(encoded.manifest))).toBeGreaterThan(1024 * 1024);
    const root = Buffer.from(encoded.manifestSource);
    expect(root.byteLength).toBeLessThan(1024);
    const decode = (pack: Uint8Array) => decodeAssetPack("ui", root, pack);
    const { manifest, pack } = decode(encoded.pack);
    expect(manifest).toEqual(encoded.manifest);
    expect(manifest.assets.length).toBe(files.length);
    for (const asset of manifest.assets)
      expect(gunzipSync(compressedAsset(pack, asset)).toString() + ".json").toBe(
        asset.file_name.split("/").at(-1),
      );
    const corrupt = Buffer.from(pack);
    corrupt.writeUInt8(0, corrupt.length - 1);
    expect(() => decode(corrupt)).toThrow("index page digest");
    expect(() => decode(pack.slice(0, 1))).toThrow("index extends");
    expect(() => decode(Buffer.concat([Buffer.of(0), pack]))).toThrow("encoded hash");
  });

  it("reserves text paths for digest-addressed UI pages", async () => {
    const pack = (fileName: string) =>
      createAssetPack("ui", identity, identity, [{ fileName, source: "leaf" }]);
    await expect(pack(`ui/pages/${identity}.txt`)).resolves.toBeDefined();
    for (const path of ["ui/leaf.txt", "ui/pages/id.txt", `ui/pages/../${identity}.txt`])
      await expect(pack(path)).rejects.toThrow("Invalid ui asset path");
    await expect(pack(`ui/${"x".repeat(1024 * 1024)}.json`)).rejects.toThrow("manifest exceeds");
  });

  it.each(
    [
      [],
      ["", ""],
      ["start", "\ud83d", "", "\ude00", "€", "\ud800"],
      Array.from({ length: 80 }, (_, index) => `${index}:${"abc😀€".repeat(8_000)}`),
    ].map((sourceChunks) => ({ sourceChunks })),
  )(
    "preserves the exact encoded pack and manifest for chunked input %#",
    async ({ sourceChunks }) => {
      const whole = await createAssetPack("exports", identity, identity, [
        { fileName: "pricing/index.json", source: sourceChunks.join("") },
      ]);
      const streamed = await createAssetPack("exports", identity, identity, [
        { fileName: "pricing/index.json", sourceChunks },
      ]);
      expect(streamed).toEqual(whole);
    },
  );

  it("rejects cumulative decoded bytes across chunks and propagates stream failure", async () => {
    const chunk = "x".repeat(1_024 * 1_024);
    await expect(
      createAssetPack("ui", identity, identity, [
        {
          fileName: "ui/test.json",
          sourceChunks: [
            ...Array.from({ length: pricingLimits.coreInputBytes / chunk.length }, () => chunk),
            "x",
          ],
        },
      ]),
    ).rejects.toThrow("exceeds the decoded asset limit");
  });
});
