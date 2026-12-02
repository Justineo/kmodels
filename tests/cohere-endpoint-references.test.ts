import { readFile } from "node:fs/promises";
import { expect, it } from "vite-plus/test";
import { parseSource } from "../src/catalog/adapters.ts";
import { manifests } from "../src/catalog/manifests.ts";
import type { PricingReconciliationItem } from "../src/catalog/pricing-reconciliation.ts";
import { cohereInferenceBundle } from "./cohere-inference-fixture.ts";

async function parseReferences(change = (body: string) => body) {
  const manifest = manifests.find(({ provider }) => provider.id === "cohere");
  const source = manifest?.sources.find(({ id }) => id === "cohere-models");
  if (!manifest || !source) throw new Error("Missing Cohere model source");
  const bundle = await cohereInferenceBundle();
  for (const [path, file] of [
    ["/reference/create-embed-job.md", "create-embed-job-linked-models.md"],
    ["/v1/reference/generate.md", "generate-linked-models.md"],
    ["/reference/embed.md", "embed.md"],
    ["/reference/chat.md", "chat.md"],
  ]) {
    const body = await readFile(new URL(`./fixtures/cohere/${file}`, import.meta.url), "utf8");
    bundle.documents.push({ url: `https://docs.cohere.com${path}`, body: change(body) });
  }
  const findings: PricingReconciliationItem[] = [];
  const { models } = parseSource({
    provider: { ...manifest.provider, source_ids: manifest.sources.map(({ id }) => id) },
    source,
    body: JSON.stringify(bundle),
    observedAt: "2026-12-02T00:00:00.000Z",
    onPricingReconciliation: (item) => findings.push(item),
  });
  return {
    modelsWithEndpoint: (path: string) =>
      models
        .filter(({ api_endpoints }) => api_endpoints?.some((endpoint) => endpoint.path === path))
        .map(({ model_id }) => model_id)
        .sort(),
    listDrift: findings
      .filter(({ reason_code }) => reason_code === "endpoint_model_list_drift")
      .map(({ sample }) => sample),
  };
}

it("uses explicit model-row links when Cohere endpoint requests no longer enumerate model IDs", async () => {
  const { modelsWithEndpoint, listDrift } = await parseReferences();
  expect(listDrift).toEqual([]);
  expect(modelsWithEndpoint("v1/embed-jobs")).toEqual([
    "embed-english-light-v3.0",
    "embed-english-v3.0",
    "embed-multilingual-light-v3.0",
    "embed-multilingual-v3.0",
    "embed-v4.0",
  ]);
  expect(modelsWithEndpoint("v1/generate")).toEqual([]);
  expect(modelsWithEndpoint("v2/chat")).toContain("command");
  expect(modelsWithEndpoint("v2/embed")).toContain("embed-v4.0");
});

it("still reports drift if the expected link is outside the model field or points elsewhere", async () => {
  const { modelsWithEndpoint, listDrift } = await parseReferences((body) =>
    body
      .replace(
        "- `model` (string, required) — ID of one of the available [Embedding models]",
        "- `description` (string, optional) — ID of one of the available [Embedding models]",
      )
      .replace(
        "[Cohere models](https://docs.cohere.com/docs/models)",
        "[Cohere models](https://example.com/docs/models)",
      ),
  );
  expect(listDrift).toEqual(["/reference/create-embed-job.md", "/v1/reference/generate.md"]);
  expect(modelsWithEndpoint("v1/embed-jobs")).toEqual([]);
  expect(modelsWithEndpoint("v1/generate")).toEqual([]);
});
