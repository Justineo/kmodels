# NVIDIA NIM

Status: implemented

## Offer boundary

[Shared ownership rules](../commercial-topology.md#offers-and-dimensions) govern this provider.

This provider remains catalog-only. Hosted inventory and API credentials establish callable identities, not a public per-model rate or enrollment contract. Developer-program access and self-hosted enterprise licensing do not create priced offers for the admitted hosted inventory. No synthetic free, Batch or subscription offer is introduced.

The source authorities and evidence limits below remain authoritative. This catalog-only provider
has no admitted price partition or source offer contexts to migrate.

Kmodels covers the public model-ID inventory from NVIDIA's hosted
[`GET /v1/models`](https://integrate.api.nvidia.com/v1/models). This is the inventory of the
shared endpoint, which can be collected without a key. The
[NVIDIA API Catalog quickstart](https://docs.api.nvidia.com/nim/docs/api-quickstart)
describes the hosted service and its invocation credentials.
An inventory row's optional `supported_endpoints` supplies distinct relative `/v1/`
paths for that exact ID. Preserve separate function addresses from Build. A path alone
establishes neither a task nor availability.

The inventory establishes exact shared-endpoint identifiers. Some listed IDs have deprecated cards
or unavailable endpoint banners, so inventory membership alone leaves lifecycle unknown.
An optional supplement prefers
the public JSON APIs used by [NVIDIA Build](https://build.nvidia.com/models):

- `https://api.ngc.nvidia.com/v2/search/catalog/resources/ENDPOINT` discovers the full
  bounded endpoint catalog through zero-based pages. The query scopes NVIDIA's public
  `qc69jvmznzxy` namespace in `query`; putting `orgName` in `filters` does not enforce that
  scope. Check the namespace again in every returned resource. Follow the `ENDPOINT` group,
  rather than double-counting its duplicate `_scored` group. Validate page sizes, totals,
  unique resources and the final page.
- `https://api.ngc.nvidia.com/v2/endpoints/qc69jvmznzxy/{name}` owns typed endpoint
  identity, public visibility, publisher, labels and metadata. Its `/spec` companion owns
  JSON-encoded attributes, OpenAPI and NVIDIA's public function addressing. These endpoints
  work anonymously; no customer function inventory or credential is collected.

Fetch exact shared-inventory candidates plus current catalog entries labeled `nim_type_preview`.
Partner-only and download-only entries do not establish NVIDIA-hosted service. A profile
requires the matching publisher/name and specification owner. For shared operations, the
schema's literal model default, example or unique enum establishes the request ID, including
when it differs from the endpoint's page slug. For independently addressed REST products,
retain the typed endpoint identity and its exact owned inference path. Exclude management
operations. Known inventory IDs can join fixed routes only through an exact path boundary.
When the shared inventory omits a previously observed Unknown or Deprecated ID, use the
remaining profile budget to check its exact Build metadata and specification for an explicit
deprecation. The historical ID permits this check and cannot by itself establish current
deployment or retire the model. Current inventory and preview candidates have priority.

Public preview entries can also establish hosted NVCF access through the matching
`nvcfFunctionId` and inference path. The [NVCF invocation reference](https://docs.api.nvidia.com/cloud-functions/reference/invokefunctionstreaming_2)
owns the HTTP function route. Explicit gRPC usage must name `grpc.nvcf.nvidia.com:443`
and the function-ID template; a `/grpc` path alone never becomes an HTTP invocation claim.
The hosted CLI's explicit video/audio/image input flags can establish input modalities;
unknown payloads and output types remain unknown. These records use typed endpoint catalog IDs, which are not generic `model` values for
`integrate.api.nvidia.com`. The current endpoint projection does not publish a separate
gRPC function-header recipe. No global alias is inferred from a function UUID.

The supplement reads names, descriptions, publisher, model-card update dates, context,
modalities, capabilities and lifecycle from those exact profiles. An available profile with an
exact hosted request establishes Active. A deprecation flag or notice takes precedence.
Specs can be several
megabytes, so allow up to 4 MiB per specification or HTML fallback, with a 48 MiB aggregate
bound, at most 180 endpoint profiles and eight concurrent profile fetches. An unavailable
JSON profile falls back to its bounded [public model card](https://build.nvidia.com/models).
HTML fallback enriches exact shared-inventory IDs; it does not create identities from a
page slug. A missing companion is claim-scoped and leaves the shared inventory usable.

Unknown or absent SDK fields do not become model facts. In particular, an empty NVCF
function ID does not invalidate an independently evidenced shared request, and an unused
compatibility parameter supplies no dimension limit. Local-only specifications require
independent public NVCF evidence before establishing a hosted product. Unavailable or
deprecated profiles do not create new hosted records. New modalities and tasks remain
unknown when the owning profile does not publish them; do not infer them from a model name.

The optional [Retrieval API registry](https://docs.api.nvidia.com/nim/reference/retrieval-apis)
can admit models outside the shared inventory. A listed request must name the exact model
in the linked OpenAPI definition and use a reviewed NVIDIA hosted retrieval or embedding
route. Record the separate retrieval host explicitly. Published request schemas can supply
modalities, maximum input sizes and supported embedding dimension ranges. Without an explicit
modality enum, an embedding request supplies text input when its `input` field explicitly
describes text to embed and is typed as a string, a string array, or a `oneOf` of those types.
String types alone can also encode images; examples and model names do not supply modalities.
An ignored or deprecated API compatibility parameter supplies no dimension limit. Local-only
specs and model page slugs alone do not establish a hosted request identifier.
Dedicated reranking paths may spell a model version with underscores while the registry and
request selector retain dots. Match both path spellings only with the exact native selector.
The registry still links `nvidia/embed-qa-4` to a retired embedding operation. If that exact
row returns HTTP 404 or 410, collection checks the public NGC endpoint record for the same
publisher and model, its unavailable flag and its July 30, 2025 deprecation. A successful
check records the raw response digest as a separate dependency. The parser bundle retains the
public lifecycle fields and excludes the changing NGC request ID. It supplies no route. A
different row, status, identity or lifecycle leaves the original failure visible. The
publication audit also requires the official Build deprecation notice and a fresh deprecated
model variant without a callable endpoint. The canonical Build card may expose the notice
in its visible heading and body or in a single structured configuration for the exact
artifact. The latter requires the NVIDIA model title and the dated July 30, 2025 notice.
The audit parses Flight records as data and ignores unrelated scripts.
The archived Snowflake retrieval embedding operation does not establish current hosted access.
An embedding request's explicit maximum input token count supplies its input limit, including
the parenthetical maximum in BGE's request description.
The registry's exact requests on its dedicated retrieval host fill Unknown as Active while
preserving known lifecycle from the model profile. Registry operation pages for the shared
inference host can outlast current deployment or deprecation, so those pages supply the
operation without supplying Active lifecycle.

The catalog scope remains non-exhaustive for partner services, downloadable artifacts and
profiles whose identity or invocation cannot be qualified. Review the LLM, retrieval,
visual, multimodal, healthcare, route-optimization and climate registries as adjacent
discovery surfaces; old operation pages alone do not override a current unavailable or
deprecated product. Account access and release dates remain unknown without corresponding
model-specific evidence.

This is a catalog-only provider. The API's `Free Endpoint` label is a prototype-access
label, not an unconditional zero unit price. The [current FAQ](https://docs.api.nvidia.com/nim/docs/product)
distinguishes developer access from production licensing. Self-hosted GPU licensing rates
do not establish a rate for these hosted models. The
[Triton repository index](https://docs.nvidia.com/deeplearning/triton-inference-server/user-guide/docs/protocol/extension_model_repository.html)
reports models configured on an individual Triton deployment, outside the hosted NIM scope.

Inspect the shared inventory rows, hosted endpoint attributes and root OpenAPI extensions
for direct pricing fields. An unfamiliar amount or tariff object raises a source-contract
review without publishing rates or rejecting the catalog. Ignore access labels and sample
request payloads. An OpenAPI price signal requires a reviewed hosted route.
