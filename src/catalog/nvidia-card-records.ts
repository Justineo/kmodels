import type { load } from "cheerio";
import { z } from "zod";

const flightFrame = z.tuple([z.literal(1), z.string()]);

function* objects(value: unknown): Generator<Record<string, unknown>> {
  if (Array.isArray(value)) {
    for (const item of value) yield* objects(item);
    return;
  }
  if (value === null || typeof value !== "object") return;
  const record: Record<string, unknown> = { ...value };
  yield record;
  for (const item of Object.values(record)) yield* objects(item);
}

export function* cardRecords($: ReturnType<typeof load>) {
  const chunks: string[] = [];
  for (const element of $("script").toArray()) {
    const frame = $(element)
      .text()
      .trim()
      .match(/^self\.__next_f\.push\((\[1,"(?:[^"\\]|\\.)*"\])\);?$/su)?.[1];
    if (frame === undefined) continue;
    const chunk = flightFrame.safeParse(JSON.parse(frame));
    if (chunk.success) chunks.push(chunk.data[1]);
  }
  const stream = Buffer.from(chunks.join(""));
  let offset = 0;
  while (offset < stream.length) {
    const colon = stream.indexOf(":", offset);
    if (colon === -1 || !/^[a-f0-9]*$/u.test(stream.toString("ascii", offset, colon))) return;
    const start = colon + 1;
    if (stream[start] === 0x54) {
      // Flight text records count UTF-8 bytes and can end directly before the next row.
      const comma = stream.indexOf(",", start + 1);
      if (comma === -1) return;
      const size = stream.toString("ascii", start + 1, comma);
      if (!/^[a-f0-9]{1,8}$/u.test(size)) return;
      offset = comma + 1 + Number.parseInt(size, 16);
      continue;
    }
    const newline = stream.indexOf("\n", start);
    offset = newline === -1 ? stream.length : newline + 1;
    if (stream[start] !== 0x5b && stream[start] !== 0x7b) continue;
    const row = stream.toString("utf8", start, newline === -1 ? stream.length : newline);
    if (!/"(?:endpointName|artifactName|artifactType)"/u.test(row)) continue;
    let value: unknown;
    try {
      value = JSON.parse(row);
    } catch {
      continue;
    }
    yield* objects(value);
  }
}
