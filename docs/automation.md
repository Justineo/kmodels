# Automation

Status: implemented

## Continuous integration (`.github/workflows/ci.yml`)

- GitHub Actions runs `vp node scripts/validate-changes.ts` on every push and pull request.
- Affected-surface planning selects only the checks required by changed files:
  - `vp check` (format, Oxlint, TypeScript)
  - Unit tests (`--project unit` or `vitest related`)
  - Generated data tests (`--project generated`) when catalog/pricing inputs change
  - Production site build (`vp run build`: `vue-tsc --noEmit`, `vp build`, and
    `scripts/check-price-assets.ts`) and browser E2E smoke (`vp run test:e2e`) when website/data
    inputs change
  - Portable package build and Node/browser conformance (`vp run package:build` and
    `vp run package:check`) when `@kmodels/pricing` inputs change; CI never publishes to npm
  - Browser pricing interaction performance gate (`vp run test:pricing-performance`) when pricing
    UI or data inputs change

## Scheduled catalog refresh (`.github/workflows/catalog.yml`)

- Every hour the refresh freezes the current `main` revision and snapshot pointer, collects five
  provider shards, and assembles one candidate. Generated-data checks, the production build and
  browser pricing performance run against that exact candidate before publication.
- Snapshot readers retry network interruptions and transient HTTP failures up to twice within
  one 120-second deadline. They restart from the same immutable URL and enforce the original
  byte limit and digest. An unsuccessful upstream run without a report links directly to that
  attempt in the self-heal summary and cannot authorize a repair. A successful upstream run
  missing its report violates the workflow contract.
- Preserves failed provider partitions from the last accepted snapshot, records provider quarantine
  and structured refresh telemetry (`refresh-summary.json`, `quarantine.json`), and uploads
  captured public evidence shards as workflow artifacts.
- Publishes mutually consistent `catalog.json`, `pricing.json.gz`, `inference-pricing.json`,
  `website-assets.{json,pack}`, and `export-assets.{json,pack}` as one immutable archive in the
  `catalog-snapshots` GitHub Release and commits the updated `data/catalog-snapshot.json` pointer.
- Publication checks the collection revision against current `main` and pushes without force.
  If the push reports an error, finding the exact new commit on remote `main` confirms publication.
  If `main` advances, the candidate is skipped. An hourly run waits for the next hour while the
  accepted snapshot is under 90 minutes old. Beyond that grace period it requests one recovery
  through the `recover_catalog_refresh` event, naming the Git blob of the current pointer.
- Recovery shares the refresh queue. If another run has replaced that pointer, recovery yields
  to the newer snapshot. Otherwise it collects and validates from current `main`. Another
  publication race on the same overdue snapshot fails the recovery visibly. Recovery neither
  queues another attempt nor starts paid self-healing. Successful publication dispatches deployment.

## Static deployment (`.github/workflows/void-deploy.yml`)

- Runs on pushes to `main` that touch site, deployment, snapshot or toolchain inputs, and on manual
  dispatch.
- Builds the commit named in the workflow's OIDC identity. If `main` already moved at checkout,
  the job stops before the build. If it moves later, Void can reject the old identity. Only that
  specific OIDC branch-head rejection or a stale checkout can request one new deployment on
  `main`. A separate job confirms the head changed and checks for an active or successful
  deployment of that revision before dispatch. The new run repeats the build and performance
  checks, and a failed recovery remains visible.
- Hydrates the checked-out `data/catalog-snapshot.json` pointer, builds `dist/`, runs the browser
  pricing performance gate (`vp run test:pricing-performance`), deploys `dist/` to Void, verifies
  public pricing delivery, and runs
  `vp node scripts/deployment-receipt.ts` to upload a 30-day `catalog-deployment-<run>-attempt-<n>`
  artifact recording `run_id`, `run_attempt`, `revision`, `snapshot_sha256`, `deployed_at`,
  and the generated timestamp and core catalog version of that snapshot.
- Keep the two legacy pricing JSON responses out of Void's shared static cache through
  `public/_headers`. Void's [static dispatch](https://github.com/voidzero-dev/void/blob/98f3772559e1484fbbf2f87116194b2756630e39/platform/packages/dispatch/src/index.ts#L1877-L1897)
  applies the rules before deciding whether to clone a large stream into the cache.
  Client-facing cache headers may be rewritten afterwards. Keep ordinary requests, including
  gzip, working without requiring a Range header. Static binary [pricing pages](price-lookup.md#downloading-large-exports)
  remain eligible for caching.
- `vp node scripts/verify-pricing-delivery.ts` consumes both page sequences pinned to the
  checked-out export pack and requests the two legacy URLs with identity and gzip negotiation.
  It checks HTTP 200, complete streams including gzip trailers, decoded lengths and SHA-256.
  The check retries the affected transfer once for propagation. A delivery failure after upload
  blocks the receipt and fails the job. It cannot undo a live upload or authorize a provider
  repair. Inspect the deployed revision and compare each response to its matching pack before
  retrying. If rollback is needed, restore the last verified site and snapshot together.
  Deploy the page-aware client before rolling out a snapshot that requires paging. Older
  clients may need to reload when a deferred asset starts using the new envelope.
- Survey and semantic review select the newest receipted main deployment among the last
  30 runs. They check the run, attempt, revision and pointer digest. Older receipts need
  a verified inventory from the same attempt. Both survey jobs hydrate the pointer from
  that deployment, even when main has advanced. Each sample must verify against its own
  public data. Triage fetches a receipt only for pending consumer investigations and defers
  them if its digest, generation time or core version differs from the investigation baseline.
  An unavailable post-deployment audit leaves other checks eligible.
- The former orphan-branch maintenance ledger (`record-deployment` job / `scripts/repair/maintenance.ts`)
  is retired; deployment identity lives in the uploaded GitHub Actions receipt artifacts.

## Autonomous self-healing (`.github/workflows/self-heal.yml`)

- [The supervisor](self-heal.md#supervising-self-healing) runs separately at minute 43
  each hour. It checks for missed triggers and replays the maintenance pipeline on
  accepted inputs. It shares the main writer queue and rolling budget with provider repairs.
- Runs after `Refresh catalog` completes on `main`, when a deployment records a confirmed public
  consumer mismatch, or on manual dispatch.
- Catalog collection and validation can overlap repair. The refresh publication job shares
  a queued writer lock with self-heal from its checkout of current main through delivery.
  A refresh collected on a superseded revision follows the stale-snapshot policy above.
- Uses isolated jobs (`triage` → `admit` → `generate` → `verify` → `publish` → `journal`) with
  zero access to the 22 cloud/provider API credentials, reverse-dependency provider ownership
  enforcement, trusted budget reservation and failure settlement, anti-starvation scheduling, and
  before-vs-after `.json.gz` evidence replay proof. The trusted job pushes eligible verified repairs
  directly to `main`. The data-only `catalog-incidents` branch holds observations, budget
  reservations, actual charges, feedback and deployment receipts. A confirmed push waits
  for journal settlement before dispatching a refresh. The deployment audit verifies
  the affected source and fresh public consumer before closing a repair.
- The weekly `catalog-research.yml` workflow samples every registered provider without a model call. New independently learned checks are journaled and verified on deployment. Both evidence and coverage reports are retained for 30 days.
- When triage selects no repair, [blind semantic review](self-heal.md#blind-semantic-review) can use the remaining discovery allowance, including when findings await evidence.
- The triage artifact includes [maintenance health](self-heal.md#maintenance-health) for the
  accepted snapshot and journal before this decision. Reporting failures remain visible and do
  not prevent a repair from proceeding.
- See [Autonomous self-healing contract](self-heal.md) for the exact security, budget, evidence,
  and delivery boundaries.
- The former `gh-aw` / AWF dual-engine harness, Jev manual semantic-audit experiment, and daily
  proactive rotation schedule are retired.
