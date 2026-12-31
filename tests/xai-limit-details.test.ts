import { expect, it } from "vite-plus/test";
import { parseSource } from "../src/catalog/adapters.ts";
import { manifests } from "../src/catalog/manifests.ts";
import { xaiInferenceBundle } from "./xai-inference-fixture.ts";

const accessNote =
  "API access is limited to selected enterprise teams during the beta. Teams without access won't see the model.";

it.each([
  [accessNote, []],
  ["The model is in beta.", ["/limit_details/card_limits/identity"]],
])(
  "requires an explicit access restriction to explain an absent card model (%s)",
  async (note, findings) => {
    const manifest = manifests.find(({ provider }) => provider.id === "xai");
    const source = manifest?.sources.find(({ id }) => id === "xai-models");
    const bundle = await xaiInferenceBundle();
    const document = bundle.documents.find(({ url }) => url === "https://docs.x.ai/llms-full.txt");
    if (!manifest || !source || !document) throw new Error("Missing xAI limit source");
    document.body += `

===/developers/grok-5-beta===
#### Models

# Grok 5 Beta

> [!NOTE]
>
> ${note}

## At a glance

| Property | Value |
|----------|-------|
| Model name | \`grok-5-beta\` |
| Modalities | Text and image input; text output |
| Context window | 576,000 tokens, covering input and output |
| Output limit | 128,000 tokens by default (includes reasoning and tool calls) |
| Reasoning | Low, medium (default), high, or max |
| APIs | [Responses API](/developers/rest-api-reference/inference/responses#create-new-response) |
`;
    const limitFindings: string[] = [];
    const { models } = parseSource({
      provider: { ...manifest.provider, source_ids: [source.id] },
      source,
      body: JSON.stringify(bundle),
      observedAt: "2026-12-31T21:02:30.472Z",
      onContractFinding: ({ diagnostics }) =>
        limitFindings.push(
          ...diagnostics
            .map(({ path }) => path)
            .filter((path) => path.startsWith("/limit_details/")),
        ),
    });
    expect(limitFindings).toEqual(findings);
    expect(models.some(({ model_id }) => model_id === "grok-5-beta")).toBe(false);
  },
);
