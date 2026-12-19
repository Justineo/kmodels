import { readFile } from "node:fs/promises";
import { resolve } from "node:path";
import { fileURLToPath } from "node:url";
import { z } from "zod";
import { atomicWrite, readJson } from "../../src/catalog/io.ts";

export const budgetOutcomeSchema = z.enum([
  "reserved",
  "auto_push",
  "draft_pr",
  "rejected",
  "verification_blocked",
  "budget_rejected",
  "deferred",
  "generate_failed",
  "publish_failed",
  "no_patch",
  "dry_run",
]);

export type BudgetOutcome = z.infer<typeof budgetOutcomeSchema>;

export const budgetUsageEntrySchema = z.strictObject({
  run_id: z.string().min(1),
  run_attempt: z.number().int().positive().optional(),
  provider_id: z.string().min(1),
  continuation_identity: z
    .string()
    .regex(/^[0-9a-f]{64}$/)
    .optional(),
  incident_fingerprint: z
    .string()
    .regex(/^[0-9a-f]{64}$/)
    .optional(),
  recorded_at: z.iso.datetime({ offset: true }),
  usage_known: z.boolean(),
  input_tokens: z.number().int().nonnegative().nullable(),
  output_tokens: z.number().int().nonnegative().nullable(),
  estimated_usd: z.number().nonnegative(),
  /** Explicitly measured spend floor (omitted when estimated_usd is solely a conservative maxRunUsd reserve). */
  observed_usd: z.number().nonnegative().optional(),
  outcome: budgetOutcomeSchema,
});

export const budgetLedgerSchema = z.strictObject({
  version: z.literal(1),
  entries: z.array(budgetUsageEntrySchema),
});

export type BudgetUsageEntry = z.infer<typeof budgetUsageEntrySchema>;
export type BudgetLedger = z.infer<typeof budgetLedgerSchema>;

export interface BudgetLimits {
  maxRunUsd: number;
  maxWindowUsd: number;
  windowHours: number;
}

export const defaultBudgetLimits: BudgetLimits = {
  maxRunUsd: 2.0,
  maxWindowUsd: 10.0,
  windowHours: 24,
};

export interface BudgetCheckResult {
  allowed: boolean;
  reasons: string[];
  window_usd: number;
  window_runs: number;
  available_run_usd: number;
}

export interface RunUsageInput {
  usage_known: boolean;
  input_tokens: number | null;
  output_tokens: number | null;
  estimated_usd: number | null;
  reserved_usd?: number | undefined;
}

/** Upper bound ($1B) preventing `* 1_000_000` overflow to Infinity on corrupt agent usage receipts. */
const MAX_SAFE_USD = 1_000_000_000;

export function isValidUsd(value: unknown): value is number {
  return typeof value === "number" && Number.isFinite(value) && value >= 0 && value <= MAX_SAFE_USD;
}

export function roundUsd(value: number): number {
  if (!Number.isFinite(value)) return 0;
  return Math.round(value * 1_000_000) / 1_000_000;
}

export function emptyBudgetLedger(): BudgetLedger {
  return { version: 1, entries: [] };
}

export function parsePositiveNumber(raw: string | undefined, fallback: number): number {
  if (raw === undefined || raw.trim() === "") return fallback;
  const parsed = Number(raw);
  return Number.isFinite(parsed) && parsed > 0 ? parsed : fallback;
}

export function parseBudgetLimitsFromEnv(env: NodeJS.ProcessEnv = process.env): BudgetLimits {
  const ceiling = (raw: string | undefined, fallback: number) => {
    if (!raw?.trim()) return fallback;
    const amount = Number(raw);
    if (!isValidUsd(amount)) throw Error("Invalid self-heal USD ceiling");
    return amount;
  };
  return {
    maxRunUsd: ceiling(env.SELF_HEAL_MAX_RUN_USD, defaultBudgetLimits.maxRunUsd),
    maxWindowUsd: ceiling(env.SELF_HEAL_MAX_WINDOW_USD, defaultBudgetLimits.maxWindowUsd),
    windowHours: parsePositiveNumber(env.SELF_HEAL_WINDOW_HOURS, defaultBudgetLimits.windowHours),
  };
}

/**
 * Convert raw or missing agent usage into a conservative ledger entry.
 * Unknown/unreported usage is never treated as $0 and never under-reports known spend —
 * it charges the higher of the observed amount and the authorized reservation. Legacy or
 * missing receipts without a reservation use the configured per-run ceiling.
 */
export function buildSettledBudgetEntry(params: {
  run_id: string;
  run_attempt?: number;
  provider_id: string;
  incident_fingerprint?: string;
  continuation_identity?: string;
  recorded_at?: string;
  usage: RunUsageInput;
  outcome: BudgetOutcome;
  limits?: BudgetLimits;
}): BudgetUsageEntry {
  const limits = params.limits ?? defaultBudgetLimits;
  const known =
    params.usage.usage_known &&
    params.usage.estimated_usd !== null &&
    params.usage.input_tokens !== null &&
    params.usage.output_tokens !== null;
  const knownFloorUsd =
    params.usage.estimated_usd !== null && Number.isFinite(params.usage.estimated_usd)
      ? params.usage.estimated_usd
      : 0;
  const settledUsd = known
    ? knownFloorUsd
    : Math.max(params.usage.reserved_usd ?? limits.maxRunUsd, knownFloorUsd);
  const observedUsd = known || knownFloorUsd > 0 ? Number(knownFloorUsd.toFixed(6)) : undefined;
  return budgetUsageEntrySchema.parse({
    run_id: params.run_id,
    ...(params.run_attempt === undefined ? {} : { run_attempt: params.run_attempt }),
    provider_id: params.provider_id,
    ...(params.continuation_identity === undefined
      ? {}
      : { continuation_identity: params.continuation_identity }),
    ...(params.incident_fingerprint === undefined
      ? {}
      : { incident_fingerprint: params.incident_fingerprint }),
    recorded_at: params.recorded_at ?? new Date().toISOString(),
    usage_known: known,
    input_tokens: params.usage.input_tokens,
    output_tokens: params.usage.output_tokens,
    estimated_usd: Number(settledUsd.toFixed(6)),
    ...(observedUsd === undefined ? {} : { observed_usd: observedUsd }),
    outcome: params.outcome,
  });
}

/**
 * Evaluate per-run and rolling-window spend limits with pre-call reservation or post-run actual usage.
 * Start generation only when the rolling window can fund a full run.
 */
export function evaluateBudget(
  ledger: BudgetLedger,
  options: {
    nowMs?: number;
    limits?: BudgetLimits;
    runUsage?: RunUsageInput;
    existingRunKey?: { run_id: string; run_attempt?: number };
  } = {},
): BudgetCheckResult {
  const nowMs = options.nowMs ?? Date.now();
  const limits = options.limits ?? defaultBudgetLimits;
  const windowStartMs = nowMs - limits.windowHours * 3_600_000;

  const recentEntries = ledger.entries.filter((entry) => {
    if (entry.outcome === "deferred") return false;
    const recorded = Date.parse(entry.recorded_at);
    return Number.isFinite(recorded) && recorded >= windowStartMs;
  });

  // Search the full retained ledger (not just the current rolling window) so re-evaluating
  // an existing run after >windowHours preserves its original timestamp and per-run spend floor.
  const existingMatch =
    options.existingRunKey === undefined
      ? undefined
      : ledger.entries.find(
          (entry) =>
            entry.outcome !== "deferred" &&
            entry.run_id === options.existingRunKey!.run_id &&
            (entry.run_attempt ?? 1) === (options.existingRunKey!.run_attempt ?? 1),
        );
  const existingInWindow =
    existingMatch !== undefined &&
    Number.isFinite(Date.parse(existingMatch.recorded_at)) &&
    Date.parse(existingMatch.recorded_at) >= windowStartMs;
  const windowUsd = roundUsd(recentEntries.reduce((sum, entry) => sum + entry.estimated_usd, 0));
  const otherWindowUsd =
    existingMatch !== undefined && existingInWindow
      ? roundUsd(Math.max(0, windowUsd - existingMatch.estimated_usd))
      : windowUsd;
  const maxWindowUsd = roundUsd(limits.maxWindowUsd);
  const maxRunUsd = roundUsd(limits.maxRunUsd);
  const fullRunUsd = Math.min(maxRunUsd, maxWindowUsd);
  const availableRunUsd = roundUsd(Math.max(0, Math.min(maxRunUsd, maxWindowUsd - windowUsd)));
  const reasons: string[] = [];

  const runKnownUsd =
    options.runUsage !== undefined &&
    options.runUsage.estimated_usd !== null &&
    Number.isFinite(options.runUsage.estimated_usd)
      ? roundUsd(options.runUsage.estimated_usd)
      : 0;
  const additionalUsd =
    options.runUsage !== undefined
      ? options.runUsage.usage_known && options.runUsage.estimated_usd !== null
        ? roundUsd(options.runUsage.estimated_usd)
        : roundUsd(Math.max(options.runUsage.reserved_usd ?? maxRunUsd, runKnownUsd))
      : 0;

  let projectedUsd: number;
  let effectiveObservedUsd = runKnownUsd;
  if (existingMatch !== undefined && options.runUsage !== undefined) {
    const candidateEntry = buildSettledBudgetEntry({
      run_id: existingMatch.run_id,
      ...(existingMatch.run_attempt === undefined
        ? {}
        : { run_attempt: existingMatch.run_attempt }),
      provider_id: existingMatch.provider_id,
      usage: options.runUsage,
      outcome: existingMatch.outcome,
      limits,
    });
    const mergedRun = mergeBudgetEntries(existingMatch, candidateEntry);
    // An existing run whose original recorded_at predates the current window keeps its original
    // timestamp upon merge and does NOT add spend into the current rolling window.
    projectedUsd = existingInWindow
      ? roundUsd(otherWindowUsd + mergedRun.estimated_usd)
      : windowUsd;
    // Enforce the merged observed spend even if the original entry aged out of the window.
    effectiveObservedUsd = roundUsd(
      mergedRun.observed_usd ?? (mergedRun.usage_known ? mergedRun.estimated_usd : 0),
    );
  } else {
    projectedUsd = roundUsd(windowUsd + additionalUsd);
  }
  if (options.runUsage === undefined && (availableRunUsd === 0 || availableRunUsd < fullRunUsd)) {
    reasons.push(
      fullRunUsd === 0
        ? "Paid repair is disabled by a zero USD ceiling."
        : `Rolling ${limits.windowHours}h budget has ${availableRunUsd.toFixed(6)} USD of available spend. A repair requires ${fullRunUsd.toFixed(6)} USD (${windowUsd.toFixed(6)} USD used, cap ${maxWindowUsd.toFixed(6)} USD)`,
    );
  } else if (projectedUsd > maxWindowUsd) {
    reasons.push(
      `Rolling ${limits.windowHours}h spend (${projectedUsd.toFixed(4)} USD) exceeds cap (${limits.maxWindowUsd.toFixed(2)} USD)`,
    );
  }
  if (options.runUsage !== undefined && effectiveObservedUsd > maxRunUsd) {
    reasons.push(
      `Run spend (${effectiveObservedUsd.toFixed(4)} USD) exceeds per-run cap (${limits.maxRunUsd.toFixed(2)} USD)`,
    );
  }

  return {
    allowed: reasons.length === 0,
    reasons,
    window_usd: windowUsd,
    window_runs: recentEntries.length,
    available_run_usd: availableRunUsd,
  };
}

export function interruptedProposal(
  ledger: BudgetLedger | undefined,
  fingerprint: string | undefined,
  identity?: string,
): BudgetUsageEntry | undefined {
  const latest = ledger?.entries.reduce<BudgetUsageEntry | undefined>((prior, entry) => {
    const matches =
      identity !== undefined && entry.continuation_identity !== undefined
        ? entry.continuation_identity === identity
        : fingerprint !== undefined && entry.incident_fingerprint === fingerprint;
    // A rerun can append an older settlement after a successful delivery.
    if (!matches || (prior && Date.parse(prior.recorded_at) > Date.parse(entry.recorded_at)))
      return prior;
    return entry;
  }, undefined);
  return latest?.outcome === "verification_blocked" || latest?.outcome === "publish_failed"
    ? latest
    : undefined;
}

export function pendingReservation(
  ledger: BudgetLedger | undefined,
  identity: string,
  since: number,
) {
  return ledger?.entries.find(
    (e) =>
      e.outcome === "reserved" &&
      e.continuation_identity === identity &&
      Date.parse(e.recorded_at) >= since,
  );
}

/** Recheck the allowance against the current journal on every Git write retry. */
export function updateRepairBudget(
  ledger: BudgetLedger,
  entry: BudgetUsageEntry,
  limits?: BudgetLimits,
): BudgetLedger {
  const existing = ledger.entries.find(
    (a) => a.run_id === entry.run_id && (a.run_attempt ?? 1) === (entry.run_attempt ?? 1),
  );
  const nowMs = Date.parse(entry.recorded_at);
  if (limits) {
    if (existing) throw Error("Generation attempt already recorded");
    const check = evaluateBudget(ledger, { limits, nowMs });
    if (
      entry.outcome !== "reserved" ||
      entry.usage_known ||
      !entry.continuation_identity ||
      pendingReservation(
        ledger,
        entry.continuation_identity,
        nowMs - limits.windowHours * 3600000,
      ) ||
      !check.allowed ||
      entry.estimated_usd !== check.available_run_usd
    )
      throw Error("Repair reservation no longer available");
  } else {
    if (
      entry.outcome === "reserved" ||
      (existing &&
        (existing.provider_id !== entry.provider_id ||
          existing.incident_fingerprint !== entry.incident_fingerprint ||
          existing.continuation_identity !== entry.continuation_identity)) ||
      (!existing && (!entry.usage_known || entry.estimated_usd !== 0))
    )
      throw Error("Settlement does not match an authorized generation");
    if (entry.outcome === "deferred") {
      if (
        !entry.usage_known ||
        entry.estimated_usd !== 0 ||
        entry.input_tokens !== 0 ||
        entry.output_tokens !== 0
      )
        throw Error("Cannot release a potentially billed repair");
      return existing?.outcome === "reserved"
        ? { version: 1, entries: ledger.entries.filter((a) => a !== existing) }
        : ledger;
    }
  }
  return appendBudgetEntry(ledger, entry, { nowMs });
}

export function findRecentIncompleteRepairRun(
  ledger: BudgetLedger | undefined,
  fingerprint: string | undefined,
  nowMs: number,
  windowHours: number,
): string | undefined {
  if (ledger === undefined || fingerprint === undefined) return undefined;
  const cutoff = nowMs - windowHours * 3_600_000;
  const entry = ledger.entries.findLast((item) => item.incident_fingerprint === fingerprint);
  return entry !== undefined &&
    Date.parse(entry.recorded_at) >= cutoff &&
    (entry.outcome === "budget_rejected" ||
      entry.outcome === "no_patch" ||
      entry.outcome === "generate_failed" ||
      entry.outcome === "rejected") &&
    (entry.observed_usd ?? (entry.usage_known ? entry.estimated_usd : 0)) > 0
    ? entry.run_id
    : undefined;
}

function maxOptionalInt(a: number | null, b: number | null): number | null {
  if (a === null) return b;
  if (b === null) return a;
  return Math.max(a, b);
}

function mergeBudgetEntries(
  existingMatch: BudgetUsageEntry,
  validated: BudgetUsageEntry,
): BudgetUsageEntry {
  const earliestRecordedAt =
    Date.parse(existingMatch.recorded_at) <= Date.parse(validated.recorded_at)
      ? existingMatch.recorded_at
      : validated.recorded_at;
  const fingerprint = validated.incident_fingerprint ?? existingMatch.incident_fingerprint;
  const base = {
    ...validated,
    recorded_at: earliestRecordedAt,
    ...(fingerprint === undefined ? {} : { incident_fingerprint: fingerprint }),
  };
  const mergedInputTokens = maxOptionalInt(existingMatch.input_tokens, validated.input_tokens);
  const mergedOutputTokens = maxOptionalInt(existingMatch.output_tokens, validated.output_tokens);
  if (existingMatch.usage_known && validated.usage_known) {
    const usd = Number(Math.max(existingMatch.estimated_usd, validated.estimated_usd).toFixed(6));
    return budgetUsageEntrySchema.parse({
      ...base,
      usage_known: true,
      input_tokens: mergedInputTokens,
      output_tokens: mergedOutputTokens,
      estimated_usd: usd,
      observed_usd: usd,
    });
  }
  if (existingMatch.usage_known || validated.usage_known) {
    const knownSide = existingMatch.usage_known ? existingMatch : validated;
    const unknownSide = existingMatch.usage_known ? validated : existingMatch;
    const knownObserved = knownSide.observed_usd ?? knownSide.estimated_usd;
    const unknownObserved = unknownSide.observed_usd ?? 0;
    // Preserve an explicitly observed spend floor (even without tokens) when it exceeds the known entry;
    // never confuse a pure conservative maxRunUsd reserve (`observed_usd === undefined`) with actual spend.
    if (unknownObserved > knownObserved) {
      return budgetUsageEntrySchema.parse({
        ...base,
        usage_known: false,
        input_tokens: mergedInputTokens,
        output_tokens: mergedOutputTokens,
        estimated_usd: Number(Math.max(unknownSide.estimated_usd, unknownObserved).toFixed(6)),
        observed_usd: Number(unknownObserved.toFixed(6)),
      });
    }
    return budgetUsageEntrySchema.parse({
      ...base,
      usage_known: true,
      input_tokens: mergedInputTokens,
      output_tokens: mergedOutputTokens,
      estimated_usd: knownSide.estimated_usd,
      observed_usd: Number(knownObserved.toFixed(6)),
    });
  }
  const maxObserved = Math.max(existingMatch.observed_usd ?? 0, validated.observed_usd ?? 0);
  return budgetUsageEntrySchema.parse({
    ...base,
    usage_known: false,
    input_tokens: mergedInputTokens,
    output_tokens: mergedOutputTokens,
    estimated_usd: Number(
      Math.max(existingMatch.estimated_usd, validated.estimated_usd, maxObserved).toFixed(6),
    ),
    ...(maxObserved > 0 ? { observed_usd: Number(maxObserved.toFixed(6)) } : {}),
  });
}

export function appendBudgetEntry(
  ledger: BudgetLedger,
  entry: BudgetUsageEntry,
  options: { nowMs?: number; retentionDays?: number } = {},
): BudgetLedger {
  const nowMs = options.nowMs ?? Date.now();
  const cutoffMs = nowMs - (options.retentionDays ?? 14) * 86_400_000;
  const validated = budgetUsageEntrySchema.parse(entry);
  const entryAttempt = validated.run_attempt ?? 1;
  let existingMatch: BudgetUsageEntry | undefined;
  const kept = ledger.entries.filter((item) => {
    const ts = Date.parse(item.recorded_at);
    if (!Number.isFinite(ts) || ts < cutoffMs) return false;
    if (item.run_id === validated.run_id && (item.run_attempt ?? 1) === entryAttempt) {
      existingMatch = item;
      return false;
    }
    return true;
  });
  const merged =
    existingMatch === undefined ? validated : mergeBudgetEntries(existingMatch, validated);
  return { version: 1, entries: [...kept, merged] };
}

export async function readBudgetLedger(path: string): Promise<BudgetLedger> {
  const raw = await readJson(path);
  return raw === undefined ? emptyBudgetLedger() : budgetLedgerSchema.parse(raw);
}

export async function writeBudgetLedger(path: string, ledger: BudgetLedger): Promise<void> {
  await atomicWrite(path, `${JSON.stringify(budgetLedgerSchema.parse(ledger), null, 2)}\n`);
}

async function main(): Promise<void> {
  const [command, ledgerPath, usagePath] = process.argv.slice(2);
  if (!command || !ledgerPath) {
    throw new Error("Usage: budget.ts check <ledger.json> [usage.json]");
  }
  const ledger = await readBudgetLedger(resolve(ledgerPath));
  const limits = parseBudgetLimitsFromEnv();
  if (command === "check") {
    const runUsage: RunUsageInput | undefined =
      usagePath === undefined
        ? undefined
        : z
            .object({
              usage_known: z.boolean().default(true),
              input_tokens: z.number().int().nonnegative().nullable(),
              output_tokens: z.number().int().nonnegative().nullable(),
              estimated_usd: z.number().nonnegative().nullable(),
              reserved_usd: z.number().positive().optional(),
            })
            .parse(JSON.parse(await readFile(resolve(usagePath), "utf8")));
    const result = evaluateBudget(ledger, {
      limits,
      ...(runUsage === undefined ? {} : { runUsage }),
    });
    console.log(JSON.stringify(result, null, 2));
    if (!result.allowed) process.exitCode = 1;
    return;
  }
  throw new Error(`Unknown budget command: ${command}`);
}

if (process.argv[1] !== undefined && resolve(process.argv[1]) === fileURLToPath(import.meta.url)) {
  await main();
}
