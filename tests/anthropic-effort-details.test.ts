import { readFile } from "node:fs/promises";
import { describe, expect, it } from "vite-plus/test";
import { parseSource } from "../src/catalog/adapters.ts";
import type { LinkedBundle } from "../src/catalog/bundle.ts";
import { sha256 } from "../src/catalog/io.ts";
import { manifests } from "../src/catalog/manifests.ts";
import type { SourceContractEvidence } from "../src/catalog/source-contract.ts";

const observedAt = "2026-11-18T00:00:00.000Z";
const effortUrl = "https://platform.claude.com/docs/en/build-with-claude/effort.md";
const overview = "https://platform.claude.com/docs/en/models/overview.md";
const fixture = (path: string) =>
  readFile(new URL(`./fixtures/anthropic/${path}`, import.meta.url), "utf8");

async function bundle(current = false) {
  const [card, effort] = await Promise.all([
    fixture("scoped-limit-card.md"),
    fixture(current ? "scoped-effort-current.md" : "scoped-effort.md"),
  ]);
  const modelCard = (slug: string, name: string, defaultValue: string, id = `claude-${slug}`) => ({
    url: `https://platform.claude.com/docs/en/models/${slug}/overview.md`,
    body: card
      .replace("title: Claude Opus 4.6", `title: ${name}`)
      .replaceAll("claude-opus-4-6", id)
      .replace("/models/opus-4-6/overview", `/models/${slug}/overview`)
      .replace(
        /^\| Max output\s*\| 128K tokens \|$/m,
        `| Max output | 128K tokens |\n| [Default effort](https://platform.claude.com/docs/en/build-with-claude/effort) | \`${defaultValue}\` |`,
      ),
  });
  return {
    index: { url: overview, body: "# Models" },
    documents: [
      { url: effortUrl, body: effort },
      modelCard("opus-5-5", "Claude Opus 5.5", "medium"),
      modelCard("haiku-5-5", "Claude Haiku 5.5", "medium"),
      modelCard("opus-4-6", "Claude Opus 4.6", "high"),
      modelCard("other", "Claude Other", "high"),
      ...(current
        ? [
            modelCard("opus-4-7", "Claude Opus 4.7", "high"),
            modelCard("opus-4-5", "Claude Opus 4.5", "high", "claude-opus-4-5-20251101"),
          ]
        : []),
    ],
  } satisfies LinkedBundle;
}

function parse(value: LinkedBundle) {
  const manifest = manifests.find(({ provider }) => provider.id === "anthropic");
  const source = manifest?.sources.find(({ id }) => id === "anthropic-model-cards");
  if (manifest === undefined || source === undefined) throw new Error("Missing Anthropic source");
  const findings: SourceContractEvidence[] = [];
  const result = parseSource({
    provider: { ...manifest.provider, source_ids: [source.id] },
    source,
    observedAt,
    body: JSON.stringify(value),
    onContractFinding: (finding) => findings.push(finding),
  });
  return { ...result, findings };
}

async function platformAvailabilityBundle() {
  const value = await bundle(true);
  const guide = value.documents[0];
  if (!guide) throw new Error("Missing effort guide");
  const availability = await fixture("scoped-effort-platform-availability.md");
  guide.body = guide.body.replace(/^## Availability\n[\s\S]+$/m, () => availability);
  return { value, guide };
}

describe("Anthropic Messages effort details", () => {
  it("joins cards only to the direct Claude API Messages row in platform availability", async () => {
    const { value, guide } = await platformAvailabilityBundle();
    const { models, findings } = parse(value);
    expect(
      findings.flatMap(({ diagnostics }) => diagnostics.map(({ path }) => path)),
    ).not.toContain("/capability_details/messages_reasoning_effort/guide");
    const opus = models.find(({ model_id }) => model_id === "claude-opus-5-5");
    const group = opus?.capability_details?.[0];
    expect(group?.statements[0]).toMatchObject({
      applicability: { endpoint: "v1/messages", parameter: "output_config.effort" },
      default_value: "medium",
      supported_values: ["max", "xhigh", "high", "medium", "low"],
    });
    expect(group?.evidence.find(({ document_url }) => document_url === effortUrl)).toMatchObject({
      locator: expect.stringContaining("Claude API / Messages API"),
      content_hash: sha256(guide.body),
      excerpt: expect.stringContaining(
        "[Claude Opus 5.5](https://platform.claude.com/docs/en/models/opus-5-5/overview)",
      ),
    });

    // The same name still appears in metadata, Managed Agents, and Bedrock.
    guide.body = guide.body.replace(
      "[Claude Haiku 5.5](https://platform.claude.com/docs/en/models/haiku-5-5/overview), ",
      "",
    );
    const withoutDirectHaiku = parse(value);
    const haiku = withoutDirectHaiku.models.find(({ model_id }) => model_id === "claude-haiku-5-5");
    expect(haiku?.limits.max_output_tokens).toBe(128000);
    expect(haiku?.capability_details).toBeUndefined();
    expect(
      withoutDirectHaiku.models.find(({ model_id }) => model_id === "claude-opus-5-5")
        ?.capability_details?.[0]?.statements,
    ).toEqual(group?.statements);
  });

  it.each(["missing", "contradictory"])(
    "withholds effort when the direct Messages row is %s, despite hosted availability",
    async (change) => {
      const { value, guide } = await platformAvailabilityBundle();
      guide.body = guide.body.replace(/^\| \[Messages API\].*\|\n/m, (row) =>
        change === "missing" ? "" : row + row.replace("Available", "Unavailable"),
      );
      const { models, findings } = parse(value);
      const opus = models.find(({ model_id }) => model_id === "claude-opus-5-5");
      expect(opus?.limits.max_output_tokens).toBe(128000);
      expect(opus?.capability_details).toBeUndefined();
      expect(findings.flatMap(({ diagnostics }) => diagnostics.map(({ path }) => path))).toContain(
        "/capability_details/messages_reasoning_effort/guide",
      );
    },
  );

  it("uses the linked guide's version boundary, named max exceptions and default section", async () => {
    const { models } = parse(await bundle(true));
    for (const [id, defaultValue, extended] of [
      ["claude-opus-5-5", "medium", ["max", "xhigh"]],
      ["claude-haiku-5-5", "medium", ["max", "xhigh"]],
      ["claude-opus-4-7", "high", ["max", "xhigh"]],
      ["claude-opus-4-6", "high", ["max"]],
      ["claude-opus-4-5-20251101", "high", []],
    ] as const) {
      const group = models.find(({ model_id }) => model_id === id)?.capability_details?.[0];
      expect(group?.statements[0]).toMatchObject({
        applicability: { endpoint: "v1/messages", parameter: "output_config.effort" },
        default_value: defaultValue,
        supported_values: [...extended, "high", "medium", "low"],
      });
      const guide = group?.evidence.find(({ document_url }) => document_url === effortUrl);
      expect(guide?.excerpt).toContain("Claude 4.7 and later models support both levels.");
      expect(guide?.excerpt).toContain("The following models default to `medium`:");
    }
    expect(
      models.find(({ model_id }) => model_id === "claude-other")?.capability_details,
    ).toBeUndefined();
  });

  it("withholds effort when the guide's linked option cohort stops supplying a version rule", async () => {
    const value = await bundle(true);
    const guide = value.documents[0];
    if (!guide) throw new Error("Missing effort guide");
    guide.body = guide.body.replace(/^Claude 4\.7 and later models support both levels\..*$/m, "");
    const { models, findings } = parse(value);
    const opus = models.find(({ model_id }) => model_id === "claude-opus-4-7");
    expect(opus?.limits.max_output_tokens).toBe(128000);
    expect(opus?.capability_details).toBeUndefined();
    expect(findings.flatMap(({ diagnostics }) => diagnostics.map(({ path }) => path))).toContain(
      "/capability_details/messages_reasoning_effort/guide",
    );
  });

  it("joins exact cards to direct API option cohorts and native default exceptions", async () => {
    const value = await bundle();
    const { models } = parse(value);
    for (const [id, defaultValue, extended] of [
      ["claude-opus-5-5", "medium", true],
      ["claude-haiku-5-5", "medium", true],
      ["claude-opus-4-6", "high", false],
    ] as const) {
      const model = models.find(({ model_id }) => model_id === id);
      expect(model?.limits.max_output_tokens).toBe(128000);
      const group = model?.capability_details?.[0];
      expect(group).toMatchObject({
        claim: "messages_reasoning_effort",
        source_ref: "anthropic-model-cards",
        statements: [
          {
            kind: "reasoning_effort",
            scope: expect.stringContaining("Direct Claude API Messages"),
            applicability: {
              interface: "Claude Messages API",
              parameter: "output_config.effort",
              endpoint: "v1/messages",
            },
            supported_values: extended
              ? ["max", "xhigh", "high", "medium", "low"]
              : ["max", "high", "medium", "low"],
            default_value: defaultValue,
          },
        ],
      });
      expect(group?.evidence).toHaveLength(2);
      for (const evidence of group?.evidence ?? []) {
        const matched = value.documents.find(({ url }) => url === evidence.document_url);
        expect(evidence.observed_at).toBe(observedAt);
        expect(evidence.content_hash).toBe(sha256(matched?.body ?? ""));
      }
    }
    const other = models.find(({ model_id }) => model_id === "claude-other");
    expect(other?.limits.max_output_tokens).toBe(128000);
    expect(other?.capability_details).toBeUndefined();
  });

  it("reads changed native model names, IDs, values and default exceptions from evidence", async () => {
    const value = await bundle();
    for (const document of value.documents) {
      document.url = document.url.replace("opus-5-5", "native-effort-proof");
      document.body = document.body
        .replaceAll("opus-5-5", "native-effort-proof")
        .replaceAll("Claude Opus 5.5", "Claude Native Proof")
        .replaceAll("xhigh", "extended")
        .replaceAll("medium", "balanced");
    }
    const { models } = parse(value);
    const model = models.find(({ model_id }) => model_id === "claude-native-effort-proof");
    expect(model?.capability_details?.[0]?.statements[0]).toMatchObject({
      default_value: "balanced",
      supported_values: ["max", "extended", "high", "balanced", "low"],
    });
  });

  it.each([
    ["explicit card default", 1, "| `medium` |", "| `high` |"],
    ["recommendation default", 0, "and `medium` is the default.", "and `high` is the default."],
    [
      "native option cohort",
      0,
      "Available on Claude Opus 5.5 and Claude Haiku 5.5.",
      "Available on Claude Haiku 5.5.",
    ],
    [
      "direct scope",
      0,
      "[Claude Opus 5.5](https://platform.claude.com/docs/en/models/opus-5-5/overview), ",
      "",
    ],
    ["exact identity", 1, "Model ID: `claude-opus-5-5`", "Model ID: `claude-not-the-card`"],
  ] as const)(
    "withholds only the unproved model's effort on %s",
    async (reason, index, from, to) => {
      const value = await bundle();
      const target = value.documents[index];
      if (target === undefined || !target.body.includes(from))
        throw new Error("Missing mutation target");
      target.body = target.body.replace(from, to);
      const { models, findings } = parse(value);
      const opus = models.find(({ model_id }) => model_id === "claude-opus-5-5");
      if (reason === "exact identity") expect(opus).toBeUndefined();
      else {
        expect(opus?.limits.max_output_tokens).toBe(128000);
        expect(opus?.capability_details).toBeUndefined();
        expect(
          findings.some(({ diagnostics }) =>
            diagnostics.some(({ path }) => path.includes("/capability_details/")),
          ),
        ).toBe(true);
      }
      const haiku = models.find(({ model_id }) => model_id === "claude-haiku-5-5");
      expect(haiku?.capability_details?.[0]?.statements[0]).toMatchObject({
        default_value: "medium",
      });
    },
  );

  it("withholds effort when guide default exceptions disagree and preserves independent card facts", async () => {
    const value = await bundle();
    const guide = value.documents[0];
    if (guide === undefined) throw new Error("Missing guide");
    guide.body = guide.body.replace(
      "The default on Claude Opus 5.5 and Claude Haiku 5.5.",
      "The default on Claude Haiku 5.5.",
    );
    const { models } = parse(value);
    expect(models).toHaveLength(4);
    expect(models.every((model) => model.limits.max_output_tokens === 128000)).toBe(true);
    expect(models.every((model) => model.capability_details === undefined)).toBe(true);
  });

  it("keeps ordinary and scoped limit evidence when the effort companion is missing", async () => {
    const value = await bundle();
    value.documents = value.documents.filter(({ url }) => url !== effortUrl);
    const { models } = parse(value);
    expect(models).toHaveLength(4);
    expect(
      models.every((model) => model.limit_details?.some(({ claim }) => claim === "card_limits")),
    ).toBe(true);
    expect(models.every((model) => model.capability_details === undefined)).toBe(true);
  });
});
