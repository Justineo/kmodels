import { spawnSync } from "node:child_process";
import { resolve } from "node:path";
import { fileURLToPath } from "node:url";
import { generatedDataTests } from "../../tests/generated-data-tests.ts";
import { isAutoPushAllowedPath, PROVIDER_OWNED_STEMS } from "./gate.ts";
import { runGit } from "./runtime.ts";

/** Screen the target on the pinned base before a candidate diff exists. */
export function baselineUnitTests(provider: string, files: readonly string[]): string[] {
  if (!Object.hasOwn(PROVIDER_OWNED_STEMS, provider)) return [];
  return files.filter(
    (file) =>
      file.endsWith(".test.ts") &&
      !generatedDataTests.includes(file) &&
      isAutoPushAllowedPath(file, provider),
  );
}

if (process.argv[1] !== undefined && resolve(process.argv[1]) === fileURLToPath(import.meta.url)) {
  const files = runGit(["ls-files", "-z", "--", "tests/*.test.ts"], process.cwd()).split("\0");
  const tests = baselineUnitTests(process.argv[2] ?? "", files);
  console.log(`Pre-generation baseline: ${tests.length ? tests.join(", ") : "full unit project"}`);
  const result = spawnSync(
    "vp",
    [
      "test",
      "--run",
      "--project",
      "unit",
      ...tests,
      "--reporter=minimal",
      ...(process.env.GITHUB_ACTIONS === "true" ? ["--reporter=github-actions"] : []),
      "--silent=passed-only",
    ],
    { stdio: "inherit" },
  );
  if (result.error) throw result.error;
  process.exitCode = result.status ?? 1;
}
