import { execFileSync } from "node:child_process";
import { mkdir, readFile, writeFile } from "node:fs/promises";
import { join } from "node:path";
import { z } from "zod";
import { sha256 } from "../src/catalog/io.ts";

const directory = process.env.DEPLOYMENT_RECEIPT_DIR;
if (!directory) throw new Error("Missing deployment receipt directory");
const runAttempt = Number(process.env.GITHUB_RUN_ATTEMPT ?? "1");
const summary = z
  .object({
    generated_at: z.iso.datetime(),
    catalog_version: z.string().regex(/^[a-f0-9]{64}$/),
  })
  .parse(JSON.parse(await readFile("data/refresh-summary.json", "utf8")));
await mkdir(directory, { recursive: true });
await writeFile(
  join(directory, "deployment.json"),
  `${JSON.stringify(
    {
      run_id: process.env.GITHUB_RUN_ID ?? null,
      run_attempt: Number.isFinite(runAttempt) ? runAttempt : 1,
      revision: execFileSync("git", ["rev-parse", "HEAD"], { encoding: "utf8" }).trim(),
      snapshot_sha256: sha256(await readFile("data/catalog-snapshot.json", "utf8")),
      snapshot: { generatedAt: summary.generated_at, coreCatalogVersion: summary.catalog_version },
      deployed_at: new Date().toISOString(),
    },
    null,
    2,
  )}\n`,
);
