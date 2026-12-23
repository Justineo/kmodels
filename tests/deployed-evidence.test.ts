import { spawnSync } from "node:child_process";
import { mkdtemp, mkdir, writeFile, rm } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { afterEach, beforeEach, expect, it, vi } from "vite-plus/test";
import { deployedSnapshot } from "../scripts/self-heal/semantic-review.ts";
import { sha256 } from "../src/catalog/io.ts";
import { catalogCase, catalogKinds } from "../scripts/review-registry.ts";
import { discoverWitnesses, pairedCatalog } from "../scripts/independent-evidence.ts";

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
  const pointer = join(root, "catalog-snapshot.json");
  expect(await deployedSnapshot(root, pointer)).toEqual(snapshot);
  await writeFile(pointer, "newer checkout");
  await expect(deployedSnapshot(root, pointer)).rejects.toThrow(/pointer/);
});

it("attests missing IDs beside healthy rows offline and retains unsupported evidence for review", async () => {
  const kind = "catalog_together",
    spec = catalogCase(kind);
  const id = "org/Voice-v2:live";
  const guide = [
    "# Hosted models",
    "| Model ID | Input |",
    "|---|---|",
    "| healthy | Text |",
    "| " + id + " | Audio |",
    "| pending | Text |",
    "",
    "[" + id + "](/models/voice.md)",
  ].join("\n");
  const consulted: string[] = [];
  const witnesses = await discoverWitnesses(kind, guide, async (source) => {
    consulted.push(source.url);
    if (source.url.endsWith("/voice.md"))
      return JSON.stringify({ data: [{ object: "model", id }] });
    return "";
  });
  expect(consulted.length).toBeLessThanOrEqual(4);
  expect(witnesses).toHaveLength(1);
  const dir = join(root, kind);
  const data = join(root, "data");
  await mkdir(dir);
  await mkdir(data);
  const meta = {
    generated_at: snapshot.generatedAt,
    catalog_version: snapshot.coreCatalogVersion,
    provider_id: spec.provider,
  };
  const rows = ["healthy", "vercel/" + id].map((model_id) => ({
    model_id,
    variants: [{ id_kind: "api_id", status: "active" }],
  }));
  const models = JSON.stringify({ ...meta, models: rows });
  const provider = JSON.stringify({ ...meta, provider: { coverage: { status: "fresh" } } });
  const hashes = { guide: sha256(guide), models: sha256(models), provider: sha256(provider) };
  const capture = { kind, observed_at: snapshot.generatedAt, hashes };
  const summary = {
    ...meta,
    providers: [
      {
        provider_id: spec.provider,
        publication: "accepted",
        pricing_publication: "accepted",
        attempt: {
          outcome: "accepted",
          sources: [{ source_id: spec.source, outcome: "unchanged" }],
        },
      },
    ],
  };
  const raw = JSON.stringify(witnesses);
  const coverage = catalogKinds.map((k) => ({
    kind: k,
    status: k === kind ? "sampled" : "unavailable",
  }));
  await Promise.all([
    writeFile(join(root, "deployment.json"), JSON.stringify(receipt)),
    writeFile(join(data, "catalog-snapshot.json"), "pointer"),
    writeFile(join(data, "refresh-summary.json"), JSON.stringify(summary)),
    writeFile(join(root, "history.json"), JSON.stringify({ incidents: {}, attempts: {} })),
    writeFile(join(root, "coverage.json"), JSON.stringify(coverage)),
    writeFile(join(root, "discovery.json"), JSON.stringify(kind)),
    writeFile(join(dir, "capture.json"), JSON.stringify(capture)),
    writeFile(
      join(dir, "result.json"),
      JSON.stringify({
        ...capture,
        status: "verified",
        source: spec.guide,
        snapshot,
        hashes: { ...hashes, witnesses: sha256(raw) },
      }),
    ),
    writeFile(join(dir, "guide"), guide),
    writeFile(join(dir, "models"), models),
    writeFile(join(dir, "provider"), provider),
    writeFile(join(dir, "witnesses"), raw),
  ]);
  const run = (mode: string) =>
    spawnSync(
      process.execPath,
      [
        join(import.meta.dirname, "../scripts/self-heal/semantic-review.ts"),
        mode,
        root,
        root,
        "history.json",
      ],
      {
        cwd: root,
        encoding: "utf8",
        env: { GITHUB_RUN_ID: "8", EVIDENCE_RUN: "7" },
      },
    );
  for (const mode of ["attest", "attest-one"]) {
    const result = run(mode);
    expect(result.status, result.stderr).toBe(0);
    expect(JSON.parse(result.stdout)).toContainEqual(
      expect.objectContaining({
        kind,
        sampleable: 3,
        identity_gaps: [
          { id, status: "corroborated" },
          { id: "pending", status: "needs_evidence" },
        ],
        corroboration: expect.objectContaining({
          checks: [expect.objectContaining({ id, ok: false, rule: pairedCatalog })],
        }),
        event: expect.objectContaining({
          audit: kind,
          bindings: [pairedCatalog],
          evidence_run: "7",
        }),
      }),
    );
  }
  await writeFile(
    join(root, "deployment.json"),
    JSON.stringify({
      ...receipt,
      snapshot: { ...snapshot, generatedAt: "2026-12-16T07:03:28.612Z" },
    }),
  );
  expect(run("attest-one").stderr).toContain("Survey deployment changed");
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
