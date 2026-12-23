import { expect, it } from "vite-plus/test";
import { manifests } from "../src/catalog/manifests.ts";
import { recognizeVercelDiscovery, vercelListSchema } from "../src/catalog/vercel-discovery.ts";
import { parseVercelCatalog } from "../src/catalog/vercel.ts";
import { vercelInferenceBundle } from "./vercel-inference-fixture.ts";

// Reviewed excerpts from the public model index.
const auto = {
  id: "vercel/auto",
  object: "model",
  created: 1795564800,
  owned_by: "vercel",
  name: "Auto",
  description:
    "Vercel's auto router. A decision model rates each request, and the router picks the member that fits it best.",
  type: "language",
  models: ["google/gemini-4-neon", "openai/gpt-6.2-sol", "google/gemini-helium"],
  kind: "router",
  context_window: 872000,
  max_tokens: 128000,
  modalities: { input: ["text", "image", "pdf"], output: ["text"] },
};

const helium = {
  id: "google/gemini-helium",
  object: "model",
  created: 1755815280,
  released: 1797552000,
  owned_by: "google",
  name: "Gemini Helium",
  description:
    "Gemini Helium is Google's fast multimodal model for reasoning, coding, and agentic workflows, succeeding Gemini 4 Hydrogen. It supports understanding text, images, video, and documents, with tool calling, structured outputs, and grounding with Google Search.",
  type: "language",
  modalities: { input: ["text", "image", "pdf", "video"], output: ["text"] },
  supported_specifications: ["v2", "v3", "v4"],
  pricing: { input: "0.0000015", output: "0.0000075" },
};

async function modelIndex() {
  const manifest = manifests.find(({ provider }) => provider.id === "vercel");
  const source = manifest?.sources.find(({ id }) => id === "vercel-models");
  const extractor = source?.extractor;
  if (!manifest || !source || extractor?.kind !== "vercel-catalog")
    throw new Error("Missing Vercel model source");
  const bundle = await vercelInferenceBundle();
  const list = vercelListSchema.parse(JSON.parse(bundle.index.body));
  return { manifest, source, extractor, bundle, list };
}

it("keeps Auto without inventing a release date or inheriting the member's prices", async () => {
  const { manifest, source, bundle, list } = await modelIndex();
  list.data.push(auto, helium);
  bundle.index.body = JSON.stringify(list);
  const result = parseVercelCatalog({
    provider: { ...manifest.provider, source_ids: [source.id] },
    source,
    body: JSON.stringify(bundle),
    observedAt: "2026-12-23T00:00:00Z",
  });
  const router = result.models.find(({ model_id }) => model_id === auto.id);
  expect(router).toMatchObject({
    pricing_state: "unknown",
    price_facts: [],
    raw_price_facts: [],
  });
  expect(router?.release_date).toBeUndefined();
  const member = result.models.find(({ model_id }) => model_id === helium.id);
  expect(member?.pricing_state).toBe("numeric");
  expect(member?.price_facts).toEqual(
    expect.arrayContaining([
      expect.objectContaining({
        meter: "input_text",
        raw_price: helium.pricing.input,
        raw_unit: "token",
        price: "1.5",
        unit: "million_tokens",
        conditions: { service_tier: "standard" },
      }),
      expect.objectContaining({
        meter: "output_text",
        raw_price: helium.pricing.output,
        raw_unit: "token",
        price: "7.5",
        unit: "million_tokens",
        conditions: { service_tier: "standard" },
      }),
    ]),
  );
});

it("still rejects missing ordinary pricing and malformed explicit router pricing", async () => {
  const { extractor, list } = await modelIndex();
  const { kind: _kind, ...unmarked } = auto;
  for (const row of [unmarked, { ...auto, id: helium.id }, { ...auto, pricing: null }]) {
    const body = JSON.stringify({ ...list, data: [...list.data, row] });
    expect(() => recognizeVercelDiscovery(body, extractor)).toThrow(
      /Vercel model index contract mismatch: .* at \/data\/\*\/pricing/,
    );
  }
});
