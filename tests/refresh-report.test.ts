import { describe, expect, it } from "vite-plus/test";
import { refreshReport } from "../src/catalog/refresh-report.ts";
import { contractExtensionEvidence } from "../src/catalog/source-contract.ts";

describe("refresh report", () => {
  it("shows claim-local dependency failures while catalog and prices remain accepted", () => {
    const output = refreshReport({
      generated_at: "2026-10-19T00:00:00Z",
      catalog_version: "abcdef0123456789",
      outcome: "unchanged",
      publication: "complete",
      providers: [
        {
          provider_id: "test",
          status: "fresh",
          publication: "accepted",
          pricing_publication: "accepted",
          models: { current: 2, added: 0, removed: 0, changed: 0 },
          sources: { changed: 0 },
          pricing: { outcome: "unchanged" },
          signals: ["persistent_source_failure"],
          attempt: {
            outcome: "accepted",
            sources: [
              {
                source_id: "test-source",
                outcome: "unchanged",
                dependency_failures: [
                  {
                    dependency_id: "test-source/usage",
                    impact: "claim",
                    outcome: "fetch_failed",
                    message: "HTTP 404",
                    http_status: 404,
                    consecutive_failures: 2,
                    last_success_at: "2026-10-18T00:00:00Z",
                  },
                  {
                    dependency_id: "test-source/feed",
                    impact: "claim",
                    outcome: "fetch_failed",
                    message: "Response exceeded byte limit",
                    response_byte_limit: 8192,
                  },
                ],
                dependency_failures_omitted: 2,
              },
              {
                source_id: "test-source/terms",
                outcome: "fetch_failed",
                response_byte_limit: 4096,
              },
            ],
          },
        },
      ],
    });
    expect(output.markdown).toContain("| Dependency | `test-source/usage` | `claim`");
    expect(output.markdown).toContain("2 consecutive · 24.0h stale");
    expect(output.markdown).toContain("+2 dependency failures omitted");
    expect(output.markdown).not.toContain("#### Unaccepted candidates");
    expect(output.warnings).toContain(
      "test/test-source/usage: claim dependency fetch_failed HTTP 404",
    );
    expect(output.warnings).toContain("test/test-source/terms: acquisition exceeded 4096 bytes");
    expect(output.warnings).toContain(
      "test/test-source/feed: claim dependency fetch_failed exceeded 8192 bytes",
    );
  });
  it("renders distinct overlapping contract cohorts and explicit truncation on unchanged sources", () => {
    const first = contractExtensionEvidence(["/first"]);
    const second = contractExtensionEvidence(["/second", "/third"]);
    const output = refreshReport({
      generated_at: "2026-10-19T00:00:00.000Z",
      catalog_version: "abcdef0123456789",
      outcome: "unchanged",
      publication: "complete",
      providers: [
        {
          provider_id: "test",
          status: "fresh",
          publication: "accepted",
          pricing_publication: "accepted",
          models: { current: 1, added: 0, removed: 0, changed: 0 },
          sources: { changed: 0 },
          pricing: { outcome: "unchanged" },
          signals: ["partial_contract_mismatch"],
          attempt: {
            outcome: "accepted",
            sources: [
              {
                source_id: "test-source",
                outcome: "unchanged",
                contract_findings: [first, second],
                contract_findings_omitted: 3,
              },
            ],
          },
        },
      ],
    });
    expect(output.markdown).toContain("`/first` · 1/1");
    expect(output.markdown).toContain("`/second` · 1/2");
    expect(output.markdown).toContain("`/third` · 1/2");
    expect(output.markdown).toContain("+3 contract findings omitted");
    expect(output.warnings).toHaveLength(3);
    expect(output.warnings[2]).toContain("3 additional contract findings omitted");
  });
  it("shows accepted count decreases as diagnostics without publication warnings", () => {
    const output = refreshReport({
      generated_at: "2026-08-01T00:00:00.000Z",
      catalog_version: "abcdef0123456789",
      outcome: "changed",
      publication: "complete",
      providers: [
        {
          provider_id: "example",
          status: "fresh",
          publication: "accepted",
          pricing_publication: "accepted",
          models: { current: 10, added: 0, removed: 0, changed: 0 },
          sources: { changed: 1 },
          pricing: { outcome: "unchanged" },
          signals: ["catalog_count_decrease"],
          count_decreases: [{ field: "routes", previous: 100, current: 10 }],
        },
      ],
    });

    expect(output.warnings).toEqual([]);
    expect(output.markdown).toContain("↘️");
    expect(output.markdown).toContain(
      "| Count decrease | `routes` | 100 → 10 · published; diagnostic only |",
    );
    expect(output.markdown).not.toContain("#### Unaccepted candidates");
  });

  it("makes retained publication and exact model changes visible", () => {
    const output = refreshReport({
      schema_version: 2,
      generated_at: "2026-08-01T00:00:00.000Z",
      catalog_version: "a".repeat(64),
      outcome: "unchanged",
      publication: "partial",
      operational: {
        provider_durations: [{ provider_id: "example", duration_ms: 1_250 }],
        source_durations: [
          { provider_id: "example", source_id: "example-api", duration_ms: 1_000 },
        ],
      },
      providers: [
        {
          provider_id: "example",
          status: "stale",
          publication: "retained",
          pricing_publication: "retained",
          models: {
            current: 1,
            added: 1,
            removed: 1,
            changed: 1,
            added_model_refs: ["example/new"],
            removed_model_refs: ["example/old"],
            changed_models: [
              {
                model_ref: "example/model",
                fields: ["capabilities", "limits"],
                field_changes: [
                  { path: "capabilities.reasoning", previous: false, current: true },
                  {
                    path: "limits.context_tokens",
                    previous: 128_000,
                    current: 131_072,
                  },
                  { path: "limits.max_output_tokens", previous: 4_096 },
                ],
              },
            ],
          },
          sources: { current: 9, added: 2, removed: 1, changed: 3 },
          pricing: { outcome: "unchanged" },
          pricing_coverage: {
            current_models: 3,
            offer_models: 1,
            not_applicable_models: 1,
            unknown_models: 1,
            normalized_rate_models: 1,
            raw_fact_models: 0,
            unknown_model_refs: ["example/unknown"],
            unknown_model_refs_omitted: 0,
            delta: { resolved_models: 1, unknown_models: -1 },
          },
          signals: [
            "drift_guard_triggered",
            "breaking_contract_mismatch",
            "coverage_regression",
            "persistent_source_failure",
          ],
          attempt: {
            outcome: "rejected",
            sources: [
              {
                source_id: "example-catalog",
                outcome: "parse_failed",
                message: "required model field disappeared",
                consecutive_failures: 3,
                last_success_at: "2026-07-31T00:00:00.000Z",
                contract_finding: {
                  disposition: "reject",
                  observed_items: 312,
                  diagnostic_count: 2,
                  diagnostics: [
                    {
                      fingerprint: "0123456789abcdef",
                      kind: "missing_required_field",
                      path: "/video_capabilities/generate_audio",
                      expected: "boolean",
                      observed: "missing",
                      affected_items: 1,
                      sample_model_ids: ["example/video"],
                    },
                  ],
                },
                pricing_extraction: {
                  model_records: 2,
                  numeric_models: 1,
                  raw_models: 0,
                  free_models: 0,
                  custom_quote_models: 0,
                  not_published_models: 0,
                  not_applicable_models: 0,
                  unknown_models: 1,
                  normalized_facts: 4,
                  raw_facts: 0,
                },
                pricing_reconciliation: {
                  basis: "source_item",
                  unit: "reviewed source pricing item",
                  observed_items: 5,
                  disposition_counts: {
                    normalized: 2,
                    raw: 0,
                    explicit_non_numeric: 0,
                    excluded: 1,
                    unbound: 1,
                    ambiguous: 0,
                    unsupported: 1,
                    unresolved: 0,
                  },
                  reason_counts: {
                    identity_not_found: 1,
                    non_base_row: 1,
                    normalized_meter: 2,
                    unsupported_meter: 1,
                  },
                  diagnostic_count: 2,
                  diagnostics: [
                    {
                      disposition: "unbound",
                      reason_code: "identity_not_found",
                      sample: "Example model input",
                    },
                  ],
                },
              },
            ],
            validation_issue: { code: "model_count_drop", message: "model count fell below guard" },
            failure: {
              code: "source_schema_changed",
              message: "required model field disappeared",
            },
            pricing: {
              outcome: "failed",
              failure_code: "source_schema_changed",
              message: "required model field disappeared",
            },
          },
        },
      ],
    });

    expect(output.warnings).toEqual([
      "example catalog publication was retained",
      "example: drift_guard_triggered",
      "example: coverage_regression",
      "example/example-catalog: reject missing_required_field at /video_capabilities/generate_audio (1/312 items; 0123456789abcdef)",
      "example/example-catalog: 2/5 pricing items unresolved (1 unbound, 0 ambiguous, 1 unsupported, 0 unresolved)",
      "example/example-catalog: 3 consecutive failures; 24.0h stale",
      "example: pricing attempt source_schema_changed",
    ]);
    expect(output.markdown).toContain("**🟰** · ⚠️");
    expect(output.markdown).toContain("1.3s");
    expect(output.markdown).toContain("Source acquisition durations");
    expect(output.markdown).toContain("| example | example-api | 1.0s |");
    expect(output.markdown).toContain("| + | <code>example/new</code> | — |");
    expect(output.markdown).toContain("| − | <code>example/old</code> | — |");
    expect(output.markdown).toContain(
      "| ~ | <code>example/model</code> | <code>capabilities.reasoning</code>: <code>false</code> → <code>true</code>",
    );
    expect(output.markdown).toContain(
      "<code>limits.context_tokens</code>: <code>128000</code> → <code>131072</code>",
    );
    expect(output.markdown).toContain(
      "<code>limits.max_output_tokens</code>: <code>4096</code> → <em>missing</em>",
    );
    expect(output.markdown).toContain(
      "| example | ⚠️ | 1 | +1 · −1 · ~1 | 9 | +2 · −1 · ~3 | ⚠️ | 🟰 | ✅ 2/3 · ❓ 1 | ✅ +1 · ❓ −1 |",
    );
    expect(output.markdown).toContain("<summary>Legend</summary>");
    expect(output.markdown).toContain("| Token | Models | Sources |");
    expect(output.markdown).toContain("| Icon | Catalog | Pricing |");
    expect(output.markdown).toContain("| Boundary | Atomic unit | Failure behavior |");
    expect(output.markdown).toContain("#### Pricing Δ");
    expect(output.markdown).toContain("| 💰 | Canonical commercial terms changed |");
    expect(output.markdown).toContain("#### Signals");
    expect(output.markdown).toContain(
      "| 🔁 | Persistent failure | A source failed at least twice consecutively |",
    );
    expect(output.markdown).toContain("3 consecutive · 24.0h stale");
    expect(output.markdown).toContain("#### Unaccepted candidates");
    expect(output.markdown).toContain(
      "| Catalog | ⚠️ | <code>example-catalog</code> · <code>parse_failed</code> | <code>source_schema_changed</code><br><code>required model field disappeared</code> | Previous accepted catalog slice |",
    );
    expect(output.markdown).toContain(
      "| Pricing | ⚠️ | <code>example-catalog</code> · <code>parse_failed</code> | <code>source_schema_changed</code><br><code>required model field disappeared</code> | Previous accepted pricing partition |",
    );
    expect(output.markdown).toContain("#### Details");
    expect(output.markdown).toContain("| Type | Source | Value |");
    expect(output.markdown).toContain(
      "| Source | `example-catalog` | `parse_failed` · 3 consecutive · 24.0h stale |",
    );
    expect(output.markdown).toContain("`/video_capabilities/generate_audio`");
    expect(output.markdown).toContain(
      "| Contract | `example-catalog` | `reject` · `missing_required_field`",
    );
    expect(output.markdown).toContain("1/312 · expected boolean · observed missing");
    expect(output.markdown).toContain("`example/video`");
    expect(output.markdown).toContain("`reject` · +1 diagnostics omitted");
    expect(output.markdown).toContain("`model_count_drop`");
    expect(output.markdown).toContain("| Pricing | — | `source_schema_changed` |");
    expect(output.markdown).toContain(
      "| Extract | `example-catalog` | 2 models · 1 numeric · ❓ 1 · facts 4/0 |",
    );
    expect(output.markdown).toContain(
      "| Reconcile | `example-catalog` | `source_item` · 5 items · 2 normalized · 1 excluded · ❓ 2 |",
    );
    expect(output.markdown).toContain(
      "| Reasons | `example-catalog` | `normalized_meter` 2 · `identity_not_found` 1 · `non_base_row` 1 · `unsupported_meter` 1 |",
    );
    expect(output.markdown).toContain(
      "| Finding | `example-catalog` | `unbound` · `identity_not_found` |",
    );
    expect(output.markdown).toContain("| Finding | `example-catalog` | +1 omitted |");
    expect(output.markdown).toContain("✅ 2/3 · ❓ 1");
    expect(output.markdown).toContain("| Pricing coverage | — | ✅ 2/3 · ❓ 1 |");
    expect(output.markdown).toContain("<summary>❓ Pricing examples (1/3)</summary>");
    expect(output.markdown).toContain(
      "<summary>Pricing finding samples — <code>example-catalog</code> (1)</summary>",
    );
    expect(output.markdown).toContain("<code>Example model input</code>");
    expect(output.markdown).toContain("`example/unknown`");
  });

  it("reports accepted extensions without presenting them as publication failures", () => {
    const output = refreshReport({
      generated_at: "2026-08-01T00:00:00.000Z",
      catalog_version: "abcdef0123456789",
      outcome: "evidence_only",
      publication: "complete",
      providers: [
        {
          provider_id: "example",
          status: "fresh",
          publication: "accepted",
          pricing_publication: "accepted",
          models: { current: 1, added: 0, removed: 0, changed: 0 },
          sources: { changed: 1 },
          pricing: { outcome: "provenance_only" },
          signals: ["unreviewed_extension"],
          attempt: {
            outcome: "accepted",
            sources: [
              {
                source_id: "example-catalog",
                outcome: "changed",
                contract_finding: {
                  disposition: "accept_with_signal",
                  observed_items: 1,
                  diagnostic_count: 1,
                  diagnostics: [
                    {
                      fingerprint: "0123456789abcdef",
                      kind: "unknown_field",
                      path: "/future_field",
                      observed: "boolean",
                      observed_value: "true",
                      affected_items: 1,
                    },
                  ],
                },
              },
            ],
          },
        },
      ],
    });

    expect(output.markdown).toContain("**🧾** · ✅");
    expect(output.markdown).toContain("| example | ✅ | 1 | — | — | ~1 | ✅ | 🧾 | — | — |");
    expect(output.markdown).toContain(
      "| 🧾 | Commercial terms unchanged; provenance, freshness, publication, or attempt evidence changed |",
    );
    expect(output.markdown).toContain(
      "| Contract | `example-catalog` | `accept_with_signal` · `unknown_field`",
    );
    expect(output.warnings).toEqual([
      "example/example-catalog: accept_with_signal unknown_field at /future_field (1/1 items; 0123456789abcdef)",
    ]);
  });

  it("separates fresh catalog publication from retained pricing", () => {
    const output = refreshReport({
      generated_at: "2026-08-01T00:00:00.000Z",
      catalog_version: "abcdef0123456789",
      outcome: "evidence_only",
      publication: "partial",
      providers: [
        {
          provider_id: "example",
          status: "fresh",
          publication: "accepted",
          pricing_publication: "retained",
          models: { current: 1, added: 0, removed: 0, changed: 0 },
          sources: { current: 1, added: 0, removed: 0, changed: 0 },
          pricing: { outcome: "provenance_only" },
          signals: [],
          attempt: {
            outcome: "accepted",
            sources: [],
            pricing: {
              outcome: "failed",
              failure_code: "pricing_validation_failed",
              message: "offer has neither a state nor a base-price raw fact",
            },
          },
        },
      ],
    });

    expect(output.markdown).toContain("| example | ✅ | 1 | — | 1 | — | ⚠️ | 🧾 | — | — |");
    expect(output.markdown).toContain(
      "| Pricing | ⚠️ | Pricing validation | <code>pricing_validation_failed</code><br><code>offer has neither a state nor a base-price raw fact</code> | Previous accepted pricing partition |",
    );
    expect(output.markdown).not.toContain("accepted | 1");
    expect(output.warnings).toContain("example: pricing attempt pricing_validation_failed");
  });

  it("renders the immediately preceding limit-change shape", () => {
    const output = refreshReport({
      generated_at: "2026-08-01T00:00:00.000Z",
      catalog_version: "abcdef0123456789",
      providers: [
        {
          provider_id: "example",
          status: "fresh",
          models: {
            current: 1,
            added: 0,
            removed: 0,
            changed: 1,
            changed_models: [
              {
                model_ref: "example/model",
                fields: ["limits"],
                limit_changes: [{ field: "context_tokens", previous: 128_000, current: 131_072 }],
              },
            ],
          },
          sources: { changed: 0 },
          pricing: { outcome: "unchanged" },
        },
      ],
    });

    expect(output.markdown).toContain(
      "<code>limits.context_tokens</code>: <code>128000</code> → <code>131072</code>",
    );
  });

  it("groups every exact model field change beneath its provider", () => {
    const output = refreshReport({
      generated_at: "2026-08-01T00:00:00.000Z",
      catalog_version: "abcdef0123456789",
      providers: [
        {
          provider_id: "alpha",
          status: "fresh",
          models: {
            current: 1,
            added: 0,
            removed: 0,
            changed: 1,
            changed_models: [
              {
                model_ref: "alpha/model-a",
                fields: ["status"],
                field_changes: [{ path: "status", previous: "preview", current: "active" }],
              },
            ],
          },
          sources: { changed: 0 },
          pricing: { outcome: "unchanged" },
        },
        {
          provider_id: "beta",
          status: "fresh",
          models: {
            current: 1,
            added: 0,
            removed: 0,
            changed: 1,
            changed_models: [
              {
                model_ref: "beta/model-b",
                fields: ["limits"],
                field_changes: [
                  { path: "limits.context_tokens", previous: 8_192, current: 16_384 },
                ],
              },
            ],
          },
          sources: { changed: 0 },
          pricing: { outcome: "unchanged" },
        },
      ],
    });

    expect(output.markdown).toContain("### alpha\n\n#### Model changes\n\n| Δ | Model | Details |");
    expect(output.markdown).toContain(
      '| ~ | <code>alpha/model-a</code> | <code>status</code>: <code>"preview"</code> → <code>"active"</code> |',
    );
    expect(output.markdown).toContain("### beta\n\n#### Model changes\n\n| Δ | Model | Details |");
    expect(output.markdown).toContain(
      "| ~ | <code>beta/model-b</code> | <code>limits.context_tokens</code>: <code>8192</code> → <code>16384</code> |",
    );
  });
});
