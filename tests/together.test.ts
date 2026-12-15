import { describe, expect, it } from "vite-plus/test";
import { parseSource } from "../src/catalog/adapters.ts";
import { manifests } from "../src/catalog/manifests.ts";
import { togetherCatalogIds } from "../src/catalog/together.ts";

// Excerpt of the bound Serverless directory: retain the navigation and one row per listed table.
const catalog = String.raw`## Models

> [card] [Chat](#chat-models)

> [card] [Vision](#vision-models)

> [card] [Audio](#audio-models)

## Chat models

| Organization | Model name | API model string | Context length | Input pricing (per 1M tokens) | Cached input pricing (per 1M tokens) | Output pricing (per 1M tokens) | Quantization | Function calling | Structured outputs |
| :- | :- | :- | :- | :- | :- | :- | :- | :- | :- |
| DeepSeek | DeepSeek V4.1 Flash | deepseek-ai/DeepSeek-V4.1-Flash | 1000000 | \$0.30 | \$0.006 | \$1.20 | FP8 | Yes | Yes |

## US-only inference

| Model | Input | Cached input | Output |
| :- | -: | -: | -: |
| DeepSeek V4.1 Flash (US-only) | \$0.375 | \$0.0075 | \$1.50 |

## Vision models

| Organization | Model name | API model string | Context length | Input pricing (per 1M tokens) | Output pricing (per 1M tokens) |
| :- | :- | :- | :- | :- | :- |
| NVIDIA | NVIDIA Nemotron 3.5 Super VL | nvidia/NVIDIA-Nemotron-3.5-Super-VL | 262144 | \$0.15 | \$0.50 |

## Audio models

| Organization | Modality | Model name | Model string for API | Pricing |
| :- | :- | :- | :- | :- |
| Cartesia | Text-to-Speech | Cartesia Sonic | cartesia/sonic | \$65.00 per 1M chars |`;

function parse(body: string) {
  const manifest = manifests.find(({ provider }) => provider.id === "together");
  const source = manifest?.sources.find(({ id }) => id === "together-serverless");
  if (manifest === undefined || source === undefined) throw new Error("Missing Together source");
  return parseSource({
    provider: { ...manifest.provider, source_ids: [source.id] },
    source,
    observedAt: "2026-12-15T04:03:45.349Z",
    body: JSON.stringify({
      index: { url: source.url, body },
      documents: [
        {
          url: "https://docs.together.ai/docs/deprecations.md",
          body: [
            "## Active model redirects",
            "| Original model | Redirects to |",
            "| - | - |",
            "| Example/Old | Example/New |",
            "## Scheduled deprecations",
            "| Removal date | Model | Recommended replacement |",
            "| - | - | - |",
            "| 2026-12-31 | Example/Offline | - |",
            "## Deprecation history",
            "### Inference",
            "| Removal date | Model |",
            "| - | - |",
            "| 2026-12-01 | `Example/Retired` |",
          ].join("\n"),
        },
        {
          url: "https://docs.together.ai/docs/inference/batch/overview.md",
          body: [
            "## Supported models",
            "### Discounted models",
            "Selected serverless models run at 50% off batch rates:",
            "| Model ID |",
            "| - |",
            "| `openai/whisper-large-v3` |",
          ].join("\n"),
        },
      ],
    }),
  });
}

describe("Together Serverless directory without image and video sections", () => {
  it("admits only the listed models and keeps their rates and routes", () => {
    const { models } = parse(catalog);
    const ids = new Set([
      "deepseek-ai/DeepSeek-V4.1-Flash",
      "nvidia/NVIDIA-Nemotron-3.5-Super-VL",
      "cartesia/sonic",
    ]);
    expect(togetherCatalogIds(catalog)).toEqual(ids);
    expect(new Set(models.map(({ model_id }) => model_id))).toEqual(ids);
    const chat = models.find(({ model_id }) => model_id === "deepseek-ai/DeepSeek-V4.1-Flash");
    expect(chat?.price_facts.filter(({ meter }) => meter === "input_text")).toMatchObject([
      { price: "0.30", unit: "million_tokens", conditions: { endpoint: "api.together.ai" } },
      { price: "0.375", unit: "million_tokens", conditions: { endpoint: "us-api.together.ai" } },
    ]);
    expect(models.find(({ model_id }) => model_id === "cartesia/sonic")).toMatchObject({
      api_endpoints: [{ path: "/v1/audio/speech" }],
      price_facts: [{ meter: "input_text", price: "65.00", unit: "million_characters" }],
    });
  });

  it.each([
    [
      catalog.replace("## Chat models", "> [card] [Image](#image-models)\n\n## Chat models"),
      /omitted Image models/,
    ],
    [catalog.replace("> [card] [Audio](#audio-models)", ""), /omitted Image models/],
    [`${catalog}\n\n## Video models\n\nUnrecognized table format`, /Expected a Markdown table/],
    [`${catalog}\n\n## Image models\n\n## Image models`, /omitted Image models/],
    [catalog.replace("## Audio models", "## Other models"), /omitted Audio models/],
  ])("rejects broken directory contracts (case %#)", (body, error) => {
    expect(() => parse(body)).toThrow(error);
    expect(() => togetherCatalogIds(body)).toThrow(error);
  });
});
