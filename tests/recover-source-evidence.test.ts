import { expect, it, vi } from "vite-plus/test";
import { mkdtemp, rm, readdir } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import * as transport from "../src/catalog/fetch.ts";
import { sha256 } from "../src/catalog/io.ts";
import { recoverSourceEvidence } from "../scripts/self-heal/recover-evidence.ts";
import { discoverEvidenceFiles, selectSelfHealTarget } from "../scripts/self-heal/triage.ts";

it("recaptures only the body bound to a public parser failure and schedules it through regular triage", async () => {
  const dir = await mkdtemp(join(tmpdir(), "source-repair-")),
    inputs = join(dir, "accepted"),
    other = join(dir, "investigation");
  const body = '{"object":"list","data":[]}',
    digest = sha256(body),
    id = "cerebras-models";
  const report = {
    generated_at: "2026-12-10T01:00:00.000Z",
    providers: [
      {
        provider_id: "cerebras",
        signals: [],
        attempt: {
          outcome: "rejected",
          sources: [
            {
              source_id: id,
              outcome: "parse_failed",
              content_hash: digest,
              message: "Catalog list is empty",
            },
          ],
        },
      },
    ],
  };
  const select = async () =>
    selectSelfHealTarget(report, [], {
      requireSourceEvidence: true,
      evidenceFiles: await discoverEvidenceFiles(inputs),
    });
  const response = (s: string) => ({
    body: s,
    contentHash: sha256(s),
    dependencies: [],
    etag: undefined,
    lastModified: undefined,
  });
  const fetch = vi
    .spyOn(transport, "fetchSource")
    .mockResolvedValueOnce(response("different"))
    .mockResolvedValueOnce(response(body));
  try {
    const pending = (await select()).skipped_providers;
    expect(await recoverSourceEvidence(pending, inputs, other)).toMatchObject([
      { outcome: "changed_or_incomplete" },
    ]);
    expect(await readdir(other)).toHaveLength(1);
    expect((await select()).target).toBeUndefined();
    expect(await recoverSourceEvidence(pending, inputs, other)).toMatchObject([
      { outcome: "recovered", original: digest, current: digest },
    ]);
    expect((await select()).target?.evidence_files).toMatchObject([
      { source_id: id, source_hash: digest },
    ]);
  } finally {
    fetch.mockRestore();
    await rm(dir, { recursive: true, force: true });
  }
});
