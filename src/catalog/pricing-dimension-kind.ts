import type { PriceDimension, PriceCondition } from "./pricing-schema.ts";

type Range = Extract<PriceCondition, { kind: "decimal_range" }>;
const wholeNumberDimensions = new Set([
  "cache_ttl_seconds",
  "context_tokens",
  "input_tokens",
  "output_tokens",
]);
export function isWholeNumberDimension(dimension: PriceDimension): boolean {
  return dimension.namespace === "kmodels" && wholeNumberDimensions.has(dimension.value);
}

export function integerLower(bound: Range["lower"]): bigint {
  if (bound === undefined) return 0n;
  const { integer, fractional } = decimalParts(bound.value);
  return fractional || !bound.inclusive ? integer + 1n : integer;
}

export function integerUpper(bound: Range["upper"]): bigint | undefined {
  if (bound === undefined) return undefined;
  const { integer, fractional } = decimalParts(bound.value);
  return fractional || bound.inclusive ? integer : integer - 1n;
}

function decimalParts(value: string): { integer: bigint; fractional: boolean } {
  const [integer = "0", fraction = ""] = value.split(".");
  return { integer: BigInt(integer), fractional: fraction !== "" };
}

export function standardDimensionKind(
  dimension: Extract<PriceDimension, { namespace: "kmodels" }>["value"],
): PriceCondition["kind"] {
  if (["request_audio", "voice_control", "video_input", "promotion"].includes(dimension))
    return "boolean";
  if (
    [
      "cache_ttl_seconds",
      "duration_seconds",
      "context_tokens",
      "input_tokens",
      "output_tokens",
    ].includes(dimension)
  )
    return "decimal_range";
  return "categorical";
}
