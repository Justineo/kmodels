import { execFileSync, spawnSync } from "node:child_process";
import { existsSync, mkdirSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join, resolve } from "node:path";
import { afterEach, beforeEach, expect, it, vi } from "vite-plus/test";

// The publisher and its Git pushes run against a disposable file://-only remote.
vi.unmock("node:child_process");
const publisher = resolve(import.meta.dirname, "../scripts/publish-catalog-refresh.sh");
const pointer = "data/catalog-snapshot.json";
const now = 1_800_000_000;
const gitEnv = {
  PATH: process.env.PATH,
  GIT_ALLOW_PROTOCOL: "file",
  GIT_CONFIG_GLOBAL: "/dev/null",
  GIT_CONFIG_NOSYSTEM: "1",
};
let root: string;
const path = (...parts: string[]) => join(root, ...parts);
function git(cwd: string, ...args: string[]) {
  return execFileSync(
    "git",
    ["-c", "user.name=Test", "-c", "user.email=test@example.com", ...args],
    { cwd, env: gitEnv, encoding: "utf8" },
  ).trim();
}
function snapshot(minutesAgo: number, hash: string) {
  return JSON.stringify({
    version: 1,
    captured_at: now - minutesAgo * 60,
    sha256: hash.repeat(64),
    bytes: 1,
  });
}
beforeEach(() => {
  root = mkdtempSync(join(tmpdir(), "kmodels-refresh-recovery-"));
  git(root, "init", "--quiet", "--bare", "-b", "main", "remote");
  git(root, "init", "--quiet", "-b", "main", "checkout");
  mkdirSync(path("checkout", "data"));
  writeFileSync(path("checkout", pointer), snapshot(120, "a"));
  git(path("checkout"), "add", ".");
  git(path("checkout"), "commit", "--quiet", "-m", "accepted snapshot");
  git(path("checkout"), "remote", "add", "origin", path("remote"));
  git(path("checkout"), "push", "--quiet", "origin", "main");
  git(root, "clone", "--quiet", path("remote"), "writer");

  mkdirSync(path("catalog-candidate"));
  writeFileSync(path("catalog-candidate/catalog-snapshot.json"), snapshot(0, "c"));
  mkdirSync(path("bin"));
  writeFileSync(path("bin/date"), `#!/bin/sh\necho ${now}\n`, { mode: 0o755 });
  writeFileSync(
    path("bin/vp"),
    `#!/bin/sh
set -eu
test "$1 $2 $3" = "node scripts/catalog-snapshot.ts publish-staged"
mkdir -p "$5"
cp "$4/catalog-snapshot.json" "$5/catalog-snapshot.json"
if test -f "$RUNNER_TEMP/race"; then git -C "$RUNNER_TEMP/writer" push --quiet origin main; fi
`,
    { mode: 0o755 },
  );
  writeFileSync(path("bin/gh"), '#!/bin/sh\nprintf "%s\\n" "$*" >> "$RUNNER_TEMP/dispatches"\n', {
    mode: 0o755,
  });
});
afterEach(() => rmSync(root, { recursive: true, force: true }));

// Advance main either before the publisher fetches or between that fetch and its push.
function advance(age: number | undefined, duringPublish = false) {
  writeFileSync(path("writer/change"), "parallel main change");
  if (age !== undefined) writeFileSync(path("writer", pointer), snapshot(age, "b"));
  git(path("writer"), "add", ".");
  git(path("writer"), "commit", "--quiet", "-m", "advance main");
  if (duringPublish) writeFileSync(path("race"), "");
  else git(path("writer"), "push", "--quiet", "origin", "main");
  return git(path("writer"), "rev-parse", "HEAD");
}
function publish(event: string) {
  const result = spawnSync("bash", [publisher], {
    cwd: path("checkout"),
    encoding: "utf8",
    env: {
      ...gitEnv,
      PATH: `${path("bin")}:${gitEnv.PATH}`,
      RUNNER_TEMP: root,
      GITHUB_EVENT_NAME: event,
      GITHUB_SERVER_URL: "https://example.invalid",
      GITHUB_REPOSITORY: "test/catalog",
      GITHUB_RUN_ID: "1",
      GITHUB_RUN_ATTEMPT: "1",
      GITHUB_STEP_SUMMARY: path("summary"),
      GITHUB_OUTPUT: path("output"),
      GH_TOKEN: "offline",
    },
  });
  if (result.error) throw result.error;
  const read = (name: string) => (existsSync(path(name)) ? readFileSync(path(name), "utf8") : "");
  return {
    status: result.status,
    detail: result.stdout + result.stderr + read("summary"),
    changed: read("output").split("\n").includes("changed=true"),
    calls: read("dispatches").trim().split("\n").filter(Boolean),
    staged: existsSync(path("catalog-snapshot/catalog-snapshot.json")),
  };
}

it("pushes the validated pointer when the collection base is still current", () => {
  const result = publish("schedule");
  expect(result.status, result.detail).toBe(0);
  expect(result).toMatchObject({ changed: true, staged: true, calls: [] });
  expect(git(path("remote"), "show", `main:${pointer}`)).toBe(
    readFileSync(path("catalog-candidate/catalog-snapshot.json"), "utf8"),
  );
});

it.each([
  { event: "schedule", age: 89, status: 0 },
  { event: "workflow_dispatch", age: 120, status: 0 },
  { event: "repository_dispatch", age: undefined, status: 1 },
  { event: "repository_dispatch", age: 120, status: 0 },
])("handles stale $event with remote pointer age $age", ({ event, age, status }) => {
  const head = advance(age);
  const result = publish(event);
  expect(result.status, result.detail).toBe(status);
  expect(result).toMatchObject({ changed: false, staged: false, calls: [] });
  if (status !== 0) expect(result.detail).toContain("::error::");
  expect(git(path("remote"), "rev-parse", "main")).toBe(head);
});

it.each([false, true])(
  "dispatches once and publishes the recovery on current main (race during publish: %s)",
  (late) => {
    const head = advance(90, late);
    const result = publish("schedule");
    expect(result.status, result.detail).toBe(0);
    expect(result).toMatchObject({ changed: false, staged: late });
    const blob = git(path("remote"), "rev-parse", `main:${pointer}`);
    expect(result.calls).toHaveLength(1);
    expect(result.calls[0]?.split(" ")).toEqual(
      expect.arrayContaining([
        "api",
        "POST",
        "repos/test/catalog/dispatches",
        "event_type=recover_catalog_refresh",
        `client_payload[pointer]=${blob}`,
      ]),
    );
    expect(git(path("remote"), "rev-parse", "main")).toBe(head);

    git(path("checkout"), "fetch", "--quiet", "origin", "main");
    git(path("checkout"), "switch", "--quiet", "--detach", "FETCH_HEAD");
    if (late) rmSync(path("race"));
    const candidate = snapshot(0, "d");
    writeFileSync(path("catalog-candidate/catalog-snapshot.json"), candidate);
    const recovery = publish("repository_dispatch");
    expect(recovery.status, recovery.detail).toBe(0);
    expect(recovery).toMatchObject({ changed: true, staged: true, calls: result.calls });
    expect(git(path("remote"), "rev-parse", "main^")).toBe(head);
    expect(git(path("remote"), "show", `main:${pointer}`)).toBe(candidate);
  },
);

it("reports a failed recovery dispatch and leaves remote main untouched", () => {
  const head = advance(90);
  writeFileSync(path("bin/gh"), "#!/bin/sh\nexit 17\n");
  const result = publish("schedule");
  expect(result.status).toBe(17);
  expect(result).toMatchObject({ changed: false, staged: false });
  expect(git(path("remote"), "rev-parse", "main")).toBe(head);
});

it("recognizes the published commit when the push acknowledgement is lost", () => {
  writeFileSync(
    path("bin/git"),
    `#!/bin/sh
set -e
PATH=\${PATH#*:}
git "$@"
if test "$1" = push; then echo "push acknowledgement lost" >&2; exit 75; fi
`,
    { mode: 0o755 },
  );
  const result = publish("schedule");
  expect(result.detail).toContain("push acknowledgement lost");
  expect(result.status, result.detail).toBe(0);
  expect(result).toMatchObject({ changed: true, staged: true, calls: [] });
  expect(git(path("remote"), "rev-parse", "main")).toBe(git(path("checkout"), "rev-parse", "HEAD"));
  expect(git(path("remote"), "show", `main:${pointer}`)).toBe(
    readFileSync(path("catalog-candidate/catalog-snapshot.json"), "utf8"),
  );
});

it("reports a rejected push with an unchanged remote base", () => {
  const base = git(path("remote"), "rev-parse", "main");
  writeFileSync(path("remote/hooks/pre-receive"), "#!/bin/sh\nexit 1\n", { mode: 0o755 });
  const result = publish("schedule");
  expect(result.status).toBe(1);
  expect(result).toMatchObject({ changed: false, staged: true, calls: [] });
  expect(git(path("remote"), "rev-parse", "main")).toBe(base);
});
