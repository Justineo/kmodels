import { mkdir, readFile, writeFile } from "node:fs/promises";
import { join, resolve } from "node:path";
import { fileURLToPath } from "node:url";
import { usdPerUnit, matchesUnitAmount } from "./token-rate.ts";
import { reviewPricePartition } from "./self-heal/review-pricing.ts";
import { load as loadHtml } from "cheerio";
import {
  auditKind,
  auditCase,
  autoRouterPage,
  autoRouterProof,
  cases,
  priceAudit,
  type AuditKind,
  type PriceAudit,
} from "./publication-audits.ts";
import { anthropicQuotes, captureAnthropicPrices } from "./anthropic-price-contract.ts";

import { isDeepStrictEqual } from "node:util";
import { linkedBundleSchema } from "../src/catalog/bundle.ts";
import { cardRecords } from "../src/catalog/nvidia-card-records.ts";
import type { SourceManifest } from "../src/catalog/manifests.ts";
import { cerebrasQuotes } from "../src/catalog/cerebras-price-audit.ts";
import { z } from "zod";
import { fetchSource, fetchStateSchema } from "../src/catalog/fetch.ts";
import { researchPublicSource } from "../src/catalog/public-evidence.ts";
import { sha256 } from "../src/catalog/io.ts";
import {
  audioModel,
  auditRegions,
  pricingGuide,
  regionalQuotes,
  type RegionalQuote,
} from "../src/catalog/regional-price-audit.ts";
import { createInferencePriceLookup } from "../src/pricing/inference.ts";
import { inferencePriceMappingSchema } from "../src/pricing/inference-schema.ts";
import type { Selector } from "../src/pricing/schema.ts";

import { nativeFacts, nativeRows, semanticChecks } from "./semantic-contract.ts";
import { captureOperations, expectedInputs } from "./nvidia-retrieval-contract.ts";
import { isCatalogReview } from "./review-registry.ts";
import { bindingChecks, declaredFacts, fieldBinding } from "./catalog-review.ts";
import {
  discoverWitnesses,
  pairedPricing,
  pairedRule,
  readCrossCheck,
  verifyWitnesses,
} from "./independent-evidence.ts";
import { corroborate, crossChecks } from "./corroboration.ts";
const site = "https://kmodels.void.app/";
function sources(kind: AuditKind, rules: readonly string[]): Record<string, string> {
  const { provider, guide } = auditCase(kind);
  return {
    guide,
    ...(!priceAudit(kind) && {
      models: site + "providers/" + provider + "/models/index.json",
      provider: site + "providers/" + provider + "/index.json",
    }),
    ...((priceAudit(kind) || rules.includes(pairedPricing)) && {
      prices: site + "pricing/lookup/providers/" + provider + ".json",
      mapping: site + "pricing/inference.json",
    }),
  };
}
export async function capture(dir: string, kind: AuditKind, rules: readonly string[] = []) {
  await mkdir(dir, { recursive: true });
  const urls = sources(kind, rules);
  const spec = auditCase(kind);
  const official = researchPublicSource(
    kind === "nvidia_embed_qa" ? "nvidia-nim-cards" : spec.source,
    spec.guide,
  );
  async function captureGuide() {
    if (kind === "nvidia_retrieval_inputs") return JSON.stringify(await captureOperations(rules));
    if (kind === "anthropic_token_rates") return captureAnthropicPrices();
    const format =
      isCatalogReview(kind) || kind === "nvidia_embed_qa" || kind === "regional_audio"
        ? official.format
        : "json";
    const { body: guide } = await fetchSource({ ...official, format });
    if (
      kind === "cerebras_token_rates" &&
      cerebrasQuotes(JSON.parse(guide)).quotes.some((q) => q.previewName !== undefined)
    ) {
      const developer = await fetchSource(
        researchPublicSource("cerebras-catalog", "https://www.cerebras.ai/pricing"),
      );
      return JSON.stringify({ inventory: guide, developer: developer.body });
    }
    if (isCatalogReview(kind) && rules.some(pairedRule))
      return JSON.stringify({ guide, witnesses: await discoverWitnesses(kind, guide) });
    return guide;
  }
  const entries = await Promise.all(
    Object.entries(urls).map(async ([name, url]) => {
      const body =
        name === "guide"
          ? await captureGuide()
          : (
              await fetchSource({
                ...official,
                url,
                allowedHosts: ["kmodels.void.app"],
                format: "json",
                maxResponseBytes: 16 * 1024 * 1024,
              })
            ).body;
      await writeFile(join(dir, name), body, { flag: "wx" });
      return [name, sha256(body)];
    }),
  );
  await writeFile(
    join(dir, "capture.json"),
    JSON.stringify({
      kind,
      observed_at: new Date().toISOString(),
      hashes: Object.fromEntries(entries),
    }),
    { flag: "wx" },
  );
}
function select(
  provider: string,
  dimension: "region" | "deployment_scope" | "speed" | "inference_geo",
  value: string,
): Selector {
  return {
    kind: "categorical",
    dimension: { namespace: "kmodels", value: dimension },
    value: { namespace: "provider", provider_id: provider, value },
  };
}

export function checkConsumer(
  lookup: ReturnType<typeof createInferencePriceLookup>,
  quote: RegionalQuote,
) {
  const selectors = [select("dashscope", "region", quote.region)];
  if (quote.region === "Singapore")
    selectors.push(select("dashscope", "deployment_scope", "International"));
  const result = lookup({
    provider_id: "dashscope",
    model_id: audioModel,
    meter: { namespace: "kmodels", value: quote.meter },
    selectors,
  });
  return {
    ...quote,
    ...checkedRate(result, quote.meter, quote.amount, 1_000_000n, "dashscope-pricing", selectors),
    path: `/regional_prices/${audioModel}/${quote.region}/${quote.meter}`,
  };
}

function checkedRate(
  result: ReturnType<ReturnType<typeof createInferencePriceLookup>>,
  meter: string,
  amount: string,
  units: bigint,
  source: string,
  selectors: Selector[],
) {
  const rates = result.candidates.flatMap(({ offer }) =>
    offer.terms.flatMap((t) =>
      t.kind === "rate" && t.meter.namespace === "kmodels" && t.meter.value === meter
        ? t.variants
        : [],
    ),
  );
  const ok =
    result.status === "matched" &&
    result.freshness?.publication === "fresh" &&
    result.freshness.observed_at === result.snapshot.generatedAt &&
    rates.length === 1 &&
    rates.every(({ price, applicability, evidence }) => {
      return (
        matchesUnitAmount(usdPerUnit(price, "token"), amount, units) &&
        evidence.some((e) => e.source_ref === source) &&
        applicability.any_of.length > 0 &&
        applicability.any_of.every(
          ({ all_of }) =>
            all_of.length === selectors.length &&
            selectors.every(
              (s) =>
                s.kind === "categorical" &&
                all_of.some(
                  (c) =>
                    c.kind === "categorical" &&
                    c.dimension.namespace === "kmodels" &&
                    c.dimension.value === s.dimension.value &&
                    c.values.length === 1 &&
                    isDeepStrictEqual(c.values[0], s.value),
                ),
            ),
        )
      );
    });
  return {
    ok,
    status: result.status,
    prices: rates.map((r) => r.price),
    snapshot: result.snapshot,
  };
}

const hash = z.string().regex(/^[a-f0-9]{64}$/);
const identity = z.object({
  provider_id: z.string(),
  catalog_version: hash,
  generated_at: z.iso.datetime(),
});
const inventoryEndpoints = z.array(z.string().startsWith("/v1/")).max(64);

function publicInventory(kind: AuditKind, guide: string, rules: readonly string[] = []) {
  const list = nativeRows.parse(JSON.parse(guide));
  const inventory = new Map<
    string,
    { modes: string[]; endpoints: string[]; facts: { rule: string; values: string[] }[] }
  >();
  for (const row of list.data) {
    const { id, type, tags = [] } = row;
    if (inventory.has(id)) throw Error("Repeated public inventory ID");
    const modes = [];
    if (kind === "vercel_inventory") {
      if (type === "speech" && tags.includes("websocket-speech")) modes.push("streaming");
      if (tags.includes("websocket-realtime") || tags.includes("websocket-transcription"))
        modes.push("realtime");
    }
    inventory.set(id, {
      modes,
      endpoints:
        kind === "nvidia_inventory" && row.supported_endpoints !== undefined
          ? [...new Set(inventoryEndpoints.parse(row.supported_endpoints))].sort()
          : [],
      facts: rules.map((rule) => ({ rule, values: nativeFacts(kind, rule, row) })),
    });
  }
  return inventory;
}
export function confirmProducerGuide(
  kind: AuditKind,
  source: SourceManifest,
  body: string,
  guide: string,
  rules: readonly string[] = [],
) {
  if (isCatalogReview(kind)) {
    const bundle = linkedBundleSchema.safeParse(
      (() => {
        try {
          return JSON.parse(body) as unknown;
        } catch {
          return null;
        }
      })(),
    ).data;
    const producer = bundle?.index ?? { url: source.url, body };
    if (
      source.id !== auditCase(kind).source ||
      producer.url !== auditCase(kind).guide ||
      !rules.length
    )
      throw Error("Unbound declaration source");
    if (rules.some(pairedRule)) {
      const sample = readCrossCheck(kind, guide);
      guide = sample.guide;
      const expected = corroborate(kind, guide, sample.witnesses);
      const witnesses = sample.witnesses.map((doc) => {
        if (!bundle || !source.linkedDocuments?.documents?.some((d) => d.url === doc.url))
          return doc;
        const matches = bundle.documents.filter((d) => d.url === doc.url);
        const body = matches[0]?.body;
        if (!body || matches.length !== 1) throw Error("Missing independent producer companion");
        return { ...doc, body, hash: sha256(body) };
      });
      const captured = corroborate(
        kind,
        producer.body,
        verifyWitnesses(kind, producer.body, witnesses),
      );
      if (!isDeepStrictEqual(expected, captured))
        throw Error("Independent declarations changed before replay");
    }
    for (const raw of rules) {
      if (pairedRule(raw)) continue;
      const b = fieldBinding.parse(JSON.parse(raw)),
        expected = declaredFacts(kind, guide, b);
      if (!expected.length || !isDeepStrictEqual(expected, declaredFacts(kind, producer.body, b)))
        throw Error("Source declarations changed before replay");
    }
    return;
  }
  if (kind === "nvidia_retrieval_inputs") {
    const expected = expectedInputs(guide, rules);
    if (
      !rules.length ||
      !expected.every((f) => f.text) ||
      !isDeepStrictEqual(expectedInputs(body, rules), expected)
    )
      throw Error("Operation declarations changed between consumer and producer captures");
    return;
  }
  if (kind === "nvidia_embed_qa") return; // The Build card independently corroborates the NGC lifecycle record.
  if (kind === "anthropic_token_rates") {
    const expected = anthropicQuotes(guide);
    if (
      source.id !== cases[kind].source ||
      !expected.length ||
      !isDeepStrictEqual(expected, anthropicQuotes(body))
    )
      throw Error("Anthropic price evidence changed before replay");
    return;
  }
  const index = source.transport
    ? linkedBundleSchema.pick({ index: true }).parse(JSON.parse(body)).index
    : { url: source.url, body };
  const facts = (text: string) => {
    if (kind === "cerebras_token_rates") return cerebrasQuotes(cerebrasGuideData(text).inventory);
    if (kind === "regional_audio") return regionalQuotes({ url: index.url, body: text });
    return publicInventory(kind, text, rules);
  };
  if (index.url !== auditCase(kind).guide || !isDeepStrictEqual(facts(index.body), facts(guide)))
    throw Error("Provider facts changed between consumer and producer captures");
}

const endpointSchema = z.object({ path: z.string() });
function hasEndpoint(endpoints: readonly unknown[] | undefined, path: string) {
  return endpoints?.some((e) => endpointSchema.safeParse(e).data?.path === path) ?? false;
}

export function modelConsumer(
  kind: Exclude<AuditKind, PriceAudit>,
  guide: string,
  models: unknown,
  provider: unknown,
  generatedAt: string,
  version: string,
  rules: readonly string[] = [],
  lookup?: ReturnType<typeof createInferencePriceLookup>,
) {
  const index = identity
    .extend({
      models: z.array(
        z.object({
          model_id: z.string(),
          variants: z.array(
            z
              .object({
                status: z.string(),
                id_kind: z.string().optional(),
                delivery_modes: z.array(z.string()).optional(),
                api_endpoints: z.array(z.unknown()).optional(),
              })
              .catchall(z.unknown()),
          ),
        }),
      ),
    })
    .parse(models);
  const info = identity
    .extend({ provider: z.object({ coverage: z.object({ status: z.string() }) }) })
    .parse(provider);
  const providerId = auditCase(kind).provider;
  const fresh =
    [index, info].every(
      (i) =>
        i.provider_id === providerId &&
        i.generated_at === generatedAt &&
        i.catalog_version === version,
    ) && info.provider.coverage.status === "fresh";
  if (isCatalogReview(kind)) {
    const sample = rules.some(pairedRule) ? readCrossCheck(kind, guide) : undefined;
    const result = bindingChecks(
      kind,
      sample?.guide ?? guide,
      rules.filter((r) => !pairedRule(r)),
      index.models,
    );
    const paired = sample
      ? crossChecks(
          kind,
          corroborate(kind, sample.guide, sample.witnesses),
          rules,
          index.models,
          { generatedAt, coreCatalogVersion: version },
          lookup,
        )
      : [];
    return {
      complete:
        fresh &&
        new Set(index.models.map((m) => m.model_id)).size === index.models.length &&
        result.complete &&
        index.models.length > 0 &&
        rules.filter(pairedRule).every((rule) => paired.some((c) => c.rule === rule)),
      checks: rules.length
        ? [...result.checks, ...paired]
        : [{ path: "/discovery/" + providerId, ok: fresh && index.models.length > 0 }],
    };
  }
  if (kind === "nvidia_retrieval_inputs") {
    const inputs = expectedInputs(guide, rules);
    return {
      complete: fresh && inputs.length > 0 && inputs.every((f) => f.text),
      checks: inputs
        .filter((f) => f.text)
        .map(({ id }) => {
          const rows = index.models.filter((m) => m.model_id === id);
          const variants =
            rows.length === 1 ? rows[0]?.variants.filter((v) => v.id_kind === "api_id") : [];
          const v = variants?.length === 1 ? variants[0] : undefined;
          return {
            path: "/retrieval/" + id + "/embeddings/modalities/input/text",
            ok:
              !!v &&
              hasEndpoint(v.api_endpoints, "/v1/embeddings") &&
              z
                .object({ input: z.array(z.string()) })
                .safeParse(v.modalities)
                .data?.input.includes("text") === true,
          };
        }),
    };
  }
  if (kind !== "nvidia_embed_qa") {
    const inventory = publicInventory(kind, guide, rules);
    const rows = new Map(index.models.map((m) => [m.model_id, m.variants]));
    return {
      complete: fresh && rows.size === index.models.length,
      checks: [...inventory].flatMap(([id, { modes, endpoints, facts }]) => {
        const variants = rows.get(id)?.filter((v) => v.id_kind === "api_id") ?? [];
        return [
          { path: "/inventory/" + id, ok: variants.length > 0 },
          ...endpoints.map((endpoint) => ({
            path: "/endpoints/" + id + endpoint,
            ok: variants.length === 1 && hasEndpoint(variants[0]?.api_endpoints, endpoint),
          })),
          ...facts.flatMap((f) => semanticChecks(kind, f.rule, id, f.values, variants)),
          ...modes.map((mode) => ({
            path: "/delivery/" + id + "/" + mode,
            ok: variants.some((v) => v.delivery_modes?.includes(mode)),
          })),
        ];
      }),
    };
  }
  const rows = index.models.filter((m) => m.model_id === "nvidia/embed-qa-4");
  const $ = loadHtml(guide);
  const configs = [...cardRecords($)].filter((row) => row.artifactName !== undefined);
  const retired = z.object({
    artifactName: z.literal("embed-qa-4"),
    attributes: z.object({
      deprecationNotice: z
        .string()
        .startsWith(
          "This API will be deprecated on 07/30/2025. It will no longer be supported after 07/30/2025.",
        ),
    }),
  });
  $("script,style").remove();
  const heading = $("h1").text().trim();
  const notice =
    heading === "embed-qa-4" && $("body").text().includes("This NIM Endpoint has been deprecated");
  const embedded =
    $("title").text().trim() === "embed-qa-4 Model by NVIDIA | NVIDIA NIM" &&
    (!heading || heading === "embed-qa-4") &&
    configs.length === 1 &&
    retired.safeParse(configs[0]).success;
  const owned =
    $('link[rel="canonical"]').length === 1 &&
    $('link[rel="canonical"]').attr("href") === cases.nvidia_embed_qa.guide &&
    (notice || embedded);
  return {
    complete: owned && fresh,
    checks: [
      {
        path: "/models/nvidia/embed-qa-4/lifecycle",
        model_id: "nvidia/embed-qa-4",
        expected: "deprecated without a published operation",
        observed: rows.flatMap((m) => m.variants),
        ok:
          rows.length === 1 &&
          !!rows[0]?.variants.length &&
          rows[0].variants.every((v) => v.status === "deprecated" && !v.api_endpoints?.length),
      },
    ],
  };
}

const refreshSchema = z.object({
  generated_at: z.iso.datetime(),
  catalog_version: hash,
  providers: z.array(
    z.object({
      provider_id: z.string(),
      publication: z.string(),
      pricing_publication: z.string(),
      attempt: z
        .object({
          outcome: z.string(),
          pricing: z
            .object({ outcome: z.string(), failure_code: z.string().optional() })
            .optional(),
          sources: z.array(
            z.object({
              source_id: z.string(),
              outcome: z.string(),
              dependency_failures: z.array(z.object({ dependency_id: z.string() })).optional(),
              dependency_failures_omitted: z.number().optional(),
            }),
          ),
        })
        .optional(),
    }),
  ),
});
export async function verify(
  dir: string,
  kind: AuditKind,
  rules: readonly string[] = [],
  data = "data",
) {
  const meta = z
    .object({
      kind: auditKind.default("regional_audio"),
      observed_at: z.iso.datetime(),
      hashes: z.record(z.string(), hash),
    })
    .parse(JSON.parse(await readFile(join(dir, "capture.json"), "utf8")));
  if (meta.kind !== kind) throw new Error("Capture belongs to another audit");
  async function load(name: string) {
    const body = await readFile(join(dir, name), "utf8");
    if (sha256(body) !== meta.hashes[name]) throw new Error("Capture digest mismatch: " + name);
    return body;
  }
  const guide = await load("guide");
  const { provider, source } = auditCase(kind);
  const refresh = refreshSchema.parse(
    JSON.parse(await readFile(join(data, "refresh-summary.json"), "utf8")),
  );
  const current = refresh.providers.find((p) => p.provider_id === provider);
  const attempt = current?.attempt;
  const origin = attempt?.sources.find((s) => s.source_id === source);
  const accepted =
    current?.publication === "accepted" &&
    attempt?.outcome === "accepted" &&
    !!origin &&
    ["changed", "unchanged"].includes(origin.outcome);
  const snapshot = {
    generatedAt: refresh.generated_at,
    coreCatalogVersion: refresh.catalog_version,
  };
  const status = (complete: boolean, checks: readonly { ok: boolean }[]) =>
    !accepted || !complete || !checks.length
      ? "inconclusive"
      : checks.every((c) => c.ok)
        ? "verified"
        : "mismatch";
  async function loadPricing() {
    const published = inferencePriceMappingSchema.parse(JSON.parse(await load("mapping")));
    const pinned = inferencePriceMappingSchema.parse(
      JSON.parse(await readFile(join(data, "inference-pricing.json"), "utf8")),
    );
    if (
      pinned.core_catalog_version !== published.core_catalog_version ||
      pinned.pricing_data_version !== published.pricing_data_version
    )
      throw new Error("Site and checked-out snapshot differ");
    const partition = reviewPricePartition(provider, await load("prices"), published);
    const { retained, lookup } = partition;
    if (
      retained &&
      (current?.pricing_publication !== "retained" ||
        attempt?.pricing?.outcome !== "failed" ||
        attempt.pricing.failure_code !== retained.refresh_failure.code ||
        partition.snapshot.coreCatalogVersion !== snapshot.coreCatalogVersion ||
        partition.snapshot.generatedAt !== snapshot.generatedAt ||
        retained.refresh_failure.attempted_at !== snapshot.generatedAt ||
        Date.parse(retained.observed_at) >= Date.parse(snapshot.generatedAt))
    )
      throw Error("Retained public pricing does not match the failed refresh");
    const fresh =
      current?.pricing_publication === "accepted" &&
      attempt?.pricing?.outcome === "accepted" &&
      published.core_catalog_version === snapshot.coreCatalogVersion;
    return { lookup, retained, fresh, pricingDataVersion: published.pricing_data_version };
  }
  if (!priceAudit(kind)) {
    const pricing = rules.includes(pairedPricing) ? await loadPricing() : undefined;
    const { complete, checks: observed } = modelConsumer(
      kind,
      guide,
      JSON.parse(await load("models")),
      JSON.parse(await load("provider")),
      snapshot.generatedAt,
      snapshot.coreCatalogVersion,
      rules,
      pricing?.fresh ? pricing.lookup : undefined,
    );
    const checks: { path: string; ok: boolean }[] = [...observed];
    if (
      kind === "vercel_inventory" &&
      accepted &&
      !origin.dependency_failures_omitted &&
      !origin.dependency_failures?.some((f) => f.dependency_id === autoRouterPage) &&
      nativeRows
        .parse(JSON.parse(guide))
        .data.some(
          (row) => row.id === "vercel/auto" && row.kind === "router" && row.pricing === undefined,
        ) &&
      checks.some((c) => c.path === "/inventory/vercel/auto" && c.ok)
    )
      checks.push({ path: autoRouterProof, ok: true });
    if (kind !== "nvidia_embed_qa")
      return {
        ...meta,
        rules,
        source: auditCase(kind).guide,
        snapshot: pricing
          ? { ...snapshot, pricingDataVersion: pricing.pricingDataVersion }
          : snapshot,
        ...(pricing?.retained && { retained_pricing: pricing.retained }),
        status: status(complete && !pricing?.retained, checks),
        checks,
      };
    const unresolved = origin?.dependency_failures?.some(
      (f) => f.dependency_id === "nvidia-nim-retrieval/nvidia-embedding-2b-infer",
    );
    const state = fetchStateSchema.parse(
      JSON.parse(await readFile(join(data, "fetch-state.json"), "utf8")),
    );
    const receipt = state.sources[source + "/embed-qa-4-lifecycle"];
    const adopted =
      receipt?.lastSuccessAt === snapshot.generatedAt &&
      receipt.checkedAt === snapshot.generatedAt &&
      receipt.consecutiveFailures === 0 &&
      !!receipt.contentHash;
    return {
      ...meta,
      lifecycle_digest: receipt?.contentHash,
      source: auditCase(kind).guide,
      snapshot,
      status: status(complete && adopted && !unresolved, checks),
      checks,
    };
  }
  const pricing = await loadPricing();
  const { lookup, pricingDataVersion } = pricing;
  const result = lookup ? checkPrices(kind, lookup, guide) : { complete: false, checks: [] };
  const fresh =
    pricing.fresh && result.checks.every((c) => c.snapshot.generatedAt === snapshot.generatedAt);
  return {
    ...meta,
    source: auditCase(kind).guide,
    snapshot: { ...snapshot, pricingDataVersion },
    ...(pricing.retained && { retained_pricing: pricing.retained }),
    status: status(fresh && result.complete, result.checks),
    checks: result.checks,
  };
}

export function checkPrices(
  kind: PriceAudit,
  lookup: ReturnType<typeof createInferencePriceLookup>,
  guide: string,
) {
  if (kind === "cerebras_token_rates") {
    const { inventory, developer } = cerebrasGuideData(guide);
    return checkCerebras(lookup, inventory, developer);
  }
  if (kind === "anthropic_token_rates") {
    const { provider, source } = cases[kind];
    const checks = anthropicQuotes(guide).map((q) => {
      const selectors = [select(provider, "inference_geo", "global")];
      if (q.mode === "request") selectors.push(select(provider, "speed", "standard"));
      const result = lookup({
        provider_id: provider,
        model_id: q.model_id,
        execution_mode: q.mode,
        selectors,
        meter: { namespace: "kmodels", value: q.meter },
      });
      const rate = checkedRate(result, q.meter, q.amount, 1_000_000n, source, [
        ...selectors,
        {
          kind: "categorical",
          dimension: { namespace: "kmodels", value: "execution" },
          value: { namespace: "kmodels", value: q.mode },
        },
      ]);
      return {
        ...q,
        ...rate,
        ok:
          rate.ok &&
          result.candidates.length === 1 &&
          result.candidates[0]?.model_ref === provider + "/" + q.model_id,
        path: "/public_token_rates/" + q.model_id + "/" + q.mode + "/" + q.meter,
      };
    });
    return { checks, complete: checks.length > 0 };
  }
  const checks = regionalQuotes({ url: pricingGuide, body: guide }).map((q) =>
    checkConsumer(lookup, q),
  );
  return {
    checks,
    complete: auditRegions.every((region) =>
      ["input_audio", "output_text"].every(
        (meter) => checks.filter((c) => c.region === region && c.meter === meter).length === 1,
      ),
    ),
  };
}

function cerebrasGuideData(text: string) {
  const raw: unknown = JSON.parse(text);
  const capture = z.strictObject({ inventory: z.string(), developer: z.string() }).safeParse(raw);
  if (!capture.success) return { inventory: raw, developer: undefined };
  const inventory: unknown = JSON.parse(capture.data.inventory);
  return { inventory, developer: capture.data.developer };
}

// Independently check Developer prices in the publisher's embedded table. The public
// inventory binds the exact display name to the API ID but cannot attest a preview zero.
function developerPrices(page: string) {
  const sections = page.replaceAll('\\"', '"').split('"text":"Developer Tier Pricing"');
  if (sections.length !== 2) return;
  // Stop before the next content block so another tier cannot supply the row.
  const section = sections[1]?.split('"_type":"block"', 1)[0];
  const table = section?.match(/"rows":(\[\{.*?\}\])\}/)?.[1];
  if (!table) return;
  try {
    const [header, ...rows] = z
      .array(z.object({ cells: z.array(z.string()).length(4) }))
      .parse(JSON.parse(table));
    if (!isDeepStrictEqual(header?.cells, ["Model", "Speed", "Input", "Output"])) return;
    return (name: string, field: string) => {
      if (!name) return;
      const matches = rows.filter(({ cells }) => cells[0]?.replace(/^\[[^\]]+\]/, "") === name);
      if (matches.length !== 1) return;
      return matches[0]?.cells[field === "prompt" ? 2 : 3]?.match(
        /^\$\$((?:0|[1-9]\d{0,11})(?:\.\d{1,18})?)\/M tokens$/,
      )?.[1];
    };
  } catch {
    return undefined;
  }
}

export function checkCerebras(
  lookup: ReturnType<typeof createInferencePriceLookup>,
  raw: unknown,
  developer?: string,
) {
  const { complete, quotes } = cerebrasQuotes(raw);
  const prices = developerPrices(developer ?? "");
  let verified = complete;
  const checks = quotes.flatMap((q) => {
    const { previewName } = q;
    const preview = previewName !== undefined;
    const expected = preview ? prices?.(previewName, q.field) : q.amount;
    if (expected === undefined) {
      verified = false;
      return [];
    }
    const result = lookup({
      provider_id: "cerebras",
      model_id: q.model_id,
      meter: { namespace: "kmodels", value: q.meter },
    });
    return {
      ...q,
      ...checkedRate(
        result,
        q.meter,
        expected,
        preview ? 1_000_000n : 1n,
        preview ? "cerebras-catalog" : "cerebras-models",
        [],
      ),
      ...(preview ? { developer_per_million: expected } : {}),
      path: "/public_token_rates/" + q.model_id + "/" + q.field,
    };
  });
  return { complete: verified, checks };
}

if (process.argv[1] && resolve(process.argv[1]) === fileURLToPath(import.meta.url)) {
  const [mode, dir, raw] = process.argv.slice(2);
  if (mode === "list") {
    console.log(auditKind.options.join("\n"));
    process.exit(0);
  }
  const kind = auditKind.parse(raw ?? "regional_audio");
  if (!dir) throw new Error("Expected capture or verify and a directory");
  const rules = z.array(z.string()).parse(JSON.parse(process.env.SEMANTIC_RULES || "[]"));
  if (mode === "capture") await capture(dir, kind, rules);
  else if (mode === "verify") {
    const r = await verify(dir, kind, rules);
    console.log(JSON.stringify(r, null, 2));
    if (r.status !== "verified") process.exitCode = 1;
  } else throw new Error("Unknown audit mode");
}
