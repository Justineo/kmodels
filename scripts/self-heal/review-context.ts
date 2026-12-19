import { z } from "zod";
import { readFile, writeFile } from "node:fs/promises";
import { gunzipSync } from "node:zlib";
import { sha256 } from "../../src/catalog/io.ts";
import {
  readCompressedProfileAsset,
  readPublishedAssetProfile,
} from "../../src/catalog/published-assets.ts";
import { join } from "node:path";
import { readPublishedExport } from "../catalog-snapshot.ts";
import { providerTasks } from "../../src/catalog/task.ts";
import { modelRouteSchema, taskEvidenceSchema } from "../../src/catalog/schema.ts";
import { reviewedPublicSource } from "../../src/catalog/public-evidence.ts";
import type { Review } from "../semantic-contract.ts";

type Finding = Review["findings"][number];
export function contextClaim(
  f: Finding,
  row: Record<string, unknown>,
  variant: Record<string, unknown> | undefined,
) {
  const field = /^official\.(context (?:window|length))$/i.exec(f.source)?.[1];
  const literal = field && row[field];
  // A literal on the model card cannot satisfy a request for a structured numeric field.
  if (
    typeof literal !== "string" ||
    literal.length > 400 ||
    !/^(?:published\.0\.)?limits$/.test(f.target) ||
    !/\b(?:equivalent|field|public representation)\b/i.test(f.counterevidence) ||
    /machine.readable|structured|numeric field/i.test(f.counterevidence)
  )
    return;
  const request =
    /^(\d+)(k)?(?: tokens)? per[ -]request\s*\/\s*\d+k?(?: tokens)? per[ -]\w+$/i.exec(literal);
  const limits = z
    .object({ context_tokens: z.number().int().positive() })
    .safeParse(variant?.limits).data;
  if (request && limits && Number(request[1]) * (request[2] ? 1000 : 1) === limits.context_tokens)
    return literal;
}
type Alternative =
  | string
  | { instances: string[] }
  | { task: string; source: string; route?: string };

// Compact variants omit deployment profiles and raw task evidence. Only literal
// claims whose counterexample allows another representation can use this path.
export function alternateClaim(
  f: Finding,
  row: Record<string, unknown>,
  variant: Record<string, unknown>,
  guide: string,
  source: string,
): Alternative | undefined {
  if (row.id !== f.model_id) return;
  const context = contextClaim(f, row, variant);
  if (context) return context;
  const field = f.source.replace(/^official\./, "");
  if (
    f.target === "availability" &&
    /^Supported (?:Inference )?Instance Types$/i.test(field) &&
    /\b(?:deployment|elsewhere|other catalog field)\b/i.test(f.counterevidence)
  ) {
    const native = row[field];
    if (typeof native !== "string") return;
    const instances = native.split(/,\s*/);
    if (instances.every((s) => /^[a-z0-9]+(?:\.[a-z0-9-]+)+$/i.test(s))) return { instances };
    return;
  }
  if (
    !/^tasks(?:\.[\w-]+)?$/.test(f.target) ||
    !/\b(?:taxonomy|elsewhere|separate|raw task)\b/i.test(f.counterevidence)
  )
    return;
  const owner = reviewedPublicSource(source);
  if (!owner.fields.includes("tasks")) return;
  let task = field.toLowerCase() === "task" ? row[field] : undefined;
  let route: string | undefined;
  const selector = /^inferenceProviderMapping\.([\w-]+)\.task$/.exec(field)?.[1];
  const excerpt = field === "source_excerpt.truncated_preview" && f.target.startsWith("tasks.");
  if ((selector || excerpt) && owner.fields.includes("routes") && /^\s*\[\s*\{/.test(guide)) {
    const records = z
      .array(z.object({ id: z.string(), inferenceProviderMapping: z.unknown() }))
      .safeParse(JSON.parse(guide))
      .data?.filter((r) => r.id === f.model_id);
    if (records?.length !== 1) return;
    const entries = z
      .array(
        z.object({
          provider: z.string(),
          providerId: z.string(),
          status: z.string(),
          task: z.string(),
        }),
      )
      .safeParse(records[0]?.inferenceProviderMapping).data;
    const live = entries?.filter(
      (m, index) =>
        (excerpt || String(index) === selector || m.provider === selector) &&
        m.providerId === f.model_id &&
        m.status === "live",
    );
    if (live?.length !== 1 || !live[0]) return;
    task = live[0].task;
    route = live[0].provider;
  }
  if (typeof task !== "string" || !task) return;
  const member = f.target.split(".")[1];
  if (member && member.replaceAll("_", "-") !== task) return;
  return { source, task, ...(route && { route }) };
}
const catalogSchema = z.object({
  generated_at: z.string(),
  catalog_version: z.string(),
  data: z.object({
    models: z.array(
      z.object({
        provider_id: z.string(),
        model_id: z.string(),
        id_kind: z.string(),
        uid: z.string(),
        model_card: z.object({ context_window: z.string().optional() }).optional(),
        deployment: z.unknown().optional(),
        tasks: z.unknown().optional(),
        task_evidence: z.unknown().optional(),
        routes: z.unknown().optional(),
      }),
    ),
  }),
});
export function catalogContext(
  raw: unknown,
  snapshot: { generatedAt: string; coreCatalogVersion: string },
) {
  const catalog = catalogSchema.parse(raw);
  if (
    catalog.generated_at !== snapshot.generatedAt ||
    catalog.catalog_version !== snapshot.coreCatalogVersion
  )
    throw Error("Full export does not match the reviewed deployment");
  return (provider: string, id: string, uid: unknown, literal: Alternative) => {
    const variants = catalog.data.models.filter(
      (m) => m.provider_id === provider && m.model_id === id && m.id_kind === "api_id",
    );
    const model = variants.length === 1 ? variants[0] : undefined;
    if (!model || model.uid !== uid) return;
    if (typeof literal === "string")
      return model.model_card?.context_window === literal
        ? JSON.stringify({ uid, model_card: { context_window: literal } })
        : undefined;
    if ("instances" in literal) {
      const deployment = z
        .object({
          region: z.string(),
          profiles: z.array(z.object({ instance_types: z.array(z.string()) })),
        })
        .safeParse(model.deployment).data;
      if (
        deployment &&
        literal.instances.every((i) =>
          deployment.profiles.some((p) => p.instance_types.includes(i)),
        )
      )
        return JSON.stringify({
          uid,
          region: deployment.region,
          instance_types: literal.instances,
        });
      return;
    }
    const tasks = providerTasks(literal.task.toLowerCase().replaceAll(" ", "-"));
    const exported = z.array(z.string()).safeParse(model.tasks).data;
    const evidence = z.array(taskEvidenceSchema).safeParse(model.task_evidence).data;
    if (
      !tasks.length ||
      !tasks.every(
        (task) =>
          exported?.includes(task) &&
          evidence?.some(
            (e) =>
              e.source_ref === literal.source &&
              e.kind === "provider_task" &&
              e.task === task &&
              e.raw_value === literal.task,
          ),
      )
    )
      return;
    if (
      literal.route &&
      !z
        .array(modelRouteSchema)
        .safeParse(model.routes)
        .data?.some(
          (r) =>
            r.source_ref === literal.source &&
            r.provider === literal.route &&
            r.provider_model_id === id &&
            r.task === literal.task,
        )
    )
      return;
    return JSON.stringify({
      uid,
      tasks,
      raw_value: literal.task,
      route: literal.route,
      source_ref: literal.source,
    });
  };
}
const catalogFile = "catalog-index.json.gz";
function unpack(gzip: Uint8Array) {
  return gunzipSync(gzip, { maxOutputLength: 128 * 1024 * 1024 });
}

// The release can expire before the last review. Seal only the public catalog
// served by the accepted build, once in the survey and once per selected packet.
export async function sealCatalog(
  out: string,
  snapshot: Parameters<typeof catalogContext>[1],
  survey?: string,
) {
  const gzip = survey
    ? await readFile(join(survey, catalogFile))
    : readCompressedProfileAsset(await readPublishedAssetProfile("exports"), "/catalog/index.json");
  if (!gzip) return;
  const body = unpack(gzip);
  catalogContext(JSON.parse(body.toString("utf8")), snapshot);
  await writeFile(join(out, catalogFile), gzip);
  return sha256(body);
}
export async function archivedContexts(
  directory: string,
  snapshot: Parameters<typeof catalogContext>[1],
  sealed?: string,
) {
  if (sealed) {
    const data = unpack(await readFile(join(directory, "..", catalogFile)));
    if (sha256(data) !== sealed) throw Error("Changed full catalog evidence");
    return { match: catalogContext(JSON.parse(data.toString("utf8")), snapshot), hash: sealed };
  }
  const { body, hash, gzip } = await readPublishedExport(
    join(directory, "catalog-snapshot.json"),
    "catalog/index.json",
  );
  const match = catalogContext(JSON.parse(body), snapshot);
  await writeFile(join(directory, catalogFile), gzip);
  return { match, hash };
}
