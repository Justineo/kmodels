# Mistral AI

Status: current

## Offer boundary

[Shared ownership rules](../commercial-topology.md#offers-and-dimensions) govern this provider.

Online and Batch share the public model usage relationship. Execution, actual service tier, context, media and operation qualify rates while preserving successful result-item accounting. Independently billed tools/services retain separate books and request-visible triggers. Do not create an enrollment for a separate price-table column or API route.

The source authorities and evidence limits below remain authoritative. Adapter keys such as
`sync`, `batch`, `usage`, and operation/model-specific labels describe extraction contexts;
`source_contexts` binds them to the published relationship and its conditions. They are not
additional user-selectable agreements. Migration preserves monetary facts, conditional accounting,
source revisions and independently charged subjects.

## Boundary

Mistral's partition is an AI Gateway rate book, not a model of every product Mistral sells. It
publishes direct model invocation rates and separately metered provider-hosted components whose
usage can be attributed to one request or result item.

The partition excludes classifier training and storage, Vibe plans, account billing, credits,
invoices, Enterprise API eligibility, regional uplifts without exact model availability, Data
Capture, Forge, Compute, private deployment, model weights, licenses, and partner settlement. These
are discarded as out of scope rather than preserved as raw or unknown pricing.

## Sources and identity

- The official [Models page](https://docs.mistral.ai/models) supplies the catalog through the
  serialized props of its model cards and retirement table. Extract the framed JSON statically.
  Require exact card path agreement. A reference to a repeated card needs a full observed row
  for that path. Apply the inventory bounds to unique definitions with API IDs, including retired
  definitions, before checking their other facets. Weights-only rows have an explicit empty
  `modelIds` list and do not count toward either bound. The first `modelIds` entry is canonical,
  with later entries establishing API aliases. These props supply
  lifecycle, modalities, features, context and fallback USD prices. Reviewed feature-to-route
  mappings follow the public API surfaces. Replacements resolve by exact slug to an independently
  observed callable model. The Markdown index now carries section headings without model links,
  and individual Markdown card paths can redirect to HTML. Historical Markdown and repository
  bundles retain their indexed-document count checks.
- Every indexed definition document must be present exactly once. A malformed definition is
  isolated and signaled without hiding recognized siblings. The first API name is canonical, later
  API names are aliases. An explicitly empty API-name list excludes a weights-only definition before
  hosted API facets are validated: its slug, modalities or price shape cannot create repair noise.
  A missing or malformed API-name list remains a contract failure. Hosted definitions still require
  exact path/slug agreement.
- The official [API pricing page](https://docs.mistral.ai/inference/pricing) is the preferred current amount
  source. The model cards remain the fallback amount source and own model identity, lifecycle,
  capabilities, and routes. For the exact overlapping claim, a price-page amount supersedes a
  conflicting model-card amount; the losing observation remains local conflict evidence.
- The current pricing page renders `Model`/`Input`/`Cached input`/`Output` HTML tables and a
  two-column table with an explicit Free row. Each model binds through the exact linked ID or
  unique active catalog title. A row whose serialized props explicitly list no API IDs at the
  exact model path is outside the hosted catalog, not an unrecognized service or a price for an
  older model version. Dollar-prefixed cells establish USD. A EUR amount in the table's
  serialized props binds through the same path, column direction, unit and USD amount. The rate
  label is used only when the props omit direction. A dash indicates only the absence of a
  displayed amount. Explicit page units remain scoped to
  their row: tokens, OCR pages, audio minutes, or speech characters. A table's `Prices …` section
  heading owns the unit of every cell that omits its own denominator, so a bare OCR amount under
  `Prices /1000 Pages` stays a per-page rate instead of inheriting the token default; a cell
  suffix always wins over the section heading.
  The manifest uses the canonical documentation URL directly. Model-card discovery follows only
  links from reviewed pricing rows, leaving site-wide navigation out of the crawl. Runtime
  scripts stay bounded to the reviewed documentation host and chunk path.
  A promotional cell's single `ins` amount is current; its paired `del` amount is the superseded
  regular price. Screen-reader labels do not become part of either amount. Malformed, duplicate,
  or otherwise unreadable sale markup is isolated to the affected cell and signaled.
  Header semantics remain part of the meter: a cached-input page cell cannot overwrite ordinary
  OCR pages. Cached non-token columns use the provider's `cache_read` meter with the published
  page, minute or character denominator, independently of quantity acquisition. An ambiguous
  identity cannot assign that quote to multiple models. These prices do not borrow token-cache
  counters or establish an uncached/total partition. A numeric zero remains a zero unit rate,
  without making the entire model free.
  The [current caching guide](https://docs.mistral.ai/studio/conversations/advanced/prompt-caching)
  defines cached prompt tokens, 64-token blocks and token subtraction. It supplies no corresponding
  cached-minute, cached-page or cached-character billing rule. Its token percentage and
  `cached_tokens` field therefore cannot determine those cells' eligibility or the billable
  ordinary-versus-cached partition.
  A row may mix units, as `Voxtral Small` does: per-minute audio input cells beside a `$0.4 /M
  Tokens` output cell. Each cell's own suffix owns its meter and quantity, so the output cell
  becomes an ordinary `output_text`/million-token rate instead of an unsupported price shape.
  A priced table outside that reviewed header shape is never read as a model rate. The current
  page also prices conversation minutes for its Voice Agents API in a separate `Model`/`Price`
  table; those published amounts are signaled as an unsupported price shape so the section is
  visible evidence instead of a silent omission. No reviewed meter exists for a conversation
  minute, so the amounts do not become price facts.
  The page's model tables
  alone do not establish current request-service rates or prove those rates were withdrawn.
  Current first-party tool guides establish the five independent request services even though the
  successor price page omits their tariffs. Those service books carry explicit unknown amounts and
  raw missing-policy evidence. Omission is neither withdrawal nor free usage. Historical service
  amounts are not carried forward as current prices, and these local unknowns do not prevent
  independently verified model prices from refreshing.
- Prompt-caching and Batch guides are claim-local catalog companions. The central price page and
  its optional OpenAPI, built-in-tool, currency and Priority companions form a separate pricing overlay. This
  lets catalog identity advance when pricing acquisition fails. The public documentation OpenAPI
  and individual Markdown guides supply the fixed companions. The docs redirect the reviewed
  guide paths to their Markdown views. Use the canonical hyphenated Code Interpreter and Image
  Generation guide paths. The current prompt-caching guide is under
  `/inference/conversations/advanced/prompt-caching.md`. The current Batch guide lives
  at `/inference/batch-processing.md`; the former `/studio/batch-processing.md` path returns 404, so
  the Markdown parser reads the relocated path while historical repository bundles keep resolving
  their `/studio/batch-processing/page.mdx` document. Priority carries numeric
  price policy and remains a non-claim-local companion. Historical prices can use verified
  conversion policy from the linked JavaScript. Current EUR rows use published amounts.
  An unverified amount has a scoped raw fallback. Accounting-only
  companions remain claim-local, so their failure withholds only the affected mappings.
- Optional authenticated `/v1/models` confirms only exact existing public base models or aliases.
  Private fine-tunes never create rows or enter durable data. Enable it with `MISTRAL_API_KEY`.
  The first-party model-list schema owns capability, context, alias and deprecation metadata,
  without public tariff fields. The public inventory and every indexed model card remain the
  global catalog authority when authentication fails. An HTTP 401 is an access failure, not an
  empty model inventory or evidence that a price is unpublished. The console's sign-in boundary
  likewise cannot establish the contents of an account-only price surface.

## Direct inference ID association

The catalog source emits exact API names and explicitly listed aliases as references to the
the public relationship with exact synchronous or Batch conditions. The inventory and model card must agree on the primary
API ID before either establishes an association. Retired and weights-only definitions do not
create current price associations. The central pricing overlay may update amounts but cannot
revive an alias withdrawn from fresh identity evidence, or invent an API ID from a model title
or URL slug. Authenticated private fine-tune identifiers remain unreviewed.

The mapping uses the shared canonical conditions for currency, actual served tier, and any
commercially relevant endpoint or operation. It does not add an invocation protocol selector.
Officially listed aliases share their model's offers without changing the catalog identity.
Missing currency, tier, or offer choice leaves candidates; known conditions excluding every
candidate produce no applicable price. Unknown regional prefixes are not stripped or translated.
Regional endpoint availability still requires independent evidence, as described below.

Current OCR, audio and character-denominated cached-input cells publish numeric rates under the
provider's `cache_read` meter, with their page, duration or character denominator and operation.
They do not use cached-token quantities. Where no cache/miss partition is documented, ordinary
media-input quantities remain caller-owned; output and independently established token mappings
survive. Model-specific free moderation is
independent of separately priced request services. Optional accounting documents are not
prerequisites for the direct ID association; discount evidence still owns derived Batch/cache
amounts.

## Model pricing

The official [documentation index](https://docs.mistral.ai/llms.txt) links the current inventory,
model cards, pricing page and accounting guides. The retired repository URL is retained only for
historical replay and provenance, not as a live dependency.

- Lifecycle is read directly from the official definitions: `GA` is active/stable,
  `PublicPreview` is active/preview, and `Deprecated` and `Retired` retain their meanings. Retired
  models publish `not_applicable` and no current hosted rate, regardless of downloadable weights.
- Legacy cards publish independent USD and EUR amounts. Current table EUR amounts are derived only
  from the official currency module's explicit conversion; no external exchange rate is inferred.
- Public cards may use paragraph titles without clipboard IDs. Bounded first-party model-card
  links can establish identity through one labeled API-ID copy button in the fetched model
  document. The button's visible text and copy payload must agree; the exact ID or alias must
  resolve to one non-retired repository model. Ambiguous or conflicting documents remain unbound.
  Without usable linked identity, the title must exactly equal one active repository model name.
  Documentation URL slugs never become API IDs, and linked pages never create new catalog models.
  Explicit card IDs and aliases retain their existing precedence.
- Synchronous and Batch invocation use disjoint execution conditions within one offer. Batch rates
  are derived at 50% only for models whose official feature definition supports batching. These
  predicates express selection; no synthetic `exclusive_with` relation is needed.
- Cache-read rates are derived at 10% of input only for supported Chat/FIM models without an
  explicit cached-input row. Exact `Cached input` rows in the repository model definition or the
  pricing page are direct cache rates, not additional ordinary input rates; an explicit page amount
  supersedes an older repository amount for the same claim. An explicit cache amount survives
  whether it appears before or after the ordinary input row; only a derived cache fallback is
  recalculated when the base input amount changes.
- OCR/Document AI retain per-page rates, transcription and audio chat retain per-second input,
  speech synthesis retains submitted-character pricing, and text/embedding models retain token
  rates. Public-page labels must map to an exact model identity and operation; ambiguous rows are
  withheld without affecting siblings.

Repository pricing reconciliation counts only successfully mapped rates as normalized. Unsupported
custom row shapes and unsupported denominators receive separate diagnostics while recognized
sibling rates survive. An unreadable published rate is `unknown`, not a claim that no price was
published. A valid empty price definition also remains unknown; an explicit `free` declaration can
establish free usage independently. An empty array cannot establish non-publication.

The Markdown model card's `Pricing:` field is optional. A card that omits it records the model as
`unknown` pricing and one `excluded` reconciliation item with reason
`repository_price_not_published`; absence is not source-contract drift, so it neither emits a
contract finding nor produces a `repository_price_shape_unsupported` diagnostic. Retired cards keep
their `not_applicable` state, and a present but unparseable `Pricing:` value still signals the card
path and reports unsupported row shapes.

The pricing page has Priority, currency and regional controls. Previously reviewed runtime bundles
define an EUR factor (`0.85`) and display precision (seven decimal places). The adapter statically
verifies each chunk's unique currency formatter's conditional multiplication and lexical precision
binding, without executing remote code. Repeated copies in distinct chunks are accepted only when
their complete factor and precision policies agree. Repeated document URLs, multiple formatters
within one chunk, or conflicting policies remain unresolved. The former repository currency module
remains supported for replay.
When a conversion policy is verified, the adapter derives exact EUR rates, including Batch, and
withholds a derived EUR amount that would require display rounding. Direct EUR amounts in the
table props or on legacy cards take precedence over conversion for the same rate. A missing
conversion policy is a gap only for USD tariffs without a matched EUR amount. An unavailable
conversion or unsupported
display precision preserves affected EUR tariffs as scoped raw observations, including conditional
Priority scope; independently known USD rates survive.

The [Priority guide](https://docs.mistral.ai/inference/priority-tier) supplies a current multiplier
of `1.75` on standard input, output and cache-read token rates. The adapter applies it after the
cache discount, only to current priced models and the positively observed Chat Completions endpoint.
It does not extend the rule to OCR pages, audio seconds, characters, embeddings, Batch or tool
fees. Standard and Priority remain variants of synchronous inference, selected by
`served_service_tier`; Batch remains a separate mechanism. Conditional Priority prices do not
establish account entitlement, model enrollment or availability.

The response guide maps actual fulfillment to `/usage/service_tier`, with `standard` and `priority`
values. Requested `auto` cannot select the final billed tariff. The response mapping is independent
from the multiplier: field drift removes its locator while preserving the known rates, leaving the
served tier to the caller. No terminal-stream mapping is inferred from a synchronous example.
Priority variants require the exact Chat endpoint and retain only completion quantity methods.
The tier locator is attached only within that endpoint's scope. A model's additional Conversations
support cannot broaden a Chat field contract; endpoint-independent Standard variants leave tier
acquisition to the caller rather than advertising that field for every API.
Missing owned price policies and served-tier contracts produce repairable source diagnostics.
An uninterpretable Priority price rule preserves a raw tariff scoped to that tier and the Chat
endpoint, rather than implying that the price was withdrawn.

The [regional guide](https://docs.mistral.ai/inference/regional-inference) owns the EU and US
processing geographies, the 1.1 multiplier, and the regional model-list endpoints. The two optional
authenticated inventories use `MISTRAL_API_KEY` and run before pricing. Their observations remain
separate from global catalog admission. Only an exact public primary ID establishes a regional
tuple. A regional alias alone cannot price its global target: `ministral-8b-latest`, for example,
can resolve to different dated models in EU and US. A malformed billing identity or one belonging
to another known public model withholds that row; an opaque internal `billing_model_name` is not
a new public ID or a contradiction of an exact public primary ID.
The pricing replay context uses the same exact-ID regional endpoint projection as live pricing.
It records the qualifying public selection tuples and omits authenticated inventory bodies,
private IDs and account metadata.

The guide's token rule survives independently of the pricing widget. The adapter also statically
verifies the widget's Standard table, regional factor, row-cell multiplication and Priority
composition. This establishes the regional factor for its other published row units and the
**additive** Priority uplift: `1.75 + (1.1 - 1) = 1.85`, rather than `1.75 × 1.1`. Priority remains
Chat token pricing only; the generic widget cannot override the guide's feature limitations.
Unknown composition removes that derived Priority amount while preserving the guide's Standard
token rule. Currency precision is checked after regional multiplication. Conflicting page amounts
remain conflicting regionally, and unreviewed denominators remain raw evidence. Known page,
duration and character cache rates use the same regional multiplier only within exact
stateless model/endpoint availability.

Regional variants require a positively observed stateless endpoint. Batch, Files, Agents,
Conversations and built-in service fees do not inherit regional prices. Global prices receive an
explicit `global` condition when regional policy is collected, including models absent from both
regional inventories. A known unsupported region therefore cannot silently select an unqualified
global quote. Missing credentials leave regional applicability unverified. Retained availability
metadata is not enough to reconstruct a regional endpoint from a merged global endpoint list;
those tariffs become scoped unknowns until the regional inventory succeeds again. The independent
global pricebook continues to refresh.

Realtime transcription is a WebSocket operation, not offline transcription. Explicit realtime-only
model-card prose and the current transcription guide establish
`/v1/audio/transcriptions/realtime`. Missing guide evidence withholds that route rather than
substituting the offline endpoint. Its known minute price survives, but the realtime guide names
only a terminal `usage` object, without the typed billable-seconds field needed for an executable
counter mapping. Offline HTTP usage locators are never copied into this operation.

Conflicting numeric rows within one price page have equal authority. Both survive parsing and
become local canonical conflict evidence; their order cannot select a winner. An explicit page
rate outranks repository evidence, including for cache prices, but never outranks another explicit
amount from the same page merely because it was encountered later. Valid sibling meters remain.

## Request services

The partition contains five admitted request-attributable service books established by current
tool guides and previously reviewed pricing cards. If the current price page omits a service
card, the guide establishes the service but not its tariff. The tariff stays unknown with
non-repairable `service_tariff_unknown` evidence. A reviewed card that is present but cannot be
bound still produces repairable `pricing_policy_unavailable` evidence when the guide establishes
the service. Numeric legacy cards remain supported for replay:

- code execution, per completed `code_interpreter` execution;
- web search, per completed `web_search` execution;
- premium news, per completed `web_search_premium` execution;
- image generation, per generated image; and
- Document Library retrieval, per completed `document_library` call.

Library OCR and indexing are ingestion/preprocessing charges and are not published. The Agent API
does not receive a separate book because Mistral states that its price is model usage plus tool
usage; it has no independent orchestration rate.

Exact current models with explicit Agents support form the model projection of these service
books. Generic Conversations rows derived from chat or structured-output features supply no
tool compatibility evidence. Model offers and service offers contain no enrollment or settlement
topology.

## Usage binding and resilience

- The pricing overlay publishes 20 quantity-acquisition contracts and the independent served-tier
  selector when its guide is available, separately from the
  numeric rates. They cover synchronous and terminal-stream completion token counters, cache reads,
  embedding input tokens, Conversation tokens, OCR pages, transcription/audio-chat seconds, speech
  input characters, three connector counters, and completed image outputs. Every contract records
  its request/response/result channel, JSON Pointer or provider-owned derived field, availability,
  absence-as-zero semantics where documented, and source reference.
- The OpenAPI `UsageInfo` bound to Chat Completions, FIM and completion chunks omits
  `prompt_tokens_details`, while the prompt-caching guide documents
  `usage.prompt_tokens_details.cached_tokens` and defines billable uncached input as
  `prompt_tokens - cached_tokens`. The two cache-input contracts bind from the guide's documented
  pointer, and the omitted schema field is recorded as `contractExtensionEvidence`
  (`accept_with_signal`) instead of withholding the fact. `requirements` therefore mean fields a
  contract cannot exist without; `confirmations` are fields whose absence is reported and never
  silently dropped. The overlay reports `pricing_input_contract_bound` for all 20 inputs while
  this schema omission stands.
- Chat/FIM text input with caching uses an explicit `prompt_tokens - cached_tokens`, floored at zero.
  Cache absence is zero because Mistral documents that `cached_tokens` is zero or omitted. Output and
  cache-read terms consume their direct counters.
- Conversation input adds `usage.prompt_tokens` and `usage.connector_tokens`; examples show connector
  tokens are a separate part of total model usage. Conversation output consumes
  `usage.completion_tokens`. This prevents tool context from disappearing from model-token cost while
  keeping the per-call tool charge separate.
- OCR consumes `usage_info.pages_processed`. Transcription and audio chat consume
  `usage.prompt_audio_seconds`. Speech synthesis consumes a provider-owned accepted-character count
  derived from the required `SpeechRequest.input`; Kmodels does not guess whether Mistral counts
  Unicode code points, graphemes, or encoded units.
- Code execution, ordinary web search, and Document Library retrieval consume the corresponding
  final `usage.connectors.*` counters. Image generation consumes completed `tool_file` image outputs,
  not tool declarations, start events, or connector invocations.

The OpenAPI, prompt-caching, and tool companions are parsed field by field. A missing or drifted
field removes only that input locator. Independently known calculations and their surviving
locators remain; the caller must supply any unmapped required signal. The semantic
`charge_binding`, numeric rate, and sibling facts remain. The collector no longer creates raw
`accounting_binding_unavailable:*` or `charge_binding_unavailable` compatibility terms. Unknown
model fields, unrelated OpenAPI operations, plan pages, weight metadata, and account billing changes
are outside the collector's reviewed input and cannot reject the provider.

Accounting follows the actual owning request or response through direct properties, local schema
references and compositions. The common synchronous completion contract requires both Chat and FIM
response owners; streaming uses the completion chunk. An unrelated reference to the same usage type
cannot establish a field. Tokens, pages and connector calls require integer counters; elapsed seconds
accept numeric counters. Speech input requires a string. Connector maps require an explicit integer
value schema, rather than merely an object or unrestricted dictionary. Image counting requires the
returned output array and its documented completed-image contract; it does not depend on unrelated
usage counters. Native indented and indentless YAML lists are supported. Nullable types and additive
siblings retain established fields; duplicates, wrong types, unknown union alternatives and cycles
withhold dependent locators. Duplicate companion documents are likewise isolated to their dependents.

The pricing overlay returns service facts and accounting inputs independently of model observations.
Its model results contain actual model pricing facts; an unpriced lexical model is not an input or
service carrier. A service-only source can be captured and replayed with no model rows. Accounting
and source-owned service prices survive independently of central-page model coverage.

Two published rates intentionally remain semantic-only. Batch output is a downloaded JSONL file,
but the public Batch guide and OpenAPI do not define a stable per-result usage envelope, so Batch
bindings have no executable input source. Premium news is priced per call, but the first-party guide
does not publish a final `web_search_premium` usage-counter example; its binding likewise has no
`quantity_methods`. These are evidence gaps, not runtime-lifecycle work for Kmodels.

Provider publication remains atomic only at the final validated partition boundary. Individual
malformed model definitions, pricing cards, labels, rows, currencies, feature values, endpoint
references, API fields, discount guides, or usage contracts produce local diagnostics and preserve
independently recognized facts. Count guards cover acquired source documents and systemic loss,
not a requirement that every row normalize successfully. A central pricing-source acquisition
failure retains the previous accepted partition and reports it stale.

## Presentation

Mistral model details show only invocation mechanism, applicable currency/operation conditions,
meter, rate, and usage-counting rule. Separately priced request services appear as related request
costs. Training, storage, plans, capacity, weights, enrollment, settlement, and account accounting
are neither collected nor projected into the UI.
