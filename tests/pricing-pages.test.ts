import { createHash } from "node:crypto";
import { gzipSync } from "node:zlib";
import { expect, it } from "vite-plus/test";
import { createAssetPack } from "../src/catalog/asset-pack.ts";
import { sha256 } from "../src/catalog/io.ts";
import {
  PRICING_MANIFEST_BYTES,
  PRICING_MANIFEST_PATH,
  PRICING_PAGE_BYTES,
  pricingExportIdentity,
  pricingPagePath,
  readPricingExport,
  type PricingExport,
  type PricingExportKind,
} from "../src/catalog/pricing-download.ts";
import { generatePricingPages } from "../src/catalog/pricing-pages.ts";

const pairId = "1".repeat(64);
async function collect(
  read: (path: string) => Promise<Response>,
  kind: PricingExportKind = "audit",
) {
  const bytes: Uint8Array[] = [];
  for await (const page of readPricingExport(kind, read, pairId, createHash("sha256")))
    bytes.push(page);
  return Buffer.concat(bytes);
}

it("round trips ordered compressed pages across UTF-8 and repeated full-page boundaries", async () => {
  const text = JSON.stringify(
    "x".repeat(PRICING_PAGE_BYTES - 2) + "💡" + "y".repeat(PRICING_PAGE_BYTES * 3),
  );
  const source = await createAssetPack("exports", pairId, pairId, [
    { fileName: "pricing/index.json", source: text },
    { fileName: "pricing/lookup/index.json", source: "{}" },
  ]);
  async function publish() {
    const files = new Map<string, Uint8Array>();
    await generatePricingPages(source, async (path, bytes) => {
      expect(files.has(path)).toBe(false);
      if (path !== PRICING_MANIFEST_PATH) expect(path).toBe(pricingPagePath(sha256(bytes)));
      files.set(path, bytes);
    });
    return files;
  }
  const files = await publish();
  expect([...files.keys()].at(-1)).toBe(PRICING_MANIFEST_PATH);
  expect(files.size).toBe(6);
  expect(await publish()).toEqual(files);
  let requests = 0;
  const read = async (path: string) => {
    requests++;
    const source = files.get(path);
    if (!source) throw new Error("Unexpected page request");
    return new Response(new Uint8Array(source));
  };
  expect((await collect(read)).toString()).toBe(text);
  expect(requests).toBe(6);
  expect((await collect(read, "lookup")).toString()).toBe("{}");
});

it("never emits a manifest when the verified export and decoded data disagree", async () => {
  const source = await createAssetPack("exports", pairId, pairId, [
    { fileName: "pricing/index.json", source: "[]" },
  ]);
  const asset = source.manifest.assets[0];
  if (!asset) throw new Error("Missing test asset");
  asset.source_sha256 = "0".repeat(64);
  const paths: string[] = [];
  await expect(
    generatePricingPages(source, async (path) => {
      paths.push(path);
    }),
  ).rejects.toThrow("source mismatch");
  expect(paths).not.toContain(PRICING_MANIFEST_PATH);
});

const page = gzipSync("[]");
const entry: PricingExport = {
  source_length: 2,
  source_sha256: sha256("[]"),
  pages: [sha256(page)],
};
function manifest(
  item: PricingExport = entry,
  id = sha256(pricingExportIdentity(pairId, "audit", item)),
) {
  return { schema_version: 1, pair_id: pairId, exports: { audit: { ...item, id } } };
}

it("rejects mixed versions, malformed page addresses, reordered pages and oversized manifests before fetching any page", async () => {
  const item = {
    ...entry,
    source_length: PRICING_PAGE_BYTES + 1,
    pages: [sha256("first"), sha256("last")],
  };
  const reordered = manifest(item);
  reordered.exports.audit.pages.reverse();
  const inputs = [
    { ...manifest(), schema_version: 2 },
    { ...manifest(), pair_id: "2".repeat(64) },
    manifest({ ...entry, pages: ["../"] }),
    manifest({ ...entry, pages: [] }),
    reordered,
    manifest({ ...entry, source_length: 0 }),
    { ...manifest(), extra: "x".repeat(PRICING_MANIFEST_BYTES) },
  ];
  for (const invalid of inputs) {
    const seen: string[] = [];
    await expect(
      collect(async (path) => {
        seen.push(path);
        return Response.json(invalid);
      }),
    ).rejects.toThrow();
    expect(seen).toEqual([PRICING_MANIFEST_PATH]);
  }
});

it("fails closed on missing, corrupt, short, oversized or digest-inconsistent page content", async () => {
  const compressed = gzipSync(Buffer.alloc(PRICING_PAGE_BYTES + 1));
  const read = (source: PricingExport, response: Response) =>
    collect(async (path) =>
      path === PRICING_MANIFEST_PATH ? Response.json(manifest(source)) : response,
    );
  await expect(read(entry, new Response(null, { status: 404 }))).rejects.toThrow("404");
  await expect(read(entry, new Response(page, { status: 206 }))).rejects.toThrow("206");
  await expect(read(entry, new Response(page.subarray(0, -1)))).rejects.toThrow("page digest");
  await expect(read({ ...entry, source_length: 3 }, new Response(page))).rejects.toThrow(
    "length mismatch",
  );
  await expect(
    read({ ...entry, pages: [sha256(compressed)] }, new Response(compressed)),
  ).rejects.toThrow("byte limit");
  await expect(read({ ...entry, source_sha256: sha256("{}") }, new Response(page))).rejects.toThrow(
    "source digest",
  );
});

it("pins the whole decoded source independently of the remote descriptor", async () => {
  const pin = {
    pair_id: pairId,
    source_sha256: entry.source_sha256,
    source_length: entry.source_length,
  };
  const read = async (path: string) =>
    path === PRICING_MANIFEST_PATH ? Response.json(manifest()) : new Response(page);
  for (const expected of [
    { ...pin, source_length: 3 },
    { ...pin, source_sha256: sha256("{}") },
  ]) {
    await expect(
      readPricingExport("audit", read, expected, createHash("sha256")).next(),
    ).rejects.toThrow("expected export");
  }
  await expect(readPricingExport("audit", read, pin).next()).rejects.toThrow("incremental SHA-256");
  const forged = gzipSync("{}");
  const substituted = readPricingExport(
    "audit",
    async (path) =>
      path === PRICING_MANIFEST_PATH
        ? Response.json(manifest({ ...entry, pages: [sha256(forged)] }))
        : new Response(forged),
    pin,
    createHash("sha256"),
  );
  await substituted.next();
  await expect(substituted.next()).rejects.toThrow("source digest mismatch");
  const reader = readPricingExport("audit", read, pin, createHash("sha256"));
  expect((await reader.next()).value).toEqual(new TextEncoder().encode("[]"));
  expect((await reader.next()).done).toBe(true);
});
