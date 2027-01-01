import { readFile } from "node:fs/promises";
import { join } from "node:path";
import { isDeepStrictEqual } from "node:util";
import { gzipSync, gunzipSync } from "node:zlib";
import { z } from "zod";
import { captureInferencePriceSources } from "./inference-pricing-source.ts";
import { compileInferencePriceMapping } from "./inference-pricing-compilation.ts";
import { assertCanonicalJson, canonicalJsonBytes } from "./canonical-json.ts";
import { compareUtf8, uniqueCanonicalValues } from "./canonical-value.ts";
import { atomicWrite, rootDirectory } from "./io.ts";
import { manifests, type ProviderManifest } from "./manifests.ts";
import {
  isPricingDependencySource,
  isRequiredPricingSource,
  type ParsedPricingSource,
  type PublishedPricingModel,
} from "./pricing-adapter.ts";
import { providerPricingPartitionHash, type ProviderPricingPartition } from "./pricing-assembly.ts";
import { adoptedTopologies, validateAdoptedTopology } from "./pricing-adopted-topology.ts";
import { pricingLimits } from "./pricing-constants.ts";
import {
  prepareRecompiledCatalogPair,
  type CatalogPairCandidate,
  type CatalogPairData,
} from "./pricing-publication.ts";
import {
  emptyPricingCatalog,
  pricingCatalogSchema,
  type PricingCatalog,
  type ProviderPricingSnapshot,
} from "./pricing-schema.ts";
import { validatePricingCatalog } from "./pricing-validation.ts";
import {
  parsedPricingModel,
  parsedPricingModelSchema,
  sourcePricingFacts,
  sourcePricingFactsSchema,
  commercialFactSourceRefs,
  pricingFactSourceRefs,
  type SourcePricingFacts,
} from "./pricing-source.ts";
import { providerPartition } from "./pricing-transition.ts";
import type { SourceRecord } from "./schema.ts";
import { runWorkerPool } from "./worker-pool.ts";

const hashSchema = z.string().regex(/^[0-9a-f]{64}$/);
export const pricingReplaySourceSchema = sourcePricingFactsSchema.extend({
  source_id: z.string().min(1),
  extractor_version: z.string().min(1),
  content_hash: hashSchema,
  models: z.array(parsedPricingModelSchema),
});
const pricingReplayProviderSchema = z.strictObject({
  provider_id: z.string().min(1),
  sources: z.array(pricingReplaySourceSchema).min(1),
});

function hasSourceProvenance(facts: SourcePricingFacts, sourceId: string): boolean {
  return [
    ...(facts.pricing_inputs ?? []).map(({ source_ref }) => source_ref),
    ...(facts.commercial_facts ?? []).flatMap(commercialFactSourceRefs),
    ...(facts.inference_prices ?? []).flatMap((rule) => [
      rule.source_ref,
      ...rule.evidence.map(({ source_ref }) => source_ref),
    ]),
  ].every((sourceRef) => sourceRef === sourceId);
}
export const pricingCompilationSnapshotSchema = z
  .strictObject({
    schema_version: z.literal(1),
    core_catalog_version: hashSchema,
    core_data_sha256: hashSchema,
    providers: z.array(pricingReplayProviderSchema),
  })
  .superRefine(({ providers }, context) => {
    assertSortedUnique(
      providers,
      ({ provider_id }) => provider_id,
      "pricing compilation providers",
      context,
    );
    for (const [providerIndex, provider] of providers.entries()) {
      assertSortedUnique(
        provider.sources,
        ({ source_id }) => source_id,
        `pricing compilation sources for ${provider.provider_id}`,
        context,
        ["providers", providerIndex, "sources"],
      );
      for (const [sourceIndex, source] of provider.sources.entries()) {
        const facts = sourcePricingFacts(source, source.models);
        if (!hasSourceProvenance(facts, source.source_id))
          context.addIssue({
            code: "custom",
            path: ["providers", providerIndex, "sources", sourceIndex],
            message: "Pricing compilation source fact provenance mismatch",
          });
        assertSortedUnique(
          source.models,
          ({ uid }) => uid,
          `pricing compilation models for ${source.source_id}`,
          context,
          ["providers", providerIndex, "sources", sourceIndex, "models"],
        );
        for (const [modelIndex, model] of source.models.entries()) {
          if (pricingFactSourceRefs(model).some((ref) => ref !== source.source_id))
            context.addIssue({
              code: "custom",
              path: ["providers", providerIndex, "sources", sourceIndex, "models", modelIndex],
              message: "Pricing compilation fact provenance mismatch",
            });
          if (model.provider_id !== provider.provider_id)
            context.addIssue({
              code: "custom",
              path: [
                "providers",
                providerIndex,
                "sources",
                sourceIndex,
                "models",
                modelIndex,
                "provider_id",
              ],
              message: "Pricing compilation model ownership mismatch",
            });
        }
      }
    }
  });

export type PricingReplaySource = z.infer<typeof pricingReplaySourceSchema>;
export type PricingReplayProvider = z.infer<typeof pricingReplayProviderSchema>;
export type PricingCompilationSnapshot = z.infer<typeof pricingCompilationSnapshotSchema>;

export interface PricingCompilationResult {
  candidate: CatalogPairCandidate;
  replayedProviders: string[];
  preservedProviders: string[];
  replayFailures: Array<{ provider_id: string; reason: string }>;
}

interface CompilationTask {
  providerId: string;
  acceptedPartitionHash: string;
  snapshot: ProviderPricingSnapshot;
  sources: ParsedPricingSource[];
  models: PublishedPricingModel[];
  categoricalLabels: ProviderManifest["pricingCategoricalLabels"];
}

type CompilationTaskResult =
  | { providerId: string; partition: ProviderPricingPartition | null }
  | { providerId: string; acceptedPartitionHash: string }
  | { providerId: string; error: string };

export const pricingCompilationPath = join(rootDirectory, "data/pricing-inputs.json.gz");

function replayModels(models: ParsedPricingSource["models"]): PricingReplaySource["models"] {
  const byUid = new Map<string, PricingReplaySource["models"][number]>();
  for (const input of models) {
    const model = parsedPricingModel(input);
    const current = byUid.get(model.uid);
    if (current === undefined) {
      byUid.set(model.uid, model);
      continue;
    }
    let pricingState = current.pricing_state;
    if (pricingState === "unknown") pricingState = model.pricing_state;
    else if (model.pricing_state !== "unknown" && model.pricing_state !== pricingState)
      throw new Error(`Pricing compilation model ${model.uid} has conflicting states`);
    const facts = new Map(
      [...current.price_facts, ...model.price_facts].map((fact) => [JSON.stringify(fact), fact]),
    );
    const rawFacts = new Map(
      [...current.raw_price_facts, ...model.raw_price_facts].map((fact) => [
        JSON.stringify(fact),
        fact,
      ]),
    );
    byUid.set(model.uid, {
      ...current,
      pricing_state: pricingState,
      price_facts: [...facts]
        .sort(([left], [right]) => compareUtf8(left, right))
        .map(([, fact]) => fact),
      raw_price_facts: [...rawFacts]
        .sort(([left], [right]) => compareUtf8(left, right))
        .map(([, fact]) => fact),
      ...((current.state_facts?.length ?? 0) + (model.state_facts?.length ?? 0) === 0
        ? {}
        : {
            state_facts: uniqueCanonicalValues([
              ...(current.state_facts ?? []),
              ...(model.state_facts ?? []),
            ]),
          }),
    });
  }
  return [...byUid.values()].sort((left, right) => compareUtf8(left.uid, right.uid));
}

export function capturePricingReplaySources(
  sources: readonly ParsedPricingSource[],
  sourceRecords: readonly SourceRecord[],
): PricingReplaySource[] | undefined {
  const dependencies = sources.filter(
    ({ source, inference_prices }) =>
      isPricingDependencySource(source) || inference_prices !== undefined,
  );
  if (
    dependencies.length === 0 ||
    dependencies.some(({ source }) => source.access !== "public" || source.auth !== undefined)
  )
    return undefined;

  const records = new Map(sourceRecords.map((source) => [source.id, source]));
  return dependencies
    .map(({ source, models, ...sourceFacts }) => {
      const record = records.get(source.id);
      if (record === undefined)
        throw new Error(`Pricing compilation source record ${source.id} is missing`);
      if (models.some(({ provider_id }) => provider_id !== record.provider_id))
        throw new Error(`Pricing compilation source ${source.id} has mixed provider ownership`);
      const facts = sourcePricingFacts(sourceFacts, models);
      if (
        !hasSourceProvenance(facts, source.id) ||
        models.some((model) => pricingFactSourceRefs(model).some((ref) => ref !== source.id))
      )
        throw new Error(`Pricing compilation source ${source.id} has mismatched provenance`);
      return pricingReplaySourceSchema.parse({
        source_id: source.id,
        extractor_version: source.extractorVersion,
        content_hash: record.content_hash,
        models: replayModels(models),
        ...facts,
      });
    })
    .sort((left, right) => compareUtf8(left.source_id, right.source_id));
}

export function createPricingCompilationSnapshot(
  candidate: CatalogPairCandidate,
  providers: readonly PricingReplayProvider[],
): PricingCompilationSnapshot {
  const snapshot = pricingCompilationSnapshotSchema.parse({
    schema_version: 1,
    core_catalog_version: candidate.pricing.core_catalog_version,
    core_data_sha256: candidate.pricing.core_data_sha256,
    providers: [...providers].sort((left, right) =>
      compareUtf8(left.provider_id, right.provider_id),
    ),
  });
  validateCompilationBinding(snapshot, candidate);
  return snapshot;
}

export async function readPricingCompilationSnapshot(
  candidate: Pick<CatalogPairData, "pricing">,
  path = pricingCompilationPath,
): Promise<PricingCompilationSnapshot | undefined> {
  const snapshot = await readStoredPricingCompilation(path);
  if (snapshot) validateCompilationBinding(snapshot, candidate);
  return snapshot;
}

export async function readStoredPricingCompilation(
  path: string,
): Promise<PricingCompilationSnapshot | undefined> {
  let compressed: Uint8Array;
  try {
    compressed = await readFile(path);
  } catch (error) {
    if (error instanceof Error && "code" in error && error.code === "ENOENT") return undefined;
    throw error;
  }
  if (compressed.byteLength > pricingLimits.pricingInputBytes)
    throw new Error("Compressed pricing compilation input exceeds its byte limit");
  const decoded = gunzipSync(compressed, { maxOutputLength: pricingLimits.pricingInputBytes });
  return pricingCompilationSnapshotSchema.parse(
    assertCanonicalJson(decoded, pricingLimits.pricingInputBytes),
  );
}

export async function writePricingCompilationSnapshot(
  snapshot: PricingCompilationSnapshot,
  path = pricingCompilationPath,
): Promise<void> {
  await atomicWrite(path, encodePricingCompilationSnapshot(snapshot));
}

export function encodePricingCompilationSnapshot(snapshot: PricingCompilationSnapshot): Buffer {
  const parsed = pricingCompilationSnapshotSchema.parse(snapshot);
  return gzipSync(canonicalJsonBytes(parsed));
}

export async function compilePricingSnapshot(
  current: CatalogPairData,
  snapshot: PricingCompilationSnapshot,
  providerManifests: readonly ProviderManifest[] = manifests,
): Promise<PricingCompilationResult> {
  validateCompilationBinding(snapshot, current);
  const modelOwners = new Map(
    current.catalog.models.map(({ uid, provider_id }) => [uid, provider_id]),
  );
  const modelProvider = (modelRef: string): string => {
    const providerId = modelOwners.get(modelRef);
    if (providerId === undefined)
      throw new Error(`Pricing model ${modelRef} is not in the catalog`);
    return providerId;
  };
  const manifestByProvider = new Map(
    providerManifests.map((manifest) => [manifest.provider.id, manifest]),
  );
  const replayByProvider = new Map(
    snapshot.providers.map((provider) => [provider.provider_id, provider]),
  );
  const partitions = new Map<string, ProviderPricingPartition>();
  const tasks: CompilationTask[] = [];
  const replayedProviders: string[] = [];
  const preservedProviders: string[] = [];
  const replayFailures: PricingCompilationResult["replayFailures"] = [];
  const acceptedPartition = (
    providerId: string,
    currentTopology = true,
  ): ProviderPricingPartition => {
    const partition = providerPartition(current.pricing.data, providerId, modelProvider);
    if (partition === undefined)
      throw new Error(`Pricing provider ${providerId} has no accepted partition`);
    // An accepted, validated snapshot keeps its collected topology when its
    // extractor is obsolete. Enforce the current adoption gate on new replays.
    if (currentTopology && adoptedTopologies.has(providerId)) validateAdoptedTopology(partition);
    return partition;
  };

  for (const providerSnapshot of current.pricing.data.provider_snapshots) {
    const providerId = providerSnapshot.provider_id;
    const replay = replayByProvider.get(providerId);
    const manifest = manifestByProvider.get(providerId);
    if (manifest === undefined) throw new Error(`Pricing provider ${providerId} is not configured`);
    if (replay === undefined || !replayUsesCurrentExtractors(replay, manifest)) {
      partitions.set(providerId, acceptedPartition(providerId, replay === undefined));
      preservedProviders.push(providerId);
      continue;
    }

    tasks.push({
      providerId,
      acceptedPartitionHash: providerPricingPartitionHash(acceptedPartition(providerId, false)),
      snapshot: providerSnapshot,
      sources: replaySources(replay, manifest, providerSnapshot, current),
      models: current.catalog.models.filter(({ provider_id }) => provider_id === providerId),
      categoricalLabels: manifest.pricingCategoricalLabels,
    });
  }

  for (const { providerId, partition } of await compileProviderPricing(
    tasks
      .map((task) => ({ task, weight: compilationWeight(task) }))
      .sort((left, right) => right.weight - left.weight)
      .map(({ task }) => task),
    (providerId) => acceptedPartition(providerId, false),
  )) {
    if (partition === null) {
      const reason = `Pricing replay for ${providerId} produced nothing`;
      const accepted = acceptedPartition(providerId);
      if (accepted.snapshot.publication !== "retained") throw new Error(reason);
      partitions.set(providerId, accepted);
      preservedProviders.push(providerId);
      replayFailures.push({ provider_id: providerId, reason });
      continue;
    }
    if (adoptedTopologies.has(providerId)) {
      try {
        validateAdoptedTopology(partition);
      } catch (error) {
        if (partition.snapshot.publication !== "retained") throw error;
        const rejected = pricingCatalogSchema.parse(pricingCatalogFromPartitions([partition]));
        validatePricingCatalog(rejected, current.catalog);
        partitions.set(providerId, acceptedPartition(providerId));
        preservedProviders.push(providerId);
        replayFailures.push({
          provider_id: providerId,
          reason: (error instanceof Error ? error.message : String(error)).slice(
            0,
            pricingLimits.semanticStringBytes,
          ),
        });
        continue;
      }
    }
    partitions.set(providerId, partition);
    replayedProviders.push(providerId);
  }

  const pricing = pricingCatalogFromPartitions(
    current.pricing.data.provider_snapshots.map(({ provider_id }) => {
      const partition = partitions.get(provider_id);
      if (partition === undefined)
        throw new Error(`Pricing provider ${provider_id} has no compiled partition`);
      return partition;
    }),
  );
  const prepared = await prepareRecompiledCatalogPair(
    current,
    replayedProviders.length === 0 ? current.pricing.data : pricing,
  );
  const inferenceSources = tasks
    .filter(({ providerId }) => replayedProviders.includes(providerId))
    .flatMap(({ providerId, sources }) =>
      captureInferencePriceSources(
        sources.filter(({ source }) => {
          const replay = replayByProvider
            .get(providerId)
            ?.sources.find(({ source_id }) => source_id === source.id);
          const record = current.catalog.sources.find(({ id }) => id === source.id);
          return (
            record !== undefined &&
            replay?.content_hash === record.content_hash &&
            replay.extractor_version === record.extractor_version
          );
        }),
        current.catalog.sources,
      ),
    );
  return {
    candidate: compileInferencePriceMapping(prepared, inferenceSources, current),
    replayedProviders: replayedProviders.sort(compareUtf8),
    preservedProviders: preservedProviders.sort(compareUtf8),
    replayFailures: replayFailures.sort((left, right) =>
      compareUtf8(left.provider_id, right.provider_id),
    ),
  };
}

function compilationWeight(task: CompilationTask): number {
  return task.sources.reduce(
    (weight, { models, commercial_facts = [], pricing_inputs = [], vocabulary = [] }) =>
      weight +
      models.reduce(
        (modelWeight, model) =>
          modelWeight +
          1 +
          model.price_facts.length +
          model.raw_price_facts.length +
          (model.state_facts?.length ?? 0),
        0,
      ) +
      commercial_facts.reduce(
        (count, fact) =>
          count +
          1 +
          fact.price_facts.length +
          fact.raw_price_facts.length +
          (fact.state_facts?.length ?? 0) +
          (fact.terms?.length ?? 0),
        0,
      ) +
      pricing_inputs.length +
      vocabulary.length,
    task.models.length,
  );
}

async function compileProviderPricing(
  tasks: readonly CompilationTask[],
  acceptedPartition: (providerId: string) => ProviderPricingPartition,
): Promise<Extract<CompilationTaskResult, { partition: unknown }>[]> {
  return runWorkerPool(
    tasks,
    new URL("./pricing-compilation-worker.ts", import.meta.url),
    (message, task) => {
      const result = compilationResult(message, task);
      if ("acceptedPartitionHash" in result) {
        if (result.acceptedPartitionHash !== task.acceptedPartitionHash)
          throw new Error("Pricing compilation worker returned the wrong accepted partition hash");
        return { providerId: task.providerId, partition: acceptedPartition(task.providerId) };
      }
      if (result.partition === null) return result;
      const previous = acceptedPartition(task.providerId);
      const books = new Map(previous.books.map((book) => [book.id, book]));
      // Drop equivalent worker copies at receipt, before the pool retains results
      // from other providers. Compare full values, including evidence and metadata.
      return {
        ...result,
        partition: {
          ...result.partition,
          vocabulary: reuseEqual(result.partition.vocabulary, previous.vocabulary),
          snapshot: reuseEqual(result.partition.snapshot, previous.snapshot),
          model_dispositions: reuseEqual(
            result.partition.model_dispositions,
            previous.model_dispositions,
          ),
          books: result.partition.books.map((book) => reuseEqual(book, books.get(book.id))),
        },
      };
    },
  );
}

function reuseEqual<T>(value: T, previous: T | undefined): T {
  return previous !== undefined && isDeepStrictEqual(value, previous) ? previous : value;
}

function compilationResult(
  message: unknown,
  task: CompilationTask,
): Exclude<CompilationTaskResult, { error: string }> {
  if (!isCompilationTaskResult(message) || message.providerId !== task.providerId)
    throw new Error("Pricing compilation worker returned an invalid result");
  if ("partition" in message || "acceptedPartitionHash" in message) return message;
  throw new Error(message.error);
}

function isCompilationTaskResult(value: unknown): value is CompilationTaskResult {
  if (
    value === null ||
    typeof value !== "object" ||
    !("providerId" in value) ||
    typeof value.providerId !== "string"
  )
    return false;
  return (
    ("partition" in value && typeof value.partition === "object") ||
    ("acceptedPartitionHash" in value && typeof value.acceptedPartitionHash === "string") ||
    ("error" in value && typeof value.error === "string")
  );
}

function replayUsesCurrentExtractors(
  replay: PricingReplayProvider,
  manifest: ProviderManifest,
): boolean {
  const configured = new Map(manifest.sources.map((source) => [source.id, source]));
  return replay.sources.every((source) => {
    const current = configured.get(source.source_id);
    return current === undefined || current.extractorVersion === source.extractor_version;
  });
}

function replaySources(
  replay: PricingReplayProvider,
  manifest: ProviderManifest,
  snapshot: ProviderPricingSnapshot,
  current: CatalogPairData,
): ParsedPricingSource[] {
  const manifestSources = new Map(manifest.sources.map((source) => [source.id, source]));
  const catalogSources = new Map(current.catalog.sources.map((source) => [source.id, source]));
  const replaySourceIds = new Set(replay.sources.map(({ source_id }) => source_id));
  const missingRequired = manifest.sources
    .filter(isRequiredPricingSource)
    .find(({ id }) => !replaySourceIds.has(id));
  if (missingRequired !== undefined)
    throw new Error(`Pricing replay is missing required source ${missingRequired.id}`);

  return replay.sources.map((source) => {
    const configured = manifestSources.get(source.source_id);
    if (
      configured === undefined ||
      (!isPricingDependencySource(configured) && source.inference_prices === undefined)
    )
      throw new Error(`Pricing replay source ${source.source_id} is not configured for pricing`);
    if (configured.access !== "public" || configured.auth !== undefined)
      throw new Error(`Pricing replay source ${source.source_id} is not public`);
    if (configured.extractorVersion !== source.extractor_version)
      throw new Error(`Pricing replay source ${source.source_id} uses a stale extractor`);
    const catalogSource = catalogSources.get(source.source_id);
    const capturedSource = snapshot.source_records?.find(({ id }) => id === source.source_id);
    if (
      capturedSource !== undefined &&
      (capturedSource.content_hash !== source.content_hash ||
        capturedSource.extractor_version !== source.extractor_version)
    )
      throw new Error(
        `Pricing replay source ${source.source_id} does not match the price snapshot`,
      );
    const facts = sourcePricingFacts(source, source.models);
    const hasClaims =
      (facts.commercial_facts?.length ?? 0) > 0 ||
      (facts.pricing_inputs?.length ?? 0) > 0 ||
      (facts.vocabulary?.length ?? 0) > 0 ||
      (facts.inference_prices?.length ?? 0) > 0 ||
      source.models.some(
        ({ pricing_state, price_facts, raw_price_facts, state_facts }) =>
          pricing_state !== "unknown" ||
          price_facts.length > 0 ||
          raw_price_facts.length > 0 ||
          (state_facts?.length ?? 0) > 0,
      );
    if (catalogSource === undefined) {
      if (hasClaims)
        throw new Error(`Pricing replay source ${source.source_id} is absent from the catalog`);
    } else if (
      catalogSource.provider_id !== replay.provider_id ||
      catalogSource.extractor_version !== source.extractor_version ||
      (snapshot.publication === "fresh" && catalogSource.content_hash !== source.content_hash)
    ) {
      throw new Error(`Pricing replay source ${source.source_id} does not match the catalog`);
    }
    return { source: configured, models: source.models, ...facts };
  });
}

function pricingCatalogFromPartitions(
  partitions: readonly ProviderPricingPartition[],
): PricingCatalog {
  if (partitions.length === 0) return emptyPricingCatalog();
  return {
    provider_vocabularies: partitions
      .map(({ vocabulary }) => vocabulary)
      .sort((left, right) => compareUtf8(left.provider_id, right.provider_id)),
    provider_snapshots: partitions
      .map(({ snapshot }) => snapshot)
      .sort((left, right) => compareUtf8(left.provider_id, right.provider_id)),
    model_dispositions: partitions
      .flatMap(({ model_dispositions }) => model_dispositions)
      .sort((left, right) => compareUtf8(left.model_ref, right.model_ref)),
    books: partitions
      .flatMap(({ books }) => books)
      .sort((left, right) => compareUtf8(left.id, right.id)),
  };
}

function validateCompilationBinding(
  snapshot: PricingCompilationSnapshot,
  candidate: Pick<CatalogPairData, "pricing">,
): void {
  if (
    snapshot.core_catalog_version !== candidate.pricing.core_catalog_version ||
    snapshot.core_data_sha256 !== candidate.pricing.core_data_sha256
  )
    throw new Error("Pricing compilation input does not match the accepted catalog core");

  const acceptedProviders = new Set(
    candidate.pricing.data.provider_snapshots.map(({ provider_id }) => provider_id),
  );
  const unexpected = snapshot.providers.find(
    ({ provider_id }) => !acceptedProviders.has(provider_id),
  );
  if (unexpected !== undefined)
    throw new Error(`Pricing compilation provider ${unexpected.provider_id} is not accepted`);
}

function assertSortedUnique<T>(
  values: readonly T[],
  key: (value: T) => string,
  label: string,
  context: z.core.$RefinementCtx,
  path: PropertyKey[] = ["providers"],
): void {
  let previous: string | undefined;
  for (const [index, value] of values.entries()) {
    const current = key(value);
    if (previous !== undefined && compareUtf8(previous, current) >= 0)
      context.addIssue({
        code: "custom",
        path: [...path, index],
        message: `${label} must be sorted and unique`,
      });
    previous = current;
  }
}
