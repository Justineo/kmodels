import { mkdtemp, readFile, rm, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { expect, it, vi } from "vite-plus/test";
import { applyEvent, incidentLedger } from "../scripts/self-heal/incidents.ts";
import { buildModelCatalog } from "../scripts/self-heal/adapters/codex.ts";
import { classifyChangedPaths } from "../scripts/self-heal/gate.ts";
import { archiveProbe } from "../scripts/supervisor-probe.ts";
import { checkEdit, reservation, settlement, verifyRecovery } from "../scripts/supervisor.ts";
import { sha256 } from "../src/catalog/io.ts";

const before = { queue: { value: "45" }, archive: { error: "Unbound first-party evidence" } };
const repaired = { ...before, archive: { value: ["45", 11, 4] } };
const base = "b".repeat(40);
const now = Date.parse("2026-12-12T00:00:00Z");
const fresh = () =>
  incidentLedger.parse({
    budget: { version: 1, entries: [] },
    incidents: {},
    attempts: {},
  });

it("only funds a failed stage once per window, sharing the provider allowance across two sessions", () => {
  const ledger = fresh();
  expect(reservation(ledger, repaired, base, "6", 1, now)).toBeUndefined();
  const plan = reservation(ledger, before, base, "6", 1, now);
  if (!plan) throw Error("Missing reservation");
  applyEvent(ledger, plan.event);
  expect(ledger.budget?.entries[0]).toMatchObject({ usage_known: false, estimated_usd: 2 });
  const call = { input_tokens: 850, output_tokens: 50, estimated_usd: 0.14 };
  expect(() => settlement(plan.work, call, { ...call, estimated_usd: null }, true)).toThrow();
  expect(() => settlement(plan.work, call, { ...call, estimated_usd: 2 }, true)).toThrow();
  const settled = settlement(plan.work, call, call, true);
  applyEvent(ledger, settled);
  expect(ledger.budget?.entries).toMatchObject([
    { usage_known: true, estimated_usd: 0.28, input_tokens: 1700, outcome: "auto_push" },
  ]);
  expect(() => reservation(ledger, before, base, "7", 1, now + 60000)).toThrow(/cooldown/);
  expect(ledger.attempts).toEqual({});
  expect(buildModelCatalog("gpt-6.3-astra")).toMatchObject({
    models: [
      { slug: "gpt-6.3-astra", default_reasoning_level: "high", display_name: "GPT-6.3 Astra" },
    ],
  });
});

it("fails closed on unavailable or disabled budgets", () => {
  expect(() => reservation({ incidents: {}, attempts: {} }, before, base, "6", 1, now)).toThrow(
    /budget/,
  );
  vi.stubEnv("SELF_HEAL_MAX_RUN_USD", "0");
  try {
    expect(() => reservation(fresh(), before, base, "6", 1, now)).toThrow(/deferred/);
  } finally {
    vi.unstubAllEnvs();
  }
});

it("requires the same failure, positive recovery and unchanged passing controls", () => {
  expect(() => verifyRecovery("archive", before, before, repaired)).not.toThrow();
  expect(() => verifyRecovery("archive", before, repaired, repaired)).toThrow(/reproduces/);
  for (const after of [
    before,
    { queue: before.queue },
    { ...before, archive: { value: "retired" } },
    { ...repaired, queue: { value: null } },
  ])
    expect(() => verifyRecovery("archive", before, before, after)).toThrow();
});

it("keeps publisher, imports, sibling logic and the independent supervisor outside the writer", () => {
  const path = "scripts/self-heal/semantic-review.ts";
  const original = "function evidence(x: string) { return x; }\nfunction ask() { return 1; }";
  const body = original.replace("return x", "return x.trim()");
  expect(() => checkEdit("archive", path, original, body)).not.toThrow();
  expect(() => checkEdit("queue", path, original, body)).toThrow();
  for (const changed of [
    'import "x";' + body,
    body.replace("return 1", "return 0"),
    body.replace("x: string", "x: number"),
    body + "\nrun()",
  ])
    expect(() => checkEdit("archive", path, original, changed)).toThrow();
  for (const other of [
    "scripts/self-heal/publish.ts",
    "scripts/self-heal/gate.ts",
    "scripts/supervisor.ts",
    "scripts/supervisor-probe.ts",
    ".github/workflows/supervisor.yml",
  ])
    expect(() => checkEdit("archive", other, original, body)).toThrow();
  expect(classifyChangedPaths([path], "meta").mode).toBe("rejected");
});

it("rejects a changed archive before running a repairable probe", async () => {
  const root = await mkdtemp(join(tmpdir(), "supervisor-"));
  try {
    const reservation = {
      kind: "semantic_review",
      run: "45",
      audit: "catalog_meta",
      at: new Date(now).toISOString(),
      evidence_run: "1",
      sample: sha256("sample"),
      evidence: sha256("capture"),
      reserved_usd: 0.1,
      state: "completed",
      findings: [],
    };
    const ledger = { ...fresh(), reviews: { "45": reservation } };
    await writeFile(
      join(root, "packet.json"),
      JSON.stringify({ reservation, model: "model", ids: ["sample"], input: "changed" }),
    );
    await expect(archiveProbe(root, ledger)).rejects.toThrow(/Unbound review sample/);
  } finally {
    await rm(root, { force: true, recursive: true });
  }
});

it("separates both metered sessions from publishing and requires independent replay", async () => {
  const flow = await readFile(".github/workflows/supervisor.yml", "utf8");
  const paid = flow.slice(flow.indexOf("  author:"), flow.indexOf("  verify:"));
  expect(paid.match(/secrets.SELF_HEAL_API_KEY/g)).toHaveLength(2);
  expect(paid).not.toContain("contents: write");
  expect(paid).toContain("persist-credentials: false");
  const publish = flow.slice(flow.indexOf("  publish:"));
  expect(publish).toContain("needs.verify.result == 'success'");
  expect(publish).not.toContain("secrets.");
  expect(publish).not.toContain("supervisor-probe.ts");
  expect(publish.indexOf("incident-journal.sh update")).toBeLessThan(
    publish.indexOf("gh workflow run"),
  );
});
