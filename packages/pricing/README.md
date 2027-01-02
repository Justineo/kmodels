# @kmodels/pricing

Conditional unit-price lookup for Node and browsers. ESM, ES2023, with TypeScript declarations.
The package contains no provider prices and performs no usage or cost calculation.

```ts
import { createCommercialPriceLookup } from "@kmodels/pricing";

const lookup = createCommercialPriceLookup(priceData, inferenceMapping);
const result = lookup({
  subject: { kind: "model", provider_id: "anthropic", model_id: "claude-sonnet-5-5" },
  meter: { namespace: "kmodels", value: "cache_write_text" },
  choices: [{ dimension: "execution", value: { namespace: "kmodels", value: "request" } }],
  selectors: [
    {
      dimension: { namespace: "kmodels", value: "cache_ttl_seconds" },
      kind: "decimal",
      value: "300",
      unit: { factors: [{ unit: { namespace: "kmodels", value: "second" }, power: 1 }] },
    },
  ],
});
```

Results retain applicable unit prices, exact rational amounts and units, missing conditions,
evidence and freshness. Supply remaining conditions to narrow candidates. Query another TTL
independently when another group of tokens uses it. Usage attribution and cost aggregation belong
to the caller.

Read `exports.lookup` from [the pricing manifest](https://kmodels.void.app/pricing/manifest.json)
using the [download instructions](https://github.com/Justineo/kmodels/blob/main/docs/price-lookup.md#downloading-large-exports)
or use complete `/pricing/lookup/providers/{provider}.json` partitions. Replace price data and
its bound `/pricing/inference.json` mapping together. The audit export uses a different schema.
No transport or caching is built in.

Version `0.5.0` accepts price data schema `3.0` (interned provider `applicabilities`, embedded
offer `selection`, and no retired accounting/unused wire fields). See [CONTRACT.md](CONTRACT.md)
and the exported `schema.json` and `query.schema.json`. `validatePriceData` exposes initialization
validation independently; `createInferencePriceLookup` is the direct model-ID query API.
