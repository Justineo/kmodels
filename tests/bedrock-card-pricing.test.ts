import { readFile } from "node:fs/promises";
import { describe, expect, it } from "vite-plus/test";
import { parseSource } from "../src/catalog/adapters.ts";
import { manifests, type SourceManifest } from "../src/catalog/manifests.ts";
import { assembleParsedProviderPricing } from "../src/catalog/pricing-adapter.ts";
import { catalogRepairCandidates } from "../src/catalog/catalog-repair.ts";
import {
  sourcePricingReconciliation,
  type PricingReconciliationItem,
} from "../src/catalog/pricing-reconciliation.ts";
const manifest = manifests.find(({ provider }) => provider.id === "amazon-bedrock");
if (manifest === undefined) throw new Error("Missing Bedrock manifest");
const primarySource = manifest.sources[0];
if (primarySource === undefined) throw new Error("Missing Bedrock source");
const source: SourceManifest = primarySource;
const provider = { ...manifest.provider, source_ids: manifest.sources.map(({ id }) => id) };
const observedAt = "2026-10-19T04:27:08.089Z";
async function nativeBundle(withBulk = false) {
  const card = {
    url: "https://docs.aws.amazon.com/bedrock/latest/userguide/model-card-openai-gpt-6-astra.md",
    body: await readFile(
      new URL("./fixtures/bedrock/model-card-gpt6-context.md", import.meta.url),
      "utf8",
    ),
  };
  const documents = [card];
  if (withBulk)
    documents.push({
      url: "https://pricing.us-east-1.amazonaws.com/offers/v1.0/aws/AmazonBedrockFoundationModels/current/index.json",
      body: await readFile(
        new URL("./fixtures/bedrock/context-price-list.json", import.meta.url),
        "utf8",
      ),
    });
  return {
    index: {
      url: "https://docs.aws.amazon.com/bedrock/latest/userguide/model-cards.md",
      body: "# Model cards",
    },
    documents,
  };
}
function parse(
  bundle: Awaited<ReturnType<typeof nativeBundle>>,
  findings: PricingReconciliationItem[] = [],
) {
  return parseSource({
    provider,
    source,
    body: JSON.stringify(bundle),
    observedAt,
    onPricingReconciliation: (item) => findings.push(item),
  });
}
function astra(result: ReturnType<typeof parse>) {
  const model = result.models.find(({ model_id }) => model_id === "openai.gpt-6-astra");
  if (model === undefined) throw new Error("Missing Astra model");
  return model;
}
describe("native Bedrock card tariffs", () => {
  it("separates Marketplace Ultrafast and preserves delimited cache TTLs", async () => {
    const bundle = await nativeBundle(true);
    const bulk = bundle.documents[1];
    if (!bulk) throw new Error("Missing price list");
    bulk.body = bulk.body
      .replace(
        "cache_read_tokens_global_standard-Units",
        "cache_write_tokens_30m_global_ultrafast-Units",
      )
      .replace("Prompt cache read input tokens", "Prompt cache write input tokens ultrafast")
      .replace("|cache_read_tokens_global_standard", "|cache_write_tokens_30m_global_ultrafast");
    const sku = "9AQR85SFAAR5A5BT";
    const model = astra(parse(bundle));
    expect(model.price_facts.filter((r) => r.source_locator?.value.includes(sku))).toMatchObject([
      {
        meter: "cache_write_text",
        conditions: { cache_ttl_seconds: 1800, service_tier: "ultrafast", operation: "responses" },
      },
    ]);
    bulk.body = bulk.body.replace("ultrafast-Units", "express-Units");
    const findings: PricingReconciliationItem[] = [];
    const drift = astra(parse(bundle, findings));
    expect(drift.price_facts.some((r) => r.source_locator?.value.includes(sku))).toBe(false);
    expect(
      drift.raw_price_facts.find((r) => r.raw.label?.includes(sku))?.conditions,
    ).not.toHaveProperty("service_tier");
    expect(findings).toContainEqual(
      expect.objectContaining({ reason_code: "model_card_service_tier_scope_unresolved" }),
    );
  });
  it.each(["Invoke", "Future API", "unreadable"])(
    "checks Runtime API coverage before dropping operation (%s)",
    async (api) => {
      const original = await readFile(
        new URL("./fixtures/bedrock/invocation-model-card-moonshot-ai-kimi-k3.md", import.meta.url),
        "utf8",
      );
      const body = original.replace(
        /icon-yes\.png\) Invoke\s*\|/,
        api === "unreadable" ? "unknown.png) Invoke |" : `icon-yes.png) ${api} |`,
      );
      const bundle = await nativeBundle();
      bundle.documents = [
        {
          url: "https://docs.aws.amazon.com/bedrock/latest/userguide/model-card-moonshot-ai-kimi-k3.md",
          body,
        },
      ];
      const model = parse(bundle).models.find((model) => model.model_id === "moonshotai.kimi-k3");
      const priority = model?.price_facts.filter(
        (rate) => rate.conditions.service_tier === "priority",
      );
      expect(priority).toHaveLength(api === "Invoke" ? 8 : 32);
      expect(priority?.every((rate) => rate.conditions.operation === undefined)).toBe(
        api === "Invoke",
      );
    },
  );
  it("retains the Sol 6.1 scope overview and its independently owned source Regions", async () => {
    const bundle = await nativeBundle();
    bundle.documents.push({
      url: "https://docs.aws.amazon.com/bedrock/latest/userguide/model-card-openai-gpt-6-1-sol.md",
      body: await readFile(
        new URL("./fixtures/bedrock/model-card-gpt61-sol.md", import.meta.url),
        "utf8",
      ),
    });
    bundle.documents.push({
      url: "https://docs.aws.amazon.com/bedrock/latest/userguide/models-region-compatibility.md",
      body: await readFile(
        new URL("./fixtures/bedrock/model-regions-gpt61-sol.md", import.meta.url),
        "utf8",
      ),
    });
    const findings: PricingReconciliationItem[] = [];
    const result = parse(bundle, findings);
    const sol = result.models.find((model) => model.model_id === "openai.gpt-6.1-sol");
    expect(sol?.price_facts).toHaveLength(608);
    expect(sol?.raw_price_facts).toEqual([]);
    expect(sol?.release_date).toBe("2026-09-29");
    expect(sol?.limits).toMatchObject({ context_tokens: 1000000, max_output_tokens: 131072 });
    expect(sol?.status).toBe("active");
    expect(
      sol?.availability
        ?.filter((a) => a.deployment_type === "bedrock-runtime/geo")
        .map((a) => a.region)
        .sort(),
    ).toEqual(["ca-central-1", "ca-west-1", "us-east-1", "us-east-2", "us-west-1", "us-west-2"]);
    expect(
      sol?.availability?.filter((a) => a.deployment_type === "bedrock-runtime/global"),
    ).toHaveLength(31);
    expect(
      sol?.price_facts
        .filter((f) => f.conditions.deployment_scope === "global_cross_region")
        .every(
          (f) => f.conditions.region !== undefined && !f.conditions.region.startsWith("us-gov-"),
        ),
    ).toBe(true);
    expect(sol?.api_endpoints).toContainEqual({ name: "Responses", path: "openai/v1/responses" });
    expect(sol?.api_endpoints?.some((api) => api.path === "v1/responses")).toBe(false);
    expect(findings.filter((f) => f.reason_code === "model_card_unsupported")).toEqual([]);
  });
  it.each(["missing source rows", "foreign profile", "destination column"])(
    "does not infer Sol geographic source Regions from %s",
    async (change) => {
      const bundle = await nativeBundle();
      let body = await readFile(
        new URL("./fixtures/bedrock/model-card-gpt61-sol.md", import.meta.url),
        "utf8",
      );
      if (change === "missing source rows")
        body = body.replace(/\n[^\n]*Geo inference details[^\n]*\n[\s\S]*/, "");
      else if (change === "foreign profile")
        body = body.replace(
          "Geo inference ID: `us.openai.gpt-6.1-sol`",
          "Geo inference ID: `us.unrelated-model`",
        );
      else body = body.replace("**Source Region**", "**Destination Region**");
      bundle.documents.push({
        url: "https://docs.aws.amazon.com/bedrock/latest/userguide/model-card-openai-gpt-6-1-sol.md",
        body,
      });
      const sol = parse(bundle).models.find((model) => model.model_id === "openai.gpt-6.1-sol");
      expect(sol).toBeDefined();
      expect(sol?.availability?.some((a) => a.deployment_type === "bedrock-runtime/geo")).toBe(
        false,
      );
      expect(
        sol?.price_facts.some((f) => f.conditions.deployment_scope === "geo_cross_region"),
      ).toBe(false);
      expect(sol?.price_facts.some((f) => f.conditions.endpoint === "bedrock-mantle")).toBe(true);
      expect(sol?.raw_price_facts.some((f) => f.raw.label?.includes("Global CRIS"))).toBe(true);
    },
  );
  it.each(["missing", "foreign", "duplicate", "malformed region", "unlinked"])(
    "withholds Global source Regions from a %s compatibility matrix",
    async (change) => {
      const bundle = await nativeBundle();
      let card = await readFile(
        new URL("./fixtures/bedrock/model-card-gpt61-sol.md", import.meta.url),
        "utf8",
      );
      let matrix = await readFile(
        new URL("./fixtures/bedrock/model-regions-gpt61-sol.md", import.meta.url),
        "utf8",
      );
      if (change === "foreign")
        matrix = matrix.replaceAll(
          "model-card-openai-gpt-6-1-sol.md",
          "model-card-openai-gpt-6-1-terra.md",
        );
      if (change === "duplicate") matrix += matrix;
      if (change === "malformed region")
        matrix = matrix.replace("us-east-1 (N. Virginia)", "unknown-region");
      if (change === "unlinked")
        card = card.replace("](models-region-compatibility.md)", "](unreviewed.md)");
      bundle.documents.push({
        url: "https://docs.aws.amazon.com/bedrock/latest/userguide/model-card-openai-gpt-6-1-sol.md",
        body: card,
      });
      if (change !== "missing")
        bundle.documents.push({
          url: "https://docs.aws.amazon.com/bedrock/latest/userguide/models-region-compatibility.md",
          body: matrix,
        });
      const sol = parse(bundle).models.find((model) => model.model_id === "openai.gpt-6.1-sol");
      expect(sol).toBeDefined();
      expect(sol?.availability?.some((a) => a.deployment_type === "bedrock-runtime/global")).toBe(
        false,
      );
      expect(
        sol?.price_facts.some((f) => f.conditions.deployment_scope === "global_cross_region"),
      ).toBe(false);
      expect(sol?.raw_price_facts.filter((f) => f.raw.label?.includes("Global CRIS"))).toHaveLength(
        16,
      );
      expect(sol?.price_facts.some((f) => f.conditions.endpoint === "bedrock-mantle")).toBe(true);
    },
  );
  it("separates the Grok 4.7 commercial and GovCloud rates by region and tier", async () => {
    const bundle = await nativeBundle();
    bundle.documents.push({
      url: "https://docs.aws.amazon.com/bedrock/latest/userguide/model-card-xai-grok-4-7.md",
      body: await readFile(
        new URL("./fixtures/bedrock/model-card-grok-4-7-govcloud.md", import.meta.url),
        "utf8",
      ),
    });
    const grok = parse(bundle).models.find(({ model_id }) => model_id === "xai.grok-4.7");
    const geoInput = grok?.price_facts.filter(
      ({ meter, conditions }) =>
        meter === "input_text" && conditions.deployment_scope === "geo_cross_region",
    );
    expect(geoInput).toBeDefined();
    expect(
      geoInput
        ?.filter(({ conditions }) => conditions.service_tier === "standard")
        .map(({ price, conditions }) => [conditions.region, price]),
    ).toEqual([
      ["us-east-1", "2.20"],
      ["us-gov-east-1", "2.64"],
      ["us-gov-west-1", "2.64"],
    ]);
    const priority = geoInput?.filter(({ conditions }) => conditions.service_tier === "priority");
    expect(
      priority
        ?.filter(({ conditions }) => conditions.region === "us-gov-west-1")
        .map(({ price, conditions }) => [conditions.operation, price]),
    ).toEqual([
      ["responses", "4.62"],
      ["chat_completions", "4.62"],
      ["invoke_model", "4.62"],
    ]);
  });
  it("applies the Grok 4.6 Priority and Flex multipliers to every published Standard rate", async () => {
    const bundle = await nativeBundle();
    bundle.documents.push({
      url: "https://docs.aws.amazon.com/bedrock/latest/userguide/model-card-xai-grok-4-6.md",
      body: await readFile(
        new URL("./fixtures/bedrock/model-card-grok-4-6.md", import.meta.url),
        "utf8",
      ),
    });
    const findings: PricingReconciliationItem[] = [];
    const grok = parse(bundle, findings).models.find(({ model_id }) => model_id === "xai.grok-4.6");
    if (grok === undefined) throw new Error("Missing Grok 4.6 model");
    const input = grok.price_facts.filter(({ meter }) => meter === "input_text");
    const amounts = (tier: string) =>
      [
        ...new Set(
          input
            .filter(({ conditions }) => conditions.service_tier === tier)
            .map(({ price }) => Number(price)),
        ),
      ].sort((left, right) => left - right);
    expect(amounts("standard")).toEqual([2, 2.2]);
    expect(amounts("priority")).toEqual([3.5, 3.85]);
    expect(amounts("flex")).toEqual([1, 1.1]);
    expect(
      input
        .filter(({ conditions }) => conditions.service_tier !== "standard")
        .every(({ conditions }) => conditions.operation === undefined),
    ).toBe(true);
    expect(
      findings.filter(
        ({ reason_code }) => reason_code === "model_card_service_tier_scope_unresolved",
      ),
    ).toEqual([]);
  });
  it("keeps an unrecognized Grok multiplier clause unresolved instead of guessing its scope", async () => {
    const bundle = await nativeBundle();
    const body = await readFile(
      new URL("./fixtures/bedrock/model-card-grok-4-6.md", import.meta.url),
      "utf8",
    );
    bundle.documents.push({
      url: "https://docs.aws.amazon.com/bedrock/latest/userguide/model-card-xai-grok-4-6.md",
      body: body.replace(
        "apply these multipliers to the Standard rates shown above.",
        "see the service tier page for details.",
      ),
    });
    const findings: PricingReconciliationItem[] = [];
    const grok = parse(bundle, findings).models.find(({ model_id }) => model_id === "xai.grok-4.6");
    if (grok === undefined) throw new Error("Missing Grok 4.6 model");
    expect(
      grok.price_facts.some(
        ({ conditions }) =>
          conditions.service_tier === "priority" || conditions.service_tier === "flex",
      ),
    ).toBe(false);
    expect(
      findings.filter(
        ({ reason_code }) => reason_code === "model_card_service_tier_scope_unresolved",
      ),
    ).toHaveLength(1);
  });
  it("keeps Mantle-only regional tables out of the runtime cross-region tariff parser", async () => {
    const bundle = await nativeBundle(true);
    const before = astra(parse(bundle));
    bundle.documents.push({
      url: "https://docs.aws.amazon.com/bedrock/latest/userguide/model-card-xai-grok-4-3.md",
      body: await readFile(
        new URL("./fixtures/bedrock/model-card-grok-mantle.md", import.meta.url),
        "utf8",
      ),
    });
    const result = parse(bundle);
    const grok = result.models.find(({ model_id }) => model_id === "xai.grok-4.3");
    expect(grok).toBeDefined();
    expect(grok?.api_endpoints).toContainEqual({ name: "Responses", path: "openai/v1/responses" });
    expect(grok?.price_facts).toEqual([]);
    expect(astra(result).price_facts).toEqual(before.price_facts);
  });
  it.each(["quoted", "fenced", "duplicate", "unowned"])(
    "does not borrow %s service-tier instructions",
    async (change) => {
      const bundle = await nativeBundle();
      const card = bundle.documents[0];
      if (card === undefined) throw new Error("Missing native card");
      const line = card.body
        .split("\n")
        .find((line) => line.includes("To request it with the Responses API"));
      if (line === undefined) throw new Error("Missing tier instruction");
      card.body = card.body.replace(
        line,
        change === "quoted"
          ? "> " + line
          : change === "fenced"
            ? "```text\n" + line + "\n```"
            : change === "duplicate"
              ? "## Service Tiers\n" + line
              : "",
      );
      if (change === "unowned") card.body += "\n## Examples\n" + line;
      const model = astra(parse(bundle));
      expect(
        model.price_facts.some(({ conditions }) => conditions.service_tier === "ultrafast"),
      ).toBe(false);
      expect(model.raw_price_facts).toHaveLength(24);
      expect(
        model.price_facts.some(({ conditions }) => conditions.service_tier === "standard"),
      ).toBe(true);
    },
  );
  it("requires the owning USD unit claim while retaining independent native SKUs", async () => {
    const bundle = await nativeBundle(true);
    const card = bundle.documents[0];
    if (card === undefined) throw new Error("Missing native card");
    card.body = card.body.replace(
      "All prices are in USD per 1 million tokens.",
      "All prices are in credits per unit.",
    );
    const model = astra(parse(bundle));
    expect(model.price_facts).toHaveLength(4);
    expect(model.raw_price_facts).toHaveLength(48);
    expect(
      model.raw_price_facts.every(
        ({ reason, raw }) =>
          reason === "unknown_unit" &&
          raw.amount !== undefined &&
          raw.denomination === undefined &&
          raw.unit === undefined,
      ),
    ).toBe(true);
  });
  it("isolates a malformed native table without losing its quotes or other bands", async () => {
    const bundle = await nativeBundle();
    const card = bundle.documents[0];
    if (card === undefined) throw new Error("Missing native card");
    const line = card.body
      .split("\n")
      .find((line) => line.includes("In-Region (us-east-1)") && line.includes("$66.00"));
    if (line === undefined) throw new Error("Missing native row");
    card.body = card.body.replace(line, line + " Broken |");
    const model = astra(parse(bundle));
    const ultra = model.price_facts.filter(
      ({ conditions }) => conditions.service_tier === "ultrafast",
    );
    expect(new Set(ultra.map(({ source_locator }) => source_locator?.value)).size).toBe(12);
    expect(ultra.every(({ conditions }) => conditions.context_min_tokens === 272001)).toBe(true);
    expect(model.raw_price_facts).toHaveLength(1);
    expect(model.raw_price_facts[0]?.raw.fragment).toContain("$66.00");
  });
  it.each([false, true])(
    "retains all literal Ultrafast quotes with partial bulk inventory=%s",
    async (withBulk) => {
      const model = astra(parse(await nativeBundle(withBulk)));
      const ultra = model.price_facts.filter(
        ({ conditions }) => conditions.service_tier === "ultrafast",
      );
      expect(new Set(ultra.map(({ source_locator }) => source_locator?.value)).size).toBe(24);
      expect(
        ultra.every(
          ({ derived, conditions, source_locator }) =>
            !derived && conditions.operation === "responses" && source_locator?.kind === "table",
        ),
      ).toBe(true);
      expect(
        ultra
          .filter(
            ({ meter, conditions }) =>
              meter === "input_text" && conditions.deployment_scope === "global_cross_region",
          )
          .map(({ price }) => price),
      ).toEqual(expect.arrayContaining(["60.00", "120.00"]));
      expect(
        ultra
          .filter(({ meter }) => meter === "cache_write_text")
          .every(({ conditions }) => conditions.cache_ttl_seconds === 1800),
      ).toBe(true);
      expect(
        ultra
          .filter(({ conditions }) => conditions.endpoint === "bedrock-mantle")
          .every(({ conditions }) => conditions.region === "us-east-1"),
      ).toBe(true);
      expect(
        ultra
          .filter(({ conditions }) => conditions.deployment_scope === "geo_cross_region")
          .every(({ conditions }) => conditions.inference_geo === "us"),
      ).toBe(true);
      expect(
        model.price_facts.filter(({ source_locator }) => source_locator?.kind === "sku"),
      ).toHaveLength(withBulk ? 4 : 0);
      expect(model.raw_price_facts).toEqual([]);
    },
  );
  it("preserves numeric amounts and localized unknown API scope without lending Converse contracts", async () => {
    const bundle = await nativeBundle(true);
    const card = bundle.documents[0];
    if (card === undefined) throw new Error("Missing native card");
    card.body = card.body.replace(
      "To request it with the Responses API, set",
      "To request it with a selected API, set",
    );
    const findings: PricingReconciliationItem[] = [];
    const result = parse(bundle, findings);
    const model = astra(result);
    expect(
      model.price_facts.some(({ conditions }) => conditions.service_tier === "ultrafast"),
    ).toBe(false);
    const raw = model.raw_price_facts.filter(
      ({ conditions }) => conditions.service_tier === "ultrafast",
    );
    expect(raw).toHaveLength(24);
    const partition = assembleParsedProviderPricing(
      "amazon-bedrock",
      observedAt,
      [{ source, ...result }],
      result.models,
    );
    expect(partition).toBeDefined();
    const terms = partition?.books.flatMap(({ offers }) => offers.flatMap(({ terms }) => terms));
    expect(terms).toContainEqual(expect.objectContaining({ kind: "rate", term_key: "input_text" }));
    expect(terms).toContainEqual(
      expect.objectContaining({ kind: "raw", term_key: "model_card_price:input_text" }),
    );
    expect(
      raw.every(
        ({ reason, raw }) =>
          reason === "unknown_applicability" &&
          raw.amount !== undefined &&
          raw.unit === "1 million tokens",
      ),
    ).toBe(true);
    expect(findings).toContainEqual(
      expect.objectContaining({
        reason_code: "model_card_price_scope_unresolved",
        disposition: "unresolved",
      }),
    );
    const reconciliation = sourcePricingReconciliation(result.models, findings, true);
    expect(reconciliation.diagnostics).toContainEqual(
      expect.objectContaining({ reason_code: "model_card_price_scope_unresolved" }),
    );
    const candidates = catalogRepairCandidates({
      schema_version: 2,
      generated_at: observedAt,
      providers: [
        {
          provider_id: provider.id,
          signals: [],
          attempt: {
            outcome: "accepted",
            sources: [
              {
                source_id: source.id,
                outcome: "unchanged",
                content_changed: false,
                pricing_reconciliation: reconciliation,
              },
            ],
          },
        },
      ],
    });
    expect(candidates).toEqual([
      expect.objectContaining({
        source_id: source.id,
        trigger: "source_pricing_structure",
        message: expect.stringContaining("model_card_price_scope_unresolved: 24"),
      }),
    ]);
    expect(model.price_facts.some(({ conditions }) => conditions.service_tier === "standard")).toBe(
      true,
    );
  });
  it("retains sibling cells when one native cache column loses its contract", async () => {
    const bundle = await nativeBundle();
    const card = bundle.documents[0];
    if (card === undefined) throw new Error("Missing native card");
    card.body = card.body.replaceAll(
      "Input — 30-minute cache write",
      "Input — unspecified cache write",
    );
    const model = astra(parse(bundle));
    expect(model.price_facts.some(({ meter }) => meter === "cache_write_text")).toBe(false);
    expect(model.price_facts.some(({ meter }) => meter === "input_text")).toBe(true);
    expect(model.price_facts.some(({ meter }) => meter === "output_text")).toBe(true);
    expect(model.raw_price_facts.filter(({ reason }) => reason === "unknown_meter")).toHaveLength(
      12,
    );
    expect(
      model.raw_price_facts.every(
        ({ raw }) => raw.amount !== undefined && raw.fragment?.includes("unspecified cache write"),
      ),
    ).toBe(true);
  });
  it("retains an unreadable price cell without fabricating a quote state or a multiplier", async () => {
    const bundle = await nativeBundle();
    const card = bundle.documents[0];
    if (card === undefined) throw new Error("Missing native card");
    card.body = card.body.replace("$66.00", "Contact us");
    const model = astra(parse(bundle));
    expect(
      new Set(
        model.price_facts
          .filter(({ conditions }) => conditions.service_tier === "ultrafast")
          .map(({ source_locator }) => source_locator?.value),
      ).size,
    ).toBe(23);
    expect(model.raw_price_facts).toHaveLength(1);
    expect(model.raw_price_facts[0]).toMatchObject({
      reason: "unsupported_structure",
      raw: { fragment: expect.stringContaining("Contact us") },
    });
    expect(model.state_facts ?? []).toEqual([]);
  });
  it("keeps a duplicate tariff owner unresolved without hiding other bands", async () => {
    const bundle = await nativeBundle();
    const card = bundle.documents[0];
    if (card === undefined) throw new Error("Missing native card");
    const start = card.body.indexOf("### Ultrafast — Commercial Regions, short context");
    const end = card.body.indexOf("### Ultrafast — Commercial Regions, long context", start);
    card.body = card.body.slice(0, end) + card.body.slice(start, end) + card.body.slice(end);
    const model = astra(parse(bundle));
    expect(
      model.price_facts
        .filter(({ conditions }) => conditions.service_tier === "ultrafast")
        .every(({ conditions }) => conditions.context_min_tokens === 272001),
    ).toBe(true);
    expect(
      model.raw_price_facts.some(
        ({ reason, raw }) => reason === "unknown_applicability" && raw.fragment?.includes("$66.00"),
      ),
    ).toBe(true);
    expect(model.price_facts.some(({ conditions }) => conditions.service_tier === "standard")).toBe(
      true,
    );
  });
  // Two complete assemblies also check document-order invariance; allow for slower CI workers.
  it("composes card and bulk observations without silently selecting an unequal amount", async () => {
    const bundle = await nativeBundle(true);
    const bulk = bundle.documents[1];
    if (bulk === undefined) throw new Error("Missing native bulk excerpt");
    bulk.body = bulk.body.replace('"1.0000000000"', '"9.0000000000"');
    const result = parse(bundle);
    const partition = assembleParsedProviderPricing(
      "amazon-bedrock",
      observedAt,
      [{ source, ...result }],
      result.models,
    );
    const book = partition?.books.find(
      ({ scope }) => scope.kind === "models" && scope.model_refs.includes(astra(result).uid),
    );
    const cache = book?.offers
      .find(({ offer_key }) => offer_key === "on-demand")
      ?.terms.find(({ term_key }) => term_key === "cache_read_text");
    expect(cache?.kind).toBe("rate");
    if (cache?.kind !== "rate") throw new Error("Missing cache term");
    const conflicts = cache.raw_variants.filter(({ reason }) => reason === "conflicting_values");
    expect(
      conflicts.flatMap(({ observations }) => observations.map(({ raw }) => raw.amount)),
    ).toEqual(expect.arrayContaining(["9.0000000000", "$1.00"]));
    expect(
      cache.variants.some(({ observations }) =>
        observations.some(({ raw }) => raw.amount === "$6.00"),
      ),
    ).toBe(true);
    for (const variant of cache.variants.filter(({ observations }) =>
      observations.some(({ raw }) => raw.amount === "$6.00"),
    )) {
      expect(variant.charge_binding?.quantity_methods).toBeUndefined();
      expect(variant.selector_sources ?? []).toEqual([]);
    }
    const reversed = parse({ ...bundle, documents: [...bundle.documents].reverse() });
    const again = assembleParsedProviderPricing(
      "amazon-bedrock",
      observedAt,
      [{ source, ...reversed }],
      reversed.models,
    );
    expect(again?.books).toEqual(partition?.books);
  }, 15000);
});
