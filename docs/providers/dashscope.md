# Alibaba Cloud Model Studio

Status: current

## Offer boundary

[Shared ownership rules](../commercial-topology.md#offers-and-dimensions) govern this provider.

Online and Batch belong to the same admitted public usage relationship per model. Keep execution, regional API/deployment context, modality, context band and cache rules as conditions with exact quantities. Search services keep their own books; Beijing/Singapore and agent/agent_max variants are region/operation conditions, not separate agreements. Trials, subscriptions and savings commitments remain outside the admitted pricing partition.

The source authorities and evidence limits below remain authoritative. Adapter keys such as
`sync`, `batch`, `usage`, and operation/model-specific labels describe extraction contexts;
`source_contexts` binds them to the published relationship and its conditions. They are not
additional user-selectable agreements. Migration preserves monetary facts, conditional accounting,
source revisions and independently charged subjects.

## Boundary

The DashScope partition is an AI Gateway rate book, not a catalog of everything Alibaba Cloud
sells. It admits only public facts needed to select and account for a directly invoked model API,
an asynchronous inference result, or a provider-hosted component triggered by that request.

Included facts are:

- public model identities and invocation availability;
- pay-as-you-go inference rates, including text, media, embeddings, reranking, transcription, and
  voice-generation operations;
- request-visible rate dimensions such as region, deployment scope, context band, thinking mode,
  modality, resolution, operation, and promotion eligibility;
- on-demand and Batch rate contexts within one relationship;
- explicit and implicit context-cache rates; and
- built-in web, image-to-image, and text-to-image search call rates for the exact supported models
  and scopes; and
- the provider-published request, terminal response, terminal stream event, asynchronous result,
  and Batch-result fields needed by an external cost calculator.

Training, retained files/artifacts, Model Unit/PTU/CU capacity, LoRA deployment charges, plans,
subscriptions, free-quota balances, savings commitments, invoices, discounts, and account
settlement are outside the partition. Their exclusion is intentional and does not create an
`unknown` price. The shared pricing wire may still decode these concepts while other providers
converge, but DashScope does not publish them.

Kmodels does not observe requests, join stream events, decide whether an interrupted invocation is
billable, or reconcile invoices. Its responsibility ends at a machine-readable price book plus an
input contract: it states which exact values a runtime cost service must retain, how those values
select a rate, and which closed quantity calculation applies. Account reports and Model Studio
telemetry may be useful downstream evidence, but they are not substituted for request-attributable
provider usage here.

All admitted facts use the shared book → offer → term → variant model. Provider differences are
limited to dimension values, model IDs, meters, and exact usage-field locators; DashScope has no
provider-specific pricing structure.

All parsers return the explicit source envelope. Pricing returns built-in search facts and usage
contracts independently of model observations; selecting or merging a model row does not own their
storage. Search facts retain their exact admitted model and regional scope. Compilation captures
the source facts once, and replay can assemble services against the published catalog even when
the source's model observations are omitted. Required catalog and pricing model-count guards
still reject empty or truncated source inventories.

## Inference ID pricing

The price book's literal model column establishes the inference ID and its existing model-scoped
on-demand or Batch conditions within one relationship. Each published spelling remains exact, including snapshots and regional
suffixes. Display aliases, recommended-model labels and similar family names do not establish
additional request IDs or transfer prices. IDs found only in cache eligibility or tool compatibility
lists do not establish a base inference tariff.

The optional Alibaba Cloud mainland price book contributes Beijing input and output token
rates from exact model rows with explicit CNY amounts. The same rate extraction and request mapping
apply to flat rates, recognized thinking modes and bounded input-token bands. Preserve the explicit
Batch discount when the row states it. The output column accepts its published annotations next to
the base label — `Chain of thought + answer`, `Chain of thought and answer` and the
`/ Non-Thinking mode` and `/ Thinking mode (chain of thought + answer)` variants — with or without
the separating space, so a published annotation never drops the row. The token-scope column accepts
`No tiered pricing`, `flat-rate pricing` and `Token≤` bands. A row may carry the `Context Cache`
`context caching discount` annotation; other commercial qualifiers, including `Session Cache`
discounts and `Currently equivalent to` aliases, remain excluded. Duplicate scopes,
unreviewed commercial qualifiers and overlaps with primary prices are excluded at row scope.
Missing or malformed companion evidence leaves the primary book usable.

A row covering both settings of `enable_thinking` applies without an operation choice.
Separate rows for the two settings of `enable_thinking` or `prompt_extend` can establish the
same rate when their meter, currency, unit, amount and remaining commercial terms agree.
Keep the source mode labels in the observations. A single setting or unequal sibling prices
retain their operation predicates.

The authenticated deployment inventory supplies deployable base models and available capacity
plans. The separate [inference inventory](https://help.aliyun.com/en/model-studio/list-models)
requires an account key and a regional origin; workspace-specific origins are documented for
Beijing, Singapore, Hong Kong, Frankfurt and Tokyo. The existing Singapore DashScope origin also
serves this read-only route. Exact `model` and `service_site` filters retain the model and deployment
scope. `prices[].prices[]` can include `input_token_cache`, its amount, denominator and `time_band`;
cache prices are not limited to prose multipliers. The response does not necessarily declare a
currency, so retain the endpoint/account context and corroborate denomination independently.
These prices cannot be substituted for deployment plans or treated as an exhaustive public price
inventory. Production uses the anonymous console market below instead: it covers the reviewed
regional scopes without regional account credentials. The authenticated inference route remains
corroborating evidence, not a required refresh dependency.

The pricing source also collects the console's first-party `listFoundationModels` JSON operation
through `IntlBroadScopeAspnGateway`. Requests use flat model pagination (`group: false`),
`supports.inference`, `queryPrice`, the exact regional origin and a separate `serviceSite` filter.
Only static console routing metadata is sent; no Cookie, API key, anonymous tracking ID or trace
ID is needed. Collect Beijing's regional routing bucket, Singapore/International, Frankfurt/Global and EU,
Tokyo/Global and Japan, Hong Kong/Global and Hong Kong, and Virginia/Global and US independently.
`serviceSites` is an availability list, not permission to copy a returned quote into its other scopes.
Each origin is explicitly allowlisted. Validate the outer and nested success envelopes, stable
totals, page numbers, exact page lengths, unique public IDs and matching service scopes; bound
pages, model counts, bytes and concurrency. Failure rejects the pricing refresh, allowing the
normal provider-atomic retention policy to preserve the last complete price partition. Each market
page observation is retained under `dashscope-pricing/market/<region>/<scope>/<page>`; fetch-state
keys outside the reviewed source prefix cannot be attributed to a provider, so sharded assembly
rejects them.

This is a reviewed semi-structured console interface, not a documented public pricing API. Its
international console denomination is USD, independently corroborated by rendered model-price
cards; token rows themselves omit currency. Preserve the separate explicitly denominated CNY
guide. Exact console cache tariffs precede generic guide multipliers. The pricing guide retains
its detailed modality and operation rules for overlapping non-cache meters; a differing console
amount remains raw, scoped evidence instead of silently replacing a more specific tariff.
Console-only regional meters and literal IDs enter the same price and inference-ID contracts.
Tier labels use the pricing guide's decimal K/M billing convention. The console's power-of-two
`rangeStart`/`rangeEnd` UI metadata does not override those published billing labels.
Both guide headings (`Input token range per request` and `Number of input tokens per request`)
and console ranges use inclusive integer bounds after conversion. A strict lower limit starts
at the following token. Match peak and off-peak labels as billing periods across both sources.
Compare only overlapping tiers, periods, image resolutions and embedding modalities. The
shared image/video meter covers the console's image quote without splitting its usage signal.
Keep native resolution labels while matching the case of their suffixes. Unspecified labels cannot prove
disjointness. Keep disagreements within the same scope as raw evidence.

Cache creation maps the reviewed `input_token_cache_creation_5m` and
`input_token_cache_creation_1h` meters to separate 300- and 3,600-second conditions on
`cache_write_text`. Explicit cache reads have no creation-TTL restriction: the
[Qwen4 explicit-cache guide](https://www.alibabacloud.com/help/en/model-studio/explicit-cache-qwen4.md)
publishes one read tariff and separate creation tiers. Unreviewed creation suffixes remain
raw, with their amount, denominator and explicit-cache scope retained; no TTL or multiplier
is guessed. A future creation meter therefore cannot make implicit-cache prices incomplete.

That optional guide also owns Qwen4's per-TTL usage. Read its `View cache usage` protocol
tabs independently: Chat uses `prompt_tokens_details.cache_creation.ephemeral_*_input_tokens`,
Responses uses `input_tokens_details.cache_write_tokens_details.ttl_*_tokens`, and Anthropic
uses `cache_creation.ephemeral_*_input_tokens`. These inputs apply only to the exact
`qwen4-max` identity. Chat streaming requires the documented final usage chunk; Responses
streaming uses `response.completed`. This page does not establish a native DashScope or
Anthropic streaming locator. Multiple creation tiers require their own TTL-specific counters;
aggregate creation counters remain eligible only for the legacy single-5-minute tariff.
Missing companion evidence removes the optional acquisition binding while preserving prices.

Every console price cell has a normalized or retained raw disposition. Reviewed token, cache,
Batch File, image, video, audio and embedding meters preserve their native amounts and units.

Reviewed `_batch` and `_batch_chat` token rates use the shared batch service tier, preserving
context and thinking predicates independently of online prices. A suffix alone does not establish
an executable tariff: asynchronous Batch File and synchronous Batch Chat are distinct APIs.
The `cosy_tts_number` cell with an explicit `Per 10,000 characters` denominator scales
exactly to a million-character audio-output rate. Voice enrollment is a separate meter.
Unmapped owned price cells emit `unsupported_pricing_cell_preserved` and remain eligible for
repair during accepted or unchanged refreshes. Reviewed source limitations have separate raw
dispositions: the quote is retained but the source does not support an executable mapping.
Those dispositions require the reviewed native key, label, unit and scope where applicable;
unreviewed variants still signal drift. Numeric sibling prices remain usable.
Tool prices have independent service subjects with exact model, region, deployment and API
compatibility; a known per-call quote does not require an invented runtime counter binding.
Published tool units map onto the shared unit vocabulary: per-call, per-1K-call, per-image,
per-second and per-page quotes become `request`, `thousand_requests`, `image`, `second` and
`page`. A `Per page` document-parsing quote is therefore a numeric `tool_call` rate rather than a
retained raw cell.
The exact single USD `0` entry with a blank unit for `code_interpreter` and `web_extractor`
on Responses API, or `web_fetch` on Anthropic API, establishes tool availability, not a tariff.
The service keeps the model and API scope and the original fragment but has no known amount.
For the reviewed Qwen-Audio 3.0/3.1 Realtime, Qwen3 Omni, Qwen3.5 Omni and Qwen3.8 Omni
Realtime rows, the console explicitly labels combined text/audio output as charging only for
audio. The exact model and native meter pair (`audio_output_token`, `multi_output_token` or
`omni_audio_output_token`) requires that label and a per-million-token unit. The audio rate is
separate from text-only output. Qwen3 Omni's guide covers both thinking modes with one audio
quote, so a thinking-specific text sibling does not restrict the audio rate. Existing guide
rates still take precedence where the guide owns the same regional meter.
The distinct console label `Output: Text&Audio (Text is billed at the text-output rate)`
on Qwen3.5 and Qwen3.8 Omni Realtime charges audio alongside the matching text rate.
Only an explicit text sibling in the same price group and time band extends to combined
output. On the reviewed non-realtime Qwen3.5 Omni rows in Beijing and Singapore the guide
states that only audio is charged. Keep the contradictory console quote raw.
The standard `qwen3.8-omni-flash` input, implicit-cache and output console quotes are unified
per-million-token prices. Match them against a unique guide column in the same region and
deployment. Unscoped console evidence stays raw and a disagreement enters repair. A cache-hit
column or labeled inline cache-hit amount is a read, separate from uncached input. Plain-text
and multimodal input qualifiers partition text output before comparing the two sources.
For the exact `qwen3.8-omni-flash` Beijing Batch File variant, the standard, untiered console cells
`omni_input_token_batch` (`Input：Text/Image/Video（Batch File）`) and `omni_output_token_batch`
(`Output: Text（Batch File）`) explicitly price text/image/video input and text output, respectively.
Use the published USD per-million-token amounts, not a recalculated fraction of the online rates.
Do not infer Batch File audio or cache rates. The neighboring Batch Chat cells retain their original
list amounts and discount factors as raw evidence without blocking Batch File; discount eligibility
and validity remain unresolved and the Chat quotes still enter repair.
The console's `Per voice` quotes require the exact enrollment ID, item, label and time band.
Keep the provider's voice unit, including a zero price for this meter only. The guide's
`Unit price (per voice)` column independently prices `qwen-voice-enrollment`. Do not infer
request or character rates or transfer prices between the two IDs. HappyOyster world creation and prompt injection
retain the console's `Per voice` observation under its identified operation without converting
it to the guide's per-call rate. These observations cannot block the separately priced
world-experience duration.
The reviewed Singapore Vidu Q3 Mix reference-to-video and PixVerse V6 cells labeled
`Video Generation(480P)` under `video_ratio_540p` block both possible sizes and leave other
resolutions independent. The Singapore guide owns its explicit audio split by resolution
when an International console cell omits that split and matches one of those prices.
Changed labels remain unbounded and enter repair. Limited-time discount factors remain
informational evidence; their eligibility and validity are not guessed from an original list
price. Batch Chat quantity acquisition and other unresolved combined text/audio output still
retain their literal evidence. An inventory row with no quote never establishes a free service.

The pricing guide's Standard mode `wan-std` and Professional mode `wan-pro` select
the same `std` and `pro` quality conditions as the console video rates. Match the
label and code together, including adjacent inline markup. An unrecognized mode
retains its separate operation and enters price-label repair.

The mapping fixes no region or deployment scope from an ID's spelling. The same ID can have multiple
published regional prices; region, deployment scope, input-token bands and other commercial
conditions remain on those prices. Missing conditions produce candidates. A supplied region outside
the published price scope produces no applicable price. Private deployment names and unreviewed
prefix or suffix variants remain unknown. Account plans and endpoint access are separate from this
public pay-as-you-go lookup; these rates do not describe subscription entitlements.

The [regions and service deployment scopes guide](https://www.alibabacloud.com/help/en/model-studio/regions)
distinguishes the API access/data storage region from the permitted inference execution scope.
Region never means the caller's location. A Global scope can execute inference outside the selected
API region; geographic scopes constrain that execution. Supported combinations vary by region
and model, so prices retain both conditions rather than treating either as an alias for the other.

The context-cache guide excludes `deepseek-v4-pro` from the ordinary implicit-cache multiplier
and directs readers to the Model Studio console for its price. The exact model detail pages expose
ordinary input, output and implicit-cache prices even when signed out, including
[Singapore International](https://modelstudio.console.alibabacloud.com/ap-southeast-1/model/market/detail/deepseek-v4-pro)
and [Frankfurt Global](https://modelstudio.console.alibabacloud.com/eu-central-1/model/market/detail/deepseek-v4-pro).
The Singapore inference API's cache amount agrees with that region's console price. Do not transfer
it to Frankfurt or derive either cache price from a generic multiplier.
The historical `unpublished_cache_read` key means the accepted collection lacks an exact price;
it does not establish that Alibaba has not published one. Display it as a missing catalog price,
not an extra user-selectable condition. Known ordinary input/output rates remain usable.
Beijing's legacy `asia-pacific-china` service-site filter is a console routing bucket, not evidence
of a Chinese mainland deployment restriction. The console publishes each model's exact regional
prices without a deployment-scope picker. The
[Beijing access guide](https://www.alibabacloud.com/help/en/model-studio/beijing-access-information)
distinguishes older Chinese mainland deployments from newer models that default to China Elastic
Zone. Keep these console quotes scoped to the exact model and Beijing access/billing region,
without inventing a physical deployment constraint or deriving one from a model's launch date.
Those quotes can therefore satisfy Beijing guide cache claims in the same billing scope. Other
regions' explicit Global/EU/Japan/US filters retain their evidenced deployment conditions.

A parsed numeric context band is one condition, not both a token range and an independently
selectable tier label. Unparsed labels remain categorical conditions; no numeric range is guessed.
One parsed band resolves internally as fixed browsing scope. Its projected label is `≤ 1M` when
the exact predicate is `0 < tokens ≤ 1M`; this does not establish the caller's actual input quantity.

Literal price-table associations survive removal of optional API/accounting guides. Source refresh
replaces the captured associations, so removing a model's price row withdraws its mapping even if a
cache guide still mentions that ID. Independently published cache and tool facts keep their existing
commercial ownership. The lookup reuses the shared matcher and never requires a protocol choice,
request template or account configuration. Unresolved price evidence remains unresolved.

## Official source graph

Production collection uses only Alibaba Cloud first-party sources:

- the official [recommended-model page](https://www.alibabacloud.com/help/en/model-studio/models.md)
  and nine task catalogs discover public model identities and capabilities. The task catalogs now
  answer with the rendered HTML page even when the manifest requests the `.md` representation, so
  each one is fetched as `format: "html"` and its tables are read from the document itself. Their
  `Recommended models`/`Featured Models`/`All models`/`Legacy models` ownership is declared by heading elements that
  are page siblings of the tables rather than enclosing sections, so catalog extraction resolves
  each table's heading outline from its preceding siblings before applying the reviewed section
  filter. The speech catalogs publish their inventory as Markdown component lists rather than
  tables: text-to-speech uses region `<Tab>` components and speech recognition uses model-family
  `<Accordion>` components. Both read the exact IDs from the component list and keep the
  at-least-one-section completeness guard. Only top-level bullets inside each ASR accordion list
  model IDs; nested language and dialect bullets describe those models, not additional IDs.
  Text-to-speech takes its region and `raw_type` family from the tab, while speech recognition
  takes only the family (as task evidence) because that page does not publish a per-model region
  or execution type; availability comes from regional inventory rather than an inferred suffix.
  The recommended-model Markdown page now renders its listing as `<Card>` components, so each
  card supplies its exact ID from the `title` attribute and its region from a Model Plaza detail
  link. Cards that link to the exact model guide supply no region. The unlinked
  `happyoyster-1.0-acting` card inside the
  `models-world-cards` group's `CardGroup` contributes no overlay facts. The same unlinked
  title outside that group, other missing links, and malformed or mismatched links remain findings.
  Fenced, inline-code and quoted Markdown examples do not establish a model listing;
- the [model price book](https://www.alibabacloud.com/help/en/model-studio/model-pricing) owns
  current public invocation prices, including USD-prefixed Qwen3.8 Omni token and cache-hit rows
  scoped by the table's region and deployment column. The same price parser accepts explicit
  `USD/million tokens` suffixes and currency-bearing headers for audio token rates. An exact
  model ID's parenthetical `Invitational preview` or `invite-only beta` label establishes
  Preview maturity and is separate from the request identifier;
- the anonymous console `listFoundationModels` operation supplies the complete reviewed
  regional public inference inventory, exact cache tariffs, uncovered regional meters and
  API-specific built-in tool quotes described above;
- the new realtime modality table may declare `Prices in USD per million tokens.` in the paragraph
  immediately before the table. Only that local declaration supplies the otherwise missing currency
  and denominator. Text/image/video input expands into its three exact modality meters; audio input,
  text output, and audio output remain independent. The declaration never propagates into an
  unrelated neighboring table. Qwen3.8 Omni Realtime publishes both text and audio output charges;
  the older model's audio-only rule is not inherited;
- the [context-cache guide](https://www.alibabacloud.com/help/en/model-studio/context-cache.md) owns
  cache eligibility and multipliers;
- the [web-search guide](https://www.alibabacloud.com/help/en/model-studio/web-search.md) owns its
  compatible-model lists, regional scopes, and per-call rates;
- the [image-search guide](https://www.alibabacloud.com/help/en/model-studio/image-search.md)
  and [text-to-image search guide](https://www.alibabacloud.com/help/en/model-studio/web-search-image.md)
  own their separate compatibility and regional rates;
- the [OpenAI-compatible Chat](https://www.alibabacloud.com/help/en/model-studio/qwen-api-via-openai-chat-completions),
  [native Qwen](https://www.alibabacloud.com/help/en/model-studio/qwen-api-via-dashscope),
  [Anthropic-compatible Messages](https://www.alibabacloud.com/help/en/model-studio/anthropic-api-messages.md),
  [Responses](https://www.alibabacloud.com/help/en/model-studio/qwen-api-via-openai-responses.md),
  and [Batch](https://www.alibabacloud.com/help/en/model-studio/batch-interfaces-compatible-with-openai.md)
  guides own their protocol-specific usage envelopes;
- the [image](https://www.alibabacloud.com/help/en/model-studio/qwen-image-api.md),
  [video](https://www.alibabacloud.com/help/en/model-studio/text-to-video-api-reference.md),
  [TTS](https://www.alibabacloud.com/help/en/model-studio/qwen-tts-api.md),
  [music](https://www.alibabacloud.com/help/en/model-studio/fun-music-api.md), and
  [ASR HTTP reference](https://www.alibabacloud.com/help/en/model-studio/fun-asr-recorded-speech-recognition-http-api.md)
  API guides own successful-result quantities; the
  [ASR event guide](https://www.alibabacloud.com/help/en/model-studio/fun-asr-server-events.md)
  owns its terminal streaming duration; and
- the [Base URL guide](https://www.alibabacloud.com/help/en/model-studio/base-url.md) establishes
  that the resolved endpoint and API-key plan determine the billing region;
- the maintained
  [international](https://www.alibabacloud.com/help/en/model-studio/model-depreciation) and
  [China](https://help.aliyun.com/zh/model-studio/model-depreciation) lifecycle pages can supply
  retirement dates through exact model rows, and replacements through dedicated replacement
  columns when present. The China summary lists exact IDs in scheduled and completed retirement
  tables. The international `Date | Model ID | Announcement` summaries use separate list and
  qualifier conventions that are not mapped. Announcement links alone produce no lifecycle facts;
- the fixed
  [international](https://www.alibabacloud.com/help/en/model-studio/model-release-notes) and
  [China](https://help.aliyun.com/zh/model-studio/newly-released-models) update pages provide
  release dates. The earliest evidenced release remains the catalog date; and
- the documented, authenticated regional deployment inventory is an optional availability
  cross-check when `DASHSCOPE_API_KEY` is configured.

The product `llms.txt`, individual announcements, bulletin IDs, unreviewed content APIs, images,
OCR, and third-party catalogs are not refresh inputs. Console rendering corroborates the collected
market JSON; the authenticated inference-price route remains independent research evidence.
Announcement links may remain
human-facing provenance on Alibaba's maintained summary pages, but the collector does not fetch or
interpret them.

Task catalogs, the price book, and maintained exact lifecycle rows may create public model identities.
Lifecycle admission retains retired models needed to interpret existing integrations; notice links
without exact model rows create nothing. Recommendation, release, and authenticated inventory
sources are non-creating overlays. The
authenticated inventory is account- and region-scoped: presence may enrich an exact public match,
while absence never removes a public model.

## Catalog mapping

The pricing guide's `Active rate (USD/second)` and `Standby rate (USD/second)` columns
price `session_runtime` for exact `qwen-audio-4-live` by session state. The flat standard
console quotes corroborate the states as `audio_live_active` / `Session Duration(Active)`
and `audio_live_standby` / `Session Duration(Standby)`. Standby starts at `session.paused`
and ends at `session.resumed` or session end; silence alone does not select it. Neither state
is a default. For exact `qwen-audio-3.1-live`, the guide's active-column quote and the
console's `content_duration` / `Audio Duration` quote price the whole session without a
state selector. Its three-second minimum is not a separate tariff or a usage binding.
Keep Beijing and Singapore International quotes separate. Missing amounts, the
`Not applicable` standby cell, and the free quota do not produce rates. These quotes do not
bind charge quantities to a usage counter. Responses mode bills backend tokens separately.

HappyOyster 1.0's exact Adventure, Directing and Acting price rows distinguish world creation,
instruction injection and world experience. The [overview](https://www.alibabacloud.com/help/en/model-studio/happyoyster-overview)
defines reusable Worlds and real-time Travel sessions. Creation and injection use the published
per-call denominator. The pricing guide explicitly counts creations and instructions in its
`/Times` rows. This spelling is scoped to these billing items. Unsupported billing items
retain the quote and enter pricing repair. Directing creation with and without a reference
image are distinct operations.
The guide's `World experience (480P)` and `World Experience (720P)` labels describe the same
`session_runtime` meter per second (including `/ s` quotes). Keep the published resolution,
region and deployment scope. In 1.0 only Directing and Acting have 720P guide quotes.
HappyOyster 1.5 Adventure explicitly prices creation per call and world experience at
both 480p and 720p per second. Normalize the resolution suffix to uppercase and require
the corresponding native operation and resolution on console rows.
The console's exact Adventure (480P) and Directing (480P/720P) World Experience rows use the
same meter when the native key, label, and `Per second` unit agree. The guide owns matching
regional and resolution scopes; console `Per voice` quotes do not establish a per-call tariff.
Unknown operations or incompatible denominators remain raw. These quantities are caller-owned:
the reviewed public contract does not establish an exact request/result billing-duration counter
or a pause/rewind accounting rule. The calculator retains the known price and quantity unit without
assigning an unrelated video usage field.

Task pages are independent regional catalogs. The collector recognizes exact IDs only in labeled
model columns under reviewed model sections. It does not infer identities from prose family names,
examples, or nearby specification tables. Exact IDs remain distinct; regional suffixes and
snapshots are not collapsed through family similarity.

If two rows in one source make contradictory capability claims for the same exact ID, only that
capability becomes `unknown` and the conflict is reported. The model and every non-conflicting field
remain available.

The recommendation page fills unknown lifecycle as Active for exact regional listings. It
preserves known lifecycle from other sources. The console inventory likewise establishes Active
when the exact model appears in a reviewed region and scope with `supports.inference: true`.
An independent price quote does not establish that console lifecycle observation.
Detailed cards provide exact
request routes and regions. Compact listings provide exact model IDs in console links and the
console path's reviewed region, but no request route; repeated links are merged by exact ID.
Listings may use either the original hash route or `/<region>/model/market/detail/<encoded-id>`.
The current page renders its compact listings as `a.adoc-help-center-card` anchors around console
model-market detail routes packed many per line, so cards are read as DOM anchors rather than
line-oriented text. Decode the exact final path segment, including encoded publisher slashes; do
not take identity from the display label or infer an API endpoint from a console URL. Cards that
link to relative help pages instead of a console route contribute no identity and are recorded as
localized findings. Both forms retain the same
host, region, model-ID, and 15–60-model collection guards. A
malformed card or link, unknown route or console region, or route/region contradiction suppresses
only that item and records a contract finding; valid siblings survive.

Task pages are non-exhaustive curated catalogs. Completeness is measured against each current
table under Recommended models, Featured Models, All models, or Legacy models. Each table must expose a reviewed
model column and every non-divider row must yield an exact ID. Empty tables, missing sections,
unrecognized identity columns, and unparsed model rows reject the source. Nonempty output and the
existing upper resource budgets remain required. Historical inventory floors are inappropriate:
the current ASR, Omni, and TTS pages intentionally list fewer models. Independent pricing and
deployment sources remain broader and are not truncated to these curated lists.
The ID column may mix rendered HTML code elements and literal Markdown backtick spans, including
multiple snapshot IDs in one cell. Explicit space-delimited slash lists split into exact IDs;
slashes within an ID remain intact. Numeric JSX row/column spans use the same table expansion
as HTML attributes; full-width divider rows carry no identity. Specification tables and prose outside the reviewed model
sections cannot create identities. `Max output` and `Maximum output` can supply an exact
output count. For an explicit two-mode cell, retain the non-thinking output limit and show
the combined thinking and output budget separately. Unrecognized qualifiers stay unknown.

Lifecycle pages are structured table sources. The China summary's scheduled and completed
retirement tables delimit exact IDs with `、`. The scheduled table can label its final column
`公告` or `公告与迁移建议`; prose migration advice does not establish exact replacements.
Scheduled direct-provider groups separated by HTML line breaks preserve exact, case-sensitive
`kimi/` and `MiniMax/` IDs under their respective vendor labels. The table headings determine
lifecycle status; a scheduled date does not promote an entry to retired. The bound accommodates
hundreds of historical IDs. Notes about fine-tuning do not override inference retirement. Region-only
retirements and notes that the original ID redirects or remains callable do not establish a
model-wide retirement. Evaluate each entry in a mixed list independently. A completed Token
Plan redirect with one exact target preserves the legacy ID, channel and replacement. It establishes neither global access nor a shared tariff.
Malformed dates and unrecognized IDs or qualifiers are reported without
erasing valid siblings. Notice-only summaries are valid empty non-exhaustive observations and
retain the last accepted lifecycle facts. The collector never guesses IDs or replacements from
notice titles or depends on unstable announcement DOM or OCR.

Regional update entries are embedded in the page's `window.__ICE_PAGE_PROPS__` payload at
`docDetailData.storeData.data.content`. A `div.rkb-update` with a
`region-<n>-<YYYY-MM-DD>` anchor takes exact model IDs from every direct `h4` in its
update body, including entries with no suffix. The displayed date must agree with the anchor
when present and is required for suffixed anchors. A `-<model-id>-local` suffix must match
the entry's single exact model ID. Other release slugs are navigation labels. The earliest date per exact ID wins across regions. Monthly notices use
`release-month-<n>` anchors and never create identities. Entries with invalid or conflicting
dates or without an exact model ID are skipped and reported. A malformed heading in a grouped
release is reported while other exact headings retain their dates. HTML tables with `Time`/`Date`
and `Model` columns are still read from reviewed documents, including shifted-column recovery
when a row omits its optional deployment-scope cell.

The authenticated deployment response requires a complete pagination envelope, but its model rows
and plan entries are recognized independently. Unknown response fields are ignored, an unknown plan
is skipped, and valid rows and plans remain usable. A truncated or inconsistent page is still a
systemic failure because it cannot establish a complete inventory.

## Pricing mapping

Pricing completeness follows the current source's labeled table rows, not a historical model-count
floor. Every price table requires a reviewed model column; model tables require price columns;
every normalized, non-divider row must resolve an exact ID, and the complete source must produce
nonempty output within the 500-model resource budget. Malformed sparse rows retain their explicit
row-local diagnostics. Missing headers, wholly absent tables, and unsupported identity rows fail
closed. Annotated `(Invitational preview)` IDs retain their exact identity and preview state.
An unreviewed Billing item retains its amount, original unit, item label and known scope as raw
evidence until its operation contract is established; it never becomes an unconditioned rate.

The public price book produces one model book per exact catalog identity. A model book has one
public relationship with on-demand and, where published, Batch execution conditions. Rates remain separate variants under their
exact applicability rather than expanding a Cartesian product or choosing a default.

Explicit discontinued rows publish `not_applicable` model dispositions when present. Their
presence is not an invariant of a current price book. A source without discontinued or contact-sales
rows produces no model dispositions.
The adopted-topology gate therefore accepts DashScope both with and without model dispositions,
while still requiring provider resources and charge bindings and rejecting unadopted topology.
Missing or unsupported prices stay unknown; do not fabricate a non-numeric state to satisfy the
gate. Source row completeness and canonical provenance validation remain required.

For token-priced models, total request input selects the published context band and the selected
band applies to the request. Input, output, cache-read, and cache-write terms retain separate meters.
Published `L<Token≤U` bands use inclusive integer bounds `L + 1` through `U`;
the strict lower bound must not overlap the preceding tier, including at zero.
Published Batch rows retain a distinct extraction context so accounting remains exact. The ownership compiler restores their executable distinction as a condition within the relationship offer.

An exact model ID followed by a regional price table's dated `retires on` or `discontinued on`
annotation still identifies that model. The ID note does not establish model-wide retirement or a
discontinued price. The accompanying `Limited Time Free` label does not establish an executable
zero tariff.

A single explicit `List price` with a reviewed integer percentage reduction, or a USD
`Original$… (N% off for a limited time)` quote, establishes `promotion=false` for the list quote
and `promotion=true` for the reduced quote. A USD
`Original$… (limited-time N% off for off-peak usage) M% off during peak hours` quote applies
each reduction independently to the original price, scoped to `billing_period=off_peak` or
`billing_period=peak`. Reduced quotes require caller-supplied promotion eligibility; no start
or end date is published by these quotes. For the two-period quote, the guide defines off-peak
as 22:00 to 08:00 (UTC+8) based on billing time. Native night and daytime labels also use
`billing_period`, never a fabricated service tier. The caller supplies the provider's billed
period; request creation time is not asserted to be billing time. Unreadable, ambiguous or
unanchored reductions retain their exact quote, amount, unit and known scope as raw applicability
evidence, with a policy diagnostic. Readable sibling cells remain numeric.

Contradictory quotes with the same applicability survive source merging. Canonical conflict
resolution withholds the disputed numeric variant and retains both observations; source order
does not choose a winning amount. Unrelated scopes remain usable.
The USD guide's `United States (Virginia)` tab uses the same region as `US (Virginia)`.
Keep that region even for Global rows so their prices do not overlap other regional tabs.
For `qwen-audio-3.1-understanding`, the guide's `Input (USD per million tokens)` and
`Output (USD per million tokens)` columns label bare USD amounts in both Singapore and
Beijing. The earlier `USD/Per million tokens` spelling denotes the same unit. The console's
`asr_input_token` and `asr_output_token` entries corroborate the
`input_audio` and `output_text` meters and the Singapore International scope. Beijing's
quote remains region-only. Neither the free quota nor missing amounts establish a tariff.
Explicit per-image input and output headers select distinct meters even under a family heading
that does not identify an image-generation task. Input images never bind to generated-image
counts; absent a reviewed input-image counter, that input charge remains caller-owned.
Labeled output-video columns establish video pricing under family headings. Audio/silent variants
retain their explicit boolean condition, and output-video modes remain separate operations;
per-second video rates never become text-token meters. An exact USD amount ending in
`/s` or `/ s` denotes seconds in an ASR input or video duration cell. A joint input
and output duration has one rate. Keep video with and without audio distinct across
the guide and console, and withhold an unrecognized or contradictory audio label.
For the exact `happywan`, `happywan-prime`, and `happywan-prime-us` IDs, both video durations
are billed separately:
`input_video` counts actual input seconds and `video_generation` counts successfully generated
output seconds. Both rates use **output** resolution, not the input video's resolution. The
reviewed console cells use 480P, 720P or 1080P, with 4K SDR and 4K HDR additionally supported for
the exact `happywan-prime` and `happywan-prime-us` IDs. The console key's resolution, direction
and (for 4K) dynamic range must agree with its label and use `Per second`. The guides distinguish
plain `4K` (SDR) and `4K HDR`. Keep both 4K conditions distinct even when their input amounts match.
The US console supplies the Prime US USD 4K rates; the CNY guide lists separate CNY rates and
does not establish the USD amounts. Do not copy console quotes to other IDs, scopes, or
currencies. Guide rows under `Output video specifications` are not ingested by the current
guide parser. Where both sources are recognized,
reconcile the same meter, output specification, region and deployment scope. For
`happywan-prime-us` in US (Virginia), the guide's `United States` scope is the console's `US` scope.
An absent quote does not create a rate. The collected video API reference does not cover these
models, so generic video usage and resolution locators do not bind to HappyWan. Callers supply
the two durations, output resolution and any applicable dynamic range until model-owned
accounting evidence is available.

The cache guide contributes exact model, region and deployment-scope eligibility and its multipliers:
explicit writes are 125% of ordinary input, explicit reads 10%, and implicit reads 20%. A cache
rate is derived only when its exact base input rate exists. Regional tabs, anchored headings and
mode boundaries retain their ownership; eligibility in a US deployment scope does not extend to
Global prices in the same physical region. The provider dimension `cache_mode` distinguishes
`explicit` and `implicit` independently of the inference `operation`, including thinking mode.
A directly published cache-read tariff takes precedence over a generic multiplier where its scope
covers the base rate. When the guide excludes an exception from its multiplier and the collected
sources supply no applicable exact tariff, that charge remains raw `unknown_amount`; it is not
silently omitted, zero, or evidence of provider non-publication. The base price, explicit write,
other cache mode and sibling regions survive. The explicit cache contract retains its published
five-minute TTL as a fixed cache-write rate condition. Preserve it in applicability and resolve
it internally when it is the sole applicable value. No request creation time or undocumented native mode selector is inferred.

Built-in web, image-to-image, and text-to-image search are separate shared provider-service books.
Equal scope/rate variants are stored once with all exact compatible model references instead of
copying the same offer into every model. Web search uses caller-supplied successful retrievals:
the documented `usage.plugins.search.count` and `usage.x_tools.search.count` are intent counts,
explicitly unsuitable for billing, and no alternative native counter is inferred. The two image
search products retain their own documented call counts, `usage.x_tools.image_search.count` and
`usage.x_tools.web_search_image.count`; their per-call billing is independent of web search's
successful-retrieval policy.
Search-result content is already included in the model's reported input tokens, so it does not need
a second raw pricing fact.
Tool guides derive compatibility from exact known IDs in owned regional tabs, including
third-party models. The HTML returned by some `.md` URLs uses the same guide headings and list
scopes as the Markdown, so both representations use the same cache and regional web-search rules.
Code comments do not declare headings. Billing owns the explicit `agent` and `agent_max` policy variants and named
physical regions. A physical region does not imply an account deployment scope. Policy selection
remains caller-owned where the protocol does not establish it. A model restricted to Responses
uses the `agent` amount when the billing section equates that protocol with the `agent` tariff.
Policy offers retain separate model references so an explicit agent-only or unsupported-strategy
clause also applies after price-book assembly.
Unrelated MCP prices and extractor
promotions do not supply web-search rates. Inline heading anchors are presentation markup.

### Cost-calculator input contract

Every input is field-local and source-backed. A missing sibling removes only that locator; it does
not invalidate the price, a different protocol, or another usage field. The current contract covers:

- OpenAI-compatible Chat response and final stream-chunk totals, text/image/video/audio partitions,
  reasoning, cache-read, and explicit-cache-creation details;
- native Qwen response and stream totals, text/image/video/audio modality token details, reasoning
  tokens, cache reads, and cache creation;
- Anthropic-compatible response and terminal `message_delta` input, output, cache-read, and
  cache-creation counters, preserving that protocol's separately reported cache-token semantics;
- Responses response and `response.completed` totals, multimodal billing details, ordinary and
  session-cache fields, reasoning details, and priced hosted-tool counts;
- successful Batch JSONL result-item Chat `prompt_tokens` and `completion_tokens`; no undocumented
  Responses-style or fine-grained Batch counters are inferred;
- successful image count and dimensions, video output/total/input durations and effective
  resolution, TTS characters and aggregate text-input/audio-output tokens, music duration, and ASR duration; and
- request-side resolved region, thinking-mode flags, and `prompt_extend` where those values select
  variants.

Chat and native Qwen use the official HTML reference when their Markdown endpoints reject access.
HTML and MDX property trees establish fields only under an owned response `usage` object/map and
its directly associated Properties containers. Exact parent/leaf types and unique declarations
matter; lowercase optionality labels do not change the declared types. Nearby words, request
trees and sibling examples do not supply a missing path. Chat stream fields require the owned
boolean `stream_options.include_usage` option. Native stream fields require the reference's explicit
statement that streaming and non-streaming responses share a format or usage fields. Alternative model-specific
wire shapes share a logical input key: retain every evidenced locator, report that input missing
only when none resolves, and measure completeness against logical inputs rather than aliases.

Owned JSON/JSONC and SSE examples, including language-marked code blocks in the rendered HTML
article, may establish nonnegative numeric usage fields as well as typed prose. Only the response
usage envelope is admitted; Responses billing-detail entries require their
`response_api` discriminator. The guide's `response.completed.response.output: [...]` placeholder
may be elided because that array is unrelated to accounting. Placeholders inside usage, malformed
JSON, duplicate properties, nonterminal Responses events and unrelated example objects do not
establish fields. Optional fine-grained counters have no absent-as-zero default.
Video responses can establish effective resolution with either numeric `usage.SR` or
string-valued `usage.size`; both locators are retained when evidenced, and either satisfies
coverage for that selector. Neither is a billable counter. Image width/height
remain independent observed dimensions; no response `usage.size` is inferred from a request's
`parameters.size`. When Responses session caching is enabled, billing details can report reads
(`cached_tokens`) and creation under `prompt_tokens_details` in the `usage.x_details` entry with
`x_billing_type=response_api`, not directly under `usage`. The same structure applies inside
`response.completed.response`. An omitted counter is unknown, not zero. The separate
`usage.input_tokens_details.cached_tokens` counter remains available for response shapes that
report it, including the Qwen4 session-cache example. The ASR overview links to the HTTP reference
that actually owns successful task `usage.duration`.

Ordinary HTTP usage envelopes are withheld from positively identified Realtime-only models.
Documented ordinary routes retain their contracts, including models offering both mechanisms.
Speech-to-speech capability alone does not establish a Realtime transport. Realtime rates and
quantity calculations remain available for caller-supplied quantities, and resolved endpoint region
remains a safe selector; no WebSocket usage field is borrowed from Chat, Responses or offline
results. Streaming ASR mappings require their own documented inference route and event contract.

Token rate bindings use those observable counters:

- non-cached input → total input minus cached input and, on protocols that report it, explicit
  cache-creation input, floored at zero;
- cache reads → cached input tokens;
- cache writes → cache-creation input tokens; and
- output → output tokens.

The subtraction paths remain gated on their protocol contracts: Chat/native totals include an
explicit cache-creation partition, while some Responses counters use a different partition.
Those paths currently reuse shared token signals, so publishing an unevidenced subtraction path
could produce conflicting quantities from the same inputs. The collector therefore withholds an
incomplete subtraction path until that protocol's field semantics are established. Known modality
sums retain their calculation and any surviving locators when an accounting field drifts.

Batch has no cache discount, so Batch input binds directly to each successful result item's total
input counter. Thinking tokens remain a separately observable diagnostic signal but are not added a
second time when Alibaba bills them inside output tokens. Character-priced TTS binds directly to
`usage.characters`; ASR and music bind to successful-result seconds; generated images bind to
`usage.image_count`; and video generation uses one provider-owned billable-duration signal. For
video-to-video rows whose source says “input and output price,” the quantity is the single published
total duration rather than two duplicated rate terms.
Token-priced TTS uses `usage.input_tokens` for input text and `usage.output_tokens` for output
audio, following their explicit definitions. Streaming ASR owns `payload.usage.duration` alongside
`payload.output.sentence.sentence_end`; the output object does not own usage. Priced image-search
counts are acquired from the Responses API reference, while product guides own rates and eligibility.

Context bands select from total input, not uncached input. Region selects from a canonical
`HttpRequest.resolved_region` value that the downstream collector derives from the actual endpoint;
Kmodels publishes the expected value but does not inspect the request. Thinking, prompt-extension,
and resolution selectors use closed categorical maps. There is no embedded CEL or arbitrary script:
the only arithmetic is the shared, unit-checked calculation graph.

A numeric rate without a verified quantity remains a valid rate with no fabricated locator. For
example, the current public voice-clone request rate is retained even though no reviewed per-result
counter has yet been admitted. OTel GenAI attributes can be an optional downstream adapter, but the
current semantic conventions do not replace provider-only cache-write, hosted-tool, media-result,
region, and operation signals, so OTel is not the canonical DashScope input contract.

Per-successful-voice-clone prices use the shared `speech_generation` meter and request unit. Generic
caller-defined functions are not a paid tool event. Provider-hosted tools enter the rate book only
when Alibaba publishes both an exact rate and a countable trigger.

## Conflicts and unknowns

Explicit Busy hours / Idle hours pairs retain both operation labels even when one amount omits
its dollar sign inside a currency-qualified pricing table. Recognizing that complete two-price
shape prevents the remaining amount from becoming an unconditional rate that conflicts with other
regions or time bands. Arbitrary unlabeled numbers are not treated as prices.

The current public price book owns public PAYG amounts and applicability. A more specific official
operation guide may own its exact meter or eligibility, but account-scoped API observations without
complete currency and conditions cannot replace the public row.

Different region, route, model, context band, mode, promotion, validity, or currency values are
different variants, not conflicts. For a truly overlapping claim, a deterministic claim-specific
authority rule must select the winner and preserve the losing observation as conflict evidence. If
no exact rule exists, only the disputed value is withheld. Valid siblings remain visible.

An in-boundary rate may be numeric but unbound when its usage counter is not established. A missing
or unsupported in-boundary fact is unknown only at that smallest scope. Facts outside the Gateway
boundary are discarded rather than serialized as unknown or raw commercial data.

## Refresh resilience

All public DashScope sources are independently optional and retain their last verified source-owned
facts when temporarily unavailable or non-exhaustively omitted. The pricing page is nevertheless a
required dependency for adopting a fresh DashScope pricing partition. Cache, tool, protocol, media,
and regional companions are optional fetches. A missing price-bearing companion is reported for
source-fact retention. Fixed accounting and base-URL companions are explicitly claim-local:
without a captured guide, its dependent inputs or selectors remain unknown, while independent
rates and verified siblings stay intact. A missing guide is an acquisition gap, not structural
drift. Report a missing accounting field as structural drift only when at least one guide that
owns the logical input was captured and none of the captured alternatives establish it.

Within a fetched source, table/card/row/plan failures are localized. Unknown object fields and new
enum values do not reject recognized siblings. Systemic failures remain limited to conditions that
invalidate the source's own completeness claim: malformed transport envelopes, inconsistent
pagination, missing required table structure, impossible sparse-row reconstruction, cardinality
bounds, or an invalid assembled pricing partition.

Refresh is deterministic and requires no LLM, fuzzy matching, family inheritance, or majority vote.
Previously accepted facts are removed only when a fresh source is authoritative and exhaustive for
the exact fact scope. Retention is reported as stale or a coverage gap rather than silently
restamped.

## Comparison boundary

models.dev's compact typed cost object and context tiers are useful for token/cache/audio discovery,
and LiteLLM's cost calculator covers many provider-specific counters and user-supplied custom prices.
Neither is used as the authority for this partition. Kmodels preserves first-party regional
variants, protocol channels, exact usage locators, successful-result aggregation, selector
provenance, and unit-checked subtraction in the price book itself. Conversely, LiteLLM or a gateway
runtime may collect live usage and compute a request total; Kmodels intentionally does not.

No cross-provider “same model” identity is introduced for comparison. DashScope prices bind only to
exact DashScope catalog identities, which keeps refresh deterministic and avoids an unmaintainable
semantic-family matcher.

## Presentation

The regional tariff for `qwen-audio-3.1-understanding` has an independent source-to-query
check. It reads the exact model row, region heading and USD-per-million-token column from the
official guide. The consumer must return the matching USD-per-token rational for audio input
and text output in both Beijing and Singapore, with the International deployment scope for
Singapore. A free-quota cell cannot establish a rate. A missing or ambiguous reviewed row
leaves publication verification inconclusive. See [incident evidence](../self-heal.md#incident-evidence-and-publication).

Model details show invocation mechanisms, only the dimensions needed to choose an applicable rate,
published meter/rate rows, observable usage fields when known, and compatible built-in search
rates. The UI does not calculate a total and does not expose training, storage, capacity procurement,
plan enrollment, or settlement topology.

Third-party catalogs such as models.dev and LiteLLM remain drift comparators only. Their flatter
rows can help reveal a missing model or changed amount, but cannot replace Alibaba's regional,
tiered, operation-specific first-party contract.
