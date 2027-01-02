import { expect, it } from "vite-plus/test";
import { pricingDownloads, verifyPages } from "../scripts/verify-pricing-delivery.ts";
import { createAssetPack } from "../src/catalog/asset-pack.ts";
import { generatePricingPages } from "../src/catalog/pricing-pages.ts";

it("verifies only paged downloads and rejects a valid export from the wrong pack", async () => {
  const pair = "1".repeat(64);
  const pack = (source: string) =>
    createAssetPack("exports", pair, pair, [
      { fileName: "pricing/index.json", source },
      { fileName: "pricing/lookup/index.json", source: "{}" },
    ]);
  const accepted = await pack('"模型"');
  const files = new Map<string, Uint8Array>();
  await generatePricingPages(accepted, async (path, bytes) => {
    files.set(path, bytes);
  });
  const read = async (path: string) => {
    expect(path).toMatch(/^\/pricing\/(manifest\.json|pages\/[a-f0-9]{64}\.bin)$/u);
    const bytes = files.get(path);
    return bytes ? new Response(new Uint8Array(bytes)) : new Response(null, { status: 404 });
  };
  const [audit, lookup] = pricingDownloads(accepted.manifest);
  expect(await verifyPages(audit, read)).toBe(8);
  expect(await verifyPages(lookup, read)).toBe(2);
  const [different] = pricingDownloads((await pack('"不同"')).manifest);
  await expect(verifyPages(different, read)).rejects.toThrow("expected export");
  files.delete("/pricing/manifest.json");
  await expect(verifyPages(audit, read)).rejects.toThrow("404");
});
