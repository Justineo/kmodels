import { load } from "cheerio";
import { manifests, type SourceManifest } from "../../src/catalog/manifests.ts";
import { linkedPublicSource, reviewedPublicSource } from "../../src/catalog/public-evidence.ts";
import { markdownProse } from "../../src/catalog/markdown.ts";
import { fetchSource } from "../../src/catalog/fetch.ts";
import { sha256 } from "../../src/catalog/io.ts";
import { cases } from "../publication-audits.ts";
import type { ReviewKind } from "../semantic-contract.ts";

export function companions(kind: ReviewKind) {
  const sources: readonly SourceManifest[] =
    manifests.find((m) => m.provider.id === cases[kind].provider)?.sources ?? [];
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

// Both numbers must be printed with their account tiers in the same model-owned statement.
export function tierCounterexample(
  source: string,
  target: string,
  native: unknown,
  published: unknown,
  summary: string,
) {
  const label =
    source === "limits.max_context_length" && target === "limits.context_tokens"
      ? "Context window"
      : source === "limits.max_completion_tokens" && target === "limits.max_output_tokens"
        ? "(?:Max|Maximum) output"
        : undefined;
  if (
    !label ||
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
  let text = body;
  if (source.format === "html") {
    const $ = load(text);
    $("script,style,nav").remove();
    text = $("main").text() || $("body").text();
  }
  text = text.replace(/\s+/g, " ");
  const terms = [f.model_id, ...f.source.split(".").reverse(), ...f.target.split(".").reverse()];
  const lower = text.toLowerCase();
  const pos = terms.map((term) => lower.indexOf(term.toLowerCase())).find((p) => p >= 0) ?? 0;
  const start = Math.max(0, pos - 180);
  return {
    key: doc.key,
    url: doc.url,
    hash: sha256(body),
    excerpt: text.slice(start, start + 800),
  };
}
