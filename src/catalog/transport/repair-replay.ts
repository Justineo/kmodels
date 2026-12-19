import { AsyncLocalStorage } from "node:async_hooks";
import { gzipSync, gunzipSync } from "node:zlib";
import {
  evidenceChunkBytes,
  maxAcquisitionInputs as maxInputs,
  maxReplayInputBytes,
} from "../acquisition-budget.ts";
import { z } from "zod";
import { sha256 } from "../io.ts";
import type { SourceManifest } from "../manifests.ts";

const replayableTransports = new Set<string>([
  "azure-portal-models",
  "azure-retail-prices",
  "cohere-models",
  "dashscope-deployable-models",
  "dashscope-pricing",
  "fireworks-serverless",
  "gemini-models",
  "huggingface-models",
  "nvidia-nim-cards",
  "ollama-cloud",
  "sagemaker-pricing",
  "sagemaker-sdk",
  "together-model-library",
  "together-serverless",
  "vercel-models",
]);
const responsesSchema = z.record(z.string().regex(/^[a-f0-9]{64}$/), z.string());
const traceSchema = z.strictObject({
  version: z.union([z.literal(1), z.literal(2)]),
  previous_model_ids: z.array(z.string()).max(maxInputs),
  responses: responsesSchema,
});

interface TransportContext {
  mode: "record" | "replay";
  version: 1 | 2;
  responses: Map<string, string>;
  incomplete: boolean;
  bytes: number;
  consumed?: Set<string>;
}

const transportContext = new AsyncLocalStorage<TransportContext>();

export class AcquisitionReplayUnavailable extends Error {
  override name = "AcquisitionReplayUnavailable";
}

function isAnonymous(source: SourceManifest): boolean {
  return (
    source.access === "public" &&
    source.auth === undefined &&
    !(source.headers ?? []).some(({ name }) => /authorization|cookie|token|api[-_]key/i.test(name))
  );
}

function canReplay(source: SourceManifest): boolean {
  return (
    isAnonymous(source) &&
    (source.transport === undefined || replayableTransports.has(source.transport.kind))
  );
}

export async function captureAcquisition<T>(
  source: SourceManifest,
  previousModelIds: readonly string[],
  run: () => Promise<T>,
  onCapture: (trace: string) => void,
  captureResult?: (result: T) => boolean,
): Promise<T> {
  if (!canReplay(source)) return run();
  const context: TransportContext = {
    mode: "record",
    version: 2,
    responses: new Map(),
    incomplete: false,
    bytes: 0,
  };
  const seal = () => {
    if (!context.incomplete && context.responses.size > 0 && previousModelIds.length <= maxInputs) {
      const trace = JSON.stringify({
        version: 2,
        previous_model_ids: previousModelIds,
        responses: Object.fromEntries(
          [...context.responses].sort(([left], [right]) => left.localeCompare(right)),
        ),
      });
      if (Buffer.byteLength(trace) <= maxReplayInputBytes) onCapture(trace);
    }
  };
  let result: T;
  try {
    result = await transportContext.run(context, run);
  } catch (error) {
    seal();
    throw error;
  }
  if (captureResult?.(result) === true) seal();
  return result;
}

export async function replayAcquisition<T>(
  source: SourceManifest,
  trace: string,
  run: (previousModelIds: readonly string[]) => Promise<T>,
): Promise<T> {
  if (!canReplay(source))
    throw new AcquisitionReplayUnavailable(
      "Source transport is outside anonymous acquisition replay",
    );
  if (Buffer.byteLength(trace) > maxReplayInputBytes)
    throw new AcquisitionReplayUnavailable("Acquisition evidence exceeds its replay envelope");
  const decoded = traceSchema.parse(JSON.parse(trace));
  const responses = new Map(Object.entries(decoded.responses));
  if (responses.size === 0 || responses.size > maxInputs)
    throw new AcquisitionReplayUnavailable("Acquisition evidence exceeds its replay envelope");
  const consumed = new Set<string>();
  const context: TransportContext = {
    mode: "replay",
    version: decoded.version,
    responses,
    incomplete: false,
    bytes: 0,
    consumed,
  };
  let result: T;
  try {
    result = await transportContext.run(context, () => run(decoded.previous_model_ids));
  } catch (error) {
    if (context.incomplete)
      throw new AcquisitionReplayUnavailable(
        "Acquisition requested a response outside its evidence",
      );
    throw error;
  }
  // Reject swallowed gaps and attempts to bypass previously observed requests.
  if (context.incomplete || consumed.size !== responses.size)
    throw new AcquisitionReplayUnavailable(
      "Acquisition did not reproduce the captured request coverage",
    );
  return result;
}

export async function withAcquisitionResponse<T>(
  source: SourceManifest,
  options: { body?: string; signed?: boolean },
  schema: z.ZodType<T>,
  load: () => Promise<T>,
): Promise<T> {
  const context = transportContext.getStore();
  if (context === undefined) return load();
  if (options.signed === true || !isAnonymous(source)) {
    context.incomplete = true;
    if (context.mode === "replay")
      throw new AcquisitionReplayUnavailable("Acquisition requested an authenticated response");
    return load();
  }
  // Hash request identity without persisting query strings, header values or POST bytes.
  const key = sha256(
    JSON.stringify([
      source.url,
      source.format,
      source.headers,
      source.allowedHosts,
      source.successor,
      context.version === 1
        ? (source.bufferResponseBytes ?? source.maxResponseBytes)
        : source.maxResponseBytes,
      options.body,
    ]),
  );
  if (context.mode === "replay") {
    const response = context.responses.get(key);
    if (response === undefined) {
      context.incomplete = true;
      throw new AcquisitionReplayUnavailable("Public response is absent from acquisition evidence");
    }
    const seen = context.consumed?.has(key);
    const remaining = seen ? maxReplayInputBytes : maxReplayInputBytes - context.bytes;
    const packed = context.version === 2 && response.startsWith("gzip:");
    try {
      const value = packed
        ? gunzipSync(Buffer.from(response.slice(5), "base64"), {
            maxOutputLength: Math.max(1, remaining),
          }).toString("utf8")
        : response;
      if (!seen) context.bytes += Buffer.byteLength(value);
      if (context.bytes > maxReplayInputBytes) throw new Error("Decoded acquisition exceeds limit");
      const parsed = schema.parse(JSON.parse(value));
      context.consumed?.add(key);
      return parsed;
    } catch {
      context.incomplete = true;
      throw new AcquisitionReplayUnavailable(
        "Captured acquisition response exceeds its replay envelope or is invalid",
      );
    }
  }
  let result: T;
  try {
    result = await load();
  } catch (error) {
    context.incomplete = true;
    throw error;
  }
  if (context.incomplete) return result;
  const value = JSON.stringify(result);
  const size = Buffer.byteLength(value);
  if (
    !context.responses.has(key) &&
    (context.responses.size >= maxInputs || context.bytes + size > maxReplayInputBytes)
  ) {
    context.responses.clear();
    context.incomplete = true;
    return result;
  }
  const response =
    size > evidenceChunkBytes ? "gzip:" + gzipSync(value, { level: 1 }).toString("base64") : value;
  const previous = context.responses.get(key);
  if (previous === undefined) {
    context.bytes += size;
    context.responses.set(key, response);
  } else if (previous !== response) {
    context.responses.clear();
    context.incomplete = true;
  }
  return result;
}
