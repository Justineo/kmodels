# Anthropic

Status: current

## Offer boundary

[Shared ownership rules](../commercial-topology.md#offers-and-dimensions) govern this provider.

Messages and Message Batches share the public API usage relationship. Execution, actual Standard/Fast speed, geography, context and cache-write TTL qualify rate variants. Each branch retains its request/result-item accounting. Web search and code execution remain service books. Standalone versus web-assisted code execution selects numeric or included terms by operation; it is not a separate enrollment. Preserve the shared container allowance and successful-search accounting.

The source authorities and evidence limits below remain authoritative. Adapter keys such as
`sync`, `batch`, `usage`, and operation/model-specific labels describe extraction contexts;
`source_contexts` binds them to the published relationship and its conditions. They are not
additional user-selectable agreements. Migration preserves monetary facts, conditional accounting,
source revisions and independently charged subjects.

## Boundary

The Anthropic partition describes rates that an AI Gateway can attribute to direct Claude API
generation requests. It uses the shared canonical price model; Anthropic-specific behavior is
expressed only through dimensions, applicability, and usage signals.

Included:

- Messages model input, prompt-cache write/read, and output rates;
- Message Batches as an alternative execution mechanism;
- request-selected Fast mode and inference geography;
- Web Search as a separately metered server-side request service;
- standalone Code Execution runtime, its minimum duration and public organization allowance, plus
  the included state when a qualifying web tool is present.

Excluded:

- training, retained files/artifacts, capacity commitments, subscriptions, credits, invoices, marketplace
  settlement, private discounts, and other account administration;
- free management or preflight APIs such as Files and token counting, because they do not add a
  generation-request charge;
- Managed Agents session runtime, because it is a separate agent/session product rather than a
  direct model generation request.

Web Fetch has no marginal service rate beyond returned model tokens, so it does not need a separate
price book. Client tools and remote MCP servers likewise have no Anthropic price unless Anthropic
publishes a separately metered provider service.

## Independent price audit

The deployment audit reads the latest-model comparison and detailed pricing tables independently
of the collector. The comparison owns the direct Claude API ID and states both base rates per
million tokens. The detailed tariff must agree for the exact model name, direction, USD amount
and unit. Check global routing only for models covered by its documented generation threshold.
Check standard speed for requests. For Batch, require the overview discount and the matching
explicit Batch rate, with no speed selector.

New columns are eligible immediately. Starting prices, ambiguous identities and disagreements
cannot establish an expected price. Only corroborated paths can trigger or close a repair.
These checks do not supply rates to the collector.

## Official sources

The public catalog root is the official [model overview](https://platform.claude.com/docs/en/models/overview).
Commercial collection follows a fixed set of first-party documents. Model references are discovered
from that overview's reviewed links; `llms.txt` is a research index, and the dynamic
`claude.com/pricing` application does not supply production facts.
Model-specific launch announcements are not refresh dependencies: maintained overview and release
notes own current identity, descriptions, and release dates.
Release and retirement notes accept both apostrophe forms in Anthropic's announcement wording.
Only an ID paired with a model name supplies a new identity in a launch note.

The main pricing and accounting sources are:

- [detailed pricing](https://platform.claude.com/docs/en/about-claude/pricing) for model, Batch,
  Fast, cache, geography, and published tool rates;
- [prompt caching](https://platform.claude.com/docs/en/build-with-claude/prompt-caching) for nested
  five-minute/one-hour cache-write counters and mixed-TTL iteration accounting;
- [Web Search](https://platform.claude.com/docs/en/agents-and-tools/tool-use/web-search-tool) for the
  successful-search rate and `usage.server_tool_use.web_search_requests`;
- [Code Execution](https://platform.claude.com/docs/en/agents-and-tools/tool-use/code-execution-tool)
  for compatible model IDs, container-hour rate, minimum duration, allowance, and the qualifying
  web-tool condition;
- [Messages](https://platform.claude.com/docs/en/api/messages/create),
  [Advisor](https://platform.claude.com/docs/en/agents-and-tools/tool-use/advisor-tool),
  [compaction](https://platform.claude.com/docs/en/build-with-claude/compaction), its
  [threshold accounting guide](https://platform.claude.com/docs/en/build-with-claude/compaction-threshold), and
  [fallback credit](https://platform.claude.com/docs/en/build-with-claude/fallback-credit) for
  request outcome accounting. These contracts are extracted as pricing-input facts independently
  from the rates, not encoded as informational raw prices;
- [model deprecations](https://platform.claude.com/docs/en/about-claude/model-deprecations), model
  ID/version guidance, release notes, and feature guides for identity, lifecycle, and capability
  facts.

Every companion is optional at transport time. A missing companion does not reject the root model
catalog. When a bundle-level companion is omitted, the collector retains the last verified facts owned by this
source and marks the pricing refresh incomplete rather than publishing unknown regressions or a
partially rebuilt price book. Duplicate documents remain invalid because their provenance is
ambiguous. Malformed rows and individual claims are skipped or reported without rejecting
independent catalog rows. A price whose model/offer scope can be bound keeps its readable cells and
raw evidence for unreadable cells. A missing commercial matrix or an unbound model/service scope
signals a pricing dependency failure: catalog facts survive, while collection retains the accepted
complete pricing partition and replay input instead of publishing a partial replacement.

Provider services, pricing-input facts and vocabulary belong to the source independently of model
observations. An unreadable model-price matrix cannot discard established service prices or
accounting contracts. Explicit resource model references establish compatibility; independent
accounting evidence does not establish a model price.

The optional authenticated `GET /v1/models?limit=1000` inventory explicitly requests all three
`lifecycle[]` values (`active`, `deprecated`, `retired`), using the documented array query shape.
It can fill otherwise unknown public
fields on matching rows. Enable it with `ANTHROPIC_API_KEY`; it never creates public catalog rows or
overrides known first-party facts. Additive response fields are accepted with a contract signal, and
one malformed inventory item is skipped without rejecting recognized sibling rows.
The API owns an explicit `lifecycle` state and the most recent `deprecated_at` timestamp. Its
`retires_at` is a revisable schedule: an overdue date does not establish retirement. It is therefore
not copied into `retired_at` or compared with the clock to manufacture a retired state. Null token
limits remain unknown, and an epoch `created_at` cannot supply a release date. Unused model-line
and scheduling metadata remain outside the consumed contract. Account-visible retired omissions
cannot remove historical public rows established by lifecycle documentation.

The independent optional `anthropic-model-cards` source follows exact current model-reference
links from the overview, with bounded paths, document counts, concurrency and bytes. Full paths
keep separate cards' common `overview.md` filenames distinct. Each card must agree between its
single `Model ID` declaration and its owned `Model IDs` table's `Claude API` row. Only that table's
`Claude API alias` supplies an alias; other platforms and comparison widgets cannot establish it.
The card's own `Capabilities` and `Availability` sections supply explicit token limits, release
date and lifecycle state. Batch beta output limits cannot replace synchronous model limits.
Duplicate card owners are withheld together; malformed individual fields or cards preserve
independent siblings. Card prices are not another amount source: maintained pricing owns rates.
This metadata source's acquisition failures do not block the independent price partition.
Its fresh identity/alias pairs can associate existing public tariffs through the separately
fetched ID-version and Batch contracts. Retained display aliases cannot revive withdrawn
associations, and a card without those contracts keeps metadata without inventing a price join.

The same source owns optional `limit_details` in independent `card_limits` and
`batch_output_beta` groups. The card's own ordinary output row requires the explicit synchronous
Messages caption. The direct Claude API Batch guide owns the extended and standard Batch caps,
exact beta header and Batch-only scope. When the guide names supported models, each name must
resolve uniquely through an owned card title and its agreed Claude API ID. The output limits
table moved from the thinking guide's `thinking#output-limits` to
`thinking/reference/configuration#output-limit`; both links express the same delegation, not
model eligibility. The card bundle does not fetch that table, so the model's own linked
`Max output (Batch API, beta)` row must establish eligibility and agree with the Batch guide.
A guide example or shared card caption is not enough. Any beta declaration
in the card caption must also agree. The Batch guide's delegation can explicitly name models
that fail above the standard ceiling even with the header. Preserve that qualification in the
source excerpt and do not attach the beta group to those card titles, even if a card claims
eligibility. A contradiction withholds only the beta observation, preserving the independently
known synchronous bound.
The two documented Batch maxima carry the native Batch path and complementary structured
`anthropic-beta` conditions. The inspector can annotate Maximum output with the differing cap
and link to the source for request setup. Missing or malformed companions are not withdrawal
receipts. No output default is inferred from these maxima, and no hosted seller inherits the
direct API scope.

Each group carries the actual supporting document URLs, individual body hashes, native fragments
and source observation time. Retention preserves that complete revision. Neither a bundle hash
nor a newer source record may masquerade as an older document's evidence revision.

The card source also owns optional `messages_reasoning_effort` in `capability_details`.
The effort guide's direct Messages availability must match the exact card title, link and Claude
API ID. Under Availability / API support, use the available Messages row in the Claude API
table, or the earlier dedicated Messages API table. A matching row in a hosted platform's
table or the Managed Agents row cannot establish direct Messages support. The guide provides
option cohorts either inline or through the linked version boundary
and named `max`-only exceptions. Apply that boundary only to those matched cards. The guide's
default rule and named exceptions must agree with each card's native default. These values describe
top-level effort with the model's default thinking configuration. The separate Managed Agents
and seller scopes require their own evidence. Missing or conflicting effort evidence withholds
that claim independently of the card's limit and identity facts. The guide's Messages usage line
binds the claim to endpoint `v1/messages` and request field `output_config.effort`.

Messages API automatic breakpoint placement and block-level breakpoints both require opt-in.
The cache-mode contract describes implicit caching and explicit cache management, so Anthropic
leaves the scoped mode unspecified. Its existing prompt-cache summary and pricing are independent.

## Identity and catalog mapping

- IDs and aliases come from labeled official cells or exact API values. A display-name join is used
  only when it resolves to one known ID. Exact canonical IDs take precedence over aliases and
  display labels. An explicit unknown ID cannot fall back to a different revision. Reviewed label
  normalization preserves word and version order; a unique observed dated-ID stem can match a
  display label, but rearranged tokens cannot establish identity. Joins do not rename catalog rows.
- The model ID guide distinguishes pinned dateless IDs from older Claude API aliases that point to
  the most recent dated snapshot of their minor version. The validator accepts that statement in
  the guide's pre-4.6 format section and the legacy affirmative convenience-pointer wording.
  Markdown line wrapping preserves the claim. Quoted examples and HTML comments cannot establish
  the relationship. Alias pairs still come from labeled overview cells.
- Current and historical official IDs remain in the catalog. Lifecycle state and release maturity
  are independent.
- Repeated overview observations distinguish missing fields from conflicting known values. Missing
  limits or metadata cannot erase known siblings; a third matching observation cannot clear a
  conflict. Conflicting names use the API ID as the display fallback; conflicting descriptions,
  reasoning and overview states remain unknown with a source-contract finding. Exact lifecycle and
  capability documents can independently establish their owned fields. Limit observations include
  the explicit shared-specification statement and exact model mentions in pricing's context claim;
  model-name prefixes do not establish that claim.
- Current lifecycle tables bind fields by their headers and contribute all recognized rows. Dates
  require real calendar values and agreement across peers. Current explicit states take precedence
  over inferred historical states; conflicting explicit states remain unknown. A known deprecated
  model advances to retired when its agreed retirement date has passed. Replacement IDs and valid
  retirement dates survive an unreadable historical announcement date. Historical dates belong to
  the nearest enclosing reviewed announcement heading and cannot cross a later section boundary.
- Messages applies to active and not-yet-retired callable IDs. Batches applies to active IDs when
  the Batch contract says all active models are supported.
- Capability claims are taken from their specific first-party compatibility lists or universal
  statements. A missing or changed statement leaves that fact unknown; it does not turn absence
  into `false`.
- The model overview's explicit statement that all current models support tool use owns the
  current `tool_call` capability. The thinking guide's exact supported IDs positively establish
  reasoning for callable models; its broad API availability row does not. An omitted ID does not
  negate other evidence. Older captures can establish support with the reviewed always-on prose
  or the model-specific adaptive/extended thinking troubleshooting table.
- Feature guides may put exact compatible IDs in the bounded YAML
  `featureMetadata.supportedModels` list. Read that field structurally, retaining the reviewed
  legacy inline list. Neither surrounding frontmatter nor a display name establishes compatibility.
- A newly published model is admitted mechanically from official IDs. Family names are not an
  allowlist, including in release notes. Release-date headings reset at other sections; a launch
  below an unrelated heading cannot inherit the previous date.
- A dated retirement announcement can supply a missing display name when it directly pairs that
  name with one already observed exact ID. Conflicting names remain unresolved; examples, quoted
  text and undated sections cannot establish the pair. This permits historical price labels to
  resolve without rearranging ID tokens or turning display names into invocation aliases.
  `To be announced` is an explicit unknown retirement date, not a malformed date.

## Inference model ID pricing

The direct reader binds provider-published model IDs to existing model-token offers. The
[ID/version guide](https://platform.claude.com/docs/en/about-claude/models/model-ids-and-versions)
establishes that an API request ID identifies a fixed model version. Dateless IDs from generation
4.6 onward are canonical snapshots, not rolling aliases. The reader preserves the exact ID;
it does not derive first-party request values from Bedrock or Google identifiers.

Explicit `Claude API alias` cells bind to the `Claude API ID` in the same overview column.
Only fresh labeled pairs establish alias associations. Catalog display aliases retained from an
earlier observation cannot revive a withdrawn association. Conflicting alias owners remain
ambiguous even when their token prices are equal.

Messages associates with the model's canonical `sync` offer. The
[Batch guide](https://platform.claude.com/docs/en/build-with-claude/batch-processing)
independently establishes active-model coverage and that each item's `params` uses standard Messages
parameters. Those statements establish a separate `batch` association for active models.
This prices the actual model ID in each batch item; it does not treat a batch ID as a model.
When both invocation contexts apply, the lookup requires an execution condition within the same offer.
The UI presents their existing names as a pricing option; it does not ask for an HTTP protocol.

ID matching has no dependency on authentication, API version headers, request templates,
capability matrices or workspace configuration. Independent service books are not implicitly
joined to the model ID. Managed Agents and private configuration IDs remain outside this mapping.
The original catalog endpoint/capability metadata and accounting contracts retain their separate
responsibilities.

The ID does not fix speed, inference geography or context. Existing canonical price
conditions determine which inputs are needed. Global routing cannot be assumed from an omitted
request field because workspace defaults can differ. Fast request intent is not served speed;
consumers use the actual commercial value, including the documented standard-speed outcome of
an Opus 4.6 Fast request. Missing response-field acquisition evidence affects exact cost acquisition,
not an independently published ID-to-tariff relation.

Changed ID semantics withdraw associations; changed Batch semantics withdraw only Batch associations.
The shared compiler binds facts to exact accepted source revisions and existing offers, preserving
canonical price records. Unreviewed IDs and known conditions with no applicable price remain distinct.
Fixture collection, static output and UI verification do not establish account access or adopt new
prices into the checked-in catalog.

## Model rates and dimensions

Each exact model has two source invocation contexts when supported:

- `sync`: ordinary Messages inference;
- `batch`: Message Batches.

Unqualified public model prices remain unqualified by service tier. A separate Batch quote cannot
manufacture Standard applicability on synchronous prices. Private Priority capacity commitments
remain outside this public-list partition.

Fast speed, inference geography, cache-write TTL and dated validity qualify rate variants.
Five-minute and one-hour writes remain variants of `cache_write_text`, qualified by 300 and 3600
seconds. Lookup can select either TTL without token quantities. Mixed TTLs in a request do not
change that contract. Selecting geography must not hide a still-required TTL; input/output-only
lookup does not depend on it. Numeric state summaries do not add extra dependencies, while rate
variants retain their required conditions. Non-exact or unclassified TTL evidence keeps its
qualified/raw scope. Batch is a rate condition with optional asynchronous accounting metadata.
Disjoint applicability expresses price scope, so no redundant exclusivity relation is emitted.

The US-only inference multiplier is applied only when the
generation threshold in pricing agrees with the data-residency contract.
The unique `Data residency pricing` subsection owns the price rule, and the unique `Inference geo`
section in the data-residency guide owns model eligibility. Quoted/code examples and declarations
from other hosting sections cannot supply either contract. Repeated declarations must agree and
generation numbers must be safe integers.

The explicit global-routing declaration establishes `inference_geo=global` on the base prices
before assembly, including Fast, cache, Batch and prompt-length variants. US variants derive from
those same bases. Shared assembly never supplies a missing geography from another quote. Earlier
models that do not support the parameter keep their unqualified rates. If the global-base contract
itself is missing, the native amounts survive alongside unscoped raw applicability evidence;
they cannot establish a complete cost for an invented geography.

The ordinary model-price matrix establishes `speed=standard`; the Fast matrix establishes
`speed=fast`. Both readable amounts and raw cells retain that source-owned scope even when another
matrix is missing. Shared assembly does not infer Anthropic speed from sibling prices. Batch is
already a distinct execution mechanism and has no speed selector, because Fast is unavailable for
Batch. Derived cache and geography rates retain their owning matrix's speed scope.

An exact `(for prompts up to N tokens)` or `(for prompts over N tokens)` row label owns its
inclusive upper or exclusive lower prompt-length bound. Counts accept plain or correctly grouped
safe integers. Each row establishes its own bound; a missing peer row does not imply another band.
Derived cache, Batch and geography rates retain those conditions together with any valid dated
quote. Duplicate, unknown or unsafe qualifiers remain raw locally. The reviewed cache-read column
accepts both `Cache hits & refreshes` and `Cache hits and refreshes`.
Prompt length counts all input tokens, including cache reads and writes. No single aggregate
response field is asserted for that total: the calculator requires the caller's complete
`context_tokens` selector, separately from the billable uncached/cache quantities. Uncached
`usage.input_tokens` alone must not select the prompt-length band.

A raw price in a reviewed five-minute or one-hour column retains that TTL predicate. Selecting
another TTL excludes it from that lookup without making claims about the consumer's other usage.
Unreviewed TTL scopes retain their uncertainty.

Rows explicitly marked `retired, except on … Claude Models on Google Cloud (Google managed)` with
Bedrock named either before or after that phrase, or naming only `Amazon Bedrock (bedrock-runtime)`,
describe surviving partner availability. A matching direct ID with independently confirmed
past retirement and no remaining direct quotes has no direct offer. Exclude the partner rows and their tool-overhead claims before direct-model
binding, retaining their exclusion diagnostics and
historical catalog identities. Other unknown qualifiers remain unbound or raw; they do not inherit
this exclusion merely by mentioning a partner.

All recognized standard, Batch and Fast matrices contribute rows. Monetary columns bind by their
reviewed headers rather than column position. A well-shaped row parses each cell independently:
unsupported amounts, denominations, units and columns retain raw evidence without discarding known
sibling prices. An irregular row retains its whole native fragment while independent rows survive.
Literal code and price expressions survive Markdown formatting;
formatting cannot turn an expression into a scalar. Reviewed `$… / MTok` and `$… USD / MTok`
spellings are accepted. One source row has one reconciliation disposition even when a Fast row
names multiple models. Conflicting published prices remain distinct through canonical assembly.

Published `through` and `starting` dates use real calendar validation, including leap years. An
unreadable date or unreviewed parenthetical condition keeps the quote raw; it cannot become an
unqualified promotional or ordinary rate.

Published cache columns are checked against the published multipliers, including a source-published
per-model cache-read override. Multiple semicolon-separated override groups remain independent;
each group binds only its explicitly named models through the exact identity resolver. Overrides
use model IDs internally, independently of display-name availability. An unbound override withholds
the read policy instead of silently deriving the default read price; independent write factors
survive. Fast-mode compatibility is checked against the union of all published Fast rows, not
against each row in isolation. The feature guide's bounded `featureMetadata.supportedModels`
list owns current compatibility; reviewed legacy explicit model bullets remain readable.
Tool-overhead tables may use separate auto/none and any/tool columns. Their tokens remain
included in returned model usage; column layout does not create an additional service charge.
Conflicting facts are reported and the directly published row remains
authoritative. The `0.025x to 0.1x base input price` and legacy `0.1x ... on most models` summaries
require the `Model | Cache hit multiplier | Cache hit price per million tokens` table; neither
summary supplies a multiplier on its own. Exact grouped model labels own their exceptions;
`All other models` owns the default. Conflicting or invalid known rows withhold only
that model's derived read price, including repeated matching rows after a conflict. A missing or
unbound default cannot erase valid exact exceptions. Explicit ordinary cache quotes survive an
uncertain derived Fast/Batch policy; fenced tables cannot supply multipliers. The literal table
remains in bounded raw evidence when its affected scope is unresolved.
Legacy inline cache-read multiplier exceptions bind each model in the published comma-separated
or conjunction-separated list to a unique official ID. Cache policy rows are validated independently
across all reviewed policy tables. Conflicting or unreadable operations withhold only their derived
rates. Known sibling multipliers remain usable, and missing, malformed or unreviewed policy content
remains raw at the affected tariff scope. Cache multiplier drift enters repair investigation even
if the pricing partition was accepted and source bytes are unchanged. Geography multipliers
likewise require agreement. When a multiplier or generation
threshold is unresolved but global base pricing is established, affected known rates remain
explicitly global and the possible US charge remains raw, preventing global rates from silently
pricing US inference.
Generation parsing accepts multiword family names without a family allowlist. An ID without a
reviewed numeric generation leaves US eligibility raw and known default rates explicitly global.
Missing geography ownership, multipliers or eligibility produce source-owned reconciliation
diagnostics eligible for repair investigation even when the fetched content has not changed.
An omitted eligibility companion remains an acquisition/dependency gap: US pricing stays raw,
but absence alone does not report malformed native geography content. A present document with a
missing or unreadable owned section does report contract drift.
Pricing headers are matched case-insensitively; a trailing numeric note marker on an otherwise exact
`MTok` cell is parsed only as source annotation. A model without an exact published row stays price-unknown; rates are
never inherited from a family or replacement model.

Fast prices use the served speed when available, through the typed `/usage/speed` response mapping.
The [Fast-mode contract](https://platform.claude.com/docs/en/build-with-claude/fast-mode) documents
`fast` and `standard` outcomes, including an Opus 4.6 request that asks for Fast but runs at standard
speed. Request intent alone cannot establish the charged speed. Mapping drift withholds only that
acquisition path, independently of published Fast rates.
The Messages reference may use a `Returns` section at level two or three. Only direct legacy
`usage: Usage` or the unique root `Message object` response branch establishes these counters.
Stream event branches, nested lookalikes, examples and ambiguous response owners cannot supply
non-stream usage fields. A response-layout change cannot erase independent numeric rates.

## Request services

Service amounts and Code Execution rules belong to a unique `Usage and pricing` section. Examples
elsewhere cannot set a rate. Repeated reviewed amounts and minimums must agree, and monthly
allowances require valid integer grouping and agreement. Unsupported or conflicting service
amounts, minimums and allowances retain the native section as raw evidence while known independent
service facts survive. A service rate does not depend on acquiring its usage counter.

### Web Search

The Web Search guide's exact supported-model list establishes model compatibility. Messages
support establishes the request path, and retired models are excluded. The tariff remains
available at provider scope if the model list is missing or unreadable.

One service offer publishes USD 10 per 1,000 successful searches. The same rate applies in Messages
and Batches, so duplicating it into sync and Batch offers would add no information. The charge binds
to the provider-owned successful-search signal and maps it to the terminal response field
`/usage/server_tool_use/web_search_requests`; failed searches are not billed. Search-result tokens
remain ordinary model input usage. An interrupted stream that never yields terminal usage remains
unresolved for the downstream calculator rather than being guessed from emitted tool blocks.

### Code Execution

The compatibility guide can still list an ID after its official retirement date. Once the
lifecycle source establishes retirement, the ID stays in the catalog but does not count toward
current tool compatibility or service scope. An unrecognized ID or a non-retired ID without
Messages support remains unresolved.

Two service states are sufficient:

- `standalone`: USD 0.05 per container-hour, a five-minute minimum, and 1,550 free
  container-hours per organization per month;
- `web-assisted`: included when the request contains a qualifying Web Search or Web Fetch tool
  version.

The public Messages outcome reports code-execution request count, not billable container duration.
The runtime rate therefore binds to an account-phase `code_execution_active_seconds` requirement,
not to that request count. A closed quantity calculation applies the five-minute minimum per
provider-owned Code Execution container and produces `code_execution_billable_seconds`. That
quantity method deliberately has no `input_sources`: exact request cost still requires Anthropic
accounting or another authoritative duration signal. The source parser constructs this typed
quantity calculation and the monthly allowance directly from recognized commercial numbers.
Services, usage inputs and vocabulary are independent source facts, without a model carrier.
Commercial assembly does not decode raw term keys or fragments to recover these rules. Conflicting
or unreadable minima and allowances remain passive raw evidence with local incomplete-cost behavior.

## Iteration accounting

Advisor, compaction, and server fallback do not need parallel service books:

- Advisor is a separate model inference billed at the selected advisor model's ordinary rates.
- Compaction is an additional sampling iteration billed at the same selected model rates.
- On a redeemed fallback retry, the fallback guide says credited tokens move from
  `cache_creation_input_tokens` to `cache_read_input_tokens`. Verify that direction in the
  retry-outcome section (or the reviewed older usage statement), not from the expiry wording or
  a response example alone. An unredeemed best-effort retry uses normal rates. The guide does
  not establish a model tariff, separate credit allowance, or cache-write TTL.

When `usage.iterations` is absent, price the response model from top-level usage. When it is present,
price each typed iteration using that iteration's exact model and do not add the top-level token
totals again. This handles executor, advisor, compaction, and fallback work through the normal model
books. Cache-write variants use a TTL-specific signal only when the price establishes that exact TTL;
the generic cache-creation response total must not be mapped to either the five-minute or one-hour
signal.

Each bound token rate publishes one direct quantity method with conditional response mappings for
the independently evidenced top-level usage field and `usage.iterations[*]` grouped by its reported
advisor model or the response model for ordinary/compaction iterations. Ordinary and compaction
entries do not report their own `model` in the reviewed example. If one field drifts, only that
mapping disappears; the price and any sibling mapping remain.
Messages mappings require the reviewed operation and a unique returned `usage: Usage` object.
Only its direct, uniquely declared fields with the reviewed types establish `/usage/*` locators.
Request fields, quoted code, unrelated objects, nested lookalikes and contradictory duplicates cannot establish
those paths. An unrelated nested lookalike cannot invalidate a valid direct field.
Reviewed nullable and optional wrappers retain conditional acquisition; a null counter is not
invented zero usage. The [official SDK Usage contract](https://github.com/anthropics/anthropic-sdk-typescript/blob/main/src/resources/messages/messages.ts)
also confirms the nullable cache, geography, server-tool and served-tier fields.

Iteration counters require numeric, nonnegative safe-integer values at the actual usage path in
reviewed JSON examples, with `message`, `compaction`, or an `advisor_message` carrying a valid model
ID. The general compaction billing rule establishes aggregation, not arbitrary child fields. The
[threshold guide](https://platform.claude.com/docs/en/build-with-claude/compaction-threshold) example
establishes iteration input/output counts, but does not by itself establish iteration cache reads.
Top-level and iteration mappings are acquired independently. The Web Search guide likewise must
establish numeric `usage.server_tool_use.web_search_requests`, rather than merely mentioning it.
Cache-write rates bind distinct five-minute and one-hour signals to
`usage.cache_creation.ephemeral_5m_input_tokens` and
`usage.cache_creation.ephemeral_1h_input_tokens`, plus the corresponding typed
`usage.iterations[*].cache_creation` fields grouped by model. The prompt-caching contract establishes
that the aggregate cache-creation count is the sum of those buckets. JSON fences accept the upstream
`Output` label. Reduced reviewed JSON examples
and that partition statement establish each mapping independently; a renamed/missing bucket withholds
only its mapping. Missing buckets remain missing, never zero, and the aggregate is never substituted
for either TTL. The extractor version is advanced with this contract change.
An unreadable top-level TTL counter does not erase an independently evidenced typed iteration
counter; an unreviewed iteration type cannot acquire model attribution from another example.
OTel aggregate token attributes are not attached to these Anthropic-owned signals because they
cannot preserve both iteration ownership and cache-write TTL; a downstream integration may use
OTel only after proving those distinctions remain available.

## Refresh and comparison policy

Pricing reconciliation counts native tariff rows and billing rules, including excluded token
overhead. Catalog, endpoint and usage-acquisition diagnostics use the source-contract channel;
changing a usage field or lifecycle date cannot inflate the price-item denominator. Successful
usage mappings are carried as pricing-input facts rather than counted as normalized prices.

The stable Markdown pricing page is authoritative for the collected matrix. Dynamic marketing or
application pages are not refresh dependencies. Markdown frontmatter and other content before a
reviewed API heading are tolerated. Endpoint headings may use one or two `#` markers and
case-varying method labels, while the exact operation name, method, and path remain checked. The
overview accepts combined or split thinking rows across one or more `Feature` matrices, and
capability guides may publish exact supported IDs as a list or table. A source wording change
becomes a localized reconciliation finding; a single unreadable model row or service claim does not
reject the provider.

`models.dev` and LiteLLM are useful comparison inputs for detecting possible coverage gaps. They do
not create Anthropic IDs or prices and never override a current official conflict.

The canonical `speed` condition is displayed as **Speed** (Standard/Fast). It represents the
actual performance class used for pricing, independently of service-tier dimensions. Changing it
uses the shared selection-preservation rule: still-applicable cache TTL and inference geography
remain selected. Neither the parser nor UI defines an Anthropic-specific reset policy.
