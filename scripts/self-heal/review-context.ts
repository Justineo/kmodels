import { z } from "zod";
import { writeFile } from "node:fs/promises";
import { join } from "node:path";
import { readPublishedExport } from "../catalog-snapshot.ts";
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
    !/\bequivalent\b/i.test(f.counterevidence) ||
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
  return (provider: string, id: string, uid: unknown, literal: string) => {
    const variants = catalog.data.models.filter(
      (m) => m.provider_id === provider && m.model_id === id && m.id_kind === "api_id",
    );
    const model = variants.length === 1 ? variants[0] : undefined;
    if (model && model.uid === uid && model.model_card?.context_window === literal)
      return JSON.stringify({ uid, model_card: { context_window: literal } });
  };
}
export async function archivedContexts(
  directory: string,
  snapshot: Parameters<typeof catalogContext>[1],
) {
  const { body, hash, gzip } = await readPublishedExport(
    join(directory, "catalog-snapshot.json"),
    "catalog/index.json",
  );
  const match = catalogContext(JSON.parse(body), snapshot);
  await writeFile(join(directory, "catalog-index.json.gz"), gzip);
  return { match, hash };
}
