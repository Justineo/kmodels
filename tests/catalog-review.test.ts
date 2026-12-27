import { expect, it } from "vite-plus/test";
import { manifests } from "../src/catalog/manifests.ts";
import { reviewedPublicSource } from "../src/catalog/public-evidence.ts";
import {
  bindingChecks,
  declaredFacts,
  learnDeclarations,
  proposalBinding,
  sampleDocument,
} from "../scripts/catalog-review.ts";
import { catalogCase, catalogKinds } from "../scripts/review-registry.ts";
import { sha256 } from "../src/catalog/io.ts";
import {
  discoverWitnesses,
  IneligibleReviewSource,
  pairedCatalog,
  verifyWitnesses,
  witnessSamples,
} from "../scripts/independent-evidence.ts";
import { corroborate } from "../scripts/corroboration.ts";
import { confirmProducerGuide, modelConsumer } from "../scripts/audit-publication.ts";
import {
  followLinkedEvidence,
  readLinkedEvidence,
  differentOperation,
  linkedSamples,
  researchLinks,
  researchTerms,
  repeatedDocuments,
} from "../scripts/self-heal/research-links.ts";
import { applyEvent, incidentLedger, ledgerRules } from "../scripts/self-heal/incidents.ts";
import { catalogProof } from "../scripts/self-heal/semantic-review.ts";
import { pendingConsumerAudits } from "../scripts/self-heal/investigate-consumers.ts";

const kind = "catalog_together",
  field = "wireFeature",
  target = "capabilities.tool_call" as const;
const feed = {
  inventoryV2: ["first", "second", "third"].map((id) => ({ id, [field]: true })),
  dictionary: [{ Field: field, Meaning: "Function calling" }],
};
const data = JSON.stringify(feed);
const models = feed.inventoryV2.map(({ id }, i) => ({
  model_id: id,
  variants: [{ id_kind: "api_id", capabilities: { tool_call: i === 2 ? undefined : true } }],
}));

it("derives discovery coverage and public source ownership from every registered manifest", () => {
  expect(catalogKinds.map((k) => catalogCase(k).provider).sort()).toEqual(
    manifests.map((m) => m.provider.id).sort(),
  );
  for (const k of catalogKinds)
    expect(reviewedPublicSource(catalogCase(k).source).access).toBe("public");
});
it("replays eligible archived links displaced by higher ranked companions without expanding acquisition", async () => {
  const audit = "catalog_meta";
  const spec = catalogCase(audit);
  const guides = ["aa", "bb", "cc", "dd", "ee"].map((id) => `[Model ${id}](/models/${id})`);
  const guide = ["# Model guides", ...guides].join("\n");
  const reads: string[] = [];
  const current = await discoverWitnesses(audit, guide, async ({ url }) => {
    reads.push(url);
    return url;
  });
  const old = {
    url: new URL("/models/ee", spec.guide).href,
    source: spec.source,
    body: "Archived model",
    hash: sha256("Archived model"),
  };
  expect(reads).toHaveLength(4);
  expect(reads).not.toContain(old.url);
  expect(() => verifyWitnesses(audit, guide, [old])).toThrow(IneligibleReviewSource);
  expect(verifyWitnesses(audit, guide, [old], true)).toEqual([old]);
  expect(() => verifyWitnesses(audit, guide, [...current, old], true)).toThrow();
  for (const invalid of [
    { url: new URL("/models/unlinked", spec.guide).href },
    { url: "https://bad.invalid/models/ee" },
    { source: "other" },
  ])
    expect(() => verifyWitnesses(audit, guide, [{ ...old, ...invalid }], true)).toThrow(
      IneligibleReviewSource,
    );
  expect(() => verifyWitnesses(audit, guide, [{ ...old, body: "changed" }], true)).toThrow(
    "Unbound first-party evidence",
  );
});
it("discovers new links and cross-checks an unseen field without any correct baseline row", async () => {
  const guide = [
    "# Chat models",
    "| Model ID | wireFeature |",
    "|---|---|",
    "| never-seen | Yes |",
    "",
    "| Field | Meaning |",
    "|---|---|",
    "| wireFeature | Function calling |",
    "",
    "[never-seen](/models/new-card.md) [Copy](/models/new-card.html) [Untrusted](https://bad.invalid/models/new-card.md)",
  ].join("\n");
  const body = JSON.stringify({ rows: [{ object: "model", id: "never-seen", tool_call: true }] });
  for (const k of ["catalog_together", "catalog_meta"] as const) {
    const spec = catalogCase(k);
    const url = new URL("/models/new-card.md", spec.guide).href;
    const docs = await discoverWitnesses(k, guide, async (s) => {
      if (s.url === url) return body;
      throw Error("Unavailable optional document");
    });
    expect(docs.map((d) => d.url)).toEqual([url]);
    expect(witnessSamples(docs, ["never-seen", "never"]).size).toBe(1);
    const meta = {
      provider_id: spec.provider,
      catalog_version: "d".repeat(64),
      generated_at: "2026-12-14T01:00:00.000Z",
    };
    const evidence = JSON.stringify({ guide, witnesses: docs });
    const review = (tool_call: boolean | undefined, witnesses = docs) =>
      catalogProof(
        k,
        { model_id: "never-seen", source: "official.wireFeature", target },
        guide,
        [
          {
            model_id: "never-seen",
            variants: [{ id_kind: "api_id", status: "active", capabilities: { tool_call } }],
          },
        ],
        witnesses,
        { generatedAt: meta.generated_at, coreCatalogVersion: meta.catalog_version },
      );
    expect(review(undefined, [])).toBeUndefined();
    expect(review(false)).toBeUndefined();
    expect(review(true)?.checks.map((c) => c.ok)).toEqual([true]);
    expect(review(undefined)).toMatchObject({ binding: pairedCatalog, checks: [{ ok: false }] });
    const check = (capabilities: Record<string, boolean>) =>
      modelConsumer(
        k,
        evidence,
        {
          ...meta,
          models: [
            {
              model_id: "never-seen",
              variants: [{ id_kind: "api_id", status: "active", capabilities }],
            },
          ],
        },
        { ...meta, provider: { coverage: { status: "fresh" } } },
        meta.generated_at,
        meta.catalog_version,
        [pairedCatalog],
      );
    expect(check({}).checks.filter((c) => !c.ok)).toMatchObject([
      { path: "/corroborated/never-seen/capabilities.tool_call/true" },
    ]);
    expect(check({ tool_call: true }).checks.every((c) => c.ok)).toBe(true);
    const source = reviewedPublicSource(spec.source);
    confirmProducerGuide(k, source, guide, evidence, [pairedCatalog]);
    expect(() =>
      confirmProducerGuide(k, source, guide.replace("Yes", "No"), evidence, [pairedCatalog]),
    ).toThrow();
    expect(() =>
      verifyWitnesses(
        k,
        guide,
        docs.map((d) => ({ ...d, body: "changed" })),
      ),
    ).toThrow();
    expect(() =>
      verifyWitnesses(
        k,
        guide,
        docs.map((d) => ({ ...d, url: "https://bad.invalid/models/new-card.md" })),
      ),
    ).toThrow();
    expect(
      verifyWitnesses(
        k,
        guide,
        docs.map((d) => ({ ...d, body: guide, hash: sha256(guide) })),
      ),
    ).toEqual([]);
    expect(corroborate(k, guide, []).catalog).toEqual([]);
    expect(
      corroborate(k, guide.replace("# Chat models", "# Regional models"), docs).catalog,
    ).toEqual([]);
  }
});
it("routes a confirmed unseen input limit to a live audit, retaining the original evidence reservation", () => {
  const first = "inputCeiling";
  const body = JSON.stringify({
    models: ["first", "second", "third"].map((id) => ({ id, [first]: 1024 })),
    definitions: [{ Field: first, Meaning: "Maximum input tokens" }],
  });
  const subjects = ["first", "second", "third"].map((model_id) => ({
    model_id,
    variants: [
      {
        id_kind: "api_id",
        status: "active",
        limits: { max_input_tokens: model_id === "third" ? undefined : 1024 },
      },
    ],
  }));
  const finding = {
    model_id: "third",
    source: "official." + first,
    target: "limits.max_input_tokens",
    observation: "Missing limit",
    counterevidence: "Different scope",
    decision: "needs_evidence" as const,
  };
  const at = "2026-12-10T00:00:00.000Z",
    snapshot = { generatedAt: at, coreCatalogVersion: "a".repeat(64) };
  const proof = catalogProof(kind, finding, body, subjects, [], snapshot);
  if (!proof) throw Error("Expected two independent controls");
  expect(proof.checks.map((c) => c.ok)).toEqual([false]);
  expect(catalogProof(kind, finding, body, subjects.slice(1), [], snapshot)).toBeUndefined();
  expect(
    catalogProof(
      kind,
      finding,
      body.replace("Maximum input", "Maximum output"),
      subjects,
      [],
      snapshot,
    ),
  ).toBeUndefined();
  const review = {
    kind: "semantic_review" as const,
    audit: kind,
    run: "1",
    at,
    evidence_run: "2",
    sample: sha256("sample"),
    evidence: sha256(body),
    reserved_usd: 0.05,
    spent_usd: 0.01,
    state: "completed" as const,
    findings: [finding],
  };
  const ledger = incidentLedger.parse({ incidents: {}, attempts: {}, reviews: { "1": review } });
  const event = {
    kind: "review_evidence" as const,
    at,
    review: "1",
    run: "3",
    sample: review.sample,
    index: 0,
    document: {
      key: "verified-catalog-declaration",
      url: catalogCase(kind).guide,
      hash: sha256(body),
      excerpt: "failed",
    },
    refuted: false,
    binding: proof.binding,
    strategy: 3 as const,
  };
  expect(() => applyEvent(ledger, { ...event, refuted: true })).toThrow("Unbound");
  expect(pendingConsumerAudits(ledger)).toEqual([]);
  applyEvent(ledger, event);
  expect(ledger.reviews?.["1"]).toMatchObject({
    spent_usd: 0.01,
    findings: [{ decision: "confirmed", binding: proof.binding }],
  });
  expect(pendingConsumerAudits(ledger)).toEqual([kind]);
  expect(ledgerRules(ledger, kind)).toEqual([proof.binding]);
});
it("learns an unseen dictionary and envelope from two controls, then detects a third model's omission", () => {
  const learned = learnDeclarations(kind, data, models);
  expect(learned).toHaveLength(1);
  expect(learned[0]?.failed).toEqual(["/declarations/third/capabilities.tool_call/true"]);
  const binding = proposalBinding("official." + field, "published.0." + target);
  expect(learned[0]?.binding).toBe(binding);
  expect(learnDeclarations(kind, data, models.slice(1))).toEqual([]);
  expect(learnDeclarations(kind, data.replace("Function calling", "Reasoning"), models)).toEqual(
    [],
  );
  const rules = learned.map((d) => d.binding);
  expect(bindingChecks(kind, data, rules, [])).toEqual({ complete: false, checks: [] });
  expect(
    bindingChecks(
      kind,
      data,
      rules,
      models.map((m) => ({ ...m, variants: [...m.variants, ...m.variants] })),
    ).complete,
  ).toBe(false);
  expect(proposalBinding(field, "prices.tokens")).toBeUndefined();
  expect(
    learnDeclarations(
      kind,
      JSON.stringify({
        ...feed,
        dictionary: [...feed.dictionary, { Field: field, Meaning: "Structured outputs" }],
      }),
      models,
    ),
  ).toEqual([]);
});
it("does not promote examples, qualified counts, duplicates, ambiguous units or a claim without an owned definition", () => {
  const limits = { field: "Max output tokens", target: "limits.max_output_tokens" } as const;
  const guide =
    "| Model ID | Max output tokens |\n|---|---|\n| a | 1,024 tokens |\n| b | up to 100K |";
  expect(declaredFacts(kind, guide, limits)).toEqual([{ id: "a", values: ["1024"] }]);
  for (const bad of [
    "# Examples\n## Listed models\n" + guide,
    guide + "\n| a | 100 |",
    "~~~md\n" + guide + "\n~~~",
    guide.replace("Max output tokens", "Max output"),
  ])
    expect(declaredFacts(kind, bad, limits)).toEqual([]);
  expect(declaredFacts(kind, JSON.stringify(feed.inventoryV2), { field, target })).toEqual([]);
});
it("preserves learned checks on duplicate or concurrent journal updates", () => {
  const ledger = incidentLedger.parse({ incidents: {}, attempts: {} });
  const event = {
    kind: "learned_declarations" as const,
    audit: "catalog_together" as const,
    at: "2026-12-10T00:00:00.000Z",
    run: "1",
    evidence_run: "2",
    evidence: "a".repeat(64),
    bindings: learnDeclarations(kind, data, models).map((d) => d.binding),
  };
  applyEvent(ledger, event);
  applyEvent(ledger, { ...event, run: "3" });
  expect(ledgerRules(ledger, kind)).toEqual(event.bindings);
  expect(Object.values(ledger.declarations ?? {}).map((d) => d.run)).toEqual(["1"]);
  expect(ledgerRules(ledger, "catalog_other")).toEqual([]);
});
it("selects only published same-origin research links and gives the exact model priority", () => {
  const source = reviewedPublicSource(catalogCase(kind).source);
  const index =
    "[Reference](/reference) [Model info](/models/third) [Model anywhere](https://unrelated.invalid/models) [Model action](/logout) [Model tracking](/model?q=third)";
  expect(researchLinks(source, index, ["third"]).links.map((l) => new URL(l.url).pathname)).toEqual(
    ["/models/third", "/reference"],
  );
});
it("uses the declared member and index descriptions to distinguish product controls from inference controls", () => {
  const src = reviewedPublicSource("fireworks-serverless");
  const f = {
    model_id: "sample",
    source: "official.source_excerpt.truncated_preview",
    target: "published.0.capabilities.effort_control",
  };
  const body =
    "- [Enterprise controls](/enterprise-controls.md): Manage an organization.\n- [Effort](/harness.md): Configure the harness.\n- [Reasoning](/reasoning.md): Configure reasoning_effort on the API.";
  expect(researchLinks(src, body, researchTerms(f)).links[0]?.url).toBe(
    "https://fireworks.ai/reasoning.md",
  );
  expect(
    researchTerms(
      {
        ...f,
        source: "official.Question types",
        target: "capabilities.structured_output",
        counterevidence: "Published Square support",
      },
      { "Question types": "Choice, Square" },
    ),
  ).toContain("Square");
});
it("treats Markdown, HTML and byte-identical mirrors of one reference as the same evidence", () => {
  const card = { url: "https://docs.example.org/reference/model-infer.md", hash: "a" };
  const alias = { url: "https://docs.example.org/reference/model-infer/", hash: "b" };
  const mirror = { url: "https://docs.example.org/copy", hash: "a" };
  const other = { url: "https://docs.example.org/reference/model", hash: "c" };
  expect(repeatedDocuments([alias, mirror, other], [card])).toEqual([alias, mirror]);
});
it("rejects a neighbouring model's operation even when its link answers the exact modality question", async () => {
  const base = "https://docs.api.nvidia.com/nim/reference/";
  const doc = { key: "nvidia-nim-retrieval/vendor/first", url: base + "vendor-first-infer.md" };
  const f = {
    model_id: "vendor/first",
    source: "published.description",
    target: "modalities.input.image",
    document: doc,
  };
  const registry =
    "## Models\n| [vendor / first](" +
    base +
    "vendor-first) | [text](" +
    base +
    "vendor-first-infer) |\n| [vendor / other](" +
    base +
    "vendor-other) | [image](" +
    base +
    "vendor-other-infer) |";
  expect(differentOperation(f, base + "vendor-other-infer")).toBe(true);
  expect(differentOperation(f, base + "vendor-first-infer")).toBe(false);
  const reads: string[] = [];
  expect(
    await readLinkedEvidence(
      "nvidia-nim-retrieval",
      registry,
      f,
      [base + "vendor-first", doc.url],
      undefined,
      async (s) => {
        reads.push(s.url);
        return "image contract";
      },
    ),
  ).toBeUndefined();
  expect(reads).toEqual([]);
});
it("cannot count the sealed model card as a new follow-up document", async () => {
  const id = "vendor/exact";
  const url = "https://fireworks.ai/models/vendor/exact/";
  const body = "Model path " + id;
  const visited: string[] = [];
  const doc = await followLinkedEvidence(
    "fireworks",
    "fireworks-serverless",
    "[Model vendor/exact](" + url + ")",
    {
      model_id: id,
      source: "official.source_excerpt.truncated_preview",
      target: "published.0.capabilities.reasoning",
    },
    [],
    async (source) => {
      visited.push(source.url);
      if (source.url.endsWith("/llms.txt")) return "[Reasoning contract](/guides/reasoning.md)";
      return "A provider-wide reasoning guide";
    },
    { url, body, hash: sha256(body) },
  );
  expect(visited).toEqual([
    "https://docs.fireworks.ai/llms.txt",
    "https://docs.fireworks.ai/guides/reasoning.md",
  ]);
  expect(doc?.url).toBe(visited[1]);
});
it("binds discovery cards to a real index link and matches a complete API ID", () => {
  const source = reviewedPublicSource(catalogCase(kind).source),
    url = new URL("/models/model-card", source.url).href;
  const body = "The public API uses `vendor/model-large`.";
  const card = { url, body, hash: sha256(body) },
    index = "[Model card](" + url + ")";
  const read = (cards: (typeof card)[], parent = index) =>
    linkedSamples(source, parent, cards, ["vendor/model", "vendor/model-large"]);
  expect(read([card]).map((r) => [r.id, r.source_sha256])).toEqual([
    ["vendor/model-large", card.hash],
  ]);
  expect(() => read([card], "No such link")).toThrow();
  expect(() => read([{ ...card, body: "changed" }])).toThrow();
});
it("keeps exact IDs separate from neighbouring buttons and rejects a shorter ID", () => {
  expect(sampleDocument("Use `claude-opus-4@20250514`", ["claude-opus-4"])).toEqual([]);
  const html =
    "<main><span>Model path:</span><code>vendor/model-large</code><button>Copy</button></main>";
  expect(sampleDocument(html, ["vendor/model", "vendor/model-large"]).map((r) => r.id)).toEqual([
    "vendor/model-large",
  ]);
});
it("keeps scoped HTML tables and introductory Markdown links out of authoritative evidence", () => {
  const limits = { field: "Max output tokens", target: "limits.max_output_tokens" } as const;
  const table =
    "<table><tr><th>Model ID</th><th>Max output tokens</th></tr><tr><td>m</td><td>32</td></tr></table>";
  expect(
    declaredFacts(kind, "<section><h2>Examples</h2><div>" + table + "</div></section>", limits),
  ).toEqual([]);
  expect(sampleDocument("[m](https://example.org/m)", ["m"])).toHaveLength(1);
});
