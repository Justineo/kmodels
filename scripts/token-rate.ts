import type { ResolvedPriceRate } from "../src/pricing/schema.ts";
type Price = ResolvedPriceRate["price"];
export function usdPerToken(price: Price) {
  const [factor] = price.per.factors;
  if (
    price.denomination.kind === "fiat" &&
    price.denomination.currency === "USD" &&
    price.per.factors.length === 1 &&
    factor?.power === 1 &&
    factor.unit.namespace === "kmodels" &&
    factor.unit.value === "token"
  )
    return price.value;
}
export function matchesTokenAmount(
  actual: Price["value"] | undefined,
  amount: string,
  units: bigint,
) {
  if (!actual) return false;
  const [whole, fraction = ""] = amount.split(".");
  return (
    BigInt(actual.numerator) * units * 10n ** BigInt(fraction.length) ===
    BigInt(whole + fraction) * BigInt(actual.denominator)
  );
}
