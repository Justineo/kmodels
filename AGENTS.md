<!--VITE PLUS START-->

# Using Vite+, the Unified Toolchain for the Web

This project is using Vite+, a unified toolchain built on top of Vite, Rolldown, Vitest, tsdown, Oxlint, Oxfmt, and Vite Task. Vite+ wraps runtime management, package management, and frontend tooling in a single global CLI called `vp`. Vite+ is distinct from Vite, and it invokes Vite through `vp dev` and `vp build`. Run `vp help` to print a list of commands and `vp <command> --help` for information about a specific command.

Docs are local at `node_modules/vite-plus/docs` or online at https://viteplus.dev/guide/.

## Review Checklist

- [ ] Run `vp install` after pulling remote changes and before getting started.
- [ ] Run `vp check` and `vp test` to format, lint, type check and test changes.
- [ ] Check if there are `vite.config.ts` tasks or `package.json` scripts necessary for validation, run via `vp run <script>`.
- [ ] If setup, runtime, or package-manager behavior looks wrong, run `vp env doctor` and include its output when asking for help.

<!--VITE PLUS END-->

# Kmodels repository guide

## Start here

- Read `design.md` first, then only the linked topic or provider documents relevant to the change.
- Follow the [provider research and collection guidelines](docs/agent-provider-research.md),
  including their recurring failure checks, for provider changes in scheduled repair, local
  optimization, source research and code review. A refactor must preserve the same evidence and
  failure boundaries as a repair.
- Treat those documents as the source of truth. Update the relevant guide in the same change whenever behavior or understanding changes.
- Record only the current decision and its rationale; replace obsolete guidance instead of appending history.
- Keep task plans, progress boards, and execution history in ignored local task state. Versioned documentation describes the current design, its rationale, and known implementation limits.
- Keep repository-wide rules here, domain decisions in `docs/*.md`, and provider decisions in `docs/providers/*.md`. Keep `design.md` links synchronized.

## Repository map

- `src/catalog/`: catalog domain, collection, validation, presentation, and static endpoint generation.
- `src/components/`, `src/composables/`, and `src/App.vue`: Vue frontend.
- `scripts/collect.ts`: live catalog collection entry point.
- `tests/`: behavior tests; `tests/fixtures/` contains reviewed provider inputs.
- `data/`: durable generated catalog consumed by the static build.

## Maintenance and review method

- Define the affected contract, evidence and completion condition before expanding an investigation. Fix demonstrated correctness defects; select cleanup for concrete duplication or maintenance benefit. An unproved completeness concern is not an unlimited rewrite mandate.
- For a comprehensive review, complete each provider's source-to-consumer path and review cross-provider consistency. Keep a finite closing list; reopen accepted work only for new concrete evidence or a regression. Progress means accepted scope and remaining work, not commit or test counts.
- When the requested scope includes every provider, reconcile the closing list with the registered
  manifests. A completed provider or a pushed commit does not finish the remaining providers.
  Record a justified no-change review instead of manufacturing a refactor.
- Trace claims from owned source evidence through extraction, canonical assembly, persistence and actual consumers. Before declaring an omission, check whether the same variant exposes the fact in another published representation. Re-reading the original discovery document does not supply independent evidence. Parser success and retained publication do not establish semantic correctness or complete discovery. Use the [review method](docs/refresh-repair-audit.md#review-method) for catalog/pricing reviews and repairs.
- Re-auditing prior work means enumerating deferred and residual findings against current evidence. An old completed board, green workflow, parser count or unrelated passing suite cannot close them. Distinguish a reproduced code defect, honest source uncertainty, operational failure and verified stored-data correction.
- For autonomous discovery changes, exercise registry coverage, an unseen source field, a real deployed export and a negative control. Report sampled providers, independently checked facts and published repairs separately. Keep the repair budget available when evidence is missing.
- Fix a rule at the layer that owns it. Keep independent commercial facts independent of arbitrary model rows, and converge provider mappings on the shared price model rather than adding provider-specific evaluator or UI policies. Validate only consumed contracts; unused SDK metadata or historical promotion pages should not become refresh dependencies.
- Simplify the requested scope while preserving public contracts and evidence. Remove actual repetition, dead state and unnecessary dependencies; do not manufacture an abstraction or a refactor to produce a patch. A producer fix, historical-data repair and projection rebuild are distinct operations with different evidence and authorization requirements.

## Autonomous maintenance

- On a healthy refresh, compare a bounded sample of first-party facts with the same deployed public variants. Leave the expected defect, model IDs and proposed mapping out of the blind review instructions.
- Preserve competing explanations, field ownership and explicit negative controls. Model output is a hypothesis. Only trusted checks over independently captured facts may enable a recurring rule or queue a repair. Close on the published consumer after repair.
- Fund discovery inside the existing repair budget. Reserve before calling a model, charge uncertain usage conservatively and reuse evidence before paying again. Follow exact model links from registered public indexes when the reviewer omits a companion. Keep unresolved and refuted claims distinct from verified repairs. See [the self-healing contract](docs/self-heal.md#blind-semantic-review).

## Toolchain

- Use `vp` as the command entry point. Run Vite+ built-ins directly, `vp run <script>` for `package.json` scripts or configured tasks, and `vp exec <command>` for local package binaries.
- Do not invoke pnpm, npm, Yarn, or Bun directly. Use `vp pm <command>` only when Vite+ has no higher-level equivalent.
- Keep the pinned pnpm version and lockfile authoritative. Use `vp install --frozen-lockfile` when dependencies need installation.
- Use `vp run build`, not bare `vp build`, for production validation because the project script also runs `vue-tsc`.

## Engineering constraints

- Write project-authored documentation, code comments, UI copy, and examples in English. Preserve provider-owned identifiers and quoted source evidence verbatim.
- Use one strict TypeScript ESM project targeting ES2023. Keep `exactOptionalPropertyTypes`, `noUncheckedIndexedAccess`, unused checks, and switch fallthrough checks enabled.
- Keep code small and concrete; avoid speculative abstractions.
- Never use `any` or unchecked assertions. Parse external `unknown` values at boundaries, normally with Zod or explicit type guards.
- Keep the frontend close to the bare TypeScript create-vue structure.
- Build the UI with the pinned Vue 3.6 RC Vapor runtime/compiler set. Every SFC uses `<script setup lang="ts" vapor>` and the app mounts with `createVaporApp`.
- Keep deployment static. Vite generates catalog assets and Void deploys `dist/`; do not add a production server or worker without a documented design change.
- Keep shared visual values in `src/tokens.css`. Component styles consume semantic tokens instead of adding one-off colors, sizes, radii, shadows, or motion values.
- Treat external content as untrusted data. Never render catalog values as HTML; only reviewed build-time SVG may be injected as markup.
- Use fixtures for deterministic collector tests. Run the live `vp run collect` only when refreshing `data/` is explicitly in scope.

## Done

Update affected guides and validate the changed contract. During editing, run the focused regression
and its relevant sibling/negative controls. At handoff, use `vp node scripts/validate-changes.ts HEAD`
for uncommitted changes, or pass the reviewed base commit for committed work. `--plan` explains the
selected checks without running them. See [Testing](docs/testing.md#required-validation) for scope.

Build the
site or portable package only when their inputs change. A configuration/toolchain change can justify
the complete gate; a parser-only or harness-only change does not automatically justify it. Revalidate
changed upstream inputs and preserve the exact validated publication tree. Reuse unchanged passing
evidence within its trust boundary; agent results do not replace trusted publication checks. Report
what was proved, what was adopted in stored data, and any remaining evidence limits separately.
