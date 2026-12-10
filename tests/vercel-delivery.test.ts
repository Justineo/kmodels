import { expect, it } from "vite-plus/test";
import { collectProvider } from "../src/catalog/collector.ts";
import { sha256 } from "../src/catalog/io.ts";
import { manifests } from "../src/catalog/manifests.ts";
import { coreCatalogVersion } from "../src/catalog/pricing-pair-transition.ts";
import { catalogModels } from "../src/catalog/publication.ts";
import { vercelInferenceBundle } from "./vercel-inference-fixture.ts";

it("publishes WebSocket speech as streaming without conflating it with realtime or other audio", async () => {
  const manifest = manifests.find(({ provider }) => provider.id === "vercel");
  const source = manifest?.sources[0];
  if (!manifest || !source) throw new Error("Missing Vercel source");
  const body = JSON.stringify(await vercelInferenceBundle());
  const at = "2026-10-30T18:30:00.000Z";
  const result = await collectProvider(
    manifest,
    undefined,
    { sources: {} },
    at,
    undefined,
    undefined,
    new Map([
      [
        source.id,
        {
          body,
          contentHash: sha256(body),
          etag: undefined,
          lastModified: undefined,
          dependencies: [],
        },
      ],
    ]),
  );
  expect(result.attempt.outcome).toBe("accepted");
  const published = catalogModels({
    catalog_version: coreCatalogVersion([result.provider]),
    generated_at: at,
    providers: [result.provider],
    models: result.models,
    sources: result.sources,
    coverage: [result.coverage],
    warnings: result.warnings,
  });
  for (const [id, modes] of [
    ["elevenlabs/eleven-flash-v2.5", ["streaming"]],
    ["elevenlabs/eleven-v3-conversational", ["streaming"]],
    ["elevenlabs/scribe-v2-realtime", ["realtime"]],
    ["openai/gpt-realtime-2", ["realtime"]],
    ["elevenlabs/music-v2", undefined],
  ] as const) {
    const variant = published.providers.vercel?.models
      .find(({ model_id }) => model_id === id)
      ?.variants.find(({ id_kind }) => id_kind === "api_id");
    expect(variant, id).toBeDefined();
    expect(variant?.delivery_modes, id).toEqual(modes);
  }
  expect(
    result.models.find(({ model_id }) => model_id === "elevenlabs/eleven-flash-v2.5")
      ?.delivery_mode_evidence,
  ).toEqual([
    {
      mode: "streaming",
      source_ref: source.id,
      namespace: "vercel.tag",
      raw_value: "websocket-speech",
      kind: "capability",
    },
  ]);
}, 30_000);
