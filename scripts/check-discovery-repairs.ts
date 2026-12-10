import { readFile, writeFile, mkdir } from "node:fs/promises";
import { join } from "node:path";
import { isDeepStrictEqual } from "node:util";
import { z } from "zod";
import { readCollectionShard } from "../src/catalog/collection-shards.ts";
import { readBoundedJson, replayRepairEvidence } from "./replay-catalog-evidence.ts";
import { manifests } from "../src/catalog/manifests.ts";
import { fetchStateSchema } from "../src/catalog/fetch.ts";
import { sourceRefreshAttemptSchema } from "../src/catalog/refresh-attempt.ts";
import { assetPackManifestSchema } from "../src/catalog/asset-pack.ts";
import { sha256 } from "../src/catalog/io.ts";
import { collectedRelocations, incidentLedger, recoveryTargets } from "./self-heal/incidents.ts";

const json = async (p: string): Promise<unknown> => JSON.parse(await readFile(p, "utf8"));
export async function verifyShard(path: string, dir: string) {
  const shard = await readCollectionShard(path);
  for (const p of shard.batch.results)
    for (const attempt of p.attempt.sources) {
      const repair = attempt.discovery_repair;
      if (!repair) continue;
      const source = p.sources.find((s) => s.id === attempt.source_id);
      const hash = attempt.acquisition_evidence_hash;
      if (!source || !hash || !["changed", "unchanged"].includes(attempt.outcome))
        throw Error("Missing accepted source or acquisition receipt: " + attempt.source_id);
      const base = join(dir, source.id + "-" + hash);
      let context: unknown;
      try {
        context = await readBoundedJson(base + ".context.json.gz");
      } catch (err) {
        if (!(err instanceof Error && "code" in err && err.code === "ENOENT")) throw err;
      }
      const result = await replayRepairEvidence(
        source.id,
        await readBoundedJson(base + ".json.gz"),
        context,
      );
      if (
        !("discovery" in result) ||
        !isDeepStrictEqual(result.discovery?.receipt, repair) ||
        result.discovery.body_hash !== source.content_hash ||
        result.source_hash !== hash ||
        result.observed_at !== source.observed_at ||
        result.models.length !== attempt.parsed_models ||
        result.models.some((m) => !p.models.some((row) => row.uid === m.uid))
      )
        throw Error("Offline discovery or model assembly disagreed: " + source.id);
      console.log(
        JSON.stringify({
          source: source.id,
          original: repair.original_count,
          accepted: repair.accepted_count,
          models: result.models.length,
          evidence: hash,
        }),
      );
    }
}

const summary = z.object({
  generated_at: z.iso.datetime(),
  catalog_version: z.string(),
  providers: z.array(
    z.object({
      provider_id: z.string(),
      status: z.string(),
      publication: z.string(),
      pricing_publication: z.string(),
      attempt: z
        .object({
          outcome: z.string(),
          sources: z.array(sourceRefreshAttemptSchema),
          pricing: z.object({ outcome: z.string() }).optional(),
        })
        .optional(),
    }),
  ),
});
async function publication(
  dir: string,
  capture: boolean,
  deploymentRun?: string,
  history?: string,
) {
  if (deploymentRun !== undefined && !/^[1-9]\d*$/.test(deploymentRun))
    throw Error("Invalid deployment run ID");
  const report = summary.parse(await json("data/refresh-summary.json"));
  const pack = assetPackManifestSchema.parse(await json("data/export-assets.json"));
  const state = fetchStateSchema.parse(await json("data/fetch-state.json"));
  const ledger = history ? incidentLedger.parse(await json(history)) : undefined;
  const recoveries = [];
  const captured = new Set<string>();
  for (const p of report.providers) {
    const sources = p.attempt?.sources.filter((s) => s.discovery_repair) ?? [];
    const recovered =
      ledger &&
      p.status === "fresh" &&
      p.publication === "accepted" &&
      p.attempt?.outcome === "accepted" &&
      p.pricing_publication === "accepted" &&
      p.attempt.pricing?.outcome === "accepted"
        ? recoveryTargets(ledger, p.provider_id).flatMap(({ item, source, original }) => {
            const s = p.attempt?.sources.find((s) => s.source_id === source);
            const current = state.sources[source];
            return item.at < report.generated_at &&
              s?.parsed_models &&
              ["changed", "unchanged"].includes(s.outcome) &&
              current?.contentHash &&
              !original.includes(current.contentHash) &&
              current.checkedAt === report.generated_at &&
              current.lastSuccessAt === report.generated_at &&
              current.consecutiveFailures === 0
              ? [
                  {
                    kind: "source_recovery",
                    id: item.id,
                    observation: item.run,
                    source,
                    provider: p.provider_id,
                    source_hash: current.contentHash,
                    catalog_version: report.catalog_version,
                    at: report.generated_at,
                    run: deploymentRun,
                  },
                ]
              : [];
          })
        : [];
    if (!sources.length && !recovered.length) continue;
    if (
      p.publication !== "accepted" ||
      p.attempt?.outcome !== "accepted" ||
      (p.pricing_publication !== "accepted" && p.pricing_publication !== "not_observed")
    )
      throw Error("Unaccepted discovery publication: " + p.provider_id);
    const manifest = manifests.find((m) => m.provider.id === p.provider_id);
    if (!manifest) throw Error("Unregistered provider");
    for (const s of sources) {
      const repair = s.discovery_repair;
      if (
        !repair ||
        !s.acquisition_evidence_hash ||
        !s.parsed_models ||
        !["changed", "unchanged"].includes(s.outcome) ||
        !manifest.sources.some((m) => m.id === s.source_id && m.url === repair.from)
      )
        throw Error("Missing discovery source proof");
      for (const d of [
        { key: s.source_id + "/index", sha256: repair.index_sha256 },
        ...repair.documents,
      ]) {
        const current = state.sources[d.key];
        if (
          current?.lastSuccessAt !== report.generated_at ||
          current.contentHash !== d.sha256 ||
          current.consecutiveFailures !== 0
        )
          throw Error("Stale discovery evidence: " + d.key);
      }
    }
    const paths = [
      "providers/" + p.provider_id + "/models/index.json",
      "providers/" + p.provider_id + "/index.json",
    ];
    if (p.pricing_publication === "accepted")
      paths.push("pricing/lookup/providers/" + p.provider_id + ".json", "pricing/inference.json");
    const hashes: string[] = [];
    for (const path of paths) {
      const asset = pack.assets.find((a) => a.file_name === path);
      if (!asset) throw Error("Missing expected public asset: " + path);
      hashes.push(asset.source_sha256);
      const file = join(dir, path.replaceAll("/", "_"));
      if (capture) {
        if (captured.has(path)) continue;
        captured.add(path);
        const response = await fetch(new URL(path, "https://kmodels.void.app/"), {
          redirect: "error",
          signal: AbortSignal.timeout(60000),
        });
        if (!response.ok) throw Error("Published consumer returned " + response.status);
        const parts: Buffer[] = [];
        let bytes = 0;
        if (!response.body) throw Error("Empty publication");
        for await (const chunk of response.body) {
          bytes += chunk.byteLength;
          if (bytes > asset.source_length) throw Error("Oversized published asset");
          parts.push(Buffer.from(chunk));
        }
        await writeFile(file, Buffer.concat(parts));
      } else if (sha256(await readFile(file)) !== asset.source_sha256)
        throw Error("Deployed bytes differ from accepted export: " + path);
    }
    if (!capture && recovered.length) {
      z.object({
        generated_at: z.literal(report.generated_at),
        catalog_version: z.literal(report.catalog_version),
        provider: z.object({ coverage: z.object({ status: z.literal("fresh") }) }),
      }).parse(await json(join(dir, "providers_" + p.provider_id + "_index.json")));
      recoveries.push(...recovered.map((e) => ({ ...e, assets: hashes })));
    }
    if (!capture)
      console.log(
        JSON.stringify({
          provider: p.provider_id,
          catalog_version: report.catalog_version,
          generated_at: report.generated_at,
          sources: sources.map((s) => ({
            id: s.source_id,
            models: s.parsed_models,
            acquisition: s.acquisition_evidence_hash,
            original: s.discovery_repair?.original_count,
            accepted: s.discovery_repair?.accepted_count,
          })),
          published: paths,
        }),
      );
  }
  if (!capture && deploymentRun !== undefined)
    await writeFile(
      join(dir, "events.json"),
      JSON.stringify([
        ...collectedRelocations(report, deploymentRun).map((e) => ({
          ...e,
          stage: "published",
        })),
        ...recoveries,
      ]),
    );
}
if (process.argv[1] === import.meta.filename) {
  const [command, dir, path, history] = process.argv.slice(2);
  if (!dir) throw Error("Expected a directory");
  if (command === "shard" && path) await verifyShard(path, dir);
  else if (command === "capture" || command === "published") {
    await mkdir(dir, { recursive: true });
    await publication(
      dir,
      command === "capture",
      command === "published" ? path : undefined,
      command === "published" ? history : path,
    );
  } else throw Error("Unknown discovery check");
}
