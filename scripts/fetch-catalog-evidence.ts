import { mkdir, readFile, writeFile } from "node:fs/promises";
import { join } from "node:path";
import { randomUUID } from "node:crypto";
import { z } from "zod";
import { fetchSource, fetchStateSchema } from "../src/catalog/fetch.ts";
import { sha256 } from "../src/catalog/io.ts";
import { receiptBody } from "../src/catalog/repair-receipt.ts";
import {
  hasReplayableDependencyFailures,
  summarizeDependencyFailures,
} from "../src/catalog/source-failure.ts";
import { captureAcquisition } from "../src/catalog/transport/repair-replay.ts";
import {
  linkedPublicSource,
  publicEvidenceBaseline,
  reviewedPublicSource,
  researchPublicSource,
} from "../src/catalog/public-evidence.ts";

const sourceId = process.argv[2];
if (!sourceId)
  throw new Error(
    "Usage: vp node scripts/fetch-catalog-evidence.ts SOURCE_ID [--index | FIXED_COMPANION_URL | --research URL | --linked ROOT_URL_OR_--index TARGET_URL [TARGET_URL...]]",
  );
const linked = process.argv[3] === "--linked";
const research = process.argv[3] === "--research";
const targets = linked ? process.argv.slice(5) : [];
if (linked && (process.argv[4] === undefined || targets.length < 1 || targets.length > 4))
  throw new Error("Linked evidence requires a reviewed root and one to four target URLs");
if (!linked && !research && process.argv.length > 4)
  throw new Error("Unexpected evidence arguments");
if (research && (process.argv.length !== 5 || !process.argv[4]))
  throw new Error("Research requires one exact public URL");
let source = research
  ? researchPublicSource(sourceId, process.argv[4] ?? "")
  : reviewedPublicSource(sourceId, linked ? process.argv[4] : process.argv[3]);
const linkedFrom: { source_url: string; source_hash: string; body: string }[] = [];
for (const target of targets) {
  const parent = await fetchSource(source);
  linkedFrom.push({ source_url: source.url, source_hash: sha256(parent.body), body: parent.body });
  source = linkedPublicSource(source, parent.body, target);
}
const directory = "/tmp/gh-aw/agent/catalog-evidence";
let acquisitionTrace: string | undefined;
const fetched = await (
  process.argv[3] === undefined
    ? captureAcquisition(
        source,
        [],
        () => fetchSource(source),
        (trace) => {
          acquisitionTrace = trace;
        },
        ({ dependencyFailures }) => hasReplayableDependencyFailures(dependencyFailures),
      )
    : fetchSource(source)
).catch((error: unknown) => {
  if (acquisitionTrace === undefined) throw error;
  return undefined;
});
const body = acquisitionTrace ?? fetched?.body;
if (body === undefined) throw new Error("No public source response was captured");
const hash = sha256(body);
const state = fetchStateSchema.parse(
  JSON.parse(await readFile(new URL("../data/fetch-state.json", import.meta.url), "utf8")),
);
const report = z
  .object({
    generated_at: z.iso.datetime({ offset: true }),
    providers: z.array(
      z.object({
        attempt: z
          .object({ sources: z.array(z.object({ source_id: z.string(), outcome: z.string() })) })
          .optional(),
      }),
    ),
  })
  .parse(
    JSON.parse(await readFile(new URL("../data/refresh-summary.json", import.meta.url), "utf8")),
  );
const companion = reviewedPublicSource(sourceId).linkedDocuments?.documents?.find(
  ({ url }) => url === process.argv[3],
);
const scope =
  acquisitionTrace !== undefined
    ? "acquisition"
    : research
      ? "research"
      : linked
        ? "linked"
        : process.argv[3] === "--index"
          ? "index"
          : companion === undefined
            ? "source"
            : "companion";
const stateKey = research
  ? `${sourceId}/research/${source.url}`
  : linked
    ? `${sourceId}/linked/${source.url}`
    : scope === "index"
      ? `${sourceId}/index`
      : companion === undefined
        ? sourceId
        : `${sourceId}/${companion.id}`;
const attemptOutcome =
  scope === "source" || scope === "acquisition"
    ? report.providers
        .flatMap(({ attempt }) => attempt?.sources ?? [])
        .find(({ source_id }) => source_id === sourceId)?.outcome
    : state.sources[stateKey]?.consecutiveFailures === 0
      ? "changed"
      : undefined;
const refresh = publicEvidenceBaseline(stateKey, hash, state, report.generated_at, attemptOutcome);
await mkdir(directory, { recursive: true });
// Equal source bytes can have different observation/refresh metadata. Never overwrite a receipt
// already referenced by an investigation's whole-file hash.
const path = join(directory, `${source.id}-${scope}-${hash.slice(0, 16)}-${randomUUID()}.json`);
const receipt = JSON.stringify({
  source_id: source.id,
  scope,
  source_url: source.url,
  observed_at: new Date().toISOString(),
  source_hash: hash,
  ...(linked ? { linked_from: linkedFrom } : {}),
  refresh,
  ...summarizeDependencyFailures(fetched?.dependencyFailures ?? []),
  ...(scope === "source" || scope === "acquisition" ? receiptBody(body) : { body }),
});
await writeFile(path, receipt, { flag: "wx" });
console.log(
  JSON.stringify({
    path,
    sha256: sha256(receipt),
    source_id: source.id,
    scope,
    source_url: source.url,
    source_hash: hash,
    ...(linked
      ? {
          linked_from: linkedFrom.map(({ source_url, source_hash }) => ({
            source_url,
            source_hash,
          })),
        }
      : {}),
    refresh,
    ...summarizeDependencyFailures(fetched?.dependencyFailures ?? []),
  }),
);
