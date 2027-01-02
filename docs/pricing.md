# Pricing

Status: implemented and adopted by the accepted snapshot

This document is the current wire and presentation contract. Offer ownership follows the
[relationship decision procedure](commercial-topology.md#offers-and-dimensions). Execution and
actual outcomes qualify terms; independently enrolled programs identify offers. `source_contexts`
is an audit mapping for source tariff keys, omitted from unit-price exports. Canonical selection
claims declare `target: book | offer | condition`. The canonical size budget includes the explicit
conditions and scoped evidence introduced when source tariff contexts share a relationship.
[Commercial topology](commercial-topology.md) defines the narrower admission boundary for an AI
Gateway rate book. The shared wire and configured-provider adapters implement that boundary.
Generated artifacts must pass topology and replay-adoption gates before a newly implemented adapter
is adopted by the accepted snapshot.

## Decision

Kmodels publishes one canonical pricing resource. The model catalog does not
contain a second flat-price projection, and the website never falls back to
one.

The resource models public inference request charges and directly serving capacity charges from a
provider's current pricing snapshot as:

```text
provider snapshot
  └─ price book
       └─ offer
            ├─ state
            └─ logical term
                 └─ applicability-qualified variant
```

This hierarchy is the minimum needed to preserve distinct commercial relationships, their exact
relationships, meters, billed usage signals, units, conditions, and unsupported in-boundary facts
without expanding every observed combination into a model-local rate list. The wire can represent
broader commercial facts during provider convergence; that capacity does not admit them into newly
reviewed partitions.

The authoritative durable assets are:

- `data/catalog.json`: providers, models, sources, coverage, and diagnostics;
- `data/pricing.json.gz`: the gzip-compressed, content-bound canonical pricing envelope.

They advance as one accepted pair. Download the canonical pricing envelope through
[`exports.audit`](price-lookup.md#downloading-large-exports). See [Catalog semantics](catalog.md)
for catalog publication profiles.

Pair publication also refreshes the derived UI and export packs described in
[Collection](collection.md). They are delivery artifacts, not canonical pricing
resources; the export-pack pricing entry contains the public envelope bound to the exact
public catalog core. Internal storage retains the full core binding, including scoped model
limit and capability details omitted by legacy public catalog profiles. Both envelopes share
identical canonical pricing data, pricing-data version, catalog version and generation time.
Their core-data hash differs when that projection removes internal details. Without those details their bytes
remain identical. A separate [unit-price export and pure package](price-lookup.md) preserve the
commercial semantics without observation fragments. Their versioned portable schema is independent
of canonical audit delivery and price refreshes do not require npm releases.

The same small core covers the principal strategies:

| Strategy                                             | Representation                                                       |
| ---------------------------------------------------- | -------------------------------------------------------------------- |
| Input, output, cache read/write                      | Separate rate terms, exact units, distinct billable signals          |
| Batch or another invocation mechanism                | Conditional terms with their exact aggregation and acquisition       |
| Context tiers, region, quality, modality, currency   | Applicability-qualified variants, with selector mappings where known |
| Included quantity, minimum runtime, count × duration | A bounded exact quantity calculation beside the rate                 |
| Separately billed search, tools, media               | Service or model rate terms with their own measured quantity         |
| Unsupported formula or unknown billing rule          | A localized raw fact retaining the published parameters and evidence |

Selectors choose the applicable rule; signals supply its measured inputs; the calculation produces
the billable quantity. They remain distinct parts of one rate contract. A parameter changes neither
model identity nor the logical term merely because its value changes.

Parser envelopes can mark model or independent commercial facts `unknown`. Compilation preserves
their known raw charges without publishing an invented commercial state. When no price, charge
rule or positive state evidence exists, it publishes no book for that observation. `not_published`
requires a positive source claim about non-publication for the public offer; missing parser data,
an empty price definition or an unclassified literal quote cannot establish that state.

## Local compilation

Canonical pricing is compiled from a bounded intermediate input, not owned by
the website renderer and not executable only inside a source refresh. A
collection writes `data/pricing-inputs.json.gz` with the minimal public parsed
facts needed by provider pricing assembly whenever a complete public source
bundle was parsed, including one whose assembled topology subsequently failed
validation. `vp run compile:pricing` reads that input, reassembles replayable
provider partitions through a bounded largest-first worker pool, validates the
complete canonical resource, advances the accepted pair, and regenerates its
projections without network access.

Replay accepts checked catalog and pricing graphs without requiring a serialized
baseline publication. Only its result needs publication bytes; preparing both the
baseline and result would retain two complete canonical price texts while replay
inputs and worker results are also live. Callers that already own an immutable,
locally prepared candidate still reuse that exact candidate when pricing is unchanged.
Graph-only baselines go through the normal complete preparation and validation of
the result, including inference mapping from any accepted prior publication.

The canonical compilation input is bound to the exact catalog core, and each
replay source records its content hash and extractor version. Provider snapshot
metadata comes from the accepted canonical pair rather than being duplicated.
Reviewed offline numeric corrections can use exact retained native observations when the source
semantics and defect are independently established. Preserve the captured source hash, extractor
version, freshness and catalog bytes, and prove the intended amounts are the only semantic changes.
Canonical assembly handles necessary variant sorting and compaction; ordinary pair validation and
publication rebuild both projection packs with the corrected price identity. Retained pricing can
have older input than the current catalog source record, so each keeps its own original evidence.
Semantic repairs use the same boundary: an exact retained SKU and rate identifier can be reconciled
with independently published native labels to correct a misclassified quantity, while preserving
its amount, unit, validity and commercial scope. Semantic bindings may be repaired without adding
acquisition contracts that were absent from that price transaction. Old interpreted inputs remain
available for audit and cannot bypass the current-extractor replay gate.
Acquisition repairs can withdraw a field mapping without changing the quoted rate, price freshness
or an independently established quantity equation. Preserve surviving mappings and known equations;
do not replace missing acquisition with a zero quantity or a raw price. If a direct alternative is
withdrawn and a calculation remains, callers supply its declared input signals through the published
requirements contract. Retaining that equation does not create an implicit override of its result.
When a parsed applicability bound is proven to be an unsupported implementation assumption,
withdraw the affected executable observations into `unknown_applicability` raw variants. Preserve
their exact quote, unit, locator and validity, retain independently proven selectors as possible
scope, and remove the fabricated bound from executable predicates and duplicated quote metadata.
A current refetch cannot establish a replacement historical threshold. Keep the old interpreted
compilation input unchanged for audit; its obsolete extractor version prevents it from restoring
the withdrawn rule. A new collection must establish its own source-owned bounds.
When one source describes the same exact model identity in several
operation-specific records, compilation coalesces those records and preserves
the union of distinct normalized rate facts and bounded source-native raw
facts; conflicting non-unknown pricing states abort capture.
Replay takes published model metadata from the bound catalog. Minimal pricing or accounting carriers
cannot overwrite the catalog's endpoints, capabilities, or lifecycle. Complete public inputs are
captured before assembly so a failed normalization can still be repaired offline.
Source results carry independent service facts, acquisition contracts and reviewed vocabulary
beside model observations. The live model type excludes independent carrier fields; dispatch uses
one explicit source result shape. Compilation writes those facts once at source level and reads
model-carried facts only for persisted-input compatibility. Services and accounting contracts
survive without a model observation. Source records used by the compilation input retain their exact hash and extractor
binding even when no current rate consumes one of their observations. Recognized vocabulary is
typed data; raw fragments provide evidence and never select an executable policy.
Recognized charge bindings and source rate/allowance/contribution terms reuse the existing canonical
quantity, term and evidence contracts in compilation input. Scoped source states use the same
conditions and provenance as source rates. Compilation capture and replay check all native source
references, including binding and selector observations; assembly checks source term identity and
source ownership. Migrated source rules reach assembly as typed contracts; their raw prose and marker
keys do not select executable numbers or states. Kimi Batch acquisition bindings are admitted by
the owning regional source; raw applicability annotations cannot change them. Bedrock service rates,
units, quantities and Nova Grounding ownership likewise come from native source facts. Canonical
source rate terms retain their exact provider units/meters, scoped numeric states and binding
provenance. Unknown raw service evidence is never converted back into executable prices. These
internal representations add no second public pricing resource.
Native locators remain unchanged. Generated fallback locators serialize object keys in stable
order, and conditions projected from source objects into evidence arrays use stable dimension
order. Source object insertion order or schema parsing must not change evidence identity or make
otherwise identical compilation and replay results differ. Native raw fragments and supplied
condition arrays remain source evidence.
If retaining prices also requires rolling back the provider's catalog core, collection keeps the
previous compilation input with that core, or omits the replay entry when no prior input exists.
Rejected fresh input must not be rebound to the rolled-back source records.
Mixed catalog/price parsers can report a typed pricing-dependency failure while returning valid
catalog facts. Collection rejects that provider's new prices as `source_schema_changed` before
assembly or replay capture. Readable commercial siblings do not constitute a complete bundle;
retained pricing keeps its previous replay input, including when the catalog can safely advance.
The input stores no response bodies, descriptions, credentials,
authenticated-source facts, or private identifiers. A provider whose complete
pricing input cannot safely be persisted has no replay entry, so its accepted
partition is carried through unchanged. Binding, source, extractor, ownership,
provenance, completeness, or structural validation failures abort compilation. Each replayed
partition must also pass the provider's adopted-topology gate before publication. A topology failure
for an already-retained provider preserves its valid accepted partition and is reported separately
in the compilation result; it does not erase admitted services or reset the observation time. The
captured input remains available for repair. An empty assembly result uses the same retained-only
fallback and explicit failure report: absence of current rates cannot erase accepted pricing or
block independent providers. Empty fresh replays and assembly exceptions still abort compilation.

Source manifests distinguish rate authority from accounting authority. `pricing`
means that a source publishes price facts and therefore requires reviewed pricing
evidence; `pricing_inputs` means that it publishes first-party acquisition or
selector contracts. A public source may own either or both. Both are pricing
dependencies for refresh, omission, replay, and atomic publication, but an
accounting-only source does not masquerade as a price book.
An unavailable optional accounting-only root source removes its mappings without blocking fresh
numeric pricing. An explicit `pricingRequired` contract still makes it a required dependency.
Optional sources that publish rates retain the complete commercial partition on omission; being
optional for catalog acquisition does not make partial pricing safe to publish.

The generated-data gate replays every captured provider with the current extractor version and
verifies that accepted providers still expose their adopted in-boundary resources, relationships,
accounting terms, and model dispositions. A provider may be
carried through without a replay entry only when the current public source
bundle was unavailable; that retained partition remains visibly stale and must
already satisfy the topology gate.

This boundary permits canonical assembly, normalization, and validation changes
to be evaluated locally at any time. Projection-only presentation changes use
`vp run prepare:assets` and also need no refresh. A change to source parsing
still needs a refresh, because Kmodels deliberately does not retain raw
upstream bodies.

## Review boundary

This document owns:

- public pricing semantics and their relationships;
- the closed canonical wire shape;
- normalization and raw-fallback boundaries;
- deterministic identity and commercial comparison;
- conservative presentation behavior;
- provider-atomic, crash-consistent publication.

The checked TypeScript schemas and conformance tests own exact field syntax,
limits, sort keys, hash domains, and transition mechanics. A review finding is
adoption-blocking only when the documented semantics permit:

- two different commercial meanings for one conforming value;
- two canonical byte representations for the same normalized value;
- a false public price, scope, state, or provenance claim;
- private data to enter public normalized or raw output;
- work or memory outside the declared bounded resource envelope;
- a broken catalog/pricing reference or publication pair.

The following are deliberately outside this contract:

- invoice calculation, tax, currency conversion, discounts, or account balance;
- private, negotiated, credential-scoped, or account-specific pricing;
- a universal formula language or general predicate solver;
- historical reconstruction when a source publishes only an undated current
  value;
- inventing exact effective instants or time zones from imprecise validity labels;
- a provider default, cheapest offer, or automatic offer recommendation;
- a lossless model for every possible commercial contract.
- training, retained files/vector stores, prepaid capacity commitments, subscriptions, plans, and
  account settlement; running inference capacity with a public unit-time rate is admitted separately.

An exact currency tariff explicitly defined by a first-party source may be normalized during
ingestion with its derivation and scope, as with Mistral's published EUR formula. This does not
add denomination conversion to the calculator or authorize market exchange rates or private
account adjustments.

An unsupported public fact remains visible as bounded raw pricing. A fact
outside the public boundary is discarded or quarantined, never serialized as
raw. Requests to solve an excluded capability require a separate design change;
they are not gaps in this contract.

## Principles

### Canonicalize semantics, not source layout

Equivalent normalized facts should compare equally even when providers group
or order their pages differently. Canonicalization covers exact numbers, fixed
units, applicability, resource identity, set-like ordering, and compaction.
Source spelling and locators remain evidence and do not define normalized
commercial identity.

### Preserve information without pretending to understand it

Every admitted public fact follows this ladder:

1. publish a normalized exact value;
2. calculate an exact value with a reviewed bounded adapter rule;
3. preserve the unsupported part as a bounded raw variant beside any
   normalized variants;
4. publish an exact non-numeric offer state;
5. otherwise report unknown.

Raw is a fallback, not a shortcut. A new shared abstraction needs at least two
real provider cases and a clear canonical meaning.

### Fail closed in summaries, not in detail

Normalized facts remain useful even when another possibly applicable fact is
raw. The detail view shows both and marks the result incomplete. A representative
price is withheld whenever ambiguity could change that number.

### Separate commercial data from audit data

The canonical pricing asset retains observations, source references, locators,
raw source fields, and derivations for validation and audit. Those fields do
not belong in the website runtime payload.

Pricing information has four deliberate publication levels:

1. Collection audit retains source attempts, extraction counts, input/output reconciliation,
   bounded diagnostics, freshness, and the reviewed first-party evidence policy. This explains what
   Kmodels saw and what it could not bind; it is not a provider commercial claim.
2. Refresh reports aggregate those attempts into provider/model resolution coverage and actionable
   warnings. Reports remain operational artifacts and are not a pricing API.
3. Canonical catalog and pricing APIs retain only validated public commercial facts, exact source
   references, bounded raw fallbacks, and the source records needed to audit provenance. A scoped
   authenticated inventory may contribute only positive facts reduced to non-secret public model,
   scope, and commercial identifiers. Rejected candidates, raw authenticated bodies, account
   resources, principals, subscriptions, and private identifiers never enter the canonical pair.
4. Website packs contain only the fields required to render the catalog, representative pricing,
   and deferred model detail. They omit source policy, reconciliation, warnings, and raw collection
   diagnostics.

The bound catalog source records expose Kmodels' reviewed first-party pricing-source classification:
source kind, permitted identity binding, and currentness semantics. This describes why a source is
admissible; it is metadata about Kmodels' evidence boundary, not a provider price. Refresh summaries
retain operational resolution coverage and reconciliation. Neither enters the UI packs.

The website uses five closed runtime payload families. Their
[transport](website.md) can page any oversized document without splitting its
commercial facts.

- `/ui/catalog/index.json` identifies the snapshot, providers and ordered core chunks.
- `/ui/catalog/chunks/<data_version>/<chunk>.json` pairs model rows with
  build-time representative pricing for loading before the application mounts.
- `/ui/details/<provider>/<chunk>.json` contains bounded deferred model facts
  and references to their model-scoped offers.
- `/ui/offers/<provider>/<chunk>.json` contains bounded, exact-content-deduplicated
  display-ready offers shared by model and provider-resource details.
- `/ui/providers/<provider>/pricing/<chunk>.json` contains bounded deferred
  standalone provider-resource metadata and grouped references to those offers.

The browser does not fetch the canonical catalog or pricing asset during normal
application startup or model inspection. The canonical endpoints remain
explicit download links.

The development server follows the same boundary. A UI request opens only the
pre-generated UI pack; an explicit catalog or pricing download opens only the
export pack. Both paths serve precompressed slices or stream their decoded bytes.
For [whole-export downloads](price-lookup.md#downloading-large-exports) the development
server derives the manifest and binary pages lazily and invalidates them with the export pack.
The production build streams both whole exports into bounded gzip pages from that same
pack without constructing the full decoded pricing resource in memory.

## Scope

Newly reviewed provider partitions normalize:

- on-demand, Batch, realtime, and other directly callable inference offer identities;
- request-attributable model and provider-service rates with exact denomination and compound unit;
- explicit inference-cache storage as a separately priced service with exact model applicability
  and token-time units; no request-time allocation or runtime retention counter is required;
- public unit-time rates for inference-hosting resources, with resource-level billing signals and
  exact model compatibility evidence when linked to model details;
- applicability over reviewed request, outcome, and publication dimensions;
- numeric, free, included, externally billed, custom-quote, and not-published states for admitted
  operations;
- evidence-backed `requires`, `incurs`, `compatible_with`, and `exclusive_with` relationships
  between exact admitted offers;
- rate, contribution, and bounded raw terms, plus allowances only when they apply directly to
  admitted request usage;
- optional dimensionally checked charge and contribution bindings; and
- exact bounded adapter calculations whose result and provenance are first-party evidenced.

Training, retained files/vector stores, prepaid capacity commitments, subscriptions, account-resource templates,
settlement, invoices, private prices, and workload-amortization formulas are outside the publication
boundary. The shared decoder retains its closed broader vocabulary while older provider partitions
converge; provider adapters must not use those fields merely because they remain representable.

The current contract keeps these raw:

- unknown amount, denomination, unit, meter, or applicability;
- usage aggregation whose accumulation/reset basis is not established;
- formulas outside reviewed adapter calculations or the closed quantity-calculation grammar;
- unsupported graduated, block, or contract structures;
- conflicts that cannot be localized as one exact normalized value;
- allowances or contributions whose normalized target rate is unavailable;
- structures that exceed a fact-local normalization limit.

Raw variants carry a commercial impact:

- `base_price`: may change the price and blocks a direct price summary;
- `allowance`: may change benefits and blocks a complete allowance summary;
- `informational`: retained for audit but excluded from commercial equality.

An explicit offer state, a normalized rate, a recognized allowance or contribution term, or a
`base_price` raw fact establishes an offer. A recognized adjustment can retain its identity when
its commercial variants become entirely raw, including when a target rate cannot be normalized.
That preserves the observed pool or usage rule without inventing a priced, free or included state.
Normalized benefits and contributions must reference valid targets. Generic **raw** terms with only
allowance or informational impact may annotate an established offer; informational evidence alone
cannot create one or imply that an unknown price is available.

## Public semantics

### Envelope and provider ownership

The pricing envelope binds:

- the canonical pricing-data hash;
- the exact catalog version and core-data hash;
- the joint generation time;
- the canonical pricing data.

`core_data_sha256` always hashes the complete corresponding core: providers, models, sources
and coverage. The public envelope binds the legacy public catalog projection; the internal
envelope binds the full durable catalog. Internal compilation/replay keeps that full binding.
Neither validator accepts a public envelope against a differing internal core or vice versa.
Projection reuses the validated pricing-data chunks with separate small envelope headers;
it does not serialize or clone the pricing graph a second time or change provider evidence clocks.

Each represented provider owns exactly one vocabulary and one snapshot.
Snapshots are `fresh` or `retained`; retention preserves the original
`observed_at` and never restamps stale facts. A retained snapshot also records
the latest attempted refresh time and one stable failure code. This metadata is
provider-partition-wide and non-commercial: it does not claim that a particular
model failed validation. A successful refresh clears the failure, and Git
history—not the public schema—retains older attempts.
For a targeted provider refresh, the envelope generation time describes the new publication.
Unchanged providers retain their complete snapshot, including successful observation and failed
attempt timestamps. These timestamps may precede publication but must never follow it. A provider
outside the refresh scope is not reclassified as a failed refresh or stamped as newly observed.

A newly collected price snapshot also captures `source_records`: the sorted, complete set of
source IDs cited by its evidence, with their URL, observation time, content hash and extractor
version. Every record comes from that price collection transaction. Retention and offline replay
preserve these revisions even when the bound catalog advances independently. Catalog source IDs
still establish provider ownership; the latest catalog source metadata does not establish the
revision used by an older price observation. Historical snapshots may lack captured records. Only
a catalog record from the same observation can supply missing revision metadata; a later record
cannot. Canonical evidence references remain available when historical version metadata is
unavailable, but unit-price export requires complete source records. Verified historical records
may be recovered from the corresponding accepted catalog transaction without restamping prices.

Compilation inputs follow the final composed price snapshot, rather than a collector's attempted
transition. A retained snapshot keeps its previous accepted inputs, including when fresh pricing
was assembled but composition retained the catalog. Rejected candidate inputs cannot replace those
revisions. Without previous inputs, preserve the validated partition without inventing replay data.

All model and source references are opaque identities from the bound catalog.
Books, observations, and dispositions may reference only records owned by the
same provider. Cross-provider price books are not supported.

### Model outcomes

For one model, presentation uses this precedence:

1. an exact `not_applicable` disposition means official evidence establishes
   that the provider has no public hosted pricing offer for that model;
2. otherwise, one or more matching books mean offers are available;
3. otherwise, pricing is unknown.

The refresh report separately measures this resolution boundary for every current provider model.
That operational classification is audit and collection evidence, not a commercial assertion, so it
does not enter the canonical pricing API or the website payload. The canonical resource continues to
publish only provider-established offers, dispositions, and their evidence.

`not_published` is not the same as either outcome above. It is an offer state:
the offer exists, but the provider does not publish its price. `custom_quote`
likewise identifies an offer whose amount requires provider contact. Missing
data never means free, and a numeric zero remains a numeric rate.

### Price books

A book has:

- a provider-owned stable key and derived ID;
- either a model scope or a provider-resource scope;
- one or more offers;
- claim-local scope evidence, plus exact resource edges where applicable.

`scope.model_refs` is the current exact model projection used by the website.
Scope observations collectively cover that projection and cannot widen beyond
their observed subjects. A provider-resource offer may additionally carry
`model_refs`, which must be a sorted strict subset of the book scope. This preserves
offer-level ownership when several model-specific offers share one resource
book. Canonical assembly omits a redundant full-book subset; omission means the
offer covers the complete book projection. An empty
book projection keeps the resource provider-level rather than attaching it to
every model.

Identity granularity follows the admitted source rather than a universal
version requirement. Version-labeled evidence creates an exact model/version
book. A reviewed first-party price book that explicitly publishes only a base
model ID may create one shared book scoped to the non-retired catalog tuples
with that exact provider model ID that lack exact numeric evidence. The shared
scope does not merge catalog identities or claim that a particular version was
named by the source. Exact numeric books remove their tuple from the fallback
scope, so exact evidence cannot compete with a base-model rate or leak to
sibling versions. For a single catalog identity, a base-model price book may supply
missing text input or output meters alongside an exact text or cache-read rate.
Never fill individual regions or tiers of a meter already quoted for the version.

### Offers

An offer represents one identified commercial contract. It has:

- a stable key and derived ID within its book;
- an optional exact model subset when it is narrower than the book;
- one exact billing mode;
- optional evidenced `selection` claims with scoped alternatives and explicit coverage;
- applicability-qualified states;
- logical pricing terms;
- zero or more evidence-backed relations to exact offers owned by the same
  provider.

Offer identity does not encode a permanent base/add-on role. `requires`,
`incurs`, `compatible_with`, and `exclusive_with` describe acquisition,
automatic billed composition, explicit compatibility, and alternative
mechanisms respectively. Targets are exact offer sets; unsupported broad
wording is not normalized. Relations are applicability-qualified, and their
observations must exactly establish their targets. Provider-resource offers
therefore appear in their own UI groups without becoming pseudo-models.

The [offer/condition decision rules](commercial-topology.md#offers-and-dimensions) define this
boundary. [Commercial selection](offer-semantics-design.md) combines offer-scoped facts and native
rate qualifiers in one consumer interface. It supports several execution alternatives on one offer,
and several offers with the same semantics. Billing basis, resource kind, execution, requested/served
tier and speed remain independent dimensions; compatible combinations retain their exact scopes.
A descriptor change does not change identity. Only a reviewed contract split or merge changes IDs.
The canonical-to-native projection crosses the inference mapping boundary. Portable price-data
schema 2.0 includes canonical execution predicates. Selection and source-context metadata remain
outside that envelope; the bound inference mapping carries canonical choice claims.

The standard billing modes mean:

- `usage`: charges primarily follow measured consumption;
- `capacity`: charges primarily reserve throughput or resources;
- `subscription`: a recurring fixed entitlement;
- `one_time`: a non-recurring purchase;
- `hybrid`: a documented combination of fixed entitlement and usage/capacity.

If those meanings do not identify the source offer exactly, the adapter uses a
reviewed provider-owned billing-mode atom or withholds the container.

### Offer states

States are applicability-qualified and may retain source-published validity:

- `numeric`: normalized rate terms define the charge;
- `free`: the applicable offer is explicitly zero-cost;
- `included`: another exact public entitlement covers the marginal charge;
- `externally_billed`: the provider does not own the economic charge;
- `custom_quote`: a public offer exists but requires a quote;
- `not_published`: a public offer exists but no public price is published;
- `not_supported`: first-party evidence explicitly prohibits this applicability combination.

An offer state is not inferred from absence. Conflicting possibly overlapping
states are downgraded with the affected commercial facts rather than allowing a
false resolved state.

### Logical terms and variants

A term is one stable commercial component. Its key does not include price,
validity, region, or array position.

- A `rate` term owns one meter and contains normalized and raw variants.
  An optional reviewed `label` names that commercial component across its variants.
  Labels do not participate in identity, applicability, or price selection. Assembly retains a
  single agreed label, ignoring omissions, and omits disagreeing labels while preserving rates.
  The portable v3.0 projection omits the label.
- An `allowance` term contains normalized benefits and raw variants.
- A `contribution` term points to exact rate terms used to price usage generated
  by this offer, without copying their amounts.
- A `raw` term is used when the term's meter or structure itself is not
  normalized.

Variants carry the changing assertion: value, applicability, optional
published validity, and observations. Historical/future or region-specific
values therefore coexist under one logical term without changing its identity.

Normalized and raw variants may coexist under one term. An unequal overlap
downgrades its complete applicability-and-validity overlap component, so a broad
raw fallback never encloses a normalized value. Disjoint variants stay
normalized.
The fallback also cascades to dependent allowances and contributions so one unsupported component
does not invalidate an otherwise useful provider partition. A contribution with an absent or entirely
raw target rate keeps its source rule as a base-price raw variant. A target with surviving normalized
variants retains its own applicability and partial-price limitations. Contribution conflicts compare
target and calculation semantics; different native observations alone do not change their meaning.

### Rates, quantities, and allowances

A normalized rate is:

```text
exact rational × denomination per canonical unit expression
```

Rationals are non-negative, reduced fractions. Denominations are ISO fiat codes
or provider-qualified credits. Unit expressions are products of bounded,
positive-power unit factors.
Adapters keep source prices as decimal strings. Scaling, multiplication,
comparison, and canonical rational conversion use digit operations or `BigInt`,
never binary floating-point arithmetic.

A rate variant may additionally bind its commercial meter to one reviewed
usage signal. The signal names the billable result quantity; the aggregation
boundary says where independent quantities reset. An optional exact rational
scale converts the reported count without changing its dimension. The final
quantity unit must equal the rate denominator. Absence of a binding preserves
the normalized list price while leaving request-cost reconstruction incomplete.
Contribution variants use the same binding shape and may remain unbound when
topology is exact but quantity semantics are not.

Without `quantity_methods`, the binding means `quantity = signal × scale` and the
consumer must supply that signal. When one or more acquisition paths are known,
`quantity_methods` records them as alternatives. A method may read the binding's
result signal directly, or use `calculation` to derive it from other signals. This
matters when, for example, an account report publishes uncached input directly
while a response requires `input - cached - cache-write`.

`calculation` is a closed, bounded, acyclic node graph. Nodes may read a usage
signal, introduce an exact unit-qualified constant, sum compatible quantities,
subtract with a zero floor, multiply by an exact rational, apply an exact
minimum, round up to a positive exact billing increment, or multiply one quantity by one or more
item counts. The product operation
covers results such as requested video seconds per output multiplied by the
number of successfully returned outputs; `item` operands are count scalars and
the other operand determines the result unit.
References point only to earlier nodes, the result is the final node, every node
contributes to that result, and all other arithmetic combines equal units. These
constraints make the graph terminating, deterministic, and unit-checkable
without embedding code. Exact constants cover published included quantities;
the minimum operation is justified by both Anthropic code execution and OpenAI
containers. `round_up` computes `ceil(input / increment) × increment`, with no floating-point
conversion. Its unit is the input unit; minimum and rounding compose in graph order within the
published aggregation instance. No intermediate money rounding is implied.

Kmodels uses this graph as its canonical wire language rather than CEL. A
consumer may compile the graph to CEL internally, but CEL source is not stored
in the price book: accepting arbitrary expressions would weaken canonical
identity, static unit validation, resource limits, and cross-implementation
evaluation. `pricing-quantity-contract.ts` validates graph structure and enumerates referenced
signals for data validation. Kmodels does not execute the graph, accept observed usage quantities,
or compute monetary amounts. This metadata records source-defined price bases; it is not a
runtime cost contract.

`input_sources`, when present inside a quantity method, is that method's
machine-readable acquisition contract. Each entry identifies one required signal,
its request/response/stream/result/account-report/invocation-log/telemetry channel,
a JSON Pointer, provider field, or versioned OpenTelemetry attribute, and whether
that value is always, terminal-only, success-only, conditional, or
reconciliation-only. Several entries for one signal are alternative provider
locations. A calculation may retain mappings for only a subset of its inputs; the graph remains the
complete list of required signals. Unmapped inputs require caller-supplied authoritative quantities
and never default to zero. The presence of `input_sources` is not a completeness claim.
Source observations separately prove why Kmodels published the mapping.

A source may apply one closed collection reduction: array length, count of unique non-empty
strings, or presence as zero/one. It may also declare `absent_value: zero` only when first-party
semantics prove that an absent member of a filtered collection means a zero count. These operations
normalize structured provider output into one signal; arithmetic between signals remains in the
unit-checked quantity graph. Arbitrary paths, predicates, scripts, and provider-specific expression
languages are not accepted.

Provider adapters add mappings only from independently collected first-party
pricing-input facts. A fact may limit its contract to exact `model_refs`; an unqualified lookup
cannot consume such a fact, and a book spanning models requires proof for every covered model.
This scope lives in compilation inputs and is resolved before publishing the book's acquisition
method; it adds no caller-selected model predicate to the calculation wire.
An adapter may preserve an explicitly quoted modality through the source's typed charge binding.
The counter's aggregation boundary must match the binding's calculation boundary. A time-bucket
report does not become a request counter through a reconciliation-only availability label. When
the required grouping and homogeneous price scope are not established, retain the semantic binding
and withhold the acquisition method.
Other quoted prices may expose an unsafe aggregate acquisition path, but cannot redefine that
source-owned quantity as a different modality.
A missing or drifted accounting field therefore removes only
that acquisition path; it does not create an informational raw price, erase the
rate, or suppress another valid path. A method without `input_sources` means the
calculation is known but the downstream calculator must supply its inputs. A
binding without methods means only the final semantic quantity is known.
An independently established calculation survives partial or entirely missing field mappings, along
with every mapping and observation that remains valid. A formula whose counter semantics themselves
depend on missing evidence is withheld; adapters do not invent interchangeable meanings for different
protocols. A missing required source makes the provider bundle incomplete and retains the accepted
partition, while a fetched source with a drifted individual field loses only that field mapping.

`selector_sources` on a rate variant performs the corresponding job for
applicability dimensions. It maps an already-present selector such as served tier,
context tokens, quality, or resolution to a first-party request, response, result,
or account-report field. A categorical source whose wire spelling differs from the
price-book value carries a closed `categorical_map`; unmapped source values do not
select the variant. When first-party semantics explicitly define an omitted
field as a categorical default, `absent_value` records that already-published
applicability value. A selector source cannot introduce a selector or mapped
value that is absent from the variant's applicability. Missing selector mappings
leave the rate valid and tell the downstream calculator which selector values
still need to be supplied by route configuration or another authoritative source.

OpenTelemetry GenAI semantic conventions are one input mapping, not the usage
ontology. The current conventions cover aggregate input/output, cache read and
write, reasoning output, and text/audio/image token partitions. They do not
cover every commercial input needed here, including video/document token
partitions, TTL-qualified cache writes, character/page/image/duration billing,
tool-specific triggers, container minimums, or every provider's terminal stream
behavior. Standard Kmodels signals therefore retain stable semantics, and an
OTel attribute appears only as a versioned `input_sources` locator. Provider
fields and invocation logs use the same contract without being forced through
[OTel](https://github.com/open-telemetry/semantic-conventions-genai/blob/main/docs/gen-ai/gen-ai-spans.md).

The standard signal vocabulary includes aggregate token and reasoning counts,
plus shared character, page, image, audio-duration, request, result-item,
search, generation, runtime, storage-time, and transfer quantities. Modality or
TTL partitions use provider-owned signals unless at least two providers expose
the same billable counter semantics. Region, service tier, context, quality, and
similar selectors stay in applicability rather than being encoded inside a
signal name unless the source exposes a genuinely distinct counter.
When source evidence identifies a single nominal duration as part of a charge, bind its billable
quantity directly. Reserve duration selectors for evidence that duration changes applicability.
A usage signal may carry a display label for the named quantity.
The portable vocabulary retains the reviewed identity, definition and label.

Fixed units canonicalize to reviewed bases with exact scaling. For example,
`USD 60/hour` and `USD 1/minute` normalize to the same per-second value. A price
denominator is dimensional: storage stated per token-hour is
`token × second`, not token throughput per second. Calendar months remain
non-convertible. Inference hosting stated per instance-hour is `instance × second` in the
canonical rate and keeps its source hourly amount for display; this conversion does not
assert a provider's billing minimum or granularity.

A usage allowance references exact normalized rate-term IDs whose units are
compatible with the allowance quantity. A credit allowance targets the whole
offer in the same denomination. Empty or ambiguous targets are invalid.

Billing blocks and graduated schedules require a documented aggregation/reset
basis. Reviewed minimum and positive-increment rounding rules use the bounded quantity graph.
A provider block remains raw when its eligibility, increment or boundary is not established; the
availability of `round_up` does not supply that missing evidence. Graduated schedules remain raw.

### Meters

Meters identify what is charged, not every operation a model can perform.
Selection follows the commercial line item:

- model input/output and cache lines use their directional modality meters;
- a provider line sold explicitly per generation, rerank request, tool call,
  session, capacity unit, or batch job uses the corresponding operation meter;
- provider concepts without a stable shared meaning use provider-owned meters.

The same source spelling cannot represent two provider meter meanings. Provider
atoms use reviewed semantic keys; raw spelling remains in observations.

### Applicability

Kmodels resolves a unit price for a subject, meter and conditions. Conditions qualify a rate
variant; they do not require every token in a request to use the same variant. Consumers can query
the same meter with different facts and own usage attribution and cost aggregation. A token count
used to select a context band is a pricing condition, not the quantity to multiply by the price.

Cache-write TTL remains a condition on `cache_write_text`: 300 and 3600 seconds select five-minute
and one-hour variants. Their coexistence within one request is not grounds for separate terms or
offers. Retain TTL on raw evidence too, so an unreadable five-minute quote does not block an
independently established one-hour price. Never infer a duration for an unqualified quote.
Overlapping contradictory prices remain explicit conflicts.

Meters distinguish what is priced; conditions distinguish when a price applies. Separate terms
require independently identified priced items or rules, not different values of a condition.
Optional price-basis bindings describe source-defined billing units and categories; missing
usage counters do not invalidate a known unit price. Kmodels does not evaluate those quantities.

#### Choosing price conditions

For each proposed dimension, hold the subject, offer, billed item and other commercial facts
fixed. Identify two cases for which omitting the dimension would give an incorrect price lookup.
A difference in amount, currency, denominator, applicable charge or eligibility qualifies.
A quote established for only part of the domain also needs its boundary: removing it would
turn an unknown price outside that scope into a known one.

Use the domain established for that model and offer by first-party evidence. If a tariff covers
every supported API on the same terms, the API list belongs in model support and source evidence.
If only some supported APIs qualify for the tier, keep the operation predicate even when all
eligible APIs share one price. Verify complete coverage before removing a predicate; the values
present in collected price rows alone cannot establish the domain. An ID that already determines
a pricing fact supplies it during lookup. A protocol-specific usage field belongs in the quantity
binding, and the measured quantity belongs in cost calculation.

For a single rate with the same billing and acquisition semantics, complementary booleans
or gap-free intervals covering the nonnegative decimal domain establish a rate without
that dimension. All other predicates must agree, including the units of interval bounds.
Assembly retains each original observation. Lookup applies the same reduction after
substituting caller inputs, including for previously stored variants. Provider categorical
dimensions stay open unless the source establishes complete coverage. Missing token counts
and cache TTLs use their whole-number domain; explicit decimal queries retain their exact
boundaries.
The shared source reducer
preserves each native category as evidence and registers it for explicit queries.

Applicability is bounded disjunctive normal form:

```text
OR clause
  AND categorical, boolean, or decimal-range conditions
```

The empty AND clause is unconditional. Conditions in one clause use unique
dimensions. Categorical sets, bounds, clauses, and alternatives are
canonicalized and sorted; contradictory clauses are removed, while a fact with
no satisfiable clause falls back to raw.

Standard dimensions have schema-owned kinds and value grammars. Provider
dimensions and categorical values are provider-qualified and registered.
Unknown source applicability is not represented as an exact selector.

A provider-published recurring billing rule is metadata on its categorical values, not a datetime
condition. The bounded form is either one or more sorted, non-overlapping UTC `[from, until)`
windows or the single remainder of those windows. A daily rule applies those windows every day. A
weekly rule additionally carries a sorted, unique weekday set for its windows; its remainder covers
every other time, including days outside that set. A scheduled categorical partition uses one
recurrence kind and requires at least one window value and exactly one remainder value. This records
rules such as Peak and Off-peak without selecting a value from collection time or the viewer's
clock.

A weekly window can carry `exclude_public_holidays` with a country code and the time zone in
which calendar dates apply. The excluded dates fall in the remainder. The exception is part of
the window. Consumers without that calendar must keep the explicit selection. Other exceptions
remain categorical with their exact definitions and source evidence. The catalog supplies no
annual calendar and does not evaluate a request timestamp.

Partial UI evaluation is three-valued:

- a supplied condition is true or false;
- an unsupplied dimension is missing;
- AND is false if any child is false, true if all are true, otherwise missing;
- OR is true if any child is true, false if all are false, otherwise missing.

A missing selector remains a candidate and requests only dimensions that can
still change the result. This is deterministic filtering, not source-uncertainty
resolution.
After substituting supplied facts, dependency discovery ignores an unresolved clause when a
broader remaining clause covers it: `A OR (A AND B)` does not require `B`. Containment compares
categorical values and exact numeric boundaries. Complementary scopes can also establish a
single unit price across active variants of the same charge term. Each charge term keeps
its own meter, applicability and accounting evidence.
The shared evaluator applies it to stored snapshots as well as newly collected prices, without
rewriting their evidence or identifiers. Lookup and UI use the same
dependencies regardless of input or clause order. Unsupported or genuinely conditional branches
retain their missing inputs.

### Published validity

Validity preserves an official label with year, month, date, or canonical UTC
datetime precision and inclusive/exclusive endpoint metadata. The canonical
contract records that fact without asserting currentness. Lookup and model details evaluate
the same preserved boundaries without rewriting or discarding published validity.

A one-time price change within a commercial relationship belongs in the validity of its rate
variants. This includes a public discount that applies to the published scope throughout a
promotion window and a documented return to list rates. Preserve the promotion label and terms
as source evidence. Add a promotion or eligibility predicate only when the source establishes a
condition independent of the date range. A recurring billing rule describes which categorical
value applies within a day or week. Validity defines when that rule is in force.

An invalid validity declaration keeps the rate raw with its other known applicability predicates.
It does not broaden that evidence to unrelated regions, tiers or other disjoint price scopes.

Kmodels does not turn collection time into validity. Exact datetime boundaries retain their
published inclusivity. A year, month or date locates an effective boundary within that calendar
period without establishing an instant or time zone. Lookup resolves it only when the evaluation
time is clearly outside the entire period: its previous and next UTC calendar dates must both
precede or both follow the label at its published precision. This guard covers every accepted
RFC 3339 offset, whose magnitude is less than 24 hours. Within that uncertainty window, lookup
retains `unresolved_validity`, including when coarse inclusivity is explicit. A proven future or
expired boundary excludes a variant even when its other boundary is uncertain. This does not
invent UTC midnight, change source precision or execute recurring/holiday schedules.

Model details default to the exact datetime version containing the current instant and offer one concise
preview of the next version. The effective time belongs to the plan transition
rather than every state and rate row. A future exact start on any offer fact establishes a preview,
even when the overall offer state stays numeric. The preview is explicitly labeled as upcoming
and never changes which rate lookup selects for a supplied evaluation time.
Provably empty or reversed intervals are
not normalized.

Validity does participate in conflict detection: unequal values conflict only
when both their applicability and their published validity may overlap.
Intervals are treated as disjoint only when their precision and endpoint
inclusivity prove it; mixed or imprecise labels remain conservatively
overlapping. This preserves consecutive promotional and standard rates without
pretending that collection time selects either one.

### Provider-owned atoms

Provider units, meters, usage signals, dimensions, categorical values, billing
modes, credit codes, and allowance resets are keyed by provider and kind. Each
published key has a non-empty reviewed definition in that provider's
vocabulary.

Provider atoms are not equal to Kmodels atoms or another provider's atom merely
because their source spelling matches. The registry is finite, checked in, and
review-owned; adapters cannot invent semantic keys from amounts, positions,
validity, or applicability.

## Evidence and raw preservation

Every public resource and assertion has non-empty provenance appropriate to the
claim. Value observations retain:

- a provider-owned catalog source reference;
- a bounded locator;
- the bounded raw commercial fields needed to audit the assertion;
- the exact applicability established by a normalized observation.

When a structured billing catalog publishes a stable meter identifier, parsed source facts carry
that source-native locator into the canonical observation. Synthetic provider-key locators remain
the fallback for documents without such an identifier. A locator is audit evidence and never part
of normalized rate identity.

Evidence is collective where a bounded exact result combines several official
facts. Each attached observation must establish one declared input, and the set
must establish the final claim. Formula/derivation text is required only for a
reviewed calculated result and must be non-empty.

Raw facts use a closed shape, not arbitrary source JSON. They preserve only
public commercial fields and are bounded before assembly. Private account
state, negotiated prices, credentials, and user-controlled identifiers are
discarded or trigger quarantine.

The parsed-source boundary accepts both normalized source rate facts and
source-native raw facts. A raw fact must name a stable logical term, commercial
impact, reviewed fallback reason, applicability conditions, provenance, and a
closed raw commercial fragment. This lets deterministic provider parsers retain
published formulas or shared allowances that cannot safely become a numeric
model-local rate; it is not permission to persist response bodies.

The canonical API retains audit evidence. UI projections deliberately remove:

- source and observation references;
- locators and raw source spelling;
- derivations and evidence arrays;
- catalog/pricing hashes and pair-commit internals.

This separation is one-way: UI payloads are derived from a validated accepted
pair and are never an input to collection or commercial comparison.

## Canonicalization and identity

All public objects are closed; unknown properties are rejected before limits,
sorting, or hashing. Input must be valid I-JSON, contain only Unicode scalar
values allowed by I-JSON, and use the schema's lossless numeric rules.
The parsed-source boundary represents an absent optional pricing condition by
omitting its property, even when a provider parser supplied it as `undefined`,
so absent values never enter canonical sorting or hashing.
Reviewed media-duration tiers retain their strict lower and inclusive upper bounds as
`duration_seconds` decimal predicates in seconds. Parsed `duration_over_seconds` and
`duration_max_seconds` values preserve that distinction through assembly and replay; a fractional
duration never gets rounded into an integer band. Duration selects the rate independently of the
billable generated-seconds quantity.

RFC 8785 canonical JSON is used after semantic canonicalization. Set-like
arrays have one schema-owned sort key and reject duplicate identities. Source
sequences retain source order only where order is itself evidence.

Validation checks the complete graph for I-JSON once. Canonical object keys and
immutable applicability relations are identity-cached, while repeated equal applicability
values share one canonicality check within the catalog. Mirror validation gives each
in-process provider a separate synchronous cache scope. Projection has its own synchronous
scope, ending before asynchronous encoding/compression. Each scope restores enclosing caches
in `finally`, including nested calls and errors; no scope spans an `await`. This releases
phase-local strings and indexes even while the caller retains the accepted or previous graph,
at the cost of rebuilding some keys in later phases. Ordinary caller-owned lookup caches keep
their existing behavior. Cache release neither mutates a price graph nor forces GC or immediate
RSS reclamation. Canonical deduplication reuses its computed keys for
sorting. Serialization returns bounded canonical chunks, avoiding a complete
intermediate string for every nested subtree. Callers join them when they need
a contiguous string.
Publication frames the source incrementally and computes its hash and UTF-8 size
from those fragments, without flattening separate complete data and envelope
strings or allocating full-size encoding buffers. Strict schema validation
checks the header and each book separately, bounding temporary deep clones to one
book; global semantic validation still sees the complete graph, and publication
freezes the same input graph it validates.
Stored pricing is decoded through a strict envelope/header followed by one book at a time.
Each parsed book replaces its unvalidated predecessor in the owned decoding state, so reading
does not retain a complete unvalidated graph alongside a complete schema clone. Decoding
stops at the first malformed book and retains its `data.books[index]` issue paths.
Compressed mirror decoding returns only the owned header across an await, releasing its
expanded byte buffer and raw parse frame before per-book schema cloning.
The local read/recovery path enters preparation after structural validation; public preparation still
validates caller-owned structures. Semantic validation, canonical hashes, core bindings and
publication freezing run on both paths. There is no shape-validation cache for mutable objects.
Public preparation and mirror reads send only the estimated most expensive provider to one
worker while validating the other partitions in process. The estimate includes applicability
clause, condition and categorical-value counts, not just record counts. A single-provider
preparation stays in process because it has no independent work to overlap with transport.
Parent topology, I-JSON and global limits complete synchronously before canonical allocation
or dispatch. Every partition still uses the same validator. Errors retain the original
task-order priority, even when the remote provider is later in that order. Teardown is awaited
on success and failure. Transport is bounded to one provider copy, without retaining private
copies of every provider in several worker heaps. Validation caches remain local to each
synchronous provider phase. Mirror reads wait for teardown before allocating canonical
fragments; public preparation retains its serialization-before-await boundary.
The generated-data validator separately runs at most three worker tasks concurrently.
No scheduling policy lowers admission limits or bypasses consumer validation. First-read,
preparation and complete-publication peaks need separate measurements.
Process peak RSS also depends on allocation and GC timing. Compilation retains its separate
four-worker pool default. Accepted-snapshot recovery selects two validation workers and waits
for their validation and teardown before allocating canonical data fragments. The recovered
graph remains exclusively owned during this wait, so canonical serialization can safely follow
validation. This prevents canonical fragments from overlapping worker graph copies and caches,
at the cost of less CPU overlap. Public preparation of caller-owned input retains its
serialization-before-await boundary. These are scheduling policies, not
data-admission limits; endpoint memory alone cannot establish a process peak reduction.
Collection recovers accepted state before invoking its lazy shard loader, so fresh shard graphs
do not overlap mirror decoding. Recovery returns graph data and source metadata rather than
retaining the old canonical chunks through shard loading. Collection then completes fallback,
safety checks and summary generation in an input phase. Only composed graphs, retained providers'
replay inputs and a source-only inference baseline cross into new candidate preparation. It keeps prior
rules, mapping sources, captured pricing source records and catalog source records, preserving
their lookup priority without retaining replaced price books or old serialized publication bytes.
Replaced accepted graphs can therefore be released before new canonical fragments overlap worker
copies. Public preparation and replay's prepared-candidate reuse boundary remain unchanged.
Offline replay sends each compilation worker a SHA-256 fingerprint of the accepted provider
partition. The worker fingerprints its complete assembled result, including source evidence and
metadata, using bounded canonical chunks. An equal partition returns only that fingerprint,
avoiding a second complete object graph across the worker boundary. The parent checks the
returned fingerprint against the submitted task before reusing the accepted partition.
For changed partitions, replay compares each returned book and provider metadata with accepted
values at worker receipt. Deeply equal values reuse the accepted objects; changed books retain their new
values and pass the existing adoption and publication checks. Equality includes evidence and
metadata, not only rates or stable IDs, and does not create canonical comparison strings.
When the entire reassembled pricing graph equals a locally prepared immutable candidate,
replay reuses its pricing envelope and canonical bytes instead of validating and serializing
them again. Unregistered caller objects cannot use this shortcut. Source revision checks,
provider assembly and adoption checks still run, and inference mappings are rebuilt independently.
Changed graphs still require validation and a new canonical source while the caller retains
the prior candidate; workers also still copy genuinely new compilation results.

JSON text is scanned for strict syntax and duplicate decoded member names before native
`JSON.parse` constructs the graph; UTF-8, I-JSON string/number checks and canonical-byte checks
remain at their existing boundaries. This avoids a second JavaScript-parser traversal that
constructs objects while preserving rejected-input behavior.
Resource limits use ordinary JSON byte length because
member ordering changes byte order, not UTF-8 byte count. Canonical
serialization remains authoritative for hashes and published bytes. Catalog and
provider byte budgets count complete books and their separators independently,
without allocating a second complete serialized catalog just to measure it.
Precompaction admission counts the same projected records one book at a time. It validates
I-JSON and counts ordinary JSON bytes, including cross-book array separators, without sorting
records or allocating a provider-sized projection, canonical string or UTF-8 buffer. The byte
and observation/count budgets keep their existing meanings; this is an allocation and work
reduction, not a capacity calibration. One unusually large book can still require a large
temporary projection. Asset packs encode and compress at most four assets concurrently per
profile, avoiding UTF-8 buffers for all queued assets; both profiles may run concurrently.
Projection inputs carry the prepared canonical source fragments directly into export packing.
The canonical pricing asset is encoded and compressed incrementally with stream backpressure,
without flattening the complete UTF-16 source or allocating its complete UTF-8 buffer. Source
limits and hashes count the emitted bytes, and gzip receives no intermediate flushes, preserving
the existing manifest and compressed bytes. Other string assets keep their existing bounded
concurrency path. Canonical snapshot writes encode the same prepared fragments incrementally
into a temporary file, then atomically rename it before the accepted-pair pointer advances.
Existing snapshot files are compared byte-for-byte through a bounded read buffer, including
an end-of-file check, so equal files keep their identity and modification time. Failed writes
remove their partial temporary file and leave the accepted destination intact. Recovery reads
and fatally decodes the pricing snapshot in a separate asynchronous scope that returns only
text. Both the initial file size and the actual bytes read enforce the encoded-input limit.
The complete input byte buffer becomes collectible before the unchanged syntax, duplicate-key
and I-JSON checks build the graph. The header-schema continuation similarly returns only its
owned header before book validation resumes, so the raw parse tree does not retain a second
book array while checked books replace their predecessors. Exact canonical comparison
rereads the same open file descriptor against encoded fragments with a 64 KiB read buffer.
Positional reads start from byte zero, preserve the handle's cursor and keep comparison bound
to the original file if its pathname is atomically replaced. The descriptor closes on success
or failure before mirror restoration. This exchanges a second sequential snapshot read for
ending complete input-buffer ownership before the graph and worker copies are built. It still
allocates the full buffer during UTF-8 decoding and requires complete text for JSON parsing;
collection timing and later allocations affect process peak RSS. It does not allocate another
full canonical string or UTF-8 buffer for the comparison.
The complete source string remains available for callers that explicitly need it.
The complete catalog budget is 384 MiB, including conservative retained-state metadata and scoped
commercial selection evidence. Explicit relationship predicates increase the retained evidence size;
provider, applicability and precompaction limits remain independent.
It leaves 32 MiB below the pricing mirror's 416 MiB decoded-input limit for the published envelope.
The provider budgets apply to each partition. A rejected catalog reports its measured byte
count and the limit.

Stable resource IDs are SHA-256 hashes of domain-separated canonical identity:

- book: provider ID and reviewed `book_key`;
- offer: book ID and reviewed `offer_key`;
- term: offer ID, term kind, and reviewed `term_key`.

Amounts, validity, applicability, observations, display names, and array
positions are excluded. Keys are unique within their owner and may not be
derived from those changing fields.

Compaction groups equal semantic values and unions their applicability while
retaining all observations. Canonical output must be maximally compact for the
declared grouping keys. When the union itself exceeds one applicability's clause
or byte budget, assembly deterministically shards the equal-value group into
bounded variants and merges any remaining pair that fits, including shards from
different halves. Repeated canonical clauses count once toward the selector limit;
their distinct source observations remain attributable. Assembly does not
downgrade otherwise normalized rates or states merely because their selector
domain is large. Two shards with the same grouping key are valid only when
combining them would exceed an applicability bound. Unequal overlapping normalized values are not allowed;
only the connected affected component falls back to raw, while disjoint
variants in the same logical term remain normalized. Equivalent source
grouping therefore does not cause ID churn or duplicate UI rows.

For rate compaction, equality includes the charge signal, aggregation, scale, calculation methods,
and selector mappings, excluding their audit observations. Equal amounts do not justify dropping
different contracts or extending a binding into an unbound region. Matching contracts still merge
their evidence; distinct contracts retain their original applicability. Variants of one logical
term are alternative assertions about the same charge, never additional charges to sum. A cost
consumer must resolve the applicable contract and reject inconsistent available calculations before
adding that term once. The rate-only website may compact equivalent display rows independently.

Source extraction establishes applicability from each quote's owned table, field or contract.
Shared assembly validates those facts without completing missing dimensions from peer quotes.
An alternative price cannot establish a base scope, including promotion eligibility. Explicit
eligibility remains independent of amount and validity; a dated ordinary price does not require
`promotion=false` just because a promotional quote exists for another date. Equal prices may
compact equivalent variants without widening or erasing their independently established scope.
Unknown applicability remains missing, and overlapping unequal quotes fall back to raw evidence.

Anthropic speed is established by its ordinary or Fast source matrix before assembly. A missing
speed cannot be filled from another variant, and Batch does not acquire an inapplicable speed
selector from a synchronous quote.

Context bounds belong to the source's own table, column, or conditional tariff rule. Shared assembly
never complements a missing upper or lower bound from another quote. Explicitly bounded source
bands remain disjoint; unqualified unequal quotes that overlap remain conflicting raw evidence.
Anthropic's native global-routing contract likewise owns its base geography; a US quote cannot
create a global selector on another unqualified rate.
Shared assembly also never supplies Standard processing from a Batch, Priority or other tier quote.
Processing scope belongs to the source's own header, price field or contract. Batch is a distinct
execution mechanism; its existence cannot restrict an otherwise unqualified synchronous price.
Bedrock's native on-demand token SKU owns its latency class; an optimized quote cannot supply
Standard speed to an unqualified Marketplace, card or differently scoped quote.

The pure applicability interpreter lives in `pricing-applicability.ts`. Website
projection and portable price lookup use that same implementation, including
partial OR clauses, interval selectors and exact decimal bounds. The lookup runtime
does not depend on presentation, formatting, website or component modules.

Presentation renders the labels supplied by the canonical vocabulary and its
reviewed projection. A particular selector key or value cannot create a default,
recommendation or a more restrictive meaning in a component. Specialized source
labels remain possible through the shared vocabulary contract.

Offer partitioning follows the same best-effort rule. Moving one selector value
into a dedicated offer may remove that value from applicability, but sibling
values that still distinguish unequal prices remain on the retained offer.
Topology therefore cannot erase a reviewed price dimension and manufacture a
conflict that was not present in the source facts.

### Reviewed per-fact precedence

Conflict resolution is fact-local. A checked-in parser may attach a named
`resolution_policy` to an exact rate fact when a full audit establishes that one
first-party surface controls an unmarked weaker surface. Assembly applies that
policy only inside the same logical rate term and only when the reviewed fact
contains the complete applicability of the weaker fact and has exactly the same
published validity. All reviewed candidates must agree on both value and policy.

A narrower fact never erases a broader claim, one reviewed fact never overrides
another reviewed fact, and incomparable validity or applicability still
produces the ordinary `conflicting_values` fallback. A safely shadowed value
remains in the canonical audit trail as an informational `superseded_value` raw
variant with the policy name; it is excluded from commercial equality and
completeness. This makes the decision repeatable during refresh without hiding
its losing evidence.

Applicability differences must be modeled before precedence. Parallel billing
currencies, regions, routes, tiers, and other selectors are alternatives rather
than conflicting values; for example, a source that publishes both USD and EUR
rates carries `billing_currency` on each fact instead of treating denomination
as an implicit selector.

Source-kind precedence is deliberately narrower than rate precedence. For the
same exact model, a numeric usage fact suppresses a lower-ranked source's bare
`not_published` state. The reviewed order is billing catalog or scoped meter
inventory, price book, model catalog, then commercial terms. It never chooses
between unequal numeric amounts, turns absence into free, or overrides
`not_applicable`; those cases still fail closed.

These policies are code and review data, not a learned score. A full audit
rechecks their source semantics and may revise or remove them. Ordinary catalog
refresh reuses the checked-in rules, dynamically parses the current values, and
rejects changed source shapes, tied winners, or newly incomparable facts.

The commercial projection removes observations, names, source refs, snapshot
freshness, and informational raw facts. It retains every field that can change
selection, amount, units, allowances, offer relationships, charge bindings, or
model disposition.
Unsupported commercial raw values contribute their bounded raw facts, so an
unsupported price change is still a commercial diff.

## Performance trade-offs

The current implementation bounds temporary schema clones to one book, limits worker copies,
shares unchanged immutable replay results, scopes phase-local caches and streams canonical
output encoding/comparison. It intentionally retains complete JSON text for native parsing,
the complete checked graph and canonical fragments. A changed publication can overlap its
previous graph while an owner still needs it. These are current implementation limits, not
evidence of an uncollected graph or an additional complete canonical-string copy.

Evaluate alternative implementations on the same source and input, with repeated measurements
of first-read peak, complete-publication peak, cold recovery, CPU and elapsed time. Prefer the
simpler implementation when additional machinery has no useful complete-workload benefit;
record local latency or memory regressions as well as gains. Current limits do not establish
that further optimization is impossible. Canonical fingerprints and exact recovery rereads spend
CPU and I/O to reduce simultaneous copies; changed-input paths need their own cost controls.
Structural, semantic, provenance, ownership, error and canonical-byte contracts remain required.
Resource admission budgets do not establish peak process capacity. Network/source acquisition
and browser interaction require separate workloads from offline replay and publication.

## Presentation

### Representative table cells

The table derives input, cache, and output cells only from canonical price
books. It binds the model UID, gathers matching model-scoped books, and
considers model offers that can still apply. Provider-service offers never
compete for the representative model-token cells.

An **exact (offer-wide invariant)** numeric cell (`projectPricingTableCell`) requires:

- exactly one applicable model offer;
- exactly one possibly applicable, validity-free `numeric` state after binding
  the model and any categorical value required by every offer-state clause;
- no possibly applicable raw `base_price` fact;
- exactly one logical term for the first present meter in the slot's reviewed
  meter precedence;
- validity-free variants that agree on one exact price or provider-credit rate and whose combined
  applicability covers the complete numeric-state scope;
- a non-empty canonical unit expression.

Unresolved selectors do not by themselves make a price variable. The table may
project one context-qualified exact rate when every possible context in the numeric
offer state is covered by that exact denomination, amount, and unit. Conditions
remain in canonical pricing and model details; only the representative cell is
collapsed. Partial coverage, unequal values, or a selector that changes the
first applicable meter remains detail-only for exact cells.

If a higher-priority meter is present but ineligible, the slot fails closed
rather than silently switching commercial meaning. Lower-priority meters remain
detail-only. The projection never adds terms, compares currencies, converts
provider credits, or chooses a minimum/maximum.

When strict offer-wide invariance does not yield all applicable table columns, the
overview table evaluates a **reference price** (`projectPricingTableSummary`) through
the same shared slot-projection core (`evaluateOfferTableProjection`) without
altering canonical price books or strict public lookup:

1. **Integrity and validity guard**. Keep overlapping raw `base_price` variants and
   non-numeric states (`Free`, `Quote`, `Unpublished`) blocking the projection. Evaluate
   dated rates at the provider snapshot's `observed_at`. Exclude proven expired or
   upcoming variants before selecting conditions, retaining their terms for raw
   coverage checks. Unresolved boundaries still block the affected price. Label
   time-limited comparisons with the observation instant and a published end when
   all applicable rates share it. Open-ended rates already in force remain eligible.
   Account selection continues to require a stable, open-ended plan.
2. **Provider-scoped defaults**: narrows only provider-scoped dimensions backed by an
   explicit first-party omission contract. The [Z-Image API](https://www.alibabacloud.com/help/en/model-studio/z-image-api-reference)
   documents `prompt_extend=false` for DashScope `z-image-turbo`. Apply this only to that
   model when both settings are quoted. Collector-synthesized placeholder labels (such as
   `resolution=default`, `quality=default`, `style=default`) are never treated as
   provider defaults.
3. **Reference comparison scenario**: narrows remaining varying dimensions on a single
   jointly feasible commercial context using explicit ordinary-usage rules — online
   `request` (excluding `batch`, including provider-native `sync`/`usage`/`on-demand`
   non-batch modes), paid public usage (`paid_tier`, excluding free/contributor tiers;
   for multi-offer Free/Paid models, requires every competing offer to have complete,
   statically valid `account_plan` claims that resolve to one canonical plan for the
   entire model-bound offer, with exactly one ordinary paid offer across the set).
   Preserve unresolved plans when a claim or alternative still depends on a region or
   other choice. Further preferences include `standard` service tier and speed, short context (`1` token /
   `short`), global/unconstrained routing (no regional data-residency surcharge), `USD`
   currency, and ordinary active sessions. A preference must match a remaining rate clause
   and remove an alternative clause in this pass. Test the short context against a published token
   range, even when several ranges share the same price variant. Apply native aliases
   such as Vercel’s unpinned `default` region only for their reviewed owner.
4. **Additional comparisons**. Refine a valid projection with unresolved columns.
   When a raw base tariff blocks the ordinary projection, try the same named
   comparisons and recheck all raw scopes, states and dates. A condition shared by
   every numeric rate can still exclude a raw tariff. If global routing is blocked,
   allow a quoted US geographic or in-region Bedrock profile or DashScope International deployment
   with its own compatible cache mode. Do not reuse conditions from a discarded scenario.
   Unknown or overlapping raw scopes still block the price. A text comparison cannot
   substitute an unqualified image, video or audio charge for text input.
   Adopt a scenario when it resolves a column and retains existing numeric columns.
   Bind a condition on a single meter alongside flat siblings when needed for coverage.
   This includes a single bounded token range alongside a flat cache rate. Reuse the
   one-token test on the remaining clauses and preserve an existing context selection.
   Use actual compatible quotes and name the selections in the tooltip. These conventions
   do not establish API defaults, actual traffic shares or the cheapest combination.
   - For remaining regional differences use stable comparison markets. Prefer US East
     for Bedrock (`us-east-1`, `us-east-2`, then `us-west-2`), Azure (`Global`, `eastus`,
     `eastus2`, `westus2`, then `northcentralus`) and xAI (`us-east-1`). Use Kimi International and
     DashScope Singapore, US (Virginia), then China (Beijing). Skip markets that would
     drop a remaining rate term. For Bedrock prefer `bedrock-runtime` and in-region
     execution where routing remains open after global preferences.
   - On Vercel use a sole named route or a route matching the exact namespace
     of the published model ID. Leave competing third-party routes unresolved.
     A route comparison makes no claim about actual gateway routing.
   - Use peak hours as a consistent comparison period regardless of surcharge
     direction. Match OCR, text processing and speech-to-speech to the corresponding
     operation or modality. Prefer implicit over explicit DashScope cache reads and
     ordinary non-thinking mode where quoted.
   - For DashScope world sessions with separately billed creation or injection, compare
     the world-experience duration alone at 720P when offered. Label the operation explicitly.
   - Compare standard-quality, text-origin media when available. Prefer 1K images
     and 720p video without audio or source video. Use quoted nearby video sizes
     (768p, then 1080p) when necessary. Vercel's unqualified media quotes carry
     an explicit `Unspecified` label, with no inferred physical size or API behavior.
5. **Shared-context per-slot evaluation**: evaluates `Input`, `Cache`, and `Output`
   independently on that single shared context. Exact offer-wide rates remain plain;
   reference-narrowed rates carry an explicit tooltip basis naming the applied
   conditions. A sibling slot that still varies or loses its comparable rate under
   the additional conditions stays `Varies`. Reserve `—` for absent meters.

Representative token rates are displayed per million tokens when bounded exact
arithmetic succeeds. Non-token rates prefer one source-native amount and reviewed
fixed-unit scale when every observation establishes that same display and it
reproduces the canonical price exactly. When observations use different source
scales or describe a derived result, presentation chooses the first reviewed
scale that yields an exact finite decimal. Internal canonical rationals are
never exposed as UI fractions. The final fallback is a visibly truncated
decimal whose accessible copy says `approximately`; it is not used for
comparison or calculation. Display arithmetic never uses binary floating
point. USD uses `$` in visible copy and retains `USD` in accessible copy.

The reference comparison checks the snapshot date on both rates and raw base-price
evidence, including raw variants attached to a rate. A definitely expired or upcoming
conflict cannot suppress a current price. Uncertain dates still block the comparison.

When no representative number exists, one dotted-underlined text status spans
all three price columns and exposes its explanation through the shared tooltip:

- an offer count when several model offers exist;
- `Est.` with the published amount and unit for a sole, explicitly classified media
  estimate or a transcription estimate alongside the two unclassified native token directions.
  Retain the source's starting-price marker and name any quoted configuration
  in the tooltip. It supplies neither an exact lookup result nor a calculable rate;
- `After credits` for a dated, explicitly credit-adjusted pair of text quotes under one
  reference scope. Treat this as an estimate during pricing review and exclude it from arithmetic;
- `USD ref.` for a complete delegated text and image quote alongside overlapping DBU
  prices. The unresolved settlement basis keeps the amounts out of exact price columns;
- `Varies` for one context-dependent model offer;
- `Free`, `Quote`, `Unpublished`, or `Incomplete` for one non-numeric model offer;
- a base-rate count for one exact offer that cannot fit the three summary columns. Exact
  provider-credit rates and transcription duration are projected directly; a count remains for
  genuinely composite pricing such as simultaneous realtime message and session-duration charges;
- `Capacity` when a linked running-resource rate exists without a model inference offer;
- `Service charges` when an applicable separate service offer is linked to the model and
  there is no model inference or hosting offer to summarize;
- `Related offers` for other applicable resources without model inference or hosting prices;
- `No offer`: an exact `not_applicable` disposition establishes that no public
  hosted pricing offer applies;
- `Unknown`: no reliable public book or disposition exists.

This is a model-level summary, not an input-price badge or an action request.
When at least one
representative number exists, unavailable sibling cells use an em dash.
`not_published` and `custom_quote` remain distinct from unknown.

### Model details

For a converged provider, the order is:

1. Capacity charges linked to the model, when present;
2. Pricing offer, when more than one model invocation mechanism exists;
3. the selected mechanism's Price scope, Usage conditions and rates;
4. one collapsed group for related service charges, automatic charges, included features, and
   standalone services; and
5. each expanded offer's price-changing options and plain-language pricing notes.

The first mechanism in presentation order is the initial browsing focus, not a provider default.
Alternative mechanisms use radio controls; a sole mechanism is explicitly named as the Pricing offer in
its Price scope. The label is **Pricing offer**, not a mode: offer titles such as `Public rates`,
`On-demand inference` or `paid tier` name a published price list, while **Request mode** remains
the canonical execution choice (Request, Batch, Realtime).
The website projection emits offers in the presentation order above and retains exact mechanism
references so changing Pricing offer also filters its related costs.

The model-rate block never merges meters. Related services are closed by default and use the
relationship as a group heading. Each service opens the shared offer controls and rate grid. Its summary shows the relevant conditions or a resolved price.
Expanding that group shows each offer without merging its meters. These are prices, not request
controls: Kmodels does not configure a request, accept quantities, or calculate a total. Public
running-capacity rates appear in their own block when exact model compatibility is established;
account plans and prepaid commitments do not appear in model details.

Each offer owns its pricing-context controls; a related offer never consumes or resets another
offer's context. Controls include only dimensions needed to resolve unequal or partially covered
rates; single-value dimensions resolve internally because they are not user decisions. Exact rate or
allowance rows appear only when the current partial context proves that they apply. Every
categorical pricing-context dimension uses the same select. Alternatives
whose applicability is still unresolved remain hidden, and the rate section prompts for exactly
those missing dimensions. Resolved rows do not repeat the chosen context. A single offer state stays
in the offer summary, while offers with several possible states show the resolved state after
context selection. The UI does not multiply usage, apply allowances, estimate a request, or
calculate a total. Model and service rate rows show published minimum billable quantities.
Cost-driver metadata remains available in canonical pricing and exports. An unbound rate remains
visible. Contribution bindings are read-only commercial facts. Generic
usage-based billing is omitted from the model UI because the meter, unit, and rate already
communicate it. Raw provider facts appear as plain-language Pricing notes rather than source or
normalization exceptions; internal reason and impact labels remain out of UI copy. Possibly
applicable raw base pricing marks the offer incomplete while normalized
rows remain available after resolution. Exact offer relations determine mechanism-scoped inclusion
and offer labels without altering list-price selection. Raw allowance facts similarly make only the
allowance summary incomplete.

Numeric selectors preserve their canonical domain. Dimensions containing only
inclusive singleton ranges become discrete choices. When the distinct range
predicates form a contiguous domain, including a finite published domain,
the detail projection emits ordered range choices instead
of asking for an arbitrary representative number. Token counts and cache TTLs
are partitioned over whole numbers; other numeric dimensions are partitioned
over continuous decimals. Range-choice labels preserve the exact mathematical
operators (`<`, `≤`, `>`, and `≥`) rather than paraphrasing their boundary
semantics. A selected range retains its exact bounds. The
applicability evaluator resolves a predicate only when that full selected range
is contained in or disjoint from it, while a partial overlap stays unresolved.
Overlapping integer predicates (including bands from different regions) are split
at every lower bound and immediately after every upper bound. Each resulting
choice is contained in or disjoint from every original predicate; shared inclusive
endpoints remain separate singleton choices. Gaps and overlapping continuous
decimal ranges remain exact-value inputs and reject out-of-range values. The UI
never widens an exact price condition into a neighboring interval.

The compact detail and shared-offer payloads contain display-ready values, selectors, charge drivers,
and invocation billing context, not audit observations.
Source-native display strings are derived while the
validated observations are available and then emitted without their locators,
raw fields, or evidence arrays. Equal observations remain one row rather than
being expanded back into the source's flattened layout.

Provider services use the same context controls and current/upcoming timeline as model offers.
Model-associated and independent services occupy one `Other charges & services` disclosure and
use one offer-card renderer. Independent scope is retained as context rather than a separate
resource/offer browsing hierarchy. Exact IDs prevent an already linked offer from appearing twice.
Context selection resolves the applicable published rates without configuring a request or
calculating a total. Upcoming prices remain available before their effective time with an explicit
future label and timestamp. Dates on individual terms participate even when the pricing state is
unchanged.
Provider-owned meters
and credits use reviewed vocabulary labels or native codes in visible copy;
their namespace-qualified syntax remains audit-only. The provider inspector
loads resource metadata on demand and at most 12 visible independent offer bodies per page. A
service search may load further metadata without hydrating every offer. Context controls resolve
conditional offer states, while exact validity is shown on the shared timeline. Simple applicability
remains exact display copy; large DNF
is factored into a deterministic summary no longer than 180 characters while
the structured scope remains exact. Books whose offers contain only raw terms,
`not_published` states, and no normalized relations
are displayed separately as unresolved official rows. The inspector links once
to the canonical audit and keeps at most 20 display-safe unnormalized facts per
offer while reporting the complete count.

Provider-owned categorical values keep their exact canonical keys even when
those keys are wire-protocol identifiers rather than suitable UI copy. A
provider may define reviewed labels for its categorical vocabulary once at the
provider boundary. Canonical assembly attaches those labels to matching
provider atoms across every model and offer, including local pricing replay.
The website uses the same provider registry as a build-time fallback and
requires any label carried by the canonical vocabulary to agree with it, then
resolves labels by provider, dimension, and exact value. Values without a
reviewed label continue through the shared conservative formatter. Components
never contain provider- or value-specific label branches.

When a categorical value carries a recurring daily or weekly schedule, the compact payload
preserves the structured rule beside that selector value. Model details show a quiet UTC rule list
directly below the selector and highlight the chosen row; provider services use the same control.
Neither surface chooses Peak/Off-peak automatically from the viewer's clock. This remains
independent from resolution of a one-time exact rate-plan validity boundary.

Configured labels may outlive a volatile vocabulary value and remain dormant
until that value reappears. Generated-data tests require every projected label
to agree with its matching configuration and reject duplicate labels inside a
selector so distinct canonical choices remain distinguishable.

The shared projection decodes plan, capacity, enrollment, allowance, and settlement fields.
Running inference capacity uses the existing `capacity` resource and billing mode; the website
shows those offers separately from per-request mechanisms. Other broad commercial fields remain
subject to the admission boundary above.
When several capacity books have the same offer identity and charge signal, and each has one fixed
`capacity` selector value, the website presents their choices under one capacity heading. This is a
selection among exact resource books, not a merged rate or an allocation of instance-time to
requests. The model's exact book links determine the available choices; no choice is implied by
list order. The selected resource retains its own Region and other price selectors.

## Validation and bounded work

Admission has three ownership layers:

1. adapters decide whether facts are public, map exact commercial containers,
   perform reviewed calculations, and choose normalized versus raw;
2. serialized conformance validates only facts observable from the closed
   candidate, bound catalog, vocabulary, and constants;
3. publication composes provider transitions and validates the complete final
   pair.

Origin-sensitive parser decisions are never claimed as serialized checks.
Conversely, adapters cannot bypass closed-shape, canonicalization, ownership,
reference, conflict, or resource-limit validation.

Limits cover encoded input before decoding, semantic strings, raw facts,
numbers, unit factors and powers, selector shape/work, pre-compaction assembly,
resource counts, provider bytes, and whole-catalog bytes. Exact values live in
`pricingLimits`; changing them is an implementation calibration change backed
by fixtures, not a new semantic feature.

Fact-local unsupported structure or fact-local limit overflow becomes raw with
one canonical reason. Provider/container limits, invalid references, privacy
violations, noncanonical bytes, and output-envelope limits reject the provider
candidate.

## Provider-atomic publication

Collection parses every pricing source referenced by a fresh partition in the
same transaction. A fresh partition cannot cite retained or skipped source
bytes.

For each provider:

- a valid fresh partition advances with its matching catalog slice;
- a failed pricing refresh, including an adopted-topology mismatch, retains the
  previously accepted pricing partition, preserves its verification time, and
  records the current attempt and reviewed failure category plus its sanitized diagnostic reason in
  the refresh summary; an independently
  valid fresh catalog slice may still advance
  when the retained pricing partition remains compatible with it. If the fresh slice removes a
  provider, model, or source referenced by retained pricing, publication also retains that
  provider's accepted catalog slice, including its source records. Coverage is stale with the
  current attempt time, the previous successful sync time, and the exact unresolved reference;
  the refresh report preserves the rejected candidate delta and original pricing failure.
  Unreferenced catalog removals and other providers continue to advance;
- a validated fresh-empty transition removes pricing while keeping the
  provider;
- intentional provider removal removes both sides;
- a reviewed safety-bound withdrawal removes pricing without requiring a
  source fetch, but cannot preserve an implicated unsafe catalog slice.

Safety findings override ordinary availability retention. Known-unsafe bytes
are never republished merely because a refresh failed.

After provider transitions, publication checks whole-catalog topology, identity,
I-JSON, and size once, while a bounded worker pool validates the provider
partitions. Regular preparation overlaps canonical serialization with those independent
checks; accepted-snapshot recovery waits for worker teardown before serialization to reduce
peak overlap. Mirror reads overlap one provider worker with in-process validation, then end
worker/cache lifetimes before canonical serialization.
The resulting exact pair candidate is deeply immutable, so commit does
not repeat validation before staging snapshots and atomically advancing one
pair manifest. Mirrors are repairable from that pointer after interruption.
Consumers therefore observe one accepted old pair or one accepted new pair,
never a mixed pair.

The public pair identity continues hashing the exact public catalog, pricing and optional inference
assets. Private snapshots store the complete catalog and internal pricing envelope independently
of those projections. When internal and public cores differ, private accepted manifest v2 also
commits the full internal `core_data_sha256`; recovery checks it before repairing projections or
mirrors. The commitment includes evidenced withdrawals, even when the inspector has no statement
to display. It rejects coordinated changes to hidden details and their internal envelope.
Existing v1 snapshots and compressed mirrors without scoped details retain their format and
bytes. New divergent cores cannot use v1. Before staging any files,
commit rejects reuse of the current public pair ID with a different full core, protecting the
current snapshot directory before the atomic pointer advances. Valid model-detail updates must
advance the provider/catalog commitment normally. Recovery compares private pricing bytes with
their own canonical chunks, and public export bytes with the public asset hashes. The compressed
durable pricing mirror contains the internal envelope; it can reuse public pack compression only
when both envelopes are identical.

## Maintenance

Changes to pricing semantics must update:

- the closed schemas and canonicalization helpers;
- validation and commercial projection;
- representative and detail projections;
- adapter fixtures covering at least two real uses for a shared abstraction;
- accepted-pair transition tests when publication behavior changes;
- this document and affected provider guides.

Required behavior tests cover:

- semantic equality under source reordering and compaction;
- conflict, reviewed precedence, losing-evidence audit, and raw-fallback containment;
- partial applicability evaluation;
- exact unit/rational conversion boundaries;
- model outcomes and conservative table cells;
- audit-free initial and lazy UI assets;
- provider failure, retention, empty, removal, withdrawal, and crash recovery;
- exact catalog/pricing envelope binding.

The canonical asset may be substantially larger than a UI payload because it
retains audit evidence. That is intentional. Browser transfer budgets apply to
the compact `/ui/` projections, never to the decoded `data/pricing.json.gz` envelope.
