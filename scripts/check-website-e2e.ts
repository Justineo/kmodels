import assert from "node:assert/strict";
import { readdir, readFile } from "node:fs/promises";
import { join, resolve } from "node:path";
import { chromium, type Browser } from "playwright";
import { preview } from "vite-plus";
import { websiteDetailChunkSchema } from "../src/catalog/website-schema.ts";
import { readWebsiteChunk } from "../src/catalog/website-pages.ts";
import { WEBSITE_DETAIL_CHUNK_MAX_BYTES } from "../src/catalog/website-core.ts";
import { readPublishedAssetProfile } from "../src/catalog/published-assets.ts";
import { pricingDownloads, verifyPages } from "./verify-pricing-delivery.ts";

const distDir = resolve("dist");

// Verify the actual built browser JS bundle graph contains zero Zod runtime code.
const assetDir = join(distDir, "assets");
const jsAssets = (await readdir(assetDir)).filter((name) => name.endsWith(".js"));
assert(jsAssets.length > 0, "Expected built JS assets in dist/assets");
for (const file of jsAssets) {
  const source = await readFile(join(assetDir, file), "utf8");
  assert(
    !/\b(?:ZodError|ZodType|ZodObject)\b/.test(source) && !source.includes("zod/v4"),
    `Built browser asset ${file} unexpectedly bundles Zod runtime code`,
  );
}

// A paged offer has a small descriptor and can be referenced by a small detail.
// Exercise its actual consumer in addition to the largest inline detail.
async function inspectorCases() {
  const { manifest } = await readPublishedAssetProfile("ui");
  const { assets } = manifest;
  const hasPages = assets.some(({ file_name }) => file_name.startsWith("ui/pages/"));
  const pages = new Map<string, string[]>();
  async function read(file: string) {
    const paths: string[] = [];
    const chunk = await readWebsiteChunk(
      await readFile(join(distDir, file)),
      (path) => {
        paths.push(path);
        return readFile(join(distDir, path));
      },
      WEBSITE_DETAIL_CHUNK_MAX_BYTES,
    );
    if (paths.length) pages.set(file, paths);
    return chunk;
  }
  if (hasPages) {
    for (const { file_name } of assets) {
      if (file_name.startsWith("ui/offers/")) await read(file_name);
    }
  }

  const cases = new Map<string, string[]>();
  const chunks = assets
    .filter(({ file_name }) => file_name.startsWith("ui/details/"))
    .sort((a, b) => b.source_length - a.source_length || a.file_name.localeCompare(b.file_name));
  for (const { file_name } of chunks) {
    const { provider_id, details } = websiteDetailChunkSchema.parse(await read(file_name));
    const first = details[0];
    assert(first, `Expected a model in ${file_name}`);
    const detailPages = pages.get(file_name) ?? [];
    if (!cases.size || (cases.size === 1 && detailPages.length))
      cases.set(first.model_ref, detailPages);
    if (!hasPages) break;
    for (const detail of details) {
      for (const [index] of detail.pricing?.offer_refs ?? []) {
        const paths = pages.get(`ui/offers/${provider_id}/${index}.json`);
        if (paths) {
          cases.set(detail.model_ref, [...detailPages, ...paths]);
          return cases;
        }
      }
    }
  }
  assert(cases.size, "Expected at least one built detail chunk");
  return cases;
}

const server = await preview({
  configFile: false,
  preview: { host: "127.0.0.1", port: 0, strictPort: false },
  build: { outDir: "dist" },
});
let browser: Browser | undefined;

try {
  const origin = server.resolvedUrls?.local[0];
  assert(origin, "Preview server did not report a local URL");
  // A server can transparently decode files even when the bytes on disk are correct.
  const { manifest } = await readPublishedAssetProfile("exports");
  for (const download of pricingDownloads(manifest))
    await verifyPages(download, (path) => fetch(new URL(path, origin)));
  browser = await chromium.launch();
  const context = await browser.newContext({ viewport: { width: 1440, height: 900 } });
  const page = await context.newPage();

  const consoleErrors: string[] = [];
  const pageErrors: string[] = [];
  page.on("console", (message) => {
    if (message.type() === "error") consoleErrors.push(message.text());
  });
  page.on("pageerror", (error) => pageErrors.push(error.message));

  await page.goto(origin, { waitUntil: "domcontentloaded" });
  const rows = page.locator("tbody tr.model-row, tbody tr.model-group-row");
  await rows.first().waitFor({ state: "visible", timeout: 15_000 });
  const headings = page.locator("thead .table-header-tooltip-trigger");
  assert.deepEqual(await headings.allInnerTexts(), ["Status", "Input", "Cache", "Output"]);
  assert.equal(await headings.and(page.locator('.tooltip-text-trigger[tabindex="0"]')).count(), 4);

  // 1. Verify search updates query string via replaceState without pushing history entries.
  const searchInput = page.locator('input[type="search"]');
  const historyBefore = await page.evaluate(() => history.length);
  await searchInput.fill("claude");
  await page.waitForFunction(() => location.search.includes("q=claude"));
  const historyAfter = await page.evaluate(() => history.length);
  assert.equal(
    historyAfter,
    historyBefore,
    "Typing in search must use replaceState rather than pushState",
  );

  // 2. Verify zero-results transition and recovery keep virtual table responsive to resize.
  await searchInput.fill("zzzz-nonexistent-kmodels-query-99999");
  await page.locator(".table-state").waitFor({ state: "visible", timeout: 10_000 });
  await searchInput.fill("");
  await rows.first().waitFor({ state: "visible", timeout: 10_000 });
  await page.setViewportSize({ width: 1440, height: 600 });
  await rows.first().waitFor({ state: "visible", timeout: 10_000 });

  const dialog = page.locator("dialog.details-dialog[open]");
  const loaded = new Set<string>();
  page.on("response", (response) => {
    if (response.status() === 200) loaded.add(new URL(response.url()).pathname);
  });
  for (const [modelRef, paths] of await inspectorCases()) {
    loaded.clear();
    await page.goto(`${origin}?m=${encodeURIComponent(modelRef)}`, {
      waitUntil: "domcontentloaded",
    });
    await dialog.locator("#modalities-heading").waitFor({ state: "visible", timeout: 15_000 });
    await dialog.locator("#pricing-heading").waitFor({ state: "visible" });
    for (const path of paths) assert(loaded.has(path), `Missing page ${path} for ${modelRef}`);
    if (paths.length) console.log(`Verified ${paths.length} deferred pages for ${modelRef}`);
    await page.keyboard.press("Escape");
    await dialog.waitFor({ state: "hidden", timeout: 10_000 });
  }

  assert.equal(consoleErrors.length, 0, `Unexpected console errors: ${consoleErrors.join("; ")}`);
  assert.equal(pageErrors.length, 0, `Unexpected page errors: ${pageErrors.join("; ")}`);
  console.log(
    "Verified built website search, result recovery, deferred details and browser bundles.",
  );
} finally {
  await browser?.close();
  server.httpServer.close();
}
