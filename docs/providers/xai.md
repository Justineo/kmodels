# xAI

Status: current

## Offer boundary

[Shared ownership rules](../commercial-topology.md#offers-and-dimensions) govern this provider.

Ordinary requests, Batch and live operation qualify the same public model usage relationship. Grok-4.7 therefore has one public model offer, with synchronous Standard/Priority and separately evidenced Batch branches; no Priority Batch combination is invented. Preserve endpoint availability, context, media and conditional accounting. Speech-to-text REST/streaming are operation conditions inside its service relationship. Other tools and the pre-generation violation charge retain independent service books and exact triggers.

The source authorities and evidence limits below remain authoritative. Adapter keys such as
`sync`, `batch`, `usage`, and operation/model-specific labels describe extraction contexts;
`source_contexts` binds them to the published relationship and its conditions. They are not
additional user-selectable agreements. Migration preserves monetary facts, conditional accounting,
source revisions and independently charged subjects.

## Boundary

The xAI partition contains only public first-party rates that an AI Gateway can
attribute to a direct generation request or its result. It is an implementation of the
shared canonical price model, not a separate xAI billing model.

Included:

- synchronous and Batch text inference, including cache read, long-context, region,
  and realized Priority variants;
- direct image and video generation, including published resolution, quality, input
  media, and duration components;
- Speech to Speech, Text to Speech, and REST/streaming Speech to Text;
- paid server-side Web Search, X Search, Code Execution, File Attachment Search,
  Collections Search, and Responses image-generation tool calls;
- the published pre-generation Responses usage-guideline violation fee.

Excluded:

- retained File and Collection storage or downloads;
- custom-voice creation, slots, account settings, ZDR, data residency, and rate-limit
  contracts;
- prepaid/postpaid balances, credits, invoices, negotiated discounts, and other
  settlement or procurement facts;
- consumer Grok subscriptions and partner-cloud prices;
- included or zero-price tool descriptions, undocumented PSTN candidates, and
  amount-unpublished context compaction.

Those excluded facts may matter to an xAI account, but they do not define the rate of a
proxied generation request. The collector therefore does not fetch or hard-code their
dynamic product documentation as a refresh dependency.

## Sources and identity

- The public Models page embeds `globalThis.__XAI_PUBLIC_MODELS__`. Statically extract
  this first-party payload; never execute it. It supplies public model/service identity,
  version, aliases, regions, capabilities, and exact fixed-point rates.
- The Models page's own navigation derives language model cards from each registry entry's
  native name. Fetch the Markdown cards under `/developers/models/` as bounded optional
  companions. Require the card's explicit model name to match its requested ID. An exact
  card lead supplies a missing description. A card title that maps to the same native ID
  can bind the exact title of a prose API launch announcement to the release notes' month.
  Fenced examples and sibling titles supply no release evidence. Card
  acquisition and extraction leave required-source evidence independent. When the registry
  exceeds the card request budget, skip card discovery for that observation.
  A fresh observation can omit a card-only description when its card is unavailable.
  Historical release dates follow the shared catalog reconciliation rules.
- The Models and documentation URLs can resolve from the original `docs.x.ai` address to
  the reviewed same-path successor on `docs.grok.com`. The complete `llms-full.txt` is about
  6.5 MB and fits within the existing 8 MiB source limit.
- The fixed `llms-full.txt` companion supplies the dedicated pricing section, release notes,
  lifecycle redirects, Batch and Priority terms, endpoint examples, Voice model IDs,
  and paid-tool semantics. `llms.txt` is only a link index and cannot replace the complete
  sectioned document; the missing pricing sections would discard provider-resource evidence.
- Only release-note entries that announce availability (`is [now] available`, `is live`,
  `is released`, `you can now use`, `generally available`, `early access`, `beta`) establish
  `release_date`. Retirement, redirect, pricing, and modality-update entries for an already
  callable model are revisions. A model documented only through such revisions reports no
  `release_date`, and its alias snapshot date stays the `updated_date`.
  The Chat Completions, Responses, and Speech to Text accounting contracts are read from their
  reviewed `/developers/rest-api-reference/inference/chat-completions`,
  `/developers/rest-api-reference/inference/responses`, and
  `/developers/rest-api-reference/inference/speech-to-text` sections.
- The dedicated pricing table owns a current public amount when its model and
  applicability match exactly. Conflicts with the embedded payload or Models summary
  are retained as warnings; they do not discard the model or unrelated rates.
  Language models with different fixed-point prices across public clusters retain one identity.
  Cluster observations alone do not establish a caller-selectable billing location or a mapping
  from an API hostname to that cluster. The reviewed endpoint tariff described below owns current
  text prices. A cluster's prompt image token quote cannot supply a public endpoint price.
  The long-context text input amount cannot supply an image quote either.
  Older or unreviewed layouts retain their cluster-qualified observations without
  admitting a direct inference-ID price association. Batch flags are cluster observations and do
  not split model identity.
  Conflicting intrinsic identity/capability fields across regions, or competing prices within the
  same region, still reject rather than selecting an arbitrary row.
- Optional authenticated model inventories are enabled by `XAI_API_KEY`. They are
  account-scoped observations and may enrich a matching public identity, but cannot
  create global presence or replace the public price book.
  Validate only consumed IDs, aliases, versions, modalities and context limits. Unused account
  price, registry timestamp, fingerprint and owner fields do not gate these independent facts.
  A 403 is an access failure, not an empty model list or evidence of unpublished prices. A console
  stopped at team creation likewise cannot establish an account-only inventory; collection does
  not create a team or change account settings to obtain it.
- Comparator catalogs and Azure, OCI, or Agent Platform listings are audit evidence only. Their
  identities and prices belong to their respective sellers.

Catalog and authenticated inventory parsers return the explicit source envelope. Public service
rates and accounting contracts belong to the source, independently of its model observations;
no model is selected as their storage carrier. Service-only results can be captured and replayed.
Services whose applicability names models still require the exact admitted model identities.

Optional `limit_details` uses `card_limits` from a unique owned `At a glance` table in the
sectioned companion. Service overview tables without model limit fields are outside this claim.
Its literal Model name must match one admitted public identity or unique
owned alias, and the table's API links must resolve to reviewed operation references.
An absent identity is expected when its exact model overview explicitly says API access
is limited to selected enterprise teams and other teams will not see the model, as for
`grok-5-beta`. The card does not admit the model or publish its limits. A beta label alone
does not explain a missing identity, and ambiguous matches still signal. A missing
unqualified `api_endpoints` summary does not erase that independent, explicitly scoped declaration.
`No text output limit` becomes `no_separate_cap` for `text_output_tokens` with the exact bound
endpoint. The inspector can annotate Maximum output while the finite context window remains
independent. Ordinary request defaults, including the Responses reference's visible-output
default, are not emitted as model maxima. In the absence of a model table, a model-specific
API launch can independently establish the absence of a separate text-output cap. Match the
exact launch heading, availability statement, output claim and corresponding overview or
model-page link. That statement has model scope and no endpoint attribution. Omitted limits remain unknown.

Evidence identifies the actual Models page and complete `llms-full.txt` body with its exact native
section locator and original observation clock. It does not label the full-document hash with an
individual model-page URL. Duplicate, unrecognized or unavailable declarations withhold only this
claim observation; identity, ordinary metadata and independently known tariffs survive. This does
not enable source-wide omitted-fact retention.

Preserve the structured `version` as identity. Dated aliases are evaluated at the
observation time. A dated release-note statement of completed shutdown must match its exact
slug heading and month. An absent slug can then remain as retired with no inferred version or
current tariff. Live inventory and explicit redirects take precedence over this fallback.
Exact retired IDs that still redirect remain separate legacy rows. Each
redirect resolves independently, so an unresolved target affects only its own legacy row.
The [November image retirement guide](https://docs.x.ai/developers/migration/imagine-image-quality-nov-2)
establishes `grok-imagine-image-quality` and the existing `grok-imagine-image-pro` redirect to
`grok-imagine-image-2.0` at Low quality on the direct image generation and edit routes.
Only the legacy redirect binds Low and the global endpoint. A concurrent active version
retains its own price conditions. Preserve resolution and input-image charges and require
separate evidence for Batch. The guide publishes a date without a time zone.
Collection admits the new prices from observations after that UTC calendar date as current
snapshot evidence. Historical lookup still requires a verified start instant.
The model inventory admits the public
Realtime identities and transcription engine IDs from the owned Speech to Text `Model Selection`
table and REST route. The engine has no inferred model-specific rate: STT remains a separately
metered provider resource, so admitting an engine cannot duplicate that tariff. Internal service
configuration labels alone do not establish additional TTS/STT model identities.

The same source owns optional Responses effort and exact API cache-mode claims. For Responses
effort, the named reasoning summary row must agree with the public language-model registry's
options and default, and an owned Responses request or a named text-generation route must bind
the exact model. An explicit model-specific fallback, including a parenthetical note, is shown as
a qualification: the guide says Grok 4.5 treats `"xhigh"` as `"high"`, so `xhigh` is not a
distinct effort level for that model. Multi-agent controls describe a
different effect and are not part of this claim. The registry alone cannot establish Chat
Completions effort.

The cache guide's automatic-prefix declaration names the Grok API (also documented as the xAI
API). That declaration and language-model support are joined to exact Chat Completions or
Responses requests in the `x-grok-conv-id` and `prompt_cache_key` sections, respectively. The
fenced curl request must use the exact route on `api.grok.com` or `api.x.ai` and name the
model. An API suffix on the heading does not establish the binding.
A routing hint alone does not establish caching, a cache object mode or a hit. These facts use
the complete source documents' URLs and hashes. Conflicting effort options withhold detail for
the affected model and leave independent pricing, cache and identity observations available.

## Tool-calling evidence

The [Models page](https://docs.x.ai/developers/models) payload's
`features.functionCalling` supplies the existing language-model `tool_call` indicator.
It does not establish arbitrary client-function support across APIs. The
[Multi Agent guide](https://docs.x.ai/developers/model-capabilities/text/multi-agent)
explicitly excludes client-side function calling and custom tools for that variant while
supporting built-in tools and remote MCP; it also excludes Chat Completions and directs
requests to Responses. This narrower evidence qualifies a category and API, rather than
redefining the legacy indicator or justifying a scalar flip from its native positive value.

The guide's request model IDs resolve only to an exact public model ID or a unique official
alias. A model-name prefix cannot extend this scope to sibling models or Voice services.
Absent or ambiguous identity evidence cannot establish a scoped request capability. Preserve
the language and Voice mappings independently, and require category-specific evidence for a
consumer that needs to configure tools rather than display the coarse flag.

## Direct inference ID pricing

The public source emits exact current model IDs and concrete aliases as associations to existing
model offers. It does not synthesize dated or `-latest` spellings from naming conventions. Reviewed
retirement redirects retain their own legacy identity and effective date. Competing structured
alias and redirect identities remain ambiguous, including when only one identity has a reviewed
endpoint tariff; selecting an offer cannot resolve that identity conflict.

Regional, Batch, Priority and tool-cost headings allow changes in capitalization. Each heading
must still be unique at its expected depth and its contents must establish the same contract.
The dedicated Pricing page's **US Regional Endpoint Pricing** section owns the billing endpoints,
eligible model IDs, and premium. Global text amounts come from its exact model/context rows.
The US endpoint applies the independently published multiplier to those token prices, including
realized Priority variants. Do not infer this association from similar cluster names or equal
amounts. Internal cluster names are absent from these prices and their lookup controls. The user
selects Global endpoint or US endpoint only where it changes price applicability. Endpoint URLs
remain exact values in the exported conditions.

Synchronous and Batch rates retain disjoint execution conditions within one relationship. Global Batch requires positive model availability
and the published discount rules. US Batch applicability has not been established and supplies no
candidate. Requested Priority is not a substitute for the realized response tier. Context length
and endpoint remain separate conditions; none is inferred from a model ID without an owned rule.

The Regional Endpoints guide explicitly assigns image and video APIs to the global endpoint.
Only captures that also name the voice API establish that assignment for Speech to Speech.
The model tariffs retain resolution, quality, input-media and Batch conditions. Cluster duplicates
collapse under the documented global endpoint. An incompatible endpoint has no applicable price. This claim refreshes independently of the text endpoint premium. Speech to
Speech exposes its audio-duration and text-input-event tariffs together: the event identifies the
billable quantity and does not require an operation selector to view its rate.

Known limits: the reviewed text endpoint table establishes text input, cached text, and text
output rates. Cluster-specific image-input token fields do not establish endpoint prices and are
not copied into those offers. Text models without aligned public context rows retain their
ordinary catalog prices but have no direct ID price association. Independent TTS/STT and tool
tariffs remain service books. Missing or changed endpoint evidence withdraws the affected direct
associations even if older catalog identities or prices survive; optional protocol and
release-note sections do not gate independently established prices. Public Grok Build rows
establish its synchronous text rates, while its unflagged Batch availability remains unknown.

## Resilient collection

Unknown additive fields are accepted with an `unknown_field` signal and do not trigger
unchanged-body repair. Unknown consumed model categories, feature tags, resolution attributes,
and optional API inventory values retain their contract signals. Recognized rows and
rates continue to refresh. Unknown model categories are not guessed into the catalog;
they remain visible for review.

Malformed required identity, invalid required price values, or a recognized row that no
longer satisfies its semantic schema remains a row-local signal where possible. A
claim-specific prose/table drift suppresses only that claim. It must not reject the
provider or erase sibling model, lifecycle, capability, or price facts. Item-count
bounds still protect against an empty or obviously truncated primary catalog.

Resolution and quality values are source-owned strings with bounded structural
validation rather than a closed provider allowlist. This lets new published choices
refresh mechanically while preserving their exact applicability.
The UI payload's `defaultQuality` and `supportedQualities` are recognized metadata;
prices still come from the explicit resolution/quality tariff rows. A display default
does not choose a caller's requested or realized output quality. Video `rateLimits` is
operational metadata and does not qualify a public unit price.

## Shared price projection

- Text Chat Completions and Responses share the public usage offer. Streaming and
  response retrieval are delivery behavior unless xAI publishes a distinct rate.
- Batch is an execution condition with independently evidenced rates. Explicit per-model, per-region `batchEnabled` flags own
  availability. A published exclusion list is a fallback only for unflagged rows; a guide that
  delegates eligibility to model pages leaves those rows unknown. Published discounts apply to
  exact listed text models and token types. Media Batch prices additionally require the independent
  published standard-rate rule. Availability alone cannot create a tariff.
- Priority is a synchronous rate condition selected from the realized response
  `service_tier`, not a separate capacity product.
- Base text price fields explicitly own xAI's native `default` tier before assembly, including
  their context bands and independent of a Priority quote. The provider contract equates `default`
  with Standard processing. Commercial topology partitions Batch and projects the served-tier
  dimension; it cannot add a missing default predicate or an unobserved vocabulary value.
  The commercial selection projection normalizes this evidenced native `default` value to
  canonical `standard`, returning the original native selector for exact unit-price selection. Priority
  remains a distinct observed class; this does not create a global Fast/Priority alias.
- Image and video books use direct and, when supported, Batch execution conditions. Output resolution,
  quality, and duration select rate variants; input media components remain additive. The
  unqualified summary is a consistency check against the explicit resolution rates, not an
  additional tariff or an assertion about the default resolution. A matching published tier is
  consistent regardless of list order. Deprecated `imagePrice` neither supplies prices nor
  invalidates a model whose resolution tariffs remain readable.
- Speech to Speech is a model-bound public relationship with realtime execution. xAI publishes one audio-duration
  rate rather than separate input/output audio rates, plus a per-text-input-event rate. An exact
  `Deprecated` suffix on a pricing row changes neither its ID nor its still-published numeric rate.
  The audio-duration row accepts the current layout without the redundant `audio` word before the
  line break. The minute amount and text-input-event amount remain separate charges; the adjacent
  hourly equivalent is not charged again.
- TTS and STT tariffs are provider-resource books. The optional STT model selector does not scope
  the public price rows, which distinguish REST from streaming mode. These remain distinct operation conditions
  because their published rates differ; the partition does not turn shared service prices into
  engine-specific model rates.
- Each paid server-side tool is a provider-resource book. A Responses endpoint alone does not
  establish support for every built-in tool; no text-model compatibility list is inferred from it.
  The Voice guide's explicit tool support can establish Voice model references. The partition
  does not repeat references as `compatible_with` relations. The model rate and each separately
  billed tool quantity are additive.
  X Search's current table charges separately per fetched post (including parent and quoted posts)
  and fetched user profile. These use distinct provider resources and item quantities; a successful
  tool-call counter cannot substitute for either quantity. The legacy per-call layout remains
  supported only when that rate is actually published.
- The image-generation tool reuses the exact Imagine model named by its dedicated tool guide,
  resolved against an existing public catalog identity. The dedicated pricing table must also
  delegate `image_generation` to Image API rates. The current guide's "latest image models" and
  older "latest Imagine image models" declarations establish the same exact-ID bridge; neither
  names an inferred family. Missing identity or price delegation preserves the independently
  published service as unknown, with raw evidence, instead of dropping it or copying unrelated
  prices. Synchronous tool prices never inherit the source model's Batch variants.
  The current guide identifies completed calls and their base64 `result`; it still lacks the
  complete per-request filtered count and effective resolution/quality needed by the reviewed
  quantity contract. Those quantities and selectors remain caller supplied.
- The pre-generation violation amount is normalized and displayed, but stays unbound
  until a stable request/result signal distinguishes that outcome.

No xAI offer contains settlement, enrollment, account-resource edges, storage,
allowances, or commercial-plan topology.

## Charge signals

The source maintains 31 reviewed, field-local accounting contracts. REST fields must belong
to the unique documented operation's Response Body, have the expected numeric/string/array type,
and retain their exact parent chain. The method and path identify the operation, either in
the level-two heading or on a standalone inline-code line immediately below a descriptive
level-two heading. SDK counters require their owned token-usage sections; billable tool
categories additionally require the successful-call map and category table. Those two SDK
headings may vary in capitalization; token counter headings and category rows still match exactly.
Fenced examples, request lookalikes, duplicate owners, and unrelated mentions cannot establish
these facts. A missing consumed field suppresses only its locator, with a local diagnostic.
Deliberately unsupported coverage is not a recurring contract failure.

The compiler binds an endpoint-specific method only to a model with positive evidence for that
route. Quantities without an established acquisition path remain caller inputs. Text prices use
provider-owned uncached text, cached text, and text-output quantities; an aggregate input or output
quantity cannot silently satisfy a Text quote.

| Surface                    | Reviewed acquisition                                                                           | Calculation and limits                                                                                           |
| -------------------------- | ---------------------------------------------------------------------------------------------- | ---------------------------------------------------------------------------------------------------------------- |
| Chat Completions           | prompt text, aggregate cache, prompt image, completion, reasoning, total prompt, realized tier | uncached text = prompt text − cache only for text-only input; output = completion + reasoning                    |
| Chat streaming             | the same counters, with the documented terminal usage chunk                                    | missing terminal usage remains unknown                                                                           |
| Responses                  | aggregate input/cache, output, realized tier, fetched X posts/profiles                         | input − cache and cache-to-text mapping only for text-only models; output is direct                              |
| xAI SDK agent              | cumulative prompt, cached prompt text, prompt image, completion, reasoning                     | text cache/image are distinct; output = completion + reasoning; cumulative prompt is not a context-band selector |
| Direct image generation    | owned successful output `data` array                                                           | count returned images; request input count and effective resolution/quality remain caller supplied               |
| Direct video generation    | owned successful polled result's `video.duration`                                              | generated seconds; request media and resolution remain caller supplied                                           |
| REST Speech to Text        | owned numeric `duration` response                                                              | processed audio seconds                                                                                          |
| Per-call server-side tools | successful SDK Web Search, Code Execution, and Collections Search categories                   | attempted calls cannot substitute for successful billable calls                                                  |
| X Search                   | Responses `usage.server_side_tool_usage_details.x_posts_fetched` and `x_users_fetched`         | distinct item quantities, including nested/thread posts and repetitions; never substitute X Search call counts   |

Chat completion tokens exclude the separately reported reasoning count; Responses output tokens
already contain reasoning. These endpoint-specific formulas must remain distinct. Chat's text
counter includes cached and uncached text, but its cache counter has no documented modality split.
For multimodal models, aggregate cache is therefore not automatically mapped to Text prices.
The SDK's explicitly named cached-text counter remains usable.

Long-context selection uses a request's total prompt/input count, including cache, rather than
the uncached charge quantity. Cumulative SDK agent prompt tokens cannot select one inference's
context band. Priority uses the realized response tier. When the owned response field explicitly
equates Fast and Priority, a source-qualified contract projects `fast` to the existing `priority`
value through the shared categorical map. Losing that equivalence leaves ordinary tier fields
usable without retaining the alias.

The catalog specifies acquisition metadata and closed calculation graphs; it does not collect a
runtime ledger. A calculator selects one complete method per quantity, rather than adding
alternative methods together. Array length, sum, and floor-at-zero subtraction cover the reviewed
formulas without executable expressions or a provider-specific calculation engine.

## Deliberate unresolved inputs

- Batch usage fields are not inherited from synchronous schemas or guessed from prose describing
  result wrappers. Batch prices remain available with caller-supplied quantities.
- SDK uncached prompt text, realtime accepted/emitted audio durations and billable text events,
  TTS billing characters, streaming STT duration aggregation, accepted image/video input quantities,
  and effective media selectors lack the reviewed exact extraction contracts needed for automation.
  They retain semantic quantities or known formulas, without invented provider-field paths.
  The current STT guide does publish a terminal `transcript.done.duration`, but multichannel mode
  emits one final event per channel. That is not a proved aggregate billable duration. TTS bills
  original submitted text even when `replace` changes the spoken text, and timestamp
  `graph_chars` can describe that replacement text. Neither audio duration nor timestamp characters
  substitute for the original billable character quantity, whose exact counting remains unbound.
- File Attachment Search has a successful-call rate without a reviewed returned category counter.
- Multimodal Responses input has no documented text/image partition; aggregate cache cannot establish
  the Text cache quantity. Explicit SDK text-cache and output methods remain independently usable.
- The image-generation tool's completed output count and effective quality/resolution remain caller
  supplied. A generic `result` mention does not establish an array count or a successful outcome.
- The pre-generation usage-guideline fee lacks a stable documented response/error discriminator.
- The billing endpoint is a caller-supplied request fact. Internal cluster names are not equivalent
  to that endpoint. Missing terminal stream usage cannot be reconstructed from partial content.
- The May retirement guide explicitly owns Pacific noon. The extractor resolves that local time
  through `America/Los_Angeles` rules, compares observation instants, and publishes the same exact
  activation instant on redirected prices. A missing or changed time declaration withholds that
  interpretation rather than silently selecting midnight.
- `cost_in_usd_ticks` is downstream verification evidence, rather than a quantity or selector for
  reconstructing a published rate. Invoice and account settlement remain outside the price book.

A downstream calculator must retain the offer, snapshot, accepted request, successful terminal
result, and applicable quantity method. Kmodels does not own request lifecycle detection, stream
completion, ledger persistence, or invoice settlement.
An exact native model card may supply its own introductory product description when the title
names the subject of the opening sentence and the identity table matches the model ID. An alias
alone does not transfer that description.
