import { z } from "zod";
import type { FetchResult } from "../fetch.ts";
import { sha256 } from "../io.ts";
import { discoveryRepairSchema } from "../bundle.ts";
import type { ProviderManifest } from "../manifests.ts";
import { catalogSchema } from "../schema.ts";
import { dependencyFailureSchema } from "../source-failure.ts";

const hashSchema = z.string().regex(/^[a-f0-9]{64}$/);
const observationSchema = z.object({
  key: z.string(),
  contentHash: hashSchema,
  etag: z.string().optional(),
  lastModified: z.string().optional(),
});
const fetchResultSchema = observationSchema.omit({ key: true }).extend({
  body: z.string(),
  dependencies: z.array(observationSchema),
  dependencyFailures: z.array(dependencyFailureSchema).optional(),
  discoveryRepair: discoveryRepairSchema.optional(),
});
export const providerReplaySchema = z.strictObject({
  version: z.literal(1),
  provider_id: z.string(),
  previous: catalogSchema.optional(),
  consumer: z
    .object({ kind: z.string(), guide: z.string(), rules: z.array(z.string()).max(64).optional() })
    .optional(),
  sources: z.array(
    z.strictObject({
      id: z.string(),
      url: z.url(),
      result: fetchResultSchema.nullable(),
    }),
  ),
});

export function providerReplayId(provider: string): string {
  return `provider-${provider}`;
}

export function assemblyFingerprint(code: string, message: string): string {
  return sha256(JSON.stringify([code, message])).slice(0, 16);
}

export function providerReplaySources(
  manifest: ProviderManifest,
  input: z.infer<typeof providerReplaySchema>,
): ReadonlyMap<string, FetchResult | null> {
  const id = manifest.provider.id;
  if (
    input.provider_id !== id ||
    input.previous?.providers.some(({ id: providerId }) => providerId !== id) ||
    input.previous?.models.some(({ provider_id }) => provider_id !== id) ||
    input.previous?.sources.some(({ provider_id }) => provider_id !== id) ||
    input.previous?.coverage.some(({ provider_id }) => provider_id !== id) ||
    input.sources.length !== manifest.sources.length
  )
    throw new Error("Provider replay evidence has a different provider boundary");
  const receipts = new Map(input.sources.map((receipt) => [receipt.id, receipt]));
  const results = new Map<string, FetchResult | null>();
  for (const source of manifest.sources) {
    const receipt = receipts.get(source.id);
    if (receipt?.url !== source.url)
      throw new Error("Provider replay evidence does not bind every reviewed source");
    const { result } = receipt;
    if (result === null) {
      if (!source.optional || (source.auth === undefined && source.access === "public"))
        throw new Error("Provider replay skipped a required or public source");
      results.set(source.id, null);
      continue;
    }
    if (
      source.access !== "public" ||
      source.auth !== undefined ||
      sha256(result.body) !== result.contentHash
    )
      throw new Error("Provider replay requires exact anonymous public source inputs");
    results.set(source.id, {
      body: result.body,
      ...(result.discoveryRepair ? { discoveryRepair: result.discoveryRepair } : {}),
      contentHash: result.contentHash,
      etag: result.etag,
      lastModified: result.lastModified,
      dependencies: result.dependencies.map(({ key, contentHash, etag, lastModified }) => ({
        key,
        contentHash,
        etag,
        lastModified,
      })),
      ...(result.dependencyFailures === undefined
        ? {}
        : { dependencyFailures: result.dependencyFailures }),
    });
  }
  return results;
}
