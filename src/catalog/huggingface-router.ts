import { z } from "zod";
import { hubIdSchema } from "./huggingface.ts";
import { isCredentialLikeIdentifier } from "./identity.ts";
import type { SourceInferencePrice } from "./inference-pricing-source.ts";
import { baseModel } from "./model.ts";
import { publishedRate, rawPricingFact, scaleDecimal } from "./pricing.ts";
import { isPricingDecimal, pricingLimits } from "./pricing-constants.ts";
import type {
  ParsedProviderModel,
  SourcePriceFact,
  SourceRawPricingFact,
} from "./pricing-source.ts";
import { modalitySchema } from "./schema.ts";
import { assertItemCount, assertSourceConstraint } from "./source-contract.ts";
import type { SourceParseInput, SourceParseResult } from "./source-parse.ts";

const policies = ["fastest", "cheapest"];
const routeSchema = z.object({
  provider: z
    .string()
    .max(128)
    .regex(/^[a-z0-9][a-z0-9._-]*$/i),
  status: z.string().min(1),
  pricing: z.unknown().optional(),
  is_free: z.unknown().optional(),
  context_length: z.unknown().optional(),
  max_completion_tokens: z.unknown().optional(),
  supports_tools: z.unknown().optional(),
  supports_structured_output: z.unknown().optional(),
});
type Route = z.infer<typeof routeSchema>;
const catalogSchema = z.object({
  object: z.literal("list"),
  data: z.array(
    z.object({
      id: hubIdSchema,
      object: z.literal("model"),
      architecture: z.unknown().optional(),
      providers: z.array(routeSchema),
    }),
  ),
});
const architectureSchema = z.object({
  input_modalities: z.array(modalitySchema),
  output_modalities: z.array(modalitySchema),
});
const priceSchema = z.record(z.string(), z.unknown());
const tokenLimit = z.int().positive();
const capability = z.boolean();
const priceBasis = new Set(["currency", "denomination", "unit", "per", "scale"]);
const meters = new Map<string, SourcePriceFact["meter"]>([
  ["input", "input_text"],
  ["output", "output_text"],
  ["input_cache_read", "cache_read_text"],
  ["input_cache_write", "cache_write_text"],
]);

// Read the JSON number's original spelling before JS can round a tariff.
function priceLiteral(key: string, value: unknown, context?: { source?: string }): unknown {
  return typeof value === "number" && meters.has(key) ? (context?.source ?? String(value)) : value;
}

function decimal(raw: unknown): string | undefined {
  if (typeof raw === "number") raw = String(raw);
  if (typeof raw !== "string" || raw.length > pricingLimits.exactIntegerDigits) return;
  const match = /^(0|[1-9]\d*)(\.\d+)?(?:[eE]([+-]?\d{1,3}))?$/.exec(raw);
  if (!match) return;
  const amount = scaleDecimal(`${match[1]}${match[2] ?? ""}`, Number(match[3] ?? 0));
  return isPricingDecimal(amount) ? amount : undefined;
}

function chatRule(
  model: ParsedProviderModel,
  source_ref: string,
  suffix?: string,
): SourceInferencePrice {
  function selector(
    dimension: "operation" | "route_provider",
    value: string,
  ): SourceInferencePrice["fixed_selectors"][number] {
    return {
      kind: "categorical",
      dimension: { namespace: "kmodels", value: dimension },
      value: { namespace: "provider", provider_id: model.provider_id, value },
    };
  }
  const rule: SourceInferencePrice = {
    model_id: suffix === undefined ? model.model_id : `${model.model_id}:${suffix}`,
    model_ref: model.uid,
    offer_key: "routed-inference",
    source_ref,
    fixed_selectors: [selector("operation", "chat")],
    evidence: [{ source_ref, locator: { kind: "provider_key", value: model.model_id } }],
  };
  if (suffix === undefined) return rule;
  if (!policies.includes(suffix)) rule.fixed_selectors.push(selector("route_provider", suffix));
  rule.evidence.push({
    source_ref,
    locator: {
      kind: "provider_key",
      value: `https://huggingface.co/docs/inference-providers/en/routing model ID suffix :${suffix}`,
    },
  });
  return rule;
}

function routePrices(input: SourceParseInput, model: ParsedProviderModel, route: Route) {
  const source = input.source.id;
  const conditions = { operation: "chat", route_provider: route.provider };
  const sample = `${model.model_id}:${route.provider}`.slice(0, 256);
  // Missing pricing is a gap. A malformed price object requires review.
  const prices = priceSchema.safeParse(route.pricing ?? {}).data;
  const keys = Object.keys(prices ?? {});
  const free = route.is_free === true;

  function gap(
    field: string,
    reason: SourceRawPricingFact["reason"],
    raw: SourceRawPricingFact["raw"],
  ) {
    model.raw_price_facts.push(
      rawPricingFact(source, `router_${field}`, "base_price", reason, raw, conditions),
    );
    const missing = reason === "unknown_amount";
    input.onPricingReconciliation?.({
      disposition: missing ? "unbound" : "unsupported",
      reason_code: missing ? "missing_router_amount" : "unsupported_pricing_cell_preserved",
      ...(!missing && { repair_subject: [model.model_id, route.provider, field, reason] }),
      sample,
    });
  }

  if (keys.some((key) => priceBasis.has(key)))
    return gap("price_basis", "unsupported_structure", {
      label: `Router Chat · ${route.provider} · unreviewed price basis`,
    });
  if (free && prices && keys.length === 0) {
    (model.state_facts ??= []).push({
      state: "free",
      conditions,
      source_ref: source,
      raw: { label: "Temporary free Router Chat promotion", fragment: "is_free: true" },
    });
    input.onPricingReconciliation?.({
      disposition: "explicit_non_numeric",
      reason_code: "router_free_promotion",
    });
    return;
  }
  if (route.is_free != null && typeof route.is_free !== "boolean") {
    input.onPricingReconciliation?.({
      disposition: "ambiguous",
      reason_code: "public_price_claim_drift",
      repair_subject: [model.model_id, route.provider, "is_free"],
      sample,
    });
  }
  const fields = new Set(["input", "output", ...keys]);
  for (const key of fields) {
    const meter = meters.get(key);
    const raw = prices?.[key];
    const amount = decimal(raw);
    if (meter && amount !== undefined && (!free || amount === "0")) {
      model.price_facts.push({
        ...publishedRate(
          meter,
          amount,
          "million_tokens",
          source,
          "USD / million tokens",
          conditions,
        ),
        raw_price: String(raw),
        ...(free ? { raw_validity: "Temporary free Router Chat promotion (is_free: true)" } : {}),
        source_locator: {
          kind: "provider_key",
          value: `${model.model_id}:${route.provider} pricing.${key}`,
        },
      });
      input.onPricingReconciliation?.({
        disposition: "normalized",
        reason_code: "router_token_price",
      });
      continue;
    }
    const missing = raw == null && prices !== undefined;
    if (missing && key !== "input" && key !== "output") continue;
    const field =
      /^[a-z][a-z0-9_]{0,63}$/.test(key) && !isCredentialLikeIdentifier(key) ? key : "unknown";
    let reason: SourceRawPricingFact["reason"] = "unsupported_structure";
    if (missing) reason = "unknown_amount";
    else if (!meter) reason = "unknown_meter";
    else if (amount !== undefined) reason = "conflicting_values";
    gap(field, reason, {
      label: `Router Chat · ${route.provider} · ${field}`,
      ...(meter ? { meter, denomination: "USD", unit: "million tokens" } : {}),
      ...(amount !== undefined ? { amount } : {}),
      ...(free ? { fragment: "is_free: true" } : {}),
    });
  }
}

function unanimous<T>(routes: Route[], key: keyof Route, schema: z.ZodType<T>) {
  const value = routes[0]?.[key];
  if (routes.every((route) => route[key] === value)) return schema.safeParse(value).data;
}

export function parseHuggingFaceRouter(input: SourceParseInput): SourceParseResult {
  const { source, provider, observedAt } = input;
  const config = source.extractor;
  if (config.kind !== "huggingface-router")
    throw new Error("Invalid Hugging Face Router extractor");
  const { data } = catalogSchema.parse(JSON.parse(input.body, priceLiteral));
  const models: ParsedProviderModel[] = [];
  const inference_prices: SourceInferencePrice[] = [];
  const seen = new Set<string>();
  for (const { id, providers, architecture } of data) {
    if (isCredentialLikeIdentifier(id)) continue;
    assertSourceConstraint("Duplicate Router Chat model", !seen.has(id), id, ["data", 0, "id"]);
    seen.add(id);
    const routes = providers
      .filter((r) => r.status === "live" && !isCredentialLikeIdentifier(r.provider))
      .sort((a, b) => a.provider.localeCompare(b.provider));
    if (routes.length === 0) continue;
    const names = new Set(routes.map((r) => r.provider));
    assertSourceConstraint(
      "Ambiguous Router Chat provider",
      names.size === routes.length && !policies.some((policy) => names.has(policy)),
      providers,
      ["data", 0, "providers"],
    );
    const modalities = architectureSchema.safeParse(architecture).data;
    const model = baseModel({
      providerId: provider.id,
      id,
      name: id,
      sourceId: source.id,
      observedAt,
    });
    model.status = "active";
    model.tasks = ["text_generation"];
    model.service_families = ["Router Chat"];
    model.api_endpoints = [{ name: "Router Chat", path: "/v1/chat/completions" }];
    model.modalities = {
      input: [...new Set(modalities?.input_modalities)],
      output: [...new Set(modalities?.output_modalities)],
    };
    model.limits.context_tokens = unanimous(routes, "context_length", tokenLimit);
    model.limits.max_output_tokens = unanimous(routes, "max_completion_tokens", tokenLimit);
    model.capabilities.tool_call = unanimous(routes, "supports_tools", capability) ?? "unknown";
    model.capabilities.structured_output =
      unanimous(routes, "supports_structured_output", capability) ?? "unknown";
    model.routes = routes.map((route) => ({
      source_ref: source.id,
      provider: route.provider,
      provider_model_id: `${id}:${route.provider}`,
      task: "chat-completion",
      status: "live",
    }));
    // A missing sibling needs a scoped gap. A model with no price evidence has no offer.
    if (routes.some((r) => r.pricing != null || r.is_free === true)) {
      inference_prices.push(
        chatRule(model, source.id),
        ...[...policies, ...names].map((suffix) => chatRule(model, source.id, suffix)),
      );
      for (const route of routes) routePrices(input, model, route);
      if (model.price_facts.length) model.pricing_state = "numeric";
    } else {
      input.onPricingReconciliation?.({
        disposition: "unbound",
        reason_code: "missing_router_amount",
        sample: id,
      });
    }
    models.push(model);
  }
  assertItemCount(
    "Hugging Face live Router Chat models",
    models.length,
    config.minModels,
    config.maxModels,
  );
  return { models, inference_prices };
}
