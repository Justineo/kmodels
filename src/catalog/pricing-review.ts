import { readFile } from "node:fs/promises";
import { join } from "node:path";
import { gunzipSync } from "node:zlib";
import { z } from "zod";
import { createInferencePriceLookup } from "../pricing/inference.ts";
import type { InferencePriceRule } from "../pricing/inference-schema.ts";
import type { CatalogPairData } from "./pricing-publication.ts";
import { priceDataExport } from "./pricing-lookup-export.ts";
import { compressedAsset, decodeAssetPack } from "./asset-pack.ts";
import { loadWebsiteCatalog } from "./website-runtime.ts";
import type { WebsitePricingSummary, WebsiteModel } from "./website-schema.ts";

const columns = ["input", "cache", "output"] as const;
export const pricingReviewSchema = z.array(
  z.object({
    provider: z.string(),
    model_id: z.string(),
    uid: z.string(),
    issue: z.enum([
      "Incomplete",
      "Unknown",
      "Varies",
      "Lost rate",
      "Missing direction",
      "Lookup gap",
      "Estimate",
    ]),
    inference_ids: z.array(z.string()).optional(),
    lost: z.array(z.enum([...columns, "single"])),
  }),
);

type Row = Pick<WebsiteModel, "uid" | "provider_id" | "model_id" | "status" | "pricing" | "tasks">;

function rates(pricing: WebsitePricingSummary) {
  const slots: ((typeof columns)[number] | "single")[] = columns.filter((k) => {
    const cell = pricing[k];
    return cell && "amount" in cell;
  });
  const label = pricing.status?.label;
  if (label === "0" || label?.includes(" / ")) slots.push("single");
  return slots;
}

// Probe each callable ID once. Missing caller choices alone are not a pricing gap.
export function* inferenceGaps(
  lookup: ReturnType<typeof createInferencePriceLookup>,
  rules: readonly InferencePriceRule[],
) {
  const seen = new Set<string>();
  for (const { provider_id: providerId, model_id: modelId } of rules) {
    const key = JSON.stringify([providerId, modelId]);
    if (seen.has(key)) continue;
    seen.add(key);
    const result = lookup({ provider_id: providerId, model_id: modelId });
    const reasons = new Set(
      result.candidates.flatMap(({ gaps }) =>
        gaps
          .filter(({ code }) => result.reason !== undefined || code !== "outside_validity")
          .map(({ code, reason }) => reason ?? code),
      ),
    );
    if (result.reason !== undefined || reasons.size)
      yield { providerId, modelId, outcome: result.reason ?? result.status, reasons: [...reasons] };
  }
}

export function lookupReview({ catalog, pricing, inference }: CatalogPairData) {
  const affected = new Map<string, string[]>();
  if (!inference) return affected;
  const { mapping } = inference;
  for (const provider of new Set(mapping.rules.map((r) => r.provider_id))) {
    const rules = mapping.rules.filter((r) => r.provider_id === provider);
    const lookup = createInferencePriceLookup(priceDataExport(catalog, pricing, [provider]), {
      ...mapping,
      rules,
      sources: mapping.sources.filter((s) => s.provider_id === provider),
    });
    const ids = new Set(Array.from(inferenceGaps(lookup, rules), (g) => g.modelId));
    for (const { model_ref, model_id } of rules) {
      if (!ids.has(model_id)) continue;
      const list = affected.get(model_ref) ?? [];
      if (!list.includes(model_id)) list.push(model_id);
      affected.set(model_ref, list);
    }
  }
  return affected;
}

// Diff the two actual projections. Recomputing both with the new code hides display regressions.
export function pricingReview(
  previous: readonly Row[],
  current: readonly Row[],
  lookups: ReadonlyMap<string, string[]> = new Map(),
) {
  const before = new Map(
    previous.filter((m) => m.status === "active").map((m) => [m.uid, m.pricing]),
  );
  const findings: z.infer<typeof pricingReviewSchema> = [];
  for (const { uid, provider_id, model_id, pricing, status, tasks } of current) {
    if (status !== "active") continue;
    const old = before.get(uid);
    const available = rates(pricing);
    const prior = old ? rates(old) : [];
    // Moving a single price between the status and a named column is not a loss.
    const moved =
      (prior.includes("single") || available.includes("single")) &&
      prior.length === available.length;
    const lost = moved ? [] : prior.filter((k) => !available.includes(k));
    const label = pricing.status?.label;
    const varies = columns.some((k) => {
      const cell = pricing[k];
      return cell && "varies" in cell;
    });
    const ids = lookups.get(uid);
    const missing =
      available.includes("cache") &&
      (available.length === 1 || tasks.includes("text_generation")) &&
      (!available.includes("input") || !available.includes("output"));
    let issue: z.infer<typeof pricingReviewSchema>[number]["issue"] | undefined;
    if (label === "Unknown" || label === "Incomplete" || label === "Varies") issue = label;
    else if (varies) issue = "Varies";
    else if (lost.length) issue = "Lost rate";
    else if (label?.startsWith("Est. ") || label?.startsWith("After credits ")) issue = "Estimate";
    else if (missing) issue = "Missing direction";
    else if (ids) issue = "Lookup gap";
    if (issue)
      findings.push({
        provider: provider_id,
        model_id,
        uid,
        issue,
        lost,
        ...(ids && { inference_ids: ids }),
      });
  }
  return findings;
}

export async function overviewRows(directory: string) {
  const { manifest, pack } = decodeAssetPack(
    "ui",
    await readFile(join(directory, "website-assets.json")),
    await readFile(join(directory, "website-assets.pack")),
  );
  const catalog = await loadWebsiteCatalog(async (path) => {
    const asset = manifest.assets.find((a) => a.file_name === path.slice(1));
    if (!asset) throw Error("Missing catalog overview asset " + path);
    const value: unknown = JSON.parse(gunzipSync(compressedAsset(pack, asset)).toString("utf8"));
    return value;
  });
  return catalog.models;
}
