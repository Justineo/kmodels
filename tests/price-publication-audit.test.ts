import { mkdtemp, rm, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { expect, it } from "vite-plus/test";
import { verify } from "../scripts/audit-publication.ts";
import { publicationEvent } from "../scripts/self-heal/incidents.ts";
import { priceLookup } from "../scripts/self-heal/review-pricing.ts";
import { sha256 } from "../src/catalog/io.ts";
import { audioModel, auditRegions } from "../src/catalog/regional-price-audit.ts";
import { priceDataSchemaVersion } from "../src/pricing/schema.ts";

it("journals an explicitly retained partition without asserting a fresh price discrepancy", async () => {
  const root = await mkdtemp(join(tmpdir(), "retained-audit-"));
  const at = "2026-12-26T12:00:00.000Z";
  const previous = "2026-12-26T11:00:00.000Z";
  const kind = "regional_audio";
  const provider_id = "dashscope";
  const snapshot = {
    generatedAt: at,
    coreCatalogVersion: sha256("catalog"),
    pricingDataVersion: sha256("prices"),
  };
  const mapping = {
    core_catalog_version: snapshot.coreCatalogVersion,
    pricing_data_version: snapshot.pricingDataVersion,
    sources: [],
    rules: [],
  };
  const retained = {
    provider_id,
    publication: "retained",
    observed_at: previous,
    refresh_failure: { attempted_at: at, code: "source_unavailable" },
  };
  const guide = auditRegions
    .map(
      (region) => `<section><h4>${region}</h4><table>
        <tr><th>Model ID</th><th>Input (USD per million tokens)</th><th>Output (USD per million tokens)</th></tr>
        <tr><td>${audioModel}</td><td>1</td><td>2</td></tr></table></section>`,
    )
    .join("");
  const write = (name: string, body: string) => writeFile(join(root, name), body);
  const audit = () => verify(root, kind, [], root);
  const refresh = (failed: boolean) =>
    write(
      "refresh-summary.json",
      JSON.stringify({
        generated_at: at,
        catalog_version: snapshot.coreCatalogVersion,
        providers: [
          {
            provider_id,
            publication: "accepted",
            pricing_publication: failed ? "retained" : "accepted",
            attempt: {
              outcome: "accepted",
              pricing: failed
                ? { outcome: "failed", failure_code: "source_unavailable" }
                : { outcome: "accepted" },
              sources: [{ source_id: "dashscope-pricing", outcome: "changed" }],
            },
          },
        ],
      }),
    );
  async function seal(
    owner: { provider_id: string; observed_at: string },
    version = snapshot.pricingDataVersion,
  ) {
    const prices = JSON.stringify({
      schemaVersion: priceDataSchemaVersion,
      snapshot: { ...snapshot, pricingDataVersion: version },
      providers: [
        {
          snapshot: owner,
          vocabulary: { provider_id: owner.provider_id, atoms: [] },
          applicabilities: [],
          models: [],
          sources: [],
          books: [],
        },
      ],
    });
    const hashes = {
      guide: sha256(guide),
      mapping: sha256(JSON.stringify(mapping)),
      prices: sha256(prices),
    };
    await write("prices", prices);
    await write("capture.json", JSON.stringify({ kind, observed_at: at, hashes }));
    return { prices, hashes };
  }
  try {
    await write("guide", guide);
    await write("mapping", JSON.stringify(mapping));
    await write("inference-pricing.json", JSON.stringify(mapping));
    await refresh(true);
    const { prices, hashes } = await seal(retained);
    const result = await audit();
    expect(result).toMatchObject({
      status: "inconclusive",
      retained_pricing: retained,
      checks: [],
    });
    expect(publicationEvent(result, "1")).toMatchObject({
      status: "inconclusive",
      evidence: Object.values(hashes),
      failed_paths: [],
      pricing_data_version: snapshot.pricingDataVersion,
    });
    expect(() => priceLookup(provider_id, prices, mapping)).toThrow("stale");
    await write("prices", prices + " ");
    await expect(audit()).rejects.toThrow("digest mismatch");
    await seal({ ...retained, provider_id: "other" });
    await expect(audit()).rejects.toThrow("public price partition");
    await seal(retained, sha256("another snapshot"));
    await expect(audit()).rejects.toThrow("another price snapshot");
    for (const observed_at of [at, "2026-12-26T12:00:00.0001Z"]) {
      await seal({ ...retained, observed_at });
      await expect(audit()).rejects.toThrow("failed refresh");
    }
    await seal(retained);
    await refresh(false);
    await expect(audit()).rejects.toThrow("failed refresh");
    const fresh = { provider_id, publication: "fresh", observed_at: at };
    await seal({ ...fresh, observed_at: previous });
    await expect(audit()).rejects.toThrow("stale");
    await seal(fresh);
    expect((await audit()).status).toBe("mismatch");
  } finally {
    await rm(root, { recursive: true, force: true });
  }
});
