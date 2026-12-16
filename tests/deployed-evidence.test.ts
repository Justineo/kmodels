import { spawnSync } from "node:child_process";
import { mkdtemp, mkdir, writeFile, rm } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { afterEach, beforeEach, expect, it, vi } from "vite-plus/test";
import { deployedSnapshot } from "../scripts/self-heal/semantic-review.ts";
import { sha256 } from "../src/catalog/io.ts";

vi.unmock("node:child_process");
const script = join(import.meta.dirname, "../scripts/self-heal/deployed-evidence.sh");
const snapshot = { generatedAt: "2026-12-16T06:03:28.612Z", coreCatalogVersion: "a".repeat(64) };
const receipt = {
  run_id: "7",
  run_attempt: 2,
  revision: "abc",
  snapshot_sha256: sha256("pointer"),
  snapshot,
};
let root: string;
beforeEach(async () => {
  root = await mkdtemp(join(tmpdir(), "kmodels-baseline-"));
  await writeFile(
    join(root, "gh"),
    `#!/bin/sh
set -eu
case "$*" in
  "api "*"/workflows/void-deploy.yml/runs?branch=main&per_page="*)
    echo '{"workflow_runs":[{"id":8,"head_branch":"main","head_sha":"def"},{"id":7,"head_branch":"main","head_sha":"abc","conclusion":"failure"}]}' ;;
  "api "*"/runs/8/artifacts?"*) echo '{"artifacts":[]}' ;;
  "api "*"/runs/7/artifacts?"*) echo '{"artifacts":[{"name":"catalog-deployment-7-attempt-2","expired":false},{"name":"publication-audits-7-2","expired":false},{"name":"catalog-deployment-7-attempt-3","expired":true}]}' ;;
  "run download 7 -n catalog-deployment-7-attempt-2 -D "*) echo "$RECEIPT" > "$7/deployment.json" ;;
  "run download 7 -n publication-audits-7-2 -D "*) mkdir "$7/nvidia_inventory"; echo '{"status":"inconclusive"}' > "$7/nvidia_inventory/result.json" ;;
  "api "*"/contents/data/catalog-snapshot.json?ref=abc") printf pointer ;;
  *) exit 9 ;;
esac
`,
    { mode: 0o755 },
  );
});
afterEach(async () => rm(root, { recursive: true, force: true }));

function download(input: unknown) {
  return spawnSync("bash", [script, root], {
    encoding: "utf8",
    env: {
      PATH: root + ":" + process.env.PATH,
      GITHUB_REPOSITORY: "owner/repo",
      RECEIPT: JSON.stringify(input),
    },
  });
}
it("uses a successful deployment even when a later audit failed", async () => {
  const result = download(receipt);
  expect(result.status, result.stderr).toBe(0);
  expect(result.stdout.trim()).toBe("7");
  expect(await deployedSnapshot(root)).toEqual(snapshot);
});
it.each([
  { revision: "old" },
  { run_attempt: 1 },
  { run_id: "8" },
  { snapshot_sha256: "b".repeat(64) },
])("rejects mismatched deployment identity %j", (change) => {
  expect(download({ ...receipt, ...change }).status).not.toBe(0);
});
it("only accepts a verified inventory for a legacy receipt", async () => {
  await writeFile(join(root, "deployment.json"), "{}");
  const dir = join(root, "vercel_inventory");
  await mkdir(dir);
  const meta = {
    kind: "vercel_inventory",
    observed_at: snapshot.generatedAt,
    snapshot,
    source: "https://ai-gateway.vercel.sh/v1/models",
    hashes: { guide: sha256("g"), models: sha256("m"), provider: sha256("p") },
  };
  const save = (status: string) =>
    writeFile(join(dir, "result.json"), JSON.stringify({ ...meta, status }));
  await save("inconclusive");
  await expect(deployedSnapshot(root)).rejects.toThrow(/No verified baseline/);
  await save("verified");
  expect(await deployedSnapshot(root)).toEqual(snapshot);
});
