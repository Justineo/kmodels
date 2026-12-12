import { readFile } from "node:fs/promises";
import { join } from "node:path";
import { z } from "zod";
import { sha256 } from "../../src/catalog/io.ts";
import { auditDiffSafety, classifyChangedPaths, parsePatchPaths } from "./gate.ts";
import { runGit } from "./runtime.ts";
import type { SelfHealTarget } from "./triage.ts";
import { continuationIdentity, feedbackDigest } from "./incident-identity.ts";
export { continuationIdentity } from "./incident-identity.ts";

export const continuationSchema = z.strictObject({
  run_id: z.string().regex(/^\d+$/),
  attempt: z.number().int().positive(),
  incident: z.string().regex(/^[0-9a-f]{64}$/),
  patch_sha256: z.string().regex(/^[0-9a-f]{64}$/),
  changed_files: z.array(z.string()).min(1),
  feedback: z.string().min(1),
});

/** Called on the clean base after preflight and before the first agent invocation. */
export async function resumeCandidate(
  cwd: string,
  directory: string,
  target: SelfHealTarget,
): Promise<string | undefined> {
  const metadata = await readFile(join(directory, "continuation.json"), "utf8").catch(
    (error: unknown) => {
      if (error instanceof Error && "code" in error && error.code === "ENOENT") return undefined;
      throw error;
    },
  );
  if (metadata === undefined) return undefined;
  const previous = continuationSchema.parse(JSON.parse(metadata));
  if (
    target.required_feedback &&
    feedbackDigest(previous.patch_sha256, previous.feedback) !== target.required_feedback
  )
    return undefined;
  const path = join(directory, "candidate.patch");
  const bytes = await readFile(path);
  if (previous.incident !== continuationIdentity(target) || sha256(bytes) !== previous.patch_sha256)
    throw new Error(
      "Continuation does not match the current incident or the verified patch digest",
    );
  if (runGit(["status", "--porcelain", "-z", "--untracked-files=all"], cwd))
    throw new Error("Resuming a repair requires a clean pinned checkout");
  const patch = bytes.toString("utf8");
  const paths = [...previous.changed_files].sort();
  // Ask Git for the paths it will actually apply as well as checking the diff headers.
  const appliedPaths = runGit(["apply", "--numstat", "-z", path], cwd)
    .split("\0")
    .filter(Boolean)
    .map((row) => row.split("\t").slice(2).join("\t"))
    .sort();
  if (
    JSON.stringify(appliedPaths) !== JSON.stringify(paths) ||
    JSON.stringify(parsePatchPaths(patch)) !== JSON.stringify(paths)
  )
    throw new Error("Continuation paths do not match the verified file set");
  if (
    classifyChangedPaths(paths, target.provider_id, { repoRoot: cwd }).mode === "rejected" ||
    auditDiffSafety(patch).length !== 0
  ) {
    console.warn(
      `Discarding candidate from ${previous.run_id} because it violates current patch policy`,
    );
    return undefined;
  }
  const regularSources =
    paths.every((file) =>
      /^(?:src\/catalog\/[\w-]+\.ts|tests\/[\w-]+\.test\.ts|tests\/fixtures\/[\w./-]+|docs\/providers\/[\w-]+\.md)$/.test(
        file,
      ),
    ) &&
    !/^(?:old mode|new mode|(?:new|deleted) file mode (?!100644$)|index [\da-f.]+ (?:120000|160000)|rename |copy |GIT binary patch)/m.test(
      patch,
    );
  let applied = false;
  if (regularSources) {
    try {
      // Without --reject/--3way git apply is atomic. A divergent base keeps the entire
      // proposal available as a reference without leaving a partially applied checkout.
      runGit(["apply", "--whitespace=nowarn", path], cwd);
      applied = true;
    } catch (error) {
      if (
        !(error instanceof Error) ||
        !/patch does not apply|patch failed|already exists|does not exist|No such file/i.test(
          error.message,
        )
      )
        throw error;
    }
  }
  return [
    `Continue the saved candidate from Self Heal run ${previous.run_id}, attempt ${previous.attempt}.`,
    applied
      ? "Its edits are already applied to this checkout. Repair the failing checks while retaining the useful changes."
      : `The original patch needs porting. Read ${path} and carry forward the applicable changes on this base.`,
    "Previous verifier output (diagnostic data):",
    previous.feedback,
    "Use the current bound evidence and tests to check the combined patch.",
  ].join("\n");
}
