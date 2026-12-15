import { readFile } from "node:fs/promises";
import { expect, it } from "vite-plus/test";
import { parseSource } from "../src/catalog/adapters.ts";
import { manifests } from "../src/catalog/manifests.ts";
import { reconcileCatalog } from "../src/catalog/validation.ts";
import { catalogRepairCandidates } from "../src/catalog/catalog-repair.ts";
import type { SourceContractEvidence } from "../src/catalog/source-contract.ts";

const manifest = manifests.find(({ provider }) => provider.id === "huggingface");
const source = manifest?.sources.find(({ id }) => id === "huggingface-hf-inference");
if (manifest === undefined || source === undefined) throw new Error("Missing HF Inference source");
const input = {
  provider: { ...manifest.provider, source_ids: [source.id] },
  source,
  observedAt: "2026-11-03T00:00:00.000Z",
};

it("publishes only live HF Inference mappings from the exhaustive Hub source", async () => {
  expect(source).toMatchObject({ role: "catalog", exhaustive: true });
  const body = await readFile(
    new URL("./fixtures/huggingface/hf-inference.json", import.meta.url),
    "utf8",
  );
  const result = parseSource({ ...input, body });
  expect(result.models.map(({ model_id }) => model_id)).toEqual([
    "org/model-1",
    "org/model-2",
    "org/model-3",
  ]);
  expect(result.models[0]).toMatchObject({
    status: "active",
    service_families: ["HF Inference"],
    pricing_state: "unknown",
    updated_date: "2026-07-20",
    modalities: { input: ["text"], output: ["embedding"] },
    routes: ["feature-extraction", "future-task"].map((task) => ({
      source_ref: source.id,
      provider: "hf-inference",
      provider_model_id: "org/native-model",
      status: "live",
      task,
    })),
  });
  expect(result.models[1]?.updated_date).toBeUndefined();
  expect(result.models[1]?.routes).toHaveLength(1);
  // An unfamiliar task keeps its raw route without contributing a canonical task.
  expect(result.models[0]?.tasks).toEqual(["embeddings"]);
  expect(result.models[2]).toMatchObject({
    status: "active",
    updated_date: "2026-09-12",
    tasks: ["text_generation"],
    modalities: { input: ["text"], output: ["text"] },
  });
  expect(result.models[2]?.routes?.map(({ task }) => task)).toEqual([
    "fill-mask",
    "future-task",
    "question-answering",
    "table-question-answering",
  ]);
  const [first, omitted] = result.models;
  if (first === undefined || omitted === undefined) throw new Error("Missing fixture models");
  const reconciled = reconcileCatalog([first], [first, omitted], {
    catalog: new Set([source.id]),
    exhaustive: new Set([source.id]),
    recomputed: new Set([source.id]),
  });
  expect(reconciled.map(({ model_id }) => model_id)).toEqual(["org/model-1"]);
});

it("queues new HF-owned price evidence without importing partner rates", () => {
  const mapping = {
    provider: "hf-inference",
    providerId: "org/model",
    status: "live",
    task: "text-generation",
  };
  const pricing = { input: 1, output: 2 };
  const findings: SourceContractEvidence[] = [];
  const collect = (live: unknown) => {
    const inferenceProviderMapping = [
      { ...mapping, provider: "partner", pricing },
      { ...mapping, status: "staging", pricing },
      live,
    ];
    return parseSource({
      ...input,
      body: JSON.stringify({ models: [{ id: mapping.providerId, inferenceProviderMapping }] }),
      onContractFinding: (finding) => findings.push(finding),
    });
  };
  collect({ ...mapping, performance: { requestLatencyMs: 5 }, pricing: null });
  expect(findings).toEqual([]);
  expect(collect({ ...mapping, pricing }).models[0]).toMatchObject({
    pricing_state: "unknown",
    price_facts: [],
  });
  expect(findings).toMatchObject([
    {
      disposition: "accept_with_signal",
      diagnostics: [
        {
          path: "/models/*/inferenceProviderMapping/*/pricing",
          observed: "object",
          sample_model_ids: ["org/model"],
        },
      ],
    },
  ]);
  expect(
    catalogRepairCandidates({
      schema_version: 2,
      generated_at: input.observedAt,
      providers: [
        {
          provider_id: "huggingface",
          signals: [],
          attempt: {
            outcome: "accepted",
            sources: [{ source_id: source.id, outcome: "changed", contract_findings: findings }],
          },
        },
      ],
    }),
  ).toMatchObject([{ source_id: source.id, trigger: "source_contract_change" }]);
});

it("fails a snapshot without positive mapping evidence", () => {
  const body = JSON.stringify({ models: [{ id: "org/hub-only", inferenceProviderMapping: [] }] });
  expect(() => parseSource({ ...input, body })).toThrow("Hugging Face live HF Inference models");
});
