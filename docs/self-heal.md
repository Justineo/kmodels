# Autonomous self-healing contract

Status: current

A repair is complete when a fresh published consumer satisfies the failed obligation.
Triage records the evidence. Admission decides whether to spend, reuse a proposal or wait.
Generation and verification operate on isolated checkouts. Publication adopts the exact
verified patch. The journal records settlement before requesting a refresh. Deployment
independently proves recovery. An idle refresh can still have outstanding incidents.

## What lets work proceed

Each decision must name the fact it protects and the next observation that can change
the result. Scope a failed check to the affected source, proposal or consumer. Unrelated
checks continue with their own evidence.

| Decision     | Evidence needed to proceed                                              | Recovery path                                                                                                     |
| ------------ | ----------------------------------------------------------------------- | ----------------------------------------------------------------------------------------------------------------- |
| Acquisition  | Reviewed host, bounded directory and complete responses                 | Recapture missing public inputs. Replay a proven directory move. Preserve ambiguous changes for discovery review. |
| Selection    | Reproducible failure on the current source or provider                  | Queue eligible siblings independently. Preserve blocked inputs and the reason in the triage packet.               |
| Generation   | Settled history, reserved budget and failing baseline                   | Resume verified feedback or reproduce a failed session under the limits below.                                    |
| Verification | Owned diff, before/after replay, passing sibling and publication checks | Reuse an interrupted proposal without model spend. Review shared code outside the provider writer.                |
| Delivery     | Current main and the exact verified bytes                               | Retry stale publication from current main and check the resulting commit.                                         |
| Consumer     | Deployment receipt and the affected fresh public exports                | Recheck unavailable sources, investigate confirmed mismatches, and close only the matching obligations.           |

An unknown source contract, missing credentials or a change to the verifier itself can
require maintainer review. The writer cannot broaden its own permissions. Extract shared
decoding into a separate module when it would otherwise prevent repair of a provider parser.

## Incident evidence and publication

The `catalog-incidents` branch holds a data-only `incidents.json` ledger. Its Git history
preserves observations, repair outcomes, evidence digests and references to exact workflow
runs. Raw public receipts remain in the upstream artifacts for their configured retention.
The journal writer checks out trusted code separately from generation and retries concurrent
updates without forcing the branch. An absent incident in a later report leaves its state intact.

The same journal holds repair spend and semantic review reservations. Before migration, triage
imports the legacy Actions cache once. A missing cache with attempts in the last 24 hours
keeps the run in observation mode until the ledger is available or the window clears.
The configured repair model's price is a condition for paid work. Catalog publication validates
the data independently of the model used by self-heal. Before requesting a generation allowance,
triage checks the built-in adapter against the accepted snapshot. Missing or ambiguous rates
defer payment until a later run can resolve them. Evidence capture and saved proposal replay
remain available. Custom commands enforce their own metering. Semantic review prices its actual
sample before reservation. Both paths check the exact request again before dispatch. Invalid
packs and evaluator errors still fail visibly.

The trusted admission job records a full generation allowance against the current journal
before the generation job can use the key. Rerunning generation alone cannot reuse a prior
attempt's allowance. An interrupted workflow retains its reservation in the rolling window
and suppresses duplicate work on the incident. Missing usage keeps the reserve. Confirmed
zero-use preflight and generation failures release it without consuming verifier feedback.
Replaying saved bytes requires no model allowance. A completed no-patch session still
counts as a repair attempt.

Settling `deferred` or `dry_run` leaves the incident open. Replace `selected` with that
outcome only for the same incident, provider and run after its last reservation settles.
These outcomes preserve the prior proposal and unused verifier feedback. A late settlement
cannot change a newer selection. A dry run supplies no publication proof.

A zero per-run or window ceiling disables paid generation. A manual `observe_only` run
applies a zero ceiling without changing repository configuration. Triage still records every
source or provider group, its evidence or missing input, the budget decision, and its next
step. Retrying a rejected patch requires unused verifier feedback for a replay-proven
patch. Triage must recover that exact patch and feedback before scheduling the retry.
If the retry returns the same verifier feedback, a different patch digest alone cannot
fund another attempt.

When generation ended with `no_patch` or `generate_failed` and there is no patch or
feedback, a later refresh can earn one additional attempt per diagnostic and extractor
version. The observation must be at least one rolling window newer, name a refresh run
and attempt, and carry bound evidence and a fingerprint for a pure source parse failure.
New work takes priority. Admission rechecks the selected observation and prior attempt
in the journal. The isolated preflight must reproduce the failure before payment.
Settlement records a single-use digest. Unrelated commits, clock expiry alone, manual
probes and repeated HTML churn cannot renew it. Existing budget ceilings still apply.

A source can recover without an automated patch. For a parse failure, deployment
requires a changed digest or extractor, a positive parse, fresh accepted catalog and
pricing where offered, and the actual provider, model and applicable pricing export bytes.
Only the matching source incident and quarantine findings repeating the same failure from
the same run receive this recovery receipt. It proves current availability and makes no
claim about the cause of the historical failure.

For a native pricing failure the repair identity includes the digest of the full set of
[affected billing subjects](refresh-repair-audit.md#diagnostic-boundaries) when available.
Changing a model, meter or charging condition can start new work. Reordering rows or changing
an unrelated page cannot. A repeat observation while publication is pending keeps the patch
binding and advances the minimum acceptable snapshot time. A matching deployment receipt
ends that attempt. A later failure can then earn a new reservation on the same extractor
after admission checks the selected run and its evidence. A previous patch cannot supply
continuation feedback through a subsequent successful publication.

The publisher timestamps its confirmed outcome. The journal uses
that time to require a newer accepted snapshot, even when the refresh starts before the journal
runs. A read-only deployment job captures official evidence and the relevant public
assets, checks their digests and replays each contract without networking. Its 30-day artifact
holds the original inputs and the result for each check. The journal reads events from the
artifact. Only its ID and the discrepancy flag pass through workflow outputs.

- For a published source parse, contract or pricing repair, the audit binds the observation,
  publishing run, patch digest and revision. It checks a later accepted refresh, successful
  fetch state, positive extraction, no remaining failure of that obligation and the
  exact deployed assets. A catalog-only manifest requires the two catalog assets and
  explicit unobserved pricing. A pricing repair needs a normalized rate carrying that source's
  evidence in the fresh public lookup. A catalog repair needs every source-owned model UID
  in the public partition. The same bytes may succeed under a corrected extractor. This
  receipt verifies publication and resolution of the source diagnostic. For a parse-only
  incident, separately recorded, fully enumerated accepted field signals stay open as
  their own work. A rejection, incomplete evidence or pricing failure still blocks closure.
  Dedicated semantic
  checks still own individual field and price correctness. Older reports cannot reopen
  or repurchase a published repair. A later recurrence is a new observation.
- A root acquisition failure may have no complete response. Wait for a successful bounded
  acquisition, accepted assembly, a positive parse and matching public exports. A successful
  parent fetch cannot clear a failed companion. For oversized companions, retain their
  exact keys and require a successful fetch receipt for every key in that same snapshot.
  Incomplete dependency lists cannot establish recovery.
- A single source pricing diagnostic that was queued or blocked by a recent incomplete
  repair can recover independently on a changed source digest or extractor. For a
  `rejected` repair, require the rejected attempt's patch and verifier feedback digests
  for that same incident and run. The usual fresh extraction, diagnostic and public
  pricing checks still apply. This proves recovery of the source and leaves the rejected
  attempt intact. [Exact pricing obligations](#pricing-review-and-repair) can also
  establish recovery when the source bytes are unchanged.
- A provider assembly repair needs the original assembly digest, exact verified patch and
  a subsequent accepted snapshot. Compare the provider's complete set of model UIDs to the
  deployed partition. Where pricing applies, require the matching fresh price lookup with
  all model references and a numeric rate. A message-only quarantine cannot receive this proof.
- The NVIDIA, Cerebras and Vercel inventory checks enumerate the IDs in the provider's
  public model API and require each one to appear as an API ID in the fresh consumer export.
  NVIDIA also requires each declared endpoint path on the unique matching API variant.
  For the retired Vercel Auto price-page request, require the explicit unpriced router,
  its exported API ID and a complete dependency report without that page failure.
  A new ID is checked on its first observation. Absence from the current feed does not prove
  retirement. The Gateway check also verifies delivery modes declared by its WebSocket tags.
  Streaming speech, realtime voice, and realtime transcription have distinct source evidence.
  Vercel documents its streaming speech and dialogue examples in [ElevenLabs on AI Gateway](https://vercel.com/blog/elevenlabs-on-ai-gateway).
  The live inventory supplies the current model IDs and tags.
- Price audits query the deployed lookup and verify amount, currency, unit, scope and source.
  They run even on first publication, with no history or blind nomination required.
  DashScope checks the audio input and text output rates for one model in Beijing and Singapore.
  For an explicitly retained partition, validate its owner, capture hashes, mapping and
  snapshot versions. Require an earlier observation and a failed pricing attempt at the
  snapshot time with the same failure code as the refresh report. Record `inconclusive`
  with the evidence digests and retain the failure details in the audit artifact. Skip
  rate comparisons because the prices describe a prior observation. The audit still exits
  nonzero and independent checks continue. Invalid bytes, inconsistent receipts and a
  stale partition marked fresh remain errors.
- Cerebras checks both directions for each exact public ID. For preview zeros capture and verify
  the independent [Developer price witness](providers/cerebras.md#published-rates).
- Anthropic checks direct API rates independently corroborated by the
  [overview and detailed tariff](providers/anthropic.md#independent-price-audit).
  Both documents are sealed together. Their agreed facts must survive a new provider capture
  before the same consumer checks can authorize a repair.
- NVIDIA checks the official Build card, the fresh collection receipt for the retired
  `nvidia/embed-qa-4` endpoint and the exact public catalog variant. It closes only the
  corresponding missing operation incident.

After recording a confirmed discrepancy, deployment dispatches the ordinary self-heal
workflow. Scheduled triage also reads open consumer obligations from the ledger on a clean
refresh. It captures the official guide and current public exports again, then runs the
same check offline. A confirmed mismatch triggers a separate anonymous capture of the
provider's reviewed inputs. Triage admits paid work only when offline provider assembly
and the rebuilt consumer reproduce the same failed paths on that capture. Source hashes,
consumer checks, and acquisition times stay distinct from the original refresh. Unavailable
inputs, changed discrepancies and inconclusive checks remain visible without authorizing
a patch. Candidate replay must repair every failing path and preserve the passing paths.
To close the incident, a later deployment must verify every previously failed path against
fresh public consumer data.

## Supervising self-healing

`supervisor.yml` runs on its own schedule and can be dispatched on main. It requests a
fresh self-heal run after 90 minutes without activity. For the latest automatic run it
can retry an interrupted verification, publication or unsettled journal job once.
The failed job and ledger outcome must agree. This retry never restarts generation.
Each inspection freezes the
current main revision, accepted catalog, journal and clock. It exercises maintenance
health, candidate accounting without source bodies, the due review queue and, when
available, the next sealed review archive. It uses the production functions without
running an investigator, writing review decisions or paying for a nomination.

Only a reproducible probe failure can commission a code change. An unavailable archive,
an ineligible source and an invalid capture cannot authorize a reader repair. An
ordinary provider rejection, no-patch session or failed workflow alone carries no such
authority. The supervisor does not infer a successful recovery from a green run.

The journal reserves one repair allowance before exposing the model key. The writer
gets at most 75% of that allowance. A fresh reviewer has only the remaining balance.
Both use `gpt-6.3-astra` with high reasoning through the metered adapter. Missing usage
retains the reservation. Each stage can spend at most once per rolling window. The
provider model setting remains independent.

The supervisor accepts changes only inside named function bodies for the failing stage.
The provider writer cannot reach these files. Neither writer can change the supervisor,
workflow permissions, budget enforcement, model adapter, publication gate or tests.
A new role or wider repair boundary requires a change to the trusted controller.

An isolated verifier must reproduce the original failure, preserve passing controls
and validate the candidate on the same inputs. Archive replay must retain the eligible
witnesses, reject a changed sample and refuse a forged witness URL. Treating a failing
archive as retired cannot satisfy recovery. A clean publisher rechecks the proposal
against the pinned revision, pushes only the approved and validated bytes, records
spend and requests ordinary self-healing. Subsequent inspections exercise fresh inputs.
The supervisor never closes provider incidents. Their deployed consumer checks still
own recovery.

## Maintenance health

The triage packet's `health.json` reflects the checked-out accepted snapshot and the incident
journal before the current observation. It reports retained price ages from provider observation
times, open and awaiting-proof incidents with their next actions, tracked recurrences and
separate counts of confirmed, refuted and unresolved nominations. Repeated failures keep the
earliest recorded time until recovery. The next regression starts a new interval.

The `followup` section uses the scheduler's queue. It reports due reviews and due findings,
the next review run and audit, and the latest completed review's timestamp. The unresolved
count includes findings outside the 28-day window, those waiting for the next evidence
check and those that exhausted their document allowance. An empty queue alone cannot
establish that all findings were resolved.

The repair counts use the journal's latest attempt per repair input. A published patch counts
as recovered when its matching receipt supplies a dated fresh snapshot. The median measures
first observation to independent verification for attempts with both clocks. Older receipts
without these timestamps remain outside the timing sample. Missing history cannot establish
an absence of past incidents. A partial refresh can leave old prices in an otherwise new catalog.

## Pricing review and repair

During a sharded refresh, compare the previous and candidate website packs by exact active
model UID. Record `Incomplete`, `Unknown`, media estimates, credit and pass-through references,
full or partial `Varies` and lost numeric columns in
`pricing_review`. Compare the actual rendered summaries so an extractor or display change cannot
rewrite its own baseline. Include persistent cache-only prices and text generation prices
missing an input or output alongside cache. Replacing an exact rate with an estimate counts as a loss.

Keep numeric quotes under review too. Compare fresh replay inputs for the same provider,
source and model UID before display grouping. A missing, still-current meter, currency, unit
or condition combination is a `Lost scope` hint even if every amount is unchanged. Skip
expired, future and unresolved validity. Separately flag a `Changed quote` when the displayed
summary changes, including the unit and reference basis. Ignore the moving observation time
but retain published boundaries. An ordinary price update can also trigger review.

Compare previous direct mappings with the same active model identities on fresh automatic
refreshes. A lost direct ID is a review hint even if all of its rules disappeared. Exclude
aliases, newly unreviewed IDs, retained partitions and explicit provider replacements.
Probe each mapped inference ID once using
the same checks as `check-price-assets --list-inference-gaps`. Preserve affected IDs on their
owning active variants even when the overview can show a reference rate. Ordinary missing
selector choices alone are not a finding. A finding is a sampling hint. A regional range, an unavailable offer
or a retired model gives no authority to invent a price.

Use the existing refresh cycle. Give actionable repairs priority. When triage is idle and the
budget ledger is available, run the review planner even if other findings await evidence or
retry. Observation, dry runs and provider-specific dispatches remain excluded. The planner
checks the remaining allowance before reserving a new review.

Prefer eligible providers with a new loss or quote change on the deployed snapshot. For these
providers refresh stale survey samples. Order matching official rows by lost rates, lost scopes,
changed quotes and then other gaps. Attach the stored website summary to the exact exported
variant UID only when the captured, deployed and local snapshots agree. Historical samples
never inherit current quotes. Interleave an unflagged row after three flagged rows when possible. Keep the reason
and expected answer out of the review packet. A pending publication holds its provider.
An open audit holds that specific check. Other deferred incidents can coexist with independent
discovery on verified samples. Survey nominations still need fresh reproduction. Existing budget
and deduplication rules apply.

A missing usage guide can leave optional accounting fields unknown while the published
rates remain valid. When `pricing_input_contract_partial` is the only repairable reason,
triage waits for acquisition only if the complete set of reported `/pricing-inputs/`
paths belongs to failed, claim-local usage documents. Match each path to the manifest's
`pricingInputKeys` and retain every matching failed dependency. This case alone needs
no replay shard or paid parser repair. A rejection, omitted diagnostics or dependencies,
an unowned path, another trigger or a separate pricing obligation still requires investigation.
Recovery requires successful fetches for the source and every recorded dependency in
the same accepted snapshot, normalized pricing with no remaining diagnostic and fresh
public evidence.

The trusted source audit runs on public inputs during collection and offline replay. It checks
explicit duration cells interpreted as token prices. For DashScope it independently reads
unqualified USD audio input prices per second in the Beijing and Singapore ASR tables,
including abbreviated units. A dropped row must recover its exact model, input meter,
amount, region and deployment scope. Estimates and mixed tariffs do not qualify.
An unsupported operation can also qualify
when a literal USD amount and denominator agree with the cell and the same source already
normalizes that operation with that unit and a unique meter. Keep estimates, unclear applicability and new operations
out of this automatic repair path. Inspect the native label and siblings before mapping a meter.
Retain the published amount, unit text, model and conditions. Removing the raw quote or changing
the scope cannot satisfy the positive rate check.

For [Azure Retail](providers/azure.md), the same scoped-quote comparison runs on the public
source and again at publication. Only a matching source diagnostic with an exact receipt can
replace the duplicate provider alert. The broader publication check remains authoritative.
Before funding a parser repair, check the affected meter IDs in the hash-bound raw
response. If all are absent, wait for another acquisition and keep every scope open.
A present meter, mixed diagnostic or changed envelope still needs investigation.

The trusted [DeepSeek](providers/deepseek.md) check reads both published currencies for
Search and Fetch. Require the matching billing guides before opening a web request obligation.
Replay on the same bytes must restore each direct quote with its request signal and unit,
both dated server-tool exemptions and no rejected pricing document. Verify both independent
service books in the deployed price lookup. Model prices cannot discharge this obligation.

The packet and journal retain the exact affected pricing keys, up to 5,000 per check. Verify
the same obligations on the baseline before spending. A later accepted refresh with unchanged
source bytes can close a standalone pricing finding even after a manual fix. For a
`deferred` pricing reconciliation, each diagnostic path must have recorded Retail scopes,
duration keys or the web request obligation for that path. Apply the same rule to an older `selected` incident only
when the budget ledger shows no outstanding reservation for its run and incident.
Any additional path without a corresponding check blocks this proof. Deployment must
verify all affected native meters by owner and region, or the normalized source facts and
matching exported per-second prices and locators. A hidden or shadowed quote without matching
public evidence remains open. Legacy incidents without these obligations cannot infer recovery
from a newer timestamp alone.
For each Retail incident, report missing accepted inputs and missing numeric exports
separately. Build the two indexes once per provider snapshot, keeping duplicate meter,
owner and region checks per incident.

## Blind semantic review

### Independent first-party evidence

The weekly survey and on-demand discovery start from every registered public catalog. They look
for relevant model and pricing references even when the catalog already contains a matching price
or identity. Each search considers public sibling sources, reviewed companions, same-origin links
from the actual index and the provider documentation URL on a reviewed host. It reads at most four
additional documents of up to 1 MiB each. New links need no provider code. Discovery does not
expand the collector's trust boundary or add dependencies to the hourly refresh.

For current acquisition, survey reuse and publication checks, the verifier reconstructs
the first four eligible documents from the captured index and reviewed sources.
Skip a survey sample whose sources no longer qualify. Only an archived follow-up bound
to its original journal run, sample digest and evidence digest can replay its original
selection of up to four documents. A newly registered companion can change the ranking
while the older link remains eligible. Rebuild eligibility from the sealed parent and
current manifest, check each exact URL and source ID, enforce current byte limits and
verify the captured hashes. Exclude duplicate bodies and alternate editions of the same URL.

A mention may supply context for a blind review. Only unambiguous, independently repeated
facts can activate automatic checks without
matching historical examples. For a globally owned, exact catalog ID, compare model identity,
literal limits, modalities and capabilities by meaning, including native fields defined by a
publisher dictionary. Duplicate identities and scoped claims are ineligible.

Build the candidate inventory from explicit first-party model declarations before joining the
provider's public API variants. Keep exact case and punctuation. A partner deployment, alias or
healthy neighboring row cannot satisfy that join. The report retains missing IDs supported by
only one document and ambiguous lifecycle matches as `needs_evidence`. They can guide a bounded
review but cannot authorize a repair. An independently confirmed omission enters the existing
catalog check. On-demand acquisition replays new checks offline before any review reservation.
An already active check needs no second nomination. Only a fresh consumer mismatch reproduced
on the provider capture can proceed to repair.

For connected sessions the Meta configuration table must repeat the overview ID. Its pricing
section and the linked tariff must agree on the amount, billing interval and inclusion of
silence. Check the fresh provider lookup for the exact realtime session meter and USD per second.
Identity and price have separate paths. Restoring an ID cannot close a missing rate. Unrecognized
units, stale partitions and changed companion evidence cannot verify a repair.

For ordinary text pricing, require independent agreement by direction and an explicit USD tariff
before testing an absolute amount. A model feed's numeric prompt/completion pair can corroborate
the scale of a separate per-million table or card. When the numbers agree but the currency is
unclear, only the dimensionless output/input ratio is testable. Both directions must be positive
and supported by the same two documents. Conflicts remain in the report. The published lookup
must be fresh, match the exact deployment and have one ordinary, source-bound rate per tested
direction. A different scope or missing evidence cannot authorize a correction.

The journal records the check category. Each deployment rediscovers the applicable facts and
checks the current public variants. A mismatch follows the existing independent investigation,
provider replay, repair and deployment verification path. A candidate cannot pass by dropping an
obligation. The report separates documents, IDs mentioned, matched checks and unresolved evidence.

### Blind nominations and field mappings

A healthy triage rotates blind comparisons across the provider registry. Each comparison pairs an official public source with API variants from an accepted main deployment. The baseline must match both the deployed catalog version and the refresh timestamp. Structured rows take priority over mentions. If the index declares no eligible IDs and neither the index nor its supporting documents match exported IDs, discovery follows up to two model links on its registered origin and seals their contents for replay. Each resulting suggestion retains the exact card URL and digest. Card excerpts alone cannot activate a publication rule. A mention can prompt investigation but cannot prove an identity or a discrepancy. The reviewer sees bounded samples and can nominate up to three hypotheses with counterevidence. It has no repository access.

The weekly **Survey public catalog declarations** workflow captures all registered providers with three concurrent workers and no model calls. Its report distinguishes captured, unavailable, sampleable and independently checked evidence. A second job replays the captures offline. It can learn declarative field mappings from model inventories, documentation tables and their data dictionaries. The source must own the field globally, the value must be unqualified and each subject must have a unique API variant. Single-document learning requires two matching model IDs and a counterfactual in which removing the selected exported field fails the check. The ledger retains the first evidence run for each mapping. New mappings trigger a deployment audit against fresh official and public data. A reproduced discrepancy enters the normal repair workflow. A survey with inaccessible providers or no paired sample for a registered provider reports incomplete coverage even if independently verified mappings from other providers were retained.

The survey preserves Vertex's exact managed Claude identifiers, including their dated
`@YYYYMMDD` suffixes. These versions cannot match an unversioned mention. The scheduler
excludes IDs outside the nomination schema before reserving a paid review.

For blind nominations the scheduler reuses immutable evidence from a successful main survey for up to eight days. It records that survey run on the review. This also works while the latest refresh is awaiting deployment. Without a recent survey, on-demand acquisition requires the deployed and checked-out snapshots to agree. A historical sample cannot fund or close a repair without fresh reproduction and publication evidence.

Discovery spends at most ten percent of the configured rolling budget, preserves one full repair allowance and caps each call at USD 0.10. The publisher's current model prices bound the request before sending. A reservation is durable before a model sees the input. An explicit pre-execution rejection uses the repair adapter's zero-cost status list. Unknown usage keeps the reservation charged. The normal repair admission and settlement share the remaining ceiling. An unchanged sample is not repurchased. A provider is visited at most once per budget window. Observe-only and dry runs skip paid discovery.

The incident ledger stores observations, counterevidence, dispositions, expense and the source deployment. When an official row includes pricing, blind review also receives exact-model request token rates from the public pricing lookup. A model index alone cannot establish absent pricing. A missing-price hypothesis can be refuted only when the same deployment exports both source-owned input and output rates with the exact currency, unit, denominator and ordinary request scope. Unmatched, conditional, stale and differently sourced rates leave the hypothesis open. The pricing partition and inference mapping are sealed together for replay.

For an unresolved finding the reviewer can request a reviewed companion or select a link from a registered public index. Follow-up retains the URL, digest and bounded excerpt. It can inspect a bounded number of reviewed indexes, revisit one outstanding sample per run for 28 days, and retain up to two additional documents per finding. A follow-up with new evidence takes the place of a paid call. For Cerebras the model card must match the exact published model ID and title. A published paid maximum and a native number matching the separately labelled Free Trial maximum refute the proposed unqualified discrepancy only when both exact values appear together in the owned statement. All other prose remains research evidence.

Follow-up excludes the original discovery card, alternate HTML or Markdown URLs for the same page, and byte-identical copies from new evidence. It can follow a relevant link on that card or look up a topic in the provider's public documentation index (`/llms.txt`) on an already reviewed host. A manual run of **Review published catalog semantics** processes up to four due samples without reserving a paid review. When a finding allows an equivalent context limit elsewhere, follow-up checks the archived full public export against the original deployment timestamp and catalog version. The compact request limit must also match the provider’s per-request value. Only an exact literal on the same unique API variant can refute the omission. This does not establish a structured numeric limit.

For NVIDIA, the exact hosted ID must own a unique retrieval registry row and a matching OpenAPI request on the shared embeddings host. The same registry row bounds further research links to its model card and operation. Another model’s operation cannot count as supporting evidence. An explicitly typed text input compatible with any published modality selector can corroborate a reviewer's modality hypothesis. Only this model's declared input enters the deployment and offline replay checks. Examples, image filenames and model descriptions do not establish additional structured inputs. The operation supplies no lifecycle promotion. The scheduled verifier reads these independent documents before commissioning a provider patch and after the repaired catalog is published.

Archived reviews can replay the NVIDIA endpoint comparison on their sealed inventory and export.
New paid samples still need a healthy baseline. For a grouped Cerebras limit discrepancy,
both context and completion values must independently match the documented Free Trial and
Paid tiers before accepting a tier counterexample. An unresolved unqualified price probe
alone cannot establish an omitted scoped price.

Alongside learned mappings for token limits, modalities and capabilities, specialized checks cover native Cerebras capabilities and delivery modes, and explicit Vercel modalities with the embedding exception. Linked prose without an independently supported interpretation remains an open hypothesis. A new commercial dimension or a genuinely new type of evidence can still require a reviewed verifier change. An explicit card conflict or ambiguous API variant withholds the claim. A witnessed discrepancy activates a declarative check for all applicable IDs, including future models. An ordinary investigation recaptures the live facts, reproduces the failed paths on sealed producer inputs, and applies the existing repair and publication gates. The reviewer cannot supply executable rules or edit its verifier.

The review packet keeps hashes with the sealed evidence and omits document digests from
the comparison shown to the reviewer. Only a change to the visible comparison warrants
another paid review. Omit price observations from a different deployment. When available,
seal the full public catalog from the matching deployment for later review. This lets
follow-up continue after snapshot release retention ends. Legacy packets can still use the
archived release. A missing archive leaves dependent claims unresolved while independent
checks continue. If the packet is unavailable or its original source or companion is
no longer eligible, record the attempt time and keep the previous verification strategy
and decision. Try the least recently attempted eligible packet first so an unavailable
input cannot block other investigations. Digest mismatches and malformed evidence remain
verification errors.

Follow-up revisits older unresolved nominations under the current checks. Resolve the
reviewer's sample paths against the named model, require an unambiguous variant, and apply
the same declaration controls and independent corroboration used by the survey. A reproduced
counterexample can refute a nomination. A verified discrepancy can enable the corresponding
declarative check and trigger fresh investigation. Alternate representations of context,
deployment instances or task evidence count only when the specific claim permits them and
the full export supplies the matching facts. A model suggestion alone cannot authorize code.

## Discovery changes

For an opted-in public index, collection can repair a same-origin directory move within the
refresh that discovers it. It derives the new directory from the permanent redirect and the
official index's canonical URL, applies the existing card selector, and captures the newly
discovered cards. No maintainer supplies a destination, captures evidence, or applies a patch
for the incident. The refresh report records the original and accepted counts, index digest
and each relocated document's digest. Before publishing, a separate step with networking
disabled replays every recorded request and checks the parsed identities against the provider
assembly. Deployment checks that the live model and price exports match the accepted snapshot.
Triage records the move in the incident ledger even with no paid generation. A deployment
can close that move only for the matching index, acquisition receipt and catalog snapshot.
The evidence and results are preserved in the refresh and deployment artifacts.

When an otherwise replayable public parser failure lacks its body, scheduled triage fetches
the registered source again. It admits the receipt only if the bytes match the original
diagnostic's digest, the acquisition completed, and the parser needs no missing companion
context. Changed bytes stay in a separate investigation artifact. For a count failure before
card acquisition it captures the current reviewed index separately from the original trace.

A move without that proof still follows the investigation path. A bound acquisition trace
with the linked-document count rejection contains the index and
successful companion responses. Collection stopped before fetching the discovered cards.
Triage routes this failure to `discovery_review` before paid generation and retains the exact
evidence, findings, base SHA and upstream run/attempt in the triage artifact. Other eligible
sources can still proceed. The triage base is its checkout of main. Resolve the collection
revision from the upstream run's frozen collection plan before replaying the original rejection
with `vp node scripts/replay-catalog-evidence.ts SOURCE_ID ORIGINAL_RECEIPT` under network
isolation. Keep that observation separate from later provider pages.

Review the discovery policy, old-only links and duplicate aliases against the official indexes.
On a clean maintainer-reviewed revision, run
`vp node scripts/review-provider-discovery.ts capture vertex`. This fresh review collects
anonymous linked-document sources and skips optional authenticated inventory. It verifies the
published snapshot archive against the revision's pointer before using its catalog. It records
the revision, acquisition interval, previous provider slice and exact public inputs outside
the checkout. Use `vp node scripts/review-provider-discovery.ts verify RECEIPT SHA256`
on that revision for network-isolated assembly (macOS sandbox or Linux user/network namespace).
Inspect the reported identity, lifecycle and endpoint changes, pricing term count and
reconciliation diagnostics as well as acceptance. Review receipts have
their own scope. Normal code review, validation and scheduled catalog publication still apply.

## Security boundaries

1. **Sealed credential transport (`src/catalog/transport/`)**:
   - `auth-fetch.ts` and `sagemaker-fetch.ts` are the sole owners of authenticated cloud/provider
     requests and `@aws-sdk/*` / `@smithy/*` clients.
   - `auth-fetch.ts` enforces an internal credential-to-host allowlist on clean HTTPS origins so raw
     credentials never leave `src/catalog/transport/` and cannot be transmitted to unreviewed hosts.
   - Zero imports of `cheerio`, `manifests.ts`, `fetch.ts`, or provider parsers (enforced by
     `tests/architecture-boundaries.test.ts`).
   - Protected by `.github/CODEOWNERS` and hard-forbidden by `scripts/self-heal/gate.ts`.
2. **Zero provider secrets in self-heal**:
   - None of the 22 cloud/provider credentials exist in `.github/workflows/self-heal.yml`.
3. **Privilege separation in `.github/workflows/self-heal.yml`** (all workflow artifacts stay
   in `${{ runner.temp }}`, strictly outside the git checkout):
   - **`triage`** (`contents: read`, `actions: read`, `checks: read`): Queries all artifact
     pages via `gh api --paginate --slurp`, searches non-expired `Refresh catalog` report bundles
     in descending attempt order (`catalog.yml` only uploads `catalog-refresh-*` when
     `refresh-report.json` actually exists; transient report or required shard download failures
     retry 3 times and fail explicitly). Triage evaluates the report before fetching bodies.
     When no matching source or provider assembly can consume an archive, it skips the
     shard downloads. Consumer investigations own their separate captures. For replay it validates `refresh-evidence-manifest.json` (`report_attempt`, shard identity,
     `shard.attempt <= report_attempt`, and exact GitHub `artifact_id` + `artifact_name` match,
     allowing legal reuse of earlier successful shards). A catch-up refresh triggered by
     `repository_dispatch` uses a separate concurrency group and skips self-heal triage,
     artifact uploads and paid generation. Cancelled refreshes also skip triage because they
     can stop before assembling a report. A failed refresh with a report is still triaged.
     Without a report, record the upstream failure and skip generation and paid review.
     Manual dispatch reuses the latest successful main refresh archive. When the report is
     unavailable, it can capture one reviewed public source and pair it with published catalog
     context from `data/catalog.json`. It ranks incidents by severity and selects one verified
     source or provider input set. All obligations for that input set are checked together.
     Triage uses incident evidence and budget history independently of GitHub PR state.
     Ordinary evidence replays the assembled source body. Acquisition evidence
     replays a reviewed anonymous transport against the exact public responses captured during
     refresh, then runs the normal parser. A bound acquisition failure can reproduce the original
     source error or a dependency-specific diagnostic even when the assembled body omitted the
     failed input. Partial or omitted dependency diagnostics require a fresh complete capture.
     Collection streams fixed public inputs and spills large responses within the shared
     decoded-input limit. Capture, triage and replay use the same complete-source envelope.
     Large receipts store ordered base64 chunks of the original UTF-8 inside gzip. Readers
     check chunk lengths, encoding, total bytes and the source digest before replay.
     The shard budget counts compressed artifact bytes. Legacy inline receipts and version-one
     acquisition traces remain readable. Triage surfaces
     a hard response limit with its affected source or companion. The refresh itself warns on
     measured acquisition limits regardless of repair selection or paid budget. An acquisition-limit deferral
     produces a workflow warning for review when the response could not be captured.
     A reviewed equivalent successor can recover an anonymous first-party move during normal
     collection. A permanent redirect must match the exact successor URL. A 404 or 410 may use
     the successor only on an explicitly reviewed path. Other location changes remain discovery
     leads until the replacement's authority is established.
     Provider validation and pricing assembly can replay a complete provider input set through
     the normal collector, including its accepted provider-local catalog. Before paid generation,
     the baseline must reproduce each recorded assembly failure. The candidate must accept
     the same source set without introducing a catalog or pricing failure. A required private
     response or missing input leaves assembly unproved.
     Mistral's pricing context contains only its publishable exact public-model regional
     endpoint tuples. The same projection feeds live extraction and offline replay.
     Triage rejects legacy redacted/truncated `source_parse_failure` targets
     lacking `error_fingerprint` or `source_hash` before paid generation (shared with `generate` and
     `verify`), does not trigger `source_contract_change` when producer summaries prove all
     truncated findings are benign `accept_with_signal` `unknown_field` extensions
     (`contract_findings_extensions_only: true`), filters discovered evidence strictly by target
     `source_hash` when present (shared with `generate` prompts and verification), verifies every
     discovered evidence body via `verifiedCatalogEvidence()` and paired context via
     `parseReplayContext()` (shared with `scripts/replay-catalog-evidence.ts`; `sagemaker-pricing`
     is self-contained and requires no external catalog context) before admitting any target.
     Records each decision and deferral reason in the job summary and preserves the decision even
     when generation is skipped. Uploads replay bytes for the selected target, incomplete
     attempts and discovery review. For attempts predating the durable journal, triage defers an identical incident for the rolling budget
     window after a paid generation or semantic rejection. A blocked verifier or failed
     publication is eligible again at the next matching refresh, even when the remaining
     balance cannot fund a new generation. Triage binds the saved proposal to its original
     run and generation attempt, checks its digest, paths, applicability and incident, and
     forwards the bytes for independent verification on the current base and evidence.
     This attempt records zero model usage. A newer semantic rejection supersedes the delivery
     retry. Repeated zero-cost interruptions yield to other eligible incidents and resume in
     least recently attempted order. The saved candidate's identity follows its diagnostic
     obligations across code revisions. Conflicting edits remain available for porting.
     Porting or replacing a proposal remains subject to the journal and paid budget checks.
     The paid retry identity uses the source,
     failure diagnostics and the checked-out collection, replay and toolchain inputs. Recaptured
     HTML, replay context and generated data can change independently of that identity. Exact
     evidence and context hashes still bind every replay. A sibling source, changed diagnostic or
     changed collection or replay code can be eligible under this legacy rule.
     When generation is eligible, triage searches the retained rejected runs in the budget
     ledger, newest first, for the same source and diagnostic obligations. It binds the original
     triage, proposal and verification artifacts to their attempts, patch digest and paths.
     A patch that passed source replay and failed only change validation can seed another
     repair. A partially repaired source is also reusable when independent replay confirms that
     all targets reproduce, at least one improves, and no target or sibling regresses. Prefer
     a candidate that already satisfied every replay obligation. A reproduced parse failure
     that becomes a positive parse with new accepted field signals can also seed continuation
     on the same evidence. It still fails publication until the remaining diagnostics clear.
     All three artifacts share
     the budget ledger's 14-day history. Verification records a bounded excerpt of failing
     checks and assertion details.
     For older receipts triage reads annotations from that verify attempt, falling back to
     the job log for validators without check annotations. Expired artifacts and unrelated
     incidents are skipped. A failed artifact read stops before generation can incur a charge.
   - **`admit`** (`contents: write`, no model key) persists all observations, including idle
     runs. It rechecks funds and feedback on each concurrent journal write and passes the
     approved amount and run attempt to generation only after the write succeeds.
   - **`generate`** (`contents: read`, `persist-credentials: false`, **no write `GH_TOKEN`**):
     Runs the target provider's existing, owned unit test files on the pinned, unpatched base
     before exposing `SELF_HEAL_API_KEY` to the generator step. An unknown provider or an empty
     selection runs the full unit project. A red or interrupted baseline skips the paid step.
     Shared contracts affected by the actual patch are checked during independent verification.
     Baseline and candidate unit tests use the same two-worker limit as ordinary CI to reduce
     contention during concurrent provider fixture preparation.
     Rechecks the rolling budget before invoking a paid agent
     (emitting `status: "deferred"`, `attempts: 0`, `$0` on pre-call budget refusal) and refuses
     unsupported/unverifiable triggers or missing/hash-mismatched/invalid replay context at `$0`.
     Checks out pinned `base_sha`, passes only hash-matched evidence into the agent prompt, strips
     `GH_TOKEN`/`GITHUB_TOKEN` from the agent subprocess and passes the remaining USD to each
     attempt. Before the first paid call, the built-in adapter reads the clean Vite configuration
     in the agent's network-disabled workspace sandbox to obtain the formatting options. This
     exercises the same Git revision lookup that scoped tests run at startup. The adapter then
     checks the formatter's output on a small HTML input and replays the bound capture in the
     read-only sandbox to confirm that the pinned parser reproduces the reported failure. It keeps the clean
     baseline output in parent memory for this generation. After this clean preflight, a resumed
     repair applies the retained source patch to the new checkout. If it needs porting, the agent
     receives the intact diff and the prior failure details. Budget and cooldown rules apply
     to the new attempt. The combined diff needs a fresh verification receipt on the current
     evidence and base before publication. During retries, a partial diff survives a later
     unsuccessful edit. Another partial diff replaces it only if it preserves all measured
     improvements and improves another count. Independent verification still rejects an
     incomplete repair for publication. Each local attempt rechecks the bound capture
     and context hashes and compares a fresh candidate replay to that baseline. Before each local
     audit and replay, a private copy of the formatter used by `vp fmt` reads candidate bytes on
     stdin with the clean baseline's formatting options. The formatter and replay both run with a
     read-only filesystem and networking disabled. The generator writes successful formatter
     output back only to changed, provider-owned regular TypeScript, Markdown, HTML and JSON files
     with no linked paths.
     Shared files and custom adapters retain the independent formatter check. The verifier
     replays and validates the frozen patch bytes from a clean checkout before issuing its receipt.
     A dirty checkout, stale target or failed preflight defers generation at zero cost. The
     built-in adapter can retry while it records positive settled spend, has budget left,
     and receives new gate feedback. Custom agent
     commands are tried at most twice. Before a scheduled paid attempt, generation rechecks
     recent incomplete incidents. It enforces the USD cap on cumulative
     reported spend rounded to 6 decimal places and preserves each valid USD or token count
     independently. Incomplete usage stops the retry. A built-in Codex session that exits early
     with settled usage sends its working diff through the same local gate before generation
     finishes or retries. An unavailable local replay process or malformed machine output sends a
     diff that passed all static checks to independent verification without another paid attempt.
     Semantic replay violations still reject the candidate. Generation emits `usage.json`
     with `generate_run_attempt` and exports `proposal_artifact_id` and `generate_attempt`.
     When a proposal is ready the artifact also includes `candidate.patch` and `proposal.json`.
   - **`verify`** (`contents: read`, `persist-credentials: false`, **no write `GH_TOKEN`**, **no
     `SELF_HEAL_API_KEY`**): Downloads upstream artifacts by immutable `artifact-id` (surviving
     GitHub "Re-run failed jobs"). Independently executes symlinked-worktree before/after
     evidence replay (verifying evidence & context SHA-256 digests,
     passing identical public replay context to baseline and candidate, enforcing trigger-matched
     verification: `source_parse_failure` requires non-null, non-zero baseline exit emitting a
     structured `stage: "parse_error"` JSON payload for the exact `source_id` carrying both
     pre-throw accumulated contract diagnostics and final exception diagnostics/fingerprint,
     matching every targeted structured `SourceContractError` `kind:path` diagnostic (including
     `disposition: "reject"` `unknown_field` paths from strict schemas) AND independently verifying
     the case-preserving final terminating exception message—checking raw pre-normalized text for
     redaction placeholders or 1,024-char truncation and requiring matching `error_fingerprint` /
     `source_hash` when present—plus clean candidate parse with zero unresolved/new drift,
     `reject`-disposition, or reconciliation diagnostics (allowing a fixed `reject / unknown_field`
     path to downgrade to a harmless `accept_with_signal / unknown_field` hint, matching the
     repository's reviewed extension policy, and allowing benign `accept_with_signal`
     `unknown_field` extensions even beyond the 16-finding display cap when complete replay counts
     confirm zero drift/rejects); summary triggers require baseline exit `0` and compare full
     unbounded `contract_diagnostic_counts` collected _before_ both the 8-diagnostic and 16-finding
     summary caps so neither new regressions beyond #8 nor surviving findings beyond #8/#16 are
     misclassified), and `vp node scripts/validate-changes.ts <base_sha> --with-browser` in CI.
     The validator installs Playwright Chromium when the selected plan includes `test:e2e` or
     `test:pricing-performance`, then runs that plan. Emits an
     exact-patch `verification-receipt.json` bound to the full selected target, including capture and context digests (exporting `verify_artifact_id`). A replay process
     failure, interrupted validator, explicit test/hook timeout or failed browser installation
     retries once on a fresh checkout of the same base using the same proposal and evidence,
     with no generator invocation. Persistent interruptions or a missing receipt block
     verification without treating the proposal as a proven regression. A later matching refresh
     retries from the retained proposal automatically. The original workflow's failed jobs can
     also be rerun while its artifacts are retained. Policy, digest and ordinary assertion failures still reject.
     Re-running verification uses the original proposal, base SHA and triage artifact. Equal
     provider response bodies can have different capture times that affect parsing. The complete
     capture and paired context digests bind that evidence.
   - **`publish`** (`contents: write`, `actions: read`, no model key) reads the trusted
     budget and immutable artifacts on the pinned base. It requires successful independent
     verification, matching target and patch digests, complete replay and provider ownership.
     It applies the exact bytes, stages the verified files, confirms remote main contains
     the commit and emits a settlement even for unsuccessful generation or verification.
     This job never runs candidate code.
   - **`journal`** (`contents: write`, `actions: write`, no model key) writes the settlement
     and retry outcome together on a separate trusted checkout. The generation run and
     attempt identify one charge. A verification rerun keeps the original timestamp and
     spend floor. Observed amounts and conservative reserves remain distinct at six-decimal
     USD precision. Only a confirmed auto-push with a recorded outcome dispatches a refresh.

## Production cutover prerequisites

Before enabling automated self-heal in production, configure and verify in GitHub repository settings:

- Repository variable `SELF_HEAL_AGENT_CMD`: the bounded agent invocation command. Because
  `generate.ts` checks cumulative spend after each subprocess returns, the configured command MUST
  enforce `SELF_HEAL_MAX_RUN_USD` **before** issuing billable model
  requests (pre-request cap enforcement) and write exact token/USD usage to `SELF_HEAL_USAGE_FILE`.
  The repository ships a built-in OpenAI Codex adapter (`vp node scripts/self-heal/adapters/codex.ts`,
  defaulting to `gpt-6.2-sol` and overridable via `vars.SELF_HEAL_MODEL`). Rather than maintaining a
  hardcoded rate table, the adapter consumes Kmodels' own SHA-256-verified published pricing data
  (`data/export-assets.json` + `data/export-assets.pack`, hydrated before generation — with
  hydration failures emitting a verified `$0` / `attempts: 0` `deferred` receipt so transient
  snapshot download errors never consume paid budget — and loaded once
  into immutable parent memory via `createInferencePriceLookup`), evaluating exact rational standard
  `v1/responses` rates (`completion_window: "ordinary"`, `deployment_scope: "global_processing"`,
  context thresholds, and cache tiers) and failing closed at `$0` for any uncatalogued (including
  uncatalogued dated snapshots) or ambiguous model. When configured with the built-in adapter, `generate.ts` invokes `runCodexAdapter` directly
  in-process from already-loaded immutable modules (never reloading scripts or `node_modules` from
  the writable workspace on retry), runs static diff/path/safety checks and before/after evidence
  replay with the pinned Node runtime inside a secret-free, read-only, network-disabled
  `codex sandbox`. Failed replay comparisons feed back into a remaining attempt. The separate
  secret-free `verify` job independently repeats replay and runs full validation. The adapter stores trusted parent files
  (`usage.json`, prompts, `codex-model.json`, and SHA-256-verified cached `bin/codex`) strictly
  outside `/tmp`, the repo checkout, and the Codex subprocess's private `TMPDIR`, and strips all API
  keys/tokens from every untrusted subprocess. The loopback metering proxy caps in-memory request
  bodies at 8 MiB. It uses a conservative byte bound when affordable and asks the Responses
  input-token counter for the same model input when that bound would block a request. It reserves
  worst-case USD before each generation request and writes pending/unsettled usage (`estimated_usd: null`)
  before dispatching any upstream POST so pre-header disconnects, kills, or ambiguous `5xx`/`408`
  gateway errors (such as `502`/`504`) never leave a retryable `$0` receipt (only confirmed
  pre-execution HTTP rejections restore known spend), and atomically settles verified Responses SSE
  usage into `SELF_HEAL_USAGE_FILE`. The adapter waits for the proxy to finish writing metering
  results after Codex exits, including when the client disconnects during a response.
- Repository secret `SELF_HEAL_API_KEY` (only passed to the isolated `generate` job).
- The USD budget defaults to $2 per run and $10 per rolling 24 hours. Start a paid repair only
  when the rolling balance covers the full run allocation, capped by the configured rolling
  ceiling. This gives generation room for successive requests and leaves small balances
  available as older spend ages out. Settlement records actual known spend and retains at
  least the authorized amount when usage is incomplete. Override the ceilings with
  `SELF_HEAL_MAX_RUN_USD` and `SELF_HEAL_MAX_WINDOW_USD`.

When `SELF_HEAL_AGENT_CMD` is unset, `triage` still detects actionable drift and uploads the
triage packet, emits a workflow warning and job summary explaining the missing configuration, and
skips `generate`, `verify`, and `publish`.

## Deterministic verification gate (`scripts/self-heal/gate.ts`)

- **Hard-forbidden paths (`rejected`)**: `.github/**`, `scripts/self-heal/**`, `scripts/replay-catalog-evidence.ts`,
  `scripts/validate-changes.ts`, `scripts/deployment-receipt.ts`, `src/catalog/transport/**`,
  `data/**`, `packages/**`, `package.json`, `pnpm-lock.yaml`, `vite.config.ts`, `tsconfig*.json`.
- **Direct publication (`auto_push`)**: Provider-owned code, tests, fixtures and documentation
  qualify when the code has zero cross-provider importers. The verifier and trusted publisher
  also accept edits to existing literal `extractorVersion` values in the target provider's
  manifest. A source repair that passes before/after replay must update the targeted literal
  when it is directly editable. A missing version goes back as repair feedback. Factory-owned
  versions outside that boundary need maintainer review. All other manifest bytes must match
  the verified base. Shared behavior and
  cross-provider changes require maintainer review outside the automated run.
- **Full-tree anti-weakening audit**: Handles >1 MiB fixtures (`128 MiB` buffer), audits tracked
  diffs and newly created untracked files, rejects lowered or deleted per-source
  `minModels`/`minDocuments`/`minProducts`/`minCards`/`minModelDocuments` thresholds,
  `.skip`/`.only`/`.todo`, `any`, lint/type suppressions, and `process.env` reads outside
  `src/catalog/transport/`.
- **Mandatory before/after evidence replay**: Requires bound evidence for source-level failures,
  verifies file SHA-256 against the triage packet, replays `.json.gz` / `.json` captures on a
  clean `base_sha` worktree with symlinked `node_modules` vs the candidate checkout, rejects
  environment/dependency errors on baseline, and requires baseline failure reproduction or strict
  reduction of repairable contract/reconciliation diagnostics. For scoped preserved price
  cells, require the candidate to retain the observed source items and gain at least one
  normalized item per resolved cell. Dropping or relabeling an unknown quote cannot satisfy
  that comparison. Independent price checks still own the commercial meaning.
  An acquisition replay must consume all captured request inputs. A candidate that needs a new
  response, changes a request boundary, or skips a captured dependency cannot pass on that
  evidence. The gate reports unavailability and preserves the independent publish requirements.
  Public source captures continue while repairable pricing diagnostics remain on unchanged bytes.
