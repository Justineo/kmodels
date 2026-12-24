# Microsoft Foundry

Status: current

## Offer boundary

[Shared ownership rules](../commercial-topology.md#offers-and-dimensions) govern this provider.

Public Foundry inference uses one admitted relationship per exact model/version subject. Sync, Batch and router rows are source contexts, not account-plan identities. Preserve deployment scope, endpoint geography, actual tier and conditional job/result accounting. Router downstream inference and independent services retain their exact composition. Marketplace enrollment, PTU, reservations, CCU conversion and private settlement remain outside admission.

The source authorities and evidence limits below remain authoritative. Adapter keys such as
`sync`, `batch`, `usage`, and operation/model-specific labels describe extraction contexts;
`source_contexts` binds them to the published relationship and its conditions. They are not
additional user-selectable agreements. Migration preserves monetary facts, conditional accounting,
source revisions and independently charged subjects.

## Boundary

The Azure catalog contains first-party documented model identities that can be invoked through a
Foundry inference endpoint. Pricing contains only public list rates attributable to an inference
request, a completed Batch item, or an exactly observable built-in request component.

The shared book → offer → term → variant model is used without Azure-specific topology. Azure
vocabulary is limited to source-native model IDs, meters, deployment scopes, regions, service tiers,
and usage signals.

The catalog does not require a model to have a currently resolved price. A missing price is local to
the model or offer. Capacity-only products, training artifacts, and infrastructure SKUs do not enter
the catalog merely because they appear in a broad marketplace or pricing page.

## Sources

| Source                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                      | Purpose and authority                                                                                                                                                                                                                                                 |
| ------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- | --------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| [Microsoft Learn models sold by Azure](https://learn.microsoft.com/en-us/azure/foundry/foundry-models/concepts/models-sold-directly-by-azure) and [partner models](https://learn.microsoft.com/en-us/azure/foundry/foundry-models/concepts/models-from-partners)                                                                                                                                                                                                                                                                                                                                                                            | Primary public model/version identity, operation, modality, limit, and API evidence. The official Markdown view expands the published tables.                                                                                                                         |
| Microsoft Learn lifecycle tables and Standard, Provisioned, and Batch deployment matrices                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                   | Lifecycle and deployment availability. Provisioned availability is a catalog fact, not an admitted request price. Each companion is optional; a missing companion retains its last verified facts.                                                                    |
| Anonymous `ai.azure.com` catalog API                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                        | Optional first-party supplement for exact identities already supported by the documented catalog family and for newer exact versions. It is undocumented, fill-only for documented tuples, never overrides documented lifecycle, and never blocks a provider refresh. |
| [Azure Retail Prices API](https://learn.microsoft.com/rest/api/cost-management/retail-prices/azure-retail-prices)                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                           | Current public consumption meters. A row is published only after a deterministic model/version and meter join.                                                                                                                                                        |
| [Azure OpenAI pricing](https://azure.microsoft.com/pricing/details/azure-openai/) and the [Foundry Models pricing index](https://azure.microsoft.com/pricing/details/ai-foundry-models/microsoft/)                                                                                                                                                                                                                                                                                                                                                                                                                                          | Public model-family list prices and request-attributable built-in tool rates. Discovered family pages are optional and parsed independently.                                                                                                                          |
| [Anthropic pricing](https://platform.claude.com/docs/en/about-claude/pricing.md), delegated by [Microsoft's Claude billing contract](https://learn.microsoft.com/en-us/azure/foundry/foundry-models/concepts/claude-models-billing)                                                                                                                                                                                                                                                                                                                                                                                                         | Claude token/cache rates in Foundry. Microsoft states that each call is first priced with Anthropic's published per-model token rates. CCU conversion, Marketplace discounts, and invoice settlement are outside scope.                                               |
| [Azure OpenAI Chat](https://learn.microsoft.com/rest/api/aifoundry/azureopenai/chat), [Responses](https://learn.microsoft.com/rest/api/aifoundry/azureopenai/responses), [Batch](https://learn.microsoft.com/rest/api/aifoundry/azureopenai/batch), [Embeddings](https://learn.microsoft.com/rest/api/aifoundry/azureopenai/embeddings), [media](https://learn.microsoft.com/azure/foundry/openai/reference-preview-latest), [Realtime](https://learn.microsoft.com/en-us/azure/foundry-classic/openai/realtime-audio-reference-ga), and [prompt caching](https://learn.microsoft.com/azure/foundry/openai/how-to/prompt-caching) contracts | Optional first-party accounting supplement. It establishes exact response, terminal stream-event, completed-job, and media-result fields from which a downstream request calculator can acquire quantities. It publishes no price and no runtime lifecycle.           |
| Authenticated Azure Location Models                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                         | Optional account-scoped confirmation of public model/version availability and capabilities. It may enrich an existing public tuple but does not publish subscription resources, principals, deployment names, private prices, or account-only identities.             |

The required public index and its fixed companions use Microsoft Learn's
`?accept=text/markdown` representation. The published page's canonical URL, source metadata,
and navigation establish continuity with the unavailable MicrosoftDocs repository inputs. The
combined sold-models page must contain exactly one `azure-openai` pivot and one
`azure-direct-others` pivot. Each group keeps its own service family; an absent, duplicate, or
unterminated pivot rejects the source. One expanded regional-availability page supplies Standard,
Provisioned, and Batch tables. Lifecycle and retired-model tables remain independent optional
companions. Historical repository bundles remain replayable, and the reviewed GitHub raw host
stays admitted for the accepted snapshot's provenance. Current acquisition uses Learn only. The
120–300 model guard is unchanged.

The undocumented portal and every pricing overlay are optional. Transport, page, or schema failure
therefore keeps the public catalog usable and retains the last accepted Azure pricing partition with
a freshness warning. Because the retained partition cites its accounting and retail-price sources,
those configured pricing-dependency sources stay in the published source records even when price
assembly fails; dropping them would make retained provenance unresolvable and incorrectly roll the
fresh catalog core back to the previous snapshot. A source that leaves the manifest, or a model
fact whose `source_refs` no longer resolve, still rolls the core back.

## Catalog mapping

- Preserve Azure's case-sensitive model ID and explicit version. A versionless public row and a
  versioned row remain distinct identities unless Microsoft publishes an exact relation.
- Exclude the superseded `claude-sonnet-5.5` spelling from retained catalog facts. Microsoft
  [corrected that documentation typo to `claude-sonnet-5-5`](https://github.com/MicrosoftDocs/azure-ai-docs/commit/7fead43dc377b21792e30269412f903a62e376c6).
  The corrected ID binds to the delegated Claude Sonnet 5.5 price row; the typo is neither a
  separate model nor a documented callable alias. Other omitted IDs retain the normal
  non-exhaustive-source behavior.
- Merge repeated exact tuples across catalog tables, deployment matrices, the optional portal, and
  authenticated inventory. Known public lifecycle wins over portal lifecycle; fill-only supplements
  cannot replace a known scalar.
  An omitted limit in another documented capability row cannot erase an already known limit.
  ARM location observations are reconciled as a complete group: missing values can be filled, but
  two distinct known values remain unresolved even if a third location repeats one side. This
  applies independently to descriptions, context/output limits, lifecycle, and each capability.
- Treat OpenAI, models sold directly by Azure, and partner/community models as service-family
  evidence, not as different identity namespaces.
- Derive tasks and endpoints only from explicit table types and endpoint text. The portal's
  `zero-shot-classification` task maps to the shared `classification` task, while other new
  unrecognized labels are reported and ignored locally; they do not reject the model row.
- The portal's `outputModalities: ["json"]` value is a structured-output capability signal, not a
  separate catalog modality. It is recognized without widening the modality vocabulary or
  treating the value as an unreviewed contract extension.
- Availability records deployment type and region. Standard, Batch, and Provisioned matrices may all
  describe a callable model, but only request-attributable usage rates enter pricing.
- Optional account inventory contributes only positive, non-secret facts to an existing public
  identity. Missing credentials or a failed region leaves public facts unchanged.

## Inference model ID pricing

The request's `model` value usually names an account-created deployment. Microsoft's
[endpoint guide](https://learn.microsoft.com/en-us/azure/foundry/foundry-models/concepts/endpoints)
and [deployment guide](https://learn.microsoft.com/en-us/azure/foundry/foundry-models/how-to/deploy-foundry-models)
define that routing alias separately from the catalog model/version. A default deployment name
that resembles a model ID does not establish its identity, version, deployment type or tariff.
Region, a date suffix and a Global/Data Zone-looking prefix cannot supply that missing association.

[Instant Access](https://learn.microsoft.com/en-us/azure/foundry/concepts/instant-models) is a
distinct public name-based path with no deployment requirement. Its preview is limited to West US 3;
bare names select the latest evergreen version and documented version suffixes permit pinning.
The public examples are not an exhaustive inventory. Existing deployments with colliding names
take precedence, so a raw name alone does not establish that the request used Instant Access.

The reviewed Instant Access guide, deployment comparison, cost guide and public price pages do not
establish a tariff association for that path. Sharing a global quota pool with Global Standard is
not evidence of equal pricing, and the deployment comparison explicitly excludes Instant Access
from its deployment-type table. Do not copy Global Standard rates or pick the newest catalog row
to fill that evidence gap. The current lack of an association is not a claim that Instant Access
is unsupported or has no price.

The Retail, public-page and delegated Claude pricing sources therefore emit explicit empty
inference-ID association sets. Lookup returns `unknown / unreviewed_id` for deployment names and
unmapped public names; ordinary model/version prices remain available with the shared unverified-ID
explanation. No account discovery, deployment wizard or protocol graph is required. Account
inventory and accounting-contract enrichment cannot create a public deployment-to-price mapping.
An eventual Instant Access mapping needs independently reviewed commercial scope and unambiguous
identity evidence; default names, global quota and numeric catalog rates are insufficient.

## Pricing mapping

All Azure parsers return the explicit source envelope. Public tool prices and accounting contracts
belong to their respective sources, independently of model observations; no selected model stores
these facts. A service-only result can be captured and replayed against the admitted catalog.
Source-specific model-count and public catalog requirements still apply, and model prices retain
their exact identity/version joins and pricing-source evidence.

### Request-cost input contract

Kmodels is a price book, not a request observer. The optional `azure-accounting` source publishes
the first-party data contract a calculator may consume; it does not intercept streams, persist
usage, detect retries, or reconcile an invoice.
Its acquisition contracts are independent source facts. They require no catalog carrier and do
not create a placeholder model observation.

Current exact acquisition paths are:

- Chat/Completions response usage for prompt, cached prompt, cache-write, completion, input-audio,
  and output-audio tokens. The same documented usage object is available from the terminal stream
  chunk when `include_usage` is enabled; that path is explicitly `terminal_only` because an
  interrupted stream may not deliver it.
- Responses response usage for input, cached input, output, and reasoning tokens. Reasoning is
  available as a breakdown but remains part of output unless a price source publishes a distinct
  meter.
- Batch job usage for input, cached input, output, and reasoning tokens. These are job aggregates,
  so the binding resets at `job`, not at a fabricated result-item counter.
- Embeddings response prompt tokens.
- Realtime `response.done` stream events: independent text/audio/image input and cached-input
  partitions, plus text/audio output partitions under `/response/usage`. The direct OpenAI GA
  reference owns these fields; similarly named Voice Live or agent SDK fields do not establish
  this contract. Terminal usage may accompany completed, failed, cancelled or incomplete responses.
  Each response is an `attempt`, rather than an entire session. Missing fields remain unknown.
- Image response text-input, image-input, and image-output tokens; generated-image array length;
  and the returned `quality` and `size` selectors.
- Conditional transcription and translation response duration, and successful video-result
  duration.

Accounting facts are endpoint-gated. A Chat locator is not attached to a model that only documents
Responses, and image, audio, or video locators are attached only to a matching model task. When
Azure publishes separately priced cache or audio input without independent cache-modality rates,
uncached text is calculated within one API family as
`total input - cached input - cache write - audio input`, floored at zero. Separately
priced text output is similarly `total output - audio output`. Each API family retains its known
calculation and only its independently verified input locators, even when that mapping is partial.
Chat and Responses remain separate acquisition methods; missing signals must be supplied by the
caller rather than filled with a field from another family.
The usage recognizer also verifies the declared field type and its reviewed direct or flattened
position. Retyped counters, contradictory duplicate properties, nested lookalikes for direct
fields, and duplicate schema headings withhold that mapping; recognized sibling fields survive.
The published [Chat schema](https://learn.microsoft.com/en-us/rest/api/microsoft-foundry/azureopenai/chat#openaicompletionusage)
separates the root usage counters from their detail schemas.

Quantity equations use only related meters in the selected tariff's currency, applicability and
published validity. A cache rate in one region cannot make another region subtract cached tokens.
If a related component covers only part of a broader input-rate scope, automatic acquisition is
withheld and the caller supplies the billable quantity; the known rate and semantic signal remain.
Token equations are not inferred from a related rate with a different billing unit.

Provider-owned audio, image and video cache meters participate in those same scope checks.
When a tariff separately prices cached modalities, aggregate cached/write counts cannot supply
the text-cache charge, and aggregate audio/image input cannot supply the uncached modality charge.
The total-input equation is also withheld: aggregate cached and audio counts may overlap.
The known prices and semantic charge bindings survive; callers supply independent billable
partitions for those aggregate protocols. Realtime-capable synchronous models instead use the
owned per-modality partitions: uncached input is that modality's input minus its cached subset,
floored at zero. Cache and output charges use their own exact counters. A separately priced cache
write with no corresponding native counter withholds that modality's input acquisition. Realtime
fields never supply Chat, Images or Batch quantities, and missing optional references cannot
remove a price or imply a zero counter. A disjoint region, currency or
validity remains independent, while partial overlap or incompatible units withhold acquisition.

Realtime extraction requires one owned `response.done` section, the matching typed event property
table and one strict JSON event structure. Duplicate document identities or declarations, quoted
examples, malformed JSON, and retyped or unsafe counters cannot establish acquisition. A drifting
field withholds only that mapping and emits the existing partial-input diagnostic, which can
admit repair even on unchanged source bytes. The example establishes field shape; its sample
values are never catalog usage or prices.

The current Azure contracts do not establish an exact response selector for priority versus
standard deployment pricing, a request/result field for region or deployment scope, a filtered
count of File Search or Web Search calls, a Code Interpreter session boundary, Model Router's
selected-model contribution, document-page counts, rerank search units, TTS billing characters, or
video resolution as one categorical field. Those rates retain semantic charge bindings without
`input_sources`; callers must supply the exact quantity or selector from their own configuration or
telemetry. Kmodels does not invent a JSON path to make a list price appear executable.

### Admitted offers

- `sync`: synchronous pay-as-you-go inference.
- `batch`: the distinct asynchronous Batch mechanism. Rates apply to the completed job's reported
  usage aggregate; enqueued tokens and quota are not prices.
- `router`: Model Router input markup. The response `model` selects the underlying model whose normal
  inference rates are additive.

Within an offer, retain only conditions that select or establish the applied rate: model/version,
region, deployment scope, served service tier, context tier, modality, operation, quality,
resolution and validity when first-party evidence supplies them. Equal prices are not
expanded into a synthetic Cartesian product.

Retail `effectiveStartDate` owns the tariff start independently of model release and observation
time, including historical exact ARM meter joins. Preserve its literal text in `raw_validity`
and map it to `effective_from`: dates retain date precision, and exact RFC 3339 datetimes normalize
to UTC through the shared validity contract. Missing starts remain absent; invalid non-empty
strings keep the affected quote raw with its known scope and amount. Structurally invalid rows
retain the existing row-local contract diagnostics. No end is inferred from another row, an
omission or snapshot replacement. `effectiveEndDate` remains raw evidence until its boundary
semantics are independently established. Adding a strictly future end timestamp to an
already active quote preserves current coverage only when the same model, native meter,
region, scope, literal start, unit, currency and amount still match. This check applies
only before that timestamp. A previously observed end changing or disappearing, or a
quote vanishing after the stated end, still requires investigation.

Exact cache-write TTL columns qualify variants of `cache_write_text`. Preserve 300/3600-second
conditions alongside region, deployment and context. No usage quantity is required for their unit
prices. Reviewed Azure accounting sources do not establish per-TTL response counters; this optional
acquisition gap does not justify splitting terms or suppressing known prices.

Explicit ShortCo/short-context and LongCo/long-context labels establish their respective native
context classes. A LongCo sibling alone cannot qualify an unmarked Retail price. For a unique
catalog version, the Azure OpenAI table can establish strict numeric bounds when both distinct
Standard prices match the unmarked and LongCo meters for the same region, deployment, unit and
meter with the same Retail start. Keep both observations and the Retail validity. The table's
`<272k` and `>272k` exclude 272,000 itself. Unrecognized context-length labels enter pricing
repair. Unmatched overlapping quotes stay conflicting. A model's context window or another
provider's threshold does not supply an Azure tariff bound. A Global Standard pairing
cannot disambiguate Data Zone, Flex or Batch quotes. A retained meter without a numeric
public rate remains outstanding in the publication audit.

The public price page's explicit Standard Pricing or Standard Processing header establishes
`service_tier=standard` independently of the deployment's Global Standard or Data Zone Standard
scope. On the Azure OpenAI page, the paired Pricing and Flex Pricing token columns establish
Standard and Flex separately. The explicit context-length rows place default processing under
Pricing alongside Priority Processing. Other unqualified price headers remain unqualified.
Delegated Claude rows retain their own prompt-length annotations before model
name normalization, including the inclusive 100K short band and strictly greater long band.
These boundaries count the full prompt, including cache reads and writes, as the owning pricing
page defines it. Malformed or unreviewed annotations preserve the known quote as raw applicability
evidence alongside valid sibling bands and the independently established Data Zone multiplier.

Normalized meters include input/output/cache token classes, embeddings, rerank searches, image,
audio, video, pages, requests, and duration units used directly by inference. A numeric rate remains
useful without a charge binding; a missing signal is local to that term.

### Request components

The Azure OpenAI pricing page can publish separate service books for components whose charged event
is observable from the proxied operation:

- Responses File Search tool calls;
- Responses Web Search calls when published;
- Code Interpreter sessions; and
- Computer Use token usage.

Persistent File Search/vector storage is excluded. An unknown row in the reviewed built-in-tools
table is retained as one bounded raw request-component fact; an explicitly identified storage or
capacity row is discarded rather than serialized as raw. When one Computer Use cell contains both
Input and Output regional amounts, each amount is classified from its nearest local label rather
than from the combined cell text.

An unclassified tool quote carries no `not_published` state: its literal amount is present while
the meter or denominator remains unresolved. Raw interpretation and commercial states are separate.

### Excluded commercial facts

The collector discards:

- fine-tuning/training jobs, checkpoints, graders, and training compute;
- fine-tuned-model hosting and other persistent hosting charges;
- PTU/provisioned capacity, Reservations, commitment plans, and spillover procurement;
- Managed Compute GPU/VM charges;
- hosted-agent vCPU/GiB runtime and persistent agent storage;
- standalone Agent Service, Content Safety, evaluation, and observability products unless a future
  reviewed source proves an exact separately billed event in the proxied inference protocol;
- Agent prepurchase/ACU plans, subscriptions, credits, balances, and allowances at account scope; and
- Marketplace enrollment, CCU conversion, private offers, MACC, invoices, taxes, and settlement.

These facts are outside the Gateway rate-book boundary, not unknown pricing. They do not appear in
canonical raw facts or website projections.

## Exact matching and conflicts

Retail matching is deterministic:

1. constrain the Microsoft product/SKU family;
2. match normalized ordered identity tokens and explicit version markers;
3. bind only an exact catalog version, an existing versionless tuple, or the sole verified public
   version when no differently versioned tuple is already known; and
4. infer a meter only when the native unit and a unique task/meter interpretation agree.

Cohere Retail `Embed` token SKUs explicitly distinguish `Img` and `Txt`. On a uniquely
matched embedding model these are embedding-token rates with separate image and text input
modalities. A native meter ID alone cannot transfer a price between catalog subjects.
For the exact `Microsoft Decision 1 1M Tokens` Retail meter, Microsoft's
[Foundry price table](https://azure.microsoft.com/en-us/pricing/details/ai-foundry-models/microsoft/)
places the Decision 1 tariff under input tokens and marks cached input and output unavailable.
Retail supplies each region, amount, start and meter ID. This mapping is specific to Decision 1.

Azure OpenAI Media's `Live 1 Gl`, `Live 1 DZ`, `gpt-live-1.1 Gl` and `gpt-live-1.1 Dz`
consumption SKUs publish the exact `<SKU> Unit` meter per `1 Hour`. The
[GPT-Live cost model](https://learn.microsoft.com/en-us/azure/foundry/openai/concepts/gpt-live#cost-model)
identifies the billed duration as the voice session, including silence. These rates use
`session_runtime` per hour with their native region and deployment scope. Backend model usage
is billed separately. WebRTC has a 15-second minimum. This mapping publishes the unit price and
makes no transport-independent claim about billed quantity or unrelated hourly meters.

In the [Azure OpenAI price table](https://azure.microsoft.com/en-us/pricing/details/azure-openai/),
the explicit `/hour` or `/1 Unit Hour` on Audio Models cells overrides the generic token header.
Retail corroborates the hour for Azure OpenAI Media consumption with an exact `<SKU> Unit` meter.
Use input audio duration for offline `gpt-transcribe` and billable inference duration for
`gpt-realtime-translate`, `gpt-realtime-whisper` and `gpt-live-transcribe`. No session clock or
response counter is implied. Unknown hourly audio rows stay unsupported. When replacing Retail
v14 or v15 capacity labels, compare the corrected units only for the affected model versions,
preserving the native meter, region, other conditions and validity checks.

The same page's Speech Models table charges Whisper by input audio hour and TTS
and TTS HD by million input characters for synthesized audio. Preserve each named
region. HD is part of the model identity. A speech hour is usage, not capacity.
Unrecognized unit labels on bound speech rows enter pricing repair.

For automated repair, bind public Retail observations from the accepted pricing compilation to
the matching source digest and extractor revision. Capture them alongside the current public
catalog and eligible previous models. Derive native meter keys from those observations during
replay. A scope lost for a still-visible owner
triggers source replay even on unchanged Retail bytes. Replay checks the complete baseline key
set and preserves the publication guard. Authenticated API responses stay outside this receipt.
The final merged catalog can contain additional retained identities and must pass its own check.

Unmatched version markers cannot qualify an older version or a versionless model. Use last
verified, non-retired public identities when the nonexhaustive catalog omits an entire model ID.
The prior identity must have provenance from a current, unchanged public catalog or supplement
extractor. A current identity, version or documented alias takes precedence over this fallback.
An unversioned SKU can keep its previously verified family owner when a nonexhaustive source
omits that tuple but still lists the same known versions. This requires the accepted Retail
source to establish the same native meter, Region and exact model ID. A new version, alias,
retirement or competing ID prevents this fallback. Independently versioned SKUs retain their
explicit binding.
If several already known versions make an unqualified SKU ambiguous, keep its
unique previously verified version only when the same native meter and region
still occur and that exact version remains in the current non-retired catalog.
This covers portal versions reappearing beside Learn versions. A new version,
competing spelling, conflicting receipt or different region blocks the fallback.
Read the rate and validity from the current row. The publication check still
rejects a lost meter, changed scope or unsupported validity transition.
Learn lists the Cohere Embed V5 families as `Cohere-embed-v5-Fast` and `Cohere-embed-v5-Pro`;
the registry capitalizes `Embed-V5` and identifies version 1. Retail matches a unique casing
variation of an established family when all current versions were already observed. An unversioned
SKU with the same accepted meter and region keeps its unversioned owner and exact stored spelling.
Competing spellings, aliases and new versions still block this join. The native product, SKU and
meter names distinguish Fast from Pro and image from text input. The opaque ARM SKU name can
differ (for example, `Embed V6 Glbl` for the V5 Fast image SKU). Historical pricing comparisons
recognize the earlier image-generation and embedding labels for these same native token meters.
Rates for a retained identity still come from the current Retail response and are published only
when the final core contains that exact identity.

The public pricing tables also require an exact tuple when a row names a specific version.
The Azure OpenAI page's `2024-0513` and `2024-1120` labels identify the matching GPT-4o
dates in Microsoft Learn. The `GPT-3.5-Turbo-0301` row names a retired version outside the
published catalog. The `GPT-Chat Latest 10142026` row names a version without a catalog tuple.
Neither row owns a versionless tariff for the family.

For an exact overlapping claim, authority is:

1. public Retail Prices SKU/meter for its exact model, region, deployment, tier, and validity scope;
2. a first-party price book: an exact Microsoft model-family row or an explicitly delegated
   provider price book, currently Anthropic for Claude.

Exact-version pricing takes precedence over a base-model fallback for that version.
For a single catalog identity, a Retail cache-only quote retains its own amounts
and regions while the public table can supply the missing text directions.
There is no
additional automatic winner between two conflicting price books at the same authority and binding
scope. The account-scoped ARM inventory collects model and availability facts without querying
Retail Prices. Its meter joins remain readable in historical bundles and sit outside the public
canonical pricing dependency set.

Different region, deployment mechanism, seller, tier, or validity is not a conflict. A conflict with
no deterministic winner withholds only the disputed rate and emits reconciliation evidence; valid
sibling rates survive.
Public-page and historical ARM parsing preserve unequal observations for the same price scope instead
of discarding them or keeping the last amount. Canonical public assembly retains a bounded raw
conflict with both amounts while preserving disjoint regional prices and readable meters.
Price amounts accept nonnegative decimal strings or finite nonnegative JSON numbers. Shared Azure
amount parsing expands numeric scientific notation with exact decimal operations and rejects
placeholders such as `Pending` before they can enter a numeric fact.

## Resilient refresh

- Retail Prices retries honor both `Retry-After` and
  `x-ms-ratelimit-retailPrices-retry-after`, taking the longer valid wait when both are present.
  A page that reports zero remaining requests delays its retry or continuation, using
  the same headers or the observed one-minute window when a wait is unspecified. Only the public
  pricing source spends this quota. A throttled page is retried in place, including the reviewed
  `Too many requests` body returned with HTTP 200. A cooldown beyond the shared request budget
  leaves the previous price partition in place. No partial page walk enters price assembly.
  A successful page's retry-after header alone does not request a sleep while requests remain.
  Remaining-request samples do not establish a global requests-per-minute quota; ARM and model
  inference quotas do not define this separate public feed's limits.
  Each page must report an item count consistent with its rows and an explicit next link or
  terminal null. Continuations preserve the reviewed API version, currency and consumption filter
  and advance by the number of returned rows. Missing or inconsistent pagination fails the source
  with contract evidence. The per-response manifest limit applies to each page. The complete
  bundle shares the decoded replay ceiling of 128 MiB, with at most 2,048 pages and a
  minimum work charge of 1 KiB per row. The parser enforces the same row cap. A short page
  or an exhausted budget never substitutes for the terminal marker.
- A pricing `source_unavailable` outcome can also wrap a parser rejection after a successful
  fetch. Inspect the underlying warning and replay the Retail parser before diagnosing transport.
  The public feed includes model SKUs absent from the documented catalog and versionless rows
  with multiple possible catalog versions. These remain unbound or ambiguous while recognized
  siblings can publish. Exact model/version joins with an unsupported meter or unit contribute
  bounded repair evidence. Ordinary catalog gaps do not enter repair on the basis of row volume.
  Azure OpenAI's compact GPT numbers (`54`, `55`, `56luna`, `61 terra`) and `ShCo`/`LoCo`/`Fl`
  labels are expanded only inside the OpenAI product family. Standard, Priority and Flex remain
  disjoint served tiers within synchronous inference; Batch remains a distinct rate condition. Microsoft's
  [Flex guide](https://learn.microsoft.com/en-us/azure/foundry/openai/how-to/flex-processing) and
  [Priority guide](https://learn.microsoft.com/en-us/azure/foundry/openai/concepts/priority-processing)
  establish standard processing as the default tariff and Flex as a Global Standard processing
  tier. This does not invent a context class for an unqualified quote. BFL's Flex identity is not
  a processing tier. Scoped `MM3.5` and omitted Llama `Instruct` suffixes still require a unique
  catalog identity. Competing base/instruct identities remain ambiguous.
- Compare the candidate's native meter, exact public subject, unit and applicability against the
  accepted Retail source observations. A same-scope amount update or a later effective price
  already in force can rebill the same meter. An unexplained missing scope, a future successor
  without a current rate, or missing accepted comparison evidence keeps the prior provider pricing
  partition stale with bounded examples for repair. Verified catalog retirement can remove a
  model's old quotes. When migrating from an extractor that accepted unknown compact versions,
  positive evidence from the same native row can disqualify its old binding. Absence from the
  Retail response supplies neither retirement nor a tariff end.
- A local Retail Prices failure can occur before any HTTP response: the observed local proxy
  path timed out during TLS, while the same public request completed directly. Diagnose curl exit
  code and phase before changing an extractor. Where direct access is verified and intended, add
  `prices.azure.com` to the local `NO_PROXY` configuration; the collector does not silently bypass
  configured proxies. This endpoint is public and does not depend on Azure credentials.

- The primary Microsoft Learn index is required. Its fixed catalog, lifecycle, and deployment
  companions are independently optional and retain last verified facts when omitted.
- The portal, Retail Prices, public price pages, Claude price book, and authenticated inventory are
  optional overlays. Their failure cannot reject the documented catalog.
- JSON collections parse row by row. A malformed row or new enum value is skipped or partially
  interpreted with a contract signal; recognized rows survive.
- HTML prices parse table, row, price cell, region, and meter independently. A malformed price cell
  cannot erase another model or tool rate.
- Delegated Claude pricing validates the semantic Foundry conversion and Data Zone contract, then
  locates rate columns by header. The Conversion row's owned `#model-pricing` link establishes
  continuity even when its visible label changes from "Claude API pricing" to "Model pricing".
  A foreign link cannot establish delegation; reviewed historical plain-text wording remains
  replayable. Prose/link changes and unrelated new columns do not invalidate
  readable model rows. A trailing numeric superscript on an exact `MTok` cell is a first-party
  footnote marker, not part of the amount; its presence does not discard the Claude Opus 5.5 row.
  An unreadable meter leaves the readable cells in that model row intact. The delegated schedule
  binds at `base_model_id` scope to currently offered, exact same-ID catalog versions, using the
  shared fallback-pricebook mechanism. It does not fabricate version-specific prices or fuzzy
  aliases, and exact version prices retain priority. A Data Zone multiplier is emitted only when
  all matching catalog tuples establish that deployment support. Microsoft documents
  [both hosting versions](https://learn.microsoft.com/en-us/azure/foundry/foundry-models/concepts/claude-models)
  and their common [per-model pricing basis](https://learn.microsoft.com/en-us/azure/foundry/foundry-models/concepts/claude-models-billing).
- The delegated price source also collects the bounded, optional
  [Fast guide](https://platform.claude.com/docs/en/build-with-claude/fast-mode.md). Its explicit
  Model/Fast mode model ID table owns the identity bridge to existing public Foundry IDs; the
  main price page owns exact Fast input/output amounts. Neither a `-fast` suffix alone nor the
  request's `speed` field establishes that bridge. A Foundry deployment fixes speed, and a standard
  deployment cannot be switched by that field. Unknown, duplicate or unavailable mappings withhold
  only Fast supplements while ordinary tariffs survive.
  Where the price page explicitly applies prompt-caching modifiers to Fast input, derive each
  cache amount from the same model's exact ordinary cache/input ratio. Preserve the 300/3600-second
  write alternatives and model-specific read multiplier; never assume a universal cache factor.
  Unreadable Fast input withholds only that input and its cache derivation; known output survives.
  US Data Zone uplift requires the exact Fast catalog identity's documented deployment support.
  Anthropic-hosted Fable/Mythos Fast rows do not acquire Azure-only geography from a sibling model.
- Dynamic pricing-family discovery has no minimum page-count dependency. A new family page may add
  exact prices but cannot widen identity matching.
- If an optional pricing dependency is missing, or the assembled Azure partition fails topology
  validation, publish the previous accepted Azure pricing partition as stale. Never mix a partial
  current price graph with retained siblings.
- Catalog/pricing publication remains crash-consistent; staleness and reconciliation stay in
  operational metadata rather than being hidden in displayed rates.

## Presentation

Model details show only applicable invocation offers, the dimensions that materially select a rate,
published meter/rate rows, and exact request components. They do not show plans, capacity,
training, storage, enrollment, or settlement. Known usage-counting parameters remain visible, but
the website does not ask for quantities or calculate a total.
