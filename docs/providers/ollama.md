# Ollama

## Offer boundary

[Shared ownership rules](../commercial-topology.md#offers-and-dimensions) govern this provider.

Keep one evidenced public Cloud usage relationship per priced Cloud model. Library/local identities do not inherit it. Model-specific token, media and context facts qualify rates; local execution, subscriptions and account allowances remain outside the public rate book. Unpriced Cloud identities remain unknown.

The source authorities and evidence limits below remain authoritative. Adapter keys such as
`sync`, `batch`, `usage`, and operation/model-specific labels describe extraction contexts;
`source_contexts` binds them to the published relationship and its conditions. They are not
additional user-selectable agreements. Migration preserves monetary facts, conditional accounting,
source revisions and independently charged subjects.

## Product boundary

Ollama has two distinct catalog channels: a curated Library for models runnable by an operator and
Ollama Cloud for provider-hosted inference. Both belong in the model catalog. Only public Ollama
Cloud invocation rates belong in the price book.

The [local channel](https://ollama.com/pricing) has no Ollama-billed inference rate. A Library
card must have a matching title, a positive tag count, recognized capability badges and no Cloud
badge to establish local execution. Conflicting duplicates and incomplete cards cannot establish
this disposition. Publish `not_applicable` only when the merged identity remains Library-only.
An exact Cloud inventory match overrides the local disposition even without a Cloud price.
The two sources form one pricing replay contract. Advance the Cloud extractor revision when
its required inputs change so a Cloud-only capture retains its accepted partition until refresh.
The operator's hardware, electricity, hosting,
and deployment costs are neither Ollama public prices nor reconstructable from an upstream request,
so the collector does not publish a local-execution commercial book. Cloud subscriptions, plan
allowances, ordinal usage levels, seats, extra-usage balances, credits, taxes, invoices, and
enterprise terms are account commercial facts outside the AI Gateway request-cost boundary. They
are discarded rather than preserved as raw or unknown pricing.

Training, stored artifacts, and general account services are likewise outside scope. A provider
service such as Web Search can enter later only if Ollama publishes both a first-party public rate
and an exact request/result trigger. The existence of an API alone does not create a price term.

## First-party source graph

Library and Cloud parsers return the explicit source envelope. Cloud usage contracts belong to the
source independently of model observations, so empty or filtered model results cannot discard
them from compilation input. The independent inventory bounds and exact Cloud identity joins
still apply. Replaying source facts does not turn a Library identity into a priced Cloud offer.

- The [Ollama Library](https://ollama.com/library) supplies curated family identities,
  descriptions, capability badges, and update dates. It is non-exhaustive and does not claim a
  public Ollama invocation price.
- Public [`GET /api/tags`](https://ollama.com/api/tags) and the
  [Cloud-filtered Library](https://ollama.com/search?c=cloud) are independent current Cloud inventory
  witnesses. The collector takes their exact-ID union, then requests each reviewed family page and
  `POST /api/show` for claim-local enrichment.
- A Cloud family page may publish an exact token rate card. It is the current first-party source for
  model rates. The collector extracts numeric input, cached-input, and output amounts, their
  denominator, and exact named variants such as `Base` and `Peak`; plan and credit prose is
  intentionally not transported into canonical pricing.
- The fixed [Cloud guide](https://docs.ollama.com/cloud) and independent
  [Cloud model lifecycle](https://docs.ollama.com/cloud/model-lifecycle.md) companion supply lifecycle facts.
  Current past-retirement tables use quoted `[accordion]` date labels; historical inline MDX
  tables remain readable. Only the owned Upcoming/Past retirement sections establish dates.
  Retirement applies to an exact Cloud route and does not
  retire a still-current Library identity.
- The fixed [native usage guide](https://docs.ollama.com/api/usage),
  [OpenAPI document](https://docs.ollama.com/openapi.yaml), and
  [OpenAI-compatibility guide](https://docs.ollama.com/api/openai-compatibility) establish supported
  routes and public usage behavior.
- Exact released source from Ollama `v0.40.16` establishes the wire contract that the prose and
  OpenAPI do not fully describe: native cached-token fields, terminal `include_usage` chunks, and
  Responses usage events. It also witnesses OpenAI-compatible usage conversion. The tag is
  deliberately pinned so a moving branch cannot silently change a calculation input; a provider
  review bumps it.

The native Cloud inventory is public; it contains exact IDs and modification metadata, not tariffs.
The account usage API reports delayed aggregate spend and tokens, not a public unit-price book or
per-request billing event. The hosted version endpoint currently returns `0.0.0`, so it does not
identify a deployed source release. The reviewed release comparison changes request truncation
and empty-list encoding, while the consumed usage-conversion blocks remain unchanged.
The first-party Anthropic compatibility guide describes token counts as approximations; it does
not establish exact billable Messages quantities. Its compatible-model prose cannot establish
that every Cloud ID supports that route. These sources therefore do not replace the existing
exact-ID, tariff, and accounting authorities.

The fixed [pricing page](https://ollama.com/pricing) supplies an independent model token-price table
and Off-Peak schedule. Only its owned `Model pricing` section, per-million-token claim, exact column
headers and linked model identities establish rates. Rows join current Cloud identities exactly;
a table row cannot admit a model or spread a family rate to a named size. Subscription sections
remain outside the price book. Agreeing family-page and central quotes share canonical rates;
conflicting quotes become local raw evidence while safe sibling meters survive. No source wins by
document order. Collection does not discover arbitrary commercial pages through `llms.txt`.

## Catalog and identity rules

A family page's exact Cloud API cURL example can establish a price association to a tagged ID
when its own Cloud-tag link agrees and the same ID appears in the current API list. The page must
also publish a valid token cost card. For example, the priced `mistral-large-3` page explicitly
invokes `mistral-large-3:675b`. Its page and central family prices then cover that documented route,
including unresolved cached-input cells. This does not create a general family-to-size rule:
missing, conflicting or unlisted API examples establish no tagged price association.
For an exact listed tag, its own Cloud tag page may supply the rate card when the
page title and its Cloud API request example both agree with that tag's identity.
Page discovery takes the union of Cloud search links and exact first-party model links in the
owned central tariff. Search omission therefore does not hide a still-listed, still-priced route.
The existing page count and byte bounds still apply.

- Library family IDs are accepted exactly as published. The collector does not enumerate arbitrary
  community namespaces or tags from a local daemon and does not invent size, quantization,
  `:cloud`, or `-cloud` identities.
- An owned card description that explicitly identifies its named model as a text-to-speech
  family or model establishes speech synthesis with text input and audio output. An audio-input
  badge or an incidental mention of speech software cannot establish that task. This covers the
  current Phonon card without a name-based task override or a Cloud price for local execution.
- Cloud list IDs, Cloud search families, normalized family-page tags, and Show detail identities are
  reconciled by exact ID. `remote_model` and `remote_host` are recognized transport fields but do not
  mint another catalog identity.
- Exact overlaps retain both `Ollama Library` and `Ollama Cloud` service-family evidence. A missing
  list, page, or Show detail cannot erase an identity supplied by another current witness.
- Show capabilities and model metadata enrich tasks, modalities, context limits, and update dates.
  A `/api/show` `thinking.values` list containing named levels establishes effort control; malformed
  thinking metadata is isolated as a contract signal without discarding the model.
  Unknown additive fields and enum values produce bounded diagnostics and suppress only the affected
  claim.
- A `decision` badge or Show capability establishes classification with structured output. A vision
  badge adds image input; a typed judgment does not imply generated text output. Cloud Decision
  models use the documented [System One endpoint](https://docs.ollama.com/api/systemone.md).
  Generate/Chat usage contracts do not establish System One accounting. Library cards may omit
  update dates. List/Show modification instants are compared in UTC and projected to the latest day;
  differently formatted or independently updated observations are not contradictory lifecycle claims.
  Unused additive list properties remain informational; malformed consumed fields stay actionable.
- Library cards describe a model with a paragraph inside the card's intro block; Cloud-filtered
  cards place the same paragraph directly under the card link, beside an inline `Updated` timestamp
  span. Card extraction accepts either position and reports a missing description only when both are
  empty. The `Updated` span label is relative ("1w"), so Cloud cards take lifecycle dates from
  List/Show modification instants rather than that label.
- A Cloud retirement is applied globally only when the exact identity is absent from the current
  Library. Current Library evidence keeps the shared catalog identity active.

## Direct inference ID association

For requests to `ollama.com`, the current [Cloud guide](https://docs.ollama.com/cloud) says to use
the identifier returned by `GET /api/tags`. Emit ID-to-price facts only for those exact public
Cloud list entries, resolving them to the existing model-scoped `cloud-inference` offer. Preserve
colons, sizes and version tags. The guide separately describes App/CLI names such as `gemma4:cloud`;
those are not implicit price aliases for the Cloud API. Library/search/page identities alone do
not prove the actual direct API ID. A family price cannot be spread to a size or version by name.

The current public sources illustrate this distinction: the API advertises `gemma4:31b`, while
the central tariff names `gemma4`. Without an explicit exact tariff or price-alias relation, that
tagged ID remains unknown even though the family has ordinary catalog pricing. `gpt-oss:20b`,
by contrast, has an exact API entry and exact named tariff. Absence of a tariff is not a free rate.
The same boundary applies to Clef: direct Cloud documentation and the family tariff name `clef`,
while the inventory lists `clef:27b`. Its tag page demonstrates local `clef:27b-cloud` calls and a
direct Python call using `clef`; neither establishes a price alias for `clef:27b`.

A fresh list that no longer contains an ID withdraws its mapping even if Library/search evidence
keeps the catalog row and ordinary prices. A documented Cloud retirement also withholds that route's
association independently of a still-active local Library identity. Optional Show, usage and
protocol companions are not prerequisites for independently established ID/rate evidence.

The lookup describes Ollama Cloud public invocation prices; its named offer does not price local
execution or account subscriptions. Conditional tariffs retain the canonical billing-period
selector and schedule. A lookup timestamp never substitutes for the actual billing period.
Source ambiguities and missing exact-ID prices remain explicit rather than triggering local
daemon discovery, account access or an invocation configuration workflow.

## Canonical price book

Every Cloud family page with a valid public rate card produces one model-scoped `cloud-inference`
offer. A simple card has up to three shared rate terms; for example, Kimi K3 publishes:

- input text: USD 3 per million tokens;
- cached input text: USD 0.30 per million tokens;
- output text: USD 15 per million tokens.

Named family-card periods come from visible button labels. Internal `data-rate` keys are UI state
and may have the opposite meaning: a key named `base` can display Peak, while `peak` displays
Off-Peak. Missing or ambiguous labels cannot establish a conditional numeric quote.
The central table's explicit Off-Peak rows and their paired standard rows establish `off_peak` and
`peak` variants. The owned schedule uses the shared weekly UTC rule: Peak is weekdays from 12:00
to 18:00, and Off-Peak is the remainder, including weekends. The reviewed sentence uses
`12:00–18:00 UTC`; the prior `12:00 and 18:00 UTC` wording expresses the same rule. The vocabulary
retains the observed sentence. Windows follow the shared inclusive
start/exclusive end convention. The caller resolves the period from its billing instant and supplies
that selector. SDK `evaluatedAt` controls snapshot and quote validity; it does not supply a server
billing timestamp or implicitly select a period. For unreviewed schedule wording, prices remain
manually selectable and the structured rule is withheld. Legacy `Base` labels
remain separate caller selections unless their meaning is established by the source.
Snapshots that recorded only internal rate keys do not establish the displayed period's
applicability. Their original quotes remain raw evidence until a fresh owned source establishes it;
current labels and schedules are never assigned to historical observations.

An unrecognized or missing component quote, including a table dash, remains raw unknown evidence
rather than zero. The central table separates Input from Cached input; its input rates retain the
uncached-input binding even when the cache amount itself is unavailable.

An exact model page can independently define input-only Cloud billing. Clef's Cloud limits say
that usage is billed per input token at the linked central price. With that owned claim, its
cache/output dashes indicate no separate charge: publish the input rate against total input tokens
and do not create cache/output prices or missing-price records. Missing, quoted, differently linked
or identity-mismatched claims cannot establish this exception. Decision models use System One;
Generate/Chat acquisition methods do not bind their input quantity. The owned System One OpenAPI
operation must explicitly admit the Cloud origin and reference its typed response schema before
`/usage/input_tokens` supplies the total input quantity. This includes image positions and repeated
shared context, as the response field defines. Missing Cloud admission or a malformed, duplicated
or non-integer field removes that acquisition method while preserving the independently published
input tariff. System One has no streaming acquisition method.

The Pro/Max access gate and extra-usage-credit settlement do not qualify list rates and are not price
dimensions. An ordinal Low/Medium/High usage class is an allowance-consumption label, not a currency
rate or proof that pricing is explicitly unpublished. Cloud models without admitted rates remain
`pricing_state: unknown` and do not create empty price books.

The canonical Ollama topology therefore contains only model books with public request rates. It has
no provider-resource books, subscription rates, local-execution offer, allowance terms, enrollment,
settlement, or commercial relations.

## Usage binding

Kmodels publishes calculation inputs, not a runtime request ledger. A consumer captures an Ollama
response or terminal stream event, resolves one of the published locators, and evaluates the closed
quantity method. The price book supplies the following alternatives.

Native Generate and Chat responses expose:

- `prompt_eval_count`: total input tokens processed;
- `prompt_eval_cached_count`: input tokens read from cache;
- `eval_count`: output tokens generated.

Native stream usage is documented on the final `done: true` chunk. When the pinned native types
document is absent, the linked HTTP 200 JSON response and NDJSON event schemas for each native
POST operation can establish their integer usage fields alongside the usage guide. A stream
schema must also expose a boolean `done`. The fallback does not override a present pinned
document. The Chat NDJSON schema omits `prompt_eval_cached_count` without forbidding it. In that
case, the linked Chat JSON schema establishes the integer field, the usage guide includes it in
terminal usage, and the pinned Chat writer corroborates it by decoding streamed Chat response
bytes and forwarding the optional field only when present. A conflicting schema or missing
corroboration leaves the locator unknown. This is a wire mapping, not a guarantee that every
terminal event includes a cache counter.

The same kinds of quantities are available through Ollama's OpenAI-compatible surfaces:

- Chat Completions and Completions non-stream responses use `usage.prompt_tokens`,
  `usage.prompt_tokens_details.cached_tokens`, and `usage.completion_tokens`.
- Their streams expose the same pointers in the terminal usage chunk only when the request sets
  `stream_options.include_usage`.
- Responses non-stream results use `usage.input_tokens`,
  `usage.input_tokens_details.cached_tokens`, and `usage.output_tokens`.
- A Responses stream exposes the corresponding fields under `response.usage` on the terminal
  `response.completed` event.

When the pinned Chat Completions and Completions converter document is absent, the Cloud POST
operations' linked HTTP 200 JSON schemas can establish their integer usage fields. This fallback
does not override a present converter with unreviewed field mappings. Streaming additionally
requires the operation's event-stream response, boolean `stream_options.include_usage` request
option, and the corresponding pinned writer's opt-in terminal usage chunk. If the middleware
document is absent, each linked Cloud operation must inherit the option that explicitly promises
a final usage chunk. The pinned `ChatCompletionChunk` or `CompletionChunk` and its usage converter
must also corroborate the field. A JSON response schema alone does not establish stream availability.

For Responses without the middleware document, the linked Cloud HTTP 200 schema and pinned
`ToResponse` converter establish the JSON usage fields. Streaming also requires the operation's
documented final `response.completed` event and the pinned converter's `Done` path that places
the same counters under `response.usage`. Neither fallback overrides a present middleware
document that no longer matches the reviewed contract.

For a card with separate input and cached-input prices, the input term binds to
`max(total_input_tokens - cached_input_tokens, 0)`, the cached-input term binds directly to cached
tokens, and output binds directly to output tokens. Each native, Chat Completions, Completions, and
Responses response/stream pairing is a separate alternative method, so fields from two protocols
cannot be mixed accidentally. A card without a cache rate may bind input directly to total input.

Pricing-input extraction is field-local. Drift in one cached field or one streaming terminal
contract removes only the affected locators. Known cache subtraction and surviving mappings
remain within their protocol and channel method; required unmapped signals remain caller inputs.
Rates, identities, and sibling inputs survive. Kmodels does not add a raw accounting pseudo-term or claim that a runtime event was
captured. Ollama's Responses implementation currently emits `reasoning_tokens: 0` with an upstream
TODO, so Kmodels does not expose it as a trustworthy thinking-token input.

## Resilience and refresh

- Model list, search, page, and Show results are parsed row by row. Malformed entries and newly
  observed fields are localized; recognized siblings survive.
- Page tags are used only for exact Cloud identity discovery. Unknown presentation labels do not
  reject the page or provider.
- Malformed rate fields suppress only that meter within that named variant. A valid input, cached,
  output, Base, or Peak sibling remains published.
- A mismatched page origin, path, model ID or title cannot supply prices or additional tag identities.
  Independently witnessed list/catalog identities survive.
- Missing usage and compatibility guides, OpenAPI or pinned source files affect only the usage
  locators they establish. Report the failed dependency and publish independently observed rates,
  including when a second witness recovers all locators. The central tariff and both lifecycle
  witnesses qualify commercial coverage and route eligibility. Missing any of these, or failing
  to parse the central tariff, retains the accepted commercial partition.
- Absence of a rate card means unknown price, not `not_published`. A previous verified rate is
  removed only when a fresh exhaustive source disproves it under the provider-atomic publication
  rules.
- Inventory witnesses run independently, while per-model page and Show requests use bounded
  concurrency. Refresh requires no LLM or authenticated local runtime.
- Downstream catalogs such as models.dev, LiteLLM, or OpenRouter can be comparison inputs but never
  authority for Ollama identity, lifecycle, or price.
