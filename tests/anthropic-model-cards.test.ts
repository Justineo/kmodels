import { readFile } from "node:fs/promises";
import { expect, it } from "vite-plus/test";
import { anthropicCardsBundle } from "./anthropic-fixture.ts";
import { parseSource } from "../src/catalog/adapters.ts";
import { manifests } from "../src/catalog/manifests.ts";

type Bundle = Awaited<ReturnType<typeof anthropicCardsBundle>>;
function parse(bundle: Bundle) {
  const manifest = manifests.find(({ provider }) => provider.id === "anthropic");
  const source = manifest?.sources.find(({ id }) => id === "anthropic-model-cards");
  if (!manifest || !source) throw new Error("Missing model card source");
  return parseSource({
    provider: { ...manifest.provider, source_ids: [source.id] },
    source,
    body: JSON.stringify(bundle),
    observedAt: "2026-11-14T00:00:00Z",
  });
}

it("owns exact Claude IDs, aliases and specifications independently of comparison widgets", async () => {
  const result = parse(await anthropicCardsBundle());
  expect(
    result.models.find(({ model_id }) => model_id === "claude-opus-4-5-20251101"),
  ).toMatchObject({
    aliases: ["claude-opus-4-5"],
    limits: { context_tokens: 200000, max_output_tokens: 64000 },
    release_date: "2025-11-24",
    status: "active",
  });
  expect(result.models.find(({ model_id }) => model_id === "claude-mythos-5-2")).toMatchObject({
    aliases: [],
    limits: { context_tokens: 1000000, max_output_tokens: 128000 },
    status: "active",
  });
  const aliases = result.inference_prices?.filter(({ model_id }) => model_id === "claude-opus-4-5");
  expect(new Set(aliases?.map(({ offer_key }) => offer_key))).toEqual(new Set(["sync", "batch"]));
  expect(
    aliases
      ?.flatMap(({ evidence }) => evidence ?? [])
      .some(({ locator }) => locator?.value.includes("/models/opus-4-5/overview.md")),
  ).toBe(true);
  expect(result.inference_prices?.some(({ model_id }) => model_id.startsWith("anthropic."))).toBe(
    false,
  );
});

it.each(["identity", "duplicate", "fenced"])(
  "withholds an unowned card and preserves siblings (%s)",
  async (change) => {
    const bundle = await anthropicCardsBundle();
    const first = bundle.documents[0];
    if (!first) throw new Error("Missing card");
    if (change === "identity")
      first.body = first.body.replace(
        /\| Claude API\s*\| `claude-opus-4-5-20251101`\s*\|/,
        "| Claude API | `wrong-id` |",
      );
    else if (change === "duplicate")
      bundle.documents.push({ ...first, url: first.url.replace("opus-4-5", "other") });
    else first.body = "```\n" + first.body + "\n```";
    const result = parse(bundle);
    expect(result.models.map(({ model_id }) => model_id)).toEqual(["claude-mythos-5-2"]);
    expect(result.inference_prices?.some(({ model_id }) => model_id === "claude-opus-4-5")).toBe(
      false,
    );
  },
);

it("withholds only unreadable fields and withdrawn alias associations", async () => {
  const bundle = await anthropicCardsBundle();
  const first = bundle.documents[0];
  if (!first) throw new Error("Missing card");
  first.body = first.body
    .replace("200K tokens", "unknown")
    .replace("November 24, 2025", "November 31, 2025")
    .replace(/\| Claude API alias\s*\| `claude-opus-4-5`\s*\|/, "| Claude API alias | N/A |");
  const result = parse(bundle);
  expect(
    result.models.find(({ model_id }) => model_id === "claude-opus-4-5-20251101"),
  ).toMatchObject({ aliases: [], limits: { max_output_tokens: 64000 } });
  expect(
    result.models.find(({ model_id }) => model_id === "claude-opus-4-5-20251101")?.release_date,
  ).toBeUndefined();
  expect(result.inference_prices?.some(({ model_id }) => model_id === "claude-opus-4-5")).toBe(
    false,
  );
});

it("keeps card metadata when the independent ID contract is unavailable", async () => {
  const bundle = await anthropicCardsBundle();
  bundle.documents = bundle.documents.filter(
    ({ url }) => !url.endsWith("model-ids-and-versions.md"),
  );
  const result = parse(bundle);
  expect(result.models).toHaveLength(2);
  expect(result.inference_prices).toEqual([]);
});

const opus46Url = "https://platform.claude.com/docs/en/models/opus-4-6/overview.md";
const batchUrl = "https://platform.claude.com/docs/en/build-with-claude/batch-processing.md";
const betaHeader = "output-300k-2026-03-24";

async function currentBatchDocuments() {
  const fixture = (name: string) =>
    readFile(new URL(`./fixtures/anthropic/${name}`, import.meta.url), "utf8");
  return {
    card: { url: opus46Url, body: await fixture("scoped-limit-card.md") },
    guide: { url: batchUrl, body: await fixture("scoped-batch-current.md") },
  };
}

it.each(["thinking#output-limits", "thinking/reference/configuration#output-limit"])(
  "binds the Batch guide's conditional ceilings only to cards with the linked beta row (%s)",
  async (outputLimitsReference) => {
    const bundle = await anthropicCardsBundle();
    const { card, guide } = await currentBatchDocuments();
    guide.body = guide.body.replace("thinking#output-limits", outputLimitsReference);
    const example = {
      url: opus46Url.replace("opus-4-6", "opus-5-5"),
      body: card.body
        .replace("title: Claude Opus 4.6", "title: Claude Opus 5.5")
        .replaceAll("opus-4-6", "opus-5-5")
        .replace(/^\| \[Max output \(Batch API, beta\)\].*\n/m, ""),
    };
    bundle.documents = [
      ...bundle.documents.filter(({ url }) => url !== batchUrl),
      card,
      example,
      guide,
    ];
    const { models } = parse(bundle);
    const opus = models.find(({ model_id }) => model_id === "claude-opus-4-6");
    expect(opus?.limits.max_output_tokens).toBe(128000);
    const beta = opus?.limit_details?.find(({ claim }) => claim === "batch_output_beta");
    expect(beta?.statements).toMatchObject(
      (
        [
          [300000, true],
          [128000, false],
        ] as const
      ).map(([tokens, present]) => ({
        quantity: "output_tokens",
        kind: "maximum",
        tokens,
        measurement: "per_response",
        applicability: {
          endpoint: "v1/messages/batches",
          beta_header: { name: "anthropic-beta", value: betaHeader, present },
        },
      })),
    );
    expect(beta?.evidence).toMatchObject([
      { document_url: opus46Url, excerpt: expect.stringContaining("300K tokens") },
      { document_url: batchUrl, excerpt: expect.stringContaining("cap from 128,000 to 300,000.") },
    ]);
    expect(beta?.evidence[1]?.excerpt).toContain(`/build-with-claude/${outputLimitsReference}`);
    // Being in both the common caption and the guide's example is not a substitute for the row.
    const exampleModel = models.find(({ model_id }) => model_id === "claude-opus-5-5");
    expect(exampleModel?.limit_details?.map(({ claim }) => claim)).toEqual(["card_limits"]);
  },
);

const batchException =
  "On Claude Opus 5.6 and Claude Sonnet 5.6, a request for more than 128,000 output tokens fails, even with the header. You might not see the error until the batch ends.";
const currentLimitsLink = "thinking/reference/configuration#output-limit";

it.each([false, true])(
  "honors the guide's Batch exclusions (excluded card has a conflicting beta row: %s)",
  async (conflictingRow) => {
    const bundle = await anthropicCardsBundle();
    const { card, guide } = await currentBatchDocuments();
    guide.body = guide.body.replace(
      "thinking#output-limits).",
      `${currentLimitsLink}). ${batchException}`,
    );
    const excluded = {
      url: opus46Url.replace("opus-4-6", "opus-5-6"),
      body: card.body
        .replace("title: Claude Opus 4.6", "title: Claude Opus 5.6")
        .replaceAll("opus-4-6", "opus-5-6"),
    };
    excluded.body = conflictingRow
      ? excluded.body.replace("and Claude Sonnet 4.6 support", "and Claude Opus 5.6 support")
      : excluded.body.replace(/^\| \[Max output \(Batch API, beta\)\].*\n/m, "");
    bundle.documents = [
      ...bundle.documents.filter(({ url }) => url !== batchUrl),
      card,
      excluded,
      guide,
    ];
    const { models } = parse(bundle);
    const beta = models
      .find(({ model_id }) => model_id === "claude-opus-4-6")
      ?.limit_details?.find(({ claim }) => claim === "batch_output_beta");
    expect(beta?.statements).toMatchObject([
      { kind: "maximum", tokens: 300000 },
      { kind: "maximum", tokens: 128000 },
    ]);
    expect(beta?.evidence[1]?.excerpt).toContain(batchException);
    const opus56 = models.find(({ model_id }) => model_id === "claude-opus-5-6");
    expect(opus56?.limits.max_output_tokens).toBe(128000);
    expect(opus56?.limit_details?.map(({ claim }) => claim)).toEqual(["card_limits"]);
  },
);

it.each(["cap", "header", "scope", "link", "declaration", "exception"])(
  "withholds the Batch claim but keeps the sync limit when %s evidence disagrees",
  async (conflict) => {
    const bundle = await anthropicCardsBundle();
    const { card, guide } = await currentBatchDocuments();
    if (conflict === "cap") card.body = card.body.replace("300K tokens", "200K tokens");
    if (conflict === "header") card.body = card.body.replace(betaHeader, "other-header");
    if (conflict === "scope")
      guide.body = guide.body.replace("only on the Message Batches API", "on both APIs");
    if (conflict === "link")
      guide.body = guide.body.replace("thinking#output-limits", "thinking/reference/configuration");
    if (conflict === "declaration") guide.body = guide.body.replace("Send the", "Never Send the");
    if (conflict === "exception")
      guide.body = guide.body.replace(
        "thinking#output-limits).",
        `${currentLimitsLink}). ${batchException.replace("128,000", "200,000")}`,
      );
    bundle.documents = [...bundle.documents.filter(({ url }) => url !== batchUrl), card, guide];
    const opus = parse(bundle).models.find(({ model_id }) => model_id === "claude-opus-4-6");
    expect(opus?.limits.max_output_tokens).toBe(128000);
    expect(opus?.limit_details?.map(({ claim }) => claim)).toEqual(["card_limits"]);
  },
);
