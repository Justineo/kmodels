import { readFile } from "node:fs/promises";
import { expect, it } from "vite-plus/test";
import { replayCatalogEvidence } from "../scripts/replay-catalog-evidence.ts";
import { sha256 } from "../src/catalog/io.ts";
import { baseModel } from "../src/catalog/model.ts";
import { providerModelSchema } from "../src/catalog/schema.ts";
import { receiptBody, unpackReceipt } from "../src/catalog/repair-receipt.ts";
import { evidenceChunkBytes, maxReplayInputBytes } from "../src/catalog/acquisition-budget.ts";
import {
  assertAcquisitionExtension,
  captureAcquisition,
  completeAcquisition,
  replayAcquisition,
  withAcquisitionResponse,
} from "../src/catalog/transport/repair-replay.ts";
import { reviewedPublicSource } from "../src/catalog/public-evidence.ts";
import { z } from "zod";

async function evidence() {
  const body = await readFile(
    new URL("./fixtures/deepseek/updates-zh.html", import.meta.url),
    "utf8",
  );
  return {
    source_id: "deepseek-updates",
    scope: "source",
    source_url: "https://api-docs.deepseek.com/zh-cn/updates",
    observed_at: "2026-10-20T05:36:32.249Z",
    source_hash: sha256(body),
    body,
  };
}

it("replays a chunked source across a split UTF-8 character and rejects incomplete, mixed and changed receipts", async () => {
  const source = await evidence();
  const body = " ".repeat(evidenceChunkBytes - 1) + "世" + source.body;
  const { body: _body, ...metadata } = source;
  const encoded = receiptBody(body);
  if (!encoded.body_chunks) throw new Error("Expected chunked receipt");
  const receipt = { ...metadata, source_hash: sha256(body), ...encoded };
  expect(replayCatalogEvidence(source.source_id, unpackReceipt(receipt)).models).toEqual(
    replayCatalogEvidence(source.source_id, source).models,
  );
  expect(() => unpackReceipt({ ...receipt, body_chunks: encoded.body_chunks.slice(1) })).toThrow(
    "Incomplete",
  );
  expect(() => unpackReceipt({ ...receipt, body: "other" })).toThrow("Ambiguous");
  expect(() => unpackReceipt({ ...receipt, body_bytes: maxReplayInputBytes + 1 })).toThrow();
  const changed = { ...receipt, ...receiptBody(body.replace("世", "界")) };
  expect(() => replayCatalogEvidence(source.source_id, unpackReceipt(changed))).toThrow("hash");
});

it("replays repeated large acquisition responses and still reads the old fixed-document request identity", async () => {
  const source = reviewedPublicSource(
    "bedrock-models",
    "https://pricing.us-east-1.amazonaws.com/offers/v1.0/aws/AmazonBedrockFoundationModels/current/index.json",
  );
  const body = "x".repeat(evidenceChunkBytes + 1);
  const get = (load: () => Promise<string>) =>
    withAcquisitionResponse(source, {}, z.string(), load);
  const offline = () => {
    throw new Error("Unexpected network");
  };
  let trace = "";
  await captureAcquisition(
    source,
    [],
    () => get(async () => body),
    (t) => {
      trace = t;
    },
    () => true,
  );
  expect(Buffer.byteLength(trace)).toBeLessThan(body.length);
  await replayAcquisition(source, trace, async () => {
    expect(await get(offline)).toBe(body);
    expect(await get(offline)).toBe(body);
  });
  const key = sha256(
    JSON.stringify([
      source.url,
      source.format,
      source.headers,
      source.allowedHosts,
      source.successor,
      source.bufferResponseBytes,
      undefined,
    ]),
  );
  const historical = JSON.stringify({
    version: 1,
    previous_model_ids: [],
    responses: { [key]: JSON.stringify(body) },
  });
  expect(await replayAcquisition(source, historical, () => get(offline))).toBe(body);
});

it("rejects skipped, replaced, authenticated and failed inputs in acquisition completion", async () => {
  const source = reviewedPublicSource("vertex-google-models");
  const detail = { ...source, url: source.url + "/detail" };
  const get = (request: typeof source, load: () => Promise<string>) =>
    withAcquisitionResponse(request, {}, z.string(), load);
  const offline = async () => {
    throw new Error("Unexpected network");
  };
  let trace = "";
  await captureAcquisition(
    source,
    ["previous"],
    () => get(source, async () => "index"),
    (value) => {
      trace = value;
    },
    () => true,
  );
  await expect(
    completeAcquisition(source, trace, () => get(detail, async () => "card")),
  ).rejects.toThrow("coverage");
  await expect(
    completeAcquisition(source, trace, async () => {
      await get(source, offline);
      try {
        await get(detail, offline);
      } catch {
        // A swallowed network failure must not seal partial evidence.
      }
    }),
  ).rejects.toThrow("coverage");
  await expect(
    completeAcquisition(source, trace, async () => {
      await get(source, offline);
      await get({ ...detail, auth: { scheme: "bearer", env: "SECRET" } }, offline);
    }),
  ).rejects.toThrow("authenticated response");
  await expect(
    completeAcquisition(source, trace, async () => {
      await get(source, offline);
      await withAcquisitionResponse(detail, { body: "{}" }, z.string(), offline);
    }),
  ).rejects.toThrow("unsupported POST");
  await expect(
    completeAcquisition(source, trace, () => get(source, offline)),
  ).rejects.toThrow("preserve every original");
  await expect(
    completeAcquisition(source, trace, () =>
      get({ ...source, maxResponseBytes: source.maxResponseBytes + 1 }, async () => "changed"),
    ),
  ).rejects.toThrow("coverage");
  await expect(
    replayAcquisition(source, trace, () => completeAcquisition(source, trace, offline)),
  ).rejects.toThrow("outside replay");
  const completed = await completeAcquisition(source, trace, async (previous) => {
    expect(previous).toEqual(["previous"]);
    expect(await get(source, offline)).toBe("index");
    return get(detail, async () => "card");
  });
  expect(completed.result).toBe("card");
  expect(() => assertAcquisitionExtension(trace, completed.trace)).not.toThrow();
  expect(() =>
    assertAcquisitionExtension(trace, completed.trace.replace("index", "changed")),
  ).toThrow("preserve every original");
  await expect(
    replayAcquisition(source, completed.trace, async () => get(source, offline)),
  ).rejects.toThrow("captured request coverage");
  await expect(
    replayAcquisition(source, completed.trace, async () => {
      await get(source, offline);
      return get(detail, offline);
    }),
  ).resolves.toBe("card");
});

it("replays the complete saved body with its actual observation clock and current extractor", async () => {
  const input = await evidence();
  const summary = replayCatalogEvidence("deepseek-updates", input);
  expect(summary).toMatchObject({
    stage: "parse",
    observed_at: input.observed_at,
    source_hash: input.source_hash,
    context: null,
    extractor_version: "deepseek-updates-v5",
  });
  expect(summary.models).toContainEqual(
    expect.objectContaining({
      uid: "deepseek/deepseek-v4-pro",
      release_date: "2026-04-24",
    }),
  );
});

it("rejects mutated bodies, wrong source identities, isolated companions and parse errors", async () => {
  const input = await evidence();
  expect(() => replayCatalogEvidence("deepseek-updates", { ...input, body: "changed" })).toThrow(
    "hash",
  );
  expect(() => replayCatalogEvidence("xai-models", input)).toThrow("identity");
  expect(() =>
    replayCatalogEvidence("deepseek-updates", { ...input, source_url: "https://example.com/" }),
  ).toThrow("URL");
  expect(() =>
    replayCatalogEvidence("deepseek-updates", { ...input, scope: "companion" }),
  ).toThrow();
  expect(() =>
    replayCatalogEvidence("deepseek-updates", {
      ...input,
      body: "",
      source_hash: sha256(""),
    }),
  ).toThrow();
});

it("uses explicit metadata context without inventing previous prices and avoids pricing health claims for metadata sources", async () => {
  const context = [
    providerModelSchema.parse(
      baseModel({
        providerId: "openai",
        id: "gpt-test",
        name: "Test",
        sourceId: "openai-models",
        observedAt: "2026-10-20T05:36:32.249Z",
      }),
    ),
  ];
  const body =
    "Flagship models\nStandard\n| Model | Short context input | Short context output |\n| --- | --- | --- |\n| gpt-test | $2 | $3 |";
  const input = {
    ...(await evidence()),
    source_id: "openai-pricing",
    source_url: "https://developers.openai.com/api/docs/pricing.md",
    body,
    source_hash: sha256(body),
  };
  const summary = replayCatalogEvidence("openai-pricing", input, context);
  expect(summary.models).toContainEqual(
    expect.objectContaining({ uid: "openai/gpt-test", prices: 2 }),
  );
  expect(summary.context?.model_count).toBe(1);
  expect(replayCatalogEvidence("deepseek-updates", await evidence()).reconciliation).toBeNull();
  expect(() =>
    replayCatalogEvidence(
      "openai-pricing",
      input,
      context.map((model) => ({ ...model, provider_id: "unrelated" })),
    ),
  ).toThrow("another provider");
});

it("forwards structured previous_catalog_models and previous_retail_meters for Azure Retail replay", async () => {
  const retailFixture = JSON.parse(
    await readFile(
      new URL("./fixtures/azure/retail-catalog-matching.json", import.meta.url),
      "utf8",
    ),
  ) as { prices: Array<{ skuName: string; meterId: string; [key: string]: unknown }> };
  const soraRow = retailFixture.prices.find(({ skuName }) => skuName === "Sora 2 glbl");
  expect(soraRow).toBeDefined();
  const observedAt = "2026-10-20T05:36:32.249Z";
  const makeAzureModel = (
    id: string,
    version?: string,
    tasks: ("text_generation" | "video_generation")[] = ["text_generation"],
  ) =>
    providerModelSchema.parse({
      ...baseModel({
        providerId: "azure",
        id,
        ...(version === undefined ? {} : { version }),
        name: id,
        sourceId: "azure-models",
        observedAt,
      }),
      service_families: ["Azure OpenAI"],
      tasks,
    });
  // Build 20 matching Azure OpenAI versions + retail rows so minModels=20 passes, plus the historical Sora 2 glbl row.
  const baseRow = retailFixture.prices[0];
  expect(baseRow).toBeDefined();
  const currentCatalog = Array.from({ length: 20 }, (_, i) => {
    const day = String(i + 1).padStart(2, "0");
    return makeAzureModel("gpt-4.1", `2025-04-${day}`);
  });
  const fillerRows = currentCatalog.map((_, i) => {
    const day = String(i + 1).padStart(2, "0");
    return {
      ...baseRow,
      skuName: `gpt-4.1 04${day} Inp glbl`,
      meterName: `gpt-4.1 04${day} Inp glbl 1M Tokens`,
      meterId: `replay-meter-${i}`,
      retailPrice: 1.5,
    };
  });
  const body = JSON.stringify({ prices: [...fillerRows, soraRow] });
  const oldSora = makeAzureModel("sora-2", "2025-10-06", ["video_generation"]);
  const evidenceInput = {
    source_id: "azure-retail-prices",
    scope: "source" as const,
    source_url: "https://prices.azure.com/api/retail/prices",
    observed_at: observedAt,
    source_hash: sha256(body),
    body,
  };

  // Without previous_catalog_models, Sora 2 glbl does not bind.
  const plainArray = replayCatalogEvidence("azure-retail-prices", evidenceInput, currentCatalog);
  expect(plainArray.models.some(({ uid }) => uid === oldSora.uid)).toBe(false);

  // With structured previous_catalog_models, Sora 2 glbl binds identically to live collection.
  const withPrevNoMeters = replayCatalogEvidence("azure-retail-prices", evidenceInput, {
    catalog_models: currentCatalog,
    previous_catalog_models: [oldSora],
  });
  expect(withPrevNoMeters.models.some(({ uid }) => uid === oldSora.uid)).toBe(true);

  const withPrevAndMeters = replayCatalogEvidence("azure-retail-prices", evidenceInput, {
    catalog_models: currentCatalog,
    previous_catalog_models: [oldSora],
    previous_retail_meters: ["azure/sora-2|10000000-0000-0000-0000-000000000007|"],
  });
  expect(withPrevAndMeters.models.some(({ uid }) => uid === oldSora.uid)).toBe(true);

  // context.sha256 MUST distinguish all three context shapes (plain array, without meters, with meters).
  const hashes = new Set([
    plainArray.context?.sha256,
    withPrevNoMeters.context?.sha256,
    withPrevAndMeters.context?.sha256,
  ]);
  expect(hashes.size).toBe(3);
  expect(withPrevAndMeters.context).toMatchObject({
    model_count: 20,
    previous_model_count: 1,
    previous_retail_meter_count: 1,
  });
});
