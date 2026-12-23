import { z } from "zod";
import { fetchSource } from "../src/catalog/fetch.ts";
import { sha256 } from "../src/catalog/io.ts";
import { manifests, type SourceManifest } from "../src/catalog/manifests.ts";
import {
  linkedPublicSource,
  researchPublicSource,
  reviewedPublicSource,
} from "../src/catalog/public-evidence.ts";
import { documentRows, sampleDocument } from "./catalog-review.ts";
import { catalogCase, type CatalogReview } from "./review-registry.ts";
import { documentKey, repeatedDocuments, researchLinks } from "./self-heal/research-links.ts";

const documents = z
  .array(
    z.object({
      url: z.url(),
      source: z.string(),
      body: z.string().min(1).max(1048576),
      hash: z.hash("sha256"),
    }),
  )
  .max(4);
export type Witness = z.infer<typeof documents>[number];

// Look beyond the collector's index even when every exported ID and price is present.
// The offline verifier reconstructs the same allowlist from the recorded parent.
function candidates(kind: CatalogReview, guide: string) {
  const spec = catalogCase(kind);
  const root = reviewedPublicSource(spec.source);
  const manifest = manifests.find((m) => m.provider.id === spec.provider);
  const sources: readonly SourceManifest[] = manifest?.sources ?? [];
  const registered: SourceManifest[] = [];
  for (const s of sources) {
    if (
      s.access !== "public" ||
      s.auth ||
      s.headers?.some((h) => h.name.toLowerCase() !== "accept-language")
    )
      continue;
    if (
      s.url !== root.url &&
      (s.role === "catalog" || s.fields.includes("pricing") || /model|reference/.test(s.url))
    )
      registered.push({ ...researchPublicSource(s.id, s.url), format: s.format });
    for (const doc of s.linkedDocuments?.documents ?? []) {
      if (/pric|models?|limits|specification|capabilit/i.test(doc.id))
        registered.push(reviewedPublicSource(s.id, doc.url));
    }
  }
  const ids = documentRows(guide).rows.map((r) => r.id);
  const { parent, links } = researchLinks(root, guide, ["pricing", "prices", ...ids]);
  const seen = new Set([documentKey(root.url)]);
  const result = new Map<string, SourceManifest>();
  function add(s: SourceManifest) {
    const key = documentKey(s.url);
    if (seen.has(key) || result.size === 4) return;
    seen.add(key);
    result.set(s.url, { ...s, maxResponseBytes: Math.min(s.maxResponseBytes, 1048576) });
  }
  const relevant = registered.filter(
    (s) => !/deprecat|lifecycle|retire|changelog|release/i.test(s.url),
  );
  relevant.sort((a, b) => Number(/pric/i.test(b.url)) - Number(/pric/i.test(a.url)));
  for (const s of relevant.slice(0, 2)) add(s);
  const crawl = root.linkedDocuments;
  const card = (url: string) =>
    crawl?.path.test(new URL(url).pathname.replace(/\.md$/, "")) ?? false;
  links.sort((a, b) => Number(card(b.url)) - Number(card(a.url)));
  for (const link of /^\s*[[{]/.test(guide) ? [] : links) {
    if (result.size === 4) break;
    const child = linkedPublicSource(parent, guide, link.url);
    add(
      crawl?.requestSuffix && card(link.url) && !link.url.endsWith(crawl.requestSuffix)
        ? researchPublicSource(root.id, child.url + crawl.requestSuffix)
        : child,
    );
  }
  for (const s of relevant.slice(2)) add(s);
  const docs = manifest?.provider.docs_url;
  if (docs && root.allowedHosts.includes(new URL(docs).hostname))
    add(researchPublicSource(root.id, docs));
  return result;
}

export function witnessSamples(docs: Witness[], ids: string[]) {
  const matches = new Map<string, ReturnType<typeof sampleDocument>>();
  for (const { url, hash, body } of docs) {
    for (const row of sampleDocument(body, ids)) {
      const list = matches.get(row.id) ?? [];
      list.push({ ...row, source_document: url, source_sha256: hash });
      matches.set(row.id, list);
    }
  }
  return matches;
}

export function verifyWitnesses(kind: CatalogReview, guide: string, input: unknown) {
  const allowed = candidates(kind, guide);
  const accepted: Witness[] = [];
  const original = { url: catalogCase(kind).guide, hash: sha256(guide) };
  for (const doc of documents.parse(input)) {
    const source = allowed.get(doc.url);
    if (
      !source ||
      source.id !== doc.source ||
      Buffer.byteLength(doc.body) > source.maxResponseBytes ||
      sha256(doc.body) !== doc.hash
    )
      throw Error("Unbound first-party evidence");
    if (!repeatedDocuments([doc], [original, ...accepted]).length) accepted.push(doc);
  }
  return accepted;
}

export async function discoverWitnesses(
  kind: CatalogReview,
  guide: string,
  read = (s: SourceManifest) => fetchSource(s).then((r) => r.body),
) {
  const found = [];
  for (const s of candidates(kind, guide).values()) {
    const body = await read(s).catch(() => undefined);
    if (!body || Buffer.byteLength(body) > s.maxResponseBytes) continue;
    if (/^\s*(?:\{|\[\s*(?:\{|\]|\[|"))/.test(body)) {
      try {
        JSON.parse(body);
      } catch {
        continue;
      }
    }
    found.push({ url: s.url, source: s.id, body, hash: sha256(body) });
  }
  return verifyWitnesses(kind, guide, found);
}

export const pairedCatalog = "corroborated_catalog";
export const pairedPricing = "corroborated_pricing";
export function pairedRule(rule: string) {
  return rule === pairedCatalog || rule === pairedPricing;
}
export function readCrossCheck(kind: CatalogReview, raw: string) {
  const { guide, witnesses } = z
    .object({ guide: z.string(), witnesses: documents })
    .parse(JSON.parse(raw));
  return { guide, witnesses: verifyWitnesses(kind, guide, witnesses) };
}
