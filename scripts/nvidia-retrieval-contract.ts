import { z } from "zod";
import { markdownSection, markdownProse } from "../src/catalog/markdown.ts";
import { linkedBundleSchema, type LinkedBundle } from "../src/catalog/bundle.ts";
import {
  reviewedPublicSource,
  linkedPublicSource,
  researchPublicSource,
} from "../src/catalog/public-evidence.ts";
import { fetchSource } from "../src/catalog/fetch.ts";
import { sha256 } from "../src/catalog/io.ts";

// Independent of the candidate-editable provider extractor. A registry row alone cannot prove a modality.
const sourceId = "nvidia-nim-retrieval";
export function retrievalReferences(index: string, id: string) {
  const section = markdownSection(index, 2, "Models");
  const rows = [
    ...markdownProse(section ?? "").matchAll(
      /^\| \[([a-z0-9._-]+) \/ ([a-z0-9._-]+)\]\((https:\/\/docs\.api\.nvidia\.com\/nim\/reference\/[a-z0-9_-]+)\)\s*\| \[[^\]\n]+\]\((https:\/\/docs\.api\.nvidia\.com\/nim\/reference\/[a-z0-9_-]+-(?:infer|invoke))\)/gim,
    ),
  ].filter((m) => m[1] + "/" + m[2] === id);
  const row = rows.length === 1 ? rows[0] : undefined;
  if (row?.[3] && row[4]) return { card: row[3], operation: row[4] };
}
export async function captureOperations(ids: readonly string[]): Promise<LinkedBundle> {
  const parent = reviewedPublicSource(sourceId, "--index");
  const { body } = await fetchSource(parent);
  const documents = [];
  for (const id of new Set(ids)) {
    const href = retrievalReferences(body, id)?.operation;
    if (!href) continue;
    const linked = linkedPublicSource(parent, body, href);
    const suffix = reviewedPublicSource(sourceId).linkedDocuments?.requestSuffix;
    if (suffix !== ".md") throw Error("Unreviewed operation representation");
    const document = researchPublicSource(sourceId, linked.url + suffix);
    documents.push({ url: document.url, body: (await fetchSource(document)).body });
  }
  return { index: { url: parent.url, body }, documents };
}
const obj = z.record(z.string(), z.unknown());

export function inputEvidence(bundle: LinkedBundle, id: string) {
  const href = retrievalReferences(bundle.index.body, id)?.operation;
  if (!href || bundle.index.url !== reviewedPublicSource(sourceId).url) return;
  const docs = bundle.documents.filter((d) => d.url === href + ".md"),
    doc = docs[0];
  if (!doc || docs.length !== 1) return;
  const contents = markdownSection(doc.body, 1, "OpenAPI definition")
    ?.trim()
    .match(/^```json\r?\n([\s\S]*?)\r?\n```$/)?.[1];
  if (!contents) return;
  const route = z.object({
    servers: z.never().optional(),
    requestBody: z.object({
      content: z.object({
        "application/json": z.object({
          schema: z.object({
            properties: z.object({
              model: z.object({
                default: z.literal(id),
                example: z.literal(id).optional(),
                enum: z
                  .array(z.string())
                  .refine((values) => values.includes(id))
                  .optional(),
              }),
              input: obj,
              modality: z.unknown().optional(),
            }),
          }),
        }),
      }),
    }),
  });
  const op = z
    .object({
      servers: z
        .array(
          z.object({ url: z.string().regex(/^https:\/\/integrate\.api\.nvidia\.com\/v1\/?$/) }),
        )
        .min(1),
      paths: z.object({ "/embeddings": z.object({ servers: z.never().optional(), post: route }) }),
    })
    .safeParse(JSON.parse(contents)).data;
  if (!op) return;
  const { input, modality } =
    op.paths["/embeddings"].post.requestBody.content["application/json"].schema.properties;
  const choices = z.object({ enum: z.array(z.string()) }).safeParse(modality).data?.enum;
  const stringInput = z.union([
    z.object({ type: z.literal("string") }),
    z.object({ type: z.literal("array"), items: z.object({ type: z.literal("string") }) }),
  ]);
  const typed =
    stringInput.safeParse(input).success ||
    z.array(stringInput).min(1).safeParse(input.oneOf).success;
  const text =
    typed &&
    (modality === undefined || choices?.some((m) => m.toLowerCase() === "text")) &&
    typeof input.description === "string" &&
    /^input text to embed(?:[.!]|$)/i.test(input.description) &&
    !/\b(?:ignored|not supported|not implemented)\b/i.test(input.description);
  return {
    text: !!text,
    document: {
      key: sourceId + "/" + id,
      url: doc.url,
      hash: sha256(doc.body),
      excerpt: (
        id +
        " POST /v1/embeddings requestBody.properties.input " +
        JSON.stringify(input)
      ).slice(0, 800),
    },
  };
}
export function expectedInputs(guide: string, ids: readonly string[]) {
  const bundle = linkedBundleSchema.parse(JSON.parse(guide));
  return ids.map((id) => ({ id, text: inputEvidence(bundle, id)?.text === true }));
}
