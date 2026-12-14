import { z } from "zod";
import { markdownProse, markdownSection } from "../src/catalog/markdown.ts";
import { scaleDecimal } from "../src/catalog/pricing.ts";
import { reviewedPublicSource } from "../src/catalog/public-evidence.ts";
import {
  documentRows,
  uniqueGlobalRows,
  nativeBindings,
  ownedFacts,
  matchesDeclaration,
  type FieldBinding,
  type Models,
} from "./catalog-review.ts";
import { type Witness, pairedCatalog, pairedPricing } from "./independent-evidence.ts";
import { catalogCase, type CatalogReview } from "./review-registry.ts";
import { publishedRates, rowQuote, type priceLookup } from "./self-heal/review-pricing.ts";
import { matchesTokenAmount } from "./token-rate.ts";

type Target = FieldBinding["target"] | "model_id" | "input_text" | "output_text";
type Claim = { id: string; target: Target; value: string; urls: string[]; sources: string[] };
type Observation = Claim & { values: Set<string>; explicit: boolean };
const decimal = z.string().regex(/^(?:0|[1-9]\d{0,10})(?:\.\d{1,18})?$/);
const tokenPair = z.object({ prompt: decimal, completion: decimal }).strict();

// A bare price in a model API can support a documented denominator, never supply one.
function cardPrices(body: string) {
  const prose = markdownProse(body);
  const ids = [...prose.matchAll(/^Model ID:\s*`([a-z0-9._/-]+)`[. ]/gim)];
  const id = ids.length === 1 && ids[0]?.[1];
  const section = markdownSection(prose, 3, "Pricing")?.trim().replaceAll("\\$", "$");
  if (
    !section ||
    /\b(?:tier|batch|region|per request|context|from|promotion|expired|cached|conditional)\b/i.test(
      section,
    )
  )
    return;
  const match = section?.match(
    /^per million tokens\s+Input\s+\$([\d.]+)\s+Output\s+\$([\d.]+)(?:\s|$)/i,
  );
  const input = decimal.safeParse(match?.[1]).data,
    output = decimal.safeParse(match?.[2]).data;
  if (id && input && output) return { id, input, output };
}

export function corroborate(kind: CatalogReview, guide: string, witnesses: Witness[]) {
  const spec = catalogCase(kind);
  const observations = new Map<string, Observation>();
  const ids = new Set<string>();
  for (const { source, url, body } of [
    { source: spec.source, url: spec.guide, body: guide },
    ...witnesses,
  ]) {
    const owner = reviewedPublicSource(source);
    if (owner.scope !== "global" || (owner.fillOnly && url === spec.guide)) continue;
    const parsed = documentRows(body);
    function add(id: string, target: Target, value: string, explicit = true) {
      const key = JSON.stringify([id, target]);
      const claim: Observation = observations.get(key) ?? {
        id,
        target,
        value,
        urls: [],
        sources: [],
        values: new Set<string>(),
        explicit: false,
      };
      claim.values.add(value);
      if (!claim.urls.includes(url)) claim.urls.push(url);
      if (!claim.sources.includes(source)) claim.sources.push(source);
      claim.explicit ||= explicit;
      observations.set(key, claim);
    }
    for (const binding of nativeBindings(parsed)) {
      for (const fact of ownedFacts(kind, parsed, binding, source))
        add(fact.id, binding.target, fact.values.join(","));
    }
    const pricing =
      owner.fields.includes("pricing") &&
      owner.pricingEvidence?.authority === "first_party" &&
      owner.pricingEvidence.binding === "exact_id";
    for (const row of uniqueGlobalRows(parsed.rows)) {
      if (
        owner.fields.includes("model_id") &&
        (row.fields.object === "model" ||
          Object.keys(row.fields).some((k) => /^(?:api )?model (?:id|string)$/i.test(k)))
      ) {
        if (url === spec.guide) ids.add(row.id);
        add(row.id, "model_id", row.id);
      }
      if (
        !pricing ||
        /\b(?:batch|promotional|discount|dedicated|fast|priority|reservation)\b/i.test(row.context)
      )
        continue;
      for (const { meter, amount } of rowQuote(parsed.prose, row) ?? [])
        add(row.id, meter, scaleDecimal(amount, 0));
      const pair = row.fields.object === "model" && tokenPair.safeParse(row.fields.pricing).data;
      if (pair) {
        add(row.id, "input_text", scaleDecimal(pair.prompt, 6), false);
        add(row.id, "output_text", scaleDecimal(pair.completion, 6), false);
      }
    }
    const card = pricing && cardPrices(body);
    if (card) {
      add(card.id, "input_text", scaleDecimal(card.input, 0), false);
      add(card.id, "output_text", scaleDecimal(card.output, 0), false);
    }
  }
  const catalog: Claim[] = [],
    pricing: Claim[] = [],
    uncertain = [];
  for (const { values, explicit, ...claim } of observations.values()) {
    if (claim.urls.length < 2 || !ids.has(claim.id)) continue;
    if (values.size !== 1 || !explicit)
      uncertain.push({
        ...claim,
        values: [...values],
        reason: values.size > 1 ? "conflict" : "unconfirmed_unit",
      });
    else if (claim.target === "input_text" || claim.target === "output_text") pricing.push(claim);
    else catalog.push(claim);
  }
  // A common currency cancels in a ratio. Without a USD declaration never assert an
  // absolute amount, and require the same independent documents for both directions.
  const ratios = [];
  for (const input of uncertain) {
    if (input.target !== "input_text" || input.reason === "conflict" || input.value === "0")
      continue;
    const output = uncertain.find(
      (v) => v.id === input.id && v.target === "output_text" && v.reason !== "conflict",
    );
    if (
      output &&
      output.value !== "0" &&
      input.urls.filter((url) => output.urls.includes(url)).length >= 2
    )
      ratios.push({
        id: input.id,
        input: input.value,
        output: output.value,
        sources: input.sources,
      });
  }
  return { catalog, pricing, ratios, uncertain };
}

export function crossChecks(
  kind: CatalogReview,
  claims: ReturnType<typeof corroborate>,
  rules: readonly string[],
  models: Models,
  snapshot: { generatedAt: string; coreCatalogVersion: string },
  lookup?: ReturnType<typeof priceLookup>,
) {
  const checks = [];
  const provider = catalogCase(kind).provider;
  const active = new Map(
    models.map((m) => [m.model_id, m.variants.filter((v) => v.id_kind === "api_id")]),
  );
  if (rules.includes(pairedCatalog))
    for (const { id, target, value } of claims.catalog) {
      const vs = active.get(id) ?? [];
      if (vs.length > 1 || (vs[0] && vs[0].status !== "active")) continue;
      if (target === "input_text" || target === "output_text") continue;
      for (const member of value.split(",")) {
        const ok =
          target === "model_id"
            ? vs.length === 1
            : vs[0] && matchesDeclaration(vs[0], target, member);
        if (ok !== undefined)
          checks.push({
            id,
            rule: pairedCatalog,
            path: "/corroborated/" + id + "/" + target + "/" + member,
            ok,
          });
      }
    }
  if (!lookup || !rules.includes(pairedPricing)) return checks;
  const rates = new Map<string, ReturnType<typeof publishedRates>>();
  for (const claim of [...claims.pricing, ...claims.ratios]) {
    const { id, sources } = claim,
      vs = active.get(id);
    if (vs?.length !== 1 || vs[0]?.status !== "active") continue;
    const pair = rates.get(id) ?? publishedRates(lookup, provider, id, snapshot);
    rates.set(id, pair);
    const amount = (meter: string) =>
      pair.find((r) => r.meter === meter && r.sources?.some((s) => sources.includes(s)))
        ?.usd_per_token;
    let ok: boolean;
    if ("target" in claim) {
      const actual = amount(claim.target);
      if (!actual) continue;
      ok = matchesTokenAmount(actual, claim.value, 1000000n);
    } else {
      const a = amount("input_text"),
        b = amount("output_text");
      if (!a || !b) continue;
      ok =
        BigInt(a.numerator) > 0n &&
        BigInt(a.numerator) * BigInt(b.denominator) * BigInt(scaleDecimal(claim.output, 18)) ===
          BigInt(b.numerator) * BigInt(a.denominator) * BigInt(scaleDecimal(claim.input, 18));
    }
    const target = "target" in claim ? claim.target : "output_input_ratio";
    checks.push({
      id,
      rule: pairedPricing,
      path: "/corroborated/" + id + "/" + target + "/request",
      ok,
    });
  }
  return checks;
}
