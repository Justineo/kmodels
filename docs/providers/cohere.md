# Cohere

Status: current

## Offer boundary

[Shared ownership rules](../commercial-topology.md#offers-and-dimensions) govern this provider.

Retain one public hosted-inference relationship per priced model. Published existing-customer eligibility qualifies access to legacy rates; it does not itself prove a separately enrolled contract. Model-specific free access remains a price state. Trial balances, Model Vault and Fixed/Flex commitments are excluded; Batch and Embed Jobs do not inherit online prices.

The source authorities and evidence limits below remain authoritative. Adapter keys such as
`sync`, `batch`, `usage`, and operation/model-specific labels describe extraction contexts;
`source_contexts` binds them to the published relationship and its conditions. They are not
additional user-selectable agreements. Migration preserves monetary facts, conditional accounting,
source revisions and independently charged subjects.

## Boundary

Cohere contributes only public rates for Cohere-hosted inference that an AI Gateway can attribute
to one request or result. The canonical partition contains model books with one hosted-inference
offer, exact rate terms, applicability variants, semantic charge bindings, and provider-documented
quantity methods. Kmodels is the price-book layer: it publishes which observations a cost service
must capture, but it does not observe requests, detect interrupted streams, aggregate usage, or
reconcile invoices.

The following Cohere products are outside the rate-book boundary and are neither normalized nor
retained as raw commercial facts:

- general trial-key plans, rate-limit allowances, account enrollment, credits, invoices, and
  settlement;
- Model Vault instances, Fixed/Flex commitments, encrypted capacity, and private deployments;
- training, customization, stored datasets, downloaded weights, and licenses; and
- North, Compass, and other application or orchestration products.

Model-specific Cohere-hosted access explicitly published as free remains an exact model offer.
General trial-key usage does not create a second free offer for every model. A Model Vault or
contact-sales alternative does not turn an otherwise unknown hosted inference price into
`custom_quote`.

Public legacy token prices in the FAQ are admitted with `account_eligibility=existing_customer`.
They remain request rates, qualified by the provider's explicit access restriction; collecting
these amounts does not collect account enrollment, private contracts, or settlement. The local FAQ
container must establish the existing-customer condition, and the exact dated model label must
resolve uniquely. Missing eligibility, ambiguous aliases, nightly variants, and retired models
never inherit these rates. A separately published public model rate, such as the Aya Expanse API
rate, remains independent.
“Free until rate limits” is an exact zero request rate for the named API path: reaching the service
limit rejects further requests rather than selecting a paid fallback. The limit itself is not a
price-book allowance.

Batch and Embed Jobs remain catalog endpoint facts when first-party model documentation names them.
They do not receive price books until Cohere publishes an exact amount, an explicit same-price rule,
or another exact non-numeric price state. Absence of a separate price is unknown, not
`not_published`.

## Sources and identity

Use the individual dated release notes for Command A Vision, Reasoning and Translate. A
first-party launch article can also establish a hosted release when its launch-day API
availability statement links to the exact model in the Cohere playground and its own
publication metadata supplies the date. A weights release alone cannot date an API endpoint.

- The public Models overview at `https://docs.cohere.com/docs/models.md` discovers Cohere model
  pages. Its relative links resolve against the overview page, while legacy absolute `.md` links
  remain supported. Only same-origin `/docs/` and default `/v2/docs/` document paths are admitted;
  their HTML views feed the existing card parsers. Discovery and parser replay share the same URL
  resolver, so versioned transcription cards remain visible. Query strings, fragments, credentials,
  other API versions and external links are excluded; document/model count guards remain unchanged.
  The maintained Models overview, exact cards, deprecations, release notes, and API
  references establish model identity, lifecycle, tasks, modalities, endpoints, and limits.
- `https://cohere.com/pricing` is a separate required pricing overlay. Its embedded structured
  model records establish token, embedding, rerank-search, and explicit model-specific free prices.
  Each newline-delimited record in its Next.js RSC stream is decoded independently.
  Separating it from the model bundle lets catalog identity advance when pricing transport or
  structure is unavailable while the last accepted provider pricing partition remains intact.
- `https://docs.cohere.com/docs/how-does-cohere-pricing-work.md` establishes the pricing meters and
  that `billed_units`, rather than generic token totals, are the billable usage counters.
- Chat V2/V1, their streaming references, Embed V2, and Rerank V2 establish endpoint-local
  response fields. The model source explicitly owns `pricing_inputs` in addition to catalog and
  model-card pricing facts. The authenticated `/v1/models` inventory is optional, account-scoped
  corroboration and cannot create global models, prices, or accounting contracts. Enable it with
  `COHERE_API_KEY`.

The paginated Models API and its model-detail counterpart expose the same model metadata schema,
without public tariffs. Its positive `features` values supplement exact public matches: `tools`,
`json_mode`/`json_schema`, `reasoning`, `citations`, and `vision` establish their respective
capabilities or image input. Missing, null or empty features remain unknown rather than false.
Malformed feature containers or entries are local to this field; recognized positives, endpoint
metadata and limits survive independently. Unconsumed sampling/tokenizer metadata and new feature
names do not become pricing policies or additional refresh dependencies.

The root `llms.txt` directs discovery to version indexes. The current default version's complete
documentation directory is `/v2/docs/llms.txt`; `/v2/llms.txt` can return only a landing-page stub.
The linked OpenAPI entry point can likewise return a directory linking separate version schemas.
Follow those first-party links rather than interpreting a successful landing response as a complete
inventory. Aya Expanse, Aya Vision and Tiny Aya detail tables currently repeat limits already owned
by the model overview; they add no consumed claim requiring another collection dependency.

Each Cohere parser returns an explicit source result. Accounting contracts belong to the model
document source's `pricing_inputs`, independently of the presence or ordering of any model row.
The separate public-price overlay retains its own source identity. Compilation captures the
source-level contracts once; it does not attach them to a catalog model as a transport mechanism.

The indexed Parse overview exposes its exact ID in `Latest model`, rather than the normal `Model ID`
card. This label is accepted only on `/docs/parse` with one `parse-v...` value. Its linked, separately
reviewed Parse API reference establishes `POST /v2/parse`. The current API accepts document images;
PDF/PPT statements in the broader model overview do not expand this endpoint's supported inputs.

The Embed Jobs and Generate V1 references may link to general model documentation from the request
body's `model` field instead of listing IDs. These links do not establish model support. Without an
inline list, Embed Jobs is bound only to model rows that explicitly link to that endpoint, and this
Generate reference binds no models.

Callable IDs come only from labeled Cohere model fields or the exact documented Command A card
correction. That correction requires agreement between card title and path, one exact SDK ID in an
official release note, and a separate path-matching card for the incorrect ID. Price matching uses
one exact model ID, one documented alias, or one unique normalized product label; it never uses
family inheritance or fuzzy matching. Model-card rates use catalog evidence; central price-book
rows use the stronger price-book evidence class. Central numeric quotes carry that precedence
through canonical assembly: a conflicting card quote is retained as informational superseded
evidence only when the central quote covers its exact applicability and validity. Missing central
components keep the independent card amount; ambiguous or contradictory central products cannot
override card evidence.

## Pricing mapping

- Generative input and output amounts map to `input_text` and `output_text` per token.
- Embed text and image amounts map to `embedding` per token with a modality applicability condition.
- Rerank amounts map to `rerank` per Cohere search unit. One search unit is the source-native billed
  unit and is not rewritten as an ordinary HTTP request.
  Rerank 5's public Cost rows instead charge per million input tokens. The Rerank V2 response
  binds token-denominated rates to `meta.billed_units.input_tokens` independently of search units.
- Parse's structured `Cost` row with `overridePer: "1K pages"` maps to image input per thousand
  pages with operation `ocr`. Its ID is joined through the existing unique normalized identity
  rule. Rendered Model Vault instance prices remain excluded.
- Retired models receive an exact `not_applicable` disposition and retain no current hosted rate.
  Missing prices for current models remain unknown; absence never means free.
- Responsive copies of the same structured pricing product must agree. A disagreement removes only
  that product payload and records a local conflict; other products and card rates survive.

Bindings use Cohere's billed counters, not the similarly named generic token counters. The source
publishes the following exact acquisition contracts:

- Chat V2: `response.usage.billed_units.input_tokens` and `output_tokens`;
- Chat V2 streaming: terminal `message-end.delta.usage.billed_units.input_tokens` and
  `output_tokens`;
- Chat V1: `response.meta.billed_units.input_tokens` and `output_tokens`;
- Chat V1 streaming: terminal `stream-end.response.meta.billed_units.input_tokens` and
  `output_tokens`;
- Embed V2: `response.meta.billed_units.input_tokens` or `image_tokens`; and
- Rerank V2: `response.meta.billed_units.input_tokens` or `search_units`, selected by the tariff unit; and
- Parse V2: `response.meta.billed_units.pages`, supplying the `processed_pages` signal. A missing
  Parse API or billed-page field removes this quantity method while preserving the independently
  evidenced model and numeric page rate.

Each price variant keeps a semantic charge signal even if no current response contract resolves
it. When a matching contract exists, `quantity_methods.input_sources` gives the response or
terminal-stream JSON Pointer, channel, availability, and aggregation boundary. Text embedding uses
the standard `input_tokens` signal. Image embedding and reranking retain provider-owned
`billed_image_tokens` and `billed_search_units` signals because collapsing them into generic token
or request counters would lose Cohere's billing semantics.

An accounting reference must come from the exact reviewed official document and independently
declare the expected HTTP method and endpoint. Counters belong to its unique Response section;
when status branches are declared, only the successful 200 branch is admitted.
Indented native response fields may inline billed-unit objects
or refer to unique named definitions under Types. A field under generic `tokens`, an unrelated
parent, a request, an error response or a code-fenced schema copy does not establish a locator.
Streaming schema fields must belong to the exact `message-end` or `stream-end` variant.

A JSON example within that owned Response section may also establish an exact path through
nonnegative finite numeric values. A streaming example must place both the terminal discriminator and counters on
the same event; an SSE event label must agree with its JSON payload. Text mentioning the terminal
event elsewhere proves no mapping. Malformed or mistyped examples lose only their affected input.
Examples need not contain every optional field: omission does not override an independently
established native response schema, including Parse's billed-page field.

The standard OpenTelemetry GenAI token attributes are not an exact alternative for Cohere. They do
not identify Cohere's `billed_units` partition, and the current convention has no portable Cohere
rerank search-unit or image-token field. A runtime may emit the provider JSON values through its
own telemetry pipeline, but Kmodels does not claim an `otel_attribute` source until a standard
attribute has the same billing meaning.

A missing or drifted accounting field removes only that input source. It does not create a raw
price term, erase the semantic charge binding, or invalidate the numeric rate. A completed stream
has its counters only in the terminal event; Kmodels declares `terminal_only`, leaving interruption
detection and incomplete-attempt policy to the consuming runtime.

The current exact gaps are:

- the OpenAI-compatible Chat Completions guide does not establish that OpenAI-style usage fields
  are the authoritative Cohere billed counters, so no compatibility-path quantity method is
  published;
- Generate V1 has no reviewed billed-unit acquisition contract in this price book;
- Embed Jobs are not attached to online Embed rates without an explicit same-price rule, even
  though their job metadata exposes accounting-looking fields;
- an embedding product's single `Cost` row supplies its ordinary input-token quote. Without an
  explicit image-token quote or a documented equivalence rule, image-token pricing remains unknown;
- Cohere Transcribe is published as model-specific free access where documented, while Model Vault
  instance pricing remains outside request-rate scope; and
- account reports and invoice reconciliation are runtime or billing-system inputs, not data that
  Kmodels can produce before invocation.

The current Rerank 5 payload labels Fast and Pro `Cost` amounts with `per: "1M tokens"`.
The Rerank V2 example names the Pro ID and returns billed input tokens. This model-specific
evidence supplies the token tariff and counter despite the general guide's search-unit description.
Explicitly quoted search-unit tariffs retain their unit and accounting contract.

## Inference model ID pricing

The direct mapping references the existing `hosted-inference` offer for an exact Cohere request ID.
Identity evidence comes from the overview's owned model tables with Status or Description columns, or a validated
indexed model card's Model ID, Parse Latest model, or Transcribe Model name declaration. Cross-cloud
comparison rows without either column, private deployment labels, product names and pricing-page title
similarity do not establish additional request IDs. Existing price-book identity resolution remains
independent; the pricing overlay cannot revive a withdrawn ID declaration from retained catalog rows.

These mappings do not depend on endpoint references, usage-field contracts or authenticated model
inventory. They fix no region, trial-key status or customer eligibility. Canonical conditions remain
explicit: legacy prices require existing-customer eligibility; embedding modality and Parse operation
retain their published scope. Model-specific free states remain free, while generic trial access and
Model Vault prices do not create new offers. Batch and Embed Jobs do not inherit hosted online rates.

Fresh catalog evidence replaces associations even though this non-exhaustive catalog may retain
an omitted display identity. Surviving direct tables or cards can independently establish the same ID;
an absent optional card does not invalidate the table's declaration. Retired IDs receive no current
inference-price association. IDs without a canonical hosted offer remain unknown. Regional-looking
prefixes, cloud-provider spellings and undeclared aliases are never synthesized.

## Refresh resilience

The source is non-exhaustive and refreshed without an LLM. Known catalog sections, endpoint labels,
and documents are parsed independently:

- an unknown section or endpoint label is ignored locally rather than rejecting Cohere;
- a missing discovered model page is reported as a partial source and removes only facts owned by
  that page;
- an API-reference drift removes only the affected quantity input while preserving endpoint
  identity, the semantic charge binding, and the rate;
- malformed embedded pricing frames and unsupported products, units, or meters are isolated;
- an additive Models API field, malformed row, or new endpoint value is signaled and isolated
  without rejecting recognized sibling rows or known endpoint facts;
- duplicate prices are deduplicated, while conflicting amounts become a claim-local diagnostic; and
- lifecycle and model-count guards still reject a bundle that no longer resembles the Cohere
  catalog at all.

Because the source is not exhaustive, omission does not prove model removal. Provider-atomic
publication retains the previously accepted Cohere pricing partition if the required pricing
overlay is unavailable or the assembled partition fails validation. Missing optional accounting
or release companions removes only their local facts or methods; missing optional discovered
cards does not block independently refreshed central prices.
