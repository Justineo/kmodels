# Refresh and repair evidence

Status: current

The [autonomous self-healing loop](self-heal.md) triages actionable refresh drift, runs a
single-model repair attempt against saved official public evidence, and enforces a hard
deterministic verification gate before auto-pushing to `main`. Its automated checks
do not replace the evidence boundaries below or
establish semantic completeness.

## Decision

Treat source acquisition, extraction contracts, catalog acceptance, pricing acceptance and repair
investigation as separate decisions. A successful publication does not prove complete commercial
coverage. A diagnostic does not establish a code defect, and an unavailable source does not
establish that its published schema changed.

[Collection](collection.md) owns transport, source roles, retention and durable publication.
[Automation](automation.md) owns the repair sandbox, trusted checks and delivery. Provider guides
own exact identities, pricing policies, known source limits and reviewed fixtures.

## Review method

### Set a finite scope

For a targeted repair, use the admitted candidates, publication boundary and investigation deadline.
Triage considers the refresh report, quarantine state and open publication discrepancies. It
selects a repair using severity, incident history and replay evidence availability.
It keeps all findings bound to that source together alongside the verified public
evidence. The incident ledger retains sibling incidents and unbound provider findings. The skipped
list explains the decision for every remaining target, including those waiting for budget. Reruns use the latest exact-run
evidence, and source acquisition follows the admitted source.
Daily proactive provider rotation is retired; broader multi-provider or architecture reviews are run
explicitly on demand.
For a comprehensive review, define the provider queue and acceptance conditions first. Prioritize
wrong prices or quantities, identity loss, misleading states and regressions; select further cleanup
only for a concrete correctness or maintenance benefit. Complete provider rounds and a concentrated
shared review, then freeze the closing list. Reopen accepted work for new concrete defects, not to
exhaust every possible coverage improvement.

A non-blocking hypothesis outside the admitted work gets a bounded source/local investigation and
an explicit limitation if evidence remains insufficient. This does not waive the evidence or status
requirements for an admitted candidate. Correct invocation errors and test an independent explanation
before calling a source, contract or tool unavailable. Neither time spent nor a scheduled review slot
establishes completion. Keep execution progress local; update guides with the current rule and reason.

### Follow the claim through its owners

Read the complete requested provider/module scope, including its discovery and transport dependencies,
parser, commercial/accounting mapping and consumers. An ordinary localized repair does not require
reviewing unrelated providers. For each affected claim, establish:

- **Native authority:** the exact model, route, API family, table/section or typed field that owns the
  claim. Visible labels and local headers establish meaning; internal DOM keys, quoted examples,
  similarly named SDK fields and neighboring tariffs do not supply missing semantics. Inspect
  first-party navigation as well as the currently configured source set: a missed page can omit a
  tariff without producing a parse error.
  A counterpart linked from that navigation, including another language view, can replace a
  broken source after its claim ownership and actual parser replay are verified.
- **Independent facts:** distinguish identity/capability, numeric price, billable quantity,
  acquisition method and selector evidence, using [pricing coverage](pricing-coverage.md). Preserve
  known siblings and explicit unknowns. Validate fields actually consumed by those facts; do not
  add audit-only fetches or make a service fact depend on an arbitrary model carrier.
- **Consumer behavior:** follow parsed facts through canonical scope, retention, persisted revisions,
  unit-price exports and UI projection. Confirm the original defect disappears without changing
  unrelated facts. When quantity or scope changes, exercise both a known calculation and a relevant
  unknown/missing-input or disjoint-scope control. Use distinct quantities where totals overlap cache
  or modalities so a superficially plausible total cannot hide a wrong mapping.

For lifecycle and pricing reviews, check retired identities against model offers, linked services,
and exact inference IDs. Check the owner and effective scope of the shutdown, including versions,
endpoints, and regions. A model card can retain historical rates and endpoint rows after shutdown.
Separate that evidence from a retained commercial partition after a failed refresh. Replay a
still-callable deprecated sibling and preserve independently published provider service rates.

Fix the owning parser or shared boundary. A UI exception, synthetic commercial state or raw-text
control protocol must not compensate for an unresolved source contract. After a justified change,
review the full requested scope for removable repetition, indirection and unconsumed dependencies;
preserve observable contracts and leave already-clear code alone.

### Verify the repair at the changed boundary

Replay the actual affected parser/assembly on saved first-party evidence, with the reviewed manifest
and required catalog context. Use a reduced fixture that retains the relevant ownership, labels,
types and scope, and demonstrate the old failure when practical. Passing neighboring fixtures or
fallback behavior is not reproduction. Assertions should test the claim and its independent siblings,
not mirror implementation structure. Do not add tests that merely assert this guide's wording.

For a report of missing prices, identify the published outcome for the selected context. Compare
its source evidence, canonical state, website offer, query result and rendered result. An included
operation can have zero rate rows at every stage. Repair the first stage that loses its outcome
or gives the viewer a contradictory answer. Verify the metered sibling and switch back in the UI.

The evidence CLI's full `scope: source` body already has the collector's normalization and bundle
envelope. Replay that body unchanged. Raw indexes and isolated companions support navigation or
local diagnostics; a manually reconstructed bundle's decoding failure does not establish a source
or parser defect. Inspect saved output when a tool preview is truncated.
Use `scripts/replay-catalog-evidence.ts` for a pinned complete-source parser replay. It validates
the source ID/body hash, uses the saved observation time, and rejects with a nonzero exit status.
Context-dependent parsers require explicitly saved parsed catalog models; no current prices or
invented facts are filled into missing context. The output states `stage: parse`, which cannot
establish assembly, calculator parity or adoption. A wrapper that prints a caught error and exits
successfully is not successful replay evidence.
Metadata-only context is sufficient only for adapters that consume metadata alone. Price overlays
that depend on earlier parsed rate facts require that real context and reject its absence.
Preserve existing negative controls during repair. Do not delete a failing case or weaken its
assertion to make a patch pass; first establish whether current owned evidence actually changes
that contract. Verify an acquisition locator's complete parent/leaf path, not just nearby matching
tokens. A repair report and passing tests do not replace review of the proposed diff.
For an in-scope quote with an exact model or route owner, an unreviewed meter or unit must preserve
the known amount, currency and native label as raw evidence. A diagnostic alone does not conserve
that quote. Unknown identity cannot assign it to a guessed model, and raw amounts do not authorize
executable counters, conversions or free-offer states.

Check whether a producer fix also affects accepted stored data; changing an extractor does not repair
an older partition automatically. Replay the transition from the incorrect accepted fact through
reconciliation and publication; clean parser output alone cannot prove the correction survives retention.
Use offline pricing compilation only with admitted inputs and
current extractor/revision guards, and projection preparation only when the canonical pair is already
correct. Do not force an obsolete replay to make a source fix appear adopted. Changes to executable
pricing or exported scope need proof in the actual built/packed consumer path as well as in-memory
assembly. Run focused checks during editing and the affected checks after the final relevant edit,
using the [validation planner](testing.md#required-validation). Revalidate changed upstream inputs
before delivering that exact tree. Workflow publication permissions
and retry limits remain owned by [Automation](automation.md).
Verify the published commit as well as the workflow result: refresh can pass collection, validation
and build but safely skip publication after main advances. Source interpretation changes also need
an extractor-version bump so accepted evidence and replay remain attributable.

## Diagnostic boundaries

- Acquisition reports native HTTP status, bounded sanitized errors and independent dependency
  histories. Authentication, configuration, reviewed URL controls and resource limits remain
  operational failures. Invalid successful-response JSON, owned envelopes and contradictory
  pagination are extraction-contract failures even when the transport discovers them.
- An optional dependency reports its own cause and `bundle` or `claim` impact. A claim-local failure
  can coexist with fresh independently observed facts. A missing rate bundle retains the complete
  commercial partition; optional accounting-only omissions remove acquisition mappings without
  erasing known rates. An explicit required-input policy still applies.
- A fetched document whose interpretation failed remains failed. Its successful HTTP response
  cannot reset its failure streak or last-success time. Recovery resets that history; dependencies
  no longer observed by the current source are retired.
- Contract findings retain their original observation cohorts, including callbacks before a later
  exception. Cohorts can overlap or measure different populations; never add their denominators.
  Reports bound contract findings and dependency failures independently to 16 entries each, retain
  deterministic ordering and expose omitted counts.
- Accepted local contract loss, unrelated additive extensions and rejected publication remain
  distinct signals. Native price-cell reconciliation is separate from catalog and usage-schema
  diagnostics. A source investigation retains independent provider or pricing validation context.

## Investigation admission

Repair investigates persistent consumed-contract drift even when bytes are unchanged. Purely
additive unused fields stay informational even when unrelated source bytes change; they do not
demonstrate a broken consumed contract. Periodic discovery review assesses new semantics outside
the current parser boundary. Truncated evidence remains reviewable because omitted diagnostics
cannot establish that every finding was harmless.
Expected contracts must also come from the exact product and API being consumed. Do not treat a
parameter from a related product, optional card metadata, or an excluded weights-only definition
as a missing billing contract. Preserve a negative control for a genuinely missing consumed field
when removing a false expectation. New capabilities enter the shared task/price vocabulary from
owned evidence; they do not inherit another protocol's prices or accounting.
Known missing accounting, endpoint, identity, currency, owned tariff/API scope, tier and served-tier
contracts can require investigation while publication succeeds. An unknown meter or unbound product alone is not proof
of an implementation defect.

Separate missing acquisition evidence from changes to a captured usage guide.
For a partial usage contract, defer only when every diagnostic describes an unknown
input owned by a failed, registered claim-local document. Keep all matching dependency
IDs, including overlapping witnesses. Require complete accepted findings and failure lists.
Unexplained fields, rejected findings and separate pricing obligations still need investigation.
See [pricing review and repair](self-heal.md#pricing-review-and-repair).

For DeepSeek web requests, compare the parser output with the two price pages only when
the corresponding billing guides were captured. Track a missing service rate or dated
exemption through replay and the deployed service books. A generic commercial rejection
or an increase in the number of normalized model prices cannot prove a service repair.

This includes a previously consumed card input/output amount, public API price field or cache
billing policy becoming unreadable. The native reconciliation reason and bounded sample survive
even when accepted source bytes and a retained commercial partition are unchanged. Generic usage
envelopes and unused SDK/promotion types are not monitored as pricing contracts.
`unsupported_pricing_cell_preserved` identifies an owned published price cell retained as raw
evidence and enters admission even when its canonical fallback is `unknown_meter`. Reconciliation
classifies that cell as unsupported and retains its bounded source sample in the diagnostic;
the independent raw fact retains its original quote. A successful sibling rate or accepted
publication cannot close this mapping gap. Generic unknown
meters without this source-owned diagnostic remain insufficient to establish a parser defect.
The repair handoff carries the native reason and sample even when the same attempt also has a generic fetch message.

For a repairable native price cell, identify the model or service, meter and applicable scope in
`repair_subject`. Include a label when it defines what is billed. Keep quoted amounts, observation
times, page digests and item counts out of this identity. Public reconciliation binds the complete
set of distinct reason and subject pairs to a single digest before limiting display samples. The
same digest must reproduce on the baseline and follows the incident through admission and patch
reuse. It identifies the failed checks, not the correct price. A later successful publication
retires earlier proposed edits for that obligation. Historical reports without subjects keep
their previous identity and cannot supply a continuation for a newly scoped failure.

Repair of a new pricing option must distinguish changed parameter values from new billing
semantics and from a limitation of the shared representation. Reuse typed conditions and provider
vocabulary when they express the source exactly. Verify the source amount, denomination, unit,
applicability correlations and validity through assembly and the public/UI consumers; preservation
as raw alone is not a completed mapping. If exact representation is unavailable, name the missing
semantic capability and keep the quote and investigation explicitly unresolved. Specific source
fixtures remain necessary evidence, but fixed model names, tariff keys or parameter values do
not establish that the shared model supports future options.

A public source or dependency with two consecutive HTTP 404/410 failures enters relocation review.
Native status is authoritative; prose matching exists only for older reports without that field.
An exhausted hard byte limit enters capacity review on its first occurrence, including
claim-local companions. The triage decision identifies the affected input and its ceiling. A
discarded body cannot verify a parser repair. An increase beyond the reviewed bundle budget
requires a new bounded acquisition design or evidence for a revised budget. Crossing a
fixed public document's memory buffering threshold is handled by collection itself.
An exhausted pagination budget enters investigation immediately. Other public acquisition
failures enter investigation when the catalog is rejected or pricing fails, the source or bundle
dependency has failed three times in a row, and its last success is absent or at least a day old.
Separate provider throttling, transport, access, size and pagination failures from relocation.
Page numbers remain in the observations so changing offsets do not create new outages.
The next scheduled capture tests recovery. Require a complete, accepted source and a fresh,
verified public partition before clearing a root acquisition failure.
A source move requires an independent first-party index or link and verified replacement content.
Transient acquisition and authentication failures remain incomplete evidence, rather than parser
repair instructions. Missing optional credentials remain normal configured scope.

Closing a candidate requires source evidence and the checks appropriate to its conclusion.
An evidenced repair may proceed to validation while independent candidates remain pending or blocked.
Their next actions stay visible in the checked scope. A healthy no-op still requires a verified
no-defect conclusion for every admitted candidate.

## Periodic review

Each deployment independently checks the registered [public consumer contracts](self-heal.md#incident-evidence-and-publication).
Healthy refreshes can nominate new contracts through [budgeted blind comparison](self-heal.md#blind-semantic-review).
A discrepancy can start an investigation even after a healthy refresh. Broader source-to-consumer
reviews run on demand using the [review method](#review-method) and
`vp node scripts/fetch-catalog-evidence.ts <source-id>`.

When conducting a comprehensive manual review, examine discovery, identity/lifecycle, pricing
inventory and scopes, accounting, retention/replay, lookup/display behavior, and simplicity against
current first-party evidence rather than limiting the audit to existing error signals. Record
evidence limits and deferred items separately from proved conclusions.

## Evidence and conclusions

The manifest-backed evidence CLI reports source/dependency hashes, fetch outcomes and attempt
times. Its complete source and acquisition receipts use the same encoding as scheduled repair
captures and can be opened by the same replay command. The published catalog retains hashes
and sanitized diagnostics.
A refetch establishes current state; only a matching hash establishes identical refresh evidence.
Hash mismatch limits historical attribution, but does not invalidate an independently reproduced
current defect. Authenticated bodies cannot become public evidence artifacts.

An operator-authorized historical-data repair pins the accepted pair and original source revisions
before mutation. Prove which interpretation is unsupported, and assert that literal source quotes,
evidence revisions, observation clocks and unaffected facts survive. Without the original evidence needed to
establish a replacement, withdraw the unsupported interpretation to raw/unknown; do not flip a label,
add a new API contract or backdate a current observation into that snapshot. Publish through normal
pair preparation/commit APIs so validation, projections and crash recovery remain intact.

If upstream data advances, compare the common ancestor, local normalization repair and incoming
facts. Keep new identities/quotes and their true revisions; carry local corrections only across
unchanged claims, and investigate overlapping changes explicitly. Preserve retained price-source
revisions separately from current catalog metadata and unaccepted candidate inputs. Pin the reviewed
candidate again before publishing. Automatic repair still cannot edit generated data or bypass its
admitted patch boundary.

When discovery rejects a bundle, `fetch-catalog-evidence.ts SOURCE_ID --index` retrieves its reviewed
root index. Examine first-party navigation and exact paths before concluding that commercial
content is unpublished. Do not weaken count, identity or trust bounds to make an investigation pass.

A healthy no-op is permitted only when every admitted candidate has independently checked
`not_a_defect` evidence and the patch is empty. Missing evidence, blockers, pending reviews and
repaired candidates cannot become a healthy no-op. Missing acquisition evidence has its own
admission item, so an unrelated healthy review cannot hide it.

A repaired outcome requires a concrete admitted patch, all four repository validations and
portable-package checks. The trusted publication job applies it to latest `main`, repeats
validation and commits the exact validated tree with a normal non-force push. Conflicts, rejected
pushes and missing delivery fail that repaired outcome. A verified no-op requires no publication.
Investigation or framework failure creates no issue. Remote execution and delivery are verified
by their CI outcomes, not inferred from local fixtures.

## Evidence limits

Reviewed URL discovery checks selected hosts, paths, suffixes and counts; it does not inventory
every excluded link. Fetched-page coverage and parser coverage therefore need independent review.
Retained pricing, accepted counts and unchanged hashes cannot establish semantic completeness.

Unavailable public rates, ambiguous denominators, missing acquisition fields and private
adjustments remain explicit unknown or raw facts with local incomplete-cost behavior. Provider
guides describe those boundaries; copied search results, naming resemblance and another provider's
price cannot supply missing first-party authority.

Use deterministic code for established rules, identities, units and mappings. Use the repair agent
for evidence gathering, multi-document investigation and executable regressions. The Vercel Jev
checks remain manual experiments; scheduled refresh and repair do not run that classifier.
Consider an additional intelligent node only when independently reviewed real cases show repeated
semantic decisions left after these checks. Include insufficient evidence and measure incremental
confirmed defects, false dismissals, unnecessary reviews and investigation cost.
