import { z } from "zod";
import { compareUtf8 } from "./canonical-value.ts";
import { sha256 } from "./io.ts";
import {
  contractEvidence,
  contractExtensionEvidence,
  maxContractFindings,
  sourceContractEvidenceSchema,
  type SourceContractFindings,
} from "./source-contract.ts";

export const maxDependencyFailures = 16;

export const sourceRetryFailureSchema = z.object({
  request: z.string().regex(/^[A-Za-z0-9][A-Za-z0-9./-]{0,127}$/u),
  attempts: z.number().int().min(1).max(3),
  reason: z.enum(["attempt_limit", "retry_after_exceeds_budget", "backoff_exceeds_budget"]),
  delay_ms: z.number().int().nonnegative().optional(),
  remaining_budget_ms: z.number().int().nonnegative().optional(),
});
export type SourceRetryFailure = z.infer<typeof sourceRetryFailureSchema>;

export const acquisitionIssueSchema = z.enum([
  "pagination_limit",
  "rate_limit",
  "response_limit",
  "transport",
  "access",
  "location",
]);
export type AcquisitionIssue = z.infer<typeof acquisitionIssueSchema>;

export const acquisitionFailureSchema = z.object({
  http_status: z.number().int().min(100).max(599).optional(),
  response_byte_limit: z.number().int().positive().optional(),
  acquisition_issue: acquisitionIssueSchema.optional(),
  retry_failure: sourceRetryFailureSchema.optional(),
});

// Use the same classification for a root, an optional dependency and an older refresh
// that only retained native status and retry evidence. Never infer status from prose.
export function acquisitionIssue(
  failure: z.infer<typeof acquisitionFailureSchema>,
): AcquisitionIssue | undefined {
  if (failure.response_byte_limit !== undefined) return "response_limit";
  const status = failure.http_status;
  if (status === 429) return "rate_limit";
  if (status === 404 || status === 410) return "location";
  if (status === 401 || status === 403) return "access";
  if (status === 408 || (status !== undefined && status >= 500)) return "transport";
  return failure.acquisition_issue ?? (failure.retry_failure ? "transport" : undefined);
}

const sourceFailureSchema = z.object({
  outcome: z.enum(["fetch_failed", "parse_failed"]),
  message: z.string().max(1024),
  ...acquisitionFailureSchema.shape,
  contract_findings: z
    .array(sourceContractEvidenceSchema)
    .min(1)
    .max(maxContractFindings)
    .optional(),
});
export interface SourceFailure extends SourceContractFindings {
  outcome: z.infer<typeof sourceFailureSchema>["outcome"];
  message: string;
  response_byte_limit?: number;
  http_status?: number;
  retry_failure?: SourceRetryFailure;
  acquisition_issue?: AcquisitionIssue;
}

export const dependencyFailureSchema = sourceFailureSchema.extend({
  dependency_id: z.string().regex(/^[A-Za-z0-9][A-Za-z0-9._:/%-]{0,511}$/u),
  impact: z.enum(["bundle", "claim"]),
  consecutive_failures: z.number().int().positive().optional(),
  last_success_at: z.iso.datetime({ offset: true }).optional(),
});
export type DependencyFailure = z.infer<typeof dependencyFailureSchema>;

export function hasReplayableDependencyFailures(
  failures: readonly DependencyFailure[] = [],
): boolean {
  return (
    failures.length > 0 &&
    failures.length <= maxDependencyFailures &&
    failures.every(({ outcome }) => outcome === "parse_failed")
  );
}

export function acquisitionDependencyFindings(failures: readonly DependencyFailure[]) {
  const paths = failures
    .filter(({ outcome }) => outcome === "parse_failed")
    .map(({ dependency_id }) => `/acquisition_dependencies/${sha256(dependency_id)}`);
  return paths.length === 0 ? undefined : contractExtensionEvidence(paths);
}

export function summarizeDependencyFailures(failures: readonly DependencyFailure[]): {
  dependency_failures?: DependencyFailure[];
  dependency_failures_omitted?: number;
} {
  if (failures.length === 0) return {};
  return {
    dependency_failures: [...failures]
      .sort(
        (left, right) =>
          Number(right.outcome === "parse_failed") - Number(left.outcome === "parse_failed") ||
          compareUtf8(left.dependency_id, right.dependency_id),
      )
      .slice(0, maxDependencyFailures),
    ...(failures.length <= maxDependencyFailures
      ? {}
      : { dependency_failures_omitted: failures.length - maxDependencyFailures }),
  };
}

export class SourceFetchError extends Error {
  readonly status: number | undefined;
  readonly issue: AcquisitionIssue | undefined;
  constructor(message: string, status?: number, issue?: AcquisitionIssue) {
    super(message);
    this.status = status;
    this.issue = issue;
  }
}

export class PaginationLimitError extends SourceFetchError {
  constructor(label: string, pages: number, items: number, limit: "page" | "item" = "page") {
    super(
      `${label} exceeded ${limit} limit after ${pages} pages and ${items} items`,
      undefined,
      "pagination_limit",
    );
  }
}

export class SourceRetryError extends SourceFetchError {
  readonly retryFailure: SourceRetryFailure;
  constructor(error: SourceFetchError, retryFailure: SourceRetryFailure) {
    super(error.message, error.status, error.issue);
    this.retryFailure = retryFailure;
  }
}

export class ResponseByteLimitError extends SourceFetchError {
  readonly limit: number;
  constructor(limit: number, subject = "Response", observedBytes?: number) {
    super(
      `${subject} exceeded byte limit (${observedBytes === undefined ? "" : `${observedBytes} > `}${limit} bytes)`,
    );
    this.limit = limit;
  }
}

export function assertBundleBytes(body: string, limit: number, label: string): void {
  const bytes = Buffer.byteLength(body);
  if (bytes > limit) throw new ResponseByteLimitError(limit, label, bytes);
}

/**
 * Privacy-preserving deterministic failure fingerprint computed BEFORE URL/ARN/credential redaction
 * and 1024-char truncation, so two different failing pages with identical redacted messages
 * (`Unexpected page: [source]`) remain distinguishable without leaking raw URLs or secrets.
 */
export function sourceErrorFingerprint(error: unknown): string {
  const raw = error instanceof Error ? `${error.name}:${error.message}` : String(error);
  return sha256(raw).slice(0, 16);
}

export function sourceErrorMessage(error: unknown): string {
  return error instanceof Error
    ? error.message
        .replace(/https?:\/\/\S+/g, "[source]")
        .replace(/\barn:aws(?:-[a-z0-9-]+)?:[^\s,;"']+/gi, "[resource]")
        .replace(/\b\d{12}\b/g, "[account]")
        .replace(/\b[\w.+-]+@[\w.-]+\.[a-z]{2,}\b/gi, "[identity]")
        .replace(/\b(?:Bearer|Basic)\s+\S+/gi, "[credential]")
        .replace(/\p{Cc}/gu, " ")
        .slice(0, 1024)
    : "Unknown collection failure";
}

export function sourceFailure(
  error: unknown,
  fallback: SourceFailure["outcome"] = "fetch_failed",
): SourceFailure {
  const evidence = contractEvidence(error);
  let cause = error;
  let status: number | undefined;
  let responseByteLimit: number | undefined;
  let retryFailure: SourceRetryFailure | undefined;
  let issue: AcquisitionIssue | undefined;
  for (let depth = 0; depth < 8 && cause instanceof Error; depth += 1) {
    if (cause instanceof ResponseByteLimitError) responseByteLimit = cause.limit;
    if (cause instanceof SourceRetryError) retryFailure = cause.retryFailure;
    if (cause instanceof SourceFetchError) {
      issue ??= cause.issue;
      status = cause.status;
      if (status !== undefined) break;
    }
    cause = cause.cause;
  }
  return {
    outcome:
      responseByteLimit !== undefined || issue !== undefined || status !== undefined
        ? "fetch_failed"
        : evidence === undefined
          ? fallback
          : "parse_failed",
    message: sourceErrorMessage(error),
    ...(responseByteLimit === undefined ? {} : { response_byte_limit: responseByteLimit }),
    ...(status === undefined ? {} : { http_status: status }),
    ...(retryFailure === undefined ? {} : { retry_failure: retryFailure }),
    ...(issue === undefined ? {} : { acquisition_issue: issue }),
    ...(evidence === undefined ? {} : { contract_findings: [evidence] }),
  };
}
