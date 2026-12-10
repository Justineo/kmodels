import { load } from "cheerio";
import { manifests, type SourceManifest } from "../../src/catalog/manifests.ts";
import { reviewedPublicSource } from "../../src/catalog/public-evidence.ts";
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
