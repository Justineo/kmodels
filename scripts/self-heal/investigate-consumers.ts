import { mkdir, readFile, writeFile, copyFile } from "node:fs/promises";
import { spawnSync } from "node:child_process";
import { gzipSync } from "node:zlib";
import { userInfo } from "node:os";
import { join } from "node:path";
import { z } from "zod";
import { sha256 } from "../../src/catalog/io.ts";
import { receiptBody, readRepairReceipt } from "../../src/catalog/repair-receipt.ts";
import { providerReplayId } from "../../src/catalog/transport/provider-replay.ts";
import { capture, verify } from "../audit-publication.ts";
import { activeRules } from "../semantic-contract.ts";
import { auditKind, cases, reproducedAudit, type AuditKind } from "../publication-audits.ts";
import { captureProviderInputs } from "../review-provider-discovery.ts";
import { assembleProviderEvidence } from "../replay-catalog-evidence.ts";
import { incidentLedger, publicationEvent } from "./incidents.ts";

export function pendingConsumerAudits(ledger: z.infer<typeof incidentLedger>, provider?: string) {
  return auditKind.options.filter(
    (kind) =>
      (!provider || cases[kind].provider === provider) &&
      (Object.values(ledger.incidents).some(
        (item) => item.audit === kind && item.state !== "verified",
      ) ||
        Object.values(ledger.reviews ?? {}).some(
          (r) =>
            r.audit === kind &&
            r.findings.some((f) => f.decision === "confirmed") &&
            r.at > (ledger.audits[kind]?.at ?? ""),
        )),
  );
}

function offline(mode: string, dir: string, kind: AuditKind, rules: string[] = []) {
  const child = [process.execPath, import.meta.filename, mode, dir, kind, JSON.stringify(rules)];
  const p =
    process.platform === "darwin"
      ? spawnSync("sandbox-exec", ["-p", "(version 1)(allow default)(deny network*)", ...child], {
          stdio: "inherit",
        })
      : spawnSync(
          "sudo",
          ["unshare", "--net", "--", "sudo", "-u", userInfo().username, "--", ...child],
          { stdio: "inherit" },
        );
  if (p.error || p.status !== 0) throw p.error ?? Error("Offline consumer investigation failed");
}

async function investigate(history: string, root: string, evidence: string, output: string) {
  const ledger = incidentLedger.parse(JSON.parse(await readFile(history, "utf8")));
  const reproduced: z.infer<typeof reproducedAudit>[] = [];
  const events = [];
  const outcomes = [];
  for (const kind of pendingConsumerAudits(ledger, process.env.PROVIDER_FILTER)) {
    const dir = join(root, kind);
    try {
      await capture(dir, kind);
      const rules = activeRules(ledger.reviews, kind);
      offline("verify", dir, kind, rules);
      const result: unknown = JSON.parse(await readFile(join(dir, "result.json"), "utf8"));
      const event = publicationEvent(result, process.env.GITHUB_RUN_ID);
      events.push(event);
      if (event.status !== "mismatch") {
        outcomes.push({ kind, status: event.status });
        continue;
      }
      const guide = await readFile(join(dir, "guide"), "utf8");
      if (
        z.object({ hashes: z.object({ guide: z.string() }) }).parse(result).hashes.guide !==
        sha256(guide)
      )
        throw Error("Official guide differs from the live audit");
      const { provider } = cases[kind];
      const { body, manifest } = await captureProviderInputs(provider, { kind, guide, rules });
      const source_hash = sha256(body),
        id = providerReplayId(provider);
      const receipt = gzipSync(
        JSON.stringify({
          scope: "provider",
          source_id: id,
          source_url: manifest.provider.homepage,
          source_hash,
          observed_at: new Date().toISOString(),
          ...receiptBody(body),
        }),
      );
      await writeFile(join(dir, "producer.json.gz"), receipt, { flag: "wx" });
      offline("replay", dir, kind);
      const proof = reproducedAudit.parse(
        JSON.parse(await readFile(join(dir, "replay.json"), "utf8")),
      );
      if (
        proof.source_hash !== source_hash ||
        proof.kind !== kind ||
        JSON.stringify(proof.failed) !== JSON.stringify(event.failed_paths?.toSorted())
      )
        throw Error("Published discrepancy not reproduced on fresh provider inputs");
      await mkdir(evidence, { recursive: true });
      await copyFile(
        join(dir, "producer.json.gz"),
        join(evidence, id + "-" + source_hash + ".json.gz"),
      );
      reproduced.push(proof);
      outcomes.push({ kind, status: "reproduced", paths: proof.failed });
    } catch (error) {
      outcomes.push({
        kind,
        status: "deferred",
        reason: error instanceof Error ? error.message : "Investigation failed",
      });
    }
  }
  await writeFile(output, JSON.stringify({ reproduced, events, outcomes }));
}

if (process.argv[1] === import.meta.filename) {
  const [mode, dir, raw, ev, out] = process.argv.slice(2);
  if (mode === "investigate" && dir && raw && ev && out) await investigate(dir, raw, ev, out);
  else if (dir && raw) {
    const kind = auditKind.parse(raw);
    if (mode === "verify")
      await writeFile(
        join(dir, "result.json"),
        JSON.stringify(await verify(dir, kind, z.array(z.string()).parse(JSON.parse(ev ?? "[]")))),
      );
    else if (mode === "replay") {
      const { value } = await readRepairReceipt(join(dir, "producer.json.gz"));
      const { report } = await assembleProviderEvidence(
        providerReplayId(cases[kind].provider),
        value,
      );
      await writeFile(
        join(dir, "replay.json"),
        JSON.stringify({ ...report.assembly.consumer, source_hash: report.source_hash }),
      );
    } else throw Error("Unknown consumer investigation operation");
  } else throw Error("Missing consumer investigation arguments");
}
