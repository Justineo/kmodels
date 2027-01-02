# Collection

Status: implemented

## Source trust

- `src/catalog/manifests.ts` is the reviewed provider registry and source allowlist. Requests never choose root URLs.
- Adding a provider requires an explicit product-scope decision. Pricing completeness work stays
  within the registered providers. Upstream model brands and third-party tools offered by an
  existing provider do not authorize registering those vendors as independent providers.
- Every source that can establish pricing declares a first-party pricing-evidence policy. The policy
  records whether the source is a model catalog, price book, billing catalog, commercial-terms
  surface, or scoped meter inventory; how identities may bind; and whether the source is an explicit
  snapshot, an observed current publication, or scoped current inventory. A source without this
  policy cannot contribute pricing.
- Pricing identity policy distinguishes exact IDs, documented aliases, reviewed unique joins,
  direct meter IDs, and an explicit base-model-ID scope. The last is valid only for a first-party
  price book that itself omits a version; it projects one shared fallback book onto matching
  non-retired catalog tuples without exact numeric evidence and never rewrites those tuples into one
  identity.
- Discovered documents must match an exact same-host path policy. A source may declare one bounded
  level of nested indexes with its own exact path and count limits; only documents that satisfy the
  original content path may leave those indexes. Fixed companions require reviewed hosts, keys,
  byte limits, and an explicit format when content negotiation differs from the parent source.
  For fixed anonymous GETs without custom headers the per-document size selects the buffering
  strategy. Curl delivers a single transfer. Larger responses spill to a private temporary file
  and are decoded once complete. Fixed transfers share a 128 MiB allowance per linked source.
  Discovered URLs keep their document, count and discovery limits. The complete serialized
  source must also fit the offline parser's 128 MiB decoded-input limit. The collector checks
  JSON escaping in slices before joining the source. Genuine aggregate exhaustion rejects the
  incomplete source. Claim-local and pricing omissions keep their declared impact.
- An anonymous HTML index may opt into permanent directory relocation. Every redirect hop must
  be permanent and on the same HTTPS origin. The destination must retain the index filename and
  identify itself with a unique canonical link. Resolve links against that destination and apply
  the original path selector to the same relative suffix. Fetch only indexed cards and require
  each relocated card to confirm its canonical identity. An old-only link still counts once.
  Document counts, sizes, provider identity parsing, and commercial validation remain in force.
- When public source discovery rejects an index on a deterministic contract check, keep the
  downloaded bytes in the source proof envelope whenever the same check can run offline. Stop
  discovered requests at the failed check, reproduce the rejection in the normal parser, and
  bind the failure report and capture to the same body digest. For optional joins, a short slug
  may locate a page but cannot establish ownership when multiple exact IDs share it.
- Reviewed anonymous transports also record the successful inputs to acquisition. A deterministic
  pre-bundle rejection or dependency parse failure can preserve those inputs as acquisition
  evidence bound to the refresh attempt. The capture stores response values and request
  fingerprints. Large individual responses in the acquisition trace are compressed and bounded
  on expansion. Credentials and request
  contents are excluded. Replay uses the normal transport and parser with a sealed input set.
- A first-party source may declare one reviewed equivalent successor host for anonymous GETs.
  Permanent redirects must preserve the exact path on that host. An independently verified path
  can use the successor after a 404 or 410. Query strings, credentials and other redirects
  continue through the ordinary transport boundary. Successor responses pass normal assessment
  and publication.
- Prefer documented structured sources. Parse official catalogs only for facts structured sources do not provide.
- Provider adapters accept IDs only from labeled ID fields or reviewed structured properties and validate a provider-neutral grammar. Do not use product-name prefix lists or generic document extraction.
- Operator-defined local runtimes are configuration, not public providers.
- Publish only observed official facts. Never use an LLM, infer unsupported facts, or inherit facts across providers.
- A pricing audit reviews four first-party surfaces separately: the public commercial price book;
  request and response schemas that define rate selectors and returned usage; account, workspace,
  usage, and cost documentation that defines private adjustments and reporting delay; and
  lifecycle/release evidence needed for exact binding. A price table alone cannot establish that two
  similarly named selectors share one dimension.
- When the provider publishes a bounded documentation index such as `llms.txt`, a sitemap, or an
  OpenAPI route inventory, fetch it atomically with the reviewed companions and partition its
  commercial links against the manifest allowlist. A new relevant first-party page is a review
  signal, not an automatically trusted crawl target; failing closed here prevents a hand-picked
  pricing-page list from silently missing a new tool, account, usage, or cost surface.
- Before treating a missing rate as unknown, enumerate the official source's pricing-input
  denominator and assign every item a normalized, raw, exact non-numeric, excluded, or diagnostic
  disposition. If official prose publishes a multiplier, promotion interval, free allowance, or
  separate service charge, either parse it deterministically or record a stable explicit boundary;
  never let it disappear because the model table parsed successfully.
- Third-party registries may be used only as read-only coverage and drift comparisons. They cannot
  contribute production identities, prices, aliases, dates, or fallback values.
- Product and consumer documentation may guide ontology review, but collectors
  must not fetch or validate a downstream consumer's model tables, configuration
  examples, or compatibility lists as catalog or pricing dependencies.

## Source roles and scope

- Each source declares `scope`, `exhaustive`, and `role`.
- Catalog sources create exact rows even when another row already exposes the ID as an alias.
  Supplements may create only identities that match neither a current exact ID nor a unique alias;
  otherwise they fill the matched row. Overlays may replace only declared fields on existing rows.
  This keeps a non-exhaustive lifecycle or price-book supplement from splitting a documented alias
  while still admitting an exact current identity omitted by the primary catalog.
- A supplement can declare `fillOnly` when its source is suitable for discovering new exact rows
  and filling missing fields but is lower-authority than the primary catalog for known scalar facts.
  This does not leave a generic conflict unresolved: fresh primary values win mechanically, while a
  supplement-created row still retains all of its own facts.
- Account, region, workspace, and runtime inventories are scoped validation. They may fill fields the public catalog leaves undisclosed and add positive set-valued facts to exact public matches, but never override a known global fact or create or remove a global row.
- Only an exhaustive global catalog supports a completeness claim.
- Pricing parsers may consume earlier scoped inventory observations separately from public
  catalog models. This cannot admit inventory-only identities. Retained inventory enrichment is
  exposed without endpoint mappings: merged catalog endpoints do not preserve their regional
  owner and cannot establish a fresh scoped operation or tariff.
- Optional authenticated sources use named environment variables. Collection loads ignored `.env` values without overriding the process environment.
- Missing credentials or an optional inventory failure emits a structured warning. For exact
  public matches, the collector retains the last successful source-declared enrichment only where
  the fresh public candidate is missing or unknown; fresh known scalar facts still win. This keeps
  a transient credential, transport, or parser failure from turning known capabilities and dates
  into unknown while preserving the older source record's observation time.
- An optional public pricing overlay may declare `pricingRequired`. Its failure still
  allows an independently valid catalog slice to advance, but makes the fresh pricing
  bundle incomplete so publication retains the previous compatible pricing partition.
  This keeps pricebook completeness independent from catalog availability without
  silently replacing a previously broad pricebook with a partial one.
- A provider explicitly configured as catalog-only clears its prior pricing partition on a
  successful catalog refresh. Collection failure uses the normal stale pair fallback.
- A missing fixed optional companion is a bundle-level omission unless the manifest explicitly
  marks it `claimLocal`. Use claim-local companions when an adapter can isolate their absence to
  particular capabilities, usage locators, or selector mappings without weakening independent
  identity or price evidence. Accounting-only omissions must not freeze independently verified
  rates. Required price-bearing inputs still protect their complete pricing partition. A missing document
  discovered from a bounded index is claim-local: report the partial source, refresh surviving
  claims, and do not reject independently observed pricing merely because one discovered card was
  unavailable. Providers may conservatively retain source-owned catalog enrichment for such a
  partial non-exhaustive source; numeric pricing is retained only through the provider-atomic
  partition rule above, never by silently merging stale price rows into a fresh partition.
- Never snapshot or publish authenticated raw responses. Redact source URLs, cloud principals, account IDs, email identities, and unmatched private identifiers from diagnostics.

## Identity matching

- An exact ID observed by a catalog creates its own row, even when another row uses it as an alias.
- Use alias matching only for overlays and scoped inventories. Remove aliases that equal a canonical ID before matching.
- Scoped matching is bidirectional but exact: match a canonical ID or alias only when the public target is unique.
- A reverse alias match cannot create a row or override a direct canonical match.
- Credential-like IDs are a publication barrier even when an official source repeats user-controlled content. Exclude them before row construction and never retain them from an older catalog.

## Provenance

- Public origin values are only `api`, `website`, and `repository`; a source may have more than one. Access method and wire format stay internal. Runtime is a scope, not an origin.
- Full catalog/API source records retain the reviewed pricing-evidence policy for audit. It is not
  copied into the website UI payload.
- Provenance is additive. Every successful allowlisted source that exactly matches a published model remains in `source_refs`.
- A successfully fetched new extractor version recomputes that source's observations. Rows and provenance omitted by the new interpretation are not retained as if the obsolete extractor had still observed them. A source whose maintained summary is known to be non-exhaustive may explicitly retain source-owned facts for previously observed rows that the unchanged extractor no longer sees; each such retention emits a source coverage warning. A row observed by the current source always uses the current interpretation.
- Preserve an official release date and its source reference across rolling omissions by the
  unchanged extractor or unavailable sources. A successful new extractor version replaces that
  source's earlier interpretation, including a withdrawn release date; independent unchanged
  release-date evidence still survives. A newly observed exact date replaces the previous date.
- Publish the latest successful record for each referenced source. If an optional source is skipped, retain its last validated record.
- Retain sources used by published models, canonical pricing or captured compilation inputs.
  Independent service or accounting facts retain their source record without inventing a model
  observation. Omit sources used by none of those outputs.
- After a replacement source succeeds, remove rows and references backed only by source IDs no longer present in the manifest.

## Fetching and raw data

- Every response is size-limited, time-limited, fetched in full, and redirected only to reviewed hosts.
- Invoke `curl` without a shell for HTTP transport. One shared retry policy handles network
  failures, HTTP 408, 429 and 5xx and reviewed throttling responses, including bodies returned with a
  successful status. It makes at most three attempts and honors the full `Retry-After` delay in
  seconds or HTTP-date form, including delays longer than 30 seconds. The reviewed Azure Retail
  Prices seconds header `x-ms-ratelimit-retailPrices-retry-after` is also recognized; duplicate
  seconds values coalesced into a comma-separated header preserve the longest valid wait. HTTP-date
  parsing retains the date's comma. When both
  headers apply, the longer delay wins. Without a usable delay or a known quota reset window,
  use exponential backoff with full jitter. Each request has a five-minute retry budget. If a wait
  would exceed the remaining budget, the request fails without another attempt instead of
  shortening the cooldown. Transports do not add an independent retry loop.
- Public cloud JSON page walks share a 30-minute deadline across pages, retry attempts and
  quota waits. Only follow a validated continuation. A larger feed can grow inside the reviewed
  request, byte and row budgets. Exhaustion fails the whole walk and preserves the last
  accepted partition. The anonymous replay trace binds each JSON response to the request,
  including a hash of any form fields. Replay cannot substitute a live request for a missing page.
- Transport diagnostics retain a bounded curl exit code and reviewed failure category, including
  TLS-handshake timeouts, for both ordinary and cloud requests. Never publish the raw command,
  stderr, headers, URLs or credential-bearing error message. Local proxy routing is an operator
  setting, not a provider parser rule; diagnose it separately from an upstream HTTP failure.
  A response or bundle byte-limit failure records the configured ceiling. Root and dependency
  failures use the same typed acquisition diagnostics for quota, transport, access, location,
  pagination and size limits. A captured page prefix does not turn exhausted budgets into schema
  findings. Retry evidence uses reviewed request identifiers and numeric waits.
- A transport that interprets a catalog response owns that response's JSON, envelope and pagination
  contracts. Invalid successful-response JSON, schema violations and contradictory pagination are
  `parse_failed` findings even when discovered before provider parsing. Authentication-service
  JSON, credential/configuration errors, reviewed URL controls, byte limits and acquisition budgets
  remain acquisition failures. An unsuccessful HTTP response does not establish a source-schema
  change. Native HTTP status survives bounded error causes; error prose is not a new control protocol.
- Do not use conditional requests: a `304` cannot be parsed without retaining the old body.
- Bounded multi-document fetches assign the next item to the first free slot while preserving
  deterministic result order.
- Fixed reviewed companions do not depend on index discovery, so transports start them with the
  root index request and keep their configured concurrency bound. Discovered documents still wait
  for the validated index and nested indexes. Output and dependency order remain canonical rather
  than completion-ordered.
- Optional failures retain a typed dependency ID, outcome, native HTTP status when known, bounded
  message and contract evidence. `bundle` identifies an incomplete required bundle scope; when
  that root supplies rates or explicitly required pricing inputs, it retains the complete
  commercial partition. Optional accounting-only roots preserve known numeric prices even when
  one of their bundle companions fails; whole-root and nested omissions use the same policy.
  `claim` identifies
  a reviewed local omission, including discovered model documents, so independently observed facts
  can advance. Transport does not decide whether a bundle is a price book. Report and public
  evidence output use `dependency_failures`, capped at 16 in deterministic order with an explicit
  omitted count; the internal fetch result has one failure list rather than parallel omission lists.
- A provider starts source transports together only when their reviewed allowed-host sets are
  disjoint. Sources that could touch any shared host remain serialized, and each source keeps its
  existing internal request-concurrency bound. Parsing, overlay application, reconciliation, and
  diagnostics still follow manifest order, so transport overlap neither raises a host's request
  concurrency nor changes deterministic provider semantics.
- SageMaker's regional inventory shares the three fixed public discovery inputs with its public
  sources for one attempt, then uses only its regional API. This reviewed dependency graph lets
  inventory acquisition overlap public SDK/pricing work without increasing their host concurrency.
  Shared inputs keep source-specific provenance and byte/host checks; their redirects stay on the
  original host. Public source ordering and all parsing/application ordering remain unchanged.
- Keep authenticated bodies in memory. A reviewed fixed anonymous transfer may temporarily
  spill to a private file that the transport removes on success or failure. Only the explicit
  public repair capture stores complete responses for offline replay. The catalog and its
  repository snapshot contain parsed facts.
- Hourly collection can acquire the five reviewed provider groups on separate runners. A common
  plan binds every group to the same code, accepted snapshot pointer and observation time. Shard
  artifacts contain only parsed catalog/pricing/replay facts, bounded diagnostics, operational
  timings and provider-owned fetch state. They contain no transport bodies or raw authenticated
  documents. Runners read the accepted model catalog without materializing its complete price
  graph. Assembly requires each configured provider exactly once, validates schemas, group/base
  identity, observation time and ownership, then uses the same pair composition and publication
  path as ordinary `collect`. Provider failures retain their normal typed fallback; a missing or
  malformed shard prevents publication. Optional scoped inventories never become shard-level
  completeness requirements. Provider request bounds and manifest-order application are unchanged.
- Collection preparation owns the old accepted pair and parsed replay inputs in a separate
  asynchronous scope. It validates and compresses the next replay input before projection.
  Only that compressed input, fetch state, quarantine, prepared candidate and reporting data
  cross the phase boundary. Replay, fetch and quarantine mirrors advance only after the catalog
  pair commits. A projection failure must leave the accepted evidence available for retry.
  The shard CLI likewise does not retain its full batch while awaiting publication. This prevents
  obsolete price graphs and replay inputs from overlapping the website/export projection peak;
  caller-owned collection inputs remain unchanged. Worker, cache and admission limits are unchanged.
- Maintenance has a narrowly scoped exception: `fetch-catalog-evidence.ts` may save a reviewed
  public repair source, fixed companion, or bounded raw discovery index (`--index`), to temporary
  external artifacts for replay. Index-only evidence does not satisfy bundle completeness and is
  compared only with its own dependency hash. This is not
  collector snapshotting; authenticated responses remain prohibited. Snapshots never enter the
  repository, generated `data/`, or static exports; only minimal reviewed fixtures may be committed.
- Source records retain reviewed URL, observation time, content hash, available validators, and extractor version.
- Raw replay requires a separately configured external artifact system. The
  repository does retain a bounded public-only parsed pricing compilation
  input; it contains only model identity, pricing state, parsed source price
  facts, bounded source-native raw pricing facts, source content hashes, and
  extractor versions.

## Validation and publication

- Validate candidate catalogs per provider.
- A lossy source grammar must validate the admitted share of its in-scope rows; a plausible output-model count alone is not a completeness check.
- Reject malformed or incomplete source envelopes, pagination failures, invalid identities,
  duplicate IDs or structured facts, unresolved route provenance, and invalid prices. An empty
  candidate without an explicit authoritative empty-catalog contract remains unpublishable; a
  successful HTTP response alone does not establish that the provider has no models.
- Model, service-family, endpoint, route, availability, and price counts are observations, not
  invariants. Neither a count decrease nor a large numeric price change independently rejects a
  valid candidate. Validate extraction against the current source's own structure and in-scope
  denominator, not the previous snapshot's population or amounts. Publication follows exact
  source scope, exhaustiveness, and lifecycle evidence even when the change is large.
- Reports record published count decreases with their previous/current values as diagnostics,
  independently of validation failures. A decrease does not assert parser drift or start repair
  inference by itself. Existing structural and source-coverage failures remain repair candidates.
- A manifest may name exact superseded IDs or ID kinds after authoritative current evidence has
  been reviewed. Those rows are excluded from reconciliation and are not preserved; all other
  removals follow source authority and exhaustiveness rather than a percentage guard.
- `KMODELS_REBUILD_PROVIDER` may remove the old reconciliation baseline for one reviewed parser migration. Every other provider still reconciles against its previous accepted catalog.
- Catalog publication is failure-closed and provider-atomic across required catalog inputs. A
  provider whose required evidence fails keeps its last validated catalog; optional or credential-scoped
  inventory sources may be skipped, and providers do not block one another. Pricing has a separate
  provider-atomic publication decision, so valid fresh catalog data may advance while failed pricing
  retains its previous accepted partition, provided its references still resolve in the fresh
  catalog. Otherwise both accepted provider slices are retained with stale catalog coverage and
  a `retained_pricing_core_mismatch` diagnostic; other providers continue to publish. The report
  records the rejected catalog candidate separately from the retained publication.
- Published catalog coverage counts pricing terms from the final accepted provider partition,
  including retained prices. Candidate extraction counts remain in refresh attempt evidence.
  This count does not change catalog freshness or the pricing partition's original observation time;
  a provider without an accepted pricing partition has zero pricing terms.
- The collector classifies a retained pricing attempt with one finite public
  code: required source unavailable, reviewed source format changed, pricing
  validation failed, provider refresh failed, or no complete pricing snapshot
  observed. Public data retains only the latest attempt time and code. Detailed
  sanitized diagnostics remain in warnings, quarantine, and refresh summaries;
  raw responses, exception stacks, account data, and credentials never enter
  the pricing snapshot.
- A successful exhaustive global catalog refresh authoritatively removes that source's stale
  provenance and routes. A missing row is retained only while another catalog source still backs
  its presence; overlay and inventory provenance can never keep a row alive. Missing observations
  from non-exhaustive catalogs remain protected. Reviewed superseded rows may still be removed
  explicitly.

## Refresh evidence

- An observation attempt and its publication decision are separate facts. A rejected attempt
  records the candidate delta, structured validation issue, and source outcomes while the published
  provider remains the last accepted partition. Reports never make a rejected candidate look like
  a successful no-op.
- Source attempts use finite outcomes: changed, unchanged, fetch failed, parse failed, or skipped
  because configuration is absent. Provider validation failures use finite issue codes. Published
  count decreases use separate field-level previous/current diagnostics and never appear as a
  rejected candidate or a structural mismatch merely because of their magnitude.
- A pricing source reports two independent observations. Extraction counts the parsed model records,
  pricing states, normalized facts, and raw facts that left the adapter. Reconciliation accounts for
  the adapter's pricing-input denominator: every reviewed source item is normalized, preserved raw,
  classified as an exact non-numeric state, deliberately excluded, unbound, ambiguous, unsupported,
  or unresolved. Source-item accounting is preferred for row-oriented price books and billing
  catalogs; adapters without a separately enumerable source denominator fall back explicitly to
  parsed-model accounting. The report names that basis, so output coverage cannot masquerade as
  input coverage.
- Reconciliation dispositions partition the observed denominator exactly. Unbound, ambiguous,
  unsupported, and unresolved items produce bounded findings and an aggregate warning; exclusion is
  successful only with a stable reviewed reason. Public-source samples may contain a short public
  label, while authenticated or scoped sources suppress samples. This evidence is operational audit
  data only and never enters the accepted catalog, canonical pricing API, or website packs.
- Rows excluded by the catalog boundary contribute only aggregate disposition
  and reason counts. Their identities, routes, and commercial fields remain
  process-local and are not persisted as observations or fallback records.
- Reconciliation also retains a bounded `reason_counts` partition. This exposes successful binding
  methods and deliberate exclusions as well as problems; disposition totals alone cannot
  distinguish a direct meter join from a fallback grammar.
- Treat every structured upstream response as a language recognized at the source boundary. The
  parser contract is consumer-driven: require the fields and closed vocabularies whose meaning the
  catalog actually owns, permit documented omission when absence means unknown, and reject a new
  value or shape when accepting it could change a published fact. An extension outside the
  adapter's semantic ownership may be accepted only after the recognizer has discarded it and
  emitted `accept_with_signal` evidence; it must not silently enter the canonical model. Do not turn
  a currently common field into a requirement without a catalog invariant that depends on it.
- Contract findings carry bounded structural evidence: disposition, normalized field path,
  mismatch kind, expected and observed types, affected-item count, a stable fingerprint, and at
  most three validated public model IDs. Reports retain at most eight distinct diagnostics per
  finding and no response bodies, stack traces, private IDs, or unbounded source strings. Numeric
  array positions are normalized so the same fault has one low-cardinality identity across runs.
  A `reject` finding rejects its owned observation. A required catalog source failure retains the
  provider; a reviewed local dependency may be omitted while independent facts advance. Accepted
  local contract gaps remain distinct from unrelated additive extensions.
- Persist check time and consecutive failures even before a source first succeeds, and retain the
  last success when one exists. The first structured mismatch is immediately visible; repetition
  adds persistence and staleness signals. A successful parse resets the count.
- Dependencies keep their own failure streak and last success even when the root bundle refreshes
  successfully. Current failed keys survive fetch-state cleanup; successful reacquisition resets
  that key, and dependencies no longer present in discovery/configuration are removed. Root and
  dependency observation counts are never added to tariff reconciliation.
- `data/refresh-summary.json` is the deterministic report for the accepted run. It includes exact
  added and removed model refs, changed refs and fields, leaf-level previous/current values for
  every changed model field, status and task transitions, exact changed sources, pricing outcomes,
  bounded per-provider pricing-resolution coverage, warnings, and the corresponding attempt
  evidence, including sanitized source, provider-validation, and pricing failure messages needed to
  explain every retained or withheld boundary. Pricing coverage distinguishes models with public
  offers, exact not-applicable dispositions, and unresolved pricing. It also records resolved-model and
  unknown-model count deltas against the previous accepted catalog; an unresolved model is a
  Kmodels collection outcome, not a claim that the provider publishes no price. It never copies raw
  response data, exception stacks, credentials, or private unmatched IDs. Model comparison uses the
  storage-visible JSON projection, so an omitted optional member and an explicitly `undefined`
  optional member cannot create a false model change.
- Model and source changes are independent comparisons. A model update keeps the same model
  identity but changes at least one published semantic field. A source update keeps the same
  accepted source record but changes its content hash, extractor version, or declared field paths;
  that evidence churn does not by itself imply a changed model.
- The run-level semantic outcome (`changed`, `evidence_only`, or `unchanged`) is independent of
  publication completeness (`complete` or `partial`). Catalog and pricing retention are reported
  separately, either one makes the run partial, and neither can hide behind an “unchanged” label.
  Provenance-only churn is not presented as a commercial change.
- `breaking_contract_mismatch` means a rejected field or value owned by the projection became
  uninterpretable; `partial_contract_mismatch` identifies a local contract gap while independently
  valid data was accepted. `unreviewed_extension` means fresh data was accepted after an unrelated
  extension was stripped; `coverage_regression` covers explicit item or field-coverage failures;
  `possible_structural_change` is reserved for unclassified parse failures. None proves that the
  provider intentionally redesigned an API. Deterministic evidence supports, but does not replace,
  human judgment: semantic meaning, newly useful fields, and whether omission means false or
  unknown still require review. Encode repeated reviewed judgments in provider guides, parsers,
  fixtures, and explicit thresholds so later runs decide them mechanically without an LLM.
- A source attempt preserves contract callbacks as `contract_findings`, each with its own
  observed population and bounded diagnostics. Those populations may overlap or measure different
  entities; never add their denominators or mix them into tariff reconciliation. Collection keeps
  at most 16 findings in deterministic order, prioritizes rejection evidence, and reports additional
  callbacks through `contract_findings_omitted`. Findings emitted before a later parser exception
  also survive. Report and repair readers accept the previous singular `contract_finding` format;
  new collection writes only the array. Consumed-contract drift remains investigable on unchanged
  bytes, while a purely additive field is revisited when source content changes. Truncated evidence
  cannot establish that all unseen findings are harmless.
- `KMODELS_REFRESH_REPORT_PATH` may name an ephemeral copy written after pair publication. CI uses
  it for the job summary and retained artifact. Only this copy carries provider wall-clock
  durations for performance diagnosis. Failed assembly emits a bounded diagnostic with its plan,
  revision, pointer digest and error fingerprint. A diagnostic cannot authorize provider repair.

## Pricing

- Keep source money as decimal strings. Use decimal-string arithmetic for scaling; never use binary floating point.
- Rates are additive by meter, currency, unit, and exact conditions.
- A higher-priority observation replaces only the same rate identity. It cannot erase a distinct cache, batch, media, regional, or otherwise conditioned rate.
- An explicit empty non-unknown pricing state may clear rates.
- Adapters keep source price facts internal and assemble the sole public
  [pricing resource](pricing.md) as canonical provider price books. The model
  catalog does not publish a second flat-price projection.
- Stage 1 owns public/private admission, exact commercial-container mapping,
  stable provider atoms, and normalized-versus-raw fallback. Stage 2 validates
  the closed provider bytes and their proposed catalog slice. A failure retains
  the prior provider pair when one exists, records the failed attempt on its
  pricing snapshot, and never publishes a partial fresh partition.
- Source parsing and canonical pricing compilation are separate operations.
  Collection fetches and parses sources, validates provider candidates, and
  persists the minimal public pricing compiler input. `vp run compile:pricing`
  can rerun provider pricing assembly, full canonical validation, pair
  publication, and both consumer projections from that input without network
  access. Shared pricing assembly changes therefore do not require a source
  refresh; projection-only changes use `vp run prepare:assets`. Parser or
  extractor changes still require collection because raw response bodies are
  intentionally not retained.
- Capture a complete public parsed pricing bundle before canonical assembly. Assembly or validation
  failure retains those inputs for local repair while retaining the accepted provider prices.
  Check the final composed core before selecting inputs: if `retained_pricing_core_mismatch` rolls back
  the provider catalog and its source records, retain that provider's previous compilation input
  as well. If no previous input exists, omit its replay entry and preserve the accepted prices.
  Never bind freshly parsed input to a rolled-back core with different source/extractor identity.
  Check source ownership and provenance during capture, so one malformed provider input cannot abort
  publication of independent providers. Parsed rate fields and qualifiers are closed: an unsupported
  commercial condition must become an explicit raw fact, never silently disappear into an
  unconditional rate. Source-fact identities compare condition and raw-field objects independently
  of property insertion order.
- Compilation input is bound to the accepted catalog core. Provider snapshot
  metadata comes from the current accepted canonical pair rather than being
  duplicated in the input. Source IDs, extractor versions, content hashes,
  ownership, provenance, and required pricing-source completeness are
  revalidated before use. Fresh collection captures every cited source revision on the price
  snapshot. Retention and replay preserve it independently of newer catalog source metadata;
  replay inputs must match any captured hash and extractor version. Legacy snapshots without
  captured revisions do not acquire historical metadata from a later catalog observation.
  An obsolete extractor preserves that provider's accepted partition until
  collection captures fresh input; other binding or source-contract mismatches abort compilation.
  Authenticated or otherwise non-public pricing inputs are never persisted;
  providers without replay input keep their exact accepted partitions.
  Replay uses model identity, lifecycle, tasks, and capabilities from the bound accepted catalog;
  pricing or accounting carriers cannot overwrite them with placeholder metadata.
- Offline replay checks the adopted commercial topology before accepting each real provider's
  rebuilt partition. A topology failure for a fresh snapshot aborts compilation. If the snapshot
  was already retained, compilation may keep its exact accepted partition only after that partition
  passes the same topology gate; it reports the provider and bounded failure reason. Observation
  time, retention metadata, and parsed repair inputs remain unchanged. An empty assembly result
  follows the same retained-only rule and emits an explicit replay failure. Binding, provenance,
  schema, and assembly exceptions still abort compilation rather than using this fallback.
- A manifest source declares `pricing` when it owns rates and `pricing_inputs`
  when it owns accounting or selector contracts. Either role makes it a pricing
  dependency for omission, required-source completeness, and replay. Only the rate role carries pricing-evidence
  authority, so an accounting-only API or schema document cannot accidentally
  claim that it published a price.
- The parser boundary returns model observations together with source-level commercial facts,
  acquisition inputs and reviewed vocabulary. Every dispatch branch returns the explicit source
  result; model-only leaf parsers are adapted there without a runtime array-or-result bridge.
  Live model types contain only model pricing and scoped state observations. Independent facts
  cannot depend on a selected model row or disappear when the source has no model observations.
  Compilation writes them once at source level; persisted model-carried inputs remain readable,
  deduplicated and provenance-checked for replay.
  Source ownership does not relax admission: services retain their exact model, region, listing
  or instance relationships, and accounting contracts establish neither a price nor an offer state.
  Missing regional accounting cannot borrow another source's acquisition evidence. Provider-native
  rules use typed canonical terms, bindings, selectors and vocabulary rather than raw control markers.
  Scoped price states remain distinct from whole-model pricing dispositions. Unknown raw evidence
  stays raw, and incompatible old extractor versions preserve accepted partitions instead of
  reinterpreting legacy payloads. Provider guides own native admission details.
- The refresh summary reports canonical pricing commercial additions,
  removals, changes, provenance-only changes, and retention.
- `KMODELS_PRICING_RELEASE_INPUT` is a reviewed manual release input for
  explicit fresh-empty, provider-removal, emergency pricing withdrawal, and
  accepted-pair-bound safety findings. Scheduled adapters do not infer or emit
  those operations.

## Durable outputs

Collection has four data layers:

1. allowlisted upstream response bodies, bounded and process-local;
2. minimal public parsed pricing inputs for deterministic local compilation;
3. the normalized, validated, audit-rich accepted catalog/pricing pair;
4. deterministic, pair-bound UI and JSON-export projections.

Only layers 2 through 4 are durable. Consumer code never reads layers 2 or 3
during normal development, build, or browser execution.

Git tracks only `data/catalog-snapshot.json`. The referenced archive contains the generated state:

- `data/catalog.json`
- `data/pricing.json.gz` (the gzip-compressed canonical pricing envelope)
- `data/pricing-inputs.json.gz` (catalog-bound, public-only parsed compiler input)
- `data/website-assets.json` (the pair-bound UI asset index)
- `data/website-assets.pack` (individually compressed audit-free UI assets)
- `data/export-assets.json` (the pair-bound public JSON-export index)
- `data/export-assets.pack` (individually compressed public JSON exports)
- `data/fetch-state.json`
- `data/quarantine.json`
- `data/refresh-summary.json`

Candidate preparation overlaps canonical serialization with largest-first,
work-conserving provider validation, then freezes the exact accepted candidate.

Candidate preparation also accepts an optional inference ID mapping bound to the same catalog and
price snapshot. It adds `/pricing/inference.json` to the export pack and its hash to the existing
pair identity. Recovery stores and verifies that small resource with the pair and repairs an optional
`data/inference-pricing.json` mirror. Without a mapping, legacy pair identities and canonical payloads
are unchanged. Provider extraction of these direct mappings remains under migration; this optional
input does not authorize generating a mapping from display aliases or refreshing durable data.

Hydrated mirror recovery uses the same single semantic-validation pass instead
of validating the decoded pricing graph twice. One projection stage compresses
independent entries and the UI/export profiles concurrently before the accepted-pair
pointer advances. The atomic current pointer and its immutable pair snapshot
remain authoritative during collection and recovery; canonical and derived
mirrors are repaired from that pointer after interruption. Once
those mirrors are durable, superseded local snapshots are removed. GitHub retains archives for
seven days and preserves the current snapshot through an extended refresh outage.
The checked-out pointer identifies the pair. `vp node scripts/catalog-snapshot.ts hydrate`
verifies its archive and restores the ignored mirrors and local recovery baseline before use.
Hydration can reuse a local baseline only when all member digests (including the presence or
absence of optional inference data) still match the restored archive and there is no local
accepted-pair pointer that could override it. An explicit archive always restores. Both shard
collection and merge require this clean baseline, so an interrupted local commit cannot become
the implicit input to a retry. Direct collection writes the replay, fetch and quarantine
mirrors after the pair commit, so an interruption can leave them behind the new pair.
Before retrying either flow, hydrate again against the original pointer.
Both `vp run prepare:assets` and `vp run compile:pricing` read and validate those mirrors directly.
`prepare:assets` regenerates
projections, while `compile:pricing` checks the parsed input against the checked-out catalog,
reassembles canonical pricing, and then publishes the resulting pair and projections. An invalid
pair or mismatched compilation input fails before publication and leaves the mirrors unchanged.
Crash recovery is reserved for collection and explicit recovery, where the local accepted-pair
pointer is authoritative. A reviewed pricing withdrawal may temporarily leave a
safe pricing-only source record in the catalog; the next successful fresh
provider publication prunes it.

During development, Vite lazily opens only the requested UI or export pack and
serves gzip slices or decoded streams. Production validates the two pack
indexes and their shared pair identity, then streams public assets into ignored
`dist/`. Both derive [paged exports](price-lookup.md#downloading-large-exports)
from the export pack without parsing `data/catalog.json` or decompressing
`data/pricing.json.gz`. The website loads only `/ui/` projections. The
public catalog profiles and audit-rich canonical data remain available at the
explicit `/catalog/` and `/pricing/` endpoints. Do not commit duplicate endpoint
assets under `public/`.

The complete audit and lookup entries are private inputs to paging. Public assets also
include complete provider partitions under `/pricing/lookup/providers/` and
`/pricing/lookup/coverage.json`. These are generated from
the same accepted pair before publication and carry its identity and provider freshness. The
[unit-price package](price-lookup.md) receives those exports from its caller; collection does
not insert data into the npm package.
