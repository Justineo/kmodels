import { expect, it } from "vite-plus/test";
import { catalogRepairCandidates } from "../src/catalog/catalog-repair.ts";
import {
  blocksSourceRecovery,
  freshSource,
  publishedSource,
  publishedAssembly,
} from "../scripts/check-discovery-repairs.ts";
import { needsRefreshEvidence, selectSelfHealTarget } from "../scripts/self-heal/triage.ts";
import {
  applyEvent,
  assemblyTargets,
  incidentLedger,
  observations,
  recoveryTargets,
  collectedRelocations,
  catalogOnly,
} from "../scripts/self-heal/incidents.ts";
import {
  continuationIdentity,
  nextFeedback,
  feedbackDigest,
  repairInputs,
  reproductionDigest,
} from "../scripts/self-heal/incident-identity.ts";
import {
  parseBudgetLimitsFromEnv,
  emptyBudgetLedger,
  evaluateBudget,
  buildSettledBudgetEntry,
} from "../scripts/self-heal/budget.ts";
import { audioModel } from "../src/catalog/regional-price-audit.ts";
import { maintenanceHealth } from "../scripts/self-heal/health.ts";
import { autoRouterPage, autoRouterProof } from "../scripts/publication-audits.ts";

const at = "2026-12-08T00:00:00.000Z",
  later = "2026-12-09T00:00:00.000Z",
  latest = "2026-12-10T00:00:00.000Z";
const source = "dashscope-pricing",
  hash = "a".repeat(64);

it.each([
  [
    "cerebras",
    "cerebras-catalog",
    "python-sdk-readme",
    "chat.stream.input_tokens",
    "chat.input_tokens",
  ],
  [
    "ollama",
    "ollama-cloud-models",
    "usage",
    "native.chat.input_tokens",
    "openai.chat.input_tokens",
  ],
] as const)(
  "waits only for the %s accounting document that owns every missing input",
  (provider, id, doc, key, sibling) => {
    const dependency_id = id + "/" + doc;
    const failure = {
      dependency_id,
      impact: "claim",
      outcome: "fetch_failed",
      http_status: 503,
      message: "Transient HTTP 503",
    };
    const finding = (field: string) => ({
      disposition: "accept_with_signal",
      diagnostics: [{ kind: "unknown_value", path: "/pricing-inputs/" + field, affected_items: 1 }],
    });
    const report = (change = {}) => ({
      schema_version: 2,
      generated_at: at,
      providers: [
        {
          provider_id: provider,
          signals: [],
          attempt: {
            outcome: "accepted",
            sources: [
              {
                source_id: id,
                outcome: "unchanged",
                content_hash: hash,
                dependency_failures: [failure],
                contract_findings: [finding(key)],
                pricing_reconciliation: { reason_counts: { pricing_input_contract_partial: 1 } },
                ...change,
              },
            ],
          },
        },
      ],
    });
    const select = (change = {}) =>
      selectSelfHealTarget(report(change), [], {
        requireSourceEvidence: true,
        evidenceFiles: [
          { source_id: id, source_hash: hash, sha256: hash, relative_path: "input.json.gz" },
        ],
      });
    const waiting = selectSelfHealTarget(report(), [], { requireSourceEvidence: true });
    expect(waiting.skipped_providers).toMatchObject([{ reason: "acquisition_failure" }]);
    expect(needsRefreshEvidence(report())).toBe(false);
    expect(select().status).toBe("idle");
    const ledger = incidentLedger.parse({ incidents: {}, attempts: {} });
    applyEvent(ledger, observations(waiting, at, "2", "1", 1));
    expect(recoveryTargets(ledger, provider)[0]?.dependencies).toEqual([dependency_id]);
    if (provider === "cerebras") {
      const protocol = id + "/chat-completions";
      const both = select({
        dependency_failures: [failure, { ...failure, dependency_id: protocol }],
      });
      expect(both.skipped_providers[0]?.candidates?.[0]?.unavailable_dependencies).toEqual([
        protocol,
        dependency_id,
      ]);
    }
    for (const change of [
      { dependency_failures: [] },
      { dependency_failures: [{ ...failure, dependency_id: id + "/unrelated" }] },
      { contract_findings: [finding(key), finding(sibling)] },
      {
        contract_findings: [
          {
            ...finding(key),
            diagnostics: [{ ...finding(key).diagnostics[0], kind: "unknown_type" }],
          },
        ],
      },
      { contract_findings_omitted: 1 },
      { contract_findings: [{ ...finding(key), diagnostic_count: 2 }] },
      {
        pricing_reconciliation: {
          reason_counts: { pricing_input_contract_partial: 1, cache_pricing_policy_drift: 1 },
        },
      },
    ]) {
      expect(needsRefreshEvidence(report(change))).toBe(true);
      expect(select(change).target?.source_id).toBe(id);
    }
  },
);

it("binds response limit recovery to every failed card in the accepted refresh", () => {
  const source = "together-model-cards";
  const keys = ["1017", "1214"].map((id) => source + "/models/deepseek-v4-1-flash-" + id);
  const observeCards = (omitted?: number) => {
    const report = {
      schema_version: 2,
      generated_at: at,
      providers: [
        {
          provider_id: "together",
          signals: [],
          attempt: {
            outcome: "accepted",
            sources: [
              {
                source_id: source,
                outcome: "changed",
                content_hash: hash,
                dependency_failures_omitted: omitted,
                dependency_failures: keys.map((dependency_id) => ({
                  dependency_id,
                  outcome: "fetch_failed",
                  impact: "claim",
                  response_byte_limit: 1048576,
                  message: "Response exceeded byte limit (1048576 bytes)",
                })),
              },
            ],
          },
        },
      ],
    };
    const state = incidentLedger.parse({ incidents: {}, attempts: {} });
    applyEvent(state, observations(selectSelfHealTarget(report, []), at, "2", "1", 1));
    return state;
  };
  const ledger = observeCards();
  const [target] = recoveryTargets(ledger, "together");
  expect(target?.dependencies).toEqual(keys);
  if (!target) throw Error("Missing Together target");
  delete target.item.limited_dependencies;
  expect(recoveryTargets(ledger, "together")[0]?.dependencies).toEqual(keys);
  expect(recoveryTargets(observeCards(1), "together")).toEqual([]);
  const success = {
    contentHash: hash,
    consecutiveFailures: 0,
    checkedAt: later,
    lastSuccessAt: later,
  };
  const sources = Object.fromEntries([source, ...keys].map((key) => [key, success]));
  expect(freshSource({ sources }, source, later, keys)).toBe(hash);
  for (const key of keys) {
    for (const change of [{ lastSuccessAt: at }, { consecutiveFailures: 1 }]) {
      const state = { sources: { ...sources, [key]: { ...success, ...change } } };
      expect(freshSource(state, source, later, keys)).toBeUndefined();
    }
  }
  expect(freshSource({ sources: { [source]: success } }, source, later, keys)).toBeUndefined();
});

it("does not earn another retry by changing patch bytes under the same rejection", () => {
  const changed = "b".repeat(64);
  const reason = "Expected extractor version to change";
  expect(nextFeedback(hash, reason)).toBe(feedbackDigest(hash, reason));
  expect(nextFeedback(changed, reason, reason)).toBeUndefined();
  expect(nextFeedback(changed, "Different failure", reason)).toBe(
    feedbackDigest(changed, "Different failure"),
  );
});

it("requires specific fresh router evidence to retire only the obsolete Auto page", () => {
  const source = "vercel-models";
  const incident = (id: string, page: string) => ({
    id,
    at,
    run: "1",
    state: "open",
    provider: "vercel",
    source,
    triggers: ["source_location_change"],
    evidence: [],
    blocker: "missing_evidence",
    next: "investigate",
    findings: [
      {
        subject: source,
        message: "Dependency evidence requires investigation: " + page + ": HTTP 404",
        paths: [],
      },
    ],
  });
  const other = "b".repeat(64);
  const ledger = incidentLedger.parse({
    attempts: {},
    incidents: {
      [hash]: incident(hash, autoRouterPage),
      [other]: incident(other, source + "/model-page/" + other),
    },
  });
  const proof = {
    kind: "vercel_inventory" as const,
    run: "2",
    at: latest,
    generated_at: later,
    status: "verified" as const,
    evidence: [hash],
  };
  applyEvent(ledger, { ...proof, generated_at: at, paths: [autoRouterProof] });
  applyEvent(ledger, { ...proof, paths: ["/inventory/vercel/auto"] });
  expect(ledger.incidents[hash]?.state).toBe("open");
  applyEvent(ledger, {
    ...proof,
    run: "3",
    at: "2026-12-11T00:00:00.000Z",
    paths: [autoRouterProof],
  });
  expect(ledger.incidents[hash]?.state).toBe("verified");
  expect(ledger.incidents[other]?.state).toBe("open");
});

it("only omits pricing proof for a registered provider without pricing inputs", () => {
  expect(catalogOnly("nvidia")).toBe(true);
  expect(catalogOnly("gemini")).toBe(false);
  expect(catalogOnly("unregistered")).toBe(false);
});

it("keeps new field signals separate from a resolved parse failure", () => {
  const diagnostic = {
    kind: "unknown_value",
    path: "/capability",
    affected_items: 1,
  };
  const [candidate] = catalogRepairCandidates({
    schema_version: 2,
    generated_at: at,
    providers: [
      {
        provider_id: "gemini",
        signals: [],
        attempt: {
          outcome: "accepted",
          sources: [
            {
              source_id: "gemini-models",
              outcome: "changed",
              content_hash: hash,
              contract_findings: [
                {
                  disposition: "accept_with_signal",
                  diagnostic_count: 1,
                  diagnostics: [diagnostic],
                },
              ],
            },
          ],
        },
      },
    ],
  });
  if (!candidate) throw Error("Missing independent field investigation");
  expect(blocksSourceRecovery(candidate, true)).toBe(false);
  expect(blocksSourceRecovery(candidate, false)).toBe(true);
  expect(
    blocksSourceRecovery(
      { ...candidate, diagnostics: [{ ...diagnostic, disposition: "reject" }] },
      true,
    ),
  ).toBe(true);
  expect(blocksSourceRecovery({ ...candidate, trigger: "source_pricing_structure" }, true)).toBe(
    true,
  );
});
const report = {
  generated_at: at,
  providers: [
    {
      provider_id: "dashscope",
      signals: [],
      attempt: {
        outcome: "accepted",
        sources: [
          {
            source_id: source,
            outcome: "parse_failed",
            content_hash: hash,
            message: "DashScope regional price audit contract mismatch",
            contract_finding: {
              disposition: "reject",
              diagnostics: [
                {
                  kind: "constraint_violation",
                  path: "/regional_prices/" + audioModel + "/Singapore/input_audio",
                  affected_items: 1,
                },
              ],
            },
          },
        ],
      },
    },
  ],
};
it.each([
  "Inventory contract mismatch: count_outside_bounds at / (expected 50..90 items, observed array)",
  "Source table changed",
])("links only the failed source and its matching quarantine for %s", (message) => {
  const id = "a".repeat(64),
    sibling = "b".repeat(64),
    unrelated = "c".repeat(64);
  const finding = {
    subject: "src",
    message,
    paths: ["/"],
  };
  const item = {
    provider: "provider",
    source: "src",
    triggers: ["source_parse_failure"],
    findings: [finding],
    evidence: [hash],
    blocker: "selected",
    next: "replay",
    at,
    run: "5",
    refresh: "4",
    state: "open",
  };
  const group = {
    ...item,
    source: undefined,
    triggers: ["pricing_validation", "provider_validation"],
  };
  const state = incidentLedger.parse({
    attempts: {},
    incidents: {
      [id]: { ...item, id },
      [sibling]: { ...group, id: sibling },
      [unrelated]: { ...group, id: unrelated, refresh: "3" },
    },
  });
  expect(recoveryTargets(state, "provider").map((r) => r.item.id)).toEqual([sibling, id]);
  const event = {
    kind: "source_recovery" as const,
    id,
    provider: "provider",
    source: "src",
    observation: "5",
    run: "8",
    at: later,
    catalog_version: hash,
    source_hash: hash,
    assets: Array<string>(4).fill(hash),
  };
  applyEvent(state, { ...event, observation: "2" });
  expect(state.incidents[id]?.state).toBe("open");
  applyEvent(state, { ...event, id: sibling, source: "other" });
  expect(state.incidents[sibling]?.state).toBe("open");
  applyEvent(state, { ...event, id: sibling });
  expect(state.incidents[sibling]?.state).toBe("verified");
  applyEvent(state, event);
  expect(state.incidents[id]?.recovery?.run).toBe("8");
  expect(state.incidents[unrelated]?.state).toBe("open");
});
const options = {
  repairRevision: "first",
  budgetLedger: emptyBudgetLedger(),
  evidenceFiles: [
    { source_id: source, source_hash: hash, sha256: "b".repeat(64), relative_path: "source.json" },
  ],
};

it("reserves once, blocks a lost runner and reconciles actual usage without resetting the window", () => {
  const target = selectSelfHealTarget(report, [], options).target;
  if (!target) throw Error("Missing target");
  const state = incidentLedger.parse({ incidents: {}, attempts: {} });
  const limits = parseBudgetLimitsFromEnv({ SELF_HEAL_MAX_WINDOW_USD: "3" });
  const entry = buildSettledBudgetEntry({
    run_id: "7",
    run_attempt: 1,
    recorded_at: at,
    provider_id: target.provider_id,
    continuation_identity: continuationIdentity(target),
    outcome: "reserved",
    usage: { usage_known: false, input_tokens: null, output_tokens: null, estimated_usd: null },
  });
  const reserve = {
    kind: "reserve_repair" as const,
    inputs: repairInputs(target),
    limits,
    entry,
  };
  expect(() => applyEvent(state, reserve)).toThrow("Missing repair budget");
  applyEvent(state, { kind: "initialize_budget", initial: emptyBudgetLedger() });
  applyEvent(state, reserve);
  const nowMs = Date.parse(at) + 1;
  const ledger = incidentLedger.parse(JSON.parse(JSON.stringify(state))).budget;
  if (!ledger) throw Error("Missing durable reservation");
  expect(evaluateBudget(ledger, { limits, nowMs })).toMatchObject({
    allowed: false,
    window_usd: 2,
  });
  expect(
    selectSelfHealTarget(report, [], { ...options, nowMs, budgetLedger: ledger }).target,
  ).toBeUndefined();
  expect(() => applyEvent(state, reserve)).toThrow("already recorded");
  expect(() => applyEvent(state, { ...reserve, entry: { ...entry, run_id: "8" } })).toThrow(
    "no longer available",
  );
  const settlement = {
    kind: "settle_repair" as const,
    entry: {
      ...entry,
      recorded_at: later,
      outcome: "verification_blocked" as const,
      usage_known: true,
      input_tokens: 20,
      output_tokens: 3,
      estimated_usd: 0.25,
      observed_usd: 0.25,
    },
  };
  expect(() =>
    applyEvent(state, { ...settlement, entry: { ...settlement.entry, run_attempt: 2 } }),
  ).toThrow("authorized");
  applyEvent(state, settlement);
  applyEvent(state, settlement);
  expect(state.budget?.entries).toMatchObject([
    { recorded_at: at, estimated_usd: 0.25, usage_known: true },
  ]);
  applyEvent(state, {
    ...reserve,
    entry: { ...entry, recorded_at: later, run_id: "9", continuation_identity: hash },
  });
  applyEvent(state, {
    kind: "settle_repair",
    entry: {
      ...settlement.entry,
      run_id: "9",
      continuation_identity: hash,
      outcome: "deferred",
      estimated_usd: 0,
      observed_usd: 0,
      input_tokens: 0,
      output_tokens: 0,
    },
  });
  expect(state.budget?.entries).toHaveLength(1);
  expect(() => parseBudgetLimitsFromEnv({ SELF_HEAL_MAX_RUN_USD: "-1" })).toThrow("ceiling");
});

function pricingIncident() {
  const item = {
    provider: "dashscope",
    source,
    triggers: ["source_pricing_structure"],
    findings: [{ subject: source, message: "Missing pricing contracts", paths: [] }],
    evidence: [hash],
    blocker: "selected",
    next: "replay",
    at,
    run: "5",
    refresh: "4",
    id: hash,
    state: "open",
  };
  const state = incidentLedger.parse({
    incidents: { [hash]: item },
    attempts: {},
    budget: emptyBudgetLedger(),
  });
  const selection = state.incidents[hash];
  if (!selection) throw Error("Missing pricing incident");
  const reservation = buildSettledBudgetEntry({
    run_id: item.run,
    recorded_at: later,
    provider_id: item.provider,
    continuation_identity: hash,
    outcome: "reserved",
    usage: { usage_known: false, input_tokens: null, output_tokens: null, estimated_usd: null },
  });
  const rejected = {
    kind: "attempt" as const,
    run: item.run,
    at: later,
    id: hash,
    inputs: hash,
    outcome: "rejected" as const,
    patch: hash,
    feedback: hash,
  };
  const targets = () => recoveryTargets(state, item.provider);
  return { state, item: selection, reservation, rejected, targets };
}

it.each(["deferred", "dry_run"] as const)(
  "settles a %s selection without consuming a previous proposal or a later observation",
  (outcome) => {
    const { state, item, reservation, rejected } = pricingIncident();
    const prior = { ...rejected, at, run: "2" };
    applyEvent(state, prior);
    applyEvent(state, {
      kind: "reserve_repair",
      inputs: hash,
      limits: parseBudgetLimitsFromEnv({}),
      entry: reservation,
      feedback: hash,
    });
    const settlement = {
      kind: "settle_repair" as const,
      entry: {
        ...reservation,
        outcome,
        usage_known: true,
        input_tokens: 0,
        output_tokens: 0,
        estimated_usd: 0,
      },
    };
    applyEvent(state, settlement);
    expect(item).toMatchObject({ state: "open", blocker: outcome });
    expect(item.next).not.toBe("replay");
    expect(state.attempts[hash]).toEqual({ ...prior, used: [] });
    item.run = "7";
    item.blocker = "selected";
    applyEvent(state, settlement);
    expect(item.blocker).toBe("selected");
  },
);

it("allows independent deployment proof after replay rejected a pricing patch", () => {
  const { state, item, targets, rejected } = pricingIncident();
  expect(targets()).toEqual([]);
  applyEvent(state, { ...rejected, feedback: undefined });
  expect(targets()).toEqual([]);
  applyEvent(state, { ...rejected, run: "3" });
  expect(targets()).toEqual([]);
  applyEvent(state, rejected);
  expect(targets()).toMatchObject([{ source, original: [hash], repair: undefined }]);
  const receipt = {
    kind: "source_recovery" as const,
    id: hash,
    provider: item.provider,
    source,
    observation: item.run,
    run: "7",
    at: latest,
    catalog_version: hash,
    source_hash: "b".repeat(64),
    assets: Array<string>(4).fill(hash),
  };
  applyEvent(state, {
    ...receipt,
    repair: { run: item.run, revision: "a".repeat(40), patch: hash },
  });
  expect(state.incidents[hash]?.state).toBe("open");
  applyEvent(state, receipt);
  expect(state.incidents[hash]).toMatchObject({ state: "verified", proof: "7" });
  expect(state.attempts[hash]).toEqual({ ...rejected, used: [] });
});

it("retains exact duration checks on deferred pricing findings and older unreserved selections", () => {
  const { state, item, targets, reservation } = pricingIncident();
  item.blocker = "deferred";
  item.findings?.[0]?.paths.push("/pricing/explicit_duration");
  expect(targets()).toEqual([]);
  item.pricing_obligations = { duration: [hash], retail: [] };
  expect(targets()[0]?.item.pricing_obligations?.duration).toEqual([hash]);
  item.blocker = "selected";
  expect(targets()).toHaveLength(1);
  state.budget = { version: 1, entries: [reservation] };
  expect(targets()).toEqual([]);
  state.budget = emptyBudgetLedger();
  item.findings?.[0]?.paths.push("/pricing-inputs/another");
  expect(targets()).toEqual([]);
});

it("requires the exact repair, rejects stale reports and reopens a fresh regression", () => {
  const issue = {
    ...report,
    providers: [
      {
        provider_id: "databricks",
        signals: [],
        attempt: {
          outcome: "accepted",
          sources: [
            {
              source_id: "databricks-models",
              outcome: "unchanged",
              content_hash: hash,
              pricing_reconciliation: { reason_counts: { open_model_pricing_rejected: 1 } },
            },
          ],
        },
      },
    ],
  };
  const result = selectSelfHealTarget(issue, [], options);
  if (!result.target) throw Error("Missing target");
  const state = incidentLedger.parse({ incidents: {}, attempts: {} });
  const id = continuationIdentity(result.target);
  const repair = { run: "5", patch: hash, revision: "a".repeat(40) };
  applyEvent(state, observations(result, at, "5", "4", 1));
  applyEvent(state, {
    kind: "attempt",
    id,
    inputs: repairInputs(result.target),
    at: later,
    outcome: "auto_push",
    ...repair,
  });
  applyEvent(state, observations(result, at, "6", "4", 1));
  expect(
    selectSelfHealTarget(issue, [], { ...options, incidents: state.incidents }).skipped_providers[0]
      ?.reason,
  ).toBe("superseded");
  const receipt = {
    kind: "source_recovery" as const,
    id,
    provider: "databricks",
    source: "databricks-models",
    run: "7",
    observation: "5",
    at: latest,
    catalog_version: hash,
    source_hash: hash,
    assets: Array<string>(4).fill(hash),
    repair,
  };
  applyEvent(state, { ...receipt, at: later });
  applyEvent(state, { ...receipt, repair: { ...repair, patch: "c".repeat(64) } });
  expect(state.incidents[id]).toMatchObject({ state: "awaiting_publication", run: "5" });
  const delayed = "2026-12-09T12:00:00.000Z";
  const retry = selectSelfHealTarget({ ...issue, generated_at: delayed }, [], {
    ...options,
    history: state.attempts,
    incidents: state.incidents,
  });
  expect(retry.target).toBeUndefined();
  applyEvent(state, observations(retry, delayed, "6", "5", 1));
  applyEvent(state, { ...receipt, at: delayed });
  expect(state.incidents[id]).toMatchObject({
    state: "awaiting_publication",
    run: "5",
    last_failed_at: delayed,
  });
  applyEvent(state, { ...receipt, verified_at: latest });
  applyEvent(state, observations(result, later, "8", "4", 1));
  expect(state.incidents[id]).toMatchObject({ state: "verified", proof: "7" });
  const next = "2026-12-11T00:00:00.000Z";
  const selection = selectSelfHealTarget({ ...issue, generated_at: next }, [], {
    ...options,
    history: state.attempts,
    incidents: state.incidents,
    requireSourceEvidence: true,
    triggerRunId: "8",
    triggerRunAttempt: 1,
    evidenceFiles: options.evidenceFiles.map((e) => ({ ...e, source_id: "databricks-models" })),
  });
  expect(selection.target?.source_id).toBe("databricks-models");
  applyEvent(state, observations(selection, next, "9", "8", 1));
  applyEvent(state, receipt);
  expect(state.incidents[id]).toMatchObject({
    state: "open",
    run: "9",
    recurrences: 1,
    first_seen_at: next,
  });
  expect(state.incidents[id]?.published_after).toBeUndefined();
  const health = maintenanceHealth(
    state,
    {
      generated_at: next,
      core_catalog_version: hash,
      data: {
        provider_snapshots: [
          {
            provider_id: "azure",
            observed_at: latest,
            publication: "retained",
            refresh_failure: { attempted_at: next, code: "source_unavailable" },
          },
          { provider_id: "databricks", observed_at: next, publication: "fresh" },
        ],
      },
    },
    Date.parse(next),
  );
  expect(health).toMatchObject({
    recurrences: 1,
    published: 1,
    recovered: 1,
    median_resolution_minutes: 2880,
    retained_prices: [{ provider: "azure", age_minutes: 1440 }],
  });
  state.budget = emptyBudgetLedger();
  const reserve = {
    kind: "reserve_repair" as const,
    inputs: repairInputs(result.target),
    limits: parseBudgetLimitsFromEnv({}),
    entry: buildSettledBudgetEntry({
      run_id: "9",
      recorded_at: next,
      provider_id: "databricks",
      continuation_identity: id,
      outcome: "reserved",
      usage: { usage_known: false, input_tokens: null, output_tokens: null, estimated_usd: null },
    }),
  };
  expect(() => applyEvent(state, { ...reserve, entry: { ...reserve.entry, run_id: "6" } })).toThrow(
    "unused verifier feedback",
  );
  applyEvent(state, reserve);
  expect(() => applyEvent(state, reserve)).toThrow("already recorded");
});

it("keeps a rate limit on changing pages as one outage and requires a fresh deployment to clear it", () => {
  const acquisition = (page: number, http_status: number, generated_at: string) => ({
    generated_at,
    providers: [
      {
        provider_id: "azure",
        signals: [],
        attempt: {
          outcome: "accepted",
          pricing: { outcome: "failed", failure_code: "source_unavailable" },
          sources: [
            {
              source_id: "azure-retail-prices",
              outcome: "fetch_failed",
              http_status,
              message: "HTTP " + http_status + " on page " + page,
              consecutive_failures: 4,
              last_success_at: at,
            },
          ],
        },
      },
    ],
  });
  const ledger = incidentLedger.parse({ incidents: {}, attempts: {} });
  const first = acquisition(4, 429, later);
  expect(needsRefreshEvidence(first)).toBe(false);
  const firstResult = selectSelfHealTarget(first, [], { requireSourceEvidence: true });
  expect(firstResult.skipped_providers[0]?.reason).toEqual("rate_limit");
  applyEvent(ledger, observations(firstResult, later, "4", "3", 1));
  applyEvent(
    ledger,
    observations(
      selectSelfHealTarget(acquisition(18, 429, latest), [], {
        requireSourceEvidence: true,
      }),
      latest,
      "6",
      "5",
      1,
    ),
  );
  expect(Object.values(ledger.incidents)).toMatchObject([
    { first_seen_at: later, at: latest, state: "open", acquisition_issue: "rate_limit" },
  ]);
  const [target] = recoveryTargets(ledger, "azure");
  if (!target) throw Error("Missing acquisition recovery target");
  const proof = {
    kind: "source_recovery" as const,
    run: "8",
    id: target.item.id,
    observation: "6",
    source: target.source,
    provider: "azure",
    source_hash: hash,
    catalog_version: hash,
    assets: Array<string>(4).fill(hash),
    at: latest,
  };
  applyEvent(ledger, proof);
  expect(target.item.state).toBe("open");
  applyEvent(ledger, { ...proof, at: "2026-12-11T00:00:00.000Z" });
  expect(target.item.state).toBe("verified");
  const outage = acquisition(4, 503, later);
  expect(selectSelfHealTarget(outage, [], {}).skipped_providers[0]?.reason).toBe("transport");
  const bounds = {
    provider_id: "openai",
    signals: [],
    attempt: {
      outcome: "rejected",
      sources: [
        {
          source_id: "openai-models",
          outcome: "fetch_failed",
          acquisition_issue: "pagination_limit",
        },
      ],
    },
  };
  const sibling = selectSelfHealTarget(
    { ...report, providers: [bounds, ...report.providers] },
    [],
    { ...options, requireSourceEvidence: true },
  );
  expect(sibling.skipped_providers[0]?.reason).toBe("acquisition_limit");
  expect(sibling.target?.source_id).toBe(source);
});

it("binds provider assembly recovery to the failed capture, published patch and complete partition", () => {
  const provider = "nvidia";
  const input = {
    generated_at: at,
    providers: [
      {
        provider_id: provider,
        signals: [],
        attempt: {
          outcome: "rejected",
          sources: [],
          assembly_evidence_hash: hash,
          validation_issue: { code: "model_count_drop", message: "A model was lost" },
        },
      },
    ],
  };
  const result = selectSelfHealTarget(input, [], {
    requireSourceEvidence: true,
    evidenceFiles: [
      {
        source_id: "provider-nvidia",
        source_hash: hash,
        sha256: "c".repeat(64),
        relative_path: "assembly.json.gz",
      },
    ],
  });
  if (!result.target) throw Error("Missing assembly target");
  const ledger = incidentLedger.parse({ incidents: {}, attempts: {} });
  const id = continuationIdentity(result.target);
  applyEvent(ledger, observations(result, at, "5", "4", 1));
  expect(assemblyTargets(ledger, provider)).toHaveLength(0);
  const repair = { run: "5", patch: hash, revision: "b".repeat(40) };
  applyEvent(ledger, {
    kind: "attempt",
    id,
    at: later,
    inputs: repairInputs(result.target),
    outcome: "auto_push",
    ...repair,
  });
  expect(assemblyTargets(ledger, provider)).toHaveLength(1);
  const catalog = {
    generated_at: latest,
    catalog_version: hash,
    sources: [],
    models: ["a", "b"].map((uid) => ({ provider_id: provider, uid, source_refs: [] })),
  };
  const exported = (uids: string[]) => ({
    generated_at: latest,
    catalog_version: hash,
    models: [{ variants: uids.map((uid) => ({ uid })) }],
  });
  expect(publishedAssembly(provider, catalog, exported(["a"]), undefined)).toBe(false);
  expect(publishedAssembly(provider, catalog, exported(["b", "a"]), undefined)).toBe(true);
  const event = {
    kind: "assembly_recovery" as const,
    provider,
    id,
    at: latest,
    run: "6",
    observation: "5",
    assembly_hash: hash,
    repair,
    catalog_version: hash,
    assets: [hash, hash],
  };
  applyEvent(ledger, { ...event, assembly_hash: "d".repeat(64) });
  applyEvent(ledger, { ...event, repair: { ...repair, revision: "c".repeat(40) } });
  expect(ledger.incidents[id]?.state).toBe("awaiting_publication");
  applyEvent(ledger, event);
  expect(ledger.incidents[id]).toMatchObject({ state: "verified", proof: "6" });
});

it("checks the repaired source in the actual consumer partition, including every owned variant", () => {
  const snapshot = {
    provider: "gemini",
    source: "gemini-models",
    source_hash: hash,
    at,
    catalog_version: hash,
  };
  const evidence = {
    id: snapshot.source,
    provider_id: snapshot.provider,
    content_hash: hash,
    observed_at: at,
  };
  const catalog = {
    generated_at: at,
    catalog_version: hash,
    sources: [evidence],
    models: ["a", "b"].map((uid) => ({
      uid,
      provider_id: snapshot.provider,
      source_refs: [evidence.id],
    })),
  };
  const models = {
    generated_at: at,
    catalog_version: hash,
    models: [{ variants: [{ uid: "a" }, { uid: "b" }] }],
  };
  expect(publishedSource(snapshot, false, catalog, models, {})).toBe(true);
  expect(
    publishedSource(
      snapshot,
      false,
      catalog,
      { ...models, models: [{ variants: [{ uid: "b" }] }] },
      {},
    ),
  ).toBe(false);
  const price = {
    denomination: { kind: "fiat", currency: "USD" },
    per: { factors: [{ power: 1, unit: { namespace: "kmodels", value: "token" } }] },
    value: { numerator: "1", denominator: "125000" },
  };
  const books = (source_ref: string) => [
    { offers: [{ terms: [{ kind: "rate", variants: [{ price, evidence: [{ source_ref }] }] }] }] },
  ];
  const partition = {
    snapshot: { provider_id: snapshot.provider, observed_at: at, publication: "fresh" },
    sources: [evidence],
    books: books(evidence.id),
  };
  const matches = (p: typeof partition) =>
    publishedSource(snapshot, true, catalog, models, { providers: [p] });
  expect(matches(partition)).toBe(true);
  expect(matches({ ...partition, sources: [{ ...evidence, observed_at: later }] })).toBe(false);
  expect(matches({ ...partition, books: books("other") })).toBe(false);
});

it("requests archived responses only when a matching replay can consume them", () => {
  expect(needsRefreshEvidence(report)).toBe(true);
  expect(needsRefreshEvidence(report, "gemini")).toBe(false);
  expect(needsRefreshEvidence({ ...report, providers: [] })).toBe(false);
  expect(() => needsRefreshEvidence({})).toThrow();
});

it("preserves each issue and its evidence with no funded generation, and keeps unrelated issues open", () => {
  const result = selectSelfHealTarget(
    report,
    [{ provider_id: "cohere", reason: "Quarantined", checked_at: at }],
    { ...options, budgetLimits: parseBudgetLimitsFromEnv({ SELF_HEAL_MAX_RUN_USD: "0" }) },
  );
  expect(result.status).toBe("idle");
  expect(result.skipped_providers).toHaveLength(2);
  const state = incidentLedger.parse({ incidents: {}, attempts: {} });
  applyEvent(state, observations(result, at, "1", "20", 1));
  const items = Object.values(state.incidents);
  const item = items.find((i) => i.source === source);
  if (!item) throw new Error("Expected incident");
  expect(item).toMatchObject({
    state: "open",
    refresh: "20",
    blocker: "budget_exhausted",
    evidence: [hash, "b".repeat(64)],
    next: expect.any(String),
  });
  applyEvent(state, {
    kind: "attempt",
    at: later,
    run: "2",
    id: item.id,
    inputs: hash,
    outcome: "auto_push",
  });
  expect(item.state).toBe("awaiting_publication");
  const audit = {
    kind: "regional_audio" as const,
    at: latest,
    run: "3",
    generated_at: at,
    status: "verified" as const,
    evidence: [hash],
  };
  applyEvent(state, audit);
  expect(item.state).toBe("awaiting_publication");
  applyEvent(state, { ...audit, generated_at: latest, status: "inconclusive" });
  expect(item.state).toBe("awaiting_publication");
  applyEvent(state, { ...audit, generated_at: latest });
  expect(item).toMatchObject({ state: "verified", proof: "3" });
  expect(items.find((i) => i.provider === "cohere")?.state).toBe("open");
});

it("migrates legacy NVIDIA findings and never closes an unrelated dependency", () => {
  const source = "nvidia-nim-retrieval",
    message =
      "Dependency evidence requires investigation: " +
      source +
      "/nvidia-embedding-2b-infer: HTTP 404";
  const incident = {
    id: hash,
    at,
    run: "1",
    state: "open",
    provider: "nvidia",
    source,
    triggers: ["source_location_change"],
    evidence: [],
    blocker: "missing_evidence",
    next: "investigate",
    findings: [{ subject: source, message, paths: [] }],
  };
  const sibling = "b".repeat(64);
  const original = { kind: "regional_audio", at, run: "1", status: "verified", evidence: [hash] };
  const state = incidentLedger.parse({
    incidents: {
      [hash]: incident,
      [sibling]: {
        ...incident,
        id: sibling,
        findings: [
          ...incident.findings,
          { subject: source, message: "Another missing document", paths: [] },
        ],
      },
    },
    attempts: {},
    audit: original,
  });
  const event = {
    kind: "nvidia_embed_qa" as const,
    run: "2",
    at: later,
    generated_at: at,
    status: "verified" as const,
    evidence: [hash],
  };
  applyEvent(state, event);
  expect(state.incidents[hash]?.state).toBe("open");
  applyEvent(state, { ...event, generated_at: later });
  expect(state.incidents[hash]).toMatchObject({ state: "verified", proof: "2" });
  expect(state.incidents[sibling]?.state).toBe("open");
  expect(state.audits.regional_audio).toMatchObject(original);
});

it("requires the previously failed public quote even after an inconclusive recapture", () => {
  const state = incidentLedger.parse({ incidents: {}, attempts: {} });
  const path = "/public_token_rates/removed/completion";
  const event = {
    kind: "cerebras_token_rates" as const,
    at,
    run: "2",
    generated_at: at,
    evidence: [hash],
  };
  applyEvent(state, { ...event, status: "mismatch", failed_paths: [path] });
  applyEvent(state, { ...event, at: later, status: "inconclusive" });
  applyEvent(state, {
    ...event,
    at: latest,
    status: "verified",
    paths: ["/public_token_rates/other/prompt"],
  });
  const [issue] = Object.values(state.incidents);
  expect(issue?.state).toBe("open");
  applyEvent(state, { ...event, at: latest, status: "verified", paths: [path] });
  expect(issue?.state).toBe("verified");
});

it("records a directory move until its verified snapshot reaches consumers", () => {
  const acquisition = "b".repeat(64);
  const report = {
    generated_at: at,
    catalog_version: hash,
    providers: [
      {
        provider_id: "a",
        attempt: {
          sources: [
            {
              source_id: "a-models",
              discovery_repair: {
                from: "https://example.org/old/index",
                to: "https://example.org/new/index",
                index_sha256: hash,
              },
              acquisition_evidence_hash: acquisition,
            },
          ],
        },
      },
    ],
  };
  const [event] = collectedRelocations(report, "8", "6");
  if (!event) throw Error("Missing recovery");
  const s = incidentLedger.parse({ incidents: {}, attempts: {} });
  applyEvent(s, event);
  expect(Object.values(s.incidents)[0]).toMatchObject({
    state: "awaiting_publication",
    refresh: "6",
  });
  expect(() => applyEvent(s, { ...event, stage: "published", acquisition: hash })).toThrow(
    "Conflicting",
  );
  expect(() => applyEvent(s, { ...event, stage: "published", run: "0" })).toThrow(
    "Missing deployment run",
  );
  applyEvent(s, { ...event, stage: "published", run: "9" });
  const saved = Object.values(s.incidents)[0];
  if (!saved) throw Error("Missing incident");
  saved.proof = "0";
  applyEvent(s, { ...event, stage: "published", run: "9" });
  applyEvent(s, event);
  expect(Object.values(s.incidents)[0]).toMatchObject({ state: "verified", proof: "9" });
  applyEvent(s, { ...event, at: later, run: "10" });
  applyEvent(s, { ...event, stage: "published", run: "11" });
  expect(Object.values(s.incidents)[0]).toMatchObject({ state: "awaiting_publication", at: later });
});

it("only retries a journaled interruption with its matching saved proposal", () => {
  const target = selectSelfHealTarget(report, [], options).target;
  if (!target) throw new Error("Expected target");
  const inputs = repairInputs(target);
  const id = continuationIdentity(target);
  const state = incidentLedger.parse({ incidents: {}, attempts: {} });
  const attempt = {
    kind: "attempt" as const,
    at,
    run: "1",
    id,
    inputs,
    outcome: "publish_failed" as const,
  };
  applyEvent(state, attempt);
  const budgetLedger = emptyBudgetLedger();
  budgetLedger.entries.push({
    run_id: attempt.run,
    provider_id: target.provider_id,
    continuation_identity: id,
    recorded_at: at,
    usage_known: true,
    input_tokens: 1,
    output_tokens: 1,
    estimated_usd: 0.1,
    outcome: attempt.outcome,
  });
  const retry = { ...options, repairRevision: "next", budgetLedger, history: state.attempts };
  expect(selectSelfHealTarget(report, [], retry).target?.retry_only).toBe(true);
  expect(
    selectSelfHealTarget(report, [], { ...retry, unavailableRetries: new Set([inputs]) }).target,
  ).toBeUndefined();
  expect(
    selectSelfHealTarget(report, [], {
      ...retry,
      budgetLimits: parseBudgetLimitsFromEnv({ SELF_HEAL_MAX_RUN_USD: "0" }),
    }).target,
  ).toBeUndefined();
  applyEvent(state, { ...attempt, run: "2", at: later, outcome: "rejected" });
  expect(selectSelfHealTarget(report, [], retry).target).toBeUndefined();
});

it("admits only one later reproduction when there was no proposal to verify", () => {
  const issue = (generated_at: string) => ({
    generated_at,
    providers: [
      {
        provider_id: "gemini",
        signals: [],
        attempt: {
          outcome: "accepted",
          sources: [
            {
              source_id: "gemini-models",
              outcome: "parse_failed",
              content_hash: hash,
              message: "Table changed",
              error_fingerprint: "a".repeat(16),
            },
          ],
        },
      },
    ],
  });
  const limits = parseBudgetLimitsFromEnv({});
  const state = incidentLedger.parse({ incidents: {}, attempts: {}, budget: emptyBudgetLedger() });
  const retry = (observed: string, bound = true) =>
    selectSelfHealTarget(issue(observed), [], {
      ...options,
      requireSourceEvidence: true,
      triggerRunId: "6",
      triggerRunAttempt: 1,
      evidenceFiles: bound
        ? [
            {
              source_id: "gemini-models",
              source_hash: hash,
              sha256: hash,
              relative_path: "gemini.json",
            },
          ]
        : [],
      history: state.attempts,
      nowMs: Date.parse(observed) + 1,
    });
  const first = retry(at).target;
  if (!first) throw Error("Missing initial repair");
  const id = continuationIdentity(first),
    inputs = repairInputs(first);
  const failed = {
    kind: "attempt" as const,
    run: "1",
    at,
    id,
    inputs,
    outcome: "no_patch" as const,
  };
  applyEvent(state, failed);
  expect(retry(at).target).toBeUndefined();
  expect(retry(later, false).target).toBeUndefined();
  const next = retry(later);
  expect(next.target?.reproduce_run).toBe("1");
  const entry = buildSettledBudgetEntry({
    run_id: "7",
    run_attempt: 1,
    recorded_at: later,
    provider_id: "gemini",
    continuation_identity: id,
    outcome: "reserved",
    usage: { usage_known: false, input_tokens: null, output_tokens: null, estimated_usd: null },
  });
  const reserve = { kind: "reserve_repair" as const, inputs, reproduce_run: "1", limits, entry };
  expect(() => applyEvent(state, reserve)).toThrow(/fresh source/);
  applyEvent(state, observations(next, later, "7", "6", 1));
  expect(() => applyEvent(state, { ...reserve, reproduce_run: "2" })).toThrow(/fresh source/);
  applyEvent(state, reserve);
  expect(() => applyEvent(state, reserve)).toThrow(/already recorded/);
  applyEvent(state, { ...failed, at: later, run: "7", consumed: reproductionDigest(inputs) });
  expect(retry(latest).target).toBeUndefined();
});

it("requires unused verified feedback to repeat paid work across refreshes and unrelated revisions", () => {
  const selected = selectSelfHealTarget(report, [], options).target;
  if (!selected) throw new Error("Expected target");
  const inputs = repairInputs(selected);
  const state = incidentLedger.parse({ incidents: {}, attempts: {} });
  const e = {
    kind: "attempt" as const,
    at,
    run: "1",
    id: hash,
    inputs,
    outcome: "rejected" as const,
  };
  const retry = () =>
    selectSelfHealTarget(report, [], {
      ...options,
      repairRevision: "unrelated",
      history: state.attempts,
    });
  applyEvent(state, e);
  expect(retry().target).toBeUndefined();
  applyEvent(state, { ...e, at: later, feedback: hash });
  expect(retry().target?.required_feedback).toBe(hash);
  applyEvent(state, { ...e, at: latest, feedback: hash, consumed: hash });
  expect(retry().target).toBeUndefined();
  applyEvent(state, { ...e, at: later, feedback: hash });
  expect(retry().target).toBeUndefined();
});
