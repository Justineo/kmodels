import { spawn } from "node:child_process";
import { mkdtemp, open, readFile, rm, type FileHandle } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { ResponseByteLimitError } from "../source-failure.ts";

/** Spill a growing public transfer at its buffering threshold. Decode UTF-8 after EOF. */
export async function readSpoolingText(
  stream: AsyncIterable<unknown>,
  bufferBytes: number,
  limit: number,
  consume?: (bytes: number) => void,
): Promise<string> {
  let bytes = 0;
  let directory: string | undefined;
  let file: FileHandle | undefined;
  const chunks: Buffer[] = [];
  try {
    for await (const chunk of stream) {
      if (!Buffer.isBuffer(chunk)) throw new Error("Expected a binary response stream");
      bytes += chunk.length;
      if (bytes > limit) throw new ResponseByteLimitError(limit, "Public transfer", bytes);
      consume?.(chunk.length);
      if (!file && bytes > bufferBytes) {
        directory = await mkdtemp(join(tmpdir(), "kmodels-public-"));
        file = await open(join(directory, "response"), "wx+", 0o600);
        for (const buffered of chunks) await file.writeFile(buffered);
        chunks.length = 0;
      }
      if (file) await file.writeFile(chunk);
      else chunks.push(chunk);
    }
    if (!directory) return Buffer.concat(chunks, bytes).toString("utf8");
    // readFile(path) starts at byte zero independently of the writer's offset.
    return await readFile(join(directory, "response"), "utf8");
  } finally {
    try {
      await file?.close();
    } finally {
      if (directory) await rm(directory, { recursive: true, force: true });
    }
  }
}

export interface PublicTransfer {
  bufferBytes: number;
  consume?: (bytes: number) => void;
}

export async function streamedCurl(
  args: string[],
  transfer: PublicTransfer,
  limit: number,
): Promise<string> {
  const child = spawn("curl", args, { stdio: ["ignore", "pipe", "pipe"] });
  let stderr = "";
  child.stderr.setEncoding("utf8").on("data", (chunk: string) => {
    stderr = (stderr + chunk).slice(-4096);
  });
  const closed = new Promise<void>((resolve, reject) => {
    child.once("error", reject);
    child.once("close", (code) => {
      if (code === 0) resolve();
      else reject(Object.assign(new Error("Public curl transfer failed"), { code, stderr }));
    });
  });
  const reading = readSpoolingText(child.stdout, transfer.bufferBytes, limit, transfer.consume);
  try {
    const [body] = await Promise.all([reading, closed]);
    return body;
  } finally {
    child.kill();
    await Promise.allSettled([reading, closed]);
  }
}
