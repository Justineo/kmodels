import { load } from "cheerio";

import type { SourceManifest } from "./manifests.ts";

export function plainDocument(url: URL) {
  return (
    url.protocol === "https:" &&
    !url.username &&
    !url.password &&
    !url.port &&
    !url.search &&
    !url.hash &&
    /^\/(?:[a-zA-Z0-9._~-]+\/)*[a-zA-Z0-9._~-]+$/.test(url.pathname)
  );
}
export function ownsCanonical(body: string, url: string) {
  const $ = load(body),
    canonical = $('head link[rel~="canonical"]');
  return canonical.length === 1 && canonical.attr("href") === url;
}

// Keep the original source's relative card contract. A publisher can move its directory,
// but a moved index cannot select a different site, document type or path family.
export function indexRelocation(source: SourceManifest, body: string, permanentTarget?: string) {
  const crawl = source.linkedDocuments;
  if (!crawl?.followIndexDirectory || !permanentTarget) return;
  const from = new URL(source.url),
    to = new URL(permanentTarget);
  if (
    source.access !== "public" ||
    source.auth ||
    source.transport ||
    source.headers?.some((h) => h.name.toLowerCase() !== "accept-language") ||
    crawl.indexFormat !== "html" ||
    crawl.nestedIndexes ||
    crawl.optionalDocuments ||
    crawl.requestSuffix ||
    crawl.discoverySuffix ||
    !plainDocument(from) ||
    !plainDocument(to) ||
    from.origin !== to.origin ||
    from.pathname.split("/").at(-1) !== to.pathname.split("/").at(-1) ||
    !ownsCanonical(body, to.href)
  )
    throw Error("Unverified permanent index relocation");
  const oldDirectory = new URL(".", from),
    nextDirectory = new URL(".", to);
  if (
    oldDirectory.pathname === "/" ||
    nextDirectory.pathname === "/" ||
    oldDirectory.href.startsWith(nextDirectory.href) ||
    nextDirectory.href.startsWith(oldDirectory.href)
  )
    throw Error("Ambiguous index directory relocation");
  return {
    from: from.href,
    to: to.href,
    originalPath(url: URL) {
      if (
        url.origin !== to.origin ||
        !plainDocument(url) ||
        !url.pathname.startsWith(nextDirectory.pathname)
      )
        return;
      return oldDirectory.pathname + url.pathname.slice(nextDirectory.pathname.length);
    },
  };
}
