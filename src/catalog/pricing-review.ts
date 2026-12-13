import { readFile } from "node:fs/promises";
import { join } from "node:path";
import { gunzipSync } from "node:zlib";
import { z } from "zod";
import { compressedAsset, decodeAssetPack } from "./asset-pack.ts";
import { loadWebsiteCatalog } from "./website-runtime.ts";
import type { WebsitePricingSummary, WebsiteModel } from "./website-schema.ts";

const columns = ["input", "cache", "output"] as const;
export const pricingReviewSchema = z.array(
  z.object({
    provider: z.string(),
    model_id: z.string(),
    uid: z.string(),
    issue: z.enum(["Incomplete", "Unknown", "Varies", "Lost rate"]),
    lost: z.array(z.enum([...columns, "single"])),
  }),
);

type Row = Pick<WebsiteModel, "uid" | "provider_id" | "model_id" | "status" | "pricing">;

function rates(pricing: WebsitePricingSummary) {
  const slots: ((typeof columns)[number] | "single")[] = columns.filter((k) => {
    const cell = pricing[k];
    return cell && "amount" in cell;
  });
  const label = pricing.status?.label;
  if (label === "0" || label?.includes(" / ")) slots.push("single");
  return slots;
}

// Diff the two actual projections. Recomputing both with the new code hides display regressions.
export function pricingReview(previous: readonly Row[], current: readonly Row[]) {
  const before = new Map(
    previous.filter((m) => m.status === "active").map((m) => [m.uid, m.pricing]),
  );
  const findings: z.infer<typeof pricingReviewSchema> = [];
  for (const { uid, provider_id, model_id, pricing, status } of current) {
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
    const issue =
      label === "Unknown" || label === "Incomplete" || label === "Varies"
        ? label
        : varies
          ? "Varies"
          : lost.length
            ? "Lost rate"
            : undefined;
    if (issue) findings.push({ provider: provider_id, model_id, uid, issue, lost });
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
