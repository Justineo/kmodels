# Hugging Face Inference Providers

Status: current

## Offer boundary

[Shared ownership rules](../commercial-topology.md#offers-and-dimensions) govern this provider.

The `huggingface` gateway has two public service families. Each independently admits exact model
IDs. A shared ID keeps both sets of routes on one model. A rate applies only to the operation and
serving provider that published it. Dedicated Inference Endpoints, account usage, credits, and
direct purchases from partners have separate commercial terms and stay outside these offers.

Both inventories are required and exhaustive within their respective scopes. Follow the normal
provider fallback on failed requests, redirects, an invalid cursor chain, or an empty live
inventory. A successful snapshot removes withdrawn routes and their price associations. Keep
the model while either service still lists it.

## HF Inference

Kmodels covers [HF Inference](https://huggingface.co/docs/inference-providers/en/providers/hf-inference),
the Hugging Face-operated serverless inference provider. A Hub repository qualifies when an exact
concrete mapping names `hf-inference` with status `live`, a provider model ID, and a task.
Router listings, partner mappings, documentation recommendations, and ordinary Hub repositories
cannot establish eligibility. The catalog includes all qualifying tasks. A task in the Hub task
vocabulary maps through the shared canonical task mapping, so the masked-language (`fill-mask`),
extractive (`question-answering`) and tabular (`table-question-answering`) question-answering
pipelines resolve to `text_generation` alongside the other Hugging Face text-output pipelines. A
task outside that vocabulary keeps its raw route while canonical tasks and modalities remain
unknown.

The [Hub API](https://huggingface.co/docs/inference-providers/en/hub-api) lists candidates with
`inference_provider=hf-inference`. One paginated query expands `inferenceProviderMapping` and
`lastModified`, so each page provides eligibility, task, provider model ID, and optional repository
update date together. The filter selects candidates and each mapping independently proves live
support. The collector ignores staging and third-party mappings, dynamic mappings, and invalid
identifiers. Identical routes collapse and distinct live tasks are preserved. Repository
modification supplies the latest valid update date among qualifying rows for that repository.

Check direct price fields on admitted live HF Inference mappings during collection. A non-null
price, including zero, raises a source-contract review with the Hub ID and field path. The
mapping still establishes only catalog identity until its unit, currency and scope are reviewed.
Do not signal on partner or staging mappings, generic repository metadata or request latency.

The complete first-party documentation index, Hub API reference, provider page and billing guide
have distinct roles. Provider-page task examples are a discovery aid, not an exhaustive inventory
or an exclusion of live tasks returned by the API. Repository configuration describes weights and
does not establish hosted context limits or service capabilities.

The [pricing guide](https://huggingface.co/docs/inference-providers/en/pricing#hf-inference-cost)
describes billing by compute time and underlying hardware price. Public mappings supply neither
a request hardware SKU nor billed duration. Keep the price `Unknown` and explain the missing
hardware rate. The FLUX example illustrates the calculation for one request.
The Enterprise organization-usage API reports delayed daily account costs rounded to cents. It
does not expose a public hardware tariff or repair the missing request SKU/duration relationship;
zero rounded usage is not free inference. That account ledger is outside this collector's inputs.

## Router Chat

The [Router model list](https://router.huggingface.co/v1/models) covers
`/v1/chat/completions`. Admit a model with at least one live provider. Preserve each live
provider slug and the Hugging Face request ID `<model>:<provider>` on its chat route. Do not
infer an ID on the partner's own API. Ignore unavailable routes. Reject ambiguous model IDs,
duplicate live providers, and collisions with reserved routing policies. Keep architecture
modalities at model scope. Publish a common context limit, output limit, tool support, or
structured output claim only when all live providers report the same valid value.

The [API contract](https://huggingface.co/docs/inference-providers/en/hub-api) defines
`pricing.input`, `output`, `input_cache_read`, and `input_cache_write` in USD per million
tokens. Preserve the published decimals and bind each rate to `operation=chat` and its
`route_provider`. Partition ordinary input from cached input only on routes quoting a cache
price. Keep explicit zeros and temporary `is_free` evidence. Preserve conflicting prices,
unreviewed meters, and malformed cells as scoped gaps for review. An absent tariff gives no
evidence of free service. Keep an unpriced route distinct from priced siblings.

[Routing policies](https://huggingface.co/docs/inference-providers/en/routing) leave the
serving provider open on bare IDs, `:fastest`, and `:cheapest`. Require the actual provider
for an exact lookup. Only the exact live `:<provider>` suffix fixes it. Never select a backend
by list order or use a partner's direct API tariff to fill a gap.
