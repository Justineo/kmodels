# Together AI

Status: implemented

## Offer boundary

[Shared ownership rules](../commercial-topology.md#offers-and-dimensions) govern this provider.

Standard and the documented Batch rate policy share the public Serverless usage relationship. Execution and endpoint geography qualify rates; Batch keeps successful-result-item accounting and never inherits synchronous source paths. Preserve exact source operation evidence in context mappings. Dedicated inference, commitments and estimated media quotes are not promoted into offers.

The source authorities and evidence limits below remain authoritative. Adapter keys such as
`sync`, `batch`, `usage`, and operation/model-specific labels describe extraction contexts;
`source_contexts` binds them to the published relationship and its conditions. They are not
additional user-selectable agreements. Migration preserves monetary facts, conditional accounting,
source revisions and independently charged subjects.

The [Serverless model catalog](https://docs.together.ai/docs/serverless/models) owns public
admission. Accept exact API model strings from the model tables. Regional rows with only a name need the Serverless library identity proof below. When Chat and Vision list
the same ID, retain one model and add image input from Vision. The dedicated catalog is a
separate product. The catalog is non-exhaustive and describes the shared Serverless API.
The organization column supplies the publisher label. Chat, Vision and Audio tables remain
required. Image and Video tables may be absent when the `Models` navigation has cards for
Chat, Vision and Audio but does not link to the omitted section. A linked media section must
resolve to a table, and any media section that is present must still parse. The catalog may
omit Embedding, Rerank and Moderation entirely; when present, these sections must contain
a valid model table or the documented no-model notice. An omitted section supplies no model,
route or price facts and does not establish that the product is unavailable.

The [lifecycle guide](https://docs.together.ai/docs/deprecations) qualifies current catalog
rows by exact API ID. A scheduled removal records deprecation, the announced date and an
explicit replacement when supplied. A matching entry in the completed Inference removal
history suppresses current routes and pricing while retaining the retired model record.
Fine-tuning removals are outside this Serverless scope. Active redirects add exact aliases
only when the target is admitted and the old identifier has no separate catalog row.
The [Messages](https://docs.together.ai/docs/inference/messages-api) and
[Responses](https://docs.together.ai/docs/inference/responses-api) support tables add routes
only for exact Serverless IDs. A per-row positive marker qualifies the older table. The compact
two-column table instead needs its explicit prose statement that all listed models support both
Serverless and Dedicated inference. Fenced examples and dedicated-only statements supply no
Serverless support. An unrecognized optional protocol table signals claim-local drift and leaves
independent catalog and price facts usable.

The optional authenticated `GET /v1/models` uses `TOGETHER_API_KEY`. Treat it as a scoped
inventory. It can fill a license label or a missing token context on an exact public match.
Context enrichment requires a token-based model type and a value greater than one. Media
inventory values do not establish a token context window. Account-only
entries and inventory pricing cannot define a public model or rate. A missing credential or
failed inventory leaves the public source independently usable.
The API is not an anonymous public catalog: it also returns Dedicated/scoped entries, omits
price denomination and exposes inactive-meter zero placeholders. Its JSON numbers can contain
binary floating-point artifacts in cached prices. Exact public IDs and currency-bearing price
evidence remain necessary; a successful API response alone does not make these values current
public tariffs.

The optional [Model Library](https://www.together.ai/models) overlay follows its bounded
public pagination and fetches Serverless cards for exact catalog IDs. Each index page and
card may use up to 2 MiB of HTML, including shared site markup. The 150-card limit and
the separate metadata and pricing bundle caps still apply. A card's displayed
endpoint must repeat that ID before it supplies a description or context-window label.
Reasoning tags and labeled modalities from the library and matched cards are recorded as
positive metadata. Rounded context
labels stay separate from exact token limits. The optional
[changelog](https://docs.together.ai/docs/changelog) supplies release dates from dated
Serverless launch entries for exact catalog IDs.

The primary pricing collector separately checks the public Model Library for Chat/Vision IDs
whose directory rows lack a cached rate and for US price labels absent from the Chat/Vision tables. It completes the bounded library pagination and fetches
only matching Serverless cards. For the cache supplement, pricing evidence requires the library's exact ID, the detail card's
same copyable endpoint and standard Together playground route, explicit per-million token units,
and ordinary input/output amounts matching the directory. A card can then fill the missing
cached quote without replacing published directory rates, adding another model, or transferring
the quote to a US-only endpoint. A disagreement in the ordinary quotes retains the cache amount
as raw, scoped evidence. The specific public card's positive quote is more precise than
the directory's omission and the overview's generic statement about unpriced caches.
The input binding consequently excludes the cached partition, preventing double billing. Failed
price-card acquisition rejects the pricing refresh through the existing retention boundary;
the independent metadata-only overlay retains its optional, claim-local behavior. Provider API
credentials are not needed for these price companions.

The public tables supply exact USD token rates and the listed audio duration and character
rates. Labeled standard and realtime transcription prices are distinct USD-per-audio-minute
rates. The realtime tariff uses the realtime execution selector, including for realtime-only
models. It has no synchronous response usage binding. Discounted Batch transcription uses the
standard amount for the same model. An absent or ambiguous standard rate on a discounted
model rejects the candidate. Cached input is an independent quantity where Together publishes a cached rate.
US-only token pricing joins a unique exact catalog label in the dedicated US table and
keeps its endpoint selector separate from the standard endpoint. When a US label has no
Chat/Vision row, require a unique exact name on a Serverless Chat library card, its literal API
ID and its own US tariff row. A dated deprecation qualifies that ID without transferring its
rates to the replacement. For example, Together's [US endpoint guide](https://docs.together.ai/docs/serverless/geo-specific-inference.md)
also lists `deepseek-ai/DeepSeek-V4-Pro-0813`. Standard quotes for such a model require
independent detail-card evidence with the matching standard playground, API ID and token units.
An absent detail card leaves the US quotes usable. A dedicated-only card, ambiguous name or
unmatched label cannot bind the regional tariff.

The [Serverless directory](https://docs.together.ai/docs/serverless/models.md) publishes an
exact USD rate per step-adjusted megapixel. Preserve it only with the image section's default
rate, above-default threshold and multiplier formula. The provider unit counts output megapixels
multiplied by the greater of one and the requested-to-default step ratio. A missing default step
count limits quantity calculation without changing that unit price. Keep the original quote,
including any step count. An image estimate or video example stays raw. The
[Seedance 2.0 card](https://www.together.ai/models/seedance-2-0) identifies the structured
catalog's per-video quote as an estimate. The dated per-second launch quote describes a
specific configuration and does not supply a current tariff across supported configurations.

Keep the directory's per-image starting amounts and size examples and per-video examples as
raw estimate terms. Preserve the plus sign, published resolution and duration when present.
Never infer missing settings or divide a video example by its duration. Unknown formats and
unverified megapixel formulas remain unclassified and enter source repair.

The [Batch overview](https://docs.together.ai/docs/inference/batch/overview) joins an exact
discounted audio ID to its Serverless per-minute rate. Its independently owned statement that
models outside the discount list run at standard rates also establishes conditional Batch token
prices for admitted Chat/Vision IDs. Exact discount-list membership selects the published multiplier;
other Chat token prices retain their standard amount, endpoint and cache partition. This tariff
rule does not claim that every model is accessible through Batch or set a positive model capability.
The standard and Batch rates
are extracted with separate source operation selectors and assembled as `usage` and `batch` extraction contexts, then combined into one relationship offer. Their canonical selection claims describe `request` and `batch` execution; mechanism
operation predicates are removed from rate applicability and retained in raw evidence. Endpoint
geography remains a price condition. Batch bills successful result items and the discount
excludes dedicated inference. The guide also establishes the audio translation route where
it names the model. Missing or changed default-rate/Chat-endpoint evidence removes only the
generic token-price supplement; the exact discounted audio rule remains independent. Media
estimates, unestablished Batch operations, provisioned throughput, dedicated capacity and
negotiated account terms are outside this source's commercial scope.
