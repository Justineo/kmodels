import { readFile } from "node:fs/promises";
import { join } from "node:path";
import { gunzipSync } from "node:zlib";
import { z } from "zod";
import { createInferencePriceLookup } from "../pricing/inference.ts";
import type { InferencePriceRule } from "../pricing/inference-schema.ts";
import type { CatalogPairData } from "./pricing-publication.ts";
import { stableCompactJson } from "./io.ts";
import { publishedValidity } from "./pricing-adapter.ts";
import type { PricingReplaySource } from "./pricing-compilation.ts";
import { sourcePriceFactKey } from "./pricing-source.ts";
import { publishedValidityStatus } from "./pricing-time.ts";
import { priceDataExport } from "./pricing-lookup-export.ts";
import { compressedAsset, decodeAssetPack } from "./asset-pack.ts";
import { loadWebsiteCatalog } from "./website-runtime.ts";
import { WEBSITE_CORE_CHUNK_MAX_BYTES } from "./website-core.ts";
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
      "Lost scope",
      "Changed quote",
      "Missing direction",
      "Lookup gap",
      "Estimate",
    ]),
    inference_ids: z.array(z.string()).optional(),
    lost: z.array(z.enum([...columns, "single"])),
  }),
);

type Row = Pick<WebsiteModel, "uid" | "provider_id" | "model_id" | "status" | "pricing" | "tasks">;

// Compare before equal-priced alternatives can collapse into one display cell.
export function* lostPriceScopes(
  previous: readonly PricingReplaySource[],
  current: readonly PricingReplaySource[],
  observedAt: string,
) {
  for (const source of previous) {
    const next = current.find((s) => s.source_id === source.source_id);
    if (!next) continue;
    const models = new Map(next.models.map((m) => [m.uid, m]));
    for (const { uid, price_facts } of source.models) {
      if (!price_facts.length) continue;
      const keys = new Set(models.get(uid)?.price_facts.map(sourcePriceFactKey));
      for (const fact of price_facts) {
        if (keys.has(sourcePriceFactKey(fact))) continue;
        const validity = publishedValidity(fact.conditions);
        if (validity === false || publishedValidityStatus(validity, observedAt) !== "current")
          continue;
        yield uid;
        break;
      }
    }
  }
}

// Keep published boundaries but exclude the refresh clock from diffs and sample identity.
export function overviewQuote(pricing: WebsitePricingSummary) {
  const quote = { ...pricing };
  for (const key of columns) {
    const cell = pricing[key];
    if (cell && "basis" in cell && cell.basis)
      quote[key] = {
        ...cell,
        basis: cell.basis.replace(/As of \d{4}-\d\d-\d\dT[\d:.]+Z/, "As of snapshot"),
      };
  }
  return quote;
}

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

export function lookupReview(
  { catalog, pricing, inference }: CatalogPairData,
  previous: readonly InferencePriceRule[] = [],
) {
  const affected = new Map<string, string[]>();
  const mapping = inference?.mapping;
  // Iterating current mappings alone cannot see a disappearing direct ID.
  const fresh = new Set(
    pricing.data.provider_snapshots
      .filter((p) => p.publication === "fresh")
      .map((p) => p.provider_id),
  );
  const direct = new Map(
    catalog.models
      .filter((m) => m.status === "active" && fresh.has(m.provider_id))
      .map((m) => [m.uid, m.model_id]),
  );
  const retained = new Set(
    mapping?.rules.filter((r) => direct.get(r.model_ref) === r.model_id).map((r) => r.model_ref),
  );
  for (const { model_ref, model_id } of previous)
    if (direct.get(model_ref) === model_id && !retained.has(model_ref))
      affected.set(model_ref, [model_id]);
  if (!mapping) return affected;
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
  lostScopes: ReadonlySet<string> = new Set(),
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
    else if (prior.length && lostScopes.has(uid)) issue = "Lost scope";
    else if (
      old &&
      prior.length &&
      stableCompactJson(overviewQuote(old)) !== stableCompactJson(overviewQuote(pricing))
    )
      issue = "Changed quote";
    else if (label && /^(Est\. |After credits |USD ref\. )/.test(label)) issue = "Estimate";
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

export async function overviewRows(directory: string, generatedAt?: string) {
  const { manifest, pack } = decodeAssetPack(
    "ui",
    await readFile(join(directory, "website-assets.json")),
    await readFile(join(directory, "website-assets.pack")),
  );
  const catalog = await loadWebsiteCatalog(async (path) => {
    const asset = manifest.assets.find((a) => a.file_name === path.slice(1));
    if (!asset) throw Error("Missing catalog overview asset " + path);
    return gunzipSync(compressedAsset(pack, asset), {
      maxOutputLength: WEBSITE_CORE_CHUNK_MAX_BYTES,
    });
  });
  return generatedAt && catalog.generated_at !== generatedAt ? [] : catalog.models;
}
