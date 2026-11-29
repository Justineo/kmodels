import { spawnSync } from "node:child_process";
import {
  closeSync,
  constants,
  existsSync,
  fstatSync,
  ftruncateSync,
  lstatSync,
  openSync,
  readFileSync,
  realpathSync,
  writeSync,
} from "node:fs";
import { cp, mkdir, readdir, writeFile } from "node:fs/promises";
import { createRequire } from "node:module";
import { dirname, join, relative } from "node:path";
import { buildCodexSandboxArgs } from "./adapters/codex.ts";
import { candidateFiles, isAutoPushAllowedPath } from "./gate.ts";
import { SELF_HEAL_MAX_BUFFER } from "./runtime.ts";

function singleFile(path: string) {
  const stat = lstatSync(path, { throwIfNoEntry: false, bigint: true });
  return stat?.isFile() && stat.nlink === 1n && realpathSync(path) === path ? stat : undefined;
}

function replaceBytes(fd: number, bytes: Buffer): void {
  let offset = 0;
  while (offset < bytes.length) {
    const written = writeSync(fd, bytes, offset, bytes.length - offset, offset);
    if (written === 0) throw new Error("Incomplete formatter write");
    offset += written;
  }
  ftruncateSync(fd, bytes.length);
}

function formatFile(
  root: string,
  file: string,
  provider: string,
  format: (file: string, input: Buffer) => Buffer,
): void {
  const path = join(root, file);
  if (relative(root, path) !== file || !/\.(?:ts|md|json|html)$/.test(file)) return;
  const original = singleFile(path);
  if (!original || !isAutoPushAllowedPath(file, provider, { repoRoot: root })) return;
  const fd = openSync(path, constants.O_RDWR | constants.O_NOFOLLOW | constants.O_NONBLOCK);
  try {
    const opened = fstatSync(fd, { bigint: true });
    if (opened.dev !== original.dev || opened.ino !== original.ino || opened.nlink !== 1n) return;
    if (opened.size > SELF_HEAL_MAX_BUFFER) throw new Error("Formatter input exceeds size limit");
    const input = readFileSync(fd);
    const output = format(file, input);
    if (output.equals(input)) return;
    const current = singleFile(path);
    if (
      current?.ino !== opened.ino ||
      current.dev !== opened.dev ||
      current.ctimeNs !== opened.ctimeNs
    )
      throw new Error("Candidate file changed during formatting");
    try {
      replaceBytes(fd, output);
    } catch (error) {
      replaceBytes(fd, input);
      throw error;
    }
  } finally {
    closeSync(fd);
  }
}

function baselineFormatterConfig(root: string, codexBin: string, env: NodeJS.ProcessEnv): string {
  const config = join(root, "vite.config.ts");
  if (!existsSync(config)) return "{}";
  // Vite bundles the clean config under node_modules/.vite-temp, inside the workspace.
  const result = spawnSync(
    codexBin,
    [
      "sandbox",
      "-P",
      ":workspace",
      "-C",
      root,
      "--",
      process.execPath,
      "--input-type=module",
      "-e",
      `import { writeFileSync } from "node:fs";
       const { resolveConfigFromFile } = await import(process.argv[1]);
       writeFileSync(1, JSON.stringify((await resolveConfigFromFile(process.argv[2])).fmt ?? {}));`,
      import.meta.resolve("vite-plus"),
      config,
    ],
    { cwd: root, env, encoding: "utf8", timeout: 120_000, killSignal: "SIGKILL" },
  );
  if (result.error || result.status !== 0) {
    const detail =
      result.error?.message ??
      (result.stderr?.trim().slice(0, 500) || `exit ${result.signal ?? result.status}`);
    throw new Error(`Candidate formatter config preflight failed: ${detail}`);
  }
  if (!result.stdout.trim())
    throw new Error("Candidate formatter config preflight failed: empty output");
  const fmt: unknown = JSON.parse(result.stdout);
  if (fmt === null || typeof fmt !== "object" || Array.isArray(fmt))
    throw new Error("Candidate formatter config preflight failed: expected an object");
  return result.stdout;
}

/** Freeze the Vite+ formatter before the agent can write to the repository or its dependencies. */
export async function prepareCandidateFormatter(
  cwd: string,
  workDir: string,
  codexBin: string,
  env: NodeJS.ProcessEnv,
): Promise<(provider: string, base: string) => void> {
  const root = realpathSync(cwd);
  const directory = join(workDir, "formatter");
  await mkdir(directory, { mode: 0o700 });
  const config = join(directory, "oxfmt.json");
  await writeFile(config, baselineFormatterConfig(root, codexBin, env));

  const require = createRequire(import.meta.resolve("vite-plus/bin"));
  // pnpm links the platform binding and worker pool next to the pinned oxfmt package.
  const packages = dirname(dirname(require.resolve("oxfmt/package.json")));
  const bindings = await readdir(join(packages, "@oxfmt"));
  const pinned = ["oxfmt", "tinypool", ...bindings.map((name) => `@oxfmt/${name}`)];
  const modules = join(directory, "node_modules");
  await Promise.all(
    pinned.map((name) =>
      cp(join(packages, name), join(modules, name), {
        recursive: true,
        dereference: true,
      }),
    ),
  );

  function format(file: string, input: Buffer): Buffer {
    const args = buildCodexSandboxArgs({
      cwd: directory,
      command: [
        process.execPath,
        join(modules, "oxfmt/bin/oxfmt"),
        "-c",
        config,
        "--stdin-filepath",
        file,
      ],
    });
    const result = spawnSync(codexBin, args, {
      cwd: directory,
      env,
      input,
      maxBuffer: SELF_HEAL_MAX_BUFFER,
      timeout: 120_000,
      killSignal: "SIGKILL",
    });
    if (result.error) throw result.error;
    if (result.status !== 0)
      throw new Error(
        result.stderr?.toString().trim().slice(-500) ||
          `formatter exit ${result.signal ?? result.status}`,
      );
    return result.stdout;
  }

  try {
    const output = format("probe.html", Buffer.from("<div   >probe</div>"));
    if (!output.equals(Buffer.from("<div>probe</div>\n")))
      throw new Error("Unexpected HTML output");
  } catch (error) {
    throw new Error(
      `Candidate formatter preflight failed: ${error instanceof Error ? error.message : String(error)}`,
    );
  }

  return (provider, base) => {
    for (const file of candidateFiles(root, base).changed_files) {
      try {
        formatFile(root, file, provider, format);
      } catch (error) {
        // Independent replay and clean verification still inspect the candidate.
        console.warn(
          `Candidate formatter failed for ${file}: ${error instanceof Error ? error.message : String(error)}`,
        );
      }
    }
  };
}
