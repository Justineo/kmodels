import { spawnSync } from "node:child_process";
import { mkdirSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join, resolve } from "node:path";
import { afterEach, beforeEach, expect, it, vi } from "vite-plus/test";

// Only the shell wrapper runs. The fixture's vp records calls and writes the pinned CLI's log shape.
vi.unmock("node:child_process");
const script = resolve(import.meta.dirname, "../scripts/deploy-void.sh");
const connect = "exec void connect https://void.invalid --no-login";
const staleReason = "oidc sha is not the current branch head";
const oidcError = (status: number, error: string) =>
  `github-oidc: OIDC token exchange failed (${status}): ${JSON.stringify({ error })}. Confirm the repository is connected to project "example" with the github_actions executor.`;
const terminalError = (message: string) =>
  JSON.stringify({
    ts: 1_800_000_000_010,
    elapsedMs: 10,
    lvl: "error",
    msg: "deploy_end",
    ok: false,
    err: { name: "Error", message },
  });
const stale = terminalError(oidcError(409, staleReason));
const success = JSON.stringify({ lvl: "info", msg: "deploy_end", ok: true });
let root: string;
const path = (...parts: string[]) => join(root, ...parts);

beforeEach(() => {
  root = mkdtempSync(join(tmpdir(), "kmodels-void-deploy-"));
  mkdirSync(path("bin"));
  mkdirSync(path(".void", "logs"), { recursive: true });
  writeFileSync(path("output"), "");
  writeFileSync(
    path("bin/vp"),
    `#!/bin/sh
set -eu
printf '%s\\n' "$*" >> "$RUNNER_TEMP/calls"
case "$*" in
  "${connect}") exit "$CONNECT_STATUS" ;;
  "run deploy")
    if test -f "$RUNNER_TEMP/next-log"; then
      mkdir -p "$HOME/.void/logs"
      cp "$RUNNER_TEMP/next-log" "$HOME/.void/logs/deploy-2026-11-29T13-14-24-737Z-1234-012abc.jsonl"
    fi
    exit "$DEPLOY_STATUS" ;;
  *) exit 80 ;;
esac
`,
    { mode: 0o755 },
  );
});
afterEach(() => rmSync(root, { recursive: true, force: true }));

function deploy(log?: string, deployStatus = 1, connectStatus = 0) {
  if (log !== undefined) {
    const start = JSON.stringify({
      ts: 1_800_000_000_000,
      elapsedMs: 0,
      lvl: "info",
      msg: "deploy_start",
    });
    writeFileSync(path("next-log"), `${start}\n${log}\n`);
  }
  const result = spawnSync("bash", [script], {
    cwd: root,
    env: {
      HOME: root,
      PATH: `${path("bin")}:${process.env.PATH}`,
      RUNNER_TEMP: root,
      GITHUB_OUTPUT: path("output"),
      VOID_API_URL: "https://void.invalid",
      VOID_PROJECT: "example",
      DEPLOY_STATUS: String(deployStatus),
      CONNECT_STATUS: String(connectStatus),
    },
    encoding: "utf8",
  });
  if (result.error) throw result.error;
  expect(readFileSync(path("calls"), "utf8").trim().split("\n")).toEqual(
    connectStatus === 0 ? [connect, "run deploy"] : [connect],
  );
  return {
    status: result.status,
    stale: readFileSync(path("output"), "utf8").split("\n").includes("stale=true"),
  };
}

it("accepts a successful deployment and does not request recovery", () => {
  expect(deploy(success, 0)).toEqual({ status: 0, stale: false });
});

it("fails a stale OIDC deployment and signals bounded recovery", () => {
  const result = deploy(stale);
  expect(result.status).not.toBe(0);
  expect(result.stale).toBe(true);
});

it.each([
  ["another OIDC conflict", terminalError(oidcError(409, "project is archived"))],
  ["another HTTP status", terminalError(oidcError(403, staleReason))],
  ["a build failure", terminalError("could not build static site")],
  [
    "a stale record followed by another terminal error",
    `${stale}\n${terminalError("deploy interrupted")}`,
  ],
  ["a malformed log", "{truncated"],
  ["a missing log", undefined],
])("leaves %s visible without requesting recovery", (_, log) => {
  const result = deploy(log);
  expect(result.status).not.toBe(0);
  expect(result.stale).toBe(false);
});

it("ignores a previous invocation's stale OIDC error", () => {
  writeFileSync(path(".void/logs/deploy-2026-11-28T00-00-00-000Z-1234-000000.jsonl"), stale + "\n");
  const result = deploy();
  expect(result.status).not.toBe(0);
  expect(result.stale).toBe(false);
});

it("stops at connection failure", () => {
  const result = deploy(stale, 1, 1);
  expect(result.status).not.toBe(0);
  expect(result.stale).toBe(false);
});
