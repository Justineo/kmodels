import { z } from "zod";
import { sampleDocument } from "../catalog-review.ts";
import { retrievalReferences } from "../nvidia-retrieval-contract.ts";
import { load } from "cheerio";
import { markdownProse } from "../../src/catalog/markdown.ts";
import { fetchSource } from "../../src/catalog/fetch.ts";
import {
  reviewedPublicSource,
  researchPublicSource,
  linkedPublicSource,
} from "../../src/catalog/public-evidence.ts";
import { sha256 } from "../../src/catalog/io.ts";
import { manifests, type SourceManifest } from "../../src/catalog/manifests.ts";

// Publishers serve the same reference page as HTML or Markdown. Keep the actual URL on the receipt.
export function documentKey(url: string) {
  const page = new URL(url);
  page.pathname = page.pathname.replace(/\/(?:index\.(?:html?|md))$|\.(?:html?|md)$|\/$/i, "");
  page.hash = "";
  return page.href;
}
export function repeatedDocuments(
  documents: readonly { url: string; hash: string }[],
  original: readonly { url: string; hash: string }[],
) {
  const pages = new Set(original.map((d) => documentKey(d.url))),
    hashes = new Set(original.map((d) => d.hash));
  return documents.filter((d) => {
    const page = documentKey(d.url);
    if (pages.has(page) || hashes.has(d.hash)) return true;
    pages.add(page);
    hashes.add(d.hash);
    return false;
  });
}
// Suggestions select from these published links. They never supply a fetch URL.
export function researchLinks(source: SourceManifest, body: string, terms: readonly string[]) {
  const html = /^\s*</.test(body);
  const parent = { ...source, format: html ? ("html" as const) : ("markdown" as const) };
  const links = html
    ? (() => {
        const $ = load(body);
        $("nav,footer,script,style,pre,code").remove();
        return $("a[href]")
          .toArray()
          .map((a) => [$(a).text().trim(), $(a).attr("href")]);
      })()
    : [
        ...markdownProse(body).matchAll(/(?<!!)\[([^\]\n]+)\]\(([^)\s]+)\)(?:: ([^\n]{1,400}))?/g),
      ].map((m) => [m[1], m[2], m[3]]);
  const candidates = new Map<string, { key: string; label: string; url: string; score: number }>();
  for (const [label, href, description] of links) {
    if (!href || !label || href.startsWith("#")) continue;
    let url: URL;
    try {
      url = new URL(href, source.url);
    } catch {
      continue;
    }
    if (
      url.origin !== new URL(source.url).origin ||
      url.username ||
      url.password ||
      url.hash ||
      url.search ||
      url.href === source.url ||
      /(?:logout|signout|signin|login|subscribe|delete|oauth|register|checkout|billing\/|\.zip$)/i.test(
        url.pathname,
      )
    )
      continue;
    const text = [label, url.pathname, description].join(" ").toLowerCase();
    const score = terms.reduce(
      (s, t) =>
        s +
        (t.length > 2 && text.includes(t.toLowerCase())
          ? Math.min(50, t.length) + (label.toLowerCase() === t.toLowerCase() ? 4 : 0)
          : 0),
      0,
    );
    if (score || /model|reference|specification|limits|modalit|capabilit/i.test(text))
      candidates.set(url.href, {
        key: "link-" + sha256(url.href).slice(0, 20),
        label: label.slice(0, 96),
        url: url.href,
        score,
      });
  }
  return {
    parent,
    links: [...candidates.values()]
      .sort((a, b) => b.score - a.score || a.url.localeCompare(b.url))
      .slice(0, 12),
  };
}
// An index can list product names while only the linked model cards print API IDs.
const cardSchema = z.object({
  url: z.url(),
  hash: z.string().length(64),
  body: z.string().max(1024 * 1024),
});
export const researchCards = z.array(cardSchema).max(2);
export function linkedSamples(
  source: SourceManifest,
  index: string,
  cards: z.infer<typeof researchCards>,
  ids: string[],
): ReturnType<typeof sampleDocument> {
  const { parent } = researchLinks(source, index, []);
  return cards.flatMap((card) => {
    linkedPublicSource(parent, index, card.url);
    if (sha256(card.body) !== card.hash || new URL(card.url).origin !== new URL(parent.url).origin)
      throw Error("Unbound discovery card");
    return sampleDocument(card.body, ids).map((row) => ({
      ...row,
      source_document: card.url,
      source_sha256: card.hash,
    }));
  });
}
export async function captureResearchCards(source: SourceManifest, index: string, ids: string[]) {
  const tokens = ids
    .flatMap((id) => [id, id.split("/").at(-1) ?? id])
    .filter((id) => id.length > 3);
  const { parent, links } = researchLinks(source, index, tokens);
  const cards = [];
  for (const link of links.slice(0, 2)) {
    const child = linkedPublicSource(parent, index, link.url);
    const result = await fetchSource({
      ...child,
      maxResponseBytes: Math.min(child.maxResponseBytes, 1024 * 1024),
    }).catch(() => undefined);
    if (result) cards.push({ url: child.url, hash: sha256(result.body), body: result.body });
  }
  return cards;
}
type ResearchFinding = {
  model_id: string;
  source: string;
  target: string;
  companion?: string | undefined;
  counterevidence?: string;
  document?: { key: string; url: string } | undefined;
};
export function differentOperation(f: ResearchFinding, url: string) {
  if (f.document?.key !== "nvidia-nim-retrieval/" + f.model_id) return false;
  const source = reviewedPublicSource("nvidia-nim-retrieval");
  const page = new URL(documentKey(url));
  return (
    source.allowedHosts.includes(page.hostname) &&
    source.linkedDocuments?.path.test(page.pathname) === true &&
    page.href !== documentKey(f.document.url)
  );
}
export function researchTerms(f: ResearchFinding, row?: Record<string, unknown>) {
  const field = f.source.replace(/^official\./, "");
  const literal = row?.[field];
  const members =
    typeof literal === "string" && literal.includes(",")
      ? literal
          .split(",")
          .map((v) => v.trim())
          .filter(
            (v) =>
              /^[A-Za-z][\w -]{1,40}$/.test(v) && f.counterevidence?.split(/[^\w-]+/).includes(v),
          )
      : [];
  const target = f.target.split(".").at(-1) ?? "";
  const topics = members.length
    ? members
    : [
        ...(target === "effort_control" ? ["reasoning_effort", "effort"] : target.split("_")),
        ...(field.split(".").at(-1)?.split(/[ _]/) ?? []),
      ].filter(
        (v) =>
          v.length > 2 &&
          !["excerpt", "truncated", "source", "preview", "types", "control"].includes(v),
      );
  return [f.model_id, f.model_id.split("/").at(-1) ?? "", ...topics].filter(Boolean);
}
export async function readLinkedEvidence(
  sourceId: string,
  body: string,
  f: ResearchFinding,
  seen: readonly string[] = [],
  parentUrl = reviewedPublicSource(sourceId).url,
  loadBody = (source: SourceManifest) => fetchSource(source).then((r) => r.body),
  terms = researchTerms(f),
) {
  const { parent, links } = researchLinks(researchPublicSource(sourceId, parentUrl), body, terms);
  const used = new Set(seen.map(documentKey));
  const registry =
    sourceId === "nvidia-nim-retrieval" && parentUrl === reviewedPublicSource(sourceId).url;
  const refs = registry ? retrievalReferences(body, f.model_id) : undefined;
  const available = links.filter(
    (l) =>
      !used.has(documentKey(l.url)) &&
      !differentOperation(f, l.url) &&
      (!registry || l.url === refs?.card || l.url === refs?.operation),
  );
  const link = available.find((l) => l.key === f.companion) ?? available.find((l) => l.score > 0);
  if (!link) return;
  const child = linkedPublicSource(parent, body, link.url);
  const result = await loadBody({
    ...child,
    maxResponseBytes: Math.min(child.maxResponseBytes, 1024 * 1024),
  });
  return researchDocument(link.key, child.url, result, terms);
}
export async function followLinkedEvidence(
  provider: string,
  sourceId: string,
  guide: string,
  f: Parameters<typeof readLinkedEvidence>[2],
  previous: readonly { url: string; key: string }[],
  loadIndex: (source: SourceManifest) => Promise<string>,
  card?: z.infer<typeof cardSchema>,
  terms = researchTerms(f),
) {
  const seen = [reviewedPublicSource(sourceId).url, ...previous.map((d) => d.url)];
  const read = (id: string, body: string, url?: string) =>
    readLinkedEvidence(id, body, f, seen, url, loadIndex, terms).catch(() => undefined);
  if (card) {
    seen.push(card.url);
    const child = await read(sourceId, card.body, card.url);
    if (child) return child;
  }
  const primary = await read(sourceId, guide);
  if (primary) return primary;
  const manifest = manifests.find((m) => m.provider.id === provider);
  const sources: readonly SourceManifest[] = manifest?.sources ?? [];
  const docs = manifest?.provider.docs_url;
  const indexes: SourceManifest[] = [];
  if (docs && reviewedPublicSource(sourceId).allowedHosts.includes(new URL(docs).hostname))
    indexes.push(researchPublicSource(sourceId, new URL("/llms.txt", docs).href));
  const candidates = sources
    .filter((s) => s.id !== sourceId && s.access === "public" && !s.auth && !s.headers?.length)
    .sort(
      (a, b) =>
        Number(previous.some((d) => d.key.startsWith(b.id + "/"))) -
        Number(previous.some((d) => d.key.startsWith(a.id + "/"))),
    );
  indexes.push(...candidates.slice(0, 2).map((s) => researchPublicSource(s.id, s.url)));
  for (const parent of indexes) {
    const extra = await loadIndex({
      ...parent,
      maxResponseBytes: Math.min(parent.maxResponseBytes, 1024 * 1024),
    })
      .then((body) => read(parent.id, body, parent.url))
      .catch(() => undefined);
    if (extra) return extra;
  }
}
export function researchDocument(key: string, url: string, body: string, terms: readonly string[]) {
  let text = body;
  if (/^\s*</.test(body)) {
    const $ = load(body);
    $("nav,script,style,footer").remove();
    text = $("main").text() || $("body").text();
  }
  text = text.replace(/\s+/g, " ");
  const lower = text.toLowerCase(),
    at = terms.map((t) => lower.indexOf(t.toLowerCase())).find((p) => p >= 0) ?? 0;
  const start = Math.max(0, at - 180);
  return { key, url, hash: sha256(body), excerpt: text.slice(start, start + 800) };
}
