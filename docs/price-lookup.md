# Portable unit-price lookup

Status: current

Kmodels resolves the published unit price for a subject, meter and supplied conditions. It does not
accept usage quantities, attribute usage, apply account balances or calculate request costs.
Consumers can query the same meter repeatedly with different conditions, including different cache
TTLs within one request. A context token count selects a price band; it is not a billable quantity.

## Contract and distribution

`@kmodels/pricing` provides `createInferencePriceLookup`, `createCommercialPriceLookup` and
`validatePriceData`. The package is pure ESM for Node and browsers, with no network, storage,
frontend dependencies or bundled provider prices. Callers retrieve and replace complete snapshots.

The portable data schema is `3.0`, published by package `0.5.0`. Old calculator and v1/v2 schemas
and requests are rejected; there are no compatibility evaluators or legacy asset aliases. Each
provider partition interns unique `PriceApplicability` objects into `provider.applicabilities[]`
referenced by zero-based `applicability_id` / `possible_scope_id` indexes, and each offer embeds
its reviewed commercial `selection` claims directly. Lookup results hydrate interned
applicabilities back onto returned candidate offers and terms.

- `/pricing/lookup/index.json` contains all complete provider partitions.
- `/pricing/lookup/providers/{provider}.json` contains one complete provider partition.
- `/pricing/lookup/coverage.json` inventories rates, conditions, raw evidence and freshness.
- `/pricing/inference.json` binds literal model IDs to the same price snapshot.

The audit envelope `/pricing/index.json` is a different schema. It preserves full observations and
provider-owned price-basis accounting metadata (`charge_binding`, `selector_sources`). Portable
exports omit retired accounting/unused fields and preserve evidence references, exact rates,
commercial selection claims, interned scopes, validity and relationships. Known unit prices remain
usable independently of accounting metadata.

The audit envelope and website preserve structured weekly public-holiday exclusions. The
portable 3.0 writer keeps the categorical values and definitions, omitting all schedules on
that dimension when an exclusion is required. Existing strict readers reject the extra field,
and dropping just the exception would misstate weekday applicability. Callers explicitly
select the billing period.

## Downloading large exports

Use [the pricing manifest](https://kmodels.void.app/pricing/manifest.json) to read an entire export
through hosts that truncate large responses. The existing single-file paths retain their formats.
The build derives pages from the same verified export pack, so this also works when building an
older accepted snapshot. No pricing observation, selection or condition changes during paging.

Manifest schema 1 binds `pair_id` to the accepted catalog and provides `exports.audit` for
`/pricing/index.json` and `exports.lookup` for `/pricing/lookup/index.json` when lookup data exists.
Read the manifest once per snapshot. Each descriptor contains the decoded `source_length` in bytes,
decoded `source_sha256`, ordered `pages` and an `id`. The ID is the lowercase SHA-256 of the UTF-8
encoding of `JSON.stringify([pair_id, kind, source_length, source_sha256, pages])`, with
`kind` equal to `"audit"` or `"lookup"`. Compare with the expected pair when one is available.
The manifest must come from a trusted origin. A checksum alone cannot authenticate its publisher.

1. For every page hash, fetch `/pricing/pages/<hash>.bin`. Verify SHA-256 of the gzip file before
   decompressing it. These are explicit gzip files, independent of HTTP compression negotiation.
2. Concatenate the decoded bytes in manifest order, preserving repeated references. Each page
   decodes to 4 MiB except the last, which contains the remaining bytes. A page may split a UTF-8
   character or JSON token. Decode the joined stream with one UTF-8 decoder.
3. Require EOF, the declared total length and the full decoded SHA-256 before adopting the result.
   On missing or corrupt pages, retry the pinned digest or restart with a new manifest. Never
   combine pages from different descriptors.

The [reference reader](../src/catalog/pricing-download.ts) supports Node and secure browser contexts
with Web Crypto and `DecompressionStream`. It fetches up to four pages concurrently, verifies the
descriptor, individual gzip hashes and all byte counts. A pin with an expected decoded length
and SHA-256 requires an incremental hash verifier. Consume the iterator to completion before
committing the result, since the full digest is checked at EOF.
Browsers without an incremental hash implementation can verify the complete buffer with
`crypto.subtle.digest` before use. The reader is separate from the network-free pricing package.

### Standalone download

Save this as `download.mjs` and run it with Node 24 in an empty directory. It needs no project
checkout or packages. Change `kind` to `lookup` to retrieve the portable snapshot. Use the file
only after successful completion. A failed download leaves a disposable `.part` file.

```js
import assert from "node:assert/strict";
import { createHash } from "node:crypto";
import { open, rename } from "node:fs/promises";
import { gunzipSync } from "node:zlib";

const kind = "audit";
const size = 4 * 1024 * 1024;
const digest = (data) => createHash("sha256").update(data).digest("hex");
async function get(path) {
  const response = await fetch("https://kmodels.void.app/pricing/" + path);
  assert.equal(response.status, 200);
  return response;
}
const root = await (await get("manifest.json")).json();
assert.equal(root.schema_version, 1);
const { source_length, source_sha256, pages, id } = root.exports[kind];
assert.equal(id, digest(JSON.stringify([root.pair_id, kind, source_length, source_sha256, pages])));
assert.equal(pages.length, Math.ceil(source_length / size));
const hash = createHash("sha256");
const file = await open(kind + ".part", "wx");
try {
  for (const [i, page] of pages.entries()) {
    assert.match(page, /^[a-f0-9]{64}$/);
    const gzip = await (await get("pages/" + page + ".bin")).bytes();
    assert.equal(digest(gzip), page);
    const part = gunzipSync(gzip, { maxOutputLength: size });
    assert.equal(part.length, Math.min(size, source_length - i * size));
    hash.update(part);
    await file.writeFile(part);
  }
  assert.equal(hash.digest("hex"), source_sha256);
} finally {
  await file.close();
}
await rename(kind + ".part", kind + ".json");
```

## Queries and results

Inference lookup accepts a provider and exact model ID. Commercial lookup additionally accepts a
provider resource book. Both accept a meter, canonical choices, native conditions, an optional exact
offer reference and evaluation time. Canonical choices resolve to the same native conditions used
by provider tariffs; consumers need not interpret provider offer keys.

Results preserve exact rational unit prices and their denomination and denominator. They include
candidate offers, applicable terms, effective conditions, missing conditions, evidence and freshness.
Missing facts produce candidates; unknown, conflicting or unsupported evidence stays explicit.
Neither missing prices nor missing usage implies zero. No cheapest/default offer is selected.

Applicable raw `conflicting_values` evidence and competing numeric prices both report the existing
`conflicting_variants` gap. Raw reasons and evidence remain on their selected terms; unsupported
structures remain distinct. Interactive website explanations show a conflict only after its
conditions are resolved, and specific conflict or validity gaps take precedence over generic
`unresolved_price`. Identity and scope failures retain their own explanations. Precomputed
website assets preserve their established fallback wording for the same publication identity.
The inspector uses the stored matching data to explain the current selection. These diagnoses
leave tariff selection, applicability, validity and amounts unchanged.

Evaluation uses exact datetime boundaries directly. Calendar-only boundaries can exclude clearly
future or expired rates, while the whole published period and adjacent UTC dates remain an
uncertainty window for an unspecified effective instant/time zone. Rates in that window retain
`unresolved_validity`; source precision and future schedules are unchanged. See
[published validity](pricing.md#published-validity) for the shared rule.

The factories validate and privately clone their inputs. Results are independent copies. Mapping
and price data must identify the same accepted snapshot; replace them together. Complete provider
partitions preserve reference closure, including contributions to independently priced terms.
The commercial factory shares one owned snapshot and mapping across its model and resource paths.
Literal IDs and commercial selections are indexed once inside that owned state. Validation-only
canonical keys and applicability indexes end with their synchronous validation scope; retaining a
lookup or a validated export must not retain those temporary validation caches.

The public [package contract](../packages/pricing/CONTRACT.md) and generated data/query JSON schemas
describe the wire. Fixtures check conditions, evidence, unknowns and mutation isolation. Package
checks verify packed declarations and equivalent Node/browser query results with networking
disabled. Generated checks compare every provider export with the canonical data. Production builds
replay mapped IDs against the materialized price assets.
Build verification compares each provider file exactly with its independently validated complete
index partition before replaying the public matcher. That equality reuses the proven schema and
reference closure instead of cloning and validating the same partition a second time.
Mismatch diagnostics identify the artifact and provider without formatting complete price books
into an assertion diff; rejecting a damaged publication must not duplicate its data into logs.
