import { gunzipSync } from "node:zlib";
import { afterEach, describe, expect, it, vi } from "vite-plus/test";
import { createAssetPack, decodeAssetPack, compressedAsset } from "../src/catalog/asset-pack.ts";
import { packageWebsiteChunks } from "../src/catalog/website-chunk-writer.ts";
import { fetchWebsiteBytes, readWebsiteChunk } from "../src/catalog/website-pages.ts";
import { WEBSITE_DETAIL_CHUNK_MAX_BYTES as limit } from "../src/catalog/website-core.ts";
import { sha256 } from "../src/catalog/io.ts";

const fileName = "ui/offers/test/0.json";

describe("website transport", () => {
  afterEach(() => {
    vi.unstubAllGlobals();
    vi.restoreAllMocks();
  });

  it("releases stalled response bodies before starting a queued request's deadline", async () => {
    const timeout = new AbortController();
    const deadline = vi.spyOn(AbortSignal, "timeout").mockImplementation(() => timeout.signal);
    vi.stubGlobal("fetch", async (url: string, { signal }: { signal: AbortSignal }) =>
      url === "/ready"
        ? new Response("ok")
        : new Response(
            new ReadableStream({
              start(controller) {
                signal.addEventListener("abort", () => controller.error(signal.reason));
              },
            }),
          ),
    );
    const results = Promise.allSettled(
      ["/a", "/b", "/c", "/d", "/ready"].map((url) => fetchWebsiteBytes(url, 2)),
    );
    await Promise.resolve();
    expect(deadline).toHaveBeenCalledTimes(4);
    deadline.mockReturnValue(new AbortController().signal);
    timeout.abort();
    expect((await results).map(({ status }) => status)).toEqual([
      "rejected",
      "rejected",
      "rejected",
      "rejected",
      "fulfilled",
    ]);
    expect(deadline).toHaveBeenCalledTimes(5);
  });

  it("rejects page sizes that cannot fit a UTF-8 character", () => {
    const input = [{ fileName, source: JSON.stringify("💡") }];
    for (const limit of [0, 3, NaN])
      expect(() => packageWebsiteChunks(input, limit)).toThrow("Invalid website page size");
  });

  it("bounds simultaneous transfers across independent requests and releases failed slots", async () => {
    let active = 0;
    let peak = 0;
    vi.stubGlobal("fetch", async (url: string) => {
      peak = Math.max(peak, ++active);
      await Promise.resolve();
      active--;
      if (url === "/0") return new Response("partial", { status: 206 });
      return new Response(url === "/1" ? "oversized" : "ok");
    });
    const results = await Promise.allSettled(
      Array.from({ length: 12 }, (_, i) => fetchWebsiteBytes(`/${i}`, 2)),
    );
    expect(peak).toBe(4);
    expect(results.slice(0, 2).every(({ status }) => status === "rejected")).toBe(true);
    expect(results.slice(2).every(({ status }) => status === "fulfilled")).toBe(true);
  });

  it("keeps exact-fit JSON inline and recovers UTF-8 across the first byte over the boundary", async () => {
    const source = JSON.stringify("a".repeat(limit - 2));
    expect(packageWebsiteChunks([{ fileName, source }], limit)).toEqual([{ fileName, source }]);
    const overflow = JSON.stringify("a".repeat(limit - 1));
    expect(packageWebsiteChunks([{ fileName, source: overflow }], limit)).toHaveLength(3);
    const text = "a".repeat(limit - 2) + "💡\uFEFF€";
    const asset = { fileName, source: JSON.stringify(text) };
    const encoded = packageWebsiteChunks(
      [asset, { ...asset, fileName: "ui/offers/test/1.json" }],
      limit,
    );
    expect(encoded).toHaveLength(4);
    const id = "1".repeat(64);
    const packed = await createAssetPack("ui", id, id, encoded);
    const { manifest, pack } = decodeAssetPack(
      "ui",
      Buffer.from(packed.manifestSource),
      packed.pack,
    );
    function read(path: string) {
      const entry = manifest.assets.find((item) => `/${item.file_name}` === path);
      if (!entry) throw new Error(`Missing asset ${path}`);
      const bytes = gunzipSync(compressedAsset(pack, entry));
      expect(bytes.byteLength).toBeLessThanOrEqual(limit);
      return bytes;
    }
    const result = await readWebsiteChunk(read(`/${fileName}`), async (path) => read(path), limit);
    expect(result === text).toBe(true);
  });

  it("bounds fan-out before I/O and checks ordering, length and the complete digest", async () => {
    const first = "a".repeat(limit);
    const last = "b".repeat(limit);
    const manifest = {
      transport: "utf8-pages-v1",
      bytes: 2 * limit,
      sha256: sha256(first + last),
      pages: [sha256(first), sha256(last)],
    };
    const read = vi.fn(async (url: string) =>
      Buffer.from(url.includes(sha256(first)) ? first : last),
    );
    const load = (changes: Partial<typeof manifest>) =>
      readWebsiteChunk(Buffer.from(JSON.stringify({ ...manifest, ...changes })), read, limit);
    await expect(load({ bytes: Number.MAX_SAFE_INTEGER })).rejects.toThrow("manifest");
    await expect(load({ pages: [sha256(first)] })).rejects.toThrow("manifest");
    await expect(load({ pages: ["../other", sha256(last)] })).rejects.toThrow("manifest");
    await expect(load({ transport: "utf8-pages-v2" })).rejects.toThrow("manifest");
    expect(read).not.toHaveBeenCalled();
    await expect(load({ bytes: manifest.bytes - 1 })).rejects.toThrow("length");
    await expect(load({ pages: manifest.pages.toReversed() })).rejects.toThrow("digest");
    read.mockClear();
    await expect(load({ pages: [sha256(first), sha256(first)] })).rejects.toThrow("digest");
    expect(read).toHaveBeenCalledOnce();
  });
});
