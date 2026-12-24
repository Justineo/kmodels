import { researchDocument } from "./research-links.ts";
import { z } from "zod";
import { manifests, type SourceManifest } from "../../src/catalog/manifests.ts";
import { linkedPublicSource, reviewedPublicSource } from "../../src/catalog/public-evidence.ts";
import { markdownProse } from "../../src/catalog/markdown.ts";
import { fetchSource } from "../../src/catalog/fetch.ts";
import { sha256 } from "../../src/catalog/io.ts";
import { auditCase } from "../publication-audits.ts";
import type { ReviewKind } from "../semantic-contract.ts";

export function companions(kind: ReviewKind) {
  const sources: readonly SourceManifest[] =
    manifests.find((m) => m.provider.id === auditCase(kind).provider)?.sources ?? [];
  return sources
    .filter((s) => s.access === "public" && !s.auth && !s.headers?.length)
    .flatMap((s) =>
      (s.linkedDocuments?.documents ?? []).map((d) => ({
        key: s.id + "/" + d.id,
        source: s.id,
        url: d.url,
      })),
    );
}
// Follow only an exact inventory ID's unique model link on the registered public index.
export function indexedModelCard(index: string, id: string) {
  const rows = markdownProse(index)
    .split("\n")
    .filter(
      (line) =>
        line.startsWith("|") && line.split("|").some((cell) => cell.trim() === "`" + id + "`"),
    );
  if (rows.length !== 1) return;
  const link = rows[0]?.match(/^\|\s*\[([^\]]+)\]\(([^)\s]+)\)\s*\|/);
  if (link?.[1] && link[2]) return { title: link[1], href: link[2] };
}
export async function readModelCard(id: string) {
  const parent = reviewedPublicSource(
    "cerebras-lifecycle",
    "https://inference-docs.cerebras.ai/models/overview.md",
  );
  const index = (await fetchSource(parent)).body;
  const link = indexedModelCard(index, id);
  if (!link) return;
  const url = new URL(link.href, parent.url);
  if (
    url.origin !== new URL(parent.url).origin ||
    !/^\/models\/[a-z0-9.-]+\.md$/.test(url.pathname) ||
    url.search ||
    url.hash
  )
    return;
  const child = linkedPublicSource(parent, index, url.href);
  const { body } = await fetchSource(child);
  const prose = markdownProse(body);
  const titles = [...prose.matchAll(/^# (.+)$/gm)];
  const ids = [...prose.matchAll(/^Model ID\s*\n\s*`([^`]+)`[ \t]*$/gm)];
  if (
    titles.length !== 1 ||
    titles[0]?.[1] !== link.title ||
    ids.length !== 1 ||
    ids[0]?.[1] !== id
  )
    return;
  const summaries = prose.split("\n").filter((line) => line.startsWith("Model ID: `" + id + "`. "));
  if (summaries.length !== 1 || !summaries[0]) return;
  return {
    key: "cerebras-catalog/model/" + id,
    url: child.url,
    hash: sha256(body),
    summary: summaries[0],
  };
}

const limits = z.record(z.string(), z.unknown());
const tierFields = [
  { native: "max_context_length", published: "context_tokens", label: "Context window" },
  {
    native: "max_completion_tokens",
    published: "max_output_tokens",
    label: "(?:Max|Maximum) output",
  },
];

export function tierCounterexample(
  source: string,
  target: string,
  native: unknown,
  published: unknown,
  summary: string,
  counterevidence = "",
): string | undefined {
  const grouped = source === "limits" && target === "limits";
  // A request to expose the tier itself remains a separate unresolved claim.
  if (grouped && !/\b(?:different|another|separate)\b[^.]{0,60}\btier\b/i.test(counterevidence))
    return;
  const original = limits.safeParse(native).data;
  const exported = limits.safeParse(published).data;
  const clauses = [];
  for (const field of tierFields) {
    if (!grouped && (source !== "limits." + field.native || target !== "limits." + field.published))
      continue;
    const clause = tierClause(
      field.label,
      original?.[field.native] ?? native,
      exported?.[field.published] ?? published,
      summary,
    );
    if (!clause) return;
    clauses.push(clause);
  }
  return clauses.length ? clauses.join(" ") : undefined;
}

// Both numbers must be printed with their account tiers in the same model-owned statement.
function tierClause(label: string, native: unknown, published: unknown, summary: string) {
  if (
    typeof native !== "number" ||
    typeof published !== "number" ||
    !Number.isSafeInteger(native) ||
    !Number.isSafeInteger(published) ||
    native <= 0 ||
    published <= 0 ||
    native === published
  )
    return;
  const matches = [...summary.matchAll(new RegExp("\\b" + label + ": ([^.]+)\\.", "gi"))];
  const clause = matches[0]?.[1];
  if (matches.length !== 1 || !clause) return;
  const pair =
    /^[\d,]+K tokens \(([\d,]+)\) for Free Trial and [\d,]+K tokens \(([\d,]+)\) for paid tiers and trial customers$/i.exec(
      clause,
    );
  const exact = (actual: string | undefined, value: number) =>
    actual === String(value) || actual === value.toLocaleString("en-US");
  if (exact(pair?.[1], native) && exact(pair?.[2], published)) return matches[0]?.[0];
}

export async function readCompanion(
  kind: ReviewKind,
  f: { companion?: string | undefined; model_id: string; target: string; source: string },
) {
  const doc = companions(kind).find((d) => d.key === f.companion);
  if (!doc) return;
  const source = reviewedPublicSource(doc.source, doc.url);
  const { body } = await fetchSource({
    ...source,
    maxResponseBytes: Math.min(source.maxResponseBytes, 1024 * 1024),
  });
  return researchDocument(doc.key, doc.url, body, [
    f.model_id,
    ...f.source.split(".").reverse(),
    ...f.target.split(".").reverse(),
  ]);
}
