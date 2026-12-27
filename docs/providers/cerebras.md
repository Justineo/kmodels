# Cerebras

Keep the published account tier on context and output maxima. The Qwen card gives exact token
counts for Free Trial and for paid tiers and trial customers. The GPT OSS card gives rounded
labels for Free and Paid. Preserve those labels verbatim alongside the independently sourced
numeric PAYG summary. Rate limits in tokens per minute have a different meaning.

## Offer boundary

[Shared ownership rules](../commercial-topology.md#offers-and-dimensions) govern this provider.

Retain one public PAYG relationship for each priced model. Context, cache accounting and published outcome facts qualify its terms. Batch support alone establishes no price or new offer; its unestablished public tariff stays unknown and cannot inherit synchronous prices. Free credits, subscriptions and Dedicated contracts remain excluded.

The source authorities and evidence limits below remain authoritative. Adapter keys such as
`sync`, `batch`, `usage`, and operation/model-specific labels describe extraction contexts;
`source_contexts` binds them to the published relationship and its conditions. They are not
additional user-selectable agreements. Migration preserves monetary facts, conditional accounting,
source revisions and independently charged subjects.

## Boundary

Cerebras is represented as a public AI Gateway price book. Kmodels publishes the public
shared-inference rates and the machine-readable inputs needed to calculate one synchronous response
or terminal stream. Batch is documented as callable asynchronous inference, but its public price
and quote state are unestablished. Its existence does not create a `not_published` offer.

Kmodels does not model Free Trial credits, subscriptions, Dedicated capacity, training,
fine-tuning, Batch file retention, Marketplace settlement, projects, quotas, account analytics, or
invoice reconciliation. Private-preview service tiers apply to dedicated endpoints and currently
have no separate public rate, so they do not create a public price dimension or selector.

## First-party source graph

- [`GET /public/v1/models`](https://api.cerebras.ai/public/v1/models) is the primary current,
  machine-readable inventory and rate source. Its OpenRouter and Hugging Face serializers are
  alternate projections, not independent evidence.
- The [Model Catalog](https://inference-docs.cerebras.ai/models/overview) supplies exact callable
  IDs, maturity, endpoints, features, limits, scheduled lifecycle facts, and structured model-card
  rates.
- [Chat Completions](https://inference-docs.cerebras.ai/api-reference/chat-completions) and
  [Completions](https://inference-docs.cerebras.ai/api-reference/completions) establish request
  routes and response usage fields.
- [Prompt Caching](https://inference-docs.cerebras.ai/capabilities/prompt-caching) establishes the
  cached-token counter and that cached input uses the standard model input rate.
- The official
  [Python SDK](https://github.com/Cerebras/cerebras-cloud-sdk-python#streaming-responses) establishes
  that streaming usage is present only in the final chunk.
- [Batch](https://inference-docs.cerebras.ai/capabilities/batch) establishes its route,
  successful-result usage fields and completed-request charging rule. These do not establish a
  public price amount or quote state.
- Deprecations and release notes remain independent identity/lifecycle sources. Authenticated
  `/v1/models` is only an optional account-scoped inventory witness.

The collector uses fixed companions rather than crawling every commercial-looking page. This keeps
the source bundle deterministic and prevents unrelated account products from becoming pricing
facts.

All five parsers return explicit source results. The catalog's accounting contracts belong to
source-level `pricing_inputs`, independently of model rows or their order, and compilation stores
them once. A model is not a transport record for independent services or accounting evidence.

## Rates and calculation inputs

### Inference model ID pricing

The public inventory's exact `id` field and the official catalog's labeled `Model ID` rows
independently establish direct associations to that identity's existing `payg` offer. A missing
model card or optional usage reference does not invalidate an otherwise evidenced ID and price.
Multiple surviving sources produce one price candidate with combined evidence. Fresh source
revisions replace their own associations; losing an ID in both sources cannot revive it through a
retained display name, Hugging Face ID or equal-price sibling.

This association covers the published shared-inference tariff. It fixes no commercial conditions:
datacenter metadata, free-trial limits and private-preview service tiers do not establish another
public price. Batch remains without a price association until its own commercial evidence exists;
the synchronous rate is not copied. Private endpoint names and inferred prefixes remain unknown.
No protocol graph, authentication contract or account discovery is required for lookup.

### Published rates

Public model rates are USD per million tokens. The native per-token API values are scaled with exact
decimal arithmetic. Its qualified quotes take precedence over conflicting model-card quotes.
The shared resolver preserves superseded card evidence. A structured model-card rate is independent
supporting evidence and supplies a missing API quote. Narrative duplicates are not additional rates.
Collection checks each readable public quote against that source's exact model, meter and rate.
After deployment the audit reads the entire public feed again and compares its native per-token
values with fresh, unqualified USD token prices returned by the public lookup. An empty list,
duplicate identity or unreadable quote cannot verify a deployment.

The public feed's unqualified zero on a preview model is informational evidence. It cannot
establish a Developer rate. The catalog accepts the exact Preview badge after a model link.
A labeled card amount must agree with its explicit Developer summary when present. Without a
paid quote, that direction remains unknown. For such zeros the independent deployment audit
requires a unique row in the [Developer Tier Pricing table](https://www.cerebras.ai/pricing)
bound by a display name unique in the public inventory. Preserve the original inventory and this companion in
the same audit capture. A missing or ambiguous witness leaves verification incomplete.

Flattened Markdown cards use the labeled Model ID and title to corroborate the exact catalog row.
The owned Pricing section publishes independent Input and Output quotes per million tokens. These
quotes supply a missing public API rate. The scoped capability prose also establishes prompt-cache
support. Structured historical cards remain readable. For flattened cards, the exact model IDs in
the Chat request's reasoning options establish Chat compatibility. The current typed parameter
description uses a Model/Supported values/Default table; historical bullet rows remain supported.
Folded YAML descriptions are decoded before reading that Markdown table, including wrapped cells
and paragraph separators introduced by the documentation export.
An explicitly ignored compatibility parameter can establish a named route but cannot establish
effort control. Duplicate rows withhold that model's interpretation, and examples outside the
owned request property do not supply it. The Completions request's
documented model field explicitly links to the available Shared Inference inventory for its scope.

Model metadata and monetary authority are independent. Exact parenthesized token counts in the
same model card's paid-tier summary own its PAYG context and output limits. Rounded labels and
Free Trial-only counts do not establish a larger paid limit. The public model API's unqualified
limits fill missing metadata; they do not override these explicitly qualified card facts. This
also preserves card-owned capabilities and maturity while admitting exact API-only identities.
Canonical pricing still reads each source's independent rates and gives a qualified native API quote
precedence over a conflicting card amount, regardless of the merged model's intermediate prices.

The default public API format owns the native prompt/completion quotes. Compatibility serializer
fields such as zero-valued OpenRouter cache prices cannot override the caching guide's explicit
same-rate billing contract. The authenticated model list supplies account IDs only. Its registry
timestamps are not model release dates. The complete documentation index also links the pricing
page, which redirects to the marketing site, and the private-preview service-tier guide; neither
creates another public request tariff. No unused account-billing or management API is added to
refresh merely because it is first-party.

Cached and freshly processed input use the same standard rate. Kmodels charges the entire prompt
once and does not derive a duplicate cache tariff from a card's input quote:

```text
input  = usage.prompt_tokens
output = usage.completion_tokens
```

The cache breakdown and capability flag do not change the price or calculation requirements.
Missing `cached_tokens` therefore cannot prevent calculating the known full-prompt charge.
The cache policy companion remains monitored for drift; its usage counters remain independent
source evidence. A different cache tariff would require positive pricing evidence and a new binding.

API mappings require exact official document identity and field ownership. Chat resolves the
operation's successful response reference and typed `usage` paths in its OpenAPI component schema.
Completions reads typed nested fields under Completion Response in the official rendered HTML.
Historical Markdown with typed `ResponseField` nodes uses the same parent and leaf requirements.
The flattened Markdown export loses this nesting. Wrong methods,
request fields, unrelated parents, duplicate documents and mistyped counters establish no mapping.
Streaming additionally needs the endpoint's stream representation and the SDK's final-usage rule
under Streaming responses. Headings or policy text copied into a code fence establish no rule.
Field-local diagnostics preserve valid siblings. Accounting field availability is independent of
the cache-price equality rule or the Batch charging-policy prose.

| Protocol / channel   | Canonical quantity    | Source locator                               | Availability         |
| -------------------- | --------------------- | -------------------------------------------- | -------------------- |
| Chat response        | total input           | `/usage/prompt_tokens`                       | successful response  |
| Chat response        | cached input          | `/usage/prompt_tokens_details/cached_tokens` | successful response  |
| Chat response        | output                | `/usage/completion_tokens`                   | successful response  |
| Chat stream          | same three quantities | same locators on the final chunk             | terminal only        |
| Completions response | same three quantities | same locators                                | successful response  |
| Completions stream   | same three quantities | same locators on the final chunk             | terminal only        |
| Batch result item    | total input           | `/response/usage/prompt_tokens`              | successful item only |
| Batch result item    | output                | `/response/usage/completion_tokens`          | successful item only |

Chat and Completions contracts are field-local. Drift in one field removes only its locator;
surviving input mappings remain. The caller must supply the unmapped
quantity. The model, rate, endpoint, and sibling quantities are preserved. Missing terminal usage after
an interrupted stream is a downstream capture outcome, not a Kmodels lifecycle problem.

`usage.image_tokens` and `usage.completion_tokens_details.reasoning_tokens` are breakdowns of the
already billed prompt or completion totals. Cerebras does not publish separate image or reasoning
rates, so Kmodels binds the full prompt and completion totals and does not mint duplicate modality or
thinking charges.

## Batch

Batch is directly callable asynchronous inference and remains inside the boundary. Cerebras
currently documents only `/v1/chat/completions`, exposes prompt/completion usage on successful result
items, and charges only completed requests. A result mapping must find `status=succeeded` and its
numeric `response.usage` counters on the same JSON or JSONL record.

Neither these operational facts nor an absent amount establishes a price state. Batch pricing stays
unknown until positive commercial evidence supports an offer. Kmodels emits no Batch price book,
inferred `not_published` state, synchronous-price copy, discount or raw pseudo-price.

The extracted Batch result locators are retained as source calculation inputs so a future published
rate can bind without changing quantity semantics. Until an amount is published, no total can be
calculated and the synchronous rate is not copied into Batch.

## Resilience

- Unknown additive API fields are accepted with a contract signal.
- Catalog Markdown tables accept compact delimiter cells such as `:-`; delimiter and data rows
  must still match the header width, and model identity still requires exact IDs and model links.
- Discovered documentation links may already include `.md`. The request suffix is applied once,
  so extensionless and Markdown links to the same document converge on one request and dependency.
  Catalog rows accept relative links and absolute links on the exact official documentation host;
  the Markdown suffix is removed for the card join. Other hosts cannot establish a model identity.
  The model selection guide is excluded with or without the Markdown suffix.
- Lifecycle and release notes accept both structured `<Update label="YYYY-MM-DD">` blocks and the
  flattened Markdown export's own `**YYYY-MM-DD**` heading. A dated section establishes a
  deprecation, retirement or release only through its exact owned wording: `Deprecated` headings and
  the deprecation sentence, `no longer available with Cerebras Shared Inference` for retirement, and
  the documented release phrases. Release names may be plain text or a Markdown link; the exact code
  span after the colon remains the identity. Parameter deprecations, availability notes rendered as
  ordinary prose and unrelated sections establish no lifecycle fact.
- Malformed inventory rows, rate components, model cards, usage fields, and lifecycle references are
  isolated to the affected claim.
- Missing model cards retain exact catalog identities. Missing Chat, Completions, Batch or Python
  SDK references affect only their endpoint, feature and usage claims. A missing SDK guide withholds
  terminal stream mappings while supported response fields and fresh rates remain available. The
  Prompt Caching guide qualifies the input tariff, so its absence retains the commercial partition.
- Source conflicts choose the stronger exact structured observation and remain visible in pricing
  reconciliation.
- A failed optional source never erases valid sibling facts. Provider snapshot preservation remains
  the last resort when the required exhaustive source cannot form a complete snapshot.
- Downstream catalogs such as models.dev, LiteLLM, OpenRouter, and Hugging Face are comparison inputs,
  not Cerebras pricing authority.
