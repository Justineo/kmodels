import { catalogCase, catalogKinds, isCatalogReview } from "./review-registry.ts";
import { z } from "zod";
import { sha256 } from "../src/catalog/io.ts";
import { assemblyFingerprint } from "../src/catalog/transport/provider-replay.ts";

import { audioModel, pricingGuide } from "../src/catalog/regional-price-audit.ts";
import { cerebrasGuide } from "../src/catalog/cerebras-price-audit.ts";

export function consumerFingerprint(check: { kind: string; failed: string[] }) {
  return assemblyFingerprint(check.kind, JSON.stringify(check.failed.toSorted()));
}

const priceAudits = ["regional_audio", "cerebras_token_rates", "anthropic_token_rates"] as const;
export type PriceAudit = (typeof priceAudits)[number];
export const auditKind = z.enum([
  ...priceAudits,
  "nvidia_embed_qa",
  "nvidia_retrieval_inputs",
  "cerebras_inventory",
  "nvidia_inventory",
  "vercel_inventory",
  ...catalogKinds,
]);
export function priceAudit(kind: AuditKind): kind is PriceAudit {
  return priceAudits.some((k) => k === kind);
}
export type AuditKind = z.infer<typeof auditKind>;

// Only a live mismatch reproduced on captured producer inputs can fund a repair.
export const reproducedAudit = z.object({
  kind: auditKind,
  failed: z.array(z.string().min(1)).nonempty(),
  source_hash: z.string().regex(/^[a-f0-9]{64}$/),
});
export const cases = {
  nvidia_retrieval_inputs: {
    provider: "nvidia",
    source: "nvidia-nim-retrieval",
    guide: "https://docs.api.nvidia.com/nim/reference/retrieval-apis.md",
  },
  cerebras_inventory: { provider: "cerebras", source: "cerebras-models", guide: cerebrasGuide },
  nvidia_inventory: {
    provider: "nvidia",
    source: "nvidia-nim-models",
    guide: "https://integrate.api.nvidia.com/v1/models",
  },
  vercel_inventory: {
    provider: "vercel",
    source: "vercel-models",
    guide: "https://ai-gateway.vercel.sh/v1/models",
  },
  regional_audio: { provider: "dashscope", source: "dashscope-pricing", guide: pricingGuide },
  cerebras_token_rates: { provider: "cerebras", source: "cerebras-models", guide: cerebrasGuide },
  anthropic_token_rates: {
    provider: "anthropic",
    source: "anthropic-models",
    guide: "https://platform.claude.com/docs/en/models/overview.md",
  },
  nvidia_embed_qa: {
    provider: "nvidia",
    source: "nvidia-nim-retrieval",
    guide: "https://build.nvidia.com/nvidia/embed-qa-4",
  },
} as const;
export function auditCase(kind: AuditKind) {
  return isCatalogReview(kind) ? catalogCase(kind) : cases[kind];
}
export const autoRouterPage = "vercel-models/model-page/" + sha256("vercel/auto");
export const autoRouterProof = "/router/vercel/auto";
export function coveredAudit(
  provider: string,
  source: string | undefined,
  findings: readonly { subject: string; message: string; paths: string[] }[],
  triggers: readonly string[],
): AuditKind | undefined {
  if (!findings.length || !triggers.length) return;
  if (
    provider === "vercel" &&
    source === cases.vercel_inventory.source &&
    triggers.every((t) => t === "source_location_change") &&
    findings.every(
      (f) =>
        f.subject === source &&
        !f.paths.length &&
        f.message ===
          "Dependency evidence requires investigation: " + autoRouterPage + ": HTTP 404",
    )
  )
    return "vercel_inventory";
  if (triggers.every((t) => t === "published_consumer_audit"))
    return auditKind.options.find(
      (kind) => auditCase(kind).provider === provider && findings.every((f) => f.subject === kind),
    );
  if (
    provider === "nvidia" &&
    source === cases.nvidia_embed_qa.source &&
    triggers.every((t) => t === "source_location_change") &&
    findings.every(
      (f) =>
        f.subject === source &&
        f.message ===
          "Dependency evidence requires investigation: nvidia-nim-retrieval/nvidia-embedding-2b-infer: HTTP 404" &&
        !f.paths.length,
    )
  )
    return "nvidia_embed_qa";
  if (!triggers.every((t) => t === "source_parse_failure")) return;
  for (const kind of ["regional_audio", "cerebras_token_rates"] as const) {
    const prefix =
      kind === "regional_audio" ? "/regional_prices/" + audioModel + "/" : "/public_token_rates/";
    if (
      provider === auditCase(kind).provider &&
      source === cases[kind].source &&
      findings.every(
        (f) => f.subject === source && f.paths.length && f.paths.every((p) => p.startsWith(prefix)),
      )
    )
      return kind;
  }
}
