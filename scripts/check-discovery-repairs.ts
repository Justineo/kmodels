import { readFile, writeFile, mkdir } from "node:fs/promises";
import { join } from "node:path";
import { isDeepStrictEqual } from "node:util";
import { z } from "zod";
import { readCollectionShard } from "../src/catalog/collection-shards.ts";
import { readBoundedJson, replayRepairEvidence } from "./replay-catalog-evidence.ts";
import { manifests } from "../src/catalog/manifests.ts";
import {
  catalogRepairCandidates,
  type CatalogRepairCandidate,
} from "../src/catalog/catalog-repair.ts";
import { retailMeterKeys, azureRetailSourceId } from "../src/catalog/azure-retail-publication.ts";
import { unitPriceSchema } from "../src/catalog/pricing-schema.ts";
import { webRequestServices, webRequestsFreeFrom } from "../src/catalog/pricing-audit.ts";
import { isStandardUnit } from "../src/catalog/pricing-commercial-assembly.ts";
import {
  readStoredPricingCompilation,
  type PricingReplaySource,
} from "../src/catalog/pricing-compilation.ts";
import { matchesUnitAmount } from "./token-rate.ts";
import {
  missingRetailScopes,
  publishedRetailScopes,
  publishedDurations,
} from "./self-heal/price-proof.ts";
import { fetchStateSchema, type FetchState } from "../src/catalog/fetch.ts";
import {
  sourceRefreshAttemptSchema,
  type SourceRefreshAttempt,
} from "../src/catalog/refresh-attempt.ts";
import { contractFindings } from "../src/catalog/source-contract.ts";
import { assetPackManifestSchema } from "../src/catalog/asset-pack.ts";
import { sha256 } from "../src/catalog/io.ts";
import { validatePriceData } from "../src/pricing/validation.ts";
import {
  assemblyTargets,
  catalogOnly,
  collectedRelocations,
  incidentLedger,
  recoveryTargets,
} from "./self-heal/incidents.ts";

const json = async (p: string): Promise<unknown> => JSON.parse(await readFile(p, "utf8"));
export async function verifyShard(path: string, dir: string) {
  const shard = await readCollectionShard(path);
  for (const p of shard.batch.results)
    for (const attempt of p.attempt.sources) {
      const repair = attempt.discovery_repair;
      if (!repair) continue;
      const source = p.sources.find((s) => s.id === attempt.source_id);
      const hash = attempt.acquisition_evidence_hash;
      if (!source || !hash || !["changed", "unchanged"].includes(attempt.outcome))
        throw Error("Missing accepted source or acquisition receipt: " + attempt.source_id);
      const base = join(dir, source.id + "-" + hash);
      let context: unknown;
      try {
        context = await readBoundedJson(base + ".context.json.gz");
      } catch (err) {
        if (!(err instanceof Error && "code" in err && err.code === "ENOENT")) throw err;
      }
      const result = await replayRepairEvidence(
        source.id,
        await readBoundedJson(base + ".json.gz"),
        context,
      );
      if (
        !("discovery" in result) ||
        !isDeepStrictEqual(result.discovery?.receipt, repair) ||
        result.discovery.body_hash !== source.content_hash ||
        result.source_hash !== hash ||
        result.observed_at !== source.observed_at ||
        result.models.length !== attempt.parsed_models ||
        result.models.some((m) => !p.models.some((row) => row.uid === m.uid))
      )
        throw Error("Offline discovery or model assembly disagreed: " + source.id);
      console.log(
        JSON.stringify({
          source: source.id,
          original: repair.original_count,
          accepted: repair.accepted_count,
          models: result.models.length,
          evidence: hash,
        }),
      );
    }
}

const summary = z.object({
  generated_at: z.iso.datetime(),
  catalog_version: z.string(),
  providers: z.array(
    z.object({
      provider_id: z.string(),
      status: z.string(),
      publication: z.string(),
      pricing_publication: z.string(),
      attempt: z
        .object({
          outcome: z.string(),
          sources: z.array(sourceRefreshAttemptSchema),
          pricing: z.object({ outcome: z.string() }).optional(),
        })
        .optional(),
    }),
  ),
});
const sourceProof = z.object({ id: z.string(), content_hash: z.string(), observed_at: z.string() });
const termProof = z.object({
  kind: z.string(),
  variants: z
    .array(
      z.object({
        evidence: z.array(z.object({ source_ref: z.string() })).optional(),
        price: unitPriceSchema.optional(),
      }),
    )
    .optional(),
});
const catalogProof = z.object({
  generated_at: z.string(),
  catalog_version: z.string(),
  sources: z.array(sourceProof.extend({ provider_id: z.string() })),
  models: z.array(
    z.object({ provider_id: z.string(), uid: z.string(), source_refs: z.array(z.string()) }),
  ),
});

function publishedVariants(models: unknown, at: string, version: string) {
  const exported = z
    .object({
      generated_at: z.literal(at),
      catalog_version: z.literal(version),
      models: z.array(z.object({ variants: z.array(z.object({ uid: z.string() })) })),
    })
    .parse(models);
  return new Set(exported.models.flatMap((m) => m.variants.map((v) => v.uid)));
}

export function publishedAssembly(
  provider: string,
  catalog: z.infer<typeof catalogProof>,
  models: unknown,
  lookup: unknown,
) {
  const variants = publishedVariants(models, catalog.generated_at, catalog.catalog_version);
  const expected = catalog.models.filter((m) => m.provider_id === provider);
  if (
    !expected.length ||
    variants.size !== expected.length ||
    !expected.every((m) => variants.has(m.uid))
  )
    return false;
  if (catalogOnly(provider)) return lookup === undefined;
  const { providers, snapshot } = validatePriceData(lookup);
  const p = providers.find((part) => part.snapshot.provider_id === provider);
  return (
    snapshot.generatedAt === catalog.generated_at &&
    snapshot.coreCatalogVersion === catalog.catalog_version &&
    p?.snapshot.observed_at === catalog.generated_at &&
    p.snapshot.publication === "fresh" &&
    p.models.length === variants.size &&
    p.models.every((m) => variants.has(m.model_ref)) &&
    p.books.some((b) => b.offers.some((o) => o.terms.some((t) => t.kind === "rate")))
  );
}

// Direct requests and model-triggered tools share a public offer. Check exact
// scopes so a free state cannot accidentally cover the paid operation.
export function publishedWebRequests(lookup: unknown, source: PricingReplaySource) {
  if (source.source_id !== "deepseek-catalog") return false;
  const { providers, snapshot } = validatePriceData(lookup);
  const provider = providers.find((p) => p.snapshot.provider_id === "deepseek");
  const owner = provider?.sources.find((s) => s.id === source.source_id);
  if (
    provider?.snapshot.publication !== "fresh" ||
    provider.snapshot.observed_at !== snapshot.generatedAt ||
    owner?.content_hash !== source.content_hash ||
    owner.observed_at !== snapshot.generatedAt
  )
    return false;
  const choice = (dimension: string, value: string) => ({
    kind: "categorical",
    dimension: { namespace: "kmodels", value: dimension },
    values: [{ namespace: "provider", provider_id: "deepseek", value }],
  });
  const scope = (id: number, currency?: string) => {
    const all_of = currency
      ? [choice("billing_currency", currency), choice("operation", "standalone")]
      : [choice("operation", "server_tools")];
    return isDeepStrictEqual(provider.applicabilities[id], { any_of: [{ all_of }] });
  };
  return webRequestServices.every(({ key, meter, signal }) => {
    const bookKey = "service:" + key;
    const facts = source.commercial_facts?.filter(
      (f) => f.resource_key === key && f.book_key === bookKey && !f.model_refs.length,
    );
    const rates = facts?.find((f) => f.offer_key === "standalone")?.price_facts;
    const state = facts?.find((f) => f.offer_key === "server_tools")?.state_facts?.[0];
    const [book, duplicate] = provider.books.filter(
      (b) => b.scope.kind === "provider_resource" && b.scope.resource_key === key,
    );
    const offer = book?.offers[0];
    const term = offer?.terms[0];
    const free = offer?.states[0];
    if (
      duplicate ||
      book?.book_key !== bookKey ||
      book.scope.kind !== "provider_resource" ||
      book.scope.model_refs.length ||
      book.scope.resource_kind.namespace !== "kmodels" ||
      book.scope.resource_kind.value !== "service" ||
      book.offers.length !== 1 ||
      offer?.offer_key !== "public" ||
      offer.states.length !== 1 ||
      state?.state !== "free" ||
      state.conditions.effective_from !== webRequestsFreeFrom ||
      free?.state !== "free" ||
      !scope(free.applicability_id) ||
      !isDeepStrictEqual(free.validity, {
        from: { value: webRequestsFreeFrom, precision: "datetime", inclusive: true },
      }) ||
      !isDeepStrictEqual(free.evidence, [
        { source_ref: owner.id, locator: state.source_locator },
      ]) ||
      offer.terms.length !== 1 ||
      term?.kind !== "rate" ||
      term.meter.namespace !== "kmodels" ||
      term.meter.value !== meter ||
      term.variants.length !== 2 ||
      rates?.length !== 2
    )
      return false;
    return ["USD", "CNY"].every((currency) => {
      const url =
        currency === "USD" ? owner.url : "https://api-docs.deepseek.com/zh-cn/quick_start/pricing/";
      const locator = {
        kind: "table",
        value: url + (key === "web-fetch" ? ": Fetch" : ": Search"),
      };
      const quote = rates.find(
        (f) =>
          f.currency === currency &&
          f.conditions.billing_currency === currency &&
          f.meter === meter &&
          f.unit === "thousand_requests" &&
          f.charge_binding?.signal.value === signal &&
          f.charge_binding.aggregation === "request" &&
          isDeepStrictEqual(f.source_locator, locator),
      );
      return (
        quote &&
        term.variants.some(
          ({ price, validity, applicability_id, evidence }) =>
            !validity &&
            scope(applicability_id, currency) &&
            price.denomination.kind === "fiat" &&
            price.denomination.currency === currency &&
            isStandardUnit(price.per, "request") &&
            matchesUnitAmount(price.value, quote.price, 1000n) &&
            isDeepStrictEqual(evidence, [{ source_ref: owner.id, locator }]),
        )
      );
    });
  });
}

// Verify the source's actual output in the deployed partition. A clean parser on
// an empty inventory or a price book owned by another source proves nothing.
export function publishedSource(
  snapshot: {
    provider: string;
    at: string;
    catalog_version: string;
    source: string;
    source_hash: string;
  },
  pricing: boolean,
  catalog: z.infer<typeof catalogProof>,
  models: unknown,
  lookup: unknown,
) {
  const { provider, at, source, source_hash, catalog_version } = snapshot;
  const matches = (s: { id: string; content_hash: string; observed_at: string }) =>
    s.id === source && s.content_hash === source_hash && s.observed_at === at;
  if (pricing) {
    const partition = z
      .object({
        providers: z.array(
          z.object({
            snapshot: z.object({
              provider_id: z.string(),
              observed_at: z.string(),
              publication: z.string(),
            }),
            sources: z.array(sourceProof),
            books: z.array(z.object({ offers: z.array(z.object({ terms: z.array(termProof) })) })),
          }),
        ),
      })
      .parse(lookup);
    return partition.providers.some(
      (p) =>
        p.snapshot.provider_id === provider &&
        p.snapshot.observed_at === at &&
        p.snapshot.publication === "fresh" &&
        p.sources.some(matches) &&
        p.books.some((book) =>
          book.offers.some((offer) =>
            offer.terms.some(
              (term) =>
                term.kind === "rate" &&
                term.variants?.some(
                  (v) => v.price && v.evidence?.some((e) => e.source_ref === source),
                ),
            ),
          ),
        ),
    );
  }
  if (
    catalog.generated_at !== at ||
    catalog.catalog_version !== catalog_version ||
    !catalog.sources.some((s) => s.provider_id === provider && matches(s))
  )
    return false;
  const variants = publishedVariants(models, at, catalog_version);
  const owned = catalog.models.filter(
    (m) => m.provider_id === provider && m.source_refs.includes(source),
  );
  return owned.length > 0 && owned.every((m) => variants.has(m.uid));
}

// A later, accepted parse can expose separate field obligations. They remain
// in the repair queue and cannot close an earlier field or pricing incident.
export function blocksSourceRecovery(candidate: CatalogRepairCandidate, parseOnly: boolean) {
  return (
    !parseOnly ||
    candidate.trigger !== "source_contract_change" ||
    candidate.triggers?.some((t) => t !== "source_contract_change") === true ||
    !candidate.diagnostics.length ||
    // catalogRepairCandidates only copies explicit rejections onto individual diagnostics.
    candidate.diagnostics.some((d) => d.disposition === "reject")
  );
}

export function freshSource(
  state: FetchState,
  source: string,
  at: string,
  dependencies: readonly string[] = [],
) {
  for (const key of [source, ...dependencies]) {
    if (key !== source && !key.startsWith(source + "/")) return;
    const current = state.sources[key];
    if (
      !current?.contentHash ||
      current.checkedAt !== at ||
      current.lastSuccessAt !== at ||
      current.consecutiveFailures !== 0
    )
      return;
  }
  return state.sources[source]?.contentHash;
}

function completeCapture(s: SourceRefreshAttempt, pricing: boolean) {
  if (!s.parsed_models || !["changed", "unchanged"].includes(s.outcome)) return false;
  if (s.dependency_failures?.length || s.dependency_failures_omitted || s.contract_findings_omitted)
    return false;
  if (pricing && (!s.pricing_reconciliation || !s.pricing_extraction?.normalized_facts))
    return false;
  return contractFindings(s).every(
    (f) => f.disposition === "accept_with_signal" && f.diagnostic_count === f.diagnostics.length,
  );
}

async function publication(
  dir: string,
  capture: boolean,
  deploymentRun?: string,
  history?: string,
) {
  if (deploymentRun !== undefined && !/^[1-9]\d*$/.test(deploymentRun))
    throw Error("Invalid deployment run ID");
  const input = await json("data/refresh-summary.json");
  const report = summary.parse(input);
  const unresolved = catalogRepairCandidates(input);
  let catalog: z.infer<typeof catalogProof> | undefined;
  const pack = assetPackManifestSchema.parse(await json("data/export-assets.json"));
  const state = fetchStateSchema.parse(await json("data/fetch-state.json"));
  const ledger = history ? incidentLedger.parse(await json(history)) : undefined;
  const recoveries = [];
  const captured = new Set<string>();
  for (const p of report.providers) {
    const sources = p.attempt?.sources.filter((s) => s.discovery_repair) ?? [];
    const manifest = manifests.find((m) => m.provider.id === p.provider_id);
    const expectedPricing = catalogOnly(p.provider_id) ? "not_observed" : "accepted";
    const fresh =
      ledger &&
      p.status === "fresh" &&
      p.publication === "accepted" &&
      p.attempt?.outcome === "accepted" &&
      p.pricing_publication === expectedPricing &&
      p.attempt.pricing?.outcome === expectedPricing;
    const assemblies =
      fresh && !unresolved.some((c) => c.provider_id === p.provider_id && c.scope === "provider")
        ? assemblyTargets(ledger, p.provider_id).filter((t) => t.after < report.generated_at)
        : [];
    const recovered = [];
    const targets = fresh ? recoveryTargets(ledger, p.provider_id) : [];
    for (const { item, source, original, repair, after, parseOnly, dependencies } of targets) {
      if (after >= report.generated_at) continue;
      const s = p.attempt?.sources.find((s) => s.source_id === source);
      const obligations = item.pricing_obligations;
      const pricing = !!obligations || item.triggers.includes("source_pricing_structure");
      if (!s || !completeCapture(s, pricing)) continue;
      if (unresolved.some((c) => c.source_id === source && blocksSourceRecovery(c, parseOnly)))
        continue;
      const contentHash = freshSource(state, source, report.generated_at, dependencies);
      if (!contentHash) continue;
      if (
        !repair &&
        !obligations &&
        !dependencies &&
        !s.extractor_changed &&
        original.includes(contentHash)
      )
        continue;
      recovered.push({
        obligations,
        pricing,
        receipt: {
          kind: "source_recovery",
          id: item.id,
          observation: item.run,
          repair,
          source,
          provider: p.provider_id,
          source_hash: contentHash,
          catalog_version: report.catalog_version,
          at: report.generated_at,
          run: deploymentRun,
        },
      });
    }
    if (!sources.length && !recovered.length && !assemblies.length) continue;
    if (
      p.publication !== "accepted" ||
      p.attempt?.outcome !== "accepted" ||
      (p.pricing_publication !== "accepted" && p.pricing_publication !== "not_observed")
    )
      throw Error("Unaccepted discovery publication: " + p.provider_id);
    if (!manifest) throw Error("Unregistered provider");
    for (const s of sources) {
      const repair = s.discovery_repair;
      if (
        !repair ||
        !s.acquisition_evidence_hash ||
        !s.parsed_models ||
        !["changed", "unchanged"].includes(s.outcome) ||
        !manifest.sources.some((m) => m.id === s.source_id && m.url === repair.from)
      )
        throw Error("Missing discovery source proof");
      for (const d of [
        { key: s.source_id + "/index", sha256: repair.index_sha256 },
        ...repair.documents,
      ]) {
        const current = state.sources[d.key];
        if (
          current?.lastSuccessAt !== report.generated_at ||
          current.contentHash !== d.sha256 ||
          current.consecutiveFailures !== 0
        )
          throw Error("Stale discovery evidence: " + d.key);
      }
    }
    const paths = [
      "providers/" + p.provider_id + "/models/index.json",
      "providers/" + p.provider_id + "/index.json",
    ];
    if (p.pricing_publication === "accepted")
      paths.push("pricing/lookup/providers/" + p.provider_id + ".json", "pricing/inference.json");
    const hashes: string[] = [];
    for (const path of paths) {
      const asset = pack.assets.find((a) => a.file_name === path);
      if (!asset) throw Error("Missing expected public asset: " + path);
      hashes.push(asset.source_sha256);
      const file = join(dir, path.replaceAll("/", "_"));
      if (capture) {
        if (captured.has(path)) continue;
        captured.add(path);
        const response = await fetch(new URL(path, "https://kmodels.void.app/"), {
          redirect: "error",
          signal: AbortSignal.timeout(60000),
        });
        if (!response.ok) throw Error("Published consumer returned " + response.status);
        const parts: Buffer[] = [];
        let bytes = 0;
        if (!response.body) throw Error("Empty publication");
        for await (const chunk of response.body) {
          bytes += chunk.byteLength;
          if (bytes > asset.source_length) throw Error("Oversized published asset");
          parts.push(Buffer.from(chunk));
        }
        await writeFile(file, Buffer.concat(parts));
      } else if (sha256(await readFile(file)) !== asset.source_sha256)
        throw Error("Deployed bytes differ from accepted export: " + path);
    }
    if (!capture && (recovered.length || assemblies.length)) {
      z.object({
        generated_at: z.literal(report.generated_at),
        catalog_version: z.literal(report.catalog_version),
        provider: z.object({ coverage: z.object({ status: z.literal("fresh") }) }),
      }).parse(await json(join(dir, "providers_" + p.provider_id + "_index.json")));
      catalog ??= catalogProof.parse(await json("data/catalog.json"));
      const models = await json(join(dir, "providers_" + p.provider_id + "_models_index.json"));
      const prices =
        expectedPricing === "accepted"
          ? await json(join(dir, "pricing_lookup_providers_" + p.provider_id + ".json"))
          : undefined;
      if (
        assemblies.length &&
        catalog.generated_at === report.generated_at &&
        catalog.catalog_version === report.catalog_version &&
        publishedAssembly(p.provider_id, catalog, models, prices)
      ) {
        for (const { item, repair } of assemblies)
          recoveries.push({
            kind: "assembly_recovery",
            id: item.id,
            provider: p.provider_id,
            observation: item.run,
            assembly_hash: item.assembly_hash,
            repair,
            assets: hashes,
            run: deploymentRun,
            catalog_version: report.catalog_version,
            at: report.generated_at,
            verified_at: new Date().toISOString(),
          });
      }
      const compilation = recovered.some((r) => r.obligations)
        ? await readStoredPricingCompilation("data/pricing-inputs.json.gz")
        : undefined;
      let retail: { accepted: Set<string>; published: Set<string> } | undefined;
      for (const { receipt: e, obligations, pricing: pricingIncident } of recovered) {
        const pricing =
          pricingIncident ||
          manifest.sources.some(
            (s) =>
              s.id === e.source && s.role === "overlay" && s.fields.some((f) => f === "pricing"),
          );
        if (pricing && expectedPricing !== "accepted") continue;
        const lookup = pricing ? prices : undefined;
        if (obligations) {
          const source = compilation?.providers
            .find((p) => p.provider_id === e.provider)
            ?.sources.find((s) => s.source_id === e.source);
          if (
            !source ||
            compilation?.core_catalog_version !== e.catalog_version ||
            source.content_hash !== e.source_hash ||
            (obligations.web_requests && !publishedWebRequests(lookup, source)) ||
            (obligations.duration.length &&
              !publishedDurations(lookup, source, obligations.duration))
          ) {
            console.warn("Missing accepted pricing evidence for " + e.source);
            continue;
          }
          if (obligations.retail.length) {
            if (source.source_id !== azureRetailSourceId) continue;
            retail ??= {
              accepted: retailMeterKeys(source),
              published: publishedRetailScopes(lookup),
            };
            const { accepted, published } = retail;
            const absent = obligations.retail.filter((key) => !accepted.has(key));
            const missing = missingRetailScopes(published, obligations.retail);
            if (absent.length || missing.length) {
              console.warn("Unresolved Retail scopes", {
                incident: e.id,
                required: obligations.retail.length,
                absent_from_input: absent.length,
                without_published_rate: missing.length,
              });
              continue;
            }
          }
        }
        if (!publishedSource(e, pricing, catalog, models, lookup)) {
          console.warn("Missing published source output for " + e.source);
          continue;
        }
        recoveries.push({ ...e, assets: hashes, verified_at: new Date().toISOString() });
      }
    }
    if (!capture)
      console.log(
        JSON.stringify({
          provider: p.provider_id,
          catalog_version: report.catalog_version,
          generated_at: report.generated_at,
          sources: sources.map((s) => ({
            id: s.source_id,
            models: s.parsed_models,
            acquisition: s.acquisition_evidence_hash,
            original: s.discovery_repair?.original_count,
            accepted: s.discovery_repair?.accepted_count,
          })),
          published: paths,
        }),
      );
  }
  if (!capture && deploymentRun !== undefined)
    await writeFile(
      join(dir, "events.json"),
      JSON.stringify([
        ...collectedRelocations(report, deploymentRun).map((e) => ({
          ...e,
          stage: "published",
        })),
        ...recoveries,
      ]),
    );
}
if (process.argv[1] === import.meta.filename) {
  const [command, dir, path, history] = process.argv.slice(2);
  if (!dir) throw Error("Expected a directory");
  if (command === "shard" && path) await verifyShard(path, dir);
  else if (command === "capture" || command === "published") {
    await mkdir(dir, { recursive: true });
    await publication(
      dir,
      command === "capture",
      command === "published" ? path : undefined,
      command === "published" ? history : path,
    );
  } else throw Error("Unknown discovery check");
}
