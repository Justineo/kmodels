# Kimi

Status: current

## Offer boundary

[Shared ownership rules](../commercial-topology.md#offers-and-dimensions) govern this provider.

Regional origin and currency remain explicit; synchronous and Batch execution qualify one public model usage relationship. Retain each branch's exact counters and cache treatment. Search, Fetch, files and formula services remain independent books. REST/Responses and formula operation names qualify service terms, not commercial relationships. Disjoint execution conditions replace same-book sync/Batch exclusion edges; service composition remains explicit.

The source authorities and evidence limits below remain authoritative. Adapter keys such as
`sync`, `batch`, `usage`, and operation/model-specific labels describe extraction contexts;
`source_contexts` binds them to the published relationship and its conditions. They are not
additional user-selectable agreements. Migration preserves monetary facts, conditional accounting,
source revisions and independently charged subjects.

## Boundary and source authority

Kmodels publishes Kimi's public price book and the machine-readable inputs needed to calculate its
request-attributable list-price cost. It does not observe request lifecycles, persist usage, infer a
missing terminal event, apply vouchers or contracts, or reconcile invoices. Those are downstream
responsibilities; this catalog states exactly which request, response, stream, and Batch-result
fields the downstream cost service must retain.

Kimi operates separate China and international platforms. Production collection therefore uses
both first-party source sets:

- [`https://platform.kimi.com/docs/openapi.json`](https://platform.kimi.com/docs/openapi.json)
  establishes the China API origin `https://api.moonshot.cn`.
- [`https://platform.kimi.ai/docs/openapi.json`](https://platform.kimi.ai/docs/openapi.json)
  establishes the international API origin `https://api.moonshot.ai`.
- The regional model catalogs establish labeled current and retired identities.
- The regional pricing pages independently establish CNY and USD rates. Currency conversion never
  selects between them; the actual request origin selects exactly one region.
- Optional authenticated `GET /v1/models` sources may enrich exact public IDs for their own account,
  but cannot create or remove public catalog identities.

The OpenAPI parser cross-checks the Chat discriminator, each referenced request model enum, the
Token Estimate enum, and the reviewed List Models shape. A request base may be a nested `allOf`
composing a shared common schema, so properties are resolved through refs, `allOf` and inline
`properties` rather than from one direct `properties` object; inherited `reasoning_effort` and
`thinking` remain owned by the composed schema that declares them. Responses and Anthropic-compatible
Messages each establish their own model scope. In the discriminated form published by the China
OpenAPI, the `model` mapping must exactly match the enums of the referenced `oneOf` request branches,
including separately named high-speed IDs. Legacy Responses uses the documented model list and checks
its example against that list; legacy Messages uses its enum and checks any documented list against
it. Drift withholds only the affected endpoint and its dependent calculation methods. Chat model
admission alone does not prove either route.

Grouped output-limit clauses bind only the model IDs they name. A shared `max_completion_tokens`
description that states one limit for a named series contributes that limit to each named model and
leaves unnamed models without an inferred maximum.

The native authenticated inventories contain account-visible metadata, not tariffs. Their omission
of a publicly priced ID cannot withdraw it. The full regional documentation indexes, native API
schema and feature guides are separate authorities per claim; an API inventory is not proof that
all billing semantics are in that response. Admin API bills and request ledgers use separate
enterprise credentials and describe account settlement, not public unit prices. Hosted Agents is
a separate orchestration/sandbox/plugin product whose model usage delegates to the same inference
tariffs; it does not establish another direct model API price or a local execution charge.
The documented `context_length` and `supports_*` fields own consumed inventory facts. Nested SDK
`limit.context`, modality/tool/effort presentation objects, permissions and alias-parent metadata
are not additional validation dependencies. An undocumented nested context value cannot override
the documented flat limit merely because it is a plausible token count.

## Deterministic source graph

Each regional OpenAPI source fetches the native JSON plus its fixed regional Context Caching
guide as an optional claim-local companion. A failed guide removes only its stronger accounting
qualification; typed API fields, model metadata and independently published rates survive. The
parser accepts both historical bare JSON and the bounded linked bundle, validates the exact index
identity, and rejects foreign-region or duplicate guide ownership. Only the guide's owned cache
usage section can qualify the Responses three-way input partition. The API still owns field types
and exact protocol/model scope. This companion supplies no prices or implicit TTL selection.

Each regional pricing collector fetches the canonical model-pricing overview plus 12 fixed
companions in one bounded bundle. They cover Batch, web-search prices, Files operations, Formula
official tools, and the regional `llms.txt` index. The price pages are requested as rendered HTML:
the published Markdown export now replaces each pricing component with an empty table, while the
rendered page still carries the same tables in its React Server Component payload. Extraction reads
the payload's labeled `DocTable` rows, deduplicates the repeated hydration copy of each table, and
uses the rendered article text for display names and capability prose. The Markdown export remains
only for companions whose payload is authoritative Markdown. A rendered table's labels are its
visible element text: when a header or cell is an element, extraction reads that element's
`children` text rather than its attribute literals, so a tooltip label such as `缓存命中` is the
column label and a linked model cell is the model ID. The current overview publishes the short
labels `输入` / `输出` / `缓存命中` / `缓存写入（5min）` / `缓存写入（1h）` and no per-row unit or
context column. The international overview also uses `Cached Input`, `5m writes`, and `1h writes`;
these map to the same cache-read and lifetime-specific write meters as the longer reviewed English
labels. In the absence of a context column, one explicit English or Chinese series-wide token
count in the same synchronous overview supplies `context_tokens` for matching series members.
Duplicate, rounded and cross-series declarations supply no exact count. The ` / MTok` suffix on
a price cell supplies the reviewed `1M tokens` unit. Tables that still carry `计费单位`
and `上下文窗口` keep their explicit unit and context validation. The canonical overview replaces
the individual K3, K2.7 and K2.6 redirects. Historical bundles still deduplicate identical price
documents within each mechanism. K2.5 and Moonshot V1 now redirect to the model catalog.
Batch rates bind only to their explicitly published model rows. The index completeness check is limited to this price-book
boundary. It recognizes the model, Batch, REST-tool and web-search price pages that this source
consumes — including the current `/docs/pricing/websearch` path that replaced `/docs/pricing/tools`
in the index — and reports any other indexed page it does not collect. `/docs/pricing/limits` is an
account and rate-limit page, and `/docs/pricing/hosted-agents` prices a separate Hosted Agents
product that this source's fields do not cover; both stay outside the boundary rather than becoming
permanent drift. A relocated recognized page is therefore reported as unreviewed instead of being
silently ignored. Account balances, quotas, budgets, invoices, consumer subscriptions, and organization
controls are intentionally not collected as model-pricing reconciliation facts.

Extraction is bilingual and deterministic. Formula billing evidence accepts the reviewed Chinese and
English spellings of the `tool_call` charge marker, including Markdown-escaped underscores. Exact IDs,
labeled tables, reviewed JSON/MDX structures,
and bounded semantic markers are accepted; Markdown-escaped emphasis in a reviewed billing phrase
is normalized at the marker boundary, and an LLM is never used during refresh. Identity
contradictions fail the source. Price rows and calculation inputs are claim-local: one malformed row
or field suppresses only that fact while valid siblings remain.
OpenAPI accounting contracts and pricing services are source-level results; an arbitrary model row
does not carry them. Model-count bounds still apply to model observations. Independent REST services
can be compiled and replayed without a model carrier when the source's model-count contract permits it.
Markdown tables accept one or more hyphens in each delimiter cell, with optional alignment colons.
Compact separators preserve catalog, official-tool and release identities; header and row widths
and the semantic labels remain validated.

The international and China OpenAPI documents each own scoped reasoning effort for their exact
Chat Completions, Responses and Anthropic Messages requests. Preserve the native enum and the
explicit default separately. The Chat discriminator and component Model IDs must agree.
Responses and Messages use their independent operation model declarations. An older model's
thinking toggle does not provide native effort values. Effort and cache statements bind to the
operation's exact endpoint path, with the document's market as the residual condition.

The same market's cache guide owns its exact Cache Write model list, default placement, and the
implicit-only Chat Completions and Responses request mode, recorded as the implicit mode alone.
Those two APIs share one cache claim
because the guide states a common mode contract. Messages has a separate claim because it uses
a distinct top-level cache setting and does not document an explicit cache-object exclusion.
The OpenAPI request and the guide must agree. Missing evidence for one cache claim does not
withdraw the other, and one market's source cannot qualify the other market. A cache routing key,
TTL, or known cache tariff does not establish a cache mode or guarantee a hit.

## Current public price book

### Inference model ID pricing

Each labeled model row on an official regional price page establishes the exact request ID and
its synchronous or Batch source context. Direct associations resolve to the relationship and
its exact execution conditions;
they do not depend on OpenAPI, protocol capabilities, account inventories or usage-field contracts.
Fresh pricing sources replace their own associations. Removed regional prices cannot be restored
by the same ID remaining in the other region, and removal from both sources withdraws the mapping.

The ID fixes no region. Callers select China or International according to the actual
API origin, then synchronous or Batch execution where both are published. Cache-write TTL columns
remain conditions on `cache_write_text` variants. Missing conditions return candidates; a known region with no surviving tariff returns
no applicable price. Unregistered selector values fail input validation. Highspeed IDs remain independent exact identifiers, without inferred suffix aliases or
discounts. Private deployment names, guessed regional prefixes and display names remain unknown.

The reviewed native HTML price tables are captured as fixtures, including their owned rendered
component payloads. Current Batch rows use bare IDs; earlier tables explicitly suffixed IDs with
`(Batch)`. The exact Batch price-page path establishes the mechanism in either layout. A Batch
suffix on a synchronous page is rejected. A dash in a cache-write column means there is no quoted
write rate for that row; it is never converted to zero. Other malformed amounts still reject the
affected row. Numeric prices and ID associations remain independent of missing accounting fields.

Standard rates per one million tokens are:

| Model                      | China cache / input / output | International cache / input / output |
| -------------------------- | ---------------------------- | ------------------------------------ |
| `kimi-k3.1-pro`            | CNY 1.30 / 13 / 68           | USD 0.20 / 2 / 10                    |
| `kimi-k3.1-pro-highspeed`  | CNY 1.30 / 26 / 136          | USD 0.20 / 4 / 20                    |
| `kimi-k3`                  | CNY 2 / 20 / 100             | USD 0.30 / 3 / 15                    |
| `kimi-k2.7-code`           | CNY 1.30 / 6.50 / 27         | USD 0.19 / 0.95 / 4                  |
| `kimi-k2.7-code-highspeed` | CNY 2.60 / 13 / 54           | USD 0.38 / 1.90 / 8                  |
| `kimi-k2.6`                | CNY 1.10 / 6.50 / 27         | USD 0.16 / 0.95 / 4                  |

K3.1 Pro additionally charges CNY 13 / USD 2 for a 300-second write TTL and CNY 26 / USD 4 for a 3,600-second TTL;
K3.1 Pro Highspeed charges CNY 26 / USD 4 and CNY 52 / USD 8. K3 additionally charges cache writes per million tokens: CNY 20 / USD 3 for a 300-second TTL and
CNY 40 / USD 6 for a 3,600-second TTL. Cache hits do not incur another write charge. These are
variants of `cache_write_text` qualified by `cache_ttl_seconds`. Preserve those conditions through
assembly, lookup and UI. Selecting region or execution must not remove TTL from surviving write
variants. Unit-price selection takes no usage quantities. Aggregate accounting fields alone do not
establish per-TTL breakdowns, and that acquisition limit cannot erase published prices.

Current Batch tables publish K3.1 Pro, K3, K2.7 Code and K2.6 rates. K3.1 Pro and K3 also have
TTL-specific Batch cache-write prices; K2 rows explicitly leave those columns unquoted. Extract
the published amounts rather than calculating the advertised 60% ratio: individual rounded rates,
such as international K2.6 cache reads, remain authoritative.

Account balances, credits, payment methods and invoice eligibility are not established by these
public rate pages. Offers therefore carry no inferred account-settlement declarations.
Topology admission requires resources, offer relations and charge bindings; settlement is not an
adopted source contract.

The catalog publishes exactly one current table (`多模态模型` / `Multi-modal Model`) and one
`已下线模型` / `Deprecated Models` table, each with `模型名称`/`描述` or `Model Name`/`Description`
columns. Rows in the second table own their lifecycle state: a description stating that existing
users can continue using the model (`仍可继续使用` / `can continue using`) is `deprecated`, and a row
without that statement is `retired`. Document-level `>` retirement blockquotes are optional; when a
bundle still carries them their date and replacement link apply to the matching row, and a `>` line
naming a model with a discontinuation the parser cannot read fails the source instead of being
skipped. K2.6, K2.7 Code and K2.7 Code HighSpeed are therefore `deprecated` — closed to new
registrations. The exact regional row supplies a `registered_before` access condition for each
market. Both publications specify November 1 without a registration year. Preserve the exclusive
month/day cutoff independently from the shutdown estimate and the caller's unknown account status.
These models are still served to earlier users, with a full shutdown announced only as an expectation
(December 2026) that is not recorded as a date. K2.5 and every Moonshot V1 variant are `retired`, and
the catalog no longer publishes their shutdown date. Their former price pages no longer publish rate
tables, so they have no current offers, while deprecated models still bind their published rates.

The rendered regional WebSearch price pages publish separate Responses and Formula rates of
CNY 0.03 / USD 0.005 per billable execution. The Responses tool charges for executed searches
represented by `web_search_call` output items, including image search at the same price. Formula
publishes the execution rate for `kimi-k3`. The current policy excludes failed requests. Both
quantities remain caller-supplied until a reviewed extraction method establishes billable results.
The historical Chat `$web_search` and Fiber-creation locators are scoped to their earlier evidence
and do not carry into the current execution branches.

Independent REST tools have their own resource books and no invented model relationships:
`POST /v1/tools/search` and `/v1/tools/fetch` cost CNY 0.01 / USD 0.002 per qualifying call;
`/v1/tools/search_pro` costs CNY 0.015 / USD 0.003. Search requires HTTP 200 and non-empty
`search_results`; Fetch requires HTTP 200 and non-blank `markdown`. Their provider signals retain
those exact semantics. The same rendered table owns all five amounts. An unrecognized row or
changed trigger withholds that row and leaves its verified siblings available.

The other nine official Formula tools and the Files service are published as temporary `free` states,
not numeric zero rates. Their promotion end and post-promotion pricing are unknown. Ordinary
caller-defined functions are not Kimi services and receive no Kimi tool rate.
File upload, extraction, storage, retrieval, and deletion have provider scope. Using extracted
content in a model request bills the corresponding model input separately.

## Calculation-input contract

The OpenAPI sources publish up to 25 field-local inputs per region: one region selector, eight Chat,
four Responses, eight aggregate Messages usage locators, and four Messages per-TTL write locators.
Each protocol counter is restricted to the exact
models positively admitted by that regional endpoint. A failed regional contract cannot borrow a
surviving contract from the other region. Each pricing source publishes the two Batch result totals while
the retired Chat route is unpublished.
A page that republishes the `$web_search` Chat billing trigger adds its billed-call input;
when the page documents the successor Responses and `/v1/tools` routes without that trigger, the
extractor no longer expects it. `provider_field` is used only where the billable
quantity is a provider-defined reduction over several response fields; it is not an arbitrary raw
payload escape hatch.

The current Formula execution tariff does not make Fiber creation a billable outcome. Its exact
billable execution count remains caller-owned; the current pricing companions therefore publish
the two Batch result inputs without reviving the historical Fiber-creation locator.

For a TTL-qualified write price, only the matching Messages
`usage.cache_creation.ephemeral_5m_input_tokens` or `ephemeral_1h_input_tokens` field can supply
the quantity, on the REST response or terminal `message_delta`. Aggregated write totals cannot
substitute for either field. A malformed 5m field withholds only its method and preserves the
1h sibling and both rates. Chat and Responses aggregates remain descriptive inputs; their
TTL-qualified write quantities stay caller-owned. The cache guide also names response headers,
but the current quantity-input contract does not parse numeric HTTP header strings. A requested
or default TTL is not proof of the TTL of an existing locked cache entry.

| Offer / route                     | Canonical quantity          | Required acquisition input                                                                                                  | Calculation and completeness rule                                                                                                                                                                                                     |
| --------------------------------- | --------------------------- | --------------------------------------------------------------------------------------------------------------------------- | ------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| Regional selection                | `region`                    | Request `HttpRequest.api_origin`                                                                                            | Map `.cn` to China and `.ai` to International. Every regional rate variant carries this selector source.                                                                                                                              |
| Chat cache hit                    | `cached_input_tokens`       | Response or terminal stream `/usage/cached_tokens`                                                                          | Direct quantity. A complete stream requires the final usage chunk.                                                                                                                                                                    |
| Chat cache miss                   | `uncached_input_tokens`     | Response or stream prompt, cached and, for a separate write tariff, written usage                                           | With a separate write tariff, the owned schema must prove three exclusive partitions: `max(prompt_tokens - (cached_tokens + cache_write_tokens), 0)`. Without that tariff, ordinary input is `max(prompt_tokens - cached_tokens, 0)`. |
| Chat cache write                  | `cache_write_tokens`        | Response or terminal stream `/usage/prompt_tokens_details/cache_write_tokens`                                               | Aggregate accounting metadata; it does not establish a TTL breakdown or constrain unit-price lookup.                                                                                                                                  |
| Chat output                       | `output_tokens`             | Response or terminal stream `/usage/completion_tokens`                                                                      | Direct quantity. Thinking is already included in output.                                                                                                                                                                              |
| K3 Responses cache hit            | `cached_input_tokens`       | Response `/usage/input_tokens_details/cached_tokens`                                                                        | Direct quantity.                                                                                                                                                                                                                      |
| K3 Responses cache miss           | `uncached_input_tokens`     | Response input, cached and written token totals                                                                             | With the owned regional cache partition and typed fields: `max(input_tokens - (cached_tokens + cache_write_tokens), 0)`. Missing qualification leaves a caller quantity.                                                              |
| K3 Responses cache write          | `cache_write_tokens`        | Response `/usage/input_tokens_details/cache_write_tokens`                                                                   | Aggregate accounting metadata; no TTL breakdown or Responses-stream locator is inferred.                                                                                                                                              |
| K3 Responses output               | `output_tokens`             | Response `/usage/output_tokens`                                                                                             | Direct quantity; the field explicitly includes reasoning tokens.                                                                                                                                                                      |
| K3 Anthropic Messages cache hit   | `cached_input_tokens`       | Response or terminal `message_delta` cache-read usage                                                                       | Direct quantity.                                                                                                                                                                                                                      |
| K3 Anthropic Messages cache miss  | `uncached_input_tokens`     | Response or terminal `message_delta` `/usage/input_tokens`                                                                  | Direct quantity only when the owned schema explicitly excludes cache hits and cache writes.                                                                                                                                           |
| K3 Anthropic Messages cache write | `cache_write_tokens`        | Response or terminal `/usage/cache_creation/ephemeral_5m_input_tokens` or `/usage/cache_creation/ephemeral_1h_input_tokens` | Match the exact 300- or 3,600-second price variant. Aggregate writes do not supply a per-TTL amount.                                                                                                                                  |
| K3 Anthropic Messages output      | `output_tokens`             | Response or terminal `message_delta` `/usage/output_tokens`                                                                 | Direct quantity; output includes thinking.                                                                                                                                                                                            |
| Responses web search              | executed web searches       | Caller-supplied billable `web_search_call` count                                                                            | The current offer counts executed searches, including image searches at the same price.                                                                                                                                               |
| Formula web search                | billable Formula executions | Caller-supplied billable execution count                                                                                    | Uses the exact `moonshot/web-search:latest` URI. Fiber creation alone does not establish the billed outcome.                                                                                                                          |

The regional [Chinese](https://platform.kimi.com/docs/guide/use-batch-api) and
[English](https://platform.kimi.ai/docs/guide/use-batch-api) Batch guides positively delegate model
support to their exact regional Batch price table. Its validated rows admit K3.1 Pro, K3, K2.7 Code
and K2.6. Historical explicit model lists remain supported. A foreign, duplicate or conflicting
delegation cannot establish eligibility, and incidental parameter names are not model IDs.
The source parser binds each admitted model's output rate to its own regional result
completion total. It requires one unambiguous model-support claim, one owned JSON result example
with a nonnegative integer at `response.body.usage.completion_tokens`, and the native Batch creation
endpoint contract. Native Markdown fence attributes are accepted. Duplicate companion documents,
duplicate result examples, detached fields and wrong types withhold only the dependent inputs.
Cache-hit and cache-miss inputs remain caller signals because the result does not document the
cached-token split. Missing or conflicting scope evidence preserves every published rate and its
`result_item` quantity semantics while withholding unproved acquisition methods. Other regional
sources cannot fill this gap. Raw applicability annotations remain passive diagnostics. Old replay
rates without typed source bindings retain their quantity semantics and require caller quantities;
assembly does not reconstruct model eligibility from raw prose or globally indexed Batch inputs.

Search-result tokens reported inside built-in tool arguments are explanatory. They are billed only
when submitted in the next Chat request, whose authoritative prompt usage already includes them;
adding the argument count again would double-charge.

The quantity language is the shared closed, unit-checked calculation graph, not CEL or executable
provider scripts. A consumer may compile it to CEL internally. Kimi currently publishes no OTel
locator because no reviewed OTel convention expresses these Kimi-specific fields with equivalent
semantics; the provider JSON and normalized-field locators remain canonical.

## Missing evidence and raw policy

Absence of an acquisition path does not turn a valid rate into raw pricing. Proven subtraction
equations retain surviving locators after field drift; a lost partition claim withholds the stronger
formula. The caller must supply the missing or unproved quantities. Historical captures without
write contracts retain their prices and timestamps, without reconstructing new acquisition paths.
Tool quantity contracts are restricted to their own price source. The current structured partial cases are:

- Responses streaming has no typed terminal usage envelope in the OpenAPI contract.
- Responses `web_search` and Formula publish amounts and billing rules. Extraction of their exact
  billable counts remains caller-owned.
- Promotional end dates are unknown.

Raw variants are reserved for genuine source-native commercial ambiguity, such as the Formula
trigger caveat, K3 documentation warning, and unknown promotion validity. Informational raw entries
for missing accounting locators are not created.

Downstream cost services must record the actual regional origin, model, endpoint or offer, terminal
completeness, provider-defined tool count or Fiber result, and the usage inputs referenced by the
selected quantity method. Kmodels does not prescribe storage or request orchestration; it only makes
the required information and the consequence of absence explicit.

## Refresh and comparator policy

The release-date overlay is optional and retains its last verified dates if its source bundle
fails. A research or changelog link failure cannot freeze the independent current model catalogs
or regional price books. Its old observation time and failure remain visible in source diagnostics.

The research companion is `https://www.kimi.ai/blog/`. The [Moonshot company homepage](https://www.moonshot.ai/)
Research link independently establishes this successor to the redirecting `www.kimi.com/blog/` URL.
The reviewed transport admits `www.kimi.ai`; research cards retain exact catalog/display-ID joins
and accept slash- or hyphen-separated calendar dates. A research product without an exact API
catalog identity cannot create a release fact.

The optional regional inventories use separate credentials: `MOONSHOT_API_KEY` for the
international endpoint and `MOONSHOT_CN_API_KEY` for China. The refresh workflow injects both
secrets independently. Missing keys skip only their inventories; an HTTP 401 remains an
authentication failure rather than a parser-repair candidate.

Regional OpenAPI, catalogs, model-price pages, Batch, web search, Formula, Files, lifecycle sources,
and `llms.txt` discovery are independent claim groups. A missing page, changed field, malformed row,
new Formula URI, or one-region drift suppresses only the dependent fact and cannot erase sibling
models, other rates, free states, or the other regional book. Pricing-input observations add their
source references to every dependent term so calculation provenance is auditable.

models.dev, LiteLLM, Portkey, Helicone, gateways, and resellers remain audit-only. They can point to
a first-party claim worth reviewing, but cannot create a Kimi-direct ID, replace a regional amount,
select an account's origin, or establish a billable provider signal. No third-party model or price
fact enters the production refresh.
