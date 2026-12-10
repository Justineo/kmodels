import { mkdtemp, writeFile } from "node:fs/promises";
import { spawnSync } from "node:child_process";
import { tmpdir } from "node:os";
import { join, resolve } from "node:path";
import { gzipSync } from "node:zlib";
import { z } from "zod";
import { fetchSource } from "../src/catalog/fetch.ts";
import { cases, type AuditKind } from "./publication-audits.ts";
import { confirmProducerGuide } from "./audit-publication.ts";
import { previousCardModelIds } from "../src/catalog/collector.ts";
import { maxReplayInputBytes } from "../src/catalog/acquisition-budget.ts";
import { sha256 } from "../src/catalog/io.ts";
import { manifests, type SourceManifest } from "../src/catalog/manifests.ts";
import { receiptBody, readRepairReceipt } from "../src/catalog/repair-receipt.ts";
import { catalogSchema } from "../src/catalog/schema.ts";
import { providerReplayId } from "../src/catalog/transport/provider-replay.ts";
import { readPublishedCatalog } from "./catalog-snapshot.ts";
import { assembleProviderEvidence } from "./replay-catalog-evidence.ts";
import { runGit } from "./self-heal/runtime.ts";

// Only maintainers run this command on a reviewed revision. Its receipts have a
// distinct scope so scheduled triage cannot select them as original refresh evidence.
const root = resolve(import.meta.dirname, "..");
function reviewedRevision() {
  if (runGit(["status", "--porcelain"], root).trim())
    throw new Error("Use a clean checkout of the reviewed commit");
  return runGit(["rev-parse", "HEAD"], root).trim();
}

export async function captureProviderInputs(
  providerId: string,
  consumer?: { kind: AuditKind; guide: string; rules?: string[] },
) {
  const manifest = manifests.find(({ provider }) => provider.id === providerId);
  if (!manifest || (consumer && cases[consumer.kind].provider !== providerId))
    throw new Error("Unknown provider for this investigation");
  const sources: readonly SourceManifest[] = manifest.sources;
  for (const source of sources) {
    if (source.optional && source.access !== "public") continue;
    if (
      source.access !== "public" ||
      source.auth ||
      (consumer
        ? source.transport &&
          !["nvidia-nim-cards", "dashscope-pricing", "vercel-models"].includes(
            source.transport.kind,
          )
        : source.transport || !source.linkedDocuments) ||
      source.headers?.some(({ name }) => name.toLowerCase() !== "accept-language")
    )
      throw new Error("Unsupported public provider input: " + source.id);
  }
  const { pointer, body: catalogBody } = await readPublishedCatalog(
    join(root, "data", "catalog-snapshot.json"),
  );
  const catalog = catalogSchema.parse(JSON.parse(catalogBody));
  const previous = {
    catalog_version: catalog.catalog_version,
    generated_at: catalog.generated_at,
    providers: catalog.providers.filter((p) => p.id === providerId),
    models: catalog.models.filter((m) => m.provider_id === providerId),
    sources: catalog.sources.filter((s) => s.provider_id === providerId),
    coverage: catalog.coverage.filter((c) => c.provider_id === providerId),
    warnings: [],
  };
  const started = new Date().toISOString();
  const inputs = [];
  let bytes = Buffer.byteLength(JSON.stringify(previous));
  for (const source of sources) {
    const result =
      source.access === "public"
        ? await fetchSource(source, undefined, previousCardModelIds(source, previous.models))
        : null;
    if (result?.dependencyFailures?.length)
      throw new Error("Incomplete review input: " + source.id);
    bytes += Buffer.byteLength(result?.body ?? "");
    if (bytes > maxReplayInputBytes) throw new Error("Provider inputs exceed replay limit");
    if (consumer && result && source.id === cases[consumer.kind].source)
      confirmProducerGuide(consumer.kind, source, result.body, consumer.guide, consumer.rules);
    inputs.push({ id: source.id, url: source.url, result });
  }
  const body = JSON.stringify({
    version: 1,
    provider_id: providerId,
    previous,
    sources: inputs,
    consumer,
  });
  return { pointer, manifest, started, body };
}

async function capture(providerId: string) {
  const revision = reviewedRevision();
  const { pointer, manifest, started, body } = await captureProviderInputs(providerId);
  if (reviewedRevision() !== revision) throw new Error("Reviewed checkout changed during capture");
  const receipt = gzipSync(
    JSON.stringify({
      scope: "provider_review",
      catalog_snapshot_sha256: pointer.sha256,
      revision,
      started_at: started,
      observed_at: new Date().toISOString(),
      source_id: providerReplayId(providerId),
      source_url: manifest.provider.homepage,
      source_hash: sha256(body),
      ...receiptBody(body),
    }),
  );
  const path = join(await mkdtemp(join(tmpdir(), "kmodels-provider-review-")), "review.json.gz");
  await writeFile(path, receipt, { flag: "wx" });
  return { path, sha256: sha256(receipt), revision };
}

export async function replayReview(path: string, hash: string) {
  const revision = reviewedRevision();
  const { raw, value } = await readRepairReceipt(path);
  if (sha256(raw) !== hash) throw new Error("Review file hash mismatch");
  const receipt = z
    .object({
      scope: z.literal("provider_review"),
      revision: z.literal(revision),
      source_id: z.string(),
    })
    .passthrough()
    .parse(value);
  const {
    report: replay,
    result,
    manifest,
    previous,
  } = await assembleProviderEvidence(receipt.source_id, { ...receipt, scope: "provider" });
  const requiresPricing = manifest.sources.some(
    (source: SourceManifest) => source.access === "public" && source.fields.includes("pricing"),
  );
  if (
    replay.assembly.outcome !== "accepted" ||
    replay.assembly.pricing === "failed" ||
    (requiresPricing && replay.assembly.pricing !== "accepted") ||
    !result.models.length ||
    replay.assembly.failed_sources.length ||
    Object.keys(replay.assembly.issues).length
  )
    throw new Error(JSON.stringify(replay.assembly));
  const summarize = ({
    uid,
    status,
    retired_at,
    api_endpoints,
  }: (typeof result.models)[number]) => ({
    uid,
    status,
    retired_at,
    endpoints: api_endpoints?.map(({ name, path }) => [name, path]) ?? [],
  });
  const remaining = new Map(previous?.models.map((model) => [model.uid, summarize(model)]));
  const changes = [];
  for (const model of result.models) {
    const before = remaining.get(model.uid);
    const after = summarize(model);
    remaining.delete(model.uid);
    if (JSON.stringify(before) !== JSON.stringify(after)) changes.push({ before, after });
  }
  return {
    revision,
    ...replay,
    model_changes: changes,
    removed_models: [...remaining.values()],
    pricing_terms: result.coverage.pricing_term_count,
    sources: result.attempt.sources.map(({ source_id, outcome, pricing_reconciliation }) => ({
      source_id,
      outcome,
      pricing_reconciliation,
    })),
  };
}

if (process.argv[1] && resolve(process.argv[1]) === import.meta.filename) {
  const [command, first, second, extra] = process.argv.slice(2);
  if (command === "capture" && first && second === undefined)
    console.log(JSON.stringify(await capture(first)));
  else if (command === "verify" && first && second && extra === undefined) {
    const child = [
      process.execPath,
      "--input-type=module",
      "-e",
      `import { replayReview } from ${JSON.stringify(import.meta.url)}; console.log(JSON.stringify(await replayReview(process.argv[1], process.argv[2])))`,
      "--",
      first,
      second,
    ];
    const isolated =
      process.platform === "darwin"
        ? spawnSync("sandbox-exec", ["-p", "(version 1)(allow default)(deny network*)", ...child], {
            stdio: "inherit",
          })
        : spawnSync("unshare", ["--user", "--map-root-user", "--net", "--", ...child], {
            stdio: "inherit",
          });
    if (isolated.error) throw isolated.error;
    process.exitCode = isolated.status ?? 1;
  } else
    throw new Error("Usage: review-provider-discovery.ts capture PROVIDER | verify RECEIPT SHA256");
}
