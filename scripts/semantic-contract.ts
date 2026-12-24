import { catalogKinds, isCatalogReview } from "./review-registry.ts";
import { z } from "zod";
import { modelIdSchema } from "../src/catalog/identity.ts";
import { managedClaudeId } from "../src/catalog/vertex-inference-pricing.ts";
import { modelCapabilitiesSchema } from "../src/catalog/model-capability-details.ts";
import { deliveryModeSchema, modalitySchema } from "../src/catalog/schema.ts";

export const reviewKinds = [
  "cerebras_inventory",
  "vercel_inventory",
  "nvidia_inventory",
  ...catalogKinds,
] as const;
export const reviewKind = z.enum(reviewKinds);
export type ReviewKind = z.infer<typeof reviewKind>;
export const suggestion = z.object({
  model_id: modelIdSchema,
  source: z.string().min(1).max(160),
  target: z.string().min(1).max(160),
  observation: z.string().min(1).max(800),
  counterevidence: z.string().min(1).max(500),
  companion: z.string().min(1).max(180).optional(),
});
export const judgement = z.object({ findings: z.array(suggestion).max(3) });
const hash = z.string().regex(/^[a-f0-9]{64}$/);
export const followupStrategy = 4;
const strategy = z.literal([1, 2, 3, followupStrategy]).optional();
const document = z.object({
  key: z.string(),
  url: z.url(),
  hash,
  excerpt: z.string().max(800),
});
export const evidenceFollowup = z.object({
  kind: z.literal("review_evidence"),
  run: z.string().regex(/^[1-9]\d*$/),
  review: z.string().regex(/^[1-9]\d*$/),
  sample: hash,
  at: z.iso.datetime(),
  index: z.number().int().min(0).max(2),
  document: document.optional(),
  refuted: z.boolean(),
  research: document.optional(),
  discarded: z
    .array(z.union([z.url(), hash]))
    .max(2)
    .optional(),
  strategy,
  verified_input: z.literal("text").optional(),
  verified_endpoints: z.literal(true).optional(),
  binding: z.string().min(1).max(350).optional(),
});
export const reviewEvent = z.object({
  kind: z.literal("semantic_review"),
  audit: reviewKind,
  run: z.string().regex(/^[1-9]\d*$/),
  at: z.iso.datetime(),
  evidence_origin: z.literal("catalog_survey").optional(),
  evidence_run: z.string().regex(/^[1-9]\d*$/),
  evidence: hash,
  sample: hash,
  reserved_usd: z.number().positive(),
  spent_usd: z.number().nonnegative().optional(),
  state: z.enum(["reserved", "completed", "incomplete"]),
  findings: z
    .array(
      suggestion.extend({
        decision: z.enum(["confirmed", "refuted", "needs_evidence"]),
        document: document.optional(),
        verified_input: z.literal("text").optional(),
        binding: z.string().max(350).optional(),
        research: z.array(document).max(2).optional(),
        followup: z.object({ run: z.string(), at: z.iso.datetime(), strategy }).optional(),
      }),
    )
    .max(3),
});
export type Review = z.infer<typeof reviewEvent>;
export function activeRules(reviews: Record<string, Review> = {}, kind: string) {
  if (isCatalogReview(kind))
    return [
      ...new Set(
        Object.values(reviews)
          .filter((r) => r.audit === kind && r.state === "completed")
          .flatMap((r) =>
            r.findings.flatMap((f) => (f.decision === "confirmed" && f.binding ? [f.binding] : [])),
          ),
      ),
    ].sort();
  if (kind === "nvidia_retrieval_inputs")
    return [
      ...new Set(
        Object.values(reviews)
          .filter((r) => r.audit === "nvidia_inventory" && r.state === "completed")
          .flatMap((r) =>
            r.findings
              .filter((f) => f.decision === "confirmed" && f.verified_input === "text")
              .map((f) => f.model_id),
          ),
      ),
    ].sort();
  return [
    ...new Set(
      Object.values(reviews)
        .filter((r) => r.audit === kind && r.state === "completed")
        .flatMap((r) =>
          r.findings
            .filter((f) => f.decision === "confirmed" && authorizedRule(kind, f.source, f.target))
            .map((f) => f.target),
        ),
    ),
  ].sort();
}

// Literal field ownership comes from the public APIs and the Kmodels model schema.
// The reviewer may nominate a relation. It cannot define its meaning or expected values.
export function authorizedRule(kind: string, source: string, target: string) {
  const [group, name] = target.split(".");
  if (!name || target !== group + "." + name) return false;
  if (kind === "cerebras_inventory" && source === "capabilities." + name) {
    return (
      (group === "capabilities" && modelCapabilitiesSchema.keyof().safeParse(name).success) ||
      (group === "delivery_modes" && deliveryModeSchema.safeParse(name).success)
    );
  }
  return (
    kind === "vercel_inventory" &&
    source === target &&
    group === "modalities" &&
    (name === "input" || name === "output")
  );
}

const record = z.record(z.string(), z.unknown());
export const nativeRows = z.object({
  object: z.literal("list"),
  data: z
    .array(
      z
        .object({
          object: z.literal("model"),
          id: modelIdSchema,
          type: z.string().optional(),
          tags: z.array(z.string()).optional(),
        })
        .catchall(z.unknown()),
    )
    .min(1)
    .max(10000),
  next: z.null().optional(),
  has_more: z.literal(false).optional(),
});
const publicModel = z.object({ model_id: modelIdSchema, variants: z.array(record) });
const vertexModel = publicModel.extend({
  model_id: modelIdSchema.or(z.string().max(256).regex(managedClaudeId)),
});
export const publicRows = z
  .object({ models: z.array(publicModel) })
  .or(z.object({ provider_id: z.literal("vertex"), models: z.array(vertexModel) }));
export function nativeFacts(kind: string, rule: string, row: Record<string, unknown>): string[] {
  const [group, name] = rule.split(".");
  if (
    !name ||
    !authorizedRule(kind, group === "delivery_modes" ? "capabilities." + name : rule, rule)
  )
    throw Error("Unsupported semantic contract");
  if (group === "modalities") {
    if (row.type === "embedding" && name === "output") return [];
    const value = record.safeParse(row.modalities).data?.[name];
    return value === undefined ? [] : [...new Set(z.array(modalitySchema).parse(value))].sort();
  }
  return record.safeParse(row.capabilities).data?.[name] === true ? [name] : [];
}
export function semanticChecks(
  kind: string,
  rule: string,
  id: string,
  facts: readonly string[],
  variants: readonly Record<string, unknown>[],
) {
  const [group, name] = rule.split(".");
  const api = variants.filter((v) => v.id_kind === "api_id");
  const variant = api.length === 1 ? api[0] : undefined;
  if (!variant || !name) return [];
  const capability = record.safeParse(variant.capabilities).data?.[name];
  // A fill-only feed cannot overrule a card's explicit negative or select among scoped variants.
  if (kind === "cerebras_inventory" && capability === false) return [];
  return facts.map((fact) => ({
    path: "/semantic/" + kind + "/" + id + "/" + rule + "/" + fact,
    ok:
      group === "capabilities"
        ? capability === true
        : z
            .array(z.string())
            .safeParse(
              group === "delivery_modes"
                ? variant.delivery_modes
                : record.safeParse(variant.modalities).data?.[name],
            )
            .data?.includes(fact) === true,
  }));
}
