import { readFile, stat } from "node:fs/promises";
import { gunzipSync } from "node:zlib";
import { z } from "zod";
import { evidenceChunkBytes, maxReceiptBytes, maxReplayInputBytes } from "./acquisition-budget.ts";

export function receiptBody(body: string) {
  const bytes = Buffer.byteLength(body);
  if (bytes > maxReplayInputBytes) throw new Error("Source exceeds the replay input limit");
  if (bytes <= evidenceChunkBytes) return { body };
  const raw = Buffer.from(body);
  const body_chunks: string[] = [];
  for (let i = 0; i < bytes; i += evidenceChunkBytes)
    body_chunks.push(raw.toString("base64", i, Math.min(i + evidenceChunkBytes, bytes)));
  return { body_bytes: bytes, body_chunks };
}

const chunked = z.object({
  body_bytes: z.number().int().positive().max(maxReplayInputBytes),
  body_chunks: z
    .array(z.string())
    .min(1)
    .max(Math.ceil(maxReplayInputBytes / evidenceChunkBytes)),
});

export function unpackReceipt(value: unknown): unknown {
  if (value === null || typeof value !== "object" || !("body_chunks" in value)) return value;
  if ("body" in value) throw new Error("Ambiguous evidence body");
  const { body_bytes, body_chunks } = chunked.parse(value);
  if (body_chunks.length !== Math.ceil(body_bytes / evidenceChunkBytes))
    throw new Error("Incomplete evidence chunks");
  const bytes = Buffer.allocUnsafe(body_bytes);
  for (const [index, chunk] of body_chunks.entries()) {
    const offset = index * evidenceChunkBytes;
    const size = Math.min(evidenceChunkBytes, body_bytes - offset);
    if (
      chunk.length !== 4 * Math.ceil(size / 3) ||
      bytes.write(chunk, offset, size, "base64") !== size ||
      bytes.toString("base64", offset, offset + size) !== chunk
    )
      throw new Error("Invalid evidence chunk");
  }
  const { body_chunks: _chunks, ...metadata } = value;
  return {
    ...metadata,
    body: new TextDecoder("utf-8", { fatal: true, ignoreBOM: true }).decode(bytes),
  };
}

export async function readRepairReceipt(path: string) {
  if ((await stat(path)).size > maxReceiptBytes)
    throw new Error("Repair artifact exceeds its encoded limit");
  const raw = await readFile(path);
  if (raw.length > maxReceiptBytes) throw new Error("Repair artifact exceeds its encoded limit");
  const decoded = path.endsWith(".gz")
    ? gunzipSync(raw, { maxOutputLength: maxReceiptBytes })
    : raw;
  const value: unknown = JSON.parse(decoded.toString("utf8"));
  // Legacy inline receipts and catalog contexts use the original replay limit.
  if (
    decoded.length > maxReplayInputBytes &&
    !(value !== null && typeof value === "object" && "body_chunks" in value)
  )
    throw new Error("Replay file exceeds 128 MiB");
  return { raw, value: unpackReceipt(value) };
}
