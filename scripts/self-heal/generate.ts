import { spawnSync } from "node:child_process";
import { mkdir, mkdtemp, readFile, rm, writeFile } from "node:fs/promises";
import { dirname, join, resolve } from "node:path";
import { fileURLToPath } from "node:url";
import { z } from "zod";
import { sha256 } from "../../src/catalog/io.ts";
import {
  UnavailableModelPrice,
  buildCodexSandboxArgs,
  configuredCodexModel,
  loadOpenAIPricingLookup,
  resolveCodexBinary,
  resolveOpenAIRateBand,
  runCodexAdapter,
  type OpenAIInferencePriceLookup,
} from "./adapters/codex.ts";
import {
  emptyBudgetLedger,
  evaluateBudget,
  findRecentIncompleteRepairRun,
  isValidUsd,
  parseBudgetLimitsFromEnv,
  readBudgetLedger,
  roundUsd,
} from "./budget.ts";
import { prepareCandidateFormatter } from "./format.ts";
import { resumeCandidate } from "./continuation.ts";
import { preflightEvidenceReplay, runSelfHealGate } from "./gate.ts";
import {
  assertOutsideRepo,
  parseCliFlag,
  parsePositiveInt,
  runGit,
  sanitizedUntrustedEnv,
  selfHealPrivateBaseDir,
} from "./runtime.ts";
import {
  filterEvidenceForTargetCandidates,
  inspectTargetReplayReadiness,
  type SelfHealTarget,
} from "./triage.ts";

export const proposalSchema = z.strictObject({
  version: z.literal(1),
  base_sha: z.string().regex(/^[0-9a-f]{40}$/),
  provider_id: z.string().min(1),
  trigger_run_id: z.string().min(1).optional(),
  trigger_run_attempt: z.number().int().positive().optional(),
  patch_sha256: z.string().regex(/^[0-9a-f]{64}$/),
  changed_files: z.array(z.string().min(1)).min(1),
  generated_at: z.string().min(1),
});

export const usageReportSchema = z.strictObject({
  status: z.enum([
    "patch_ready",
    "partial_patch",
    "no_patch",
    "generate_failed",
    "budget_exceeded",
    "deferred",
  ]),
  generate_run_attempt: z.number().int().positive().optional(),
  usage_known: z.boolean(),
  input_tokens: z.number().int().nonnegative().nullable(),
  output_tokens: z.number().int().nonnegative().nullable(),
  estimated_usd: z.number().nonnegative().nullable(),
  reserved_usd: z.number().positive().optional(),
  attempts: z.number().int().nonnegative(),
  error: z.string().optional(),
});

export type SelfHealProposal = z.infer<typeof proposalSchema>;
export type SelfHealUsageReport = z.infer<typeof usageReportSchema>;

function buildTaskPrompt(
  target: SelfHealTarget,
  evidenceRoot: string,
  continuation?: string,
  feedback?: string,
): string {
  const evidenceLines = target.evidence_files.map(
    ({ source_id, relative_path, sha256: hash, context_relative_path }) => {
      const fullPath = join(evidenceRoot, relative_path);
      const contextArg =
        context_relative_path === undefined ? "" : ` ${join(evidenceRoot, context_relative_path)}`;
      return `- ${source_id}: ${fullPath} (sha256: ${hash.slice(0, 12)}, replay: ${process.execPath} scripts/replay-catalog-evidence.ts ${source_id} ${fullPath}${contextArg})`;
    },
  );
  const candidateLines = target.candidates.map(
    (c) =>
      `- [${c.trigger}] ${c.source_id ?? c.subject_id}: ${c.message}` +
      (c.diagnostics.length > 0
        ? `\n  diagnostics: ${JSON.stringify(c.diagnostics.slice(0, 5))}`
        : ""),
  );
  return [
    `Repair actionable catalog drift for provider "${target.provider_id}".`,
    ...(target.reproduce_run
      ? [
          `Run ${target.reproduce_run} produced no patch. A later refresh independently reproduced the failure. Check file ownership before editing and use the current replay to test a different approach.`,
        ]
      : []),
    "",
    "Rules:",
    `1. Read the relevant sections of docs/self-heal.md and docs/providers/${target.provider_id}.md. Use targeted excerpts to keep model context small.`,
    "2. Inspect the bound official public evidence for the listed sources. Extract the relevant sections or fields before printing them.",
    "3. Fix the demonstrated root cause in provider-owned files. Put regressions in provider-owned tests. In manifests.ts, bump the existing extractorVersion literal for each affected source. Change no other manifest bytes.",
    "4. Never weaken or remove minModels/minDocuments thresholds, skip tests, use `any`, or touch `src/catalog/transport/`, `.github/`, `scripts/self-heal/`, `packages/`, or `data/`.",
    "5. Missing source facts must stay unknown (never zero/free).",
    "For pricing findings, compare the original cell, amount, unit, model version and conditions. Check neighboring labels and contradictory evidence. Preserve each quote and prove the normalized result using the bound replay. If the mapping is ambiguous, explain the missing evidence and leave it unresolved.",
    "6. Prioritize a small working patch and its focused regression. The workflow independently replays the evidence and runs full validation.",
    "",
    `Quarantined: ${target.quarantined ? `yes (${target.quarantine_reason})` : "no"}`,
    "Failure candidates:",
    ...candidateLines,
    ...(evidenceLines.length > 0 ? ["", "Bound official evidence:", ...evidenceLines] : []),
    ...(continuation === undefined ? [] : ["", continuation]),
    ...(feedback === undefined
      ? []
      : [
          "",
          "Inspect the saved work and the working diff before repeating any investigation.",
          "Previous local gate feedback (fix all issues):",
          feedback,
        ]),
  ].join("\n");
}

/**
 * Match the repository's built-in OpenAI Codex adapter command so `generate.ts` invokes
 * `runCodexAdapter` directly in-process using already-loaded immutable modules rather than
 * reloading scripts or `node_modules` from the writable candidate workspace on retry.
 */
export function isBuiltinCodexAdapterCommand(agentCommand: string): boolean {
  return /^(?:vp\s+node|node)\s+(?:\.\/)?scripts\/self-heal\/adapters\/codex\.ts$/.test(
    agentCommand.trim(),
  );
}

export async function hasGenerationPricing(
  agentCommand: string,
  model: string,
  lookup?: OpenAIInferencePriceLookup,
) {
  if (!agentCommand.trim()) return false;
  if (!isBuiltinCodexAdapterCommand(agentCommand)) return true;
  const prices = lookup ?? (await loadOpenAIPricingLookup());
  try {
    resolveOpenAIRateBand(model, 1, prices);
    return true;
  } catch (error) {
    if (!(error instanceof UnavailableModelPrice)) throw error;
    return false;
  }
}

async function prepareCodexGeneration(
  cwd: string,
  workDir: string,
  pricingLookup: OpenAIInferencePriceLookup | undefined,
  fetcher: typeof fetch | undefined,
) {
  if (runGit(["status", "--porcelain", "-z", "--untracked-files=all"], cwd) !== "") {
    throw new Error("Generation baseline requires a clean pinned checkout");
  }
  const base = runGit(["rev-parse", "HEAD"], cwd).trim();
  const apiKey = process.env.SELF_HEAL_API_KEY?.trim();
  if (!apiKey) throw new Error("Missing SELF_HEAL_API_KEY");
  const model = configuredCodexModel();
  const prices = pricingLookup ?? (await loadOpenAIPricingLookup());
  resolveOpenAIRateBand(model, 1, prices);
  const codexBin = await resolveCodexBinary(fetcher === undefined ? undefined : { fetcher });
  const sandboxCodexHome = join(workDir, "sandbox-codex-home");
  await mkdir(sandboxCodexHome, { recursive: true });
  const env = sanitizedUntrustedEnv();
  delete env.RUNNER_TEMP;
  env.CODEX_HOME = sandboxCodexHome;
  env.GIT_TERMINAL_PROMPT = "0";
  return {
    base,
    adapter: { apiKey, model, pricingLookup: prices, codexBin },
    formatCandidate: await prepareCandidateFormatter(cwd, workDir, codexBin, env),
    replayCommandWrapper: (replayArgs: readonly string[], replayCwd: string) => ({
      command: codexBin,
      // The Vite+ shim can try to take a package-store lock in the read-only sandbox.
      args: buildCodexSandboxArgs({
        cwd: replayCwd,
        command: [process.execPath, ...replayArgs],
      }),
      env,
    }),
  };
}

/**
 * Capture both modified tracked files and newly created untracked files into one git patch
 * so the isolated verify and publish jobs apply the exact same diff onto a clean checkout.
 */
function captureCandidatePatch(
  cwd: string,
  baseSha: string,
  changedFiles: readonly string[],
): string {
  const untracked = runGit(["ls-files", "--others", "--exclude-standard", "-z"], cwd)
    .split("\0")
    .filter((file) => file.length > 0 && changedFiles.includes(file));
  if (untracked.length > 0) {
    runGit(["add", "-N", "--", ...untracked], cwd);
  }
  const patch = runGit(["diff", "--binary", baseSha, "--", ...changedFiles], cwd);
  if (untracked.length > 0) {
    runGit(["reset", "--", ...untracked], cwd);
  }
  return patch;
}

async function readAgentUsage(path: string): Promise<{
  known: boolean;
  input_tokens: number | null;
  output_tokens: number | null;
  estimated_usd: number | null;
}> {
  try {
    const raw: unknown = JSON.parse(await readFile(path, "utf8"));
    if (typeof raw !== "object" || raw === null || Array.isArray(raw)) {
      return { known: false, input_tokens: null, output_tokens: null, estimated_usd: null };
    }
    const record = raw as Record<string, unknown>;
    const parseNonNegInt = (value: unknown): number | null =>
      typeof value === "number" && Number.isSafeInteger(value) && value >= 0 ? value : null;
    const parseNonNegNum = (value: unknown): number | null => (isValidUsd(value) ? value : null);
    const inputTokens = parseNonNegInt(record.input_tokens);
    const outputTokens = parseNonNegInt(record.output_tokens);
    const estimatedUsd = parseNonNegNum(record.estimated_usd);
    // Preserve every valid reported field independently so partial receipts still retain
    // observed spend/token floors while marking overall usage_known=false.
    return {
      known: inputTokens !== null && outputTokens !== null && estimatedUsd !== null,
      input_tokens: inputTokens,
      output_tokens: outputTokens,
      estimated_usd: estimatedUsd,
    };
  } catch {
    return { known: false, input_tokens: null, output_tokens: null, estimated_usd: null };
  }
}

function improvesPartialReplay(
  candidate: Record<string, number>,
  retained: Record<string, number> | undefined,
): boolean {
  // A candidate that passed every replay outranks any partial improvement.
  if (!retained) return false;
  return (
    Object.entries(retained).every(([key, delta]) => (candidate[key] ?? -1) >= delta) &&
    Object.entries(candidate).some(([key, delta]) => delta > (retained[key] ?? 0))
  );
}

export async function runGenerate(options: {
  cwd?: string;
  triageFile: string;
  evidenceRoot: string;
  outputDir: string;
  budgetLedgerPath?: string;
  runAttempt?: number;
  agentCommand?: string;
  codexFetcher?: typeof fetch;
  codexPricingLookup?: OpenAIInferencePriceLookup;
  allowInsideRepoForTest?: boolean;
  allowZeroEvidenceForTest?: boolean;
}): Promise<{ hasPatch: boolean; usage: SelfHealUsageReport; proposal?: SelfHealProposal }> {
  const cwd = resolve(options.cwd ?? ".");
  const resolvedOut = resolve(options.outputDir);
  const resolvedEvidenceRoot = resolve(options.evidenceRoot);
  if (options.allowInsideRepoForTest !== true) {
    assertOutsideRepo(cwd, options.triageFile, "--triage-file");
    assertOutsideRepo(cwd, resolvedEvidenceRoot, "--evidence-root");
    assertOutsideRepo(cwd, resolvedOut, "--output-dir");
    if (options.budgetLedgerPath !== undefined) {
      assertOutsideRepo(cwd, options.budgetLedgerPath, "--budget-ledger");
    }
  }
  const generateRunAttempt = options.runAttempt ?? parsePositiveInt(process.env.GITHUB_RUN_ATTEMPT);

  await mkdir(resolvedOut, { recursive: true });
  const triage = JSON.parse(await readFile(resolve(options.triageFile), "utf8")) as {
    status: string;
    target?: SelfHealTarget;
  };
  if (triage.status !== "actionable" || triage.target === undefined) {
    const usage: SelfHealUsageReport = {
      status: "no_patch",
      usage_known: true,
      input_tokens: 0,
      output_tokens: 0,
      estimated_usd: 0,
      attempts: 0,
    };
    await writeFile(join(resolvedOut, "usage.json"), `${JSON.stringify(usage, null, 2)}\n`);
    return { hasPatch: false, usage };
  }
  const target = triage.target;

  const hashMatchedEvidence = filterEvidenceForTargetCandidates(
    target.candidates,
    target.evidence_files,
  );
  const readiness = inspectTargetReplayReadiness(target.candidates, hashMatchedEvidence);
  if (
    options.allowZeroEvidenceForTest !== true &&
    (readiness.unsupportedTriggers.length > 0 ||
      readiness.hasUnboundProviderCandidate ||
      readiness.missingSourceIds.length > 0 ||
      readiness.contextErrors.length > 0 ||
      readiness.evidenceCount === 0)
  ) {
    const reason =
      readiness.unsupportedTriggers.length > 0
        ? `Target trigger(s) cannot be verified via single-source offline replay (${readiness.unsupportedTriggers.join(", ")}); refusing paid generation`
        : readiness.hasUnboundProviderCandidate
          ? "Provider-level assembly or quarantine failure lacks reproducible provider verification; refusing paid generation"
          : readiness.missingSourceIds.length > 0
            ? `Missing bound official evidence for failing source(s): ${readiness.missingSourceIds.join(", ")}; refusing paid generation`
            : readiness.contextErrors.length > 0
              ? `${readiness.contextErrors.join("; ")}; refusing paid generation`
              : "Target has no bound official evidence for reproducible verification; refusing paid generation";
    const usage: SelfHealUsageReport = usageReportSchema.parse({
      status: "no_patch",
      ...(generateRunAttempt === undefined ? {} : { generate_run_attempt: generateRunAttempt }),
      usage_known: true,
      input_tokens: 0,
      output_tokens: 0,
      estimated_usd: 0,
      attempts: 0,
      error: reason,
    });
    await writeFile(join(resolvedOut, "usage.json"), `${JSON.stringify(usage, null, 2)}\n`);
    return { hasPatch: false, usage };
  }

  const limits = parseBudgetLimitsFromEnv();
  const ledger =
    options.budgetLedgerPath === undefined
      ? emptyBudgetLedger()
      : await readBudgetLedger(resolve(options.budgetLedgerPath));
  const nowMs = Date.now();
  const budgetCheck = evaluateBudget(ledger, { nowMs, limits });
  // Only an exact continuation (checked again before the loop) overrides legacy cooldown.
  const previousRun = target.required_feedback
    ? undefined
    : findRecentIncompleteRepairRun(ledger, target.incident_fingerprint, nowMs, limits.windowHours);
  if (target.retry_only || !budgetCheck.allowed || previousRun !== undefined) {
    const reasons = [
      ...(target.retry_only ? ["Delivery retries cannot invoke a paid generator"] : []),
      ...budgetCheck.reasons,
      ...(previousRun === undefined
        ? []
        : [`Run ${previousRun} did not complete a repair for these inputs`]),
    ];
    const usage: SelfHealUsageReport = usageReportSchema.parse({
      status: "deferred",
      ...(generateRunAttempt === undefined ? {} : { generate_run_attempt: generateRunAttempt }),
      usage_known: true,
      input_tokens: 0,
      output_tokens: 0,
      estimated_usd: 0,
      attempts: 0,
      error: `Generation deferred: ${reasons.join("; ")}`,
    });
    await writeFile(join(resolvedOut, "usage.json"), `${JSON.stringify(usage, null, 2)}\n`);
    return { hasPatch: false, usage };
  }
  const runBudgetUsd = budgetCheck.available_run_usd;

  const agentCommand = (options.agentCommand ?? process.env.SELF_HEAL_AGENT_CMD)?.trim();
  if (!agentCommand) {
    throw new Error("SELF_HEAL_AGENT_CMD is required to generate a repair patch");
  }
  const runsBase = selfHealPrivateBaseDir("runs", cwd);
  await mkdir(runsBase, { recursive: true });
  const workDir = await mkdtemp(join(runsBase, "gen-"));
  const usageFile = join(workDir, "usage.json");
  let allUsageKnown = true;
  let anyInputTokens = false;
  let anyOutputTokens = false;
  let anyEstimatedUsd = false;
  let totalInputTokens = 0;
  let totalOutputTokens = 0;
  let totalEstimatedUsd = 0;
  let attempts = 0;
  let finalStatus: SelfHealUsageReport["status"] = "no_patch";
  let finalError: string | undefined;
  let producedProposal: SelfHealProposal | undefined;
  let retainedReductions: Record<string, number> | undefined;
  let finalUsage!: SelfHealUsageReport;

  try {
    // Load trusted prices and resolve the executable before the candidate can edit the checkout.
    const codex = isBuiltinCodexAdapterCommand(agentCommand)
      ? await prepareCodexGeneration(
          cwd,
          workDir,
          options.codexPricingLookup,
          options.codexFetcher,
        ).catch((error: unknown) => {
          finalStatus = "deferred";
          finalError = `Pre-call Codex setup failed before any paid call: ${error instanceof Error ? error.message : String(error)}`;
          throw error;
        })
      : undefined;

    const baseSha = codex?.base ?? runGit(["rev-parse", "HEAD"], cwd).trim();
    const preflight =
      codex === undefined
        ? target.reproduce_run
          ? "Reproduction requires an isolated baseline replay"
          : undefined
        : preflightEvidenceReplay(
            cwd,
            baseSha,
            resolvedEvidenceRoot,
            hashMatchedEvidence,
            target.candidates,
            codex.replayCommandWrapper,
          );
    if (typeof preflight === "string") {
      finalStatus = "deferred";
      finalError = `Pre-call evidence replay failed: ${preflight}`;
    }
    const continuation =
      typeof preflight === "string"
        ? undefined
        : await resumeCandidate(
            cwd,
            join(dirname(resolve(options.triageFile)), "continuation"),
            target,
          );
    const attemptedFeedback = new Set<string>();
    if (target.required_feedback && !continuation) {
      finalStatus = "deferred";
      finalError = "The verified continuation could not be applied to this checkout.";
    }
    let feedback: string | undefined;
    const promptTarget: SelfHealTarget = { ...target, evidence_files: hashMatchedEvidence };
    for (
      let attempt = 1;
      typeof preflight !== "string" &&
      (!target.required_feedback || continuation !== undefined) &&
      (codex !== undefined || attempt <= 2);
      attempt += 1
    ) {
      const roundedTotalUsd = roundUsd(totalEstimatedUsd);
      const remainingUsd = roundUsd(Math.max(0, runBudgetUsd - roundedTotalUsd));
      if (remainingUsd <= 0) {
        finalStatus = "budget_exceeded";
        finalError = `No remaining USD budget before attempt ${attempt}.`;
        break;
      }

      attempts = attempt;
      const promptPath = join(workDir, `prompt-${attempt}.md`);
      await writeFile(
        promptPath,
        buildTaskPrompt(promptTarget, resolvedEvidenceRoot, continuation, feedback),
        "utf8",
      );
      await rm(usageFile, { force: true });

      let exitStatus: number | null = 0;
      let agentFailureDetail: string | undefined;
      let budgetStopReason: string | undefined;
      if (codex !== undefined) {
        try {
          const codexResult = await runCodexAdapter({
            cwd,
            ...codex.adapter,
            promptFile: promptPath,
            usageFile,
            maxRunUsd: remainingUsd,
            ...(options.codexFetcher === undefined ? {} : { fetcher: options.codexFetcher }),
          });
          budgetStopReason = codexResult.budgetStopReason;
          exitStatus = budgetStopReason === undefined ? codexResult.exitCode : 1;
        } catch (error) {
          exitStatus = 1;
          agentFailureDetail = error instanceof Error ? error.message : String(error);
        }
      } else {
        // Strip any accidental write tokens from custom agent subprocess environments.
        const agentEnv: NodeJS.ProcessEnv = { ...process.env };
        delete agentEnv.GH_TOKEN;
        delete agentEnv.GITHUB_TOKEN;
        agentEnv.SELF_HEAL_PROMPT_FILE = promptPath;
        agentEnv.SELF_HEAL_PROVIDER = target.provider_id;
        agentEnv.SELF_HEAL_EVIDENCE_ROOT = resolvedEvidenceRoot;
        agentEnv.SELF_HEAL_USAGE_FILE = usageFile;
        agentEnv.SELF_HEAL_WORKDIR = cwd;
        agentEnv.SELF_HEAL_MAX_RUN_USD = String(remainingUsd);

        const agent = spawnSync("bash", ["-c", agentCommand], {
          cwd,
          stdio: "inherit",
          env: agentEnv,
        });
        exitStatus = agent.status;
      }
      const attemptUsage = await readAgentUsage(usageFile);
      if (!attemptUsage.known) {
        allUsageKnown = false;
      }
      if (attemptUsage.input_tokens !== null) {
        anyInputTokens = true;
        totalInputTokens += attemptUsage.input_tokens;
      }
      if (attemptUsage.output_tokens !== null) {
        anyOutputTokens = true;
        totalOutputTokens += attemptUsage.output_tokens;
      }
      if (attemptUsage.estimated_usd !== null) {
        anyEstimatedUsd = true;
        totalEstimatedUsd += attemptUsage.estimated_usd;
      }

      // Enforce per-run cap on the 6-decimal-rounded cumulative sum (avoiding both IEEE-754 drift
      // and premature per-attempt truncation on sub-microdollar fractions).
      const cumulativeUsd = roundUsd(totalEstimatedUsd);
      if (!isValidUsd(totalEstimatedUsd) || cumulativeUsd > runBudgetUsd) {
        finalStatus = "budget_exceeded";
        finalError = `Per-run budget exceeded (${cumulativeUsd.toFixed(4)} USD)`;
        break;
      }

      const agentError =
        exitStatus === 0
          ? undefined
          : (budgetStopReason ??
            agentFailureDetail ??
            `Agent command exited with status ${exitStatus}`);
      if (agentError !== undefined && (codex === undefined || !allUsageKnown)) {
        finalStatus = "generate_failed";
        feedback = agentError;
        finalError = agentError;
        if (!allUsageKnown) {
          finalError = `${feedback} (retry skipped because usage was unreported)`;
          break;
        }
        continue;
      }

      // A metered Codex session can leave a patch even when it exits early. Check its diff and
      // diagnostic changes with the same evidence replay for either exit status.
      codex?.formatCandidate(target.provider_id, baseSha);
      const verdict = runSelfHealGate({
        cwd,
        base: baseSha,
        targetProvider: target.provider_id,
        targetCandidates: target.candidates,
        evidenceRoot: resolvedEvidenceRoot,
        evidenceFiles: hashMatchedEvidence,
        requireEvidenceReplay: codex !== undefined && options.allowZeroEvidenceForTest !== true,
        skipEvidenceReplay: codex === undefined,
        ...(preflight === undefined ? {} : { compareBaselineReplay: preflight }),
        ...(codex === undefined ? {} : { replayCommandWrapper: codex.replayCommandWrapper }),
        skipValidation: true,
      });

      // A broken local replay process cannot judge the candidate. Send the statically
      // admissible diff to the independent verifier and avoid a paid retry on transport errors.
      const verificationRequired = verdict.replay_unavailable === true;
      // A transient replay failure cannot establish that the latest edits improve on the
      // saved candidate. Send the already captured progress to the independent verifier.
      if (verificationRequired && producedProposal) {
        finalStatus = "partial_patch";
        finalError = verdict.violations.join("\n");
        break;
      }
      const partial = verdict.partial_replay;
      // With validation disabled locally, this feedback is only returned after
      // a complete replay missing the manifest version. Preserve the diff while
      // retrying, including when the remaining allowance cannot fund another turn.
      const replayedWithFeedback =
        !!verdict.validation_feedback && verdict.replayed_sources.length > 0;
      const keepPartial =
        replayedWithFeedback ||
        (partial !== undefined &&
          (!producedProposal || improvesPartialReplay(partial, retainedReductions)));
      const patch =
        verdict.ok || verificationRequired || keepPartial
          ? captureCandidatePatch(cwd, baseSha, verdict.changed_files)
          : "";
      if (patch.trim().length > 0) {
        const patchBytes = Buffer.from(patch, "utf8");
        producedProposal = proposalSchema.parse({
          version: 1,
          base_sha: baseSha,
          provider_id: target.provider_id,
          ...(target.trigger_run_id === undefined ? {} : { trigger_run_id: target.trigger_run_id }),
          ...(target.trigger_run_attempt === undefined
            ? {}
            : { trigger_run_attempt: target.trigger_run_attempt }),
          patch_sha256: sha256(patchBytes),
          changed_files: verdict.changed_files,
          generated_at: new Date().toISOString(),
        });
        await Promise.all([
          writeFile(join(resolvedOut, "candidate.patch"), patchBytes),
          writeFile(
            join(resolvedOut, "proposal.json"),
            `${JSON.stringify(producedProposal, null, 2)}\n`,
          ),
        ]);
        if (!keepPartial) {
          finalStatus = "patch_ready";
          finalError = verificationRequired ? verdict.violations.join("\n") : undefined;
          break;
        }
        retainedReductions = partial;
      }

      finalStatus =
        budgetStopReason !== undefined
          ? "budget_exceeded"
          : agentError === undefined
            ? "no_patch"
            : "generate_failed";
      const gateFeedback = verdict.ok
        ? "Captured candidate patch was empty"
        : `Local gate feedback:\n${verdict.violations.join("\n")}`;
      feedback = agentError === undefined ? gateFeedback : `${agentError}\n${gateFeedback}`;
      finalError = feedback;
      if (!allUsageKnown && !verdict.ok) {
        finalError = `${feedback}\n(retry skipped because usage was unreported)`;
      }
      if (budgetStopReason !== undefined || !allUsageKnown) break;
      if (codex !== undefined) {
        // A completed session with no diff has no candidate for gate feedback to improve.
        if (agentError === undefined && !verdict.changed_files.length) break;
        if ((attemptUsage.estimated_usd ?? 0) <= 0 || attemptedFeedback.has(feedback)) break;
        attemptedFeedback.add(feedback);
      }
    }
  } finally {
    await rm(workDir, { recursive: true, force: true });
    const safeInputTokens =
      (allUsageKnown || anyInputTokens) && Number.isSafeInteger(totalInputTokens)
        ? totalInputTokens
        : null;
    const safeOutputTokens =
      (allUsageKnown || anyOutputTokens) && Number.isSafeInteger(totalOutputTokens)
        ? totalOutputTokens
        : null;
    const safeEstimatedUsd =
      (allUsageKnown || anyEstimatedUsd) && isValidUsd(totalEstimatedUsd)
        ? roundUsd(totalEstimatedUsd)
        : null;
    finalUsage = usageReportSchema.parse({
      status: producedProposal && finalStatus === "no_patch" ? "partial_patch" : finalStatus,
      ...(generateRunAttempt === undefined ? {} : { generate_run_attempt: generateRunAttempt }),
      usage_known:
        allUsageKnown &&
        safeInputTokens !== null &&
        safeOutputTokens !== null &&
        safeEstimatedUsd !== null,
      input_tokens: safeInputTokens,
      output_tokens: safeOutputTokens,
      estimated_usd: safeEstimatedUsd,
      ...(runBudgetUsd > 0 && runBudgetUsd < roundUsd(limits.maxRunUsd)
        ? { reserved_usd: runBudgetUsd }
        : {}),
      attempts,
      ...(finalError === undefined ? {} : { error: finalError }),
    });
    await writeFile(join(resolvedOut, "usage.json"), `${JSON.stringify(finalUsage, null, 2)}\n`);
  }

  return {
    hasPatch: producedProposal !== undefined,
    usage: finalUsage,
    ...(producedProposal === undefined ? {} : { proposal: producedProposal }),
  };
}

async function main(): Promise<void> {
  const args = process.argv.slice(2);
  if (args.length === 1 && args[0] === "--check-pricing") {
    const ready = await hasGenerationPricing(
      process.env.SELF_HEAL_AGENT_CMD ?? "",
      configuredCodexModel(),
    );
    console.log(`ready=${ready}`);
    return;
  }
  const triageFile = parseCliFlag(args, "--triage-file");
  const evidenceRoot = parseCliFlag(args, "--evidence-root");
  const outputDir = parseCliFlag(args, "--output-dir");
  const budgetLedgerPath = parseCliFlag(args, "--budget-ledger");
  if (!triageFile || !evidenceRoot || !outputDir) {
    throw new Error(
      "Usage: generate.ts --triage-file <target.json> --evidence-root <dir> --output-dir <dir> [--budget-ledger <ledger.json>]",
    );
  }
  const result = await runGenerate({
    triageFile,
    evidenceRoot,
    outputDir,
    ...(budgetLedgerPath === undefined ? {} : { budgetLedgerPath }),
  });
  console.log(JSON.stringify({ has_patch: result.hasPatch, usage: result.usage }, null, 2));
  if (!result.hasPatch && result.usage.status !== "deferred") process.exitCode = 1;
}

if (process.argv[1] !== undefined && resolve(process.argv[1]) === fileURLToPath(import.meta.url)) {
  await main();
}
