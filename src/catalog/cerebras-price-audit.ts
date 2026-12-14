import { z } from "zod";
import { modelIdSchema } from "./identity.ts";
import { assertSourceConstraint } from "./source-contract.ts";
import { decimalsEqual, scaleDecimal } from "./pricing.ts";
import type { ParsedProviderModel } from "./pricing-source.ts";

export const cerebrasGuide = "https://api.cerebras.ai/public/v1/models";
const row = z.object({
  object: z.literal("model"),
  id: modelIdSchema,
  preview: z.unknown().optional(),
  name: z.unknown().optional(),
  pricing: z.object({ prompt: z.unknown(), completion: z.unknown() }),
});
const amount = z.string().regex(/^(?:0|[1-9]\d{0,11})(?:\.\d{1,18})?$/);
export function cerebrasQuotes(raw: unknown) {
  const feed = z
    .object({ object: z.literal("list"), data: z.array(z.unknown()).min(1).max(100) })
    .safeParse(raw);
  const quotes = [];
  let complete = feed.success;
  const ids = new Set<string>();
  const rows = feed.data?.data.map((item) => row.safeParse(item)) ?? [];
  for (const r of rows) {
    if (!r.success || ids.has(r.data.id)) {
      complete = false;
      continue;
    }
    ids.add(r.data.id);
    const { name } = r.data;
    const previewName =
      typeof name === "string" &&
      !rows.some((other) => other !== r && other.success && other.data.name === name)
        ? name
        : "";
    for (const [field, meter] of [
      ["prompt", "input_text"],
      ["completion", "output_text"],
    ] as const) {
      const value = amount.safeParse(r.data.pricing[field]);
      if (!value.success) {
        complete = false;
        continue;
      }
      const previewZero = r.data.preview === true && decimalsEqual(value.data, "0");
      if (previewZero && !previewName) complete = false;
      quotes.push({
        model_id: r.data.id,
        meter,
        field,
        amount: value.data,
        ...(previewZero ? { previewName } : {}),
      });
    }
  }
  return { quotes, complete };
}

export function verifyCerebrasRates(raw: unknown, models: readonly ParsedProviderModel[]) {
  for (const q of cerebrasQuotes(raw).quotes) {
    const facts =
      models
        .find((m) => m.model_id === q.model_id)
        ?.price_facts.filter((f) => f.meter === q.meter && f.source_ref === "cerebras-models") ??
      [];
    assertSourceConstraint(
      "Cerebras public token rate",
      facts.length === 1 &&
        facts.every(
          (f) =>
            f.currency === "USD" &&
            f.unit === "million_tokens" &&
            !Object.keys(f.conditions).length &&
            decimalsEqual(f.price, scaleDecimal(q.amount, 6)),
        ),
      q,
      ["public_token_rates", q.model_id, q.field],
    );
  }
}
