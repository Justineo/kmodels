# Meta

Status: current

## Offer boundary

[Shared ownership rules](../commercial-topology.md#offers-and-dimensions) govern this provider.

Keep exact callable Model API identities. The hosted API now runs only in Standard mode;
Contributor mode on Muse Code subscriptions is outside this catalog. Each admitted subject
retains its public usage relationship. Image, frame, audio and video quantities and streaming/file
behavior qualify terms. Text web search remains independent of included image-model search.
Partner deployments remain excluded.

The source authorities and evidence limits below remain authoritative. Adapter keys such as
`sync`, `batch`, `usage`, and operation/model-specific labels describe extraction contexts;
`source_contexts` binds them to the published relationship and its conditions. They are not
additional user-selectable agreements. Migration preserves monetary facts, conditional accounting,
source revisions and independently charged subjects.

## Boundary

The `meta` provider publishes models hosted on Meta Model API under the display name Meta.
The public Models page supplies exact callable IDs. Downloadable weights and Muse Code
subscription-only variants fall outside this catalog. Partner-operated Llama deployments
belong to the providers that operate them.

## Hosted pricing

The public [Models](https://dev.meta.ai/docs/models) overview establishes hosted media and Muse
Ember IDs.
The [Muse Wonder](https://dev.meta.ai/docs/muse-wonder#availability) and
[Muse Spark](https://dev.meta.ai/docs/muse-spark#availability) model pages own the exact hosted
reasoning IDs and modes. The [Pricing and rate limits](https://dev.meta.ai/docs/pricing-rate-limits)
page independently owns tariffs. The `meta-model-api` source reads these four public HTML
documents without authentication. Each document must expose exactly one main landmark; the parser
accepts the current `<main>` element and the historical `role="main"` region, and a missing or
duplicated landmark rejects the source for review.

- Muse Wonder and Muse Spark publish cached input, uncached input and output token prices.
  The current pricing page declares Model API Standard-only and Contributor mode
  subscription-only. The hosted availability rows and pricing columns must agree with that
  scope. Meta removed `muse-spark-1.3-contributor` and `muse-spark-1.2-contributor` on
  December 16, 2026; neither inherits a Standard price or aliases to a Standard ID.
  Historical two-mode evidence still replays separately identified Contributor models with
  their own prices and data-use terms. Rates are bound by the named mode column and the exact
  model availability and pricing declaration, never by column position or an ID suffix.
- The Models overview and pricing declaration must agree on the exact Muse Ember version IDs and
  their Standard-only scope. Each version owns its own cached input, uncached input and output
  token rates. Ember 1.0 applies the long-context column in full above 200,000 input tokens; the
  caller's context-token selector chooses between the `context_max_tokens` and
  `context_min_tokens` conditions. Ember 1.1 charges the same rate at every context length.
  The current pricing page lists only Ember 1.1's paid rates, with no published validity dates.
  When replaying the page with its reviewed launch notice, retain the free rates from
  December 8, 2026 (date precision) until 11:59 p.m. Pacific Time on December 15, 2026
  (exclusive) and the paid rates starting at that boundary. Both sets keep the notice as
  published validity evidence. An absent notice supplies neither a zero rate nor a paid start
  time; an unrecognized notice rejects the source for review.
- Muse Image pricing binds each returned-image quote to its exact model ID in the pricing table.
  The historical table without a Model column applies only when the overview lists
  `muse-image-1.0` alone. Both current quotes are USD $0.01 per returned image. The parity
  statement is a cross-check, not a price for an omitted row. The Muse Image 1 documentation
  explicitly excludes failed or safety-filtered images, includes built-in search, and treats
  response token counts as informational; those details are not inherited by Muse Image 2.
- Muse Voice Transcribe is priced per hour of processed audio, rounded down to whole seconds.
  Streaming and file transcription have the same price. Zero data retention has no premium.
- Muse Realtime Voice is a separate speech-to-speech model. The hosted overview's single
  Model ID row owns identity even when the rate-limit inventory omits it. The optional
  [WebSocket protocol](https://dev.meta.ai/docs/muse-realtime-voice.md) must name that ID
  in the session configuration before the linked session tariff can apply. An absent or
  ambiguous handshake withholds the price. The Standard session table quotes USD $0.02 per
  connected minute, metered per second from handshake to close including silence. Delegated
  model calls and search are separate charges.
- SAM 3.1 has separate per-image and per-video-frame rates. Video quantities are already-billed
  frames, including the 50-frame request minimum, rather than the raw clip's frame count.
  The model description exposes this minimum in the website; the unit price alone is insufficient.
- Text-model web search is an independent service rate per 1,000 queries. It is not attached to
  an arbitrary model row and is not part of Muse Image 1's separately included search.
- Muse Video pricing binds only to `muse-video-2.0` when the Models overview and Standard-only
  tariff declaration agree. The generated-video quote is USD $0.08 per second of requested
  duration, which the job reports. Audio tracks and reference images are included. The separate
  input-video quote is USD $0.08 per second of video sent to edit (`reference_videos`) or continue
  (`previous_video`). An omitted quote stays unknown even when the other quote has the same rate.

The parser emits exact-ID associations to the existing canonical model usage offers. Rates come
from the current tables or an explicit free-pricing notice; no rate is inferred from a related
family, partner, prefix or amount.
The website and portable lookup share these associations. An absent price declaration withdraws
that ID's association while preserving the independent catalog identity. An unknown pricing mode,
unit, duplicate media meter, new unreviewed hosted line or changed accounting rule rejects the
source for review. Association evidence links to the owning availability or overview section
and the Model pricing heading. The rate observations link to their individual pricing sections.

## Discovery and model metadata

The complete first-party `llms.txt` index supplies the model, API, billing and feature references.
The documented Models API exposes only ID, owner, registry creation time and optional client-specific
metadata. It has no tariff, modality, capability or model-limit fields. `MODEL_API_KEY` is its native
credential name; without a configured key, its authentication failure cannot establish account
availability. Registry creation time is not a model release date. The public hosted inventory and
owned model pages remain the global authority, and open-weight Muse Spark Open and Muse Glimmer
do not become Model API rows.

Model metadata is read from the overview's exact-ID tables and the owned Wonder, Spark and Ember
`At a glance` sections. It includes tasks, modalities, context and output limits, declared endpoints
and positive use-case capabilities. Optional Ember acquisition and malformed individual fields do
not reject unrelated identity or tariffs. Version-qualified effort ranges stay with the named ID;
the Spark 1.3 range does not establish effort support for older or historical Contributor IDs. Ember's
explicit range for every version applies to both IDs in its specs table. Spark's own versions
section warns of degraded audio understanding on 1.3; listing an accepted audio input does not
claim equal quality across versions. Unstated capabilities and release dates stay unknown.

## Usage contracts

Optional first-party endpoint Markdown and typed schemas own accounting fields independently of
prices. Response ownership follows the HTTP 200 JSON type or the SSE wire union, then the terminal
event and usage object. An unrelated schema or code example cannot establish a response counter.
Missing, duplicate or malformed companions withhold only their dependent mappings.

- Responses and Chat Completions expose total input, cached input and output counts for synchronous
  responses and complete terminal events. Reconciliation counts each protocol only when both its
  operation and schema documents are supplied; invalid or duplicate documents in a supplied pair
  still report a partial contract. Acquisition reports missing optional documents separately.
  The caching guide defines cached tokens as a subset of total input. Uncached input therefore
  subtracts cached input, floored at zero. A missing locator does not erase the known calculation
  or surviving locators; the caller supplies an unmapped signal. Optional or absent fields do not
  imply zero. Messages usage is not assigned either protocol's partition without its own semantic
  evidence.
- SAM's typed Responses usage owns `images_processed` and `video_frames_processed`, including the
  latter's already-billed 50-frame minimum. Synchronous and terminal SSE mappings use these counters
  directly; raw video frame count does not substitute for the billed quantity.
- For `muse-image-1.0`, the reviewed Images operations bind the returned-image quantity to the
  length of the `ImagesResponse.data` array. The operation examples do not establish the same
  counter for `muse-image-2.0`; its returned-image quantity remains caller-supplied.
  If neither operation document is fetched, the schema alone cannot map the quantity and the
  collector reports the missing documents as claim-local acquisition failures.
  If an operation document is fetched but no response binding
  can be verified, extraction reports a partial pricing input contract. Partial image events and
  token-usage fields do not add image or token charges. Conversational Responses image counting
  remains caller-owned because its output array mixes item types.
- Muse Video's overview establishes asynchronous jobs, and its tariff establishes separate
  generated and input video durations. The reviewed pages do not establish wire counters,
  quantity methods or rounding for either duration; those quantities remain caller-supplied.
- Voice transcription retains caller-supplied whole audio seconds. The native duration fields
  report milliseconds, including cumulative streaming progress; dividing by 1,000 alone would
  violate the published round-down rule. No such locator is advertised as billable seconds.
- Realtime voice uses the realtime execution offer and the session-scoped `session_runtime`
  meter. Callers supply `connected_seconds` for the socket, including silent time. Processed
  audio duration and transcript token counts cannot supply the connection clock.
- Text web search remains per billed query. A tool invocation or the number of search results
  cannot substitute for a complete billable-query count.

Ember 1.0's 200K condition remains caller-owned. Responses `input_tokens` can exclude reconstructed
stored history or accumulate adjusted usage over hosted-tool iterations, so it cannot establish
the model context used for the pricing tier. The preflight token-count API measures rendered
context, not billed usage; no unused endpoint dependency is added. Country access restrictions
describe availability, and a regional tariff requires separate commercial evidence.
