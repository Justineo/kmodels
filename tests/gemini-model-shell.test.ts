import { beforeAll, describe, expect, it } from "vite-plus/test";
import { parseSource } from "../src/catalog/adapters.ts";
import type { LinkedBundle } from "../src/catalog/bundle.ts";
import { manifests } from "../src/catalog/manifests.ts";
import { geminiInferenceFixtures } from "./gemini-inference-fixture.ts";

const id = "gemini-live-duplex-1";
const path = `/docs/models/${id}`;
const url = `https://aistudio.google.com${path}`;
const description =
  "Full-duplex audio-visual peer on v1beta that listens, sees 1 FPS video, and speaks at once with backchannels and barge-in.";
// Reduced markup from the bound AI Studio index and the linked client-only page.
const shell = `<!doctype html><html><head>
  <link rel="canonical" href="${url}">
  <link rel="alternate" type="text/markdown" href="${path}.md">
</head><body><app-root></app-root><noscript><iframe></iframe></noscript></body></html>`;
const entry = `Gemini Live Duplex 1 — ${description}

*   *Model code* \`${id}\`
*   *Release* **v1beta (Free & Paid tiers)**
*   *API* **Live Interactions (WebRTC & WebSocket) only**
*   *Modalities* **Streaming Audio & 1 FPS Video**

[Try in AI Studio](https://aistudio.google.com/live?model=${id}) [${path}](${path})`;
const neighborPath = "/docs/models/gemini-4-live-translate";
const neighbor = `Gemini 4 Live Translate — Real-time speech-to-speech translation across 70+ languages in under two seconds, with voice replication or 2,000+ voices.

*   *Model code* \`gemini-4-live-translate\`
*   *API* **Live API (WebSocket) only**
*   *Context* **16K tokens**

[Try in AI Studio](https://aistudio.google.com/live?model=gemini-4-live-translate) [${neighborPath}](${neighborPath})`;
let bundle: LinkedBundle;
beforeAll(async () => {
  bundle = (await geminiInferenceFixtures()).catalog;
});

function model(indexEntry: string, body = shell) {
  const manifest = manifests.find(({ provider }) => provider.id === "gemini");
  const source = manifest?.sources.find(({ id }) => id === "gemini-models");
  if (!manifest || !source) throw new Error("Missing Gemini catalog source");
  const index = `> ## AI Agent Context
> https://aistudio.google.com/llms.txt

# Models

${indexEntry}

${neighbor}
`;
  const escapedIndex = index.replaceAll("&", "&amp;").replaceAll("<", "&lt;");
  return parseSource({
    provider: { ...manifest.provider, source_ids: manifest.sources.map(({ id }) => id) },
    source,
    observedAt: "2026-12-26T22:02:26.406Z",
    body: JSON.stringify({
      index: {
        url: source.url,
        body: `<!doctype html><html><body><noscript><pre>${escapedIndex}</pre></noscript></body></html>`,
      },
      documents: [...bundle.documents, { url, body }],
    }),
  }).models.find(({ model_id }) => model_id === id);
}

describe("Gemini model card without a server-rendered body", () => {
  it("recovers exact identity but does not infer card fields from index summaries", () => {
    const result = model(entry);
    expect(result).toMatchObject({
      model_id: id,
      name: "Gemini Live Duplex 1",
      description,
      modalities: { input: [], output: [] },
      limits: {},
      capabilities: { reasoning: "unknown", streaming: "unknown" },
      pricing_state: "unknown",
    });
    expect(result?.api_endpoints).toBeUndefined();
  });

  it.each([
    ["missing labeled code", entry.replace(/^\*   \*Model code\* .*\n/m, "")],
    ["mismatched code", entry.replace(`\`${id}\``, "`gemini-4-live-translate`")],
    ["mismatched link", entry.replaceAll(path, neighborPath)],
    ["duplicate index records", `${entry}\n\n${entry}`],
  ])("rejects %s even with a nearby valid entry", (_case, indexEntry) => {
    expect(() => model(indexEntry)).toThrow("Gemini model page omitted its labeled code");
  });

  it("rejects a client shell whose canonical URL points to another model", () => {
    expect(() =>
      model(entry, shell.replace(url, `https://aistudio.google.com${neighborPath}`)),
    ).toThrow("Gemini model page omitted its labeled code");
  });

  it("does not use the index to mask a rendered card missing its code", () => {
    const rendered = shell.replace(
      "<app-root></app-root>",
      '<div class="devsite-article-body"><table><tr><td>Capabilities</td><td>Thinking</td></tr></table></div>',
    );
    expect(() => model(entry, rendered)).toThrow("Gemini model page omitted its labeled code");
  });
});
