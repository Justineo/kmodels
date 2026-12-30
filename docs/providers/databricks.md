# Databricks

Status: current

## Offer boundary

[Shared ownership rules](../commercial-topology.md#offers-and-dimensions) govern this provider.

Keep one public pay-per-token relationship per model, denominated in the published DBU unit. Actual Priority tier, endpoint geography, context, and published validity qualify rates. Do not turn DBU-to-currency settlement into a request price. Provisioned throughput, job-duration Batch compute and account commitments remain excluded.

The source authorities and evidence limits below remain authoritative. Adapter keys such as
`sync`, `batch`, `usage`, and operation/model-specific labels describe extraction contexts;
`source_contexts` binds them to the published relationship and its conditions. They are not
additional user-selectable agreements. Migration preserves monetary facts, conditional accounting,
source revisions and independently charged subjects.

## Product boundary

Kmodels publishes Databricks-hosted Foundation Model API rates that an AI Gateway can attribute to
one upstream invocation. It is not a Databricks product catalog or account invoice model.

Admitted facts are:

- pay-per-token input, output, embedding, cache-read, and cache-write rates;
- endpoint geography, context tier, service tier, and effective dates including public promotion windows;
- Priority rates when the official model-qualified row publishes an amount; and
- exact Google pass-through image/text rates only where a Databricks model section explicitly
  delegates to a uniquely anchored first-party Google pricing section.

The following are outside the rate-book boundary and are not preserved as raw or unknown pricing:

- provisioned throughput and CPU/GPU capacity;
- `ai_query` Batch DBU-per-hour compute, because the billable duration is a Databricks job/account
  quantity rather than a proxied request or completed asynchronous inference-item quantity;
- training, AI Runtime, retained artifact/index storage, ingestion, subscriptions, commitments, and credits;
- Unity AI Gateway logging/observability, Agent Bricks, Agent Evaluation, Genie, and other platform
  orchestration products;
- account DBU-to-currency settlement, discounts, invoices, and private prices; and
- AI Search compute/storage and its reranker surcharge. Reranking is request-selected, but the
  official price is part of an index query whose base compute/storage cost cannot be reconstructed
  from that request alone, so publishing only the surcharge would understate the operation.

The calculation path is the sum of each billable token partition times its applicable DBU rate.
Account settlement then multiplies by the effective currency price for the matching
SKU/cloud/currency/date, as represented by the documented
[`system.billing.list_prices`](https://docs.databricks.com/aws/en/admin/system-tables/pricing).
Apply a token promotion and a SKU promotion only at the layer where each is defined. Approximate
agreement with delegated Google currency prices cannot prove a universal conversion or determine
post-promotion precedence. An unresolved cross-denomination overlap remains explicit rather than
adding both observations of the same charge.

DBU remains the denomination exactly as Databricks publishes it. Kmodels does not apply a universal
DBU-to-USD multiplier. A Gateway can accumulate DBU usage from request results; currency settlement
remains account-specific and outside this public rate book.

## Official source bundle

The deterministic public collector uses the supported-model page plus these fixed official
companions:

- [Model availability by region](https://docs.databricks.com/aws/en/unity-gateway/model-region-availability)
  for the pay-per-token and AI Functions batch matrices. The former overview now links this
  dedicated page; historical bundles may still own the same matrix on the old overview. A present
  new matrix takes precedence, including its validation failure, without borrowing old support;
- lifecycle policy;
- open and proprietary Foundation Model Serving pricing pages;
- Priority-mode support;
- Foundation Model limits and REST API reference;
- model-type/route matrix;
- exact [Google AI Studio pricing](https://aistudio.google.com/docs/pricing) sections used by
  the two delegated image endpoints. Current Markdown uses the shared Gemini pricing projection.
  Historical Google HTML bundles remain replayable; and
- the release feed and [Unity Gateway release notes](https://docs.databricks.com/aws/en/release-notes/unity-gateway/); and
- the owned [function-calling support table](https://docs.databricks.com/aws/en/machine-learning/model-serving/function-calling).

The cumulative release feed uses the shared fixed-document spill policy. Its omission
affects release evidence and leaves independently observed prices eligible for publication.

Commercial product cards, system billing tables, account list-price tables, and unrelated AI
product pages are not fetched. They cannot establish an admitted request rate and previously made
the provider refresh depend on dynamic commercial content outside the product boundary.

The optional documented `GET /api/2.0/serving-endpoints` source is workspace-scoped inventory. It
may observe task and modality facts but cannot add or remove public catalog rows, publish private
workspace data, or establish public prices. Enable it with `DATABRICKS_HOST` and
`DATABRICKS_TOKEN`. The undocumented `serving-endpoints:foundation-models` route is not a refresh
dependency.

The current official SDK lists all endpoints in one response without a pagination token. Both
routes were probed with the configured credentials and returned the same 55 Foundation Model API
endpoints; neither response contains prices. The public catalog has additional products outside
this workspace inventory, so its omission cannot withdraw them. Creation/update timestamps belong
to serving endpoints and never become model release dates. Account configuration and permissions
are discarded.

For exact public matches whose `endpoint_type` is `FOUNDATION_MODEL_API`, reviewed positive
`function_calling`, `image_input` and `image_output` flags can supplement missing tool and modality
facts. The capability extension is first-party observed JSON rather than an SDK-declared schema.
False flags do not establish a global negative. Malformed fields withhold only their own fact;
an unknown container preserves independently recognized task metadata. Custom/external endpoints
and unreviewed reasoning, translation, context and Priority flags create no model capability,
numeric limit or tariff. The public function-calling table independently supplies positive support
through uniquely matched model labels and explicit pay-per-token or Unity Gateway notes.
External-model and provisioned-only rows are outside this claim. Consistent expanded-view copies
are accepted; conflicting copies withdraw this optional supplement while identity and prices survive.

Catalog and workspace inventory parsers return the explicit source envelope. Accounting contracts
belong to the public source independently of its model observations, and compilation captures them
once at source level. Filtering model observations cannot discard those contracts. Replay uses
published catalog metadata for model identity and binding; source catalog row-count and exact
pricing joins remain required.

## Identity and model facts

- A Foundation Model API endpoint requires a labeled `Endpoint name:` in the official supported-model
  page. The current page groups level-three model headings under the level-two
  **Foundation Model APIs model details** heading; historical captures use flat level-two
  model headings. Each model uses only the labels in its own section, in paragraphs or list
  items. A labeled `Model service name:` with an exact `system.ai.` name identifies a separate
  address on a paired card or a grouped card explicitly naming Unity Gateway. A Gateway-only
  card or an explicit serving-endpoint prohibition assigns the commercial join to the service.
  Retain the unsupported endpoint as an annotated identity with unknown status, without a
  route or rate. For ordinary paired cards the endpoint owns the label-based join. Keep
  lifecycle, supplemental limits and usage counters scoped to their proven addresses.
- A missing `Supported inputs:` field still permits an explicit same-card statement that the model
  accepts text and image inputs and generates text. Otherwise input modalities stay unknown. An unrecognized published modality
  label still fails the catalog contract.
- General-purpose and Embeddings route rows retain the exact
  `POST /serving-endpoints/{name}/invocations` API contract. Repeated IDs, ambiguous joins, or an
  unknown ID in an exhaustive catalog-support table reject that catalog claim.
  The route matrix may lag a newly listed endpoint: an omitted model keeps its catalog identity
  and prices, but gets no route or streaming claim from that matrix.
- The overview may describe serving capacity without a regional model matrix. That omission
  signals a missing Batch-support claim and leaves Batch capability unknown; it does not reject
  independent model or pricing evidence. A present matrix validates its completeness and exact IDs
  across endpoints and services. Only the AI Functions column establishes Batch support.
- Lifecycle affects this catalog only when the official row publishes a pay-per-token date. A
  provisioned-throughput-only retirement does not retire the callable pay-per-token endpoint.
  Documented redirects keep the old ID deprecated through the redirect interval. Prefer a
  replacement within the same address family. A Gateway-only successor supplies its service
  name even when the original ID is a serving endpoint.
- Release-feed links may supply exact dates. Unity Gateway launch entries can be level-two
  headings or level-three headings grouped by month. A launch date requires a dated
  model-availability announcement and a link to that same model’s supported-model section
  in the same entry.
  Feature-change headlines, unowned links and invalid dates cannot establish a launch. The
  earliest explicitly observed launch remains authoritative; staged workspace rollout is a
  separate access fact. Missing dates remain unknown.
- Databricks delegates partner-model limits to their originating providers, but Kmodels does not
  copy values through fuzzy cross-provider name matching.

## Pricing parsing and conflict rules

- Current pricing pages separate Standard and Priority DBU-per-million-token tables from hourly
  Provisioned Throughput and Batch Inference tables. Read the reviewed token headers and their
  column order, including the optional row qualifier and one-hour cache-write column. The qualifier
  has either a blank header cell or a two-column `Model` heading covering both identity and
  qualifier. A deprecated model's trailing `(legacy)` is lifecycle metadata for price matching
  only when the individual tariff label also spells its exact endpoint after normalizing
  version dots. Revision and Fast suffixes remain significant.
  Hourly compute tables remain excluded even when the heading specifies a model-unit
  count, such as `Batch Inference (DBU Per Hour Per 50 Model Units)`.
  The open-model page labels its model-keyed hourly rates `On-Demand Provisioned Throughput`.
  Its `Flexible Reserved Provisioned Throughput (DBU Per Hour Per 50 Model Units)` table
  starts with that heading instead of `Model` and quotes hourly rates by reservation term, not
  token prices for individual models. Neither layout supplies model token rates.
  A token table may publish only an Input column, as in the Jev row; that establishes an input
  rate without inventing an output rate. Comma-separated version labels expand to exact catalog matches.
  A variant that resolves exactly takes precedence over broader name matching, so a combined row
  does not also bind a sibling whose catalog display name carries an unmatched provider suffix.
- Token cells normalize with their complete published applicability. Regional-processing markers
  expand into mutually exclusive regional and non-regional variants with the documented DBU
  uplift. Promotion markers bind only to the applicable note in their table section; inclusive end
  dates and subsequent list prices remain separate variants. Input/cache and output increases are
  applied separately with exact decimal arithmetic. A row marker selects its exact-marker notes
  first; only when none of those names the row does the parser also accept a longer marker. The
  provider publishes Gemini 3.6/3.7/3.8 Flash rows as `**` while the note that names them is
  `***`, so the uniquely naming note stays authoritative instead of being dropped as unmatched.
  A longer marker never overrides an applicable exact-marker note, and a note only applies when it
  names the row's model within that table section.
  A marker on a cache-write amount applies only to that cell. A unique matching note must name
  the row and specify a valid start date. Preserve the marked amount and start date so an
  upcoming charge cannot displace current rates. Unresolved markers stay raw.
- Short/long context rows retain the provider's named tier when the page gives no numeric threshold.
  The legacy combined layout's numeric split is admitted only where the same model has an explicit
  `Long (>200k tokens)` row; a named tier alone cannot establish that threshold.
  Text/image/audio rows use distinct meters and quantities. Cache-write alternatives use the
  provider-owned `cache_retention` selector (`default` or `1h`); an unspecified default never implies
  five minutes. These selectors and subset quantities may be caller-supplied.
- Unknown qualifiers, unmatched or changed promotion notes, and malformed amounts retain the
  smallest raw cell with its label, tier, qualifiers, and local notes. Observed Priority amounts
  suppress the fallback claim that no Priority amount was published. Stage a complete tiered page
  before applying it so a changed table cannot leave a partially interpreted page behind.
- The reviewed combined-table layout remains supported by deterministic fixtures. Its open-model
  rows publish only input, output, cache-read, and embedding rates. Capacity columns are
  recognized as out of scope and discarded. Its proprietary-model rows publish only input,
  output, cache-write, and cache-read rates. The
  DBU-per-hour Batch column is recognized as out of scope and discarded. The reviewed provider
  groups are OpenAI, Anthropic, Google, and the optional `SpacexAI` group used for Grok rows.
- Standard pay-per-token uses `service_tier=standard`. Priority is a variant of the same invocation
  offer. Numeric variants are keyed by the tier actually served plus any published region or
  endpoint condition. Account-team enablement is an access prerequisite, not a price dimension, so
  it is not encoded. A requested Priority tier is not proof of the billed tier when Databricks
  documents fallback to Standard, and the documented response tier echoes the request rather than
  proving the billed fallback outcome.
- The Priority support page publishes exact eligible Databricks endpoint IDs and says that the tier
  has a per-token premium, but it publishes no amounts for partner models. Its OpenAI and Google
  links are additional product-behavior resources, not a statement that Databricks invoices those
  providers' USD prices. Kmodels therefore keeps those Priority variants as `unknown_amount` until
  a Databricks model-qualified DBU row appears. It does not infer a multiplier from Qwen's separate
  two-times row, copy upstream USD rates, or assume a universal DBU-to-USD conversion.
- An exact model-qualified Priority DBU row is sufficient price evidence even when the support page
  has not yet listed that endpoint. In that case Kmodels retains only the published
  `service_tier=priority` condition; it does not invent region, routing, or fallback conditions.
- A Priority row explicitly scoped to Unity Gateway applies only to its exact catalog service.
  It supplies no endpoint membership or numeric premium.
- Reviewed combined-table promotion percentages, validity dates, launch targets, and referenced
  Standard-rate families are parsed from first-party footnotes. Tiered tables also recognize
  explicit discounts, post-promotion percentages, and the documented two-times list-price rule.
  A footnote naming several models qualifies the marked rates of each matched model separately.
  Model IDs, rates, and dates are not hard-coded.
  Public promotion and launch notes establish successive rate versions within the same offer.
  Keep the promotion's inclusive end date and the following calendar date as the start of the
  restored list rate. The source notes remain evidence, and both versions retain date precision.
  The reviewed notes establish no independent promotion eligibility condition.
- Blank, `-`, `n/a`, and `Coming soon` cells publish no numeric rate. One malformed amount loses only
  that numeric amount; tiered tables retain its raw evidence. A malformed pricing page loses only that page; catalog identity and the independent
  pricing page survive.
- Rows bind through a unique reviewed label. The supported-model heading prefix `Moonshot AI`
  is vendor branding. Kimi tariffs require an exact remaining label so an unlisted model
  cannot transfer its rates to the separately named `Fast` endpoint. Zero-match rows are out-of-catalog observations; ambiguous matches are never guessed.
- Same-scope conflicting numeric observations are retained for canonical conflict resolution. They
  do not erase valid sibling meters.

Overlapping Databricks DBU and delegated Google USD quotes are not proof of two additive charges or
of a selectable billing currency. When the source does not establish their precedence or disjoint
scope, shared conflict resolution preserves the quotes as `conflicting_values` raw evidence.
The overview can show the explicitly delegated Global Standard USD reference when all four
text and image meters have exactly one matching pass-through amount, both input prices
agree and the only competing evidence is DBU. The tooltip distinguishes image tokens from
text tokens. No currency conversion, additive charge or executable rate follows from this reference.

## Canonical projection

### Inference model ID lookup

The producer associates a literal supported endpoint or service with its `pay-per-token` offer
when that exact catalog model has numeric or raw price evidence. Preserve the full address,
including the `databricks-` or `system.ai.` prefix. A display name, upstream ID, regional prefix
or similar private deployment name cannot establish another address. A freshly withdrawn tariff
row withdraws its association unless independent price evidence still establishes one.

The public lookup and website use the shared matcher. Served tier, regional processing, context, and
cache retention remain on existing rates. Missing conditions return candidates. The evaluation time
selects the applicable rate version. Near a date-only promotion boundary, lookup and the website
retain candidates with unresolved validity and require no Promotion selection. DBU stays DBU, and a
published input-only rate does not imply free output. Known raw or conflicting prices stay explicitly
unresolved. A mapping therefore does not promise a complete numeric quote for every ID.

Protocol references and the task-route matrix are optional metadata. Their absence or drift
withholds the affected endpoints, streaming claims or usage-field acquisition paths and emits a
contract signal for drift; independently established ID-to-price associations survive. An invalid
Priority support contract likewise loses only its supplemental scope and unknown-amount claims;
independently published model-qualified Standard and Priority tariffs survive. The matcher never
uses a requested Priority tier or the response's request echo as proof of the billed tier.
Private endpoints and unverified aliases return unknown without a deployment-discovery flow.

Native public fixtures cover collection, static publication, exact lookup and compact UI parity,
including tariff withdrawal and optional protocol omission. Stored-data adoption remains separate.

### Offers and usage

Every priced model has one `pay-per-token` offer. Endpoint geography, context band, and Priority
qualify its rates, and published validity versions those rates. There are no
Databricks provider-resource books, capacity books, settlement facts, allowances, resource edges,
or offer relations.

The API reference publishes five calculation-input contracts from the non-streaming response:

- `usage.prompt_tokens` and `usage.completion_tokens` for aggregate input and generated tokens;
- `usage.reasoning_tokens` as the reasoning subset, even though Databricks publishes no separate
  reasoning-token rate;
- top-level `usage.cache_read_input_tokens` and `usage.cache_creation_input_tokens` for
  Databricks-hosted Claude endpoints.

The unique Usage section owns the shared-response declaration and its Field/Type/Description
tables. A counter requires an integer type and its reviewed description. Nested objects, request
subsections, examples and quoted tables cannot establish a top-level usage field. Consistent
expanded-view table copies are accepted; conflicting copies withhold only the affected field.

Embedding input binds directly to `usage.prompt_tokens`. Ordinary text output binds directly to
`usage.completion_tokens`. An input rate with no separately priced cache partition also binds
directly to `usage.prompt_tokens`. For Claude rows with cache-read or cache-write rates, uncached
input uses the closed calculation
`max(0, max(0, prompt_tokens - cache_read_input_tokens) - cache_creation_input_tokens)`; the cache
rates bind to their corresponding fields. The two optional cache fields use absent-as-zero only
because the reference limits them to responses where caching is active.

The same fields do not become cache acquisition paths for OpenAI, Google, Grok, or open-model rows:
the official reference qualifies the top-level cache fields specifically to hosted Claude
endpoints. Their cache rates retain quantity semantics but remain without an acquisition method.
Likewise, the aggregate usage object does not split modality or cache-retention subsets. Separate
text/image/audio meters remain distinct; default/one-hour cache-write prices retain the provider
`cache_retention` condition. The native `default` label does not establish a numeric TTL. Optional
quantity mappings never bind an aggregate count to every subset and are not needed for unit-price lookup.

`usage.prompt_tokens` also resolves context-length conditions. Numeric Standard and Priority
variants use `served_service_tier`. The documented response `service_tier` only echoes whether
Priority was requested, while Priority can fall back and be billed as Standard, so it is not
published as the billed-tier selector. The caller must supply that outcome until Databricks
publishes a billing-grade field. Region and endpoint-type conditions likewise remain caller-supplied
because the response exposes no matching field.

The API documents optional token usage in streams but does not define a stable terminal event or
cumulative reduction. Kmodels therefore publishes no stream acquisition path and does not claim to
detect interrupted streams. These bindings describe how a consumer can supply quantities to the
price book; they do not make Kmodels responsible for observing the runtime lifecycle or reconciling
an invoice.

## Resilience and refresh

Catalog identity remains strict. Optional API/task support tables validate their own claims;
drift withdraws that enrichment without suppressing independent prices.
Individual response usage fields are field-local contracts: drift removes only the affected
`pricing_input` locator while retaining the known Claude cache subtraction and any surviving
mappings. The caller must supply missing signals; independent catalog and rate facts remain.
Open, partner, Priority, and delegated Google pages are optional pricing dependencies: a fetch
failure keeps catalog collection useful but retains the last accepted Databricks pricing partition.
Within a fetched page, parsing is claim-local; malformed rows and cells do not reject valid siblings.
Newly listed callable models may remain with unknown pricing, and pricing coverage is diagnostic
rather than an admission threshold.
Rejected open-model and partner-model pricing pages are explicit daily repair candidates even
when the catalog and independent pricing page were accepted.

Refresh is pure code with no LLM, fuzzy matching, or comparator dependency. First-party pages are
the publication authority; models.dev and LiteLLM may be used only to audit coverage or reveal
possible parser gaps.
