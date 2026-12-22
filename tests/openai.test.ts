import { offerContexts } from "./offer-context.ts";
import { readFile } from "node:fs/promises";
import { describe, expect, it } from "vite-plus/test";
import { z } from "zod";
import { compareUtf8 } from "../src/catalog/canonical-value.ts";
import { parseSource } from "../src/catalog/adapters.ts";
import { assembleParsedProviderPricing } from "../src/catalog/pricing-adapter.ts";
import { validateAdoptedTopology } from "../src/catalog/pricing-adopted-topology.ts";
import { evaluateApplicability } from "../src/catalog/pricing-applicability.ts";
import type { ProviderPricingPartition } from "../src/catalog/pricing-assembly.ts";
import { publishedRate } from "../src/catalog/pricing.ts";
import { applyGroups } from "../src/catalog/collector.ts";
import { manifests, type ProviderManifest, type SourceManifest } from "../src/catalog/manifests.ts";
import { baseModel } from "../src/catalog/model.ts";
import {
  sourcePricingReconciliation,
  type PricingReconciliationItem,
} from "../src/catalog/pricing-reconciliation.ts";
import type { ParsedProviderModel as ProviderModel } from "../src/catalog/pricing-source.ts";
import { validatePricingCatalog } from "../src/catalog/pricing-validation.ts";
import type { ModelTask, Provider } from "../src/catalog/schema.ts";
import type { SourceContractEvidence } from "../src/catalog/source-contract.ts";
import type { SourceParseResult } from "../src/catalog/source-parse.ts";
const observedAt = "2026-07-21T00:00:00.000Z";
async function fixture(path: string): Promise<string> {
  return readFile(new URL(`./fixtures/${path}`, import.meta.url), "utf8");
}
function validateParsedPricing(
  value: ProviderManifest,
  source: SourceManifest,
  models: ProviderModel[],
  partition: ProviderPricingPartition | undefined,
): void {
  if (partition === undefined) throw new Error("Missing parsed pricing partition");
  validatePricingCatalog(
    {
      provider_vocabularies: [partition.vocabulary],
      provider_snapshots: [partition.snapshot],
      model_dispositions: partition.model_dispositions,
      books: partition.books,
    },
    {
      providers: [provider(value)],
      models,
      sources: [
        {
          id: source.id,
          provider_id: value.provider.id,
          url: source.url,
          source: source.source ?? [source.type],
          stability: source.stability,
          scope: source.scope ?? "global",
          exhaustive: source.exhaustive ?? false,
          role: source.role ?? "catalog",
          field_paths: source.fields,
          ...(source.pricingEvidence === undefined
            ? {}
            : { pricing_evidence: source.pricingEvidence }),
          observed_at: observedAt,
          content_hash: "1".repeat(64),
          extractor_version: source.extractorVersion,
        },
      ],
    },
  );
}
const linkedBundleFixtureSchema = z.object({
  index: z.object({ url: z.string(), body: z.string() }),
  documents: z.array(z.object({ url: z.string(), body: z.string() })),
});
function linkedBundle(body: string): z.infer<typeof linkedBundleFixtureSchema> {
  return linkedBundleFixtureSchema.parse(JSON.parse(body));
}
function manifest(providerId: string): ProviderManifest {
  const value = manifests.find((item) => item.provider.id === providerId);
  if (value === undefined) throw new Error(`Missing manifest ${providerId}`);
  return value;
}
function provider(value: ProviderManifest): Provider {
  return { ...value.provider, source_ids: value.sources.map((source) => source.id) };
}
async function parsed(
  providerId: string,
  path: string,
  sourceId?: string,
  transform?: (body: string) => string,
): Promise<ProviderModel[]> {
  const value = manifest(providerId);
  const source =
    sourceId === undefined
      ? value.sources[0]
      : value.sources.find((candidate) => candidate.id === sourceId);
  if (source === undefined) throw new Error(`Missing source for ${providerId}`);
  const fixtureBody = await fixture(path);
  const body = transform?.(fixtureBody) ?? fixtureBody;
  return parseSource({
    provider: provider(value),
    source,
    body,
    observedAt,
  }).models;
}
function openAiModel(id: string, tasks: ModelTask[], name = id): ProviderModel {
  return {
    ...baseModel({
      providerId: "openai",
      id,
      name,
      sourceId: "openai-models",
      observedAt,
    }),
    tasks,
  };
}
function accountingBody(): string {
  return [
    "components:",
    "  schemas:",
    "    Response:",
    "      allOf:",
    "        - type: object",
    "          properties:",
    "            usage:",
    "              $ref: '#/components/schemas/ResponseUsage'",
    "            service_tier:",
    "              type: string",
    "    ResponseUsage:",
    "      type: object",
    "      properties:",
    "        input_tokens:",
    "          type: integer",
    "        input_tokens_details:",
    "          type: object",
    "          properties:",
    "            cached_tokens:",
    "              type: integer",
    "            cache_write_tokens:",
    "              type: integer",
    "        output_tokens:",
    "          type: integer",
    "    UsageWebSearchCallsResult:",
    "      properties:",
    "        num_requests:",
    "          type: integer",
    "    VideoResource:",
    "      properties:",
    "        seconds:",
    "          type: string",
  ].join("\n");
}
async function openAiModelPricing(
  path: string,
  catalogModels: ProviderModel[],
): Promise<ProviderModel[]> {
  const value = manifest("openai");
  const source = value.sources.find(({ id }) => id === "openai-overview");
  if (source === undefined) throw new Error("Missing OpenAI model-card pricing source");
  return parseSource({
    provider: provider(value),
    source,
    body: await fixture(path),
    observedAt,
    catalogModels,
  }).models;
}
describe("OpenAI adapters", () => {
  it("keeps supported endpoints when a card publishes only an effort rejection", async () => {
    const models = await parsed("openai", "openai/catalog.json", "openai-models", (body) => {
      const bundle = linkedBundle(body);
      for (const document of bundle.documents)
        document.body = document.body.replace(
          "Reasoning.effort supports: none, low, medium, and high.",
          "\n\nThe API rejects requests that set reasoning effort to `brief`.",
        );
      return JSON.stringify(bundle);
    });
    const model = models.find((m) => m.model_id === "gpt-5.4");
    expect(model?.api_endpoints?.map(({ path }) => path)).toEqual(
      expect.arrayContaining(["v1/chat/completions", "v1/responses"]),
    );
    expect(model?.capability_details).toBeUndefined();
  });
  it("reads an explicit maximum input separately and leaves conflicting values unknown", async () => {
    const read = async (lines: string) => {
      const rows = await parsed("openai", "openai/catalog.json", "openai-models", (body) => {
        const bundle = linkedBundle(body);
        for (const page of bundle.documents)
          page.body = page.body.replace(
            "- 128,000 max output tokens",
            lines + "\n- 128,000 max output tokens",
          );
        return JSON.stringify(bundle);
      });
      return rows.find((m) => m.model_id === "gpt-5.4")?.limits;
    };
    const line = "- Maximum input tokens: 922,000";
    expect(await read(line + "\n- Notes about the context window and max output tokens")).toEqual({
      context_tokens: 1050000,
      max_input_tokens: 922000,
      max_output_tokens: 128000,
    });
    expect((await read(line + "\n- Maximum input tokens: 10"))?.max_input_tokens).toBeUndefined();
  });

  it("joins cache mode semantics only to the exact documented Responses example", async () => {
    const guide = await fixture("openai/cache-modes.md");
    const parse = (content: string) =>
      parsed("openai", "openai/catalog.json", "openai-models", (body) => {
        const bundle = linkedBundle(body);
        bundle.documents.push({
          url: "https://developers.openai.com/api/docs/guides/prompt-caching.md",
          body: content,
        });
        return JSON.stringify(bundle);
      });
    const modes = (models: ProviderModel[]) =>
      models.flatMap((model) =>
        (model.capability_details ?? []).flatMap((group) =>
          group.statements.flatMap((statement) =>
            statement.kind === "prompt_cache"
              ? [[model.model_id, statement.mode, statement.applicability]]
              : [],
          ),
        ),
      );
    expect(modes(await parse(guide))).toEqual([
      [
        "gpt-5.4",
        "implicit",
        {
          interface: "OpenAI Responses API",
          condition: "Provider-selected eligible prefix breakpoints",
          endpoint: "v1/responses",
        },
      ],
      [
        "gpt-5.4",
        "explicit",
        {
          interface: "OpenAI Responses API",
          parameter: "prompt_cache_options.mode",
          condition: "Caller-selected prefix breakpoints",
          endpoint: "v1/responses",
        },
      ],
    ]);
    for (const invalid of [
      guide.replace("Responses API request", "Chat Completions request"),
      guide.replace("Explicit breakpoints | Supported", "Explicit breakpoints | Not supported"),
      guide.replace('"model": "gpt-5.4"', '"model": "foreign"'),
    ]) {
      const models = await parse(invalid);
      expect(modes(models)).toEqual([]);
      expect(
        models.some((m) => m.capability_details?.some((g) => g.claim === "responses_effort")),
      ).toBe(true);
    }
  });

  it("binds native effort options and explicit defaults to the owning card and API", async () => {
    const parse = (list: string, route = "Supported") =>
      parsed("openai", "openai/catalog.json", "openai-models", (body) =>
        body
          .replace("none, low, medium, and high.", list)
          .replace(
            "Responses | `v1/responses` | Supported",
            `Responses | \`v1/responses\` | ${route}`,
          ),
      );
    const records = await parse("brief, balanced (default) and deep.");
    expect(
      records.find(({ model_id }) => model_id === "gpt-5.4")?.capability_details?.[0]?.statements,
    ).toEqual([
      {
        kind: "reasoning_effort",
        scope: "OpenAI Responses API (reasoning.effort)",
        applicability: {
          interface: "OpenAI Responses API",
          parameter: "reasoning.effort",
          endpoint: "v1/responses",
        },
        supported_values: ["brief", "balanced", "deep"],
        default_value: "balanced",
      },
    ]);
    expect(
      records.find(({ model_id }) => model_id === "gpt-5.4-2026-03-05")?.capability_details,
    ).toBeUndefined();
    for (const records of [
      await parse("low, high where available."),
      await parse("low (default), high (default)."),
      await parse("low, high.", "Not supported"),
    ]) {
      const model = records.find(({ model_id }) => model_id === "gpt-5.4");
      expect(model?.limits.context_tokens).toBe(1050000);
      expect(model?.capability_details).toBeUndefined();
    }
  });

  it("retains the actual Chat served tier as a commercial input without invocation wiring", async () => {
    const value = manifest("openai");
    const source = value.sources.find(({ id }) => id === "openai-accounting");
    if (source === undefined) throw new Error("Missing OpenAI accounting source");
    const owned = await fixture("openai/invocation-chat-tier.yaml");
    const parse = (body: string) =>
      parseSource({
        provider: provider(value),
        source,
        observedAt,
        body: `${body}\n${accountingBody().split("\n").slice(2).join("\n")}`,
      }).pricing_inputs ?? [];
    expect(parse(owned)).toContainEqual(
      expect.objectContaining({
        key: "chat.served_service_tier",
        channel: "response",
        locator: { kind: "json_pointer", value: "/service_tier" },
        availability: "terminal_only",
      }),
    );
    for (const changed of [
      owned.replace("CreateChatCompletionResponse:", "CreateChatCompletionRequest:"),
      owned.replace("        service_tier:", "        requested_tier:"),
      owned.replace("- type: string\n", "- type: integer\n"),
    ]) {
      const inputs = parse(changed);
      expect(inputs.some(({ key }) => key === "chat.served_service_tier")).toBe(false);
      expect(inputs.some(({ key }) => key === "responses.served_service_tier")).toBe(true);
    }
  });
  it.each([
    ["1", "2", "3"],
    ["3", "2", "1"],
    ["2", "3", "1"],
  ])(
    "preserves every same-page conflict through canonical assembly (%s, %s, %s)",
    (first, second, third) => {
      const value = manifest("openai");
      const source = value.sources.find(({ id }) => id === "openai-pricing");
      const overview = value.sources.find(({ id }) => id === "openai-overview");
      if (source === undefined || overview === undefined) throw new Error("Missing OpenAI source");
      const card = {
        ...openAiModel("gpt-test", ["text_generation"]),
        price_facts: [
          publishedRate("input_text", "0.5", "million_tokens", overview.id, "1M tokens", {
            service_tier: "standard",
          }),
        ],
      };
      const modelsSource = parseSource({
        provider: provider(value),
        source,
        observedAt,
        catalogModels: [card],
        body: [
          "Flagship models",
          "Standard",
          "| Model | Short context input | Short context output |",
          "| --- | --- | --- |",
          ...[first, second, third].map((amount) => `| gpt-test | $${amount} | $100 |`),
        ].join("\n"),
      });
      const models = modelsSource.models;
      const partition = assembleParsedProviderPricing(
        "openai",
        observedAt,
        [
          { source: overview, models: [card] },
          { source, ...modelsSource },
        ],
        models,
      );
      const terms = partition?.books[0]?.offers.find(
        ({ offer_key }) => offer_key === "sync",
      )?.terms;
      const input = terms?.find(({ term_key }) => term_key === "input_text");
      if (input?.kind !== "rate") throw new Error("Missing input rate");
      expect(input.variants).toHaveLength(1);
      expect(input.variants[0]).toMatchObject({
        price: { value: { numerator: "1", denominator: "2000000" } },
        applicability: {
          any_of: [
            {
              all_of: expect.arrayContaining([
                expect.objectContaining({
                  kind: "decimal_range",
                  dimension: { namespace: "kmodels", value: "context_tokens" },
                  lower: { inclusive: true, value: "272001" },
                }),
              ]),
            },
          ],
        },
      });
      expect(
        input.raw_variants
          .filter(({ reason }) => reason === "conflicting_values")
          .flatMap(({ observations }) => observations.map(({ raw }) => raw.amount))
          .sort((left, right) => String(left).localeCompare(String(right))),
      ).toEqual(["1", "2", "3"]);
      expect(terms?.find(({ term_key }) => term_key === "output_text")).toMatchObject({
        kind: "rate",
        variants: [expect.anything()],
      });
    },
  );
  it.each([
    [
      "wrong scalar type",
      (body: string) =>
        body.replace(
          "input_tokens:\n          type: integer",
          "input_tokens:\n          type: string",
        ),
    ],
    [
      "nested counter lookalike",
      (body: string) =>
        body.replace(
          "        input_tokens:\n          type: integer",
          "        details:\n          properties:\n            input_tokens:\n              type: integer",
        ),
    ],
    [
      "duplicate counter",
      (body: string) =>
        body.replace(
          "        input_tokens:\n          type: integer",
          "        input_tokens:\n          type: integer\n        input_tokens:\n          type: string",
        ),
    ],
    [
      "detached usage schema",
      (body: string) =>
        body.replace("#/components/schemas/ResponseUsage", "#/components/schemas/MissingUsage"),
    ],
    [
      "duplicate schema",
      (body: string) =>
        body +
        "\n    ResponseUsage:\n      properties:\n        input_tokens:\n          type: integer",
    ],
    [
      "conflicting union type",
      (body: string) =>
        body.replace(
          "input_tokens:\n          type: integer",
          "input_tokens:\n          anyOf:\n            - type: integer\n            - type: string",
        ),
    ],
    [
      "cyclic reference",
      (body: string) =>
        body.replace("#/components/schemas/ResponseUsage", "#/components/schemas/Response"),
    ],
  ])("rejects accounting drift: %s", (_name, change) => {
    const value = manifest("openai");
    const source = value.sources.find(({ id }) => id === "openai-accounting");
    if (source === undefined) throw new Error("Missing OpenAI accounting source");
    const parse = (body: string) =>
      parseSource({
        provider: provider(value),
        source,
        body,
        observedAt,
        catalogModels: [openAiModel("gpt-test", ["text_generation"])],
      }).pricing_inputs ?? [];
    expect(parse(accountingBody()).some(({ key }) => key === "responses.usage.input_tokens")).toBe(
      true,
    );
    const inputs = parse(change(accountingBody()));
    expect(inputs.some(({ key }) => key === "responses.usage.input_tokens")).toBe(false);
    expect(inputs.some(({ key }) => key === "responses.generated_seconds")).toBe(true);
  });
  it.each([
    ["unreviewed table", "| Model | Future input |\n| --- | --- |\n| gpt-new | $2 |"],
    [
      "unpriced row",
      "| Model | Short context input | Short context output |\n| --- | --- | --- |\n| gpt-new | - | - |",
    ],
  ])("does not create a pricing-only identity from an %s", (_name, table) => {
    const value = manifest("openai");
    const source = value.sources.find(({ id }) => id === "openai-pricing");
    if (source === undefined) throw new Error("Missing OpenAI pricing source");
    expect(
      () =>
        parseSource({
          provider: provider(value),
          source,
          body: `Flagship models\n${table}`,
          observedAt,
          catalogModels: [],
        }).models,
    ).toThrow("no admitted facts");
  });
  it("retains supported facts without adding identities from an unrelated price table", () => {
    const value = manifest("openai");
    const source = value.sources.find(({ id }) => id === "openai-pricing");
    if (source === undefined) throw new Error("Missing OpenAI pricing source");
    const models = parseSource({
      provider: provider(value),
      source,
      observedAt,
      catalogModels: [],
      body: "Flagship models\n| Model | Short context input | Short context output |\n| --- | --- | --- |\n| gpt-priced | $2 | $3 |\n\n| Model | Future input |\n| --- | --- |\n| gpt-new | $4 |",
    }).models;
    expect(models.map(({ model_id }) => model_id)).toEqual(["gpt-priced"]);
  });
  it("calculates eligible container sessions using unchanged per-minute prices and the published minimum", async () => {
    const value = manifest("openai");
    const source = value.sources.find(({ id }) => id === "openai-pricing");
    if (source === undefined) throw new Error("Missing OpenAI pricing source");
    const pricing = (await fixture("openai/pricing.md")).replace(
      "Tools\n",
      "Tools\n\nEligible container sessions will be billed by the minute, with a 5-minute minimum per session.\n",
    );
    const changelog = await fixture("openai/container-billing.md");
    const catalogModels = [openAiModel("gpt-5", ["text_generation"])];
    const modelsSource = parseSource({
      provider: provider(value),
      source,
      body: JSON.stringify({
        index: { url: source.url, body: pricing },
        documents: [
          { url: "https://developers.openai.com/api/docs/changelog.md", body: changelog },
        ],
      }),
      observedAt,
      catalogModels,
    });
    const models = modelsSource.models;
    const minuteFact = modelsSource.commercial_facts
      ?.find(({ resource_key }) => resource_key === "containers")
      ?.price_facts.find(({ unit }) => unit === "minute");
    if (minuteFact === undefined) throw new Error("Missing source minute rate");
    minuteFact.raw_unit = "per minute; minimum 999 minutes per session";
    const partition = assembleParsedProviderPricing(
      "openai",
      observedAt,
      [{ source, ...modelsSource }],
      models,
      value.pricingCategoricalLabels,
    );
    validateParsedPricing(value, source, models, partition);
    const book = partition?.books.find(({ book_key }) => book_key === "service:containers");
    expect(
      book?.offers.flatMap(({ terms }) => terms.filter((term) => term.kind === "raw")),
    ).toEqual([]);
    const minute = book?.offers
      .flatMap(({ terms }) => terms.flatMap((term) => (term.kind === "rate" ? term.variants : [])))
      .find(
        (variant) =>
          variant.price.value.numerator === "1" && variant.price.value.denominator === "40000",
      );
    if (minute === undefined) throw new Error("Missing one-GiB minute rate");
  });
  it.each([
    "changed-minimum",
    "equal",
    "conflicting-page",
    "conflicting-date",
    "unknown-page",
    "invalid-date",
    "missing-page",
    "missing-companion",
    "outside-tools",
    "unknown-companion",
  ] as const)("contains container billing declaration drift: %s", async (scenario) => {
    const value = manifest("openai");
    const source = value.sources.find(({ id }) => id === "openai-pricing");
    if (source === undefined) throw new Error("Missing OpenAI pricing source");
    let quote =
      "Eligible container sessions will be billed by the minute, with a 5-minute minimum per session.";
    let changelog = await fixture("openai/container-billing.md");
    switch (scenario) {
      case "changed-minimum":
        quote = quote.replace("5-minute", "7-minute");
        changelog = changelog.replace("5-minute", "7-minute");
        break;
      case "equal":
        quote += `\n${quote}`;
        changelog += `\n${changelog}`;
        break;
      case "conflicting-page":
        quote += `\n${quote.replace("5-minute", "7-minute")}`;
        break;
      case "conflicting-date":
        changelog += `\n${changelog.replace("Starting June 2", "Starting July 2")}`;
        break;
      case "unknown-page":
        quote = quote.replace("5-minute", "several-minute");
        break;
      case "invalid-date":
        changelog = changelog.replace("Starting June 2", "Starting February 30");
        break;
      case "missing-page":
        quote = "";
        break;
      case "missing-companion":
        changelog = "";
        break;
      case "outside-tools":
        break;
      case "unknown-companion":
        changelog = changelog.replace("will remain the same", "is subject to a separate agreement");
        break;
    }
    const body = await fixture("openai/pricing.md");
    const pricing =
      scenario === "outside-tools"
        ? `${body}\n${quote}`
        : body.replace("Tools\n", `Tools\n\n${quote}\n`);
    const result = parseSource({
      provider: provider(value),
      source,
      observedAt,
      catalogModels: [],
      body: JSON.stringify({
        index: { url: source.url, body: pricing },
        documents:
          changelog.length === 0
            ? []
            : [{ url: "https://developers.openai.com/api/docs/changelog.md", body: changelog }],
      }),
    });
    const partition = assembleParsedProviderPricing(
      "openai",
      observedAt,
      [{ source, ...result }],
      result.models,
      value.pricingCategoricalLabels,
    );
    validateParsedPricing(value, source, result.models, partition);
    const terms =
      partition?.books
        .find(({ book_key }) => book_key === "service:containers")
        ?.offers.flatMap(({ terms }) => terms) ?? [];
    const minute = terms
      .flatMap((term) => (term.kind === "rate" ? term.variants : []))
      .find(({ price }) => price.value.numerator === "1" && price.value.denominator === "40000");
    if (scenario === "changed-minimum" || scenario === "equal") {
      if (minute === undefined) throw new Error("Missing container minute rate");
      expect(terms.some((term) => term.kind === "raw")).toBe(false);
    } else {
      expect(minute).toBeUndefined();
      expect(terms).toContainEqual(
        expect.objectContaining({ kind: "raw", term_key: "billing-minimum" }),
      );
    }
    expect(partition?.books.some(({ book_key }) => book_key === "model:openai/gpt-5.4")).toBe(true);
  });
  it("combines the complete model index with rich model pages", async () => {
    const models = await parsed("openai", "openai/catalog.json");
    const model = models.find((candidate) => candidate.model_id === "gpt-5.4");
    const embedding = models.find((candidate) => candidate.model_id === "text-embedding-3-large");
    expect({
      name: model?.name,
      tasks: model?.tasks,
      endpoints: model?.api_endpoints,
      aliases: model?.aliases,
      context: model?.limits.context_tokens,
      output: model?.limits.max_output_tokens,
      modalities: model?.modalities,
      capabilities: model?.capabilities,
      status: model?.status,
      embedding_type: embedding?.tasks,
      embedding_output: embedding?.modalities.output,
    }).toEqual({
      name: "GPT-5.4",
      tasks: ["text_generation"],
      endpoints: [
        { name: "Chat Completions", path: "v1/chat/completions" },
        { name: "Responses", path: "v1/responses" },
        { name: "Assistants", path: "v1/assistants" },
        { name: "Batch", path: "v1/batch" },
      ],
      aliases: ["gpt-5.4-2026-03-05"],
      context: 1050000,
      output: 128000,
      modalities: { input: ["text", "image"], output: ["text"] },
      capabilities: {
        reasoning: true,
        tool_call: true,
        structured_output: true,
        streaming: true,
        batch: true,
        prompt_cache: true,
        fine_tuning: false,
        citations: "unknown",
        code_execution: true,
        context_management: "unknown",
        effort_control: true,
        computer_use: true,
      },
      status: "active",
      embedding_type: ["embeddings"],
      embedding_output: ["embedding"],
    });
    expect(model?.pricing_state).toBe("unknown");
  });
  it("uses a numeric cached-input rate as positive prompt-cache evidence", async () => {
    const models = await parsed("openai", "openai/catalog.json", undefined, (body) => {
      const bundle = linkedBundle(body);
      const embedding = bundle.documents.find(({ url }) => url.includes("text-embedding-3-large"));
      if (embedding === undefined) throw new Error("Missing OpenAI model fixture");
      embedding.body += "\n\n| Cached input | $0.02 | 1M tokens |";
      return JSON.stringify(bundle);
    });
    expect(
      models.find(({ model_id }) => model_id === "text-embedding-3-large")?.capabilities
        .prompt_cache,
    ).toBe(true);
  });
  it("keeps card-local pricing in a separately replaceable HTML overlay", async () => {
    const catalog = await parsed("openai", "openai/catalog.json");
    const availability: NonNullable<ProviderModel["availability"]> = [
      { region: "United States", deployment_type: "regional_processing" },
    ];
    const eligibleCatalog = catalog.map((model) =>
      model.model_id === "gpt-5.4"
        ? {
            ...model,
            release_date: "2026-03-05",
            availability,
          }
        : model,
    );
    const models = await openAiModelPricing("openai/pricing-catalog.json", eligibleCatalog);
    const model = models.find((candidate) => candidate.model_id === "gpt-5.4");
    expect(
      model?.price_facts.find(
        (rate) =>
          rate.meter === "cache_write_text" && rate.conditions.context_min_tokens === undefined,
      )?.price,
    ).toBe("3.125");
    expect(
      model?.price_facts.find(
        (rate) => rate.meter === "input_text" && rate.conditions.context_min_tokens === 272001,
      )?.price,
    ).toBe("5");
    expect(
      model?.price_facts.find(
        (rate) => rate.meter === "cache_read_text" && rate.conditions.context_min_tokens === 272001,
      )?.price,
    ).toBe("0.5");
    expect(
      new Set(model?.price_facts.map(({ conditions }) => conditions.deployment_scope)),
    ).toEqual(new Set(["global_processing"]));
  });
  it("accepts explicit cache writes, long-context cache rates, and live session cards", async () => {
    const models = await openAiModelPricing("openai/current-price-cards.json", [
      openAiModel("gpt-6-sol", ["text_generation"]),
      openAiModel("gpt-live-1", ["speech_to_speech"]),
    ]);
    const sol = models.find(({ model_id }) => model_id === "gpt-6-sol");
    expect(sol?.price_facts).toHaveLength(8);
    expect(sol?.price_facts.filter(({ meter }) => meter === "cache_write_text")).toMatchObject([
      { price: "2.50", conditions: { service_tier: "standard" } },
      { price: "5", conditions: { service_tier: "standard", context_min_tokens: 272001 } },
    ]);
    expect(models.find(({ model_id }) => model_id === "gpt-live-1")?.price_facts).toMatchObject([
      { meter: "session_runtime", price: "0.05", unit: "minute" },
    ]);
  });
  it("extracts OpenAI pricing inputs independently from the rate source", () => {
    const value = manifest("openai");
    const source = value.sources.find(({ id }) => id === "openai-accounting");
    if (source === undefined || source.extractor.kind !== "openai-accounting")
      throw new Error("Missing OpenAI accounting source");
    const findings: SourceContractEvidence[] = [];
    const parsed = parseSource({
      provider: provider(value),
      source,
      body: [
        "components:",
        "  schemas:",
        "    Response:",
        "      properties:",
        "        usage:",
        "          $ref: '#/components/schemas/ResponseUsage'",
        "    ResponseUsage:",
        "      properties:",
        "        input_tokens:",
        "          type: integer",
        "        input_tokens_details:",
        "          properties:",
        "            cached_tokens:",
        "              type: integer",
        "            cache_write_tokens:",
        "              type: integer",
        "        output_tokens:",
        "          type: integer",
        "    UsageWebSearchCallsResult:",
        "      properties:",
        "        num_requests:",
        "          type: integer",
      ].join("\n"),
      observedAt,
      onContractFinding: (finding) => findings.push(finding),
    });
    expect(parsed.models).toEqual([]);
    expect(parsed.pricing_inputs?.map(({ key }) => key)).toEqual([
      "responses.usage.cache_write_tokens",
      "responses.usage.cached_input_tokens",
      "responses.usage.input_tokens",
      "responses.usage.output_tokens",
    ]);
    expect(findings).not.toEqual([]);
  });
  it("distinguishes the standard and batch views behind a price-tier selector", async () => {
    const model = (
      await openAiModelPricing("openai/batch-catalog.json", [
        openAiModel("o3", ["text_generation"]),
      ])
    )[0];
    expect(
      model?.price_facts.map(({ meter, price, conditions }) => ({ meter, price, conditions })),
    ).toEqual([
      {
        meter: "input_text",
        price: "2.00",
        conditions: { service_tier: "standard" },
      },
      {
        meter: "output_text",
        price: "8.00",
        conditions: { service_tier: "standard" },
      },
      {
        meter: "input_text",
        price: "1.00",
        conditions: { service_tier: "batch" },
      },
      {
        meter: "output_text",
        price: "4.00",
        conditions: { service_tier: "batch" },
      },
    ]);
  });
  it("publishes an explicitly free hosted moderation offer as free", async () => {
    const value = manifest("openai");
    const pricingSource = value.sources.find(({ id }) => id === "openai-overview");
    if (pricingSource === undefined) throw new Error("Missing OpenAI model-card pricing source");
    const fixtureBundle = z
      .object({
        documents: z.array(z.object({ url: z.string(), body: z.string() })),
      })
      .parse(JSON.parse(await fixture("openai/pricing-catalog.json")));
    const template = fixtureBundle.documents.find(({ url }) =>
      url.endsWith("/text-embedding-3-large"),
    );
    if (template === undefined) throw new Error("Missing OpenAI model template");
    const body = JSON.stringify({
      index: {
        url: "https://developers.openai.com/api/docs/models/all",
        body: '<main><a href="/api/docs/models/omni-moderation-latest">Moderation</a></main>',
      },
      documents: [
        {
          url: "https://developers.openai.com/api/docs/models/omni-moderation-latest",
          body: template.body
            .replace(/<section><div>Pricing<\/div>.*?<\/section>/s, "")
            .replaceAll("text-embedding-3-large", "omni-moderation-latest")
            .replace(
              "Most capable embedding model",
              "free models designed to detect harmful content",
            )
            .replace("Embeddings</div><div>v1/embeddings", "Moderation</div><div>v1/moderations"),
        },
      ],
    });
    const [model] = parseSource({
      provider: provider(value),
      source: pricingSource,
      body,
      observedAt,
      catalogModels: [openAiModel("omni-moderation-latest", ["moderation"], "Moderation")],
    }).models;
    expect(model).toMatchObject({
      model_id: "omni-moderation-latest",
      tasks: ["moderation"],
      pricing_state: "free",
      price_facts: [],
    });
  });
  it("extracts exact regional-processing model and endpoint support", async () => {
    const value = manifest("openai");
    const configured = value.sources.find(({ id }) => id === "openai-data-residency");
    if (configured === undefined || configured.extractor.kind !== "openai-data-residency")
      throw new Error("Missing OpenAI data-residency source");
    const source = configured;
    const models = parseSource({
      provider: provider(value),
      source,
      body: await fixture("openai/data-residency.md"),
      observedAt,
    }).models;
    expect(models.find(({ model_id }) => model_id === "gpt-4o-2024-11-20")).toMatchObject({
      tasks: ["text_generation"],
      api_endpoints: [
        { name: "Chat Completions", path: "v1/chat/completions" },
        { name: "Responses", path: "v1/responses" },
      ],
      availability: [
        { region: "Europe (EEA + Switzerland)", deployment_type: "regional_processing" },
        { region: "United States", deployment_type: "regional_processing" },
      ],
    });
    expect(models.find(({ model_id }) => model_id === "gpt-5.2-2025-12-11")?.availability).toEqual([
      { region: "Europe (EEA + Switzerland)", deployment_type: "regional_processing" },
      { region: "United Arab Emirates", deployment_type: "regional_processing" },
      { region: "United States", deployment_type: "regional_processing" },
    ]);
    expect(models.find(({ model_id }) => model_id === "gpt-4o-tts")).toMatchObject({
      tasks: ["speech_synthesis"],
      api_endpoints: [{ name: "Speech generation", path: "v1/audio/speech" }],
    });
  });
  it("recognizes Decisions regional support without assigning text-generation pricing", async () => {
    const value = manifest("openai");
    const source = value.sources.find(({ id }) => id === "openai-data-residency");
    if (source === undefined) throw new Error("Missing residency source");
    const findings: SourceContractEvidence[] = [];
    const models = parseSource({
      provider: provider(value),
      source,
      observedAt,
      body: (await fixture("openai/data-residency.md")).replace(
        "| `Code Interpreter tool`",
        "| `/v1/decisions` | Decisions | All listed regions | United States, Europe (EEA + Switzerland) | `gpt-6-luna` | None | Regional processing supported. |\n| `Code Interpreter tool`",
      ),
      onContractFinding: (finding) => findings.push(finding),
    }).models;
    expect(models.find(({ model_id }) => model_id === "gpt-6-luna")).toMatchObject({
      tasks: ["classification"],
      api_endpoints: [{ name: "Decisions", path: "v1/decisions" }],
      price_facts: [],
    });
    expect(findings).toEqual([]);
  });
  it("preserves the CSAM moderation endpoint without inferring unspecified regions", async () => {
    const value = manifest("openai");
    const source = value.sources.find(({ id }) => id === "openai-data-residency");
    if (source === undefined) throw new Error("Missing residency source");
    const findings: SourceContractEvidence[] = [];
    const body = (await fixture("openai/data-residency.md")).replace(
      "| `Code Interpreter tool`",
      "| `/v1/moderations` (CSAM classifier) | Moderation | Not specified | Not specified | `omni-moderation-csam-latest` | — | — |\n| `Code Interpreter tool`",
    );
    const models = parseSource({
      provider: provider(value),
      source,
      body,
      observedAt,
      onContractFinding: (finding) => findings.push(finding),
    }).models;
    const classification = models.find(
      ({ model_id }) => model_id === "omni-moderation-csam-latest",
    );
    expect(classification?.api_endpoints).toEqual([{ name: "Moderation", path: "v1/moderations" }]);
    expect(classification?.availability ?? []).toEqual([]);
    expect(findings).toEqual([]);
  });
  it("keeps independently scoped regional exception groups separate", async () => {
    const value = manifest("openai");
    const source = value.sources.find(({ id }) => id === "openai-data-residency");
    if (!source) throw new Error("Missing residency source");
    const body = await fixture("openai/regional-modes.md");
    const parse = (body: string) =>
      parseSource({ provider: provider(value), source, body, observedAt }).models;
    const regions = (models: ProviderModel[], id: string) =>
      models.find(({ model_id }) => model_id === id)?.availability?.map(({ region }) => region);
    const models = parse(body);
    expect(regions(models, "gpt-6.1-sol")).toEqual(["Europe (EEA + Switzerland)", "United States"]);
    expect(regions(models, "gpt-6-luna")).toEqual([
      "Australia",
      "Europe (EEA + Switzerland)",
      "India",
      "Japan",
      "United States",
    ]);
    expect(regions(models, "gpt-5.6-luna")).toEqual([
      "Europe (EEA + Switzerland)",
      "United Arab Emirates",
      "United States",
    ]);
    const changed = parse(
      body.replace(
        "Australia, India, Japan: `gpt-6-luna`",
        "Australia, India, Japan: `unknown-model`",
      ),
    );
    expect(regions(changed, "gpt-6-luna")).toEqual(["Europe (EEA + Switzerland)", "United States"]);
    expect(regions(changed, "gpt-5.6-luna")).toEqual(regions(models, "gpt-5.6-luna"));
  });
  it("takes the earliest exact model release from changelog feature entries", async () => {
    const value = manifest("openai");
    const source = value.sources.find(({ id }) => id === "openai-changelog");
    if (source === undefined || source.extractor.kind !== "openai-changelog")
      throw new Error("Missing OpenAI changelog source");
    const catalogModels = [
      openAiModel("gpt-5.4", ["text_generation"]),
      openAiModel("gpt-5.4-pro", ["text_generation"]),
      openAiModel("gpt-5.6-sol", ["text_generation"]),
      openAiModel("gpt-image-2", ["image_generation"]),
    ];
    const models = parseSource({
      provider: provider(value),
      source,
      body: await fixture("openai/changelog.md"),
      observedAt,
      catalogModels,
    }).models;
    expect(models.map(({ model_id, release_date }) => ({ model_id, release_date }))).toEqual([
      { model_id: "gpt-5.4", release_date: "2026-03-05" },
      { model_id: "gpt-5.4-pro", release_date: "2026-03-05" },
      { model_id: "gpt-5.6-sol", release_date: "2026-07-09" },
      { model_id: "gpt-image-2", release_date: "2026-04-21" },
    ]);
  });
  it.each(["Full changelog", "Changelog"])("reads nested dates only from ## %s", (section) => {
    const value = manifest("openai");
    const source = value.sources.find(({ id }) => id === "openai-changelog");
    if (!source) throw new Error("Missing OpenAI changelog");
    const parse = (day: string) => {
      const findings: SourceContractEvidence[] = [];
      const { models } = parseSource({
        provider: provider(value),
        source,
        observedAt,
        catalogModels: ["gpt-live-1.2", "gpt-6.3-astra"].map((id) => openAiModel(id, [])),
        body: [
          "# Changelog",
          "## What's new",
          "### Share live video in a voice session",
          "### December, 2026",
          "#### Dec 1",
          "Feature · Model: gpt-live-1.2",
          `## ${section}`,
          "### December, 2026",
          "#### Dec 18",
          "Feature · Model: gpt-live-1.2 · API: v1/live/sessions",
          day,
          "Feature · Model: gpt-6.3-astra · API: v1/responses · API: v1/chat/completions",
          "## Related updates",
          "### December, 2026",
          "#### Dec 2",
          "Feature · Model: gpt-live-1.2",
        ].join("\n\n"),
        onContractFinding: (finding) => findings.push(finding),
      });
      return {
        dates: models.map(({ model_id, release_date }) => [model_id, release_date]),
        diagnostics: findings.flatMap(({ diagnostics }) => diagnostics.map(({ path }) => path)),
      };
    };
    expect(parse("#### Dec 11")).toEqual({
      dates: [
        ["gpt-6.3-astra", "2026-12-11"],
        ["gpt-live-1.2", "2026-12-18"],
      ],
      diagnostics: [],
    });
    expect(parse("#### Nov 11")).toEqual({
      dates: [["gpt-live-1.2", "2026-12-18"]],
      diagnostics: ["/changelog/day"],
    });
  });
  it("dates the complete explicit family launch list under its own Feature entry", () => {
    const value = manifest("openai");
    const source = value.sources.find(({ id }) => id === "openai-changelog");
    if (!source) throw new Error("Missing OpenAI changelog");
    const link = (id: string) => `[\`${id}\`](https://developers.openai.com/api/docs/models/${id})`;
    const launch = `Released Example family of models in the API, including ${link("a")}, and ${link("b")}.`;
    const ids = ["a", "b", "anchor"];
    const parse = (header: string, paragraph: string) =>
      parseSource({
        provider: provider(value),
        source,
        observedAt,
        catalogModels: ids.map((id) => openAiModel(id, [])),
        body: [
          "## August, 2025",
          "### Aug 8",
          "Feature · Model: anchor",
          "### Aug 7",
          header,
          "",
          paragraph,
        ].join("\n"),
      }).models.map(({ model_id, release_date }) => [model_id, release_date]);
    expect(parse("Feature · API: v1/responses", launch)).toEqual([
      ["a", "2025-08-07"],
      ["anchor", "2025-08-08"],
      ["b", "2025-08-07"],
    ]);
    expect(parse("Update", launch)).toEqual([["anchor", "2025-08-08"]]);
    expect(parse("Feature", launch.replace("/models/b)", "/models/other)"))).toEqual([
      ["anchor", "2025-08-08"],
    ]);
  });
  it("preserves positive and negative tool support on the exact announced interfaces", () => {
    const value = manifest("openai");
    const source = value.sources.find(({ id }) => id === "openai-changelog");
    if (!source) throw new Error("Missing OpenAI changelog");
    const link = (id: string) => `[${id}](https://developers.openai.com/api/docs/models/${id})`;
    const announcement = (ids: string[]) =>
      parseSource({
        provider: provider(value),
        source,
        observedAt,
        catalogModels: ["a", "b", "sibling"].map((id) => openAiModel(id, ["text_generation"])),
        body: [
          "## August, 2025",
          "### Aug 8",
          "Feature · Model: sibling",
          ids.map(link).join(" and ") +
            ". Both models support the Responses API and Chat Completions. Tool calling requires the Responses API.",
        ].join("\n"),
      }).models;
    const pair = announcement(["a", "b"]);
    for (const id of ["a", "b"])
      expect(pair.find((m) => m.model_id === id)?.capability_details?.[0]?.statements).toEqual([
        expect.objectContaining({
          kind: "capability_support",
          capability: "tool_call",
          applicability: { interface: "Responses", endpoint: "v1/responses" },
          supported: true,
        }),
        expect.objectContaining({
          kind: "capability_support",
          capability: "tool_call",
          applicability: { interface: "Chat Completions", endpoint: "v1/chat/completions" },
          supported: false,
        }),
      ]);
    expect(pair.find((m) => m.model_id === "sibling")?.capability_details).toBeUndefined();
    expect(announcement(["a", "a"]).some((m) => m.capability_details)).toBe(false);
  });
  it("dates exact model launches from release statements without inheriting family or feature dates", () => {
    const value = manifest("openai");
    const source = value.sources.find(({ id }) => id === "openai-changelog");
    if (!source) throw new Error("Missing OpenAI changelog");
    const ids = [
      "gpt-4o",
      "gpt-4o-2024-08-06",
      "o3",
      "o4-mini",
      "not-a-release",
      "wrong-family-2024-08-06",
      "regional-2024-08-06",
      "wrong-series-2024-08-06",
    ];
    const models = parseSource({
      provider: provider(value),
      source,
      observedAt,
      catalogModels: ids.map((id) => openAiModel(id, [])),
      body: [
        "## April, 2025",
        "### Apr 16",
        "Feature · API: v1/chat/completions · API: v1/responses",
        "",
        "Added two new o-series reasoning models, `o3` and `o4-mini`. They support tool use.",
        "## August, 2024",
        "### Aug 6",
        "Update",
        "Launched Structured Outputs.",
        "Released [gpt-4o-2024-08-06](https://developers.openai.com/api/docs/models/gpt-4o), our newest model in the gpt-4o series.",
        "Released [wrong-family-2024-08-06](https://developers.openai.com/api/docs/models/gpt-4o), our newest model in the gpt-4o series.",
        "Released [regional-2024-08-06](https://developers.openai.com/api/docs/models/regional), now available in Europe.",
        "Released [wrong-series-2024-08-06](https://developers.openai.com/api/docs/models/wrong-series), our newest model in the other series.",
        "GA release for [not-a-release](https://developers.openai.com/api/docs/models/not-a-release) fine-tuning.",
      ].join("\n"),
    }).models;
    expect(models.map(({ model_id, release_date }) => [model_id, release_date])).toEqual([
      ["gpt-4o-2024-08-06", "2024-08-06"],
      ["o3", "2025-04-16"],
      ["o4-mini", "2025-04-16"],
    ]);
  });
  it.each(["### Feb 30", "### Feb 0", "## Unreviewed date"])(
    "rejects changelog date drift without inheriting an older date (%s)",
    (heading) => {
      const value = manifest("openai");
      const source = value.sources.find(({ id }) => id === "openai-changelog");
      if (source === undefined) throw new Error("Missing OpenAI changelog");
      const models = parseSource({
        provider: provider(value),
        source,
        observedAt,
        catalogModels: [openAiModel("gpt-test", []), openAiModel("gpt-bad", [])],
        body: [
          "## February, 2026",
          "### Feb 1",
          "Feature · Model: gpt-test",
          heading,
          "Feature · Model: gpt-bad",
        ].join("\n"),
      }).models;
      expect(models.map(({ model_id, release_date }) => ({ model_id, release_date }))).toEqual([
        { model_id: "gpt-test", release_date: "2026-02-01" },
      ]);
    },
  );
  it("keeps reviewed residency facts when a row adds an unknown region", async () => {
    const value = manifest("openai");
    const source = value.sources.find(({ id }) => id === "openai-data-residency");
    if (source === undefined) throw new Error("Missing OpenAI data-residency source");
    let finding: SourceContractEvidence | undefined;
    const body = (await fixture("openai/data-residency.md")).replace(
      "United States, Europe (EEA + Switzerland)",
      "United States, Europe (EEA + Switzerland), Mars",
    );
    const models = parseSource({
      provider: provider(value),
      source,
      body,
      observedAt,
      onContractFinding: (value) => {
        finding = value;
      },
    }).models;
    expect(models.find(({ model_id }) => model_id === "gpt-4o-2024-11-20")?.availability).toEqual([
      { region: "Europe (EEA + Switzerland)", deployment_type: "regional_processing" },
      { region: "United States", deployment_type: "regional_processing" },
    ]);
    expect(finding).toMatchObject({ disposition: "accept_with_signal" });
  });
  it("fills missing prices, adds service tiers, and resolves source conflicts", async () => {
    const value = manifest("openai");
    const configured = value.sources.find(({ id }) => id === "openai-pricing");
    if (configured === undefined || configured.extractor.kind !== "openai-pricing")
      throw new Error("Missing OpenAI pricing source");
    const source = configured;
    const catalogSource = value.sources.find(({ id }) => id === "openai-models");
    if (catalogSource === undefined) throw new Error("Missing OpenAI catalog source");
    const catalog = parseSource({
      provider: provider(value),
      source: catalogSource,
      body: await fixture("openai/catalog.json"),
      observedAt,
    }).models;
    const pricingSource = value.sources.find(({ id }) => id === "openai-overview");
    if (pricingSource === undefined) throw new Error("Missing OpenAI model-card pricing source");
    const cardPricing = await openAiModelPricing("openai/pricing-catalog.json", catalog);
    const pricedCatalog = applyGroups(
      catalog,
      [{ source: pricingSource, models: cardPricing }],
      false,
    );
    const image = {
      ...baseModel({
        providerId: "openai",
        id: "gpt-image-2",
        name: "GPT Image 2",
        sourceId: "openai-models",
        observedAt,
      }),
      aliases: ["gpt-image-2-2026-04-21"],
      tasks: ["image_generation"],
    } satisfies ProviderModel;
    const transcribe = {
      ...baseModel({
        providerId: "openai",
        id: "gpt-transcribe",
        name: "GPT Transcribe",
        sourceId: "openai-models",
        observedAt,
      }),
      tasks: ["transcription"],
    } satisfies ProviderModel;
    const tokenTranscribe = {
      ...baseModel({
        providerId: "openai",
        id: "gpt-4o-transcribe",
        name: "GPT-4o Transcribe",
        sourceId: "openai-models",
        observedAt,
      }),
      tasks: ["transcription"],
      pricing_state: "numeric",
      price_facts: [
        publishedRate("input_audio", "2.5", "million_tokens", "openai-models", "per 1M tokens", {
          service_tier: "standard",
        }),
        publishedRate("output_audio", "10", "million_tokens", "openai-models", "per 1M tokens", {
          service_tier: "standard",
        }),
      ],
    } satisfies ProviderModel;
    const whisper = {
      ...baseModel({
        providerId: "openai",
        id: "whisper-1",
        name: "Whisper",
        sourceId: "openai-models",
        observedAt,
      }),
      tasks: ["transcription"],
    } satisfies ProviderModel;
    const pricingBody = (await fixture("openai/pricing.md")).replace(
      "reasoning models, including `gpt-5`)",
      "reasoning models, including `gpt-5`, `o-series`)",
    );
    const reconciliation: PricingReconciliationItem[] = [];
    const parsePricing = (body: string, reconcile = false) =>
      parseSource({
        provider: provider(value),
        source,
        body,
        observedAt,
        catalogModels: [...pricedCatalog, image, transcribe, tokenTranscribe, whisper],
        ...(reconcile ? { onPricingReconciliation: (item) => reconciliation.push(item) } : {}),
      });
    const parsedSource = parsePricing(pricingBody, true);
    const { models } = parsedSource;
    const gpt = models.find(({ model_id }) => model_id === "gpt-5.4");
    const imageRates = models.find(({ model_id }) => model_id === "gpt-image-2")?.price_facts;
    const transcribeRates = models.find(
      ({ model_id }) => model_id === "gpt-transcribe",
    )?.price_facts;
    expect(
      gpt?.price_facts.reduce<Record<string, number>>((counts, { conditions }) => {
        const tier = conditions.service_tier ?? "unknown";
        counts[tier] = (counts[tier] ?? 0) + 1;
        return counts;
      }, {}),
    ).toEqual({ standard: 6, batch: 6, flex: 6, fast: 3 });
    expect(imageRates).toHaveLength(10);
    expect(imageRates).toEqual(
      expect.arrayContaining([
        expect.objectContaining({
          meter: "output_image",
          price: "30.00",
          conditions: { service_tier: "standard" },
        }),
        expect.objectContaining({
          meter: "output_image",
          price: "15.00",
          conditions: { service_tier: "batch" },
        }),
      ]),
    );
    expect(transcribeRates).toEqual([
      expect.objectContaining({
        meter: "input_audio",
        price: "0.0045",
        unit: "minute",
        conditions: { service_tier: "standard" },
      }),
    ]);
    expect(models.find(({ model_id }) => model_id === "whisper-1")?.price_facts).toEqual([
      expect.objectContaining({ meter: "input_audio", price: "0.006", unit: "minute" }),
    ]);
    expect(models.find(({ model_id }) => model_id === "gpt-5-search-api")).toMatchObject({
      tasks: ["text_generation"],
      pricing_state: "numeric",
      price_facts: expect.arrayContaining([
        expect.objectContaining({ meter: "input_text", price: "1.25" }),
        expect.objectContaining({ meter: "output_text", price: "10.00" }),
      ]),
    });
    expect(models.find(({ model_id }) => model_id === "omni-moderation-latest")).toMatchObject({
      tasks: ["moderation"],
      pricing_state: "free",
      price_facts: [],
    });
    expect(reconciliation).toContainEqual({
      disposition: "normalized",
      reason_code: "provider_service_pricing_bound",
      sample: "File search",
    });
    expect(reconciliation).toContainEqual({
      disposition: "normalized",
      reason_code: "fine_tuned_inference_pricing_bound",
      sample: "gpt-4.1-2025-04-14",
    });
    expect(reconciliation).toContainEqual({
      disposition: "excluded",
      reason_code: "commercial_fact_outside_invocation_scope",
      sample: "File search",
    });
    const commercial = parsedSource.commercial_facts ?? [];
    expect(commercial).toEqual(
      expect.arrayContaining([
        expect.objectContaining({
          source_ref: "openai-pricing",
          resource_kind: "service",
          resource_key: "file-search",
          price_facts: [expect.objectContaining({ meter: "file_search" })],
        }),
        expect.objectContaining({
          source_ref: "openai-pricing",
          resource_kind: "service",
          resource_key: "fine-tuned-inference:gpt-4.1-2025-04-14",
        }),
        expect.objectContaining({
          resource_key: "containers",
          price_facts: expect.arrayContaining([
            expect.objectContaining({
              meter: "container_runtime",
              unit: "container_session",
              conditions: { capacity: "64 GiB" },
            }),
          ]),
        }),
        expect.objectContaining({
          resource_key: "fine-tuned-inference:o4-mini-2025-04-16",
          price_facts: expect.arrayContaining([expect.objectContaining({ meter: "input_text" })]),
        }),
      ]),
    );
    expect(
      commercial.some(({ resource_key }) =>
        ["vector-store-storage", "chatkit-storage"].includes(resource_key),
      ),
    ).toBe(false);
    expect(
      commercial
        .filter(({ resource_key }) => resource_key.startsWith("web-search"))
        .flatMap(({ price_facts }) => price_facts)
        .map(({ conditions }) => conditions.operation ?? "")
        .sort(compareUtf8),
    ).toEqual(["image", "preview_non_reasoning", "preview_reasoning", "search"]);
    expect(models.find(({ model_id }) => model_id === "gpt-4o-transcribe")?.price_facts).toEqual(
      expect.arrayContaining([
        expect.objectContaining({ meter: "input_audio", price: "2.50" }),
        expect.objectContaining({ meter: "output_audio", price: "10.00" }),
      ]),
    );
    const fineTunedFacts = commercial
      .filter(({ resource_key }) => resource_key === "fine-tuned-inference:o4-mini-2025-04-16")
      .flatMap(({ price_facts }) => price_facts);
    expect(fineTunedFacts).toHaveLength(12);
    expect(new Set(fineTunedFacts.map(({ conditions }) => conditions.account_eligibility))).toEqual(
      new Set(["default", "data_sharing"]),
    );
    const assembled = assembleParsedProviderPricing(
      "openai",
      observedAt,
      [{ source, ...parsedSource }],
      models,
    );
    const fineTuned = assembled?.books.find(
      ({ scope }) =>
        scope.kind === "provider_resource" &&
        scope.resource_key === "fine-tuned-inference:o4-mini-2025-04-16",
    );
    expect(fineTuned?.offers.map(({ offer_key }) => offer_key)).toEqual([
      "account:data_sharing",
      "account:default",
    ]);
    expect(
      fineTuned?.offers.flatMap(({ terms }) =>
        terms.flatMap((term) => (term.kind === "rate" ? term.variants : [])),
      ),
    ).toHaveLength(12);
    expect(
      fineTuned?.offers.flatMap(({ terms }) =>
        terms.flatMap((term) =>
          term.kind === "rate"
            ? term.raw_variants.filter(({ reason }) => reason === "conflicting_values")
            : [],
        ),
      ),
    ).toEqual([]);
    const resolved = parsePricing(pricingBody.replace("$5.00", "$5.01")).models;
    expect(
      resolved
        .find(({ model_id }) => model_id === "gpt-5.4")
        ?.price_facts.find(
          ({ meter, conditions }) =>
            meter === "input_text" &&
            conditions.service_tier === "standard" &&
            conditions.context_min_tokens === 272001,
        ),
    ).toMatchObject({
      price: "5.01",
      resolution_policy: "openai_pricing_page_over_model_card",
    });
  });
  it("keeps an explicitly priced snapshot separate from a card alias", () => {
    const value = manifest("openai");
    const configured = value.sources.find(({ id }) => id === "openai-pricing");
    if (configured === undefined || configured.extractor.kind !== "openai-pricing")
      throw new Error("Missing OpenAI pricing source");
    const source = configured;
    const card = {
      ...openAiModel("gpt-4o", ["text_generation"], "GPT-4o"),
      aliases: ["gpt-4o-2024-05-13"],
      pricing_state: "numeric",
      price_facts: [
        publishedRate("input_text", "2.50", "million_tokens", "openai-overview", "per 1M tokens", {
          service_tier: "standard",
        }),
      ],
    } satisfies ProviderModel;
    const models = parseSource({
      provider: provider(value),
      source,
      body: [
        "Flagship models",
        "Standard",
        "| Model | Short context input | Short context output |",
        "| --- | --- | --- |",
        "| gpt-4o-2024-05-13 | $5.00 | $15.00 |",
      ].join("\n"),
      observedAt,
      catalogModels: [card],
    }).models;
    expect(models).toEqual([
      expect.objectContaining({
        model_id: "gpt-4o-2024-05-13",
        pricing_state: "numeric",
        price_facts: expect.arrayContaining([
          expect.objectContaining({ meter: "input_text", price: "5.00" }),
        ]),
      }),
    ]);
  });
  it("applies an exact pricing-page alias without merging its catalog identity", () => {
    const value = manifest("openai");
    const source = value.sources.find(({ id }) => id === "openai-pricing");
    if (source === undefined) throw new Error("Missing OpenAI pricing source");
    const reconciliation: PricingReconciliationItem[] = [];
    const models = parseSource({
      provider: provider(value),
      source,
      body: [
        "Cyber models",
        "| Model | Short context input | Short context output |",
        "| --- | --- | --- |",
        "| gpt-5.6-sol | $5.00 | $30.00 |",
        "| gpt-5.6-cyber | $12.50 | $75.00 |",
        "`gpt-daybreak-blue-latest` and `gpt-daybreak-red-latest` ",
        "  are aliases that currently point to `gpt-5.6-sol` and ",
        "`gpt-5.6-cyber`, respectively.",
      ].join("\n"),
      observedAt,
      catalogModels: [
        openAiModel("gpt-daybreak-blue-latest", ["text_generation"]),
        openAiModel("gpt-daybreak-red-latest", ["text_generation"]),
        openAiModel("gpt-5.6-sol", ["text_generation"]),
        openAiModel("gpt-5.6-cyber", ["text_generation"]),
      ],
      onPricingReconciliation: (item) => reconciliation.push(item),
    }).models;
    expect(
      models.find(({ model_id }) => model_id === "gpt-daybreak-blue-latest")?.price_facts,
    ).toEqual([
      expect.objectContaining({
        meter: "input_text",
        price: "5.00",
        derived: true,
        derivation: expect.stringContaining("gpt-5.6-sol"),
      }),
      expect.objectContaining({ meter: "output_text", price: "30.00", derived: true }),
    ]);
    expect(
      models.find(({ model_id }) => model_id === "gpt-daybreak-red-latest")?.price_facts,
    ).toEqual([
      expect.objectContaining({ meter: "input_text", price: "12.50", derived: true }),
      expect.objectContaining({ meter: "output_text", price: "75.00", derived: true }),
    ]);
    expect(reconciliation).toContainEqual({
      disposition: "normalized",
      reason_code: "documented_alias_price_bound",
      sample: "gpt-daybreak-blue-latest -> gpt-5.6-sol",
    });
  });
  it("localizes pricing-table drift and conflicting cells", () => {
    const value = manifest("openai");
    const source = value.sources.find(({ id }) => id === "openai-pricing");
    if (source === undefined) throw new Error("Missing OpenAI pricing source");
    const reconciliation: PricingReconciliationItem[] = [];
    const models = parseSource({
      provider: provider(value),
      source,
      body: [
        "Flagship models",
        "Standard",
        "| Model | Short context input | Short context output |",
        "| --- | --- | --- |",
        "| gpt-test | $1.00 | $2.00 |",
        "| gpt-test | $1.10 | $2.00 |",
        `Priority ${"Plus ".repeat(60)}`,
        "| Model | Short context input | Short context output |",
        "| --- | --- | --- |",
        "| gpt-other | $3.00 | $4.00 |",
      ].join("\n"),
      observedAt,
      catalogModels: [openAiModel("gpt-test", ["text_generation"])],
      onPricingReconciliation: (item) => reconciliation.push(item),
    }).models;
    expect(models).toEqual([
      expect.objectContaining({
        model_id: "gpt-test",
        price_facts: [
          expect.objectContaining({ meter: "input_text", price: "1.00" }),
          expect.objectContaining({ meter: "output_text", price: "2.00" }),
          expect.objectContaining({ meter: "input_text", price: "1.10" }),
        ],
        raw_price_facts: [],
      }),
    ]);
    expect(reconciliation).toEqual(
      expect.arrayContaining([
        expect.objectContaining({
          disposition: "ambiguous",
          reason_code: "pricing_value_conflict",
        }),
        expect.objectContaining({
          disposition: "unsupported",
          reason_code: "unreviewed_pricing_tier",
        }),
      ]),
    );
    expect(reconciliation.every(({ sample }) => sample === undefined || sample.length <= 256)).toBe(
      true,
    );
    expect(() => sourcePricingReconciliation(models, reconciliation, true)).not.toThrow();
  });
  it("recognizes the native Fine-tuning heading and column order", () => {
    const value = manifest("openai");
    const source = value.sources.find(({ id }) => id === "openai-pricing");
    if (source === undefined) throw new Error("Missing OpenAI pricing source");
    const reconciliation: PricingReconciliationItem[] = [];
    const parsed = parseSource({
      provider: provider(value),
      source,
      body: [
        "Fine-tuning",
        "Standard",
        "| Model | Training | Input | Output | Cached input |",
        "| --- | --- | --- | --- | --- |",
        "| gpt-4.1-2025-04-14 | $25.00 | $3.00 | $12.00 | $0.75 |",
        "Batch",
        "| Model | Training | Input | Output | Cached input |",
        "| --- | --- | --- | --- | --- |",
        "| gpt-4.1-2025-04-14 | $25.00 | $1.50 | $6.00 | $0.50 |",
      ].join("\n"),
      observedAt,
      catalogModels: [openAiModel("gpt-4.1-2025-04-14", ["text_generation"])],
      onPricingReconciliation: (item) => reconciliation.push(item),
    });
    expect(
      reconciliation.some(({ reason_code }) => reason_code === "public_price_shape_unsupported"),
    ).toBe(false);
    expect(reconciliation).toEqual(
      expect.arrayContaining([
        expect.objectContaining({
          disposition: "normalized",
          reason_code: "fine_tuned_inference_pricing_bound",
          sample: "gpt-4.1-2025-04-14",
        }),
      ]),
    );
    expect(parsed.models).toEqual([]);
    const commercial = parsed.commercial_facts ?? [];
    const fineTunedFacts = commercial
      .filter(({ resource_key }) => resource_key === "fine-tuned-inference:gpt-4.1-2025-04-14")
      .flatMap(({ price_facts }) => price_facts);
    expect(fineTunedFacts).toHaveLength(6);
    expect(fineTunedFacts).toEqual(
      expect.arrayContaining([
        expect.objectContaining({
          meter: "input_text",
          price: "3.00",
          conditions: expect.objectContaining({ service_tier: "standard" }),
        }),
        expect.objectContaining({
          meter: "output_text",
          price: "12.00",
          conditions: expect.objectContaining({ service_tier: "standard" }),
        }),
        expect.objectContaining({
          meter: "cache_read_text",
          price: "0.75",
          conditions: expect.objectContaining({ service_tier: "standard" }),
        }),
        expect.objectContaining({
          meter: "input_text",
          price: "1.50",
          conditions: expect.objectContaining({ service_tier: "batch" }),
        }),
        expect.objectContaining({
          meter: "output_text",
          price: "6.00",
          conditions: expect.objectContaining({ service_tier: "batch" }),
        }),
        expect.objectContaining({
          meter: "cache_read_text",
          price: "0.50",
          conditions: expect.objectContaining({ service_tier: "batch" }),
        }),
      ]),
    );
    expect(
      commercial.map(
        ({ resource_kind, resource_key, model_refs, pricing_state, raw_price_facts }) => ({
          resource_kind,
          resource_key,
          model_refs,
          pricing_state,
          raw_price_facts,
        }),
      ),
    ).toEqual([
      {
        resource_kind: "service",
        resource_key: "fine-tuned-inference:gpt-4.1-2025-04-14",
        model_refs: [],
        pricing_state: "numeric",
        raw_price_facts: [],
      },
      {
        resource_kind: "service",
        resource_key: "fine-tuned-inference:gpt-4.1-2025-04-14",
        model_refs: [],
        pricing_state: "numeric",
        raw_price_facts: [],
      },
    ]);
  });
  it("prices GPT-Live session seconds without minute rounding", async () => {
    const value = manifest("openai");
    const source = value.sources.find(({ id }) => id === "openai-pricing");
    if (source === undefined) throw new Error("Missing OpenAI pricing source");
    const modelsSource = parseSource({
      provider: provider(value),
      source,
      body: await fixture("openai/live-session-pricing.md"),
      observedAt,
      catalogModels: [openAiModel("gpt-live-1", ["speech_to_speech"])],
    });
    const models = modelsSource.models;
    expect(models[0]?.price_facts).toEqual([
      expect.objectContaining({
        meter: "session_runtime",
        price: "0.05",
        unit: "minute",
        raw_unit: "per minute",
      }),
    ]);
    const partition = assembleParsedProviderPricing(
      "openai",
      observedAt,
      [{ source, ...modelsSource }],
      models,
      value.pricingCategoricalLabels,
    );
    validateParsedPricing(value, source, models, partition);
    const rate = partition?.books
      .find(({ book_key }) => book_key === "model:openai/gpt-live-1")
      ?.offers.flatMap(({ terms }) =>
        terms.flatMap((term) => (term.kind === "rate" ? term.variants : [])),
      )[0];
    if (rate === undefined) throw new Error("Missing live session rate");
    expect(rate.charge_binding?.aggregation).toBe("session");
  });
  it("prices GPT-Live sessions under the current GPT-Live heading", async () => {
    const value = manifest("openai");
    const source = value.sources.find(({ id }) => id === "openai-pricing");
    if (source === undefined) throw new Error("Missing OpenAI pricing source");
    const result = parseSource({
      provider: provider(value),
      source,
      observedAt,
      catalogModels: [openAiModel("gpt-live-1", ["speech_to_speech"])],
      body: (await fixture("openai/live-session-pricing.md")).replace(
        "GPT-Live sessions",
        "GPT-Live",
      ),
    });
    expect(result.models[0]?.price_facts).toEqual([
      expect.objectContaining({
        meter: "session_runtime",
        price: "0.05",
        unit: "minute",
      }),
    ]);
  });
  it("keeps separately metered session states and their published units", () => {
    const value = manifest("openai");
    const source = value.sources.find(({ id }) => id === "openai-pricing");
    if (!source) throw new Error("Missing pricing source");
    const parse = (standby: string) =>
      parseSource({
        provider: provider(value),
        source,
        observedAt,
        catalogModels: [openAiModel("gpt-live-1", ["speech_to_speech"])],
        body: [
          "GPT-Live",
          "### Pricing Table data",
          "| Model | Active rate | Standby rate |",
          "| --- | --- | --- |",
          "| gpt-live-1 | $0.05 / minute | " + standby + " |",
        ]
          .join("\n\n")
          .replaceAll("|\n\n|", "|\n|"),
      }).models[0];
    expect(parse("$0.02 / minute")?.price_facts).toEqual(
      expect.arrayContaining([
        expect.objectContaining({
          price: "0.05",
          unit: "minute",
          conditions: expect.objectContaining({ session_state: "active" }),
        }),
        expect.objectContaining({
          price: "0.02",
          unit: "minute",
          conditions: expect.objectContaining({ session_state: "webrtc_standby" }),
        }),
      ]),
    );
    expect(parse("$0.02 / hour")?.price_facts).toHaveLength(1);
  });
  it("prices the reviewed GPT-Live audio, audio with video, and standby intervals independently", async () => {
    const value = manifest("openai");
    const source = value.sources.find(({ id }) => id === "openai-pricing");
    if (source === undefined) throw new Error("Missing OpenAI pricing source");
    const ids = ["gpt-live-1.2", "gpt-live-1.1", "gpt-live-1"];
    const catalogModels = ids.map((id) => openAiModel(id, ["speech_to_speech"]));
    const body = await fixture("openai/live-session-video-pricing.md");
    const parse = (body: string) =>
      parseSource({ provider: provider(value), source, body, observedAt, catalogModels });
    const result = parse(body);
    const partition = assembleParsedProviderPricing(
      "openai",
      observedAt,
      [{ source, ...result }],
      result.models,
      value.pricingCategoricalLabels,
    );
    validateParsedPricing(value, source, result.models, partition);
    const dimension = {
      namespace: "provider",
      provider_id: "openai",
      value: "session_state",
    } as const;
    for (const id of ids) {
      const variants =
        partition?.books
          .find(({ book_key }) => book_key === `model:openai/${id}`)
          ?.offers.flatMap(({ terms }) =>
            terms.flatMap((term) => (term.kind === "rate" ? term.variants : [])),
          ) ?? [];
      expect(variants).toHaveLength(id === "gpt-live-1.2" ? 3 : 2);
      for (const [state, amount, numerator, denominator] of [
        ["active_audio", "0.05", "1", "1200"],
        ["active_audio_and_video", "0.07", "7", "6000"],
        ["webrtc_standby", "0.02", "1", "3000"],
      ] as const) {
        const applicable = variants.filter(
          ({ applicability }) =>
            evaluateApplicability(applicability, [
              {
                dimension,
                kind: "categorical",
                value: { ...dimension, value: state },
              },
            ]).state === "true",
        );
        if (state === "active_audio_and_video" && id !== "gpt-live-1.2") {
          expect(applicable).toEqual([]);
          continue;
        }
        expect(applicable).toEqual([
          expect.objectContaining({
            price: {
              value: { numerator, denominator },
              denomination: { kind: "fiat", currency: "USD" },
              per: { factors: [{ unit: { namespace: "kmodels", value: "second" }, power: 1 }] },
            },
            observations: [
              expect.objectContaining({
                raw: expect.objectContaining({
                  amount,
                  denomination: "USD",
                  unit: "per minute",
                  meter: "session_runtime",
                }),
              }),
            ],
            charge_binding: expect.objectContaining({ aggregation: "session" }),
          }),
        ]);
      }
    }
    const wrongUnit = parse(body.replace("$0.07 / minute", "$0.07 / hour")).models.find(
      ({ model_id }) => model_id === "gpt-live-1.2",
    );
    expect(wrongUnit?.price_facts).toHaveLength(2);
    expect(wrongUnit?.raw_price_facts).toEqual([
      expect.objectContaining({
        reason: "unknown_unit",
        raw: expect.objectContaining({ label: "Active audio and video", amount: "$0.07 / hour" }),
      }),
    ]);
  });
  it("requires matching guide percentages before discounting eligible Standard token rates", () => {
    const value = manifest("openai");
    const source = value.sources.find(({ id }) => id === "openai-pricing");
    if (!source) throw new Error("Missing pricing source");
    const catalogModels = ["gpt-6.2-sol", "gpt-other"].map((id) =>
      openAiModel(id, ["text_generation"]),
    );
    const body = [
      "For GPT‑6.2 Sol, model token rates for [eligible background requests](https://developers.openai.com/api/docs/guides/background) are 30% below Standard for the 2‑hour completion window and 40% below Standard for the 8‑hour completion window.",
      "Flagship models",
      "Standard",
      "| Model | Short context input | Short context output |",
      "| --- | --- | --- |",
      "| gpt-6.2-sol | $10 | $20 |",
      "| gpt-other | $10 | $20 |",
    ].join("\n");
    const guide =
      "Discounted completion windows are in public beta on GPT-6.2 Sol. Responses API requests. Discounted windows require Standard processing. Leave `stream` unset or set it to `false`.\n| `2h` | A | 30% below Standard |\n| `8h` | B | 40% below Standard |";
    const parse = (text: string) =>
      parseSource({
        provider: provider(value),
        source,
        observedAt,
        catalogModels,
        body: JSON.stringify({
          index: { url: source.url, body },
          documents: [
            { url: "https://developers.openai.com/api/docs/guides/background.md", body: text },
          ],
        }),
      }).models;
    const rates = parse(guide);
    expect(
      rates
        .find((m) => m.model_id === "gpt-6.2-sol")
        ?.price_facts.filter((f) => f.meter === "input_text")
        .map((f) => [f.conditions.completion_window, Number(f.price)])
        .sort(),
    ).toEqual([
      ["2h", 7],
      ["8h", 6],
      ["ordinary", 10],
    ]);
    expect(
      rates
        .find((m) => m.model_id === "gpt-other")
        ?.price_facts.every((f) => !f.conditions.completion_window),
    ).toBe(true);
    expect(
      parse(guide.replace("30%", "31%"))
        .flatMap((m) => m.price_facts)
        .some((f) => f.derived),
    ).toBe(false);
  });
  it("prices the specialized context and cache-write table", async () => {
    const value = manifest("openai");
    const source = value.sources.find(({ id }) => id === "openai-pricing");
    if (source === undefined) throw new Error("Missing OpenAI pricing source");
    const reconciliation: PricingReconciliationItem[] = [];
    const result = parseSource({
      provider: provider(value),
      source,
      observedAt,
      catalogModels: [
        openAiModel("gpt-6-cyber", ["text_generation"]),
        openAiModel("text-embedding-3-small", ["embeddings"]),
        openAiModel("omni-moderation-latest", ["text_generation"]),
      ],
      body: await fixture("openai/specialized-context-pricing.md"),
      onPricingReconciliation: (item) => reconciliation.push(item),
    });
    const cyber = result.models.find(({ uid }) => uid === "openai/gpt-6-cyber");
    if (cyber === undefined) throw new Error("Missing specialized model");
    expect(cyber.price_facts).toEqual(
      expect.arrayContaining([
        expect.objectContaining({
          meter: "input_text",
          price: "20.00",
          conditions: { service_tier: "standard", context_max_tokens: 272000 },
        }),
        expect.objectContaining({
          meter: "input_text",
          price: "40.00",
          conditions: { service_tier: "standard", context_min_tokens: 272001 },
        }),
        expect.objectContaining({
          meter: "cache_write_text",
          price: "25.00",
          conditions: {
            service_tier: "standard",
            context_max_tokens: 272000,
            cache_ttl_seconds: 1800,
          },
        }),
        expect.objectContaining({
          meter: "cache_write_text",
          price: "50.00",
          conditions: {
            service_tier: "standard",
            context_max_tokens: 272000,
            cache_ttl_seconds: 43200,
          },
        }),
      ]),
    );
    expect(
      result.models.find(({ uid }) => uid === "openai/text-embedding-3-small")?.price_facts,
    ).toEqual([expect.objectContaining({ meter: "embedding", price: "0.02" })]);
    expect(
      result.models.find(({ uid }) => uid === "openai/omni-moderation-latest")?.price_facts,
    ).toEqual([
      expect.objectContaining({
        meter: "input_text",
        price: "0",
        raw_price: "Free",
      }),
    ]);
    expect(reconciliation.filter(({ disposition }) => disposition === "unsupported")).toEqual([]);
    const partition = assembleParsedProviderPricing(
      "openai",
      observedAt,
      [{ source, ...result }],
      result.models,
      value.pricingCategoricalLabels,
    );
    validateParsedPricing(value, source, result.models, partition);
  });
  it("publishes Fast with EU residency as unsupported and keeps the numeric region scopes disjoint", () => {
    const value = manifest("openai");
    const source = value.sources.find(({ id }) => id === "openai-pricing");
    if (source === undefined) throw new Error("Missing OpenAI pricing source");
    const model = {
      ...openAiModel("gpt-6-astra", ["text_generation"]),
      release_date: "2026-09-04",
      availability: [
        { region: "Europe (EEA + Switzerland)", deployment_type: "regional_processing" },
      ],
    } satisfies ProviderModel;
    const body = [
      "Flagship models",
      "Standard",
      "| Model | Short context input | Short context output |",
      "| --- | --- | --- |",
      "| gpt-6-astra | $5 | $30 |",
      "Fast mode",
      "| Model | Short context input | Short context output |",
      "| --- | --- | --- |",
      "| gpt-6-astra | $10 | $60 |",
      "Fast mode is unavailable for GPT-6 Astra with EU data residency. Use Standard processing for those requests.",
      "Regional processing (data residency) endpoints are charged a 10% uplift.",
    ].join("\n");
    const modelsSource = parseSource({
      provider: provider(value),
      source,
      body,
      observedAt,
      catalogModels: [model],
    });
    const models = modelsSource.models;
    const partition = assembleParsedProviderPricing(
      "openai",
      observedAt,
      [{ source, ...modelsSource }],
      models,
      value.pricingCategoricalLabels,
    );
    validateParsedPricing(value, source, models, partition);
    const offer = partition?.books[0]?.offers
      .flatMap(offerContexts)
      .find(({ context_key: offer_key }) => offer_key === "sync");
    expect(offer?.states.filter(({ state }) => state === "not_supported")).toEqual([
      expect.objectContaining({
        applicability: {
          any_of: [
            {
              all_of: expect.arrayContaining([
                expect.objectContaining({
                  kind: "boolean",
                  dimension: {
                    namespace: "provider",
                    provider_id: "openai",
                    value: "eu_data_residency",
                  },
                  value: true,
                }),
                expect.objectContaining({
                  kind: "categorical",
                  dimension: { namespace: "kmodels", value: "served_service_tier" },
                  values: [expect.objectContaining({ value: "fast" })],
                }),
              ]),
            },
          ],
        },
      }),
    ]);
    const rates = models[0]?.price_facts ?? [];
    expect(rates.filter(({ conditions }) => conditions.service_tier === "fast")).toHaveLength(4);
    expect(
      rates
        .filter(({ conditions }) => conditions.service_tier === "fast")
        .every(({ conditions }) => conditions.eu_data_residency === false),
    ).toBe(true);
    expect(
      rates
        .filter(({ conditions }) => conditions.service_tier === "standard")
        .every(({ conditions }) => conditions.eu_data_residency === undefined),
    ).toBe(true);
    expect(offer?.terms.some((term) => term.kind === "raw")).toBe(false);
    const ordinary = parseSource({
      provider: provider(value),
      source,
      body: body.replace("Fast mode is unavailable for GPT-6 Astra with EU data residency.", ""),
      observedAt,
      catalogModels: [model],
    }).models;
    expect(ordinary[0]?.raw_price_facts).toEqual([]);
    expect(
      ordinary[0]?.price_facts.every(
        ({ conditions }) => conditions.eu_data_residency === undefined,
      ),
    ).toBe(true);
  });
  it("preserves an exact model's future billing start and research eligibility", () => {
    const value = manifest("openai");
    const source = value.sources.find(({ id }) => id === "openai-pricing");
    if (source === undefined) throw new Error("Missing OpenAI pricing source");
    const body = [
      "Specialized models",
      "Standard",
      "| Category | Model | Input | Cached input | Output |",
      "| --- | --- | --- | --- | --- |",
      "| Life Sciences | gpt-rosalind-research | $5.00 | $0.50 | $25.00 |",
      "Billing for `gpt-rosalind-research` begins on October 5, 2026. Cache-write pricing does not apply to this model. Access is limited to approved internal research through the trusted-access program.",
    ].join("\n");
    const parse = (body: string) =>
      parseSource({
        provider: provider(value),
        source,
        body,
        observedAt,
        catalogModels: [openAiModel("gpt-rosalind-research", ["text_generation"])],
      }).models;
    const model = parse(body)[0];
    expect(model?.price_facts).toHaveLength(3);
    expect(
      model?.price_facts.every(
        ({ conditions }) =>
          conditions.effective_from === "2026-10-05" &&
          conditions.account_eligibility === "approved_internal_research",
      ),
    ).toBe(true);
    const unresolved = parse(body.replace("October 5, 2026", "a date to be announced"))[0];
    expect(unresolved?.price_facts).toEqual([]);
    expect(unresolved?.raw_price_facts).toHaveLength(3);
  });
  it("requires the Life sciences section's own trusted-access statement", () => {
    const value = manifest("openai");
    const source = value.sources.find(({ id }) => id === "openai-pricing");
    if (source === undefined) throw new Error("Missing OpenAI pricing source");
    const note =
      "Access is limited to approved internal research through the [trusted-access program](https://openai.com/).";
    const body = [
      "Life sciences models",
      "### Standard pricing data",
      "| Model | Input | Output | Cached input |",
      "| --- | --- | --- | --- |",
      "| gpt-6-rosalind | $15.00 | $75.00 | $1.50 |",
      note,
      "Legal model configurations",
      "| Model configuration | Input | Output | Cached input |",
      "| --- | --- | --- | --- |",
      "| gpt-6-astra-law | $10.00 | $50.00 | $1.00 |",
    ].join("\n");
    const parse = (body: string) =>
      parseSource({ provider: provider(value), source, body, observedAt, catalogModels: [] });
    const { models } = parse(body);
    expect(models.map(({ model_id }) => model_id)).toEqual(["gpt-6-rosalind"]);
    expect(models[0]?.price_facts).toHaveLength(3);
    expect(models[0]?.price_facts.map(({ conditions }) => conditions.account_eligibility)).toEqual(
      Array.from({ length: 3 }, () => "approved_internal_research"),
    );
    expect(() => parse(body.replace(note, "") + "\n" + note)).toThrow("no admitted facts");
  });
  it("recovers renamed Fast and Ultrafast tables with first-party regional scopes", () => {
    const value = manifest("openai");
    const source = value.sources.find(({ id }) => id === "openai-pricing");
    if (source === undefined) throw new Error("Missing OpenAI pricing source");
    const catalogModels = ["gpt-6-astra", "gpt-6.1-sol"].map((id) => ({
      ...openAiModel(id, ["text_generation"]),
      release_date: "2026-09-04",
      availability: [{ region: "United States", deployment_type: "regional_processing" }],
    }));
    const index = {
      url: source.url,
      body: [
        "Flagship models",
        "Standard",
        "| Model | Short context input | Short context output |",
        "| --- | --- | --- |",
        "| gpt-6-astra | $10 | $50 |",
        "Fast",
        "| Model | Short context input | Short context output |",
        "| --- | --- | --- |",
        "| gpt-6-astra | $20 | $100 |",
        "| gpt-6.1-sol | $8 | $40 |",
        "Ultrafast",
        "| Model | Short context input | Short context output |",
        "| --- | --- | --- |",
        "| gpt-6-astra | $60 | $300 |",
        "Regional processing (data residency) endpoints are charged a 10% uplift.",
      ].join("\n"),
    };
    const documents = [
      {
        url: "https://developers.openai.com/api/docs/guides/fast-mode.md",
        body: "Fast mode is not available with EU data residency for GPT-6 Astra, GPT-6.1 Sol, GPT-6 Sol, or GPT-6 Luna.",
      },
      {
        url: "https://developers.openai.com/api/docs/guides/ultrafast-mode.md",
        body: "Ultrafast supports US data residency and global processing only.",
      },
    ];
    const parse = (companions: typeof documents) =>
      parseSource({
        provider: provider(value),
        source,
        observedAt,
        catalogModels,
        body: JSON.stringify({ index, documents: companions }),
      }).models;
    const models = parse(documents);
    const fast = models
      .flatMap(({ price_facts }) => price_facts)
      .filter(({ conditions }) => conditions.service_tier === "fast");
    expect(fast).toHaveLength(8);
    expect(fast.every(({ conditions }) => conditions.eu_data_residency === false)).toBe(true);
    const ultrafast = models
      .flatMap(({ price_facts }) => price_facts)
      .filter(({ conditions }) => conditions.service_tier === "ultrafast");
    expect(ultrafast.map(({ price, conditions }) => ({ price, conditions }))).toEqual([
      {
        price: "60",
        conditions: {
          service_tier: "ultrafast",
          deployment_scope: "global_processing",
          context_max_tokens: 272000,
        },
      },
      {
        price: "66",
        conditions: {
          service_tier: "ultrafast",
          deployment_scope: "regional_processing",
          region: "United States",
          context_max_tokens: 272000,
        },
      },
      {
        price: "300",
        conditions: {
          service_tier: "ultrafast",
          deployment_scope: "global_processing",
          context_max_tokens: 272000,
        },
      },
      {
        price: "330",
        conditions: {
          service_tier: "ultrafast",
          deployment_scope: "regional_processing",
          region: "United States",
          context_max_tokens: 272000,
        },
      },
    ]);
    const partition = assembleParsedProviderPricing(
      "openai",
      observedAt,
      [{ source, models }],
      models,
      value.pricingCategoricalLabels,
    );
    validateParsedPricing(value, source, models, partition);
    const degraded = parse(documents.slice(0, 1));
    expect(
      degraded
        .flatMap(({ price_facts }) => price_facts)
        .filter(({ conditions }) => conditions.service_tier === "fast"),
    ).toEqual(fast);
    expect(
      degraded
        .flatMap(({ raw_price_facts }) => raw_price_facts)
        .filter(({ conditions }) => conditions.service_tier === "ultrafast"),
    ).toHaveLength(2);
    const noGuides = parse([]);
    expect(
      noGuides
        .flatMap(({ price_facts }) => price_facts)
        .every(({ conditions }) => conditions.service_tier === "standard"),
    ).toBe(true);
    expect(noGuides.flatMap(({ raw_price_facts }) => raw_price_facts)).toHaveLength(6);
  });
  it("reads current inclusive and preview Web Search labels without losing call tariffs", () => {
    const value = manifest("openai");
    const source = value.sources.find(({ id }) => id === "openai-pricing");
    if (!source) throw new Error("Missing pricing source");
    const model = openAiModel("gpt-test", ["text_generation"]);
    const result = parseSource({
      provider: provider(value),
      source,
      observedAt,
      catalogModels: [
        {
          ...model,
          capabilities: { ...model.capabilities, reasoning: true },
          api_endpoints: [{ name: "Responses", path: "v1/responses" }],
        },
      ],
      body: [
        "Tools",
        "| Tool | Details | Pricing |",
        "| --- | --- | --- |",
        "| Web search | Web search (incl. images) | $10.00 / 1k calls + Search content tokens billed at model rates. |",
        "| Web search | Web search preview (reasoning models) | $10.00 / 1k calls + Search content tokens billed at model rates. |",
        "| Web search | Web search preview (other models) | $25.00 / 1k calls + Search content tokens are free. |",
      ].join("\n"),
    });
    expect(
      result.commercial_facts
        ?.flatMap(({ price_facts }) => price_facts)
        .map(({ price, unit, conditions }) => [price, unit, conditions.operation])
        .sort(),
    ).toEqual([
      ["10.00", "thousand_events", "image"],
      ["10.00", "thousand_events", "preview_reasoning"],
      ["10.00", "thousand_events", "search"],
      ["25.00", "thousand_events", "preview_non_reasoning"],
    ]);
  });
  it("qualifies current per-model Ultrafast, regional modes and promotional expiry", async () => {
    const value = manifest("openai");
    const source = value.sources.find(({ id }) => id === "openai-pricing");
    if (!source) throw new Error("Missing pricing source");
    const regional = await fixture("openai/regional-modes.md");
    const ultrafast = await fixture("openai/ultrafast-regions.md");
    const ids = ["gpt-6-astra", "gpt-6.1-sol", "gpt-6-luna", "gpt-5.6-sol"];
    const catalogModels = ids.map((id) => ({
      ...openAiModel(id, ["text_generation"]),
      release_date: "2026-09-04",
      availability: (id === "gpt-6-luna"
        ? ["United States", "Europe (EEA + Switzerland)", "Australia", "India", "Japan"]
        : ["United States", "Europe (EEA + Switzerland)"]
      ).map((region) => ({ region, deployment_type: "regional_processing" })),
    }));
    const body = [
      "Flagship models",
      "Standard",
      "| Model | Input | Output |",
      "| --- | --- | --- |",
      ...ids.map((id) => `| ${id} | $1 | $5 |`),
      "Fast",
      "| Model | Input | Output |",
      "| --- | --- | --- |",
      "| gpt-6-luna | $2 | $10 |",
      "Ultrafast",
      "| Model | Input | Output |",
      "| --- | --- | --- |",
      "| gpt-6-astra | $60 | $300 |",
      "| gpt-6.1-sol | $12 | $60 |",
      "Regional processing (data residency) endpoints are charged a 10% uplift.",
      "GPT-5.6 Sol’s promotional pricing is available until November 30, 2026.",
    ]
      .join("\n")
      .replaceAll(
        "| Model | Input | Output |",
        "| Model | Short context input | Short context output |",
      );
    const parse = (ultrafastBody: string, residencyBody = regional, pricingBody = body) =>
      parseSource({
        provider: provider(value),
        source,
        observedAt,
        catalogModels,
        body: JSON.stringify({
          index: { url: source.url, body: pricingBody },
          documents: [
            {
              url: "https://developers.openai.com/api/docs/guides/ultrafast-mode.md",
              body: ultrafastBody,
            },
            {
              url: "https://developers.openai.com/api/docs/guides/data-residency.md",
              body: residencyBody,
            },
            {
              url: "https://developers.openai.com/api/docs/guides/fast-mode.md",
              body: "Fast mode is not available with EU data residency for GPT-6 Astra or GPT-6 Sol.",
            },
          ],
        }),
      }).models;
    const models = parse(ultrafast);
    const regionalRates = (id: string, tier: string) =>
      models
        .find(({ model_id }) => model_id === id)
        ?.price_facts.filter(
          ({ conditions }) =>
            conditions.service_tier === tier &&
            conditions.deployment_scope === "regional_processing",
        );
    expect(
      regionalRates("gpt-6.1-sol", "ultrafast")?.map(({ price, conditions }) => [
        price,
        conditions.region,
      ]),
    ).toEqual([
      ["13.2", "United States"],
      ["13.2", "Europe (EEA + Switzerland)"],
      ["66", "United States"],
      ["66", "Europe (EEA + Switzerland)"],
    ]);
    expect(
      regionalRates("gpt-6-astra", "ultrafast")?.map(({ conditions }) => conditions.region),
    ).toEqual(["United States", "United States"]);
    expect(
      regionalRates("gpt-6-luna", "standard")?.map(({ conditions }) => conditions.region),
    ).toEqual([
      "United States",
      "Europe (EEA + Switzerland)",
      "Australia",
      "India",
      "Japan",
      "United States",
      "Europe (EEA + Switzerland)",
      "Australia",
      "India",
      "Japan",
    ]);
    expect(regionalRates("gpt-6-luna", "fast")?.map(({ conditions }) => conditions.region)).toEqual(
      [
        "United States",
        "Europe (EEA + Switzerland)",
        "United States",
        "Europe (EEA + Switzerland)",
      ],
    );
    expect(
      models
        .find(({ model_id }) => model_id === "gpt-5.6-sol")
        ?.price_facts.every(({ conditions }) => conditions.effective_until === "2026-11-30"),
    ).toBe(true);
    expect(
      models
        .find(({ model_id }) => model_id === "gpt-6-luna")
        ?.price_facts.some(({ conditions }) => conditions.effective_until !== undefined),
    ).toBe(false);
    const missingSol = parse(
      "GPT-6 Astra Ultrafast supports US data residency and global processing only.",
    );
    expect(
      missingSol.find(({ model_id }) => model_id === "gpt-6.1-sol")?.raw_price_facts,
    ).toHaveLength(2);
    const fenced = parse("```\n" + ultrafast + "\n```");
    expect(
      fenced
        .flatMap(({ price_facts }) => price_facts)
        .some(({ conditions }) => conditions.service_tier === "ultrafast"),
    ).toBe(false);
    const invalidExpiry = parse(ultrafast, regional, body.replace("November 30", "November 31"));
    expect(
      invalidExpiry.find(({ model_id }) => model_id === "gpt-5.6-sol")?.raw_price_facts,
    ).toHaveLength(2);
    expect(invalidExpiry.find(({ model_id }) => model_id === "gpt-6-luna")?.price_facts).toEqual(
      models.find(({ model_id }) => model_id === "gpt-6-luna")?.price_facts,
    );
  });
  it("derives disjoint regional-processing rates from exact release eligibility", () => {
    const value = manifest("openai");
    const source = value.sources.find(({ id }) => id === "openai-pricing");
    if (source === undefined) throw new Error("Missing OpenAI pricing source");
    const model = {
      ...openAiModel("gpt-test", ["text_generation"]),
      release_date: "2026-03-05",
      availability: [{ region: "United States", deployment_type: "regional_processing" }],
    } satisfies ProviderModel;
    const oldModel = {
      ...openAiModel("gpt-old", ["text_generation"]),
      release_date: "2026-03-04",
      availability: [{ region: "United States", deployment_type: "regional_processing" }],
    } satisfies ProviderModel;
    const modelsSource = parseSource({
      provider: provider(value),
      source,
      body: [
        "Flagship models",
        "Standard",
        "| Model | Short context input | Short context output |",
        "| --- | --- | --- |",
        "| gpt-test | $1.00 | $2.00 |",
        "| gpt-old | $3.00 | $4.00 |",
        "Regional processing (data residency) endpoints are charged a 10% uplift for models released on or after March 5, 2026, that are eligible for data residency.",
      ].join("\n"),
      observedAt,
      catalogModels: [model, oldModel],
    });
    const models = modelsSource.models;
    expect(
      models
        .find(({ model_id }) => model_id === "gpt-test")
        ?.price_facts.map(({ meter, price, conditions }) => ({ meter, price, conditions })),
    ).toEqual([
      {
        meter: "input_text",
        price: "1.00",
        conditions: {
          service_tier: "standard",
          deployment_scope: "global_processing",
          context_max_tokens: 272000,
        },
      },
      {
        meter: "input_text",
        price: "1.1",
        conditions: {
          service_tier: "standard",
          deployment_scope: "regional_processing",
          context_max_tokens: 272000,
        },
      },
      {
        meter: "output_text",
        price: "2.00",
        conditions: {
          service_tier: "standard",
          deployment_scope: "global_processing",
          context_max_tokens: 272000,
        },
      },
      {
        meter: "output_text",
        price: "2.2",
        conditions: {
          service_tier: "standard",
          deployment_scope: "regional_processing",
          context_max_tokens: 272000,
        },
      },
    ]);
    expect(models.find(({ model_id }) => model_id === "gpt-test")?.raw_price_facts).toEqual([]);
    expect(
      models
        .find(({ model_id }) => model_id === "gpt-old")
        ?.price_facts.map(({ price, conditions }) => ({ price, conditions })),
    ).toEqual([
      { price: "3.00", conditions: { service_tier: "standard", context_max_tokens: 272000 } },
      { price: "4.00", conditions: { service_tier: "standard", context_max_tokens: 272000 } },
    ]);
    const assembled = assembleParsedProviderPricing(
      "openai",
      observedAt,
      [{ source, ...modelsSource }],
      [model, oldModel],
      value.pricingCategoricalLabels,
    );
    const terms = assembled?.books
      .find(({ book_key: key }) => key === "model:openai/gpt-test")
      ?.offers.flatMap(({ terms }) => terms);
    expect(terms?.flatMap((term) => (term.kind === "rate" ? term.raw_variants : []))).toEqual([]);
  });
  it("binds Realtime translation duration to audio input", async () => {
    const models = await openAiModelPricing("openai/realtime-translation-catalog.json", [
      openAiModel("gpt-realtime-translate", ["translation"]),
      openAiModel("gpt-transcribe", ["transcription"]),
    ]);
    expect(models.find(({ model_id }) => model_id === "gpt-realtime-translate")).toMatchObject({
      model_id: "gpt-realtime-translate",
      tasks: ["translation"],
      price_facts: [
        expect.objectContaining({ meter: "input_audio", price: "0.034", unit: "minute" }),
      ],
    });
    expect(models.find(({ model_id }) => model_id === "gpt-transcribe")).toMatchObject({
      tasks: ["transcription"],
      price_facts: [
        expect.objectContaining({ meter: "input_audio", price: "0.0045", unit: "minute" }),
      ],
    });
  });
  it.each([
    { name: "reviewed compact card", original: "", replacement: "", diagnostics: [] },
    {
      name: "Model IDs list with an extra ID",
      original: "- `gpt-6.2-astra`",
      replacement: "- `gpt-6.2-astra`\\n- `unreviewed-model`",
      diagnostics: ["/models/gpt-6.2-astra/snapshots", "/models/endpoints/v1/embeddings/missing"],
    },
    {
      name: "ambiguous Snapshots sections alongside the compact ID",
      original: "## Model IDs",
      replacement:
        "## Snapshots\\n\\n- `one-snapshot`\\n\\n## Snapshots\\n\\n- `other-snapshot`\\n\\n## Model IDs",
      diagnostics: ["/models/gpt-6.2-astra/snapshots", "/models/endpoints/v1/embeddings/missing"],
    },
    {
      name: "compact ID alongside a default snapshot without its section",
      original: "## Model details\\n\\n",
      replacement: "## Model details\\n\\n- Default snapshot: `other-snapshot`\\n",
      diagnostics: ["/models/gpt-6.2-astra/snapshots", "/models/endpoints/v1/embeddings/missing"],
    },
    {
      name: "compact card with an unreviewed endpoint omission",
      original: "| Realtime | `v1/realtime` | Not supported |\\n",
      replacement: "",
      diagnostics: ["/models/endpoints/v1/realtime/missing"],
    },
  ])(
    "reads only published model facts from a $name",
    async ({ original, replacement, diagnostics }) => {
      const value = manifest("openai");
      const source = value.sources.find(({ id }) => id === "openai-models");
      if (source === undefined) throw new Error("Missing OpenAI catalog source");
      const body = (await fixture("openai/compact-catalog.json")).replace(original, replacement);
      const findings: SourceContractEvidence[] = [];
      const { models } = parseSource({
        provider: provider(value),
        source,
        body,
        observedAt,
        onContractFinding: (finding) => findings.push(finding),
      });
      expect(models).toHaveLength(1);
      expect(models[0]).toMatchObject({
        model_id: "gpt-6.2-astra",
        aliases: [],
        tasks: ["text_generation"],
        api_endpoints: [
          { name: "Chat Completions", path: "v1/chat/completions" },
          { name: "Responses", path: "v1/responses" },
          { name: "Batch", path: "v1/batch" },
        ],
        capabilities: { batch: true, fine_tuning: false },
        pricing_state: "unknown",
      });
      const paths = findings.flatMap((finding) => finding.diagnostics.map(({ path }) => path));
      if (diagnostics.length === 0) expect(paths).toEqual([]);
      else expect(paths).toEqual(expect.arrayContaining(diagnostics));
    },
  );

  it.each([
    { name: "reviewed Live card", original: "", replacement: "", diagnostics: [], live: true },
    {
      name: "Live card with an extra ID",
      original: "- `gpt-live-1.2`",
      replacement: "- `gpt-live-1.2`\\n- `unreviewed-model`",
      diagnostics: ["/models/gpt-live-1.2/snapshots", "/models/endpoints/v1/batch/missing"],
      live: true,
    },
    {
      name: "unreviewed model with the same sparse layout",
      original: "gpt-live-1.2",
      replacement: "gpt-live-1.1",
      diagnostics: ["/models/gpt-live-1.1/snapshots", "/models/endpoints/v1/batch/missing"],
      live: true,
    },
    {
      name: "Live card missing the Live row",
      original: "| Live | `v1/live/sessions` | Supported |",
      replacement: "",
      diagnostics: ["/models/endpoints/v1/live/sessions/missing"],
      live: false,
    },
    {
      name: "Live card with unreadable explicit Batch support",
      original: "| Live | `v1/live/sessions` | Supported |",
      replacement: "| Live | `v1/live/sessions` | Supported |\\n| Batch | `v1/batch` | Limited |",
      diagnostics: ["/models/endpoints/v1/batch/support"],
      live: true,
    },
  ])("keeps sparse endpoint evidence local to the $name", async (testCase) => {
    const value = manifest("openai");
    const source = value.sources.find(({ id }) => id === "openai-models");
    if (source === undefined) throw new Error("Missing OpenAI catalog source");
    const captured = await fixture("openai/live-compact-catalog.json");
    const body = captured.replaceAll(testCase.original, testCase.replacement);
    const findings: SourceContractEvidence[] = [];
    const { models } = parseSource({
      provider: provider(value),
      source,
      body,
      observedAt,
      onContractFinding: (finding) => findings.push(finding),
    });
    expect(models).toHaveLength(1);
    expect(models[0]).toMatchObject({
      aliases: [],
      api_endpoints: testCase.live ? [{ name: "Live", path: "v1/live/sessions" }] : [],
      capabilities: { batch: "unknown", fine_tuning: "unknown" },
      pricing_state: "unknown",
    });
    if (testCase.live) expect(models[0]?.tasks).toEqual(["speech_to_speech"]);
    const paths = findings.flatMap((finding) => finding.diagnostics.map(({ path }) => path));
    if (testCase.diagnostics.length === 0) expect(paths).toEqual([]);
    else expect(paths).toEqual(expect.arrayContaining(testCase.diagnostics));
  });

  it.each([
    {
      name: "reviewed Responses-only card",
      responsesRow: "| Responses | `v1/responses` | Supported |",
      responses: true,
      diagnostics: [],
    },
    {
      name: "missing Responses row",
      responsesRow: "",
      responses: false,
      diagnostics: ["/models/endpoints/v1/responses/missing"],
    },
    {
      name: "unreadable explicit Responses support",
      responsesRow: "| Responses | `v1/responses` | Limited |",
      responses: false,
      diagnostics: ["/models/endpoints/v1/responses/support"],
    },
  ])("keeps compact card evidence local with $name", async (testCase) => {
    const value = manifest("openai");
    const source = value.sources.find(({ id }) => id === "openai-models");
    if (source === undefined) throw new Error("Missing OpenAI catalog source");
    const captured = await fixture("openai/responses-compact-catalog.json");
    const findings: SourceContractEvidence[] = [];
    const { models } = parseSource({
      provider: provider(value),
      source,
      body: captured.replace("| Responses | `v1/responses` | Supported |", testCase.responsesRow),
      observedAt,
      onContractFinding: (finding) => findings.push(finding),
    });

    expect(models).toHaveLength(1);
    expect(models[0]).toMatchObject({
      model_id: "gpt-6.2-cyber",
      aliases: [],
      tasks: ["text_generation"],
      api_endpoints: testCase.responses ? [{ name: "Responses", path: "v1/responses" }] : [],
      capabilities: { batch: "unknown", fine_tuning: "unknown" },
      pricing_state: "unknown",
    });
    expect(findings.flatMap(({ diagnostics }) => diagnostics.map(({ path }) => path))).toEqual(
      testCase.diagnostics,
    );
  });

  it.each([
    {
      rows: ["| Batch | `v1/batches` | Supported |"],
      batch: true,
      diagnostics: [],
    },
    {
      rows: ["| Batch | `v1/batches` | Not supported |"],
      batch: false,
      diagnostics: [],
    },
    {
      rows: ["| Batch | `v1/batches` | Limited |"],
      batch: "unknown",
      diagnostics: ["/models/endpoints/v1/batches/support"],
    },
    {
      rows: ["| Batches | `v1/batches` | Supported |"],
      batch: "unknown",
      diagnostics: ["/models/endpoints/v1/batch/missing", "/models/endpoints/v1/batches"],
    },
    {
      rows: ["| Batch | `v1/batch` | Supported |", "| Batch | `v1/batches` | Supported |"],
      batch: true,
      diagnostics: ["/models/endpoints/v1/batches/duplicate"],
    },
    {
      rows: [
        "| Batch | `v1/batches` | Supported |",
        "| Batch | `v1/batch` | Not supported |",
        "| Batch | `v1/batches` | Supported |",
      ],
      batch: "unknown",
      diagnostics: [
        "/models/endpoints/v1/batch/duplicate",
        "/models/endpoints/v1/batches/duplicate",
      ],
    },
  ])("reads Batch endpoint support from $rows", async ({ rows, batch, diagnostics }) => {
    const value = manifest("openai");
    const source = value.sources.find(({ id }) => id === "openai-models");
    if (source === undefined) throw new Error("Missing OpenAI catalog source");
    const body = (await fixture("openai/compact-catalog.json")).replace(
      "| Batch | `v1/batch` | Supported |",
      rows.join("\\n"),
    );
    const findings: SourceContractEvidence[] = [];
    const { models } = parseSource({
      provider: provider(value),
      source,
      body,
      observedAt,
      onContractFinding: (finding) => findings.push(finding),
    });
    expect(models).toHaveLength(1);
    expect(models[0]).toMatchObject({
      tasks: ["text_generation"],
      capabilities: { batch },
      api_endpoints: [
        { name: "Chat Completions", path: "v1/chat/completions" },
        { name: "Responses", path: "v1/responses" },
        ...(batch === true ? [{ name: "Batch", path: "v1/batches" }] : []),
      ],
    });
    expect(findings.flatMap(({ diagnostics }) => diagnostics.map(({ path }) => path))).toEqual(
      diagnostics,
    );
  });

  it("accepts reviewed Live endpoints and names identical to model IDs", async () => {
    const value = manifest("openai");
    const source = value.sources[0];
    if (source === undefined) throw new Error("Missing OpenAI catalog source");
    const body = (await fixture("openai/catalog.json")).replaceAll(
      "| Realtime |",
      "| Live | `v1/live/sessions` | Supported |\\n| Realtime |",
    );
    const findings: SourceContractEvidence[] = [];
    const models = parseSource({
      provider: provider(value),
      source,
      body,
      observedAt,
      onContractFinding: (finding) => findings.push(finding),
    }).models;
    expect(models[0]?.api_endpoints).toContainEqual({ name: "Live", path: "v1/live/sessions" });
    expect(models[0]?.tasks).toContain("speech_to_speech");
    expect(findings).toEqual([]);
  });

  it.each([
    {
      modelId: "gpt-5.4",
      fixtureName: "catalog",
      omitted: ["v1/assistants", "v1/videos"],
      diagnostics: [],
    },
    {
      modelId: "gpt-6.2-astra",
      fixtureName: "compact-catalog",
      omitted: ["v1/assistants", "v1/videos"],
      diagnostics: [],
    },
    {
      modelId: "gpt-6.2-astra",
      fixtureName: "compact-catalog",
      omitted: ["v1/assistants"],
      diagnostics: ["/models/endpoints/v1/assistants/missing"],
    },
    {
      modelId: "gpt-6.2-astra",
      fixtureName: "compact-catalog",
      omitted: ["v1/assistants", "v1/videos", "v1/realtime"],
      diagnostics: ["/models/endpoints/v1/realtime/missing"],
    },
  ])("checks $modelId endpoint omissions: $omitted", async (testCase) => {
    const value = manifest("openai");
    const source = value.sources.find(({ id }) => id === "openai-models");
    if (source === undefined) throw new Error("Missing OpenAI catalog source");
    const bundle = linkedBundle(await fixture(`openai/${testCase.fixtureName}.json`));
    for (const doc of bundle.documents) {
      if (testCase.fixtureName === "catalog") {
        doc.body = doc.body.replace(
          "| Realtime |",
          "| Live | `v1/live/sessions` | Not supported |\n| Realtime |",
        );
      }
      if (doc.url.endsWith(`/${testCase.modelId}.md`)) {
        doc.body = doc.body
          .split("\n")
          .filter((line) => !testCase.omitted.some((route) => line.includes(`| \`${route}\` |`)))
          .join("\n");
      }
    }
    const findings: SourceContractEvidence[] = [];
    const { models } = parseSource({
      provider: provider(value),
      source,
      body: JSON.stringify(bundle),
      observedAt,
      onContractFinding: (finding) => findings.push(finding),
    });
    expect(models.find(({ model_id }) => model_id === testCase.modelId)?.api_endpoints).toEqual([
      { name: "Chat Completions", path: "v1/chat/completions" },
      { name: "Responses", path: "v1/responses" },
      { name: "Batch", path: "v1/batch" },
    ]);
    expect(findings.flatMap(({ diagnostics }) => diagnostics.map(({ path }) => path))).toEqual(
      testCase.diagnostics,
    );
  });

  it.each([
    ["Supported", "Not supported", "Supported"],
    ["Not supported", "Supported", "Not supported"],
    ["Supported", "Limited", "Supported"],
  ])("withholds contradictory endpoint peers (%s, %s, %s)", async (first, second, third) => {
    const models = await parsed("openai", "openai/catalog.json", undefined, (body) => {
      const bundle = linkedBundle(body);
      const doc = bundle.documents.find(({ url }) => url.endsWith("gpt-5.4.md"));
      if (doc === undefined) throw new Error("Missing GPT fixture");
      doc.body = doc.body.replace(
        "| Chat Completions | `v1/chat/completions` | Supported |",
        [first, second, third]
          .map((value) => `| Chat Completions | \`v1/chat/completions\` | ${value} |`)
          .join("\n"),
      );
      return JSON.stringify(bundle);
    });
    const model = models.find(({ model_id }) => model_id === "gpt-5.4");
    expect(model?.api_endpoints).not.toContainEqual(
      expect.objectContaining({ path: "v1/chat/completions" }),
    );
    expect(model?.api_endpoints).toContainEqual(expect.objectContaining({ path: "v1/responses" }));
    expect(model?.limits.context_tokens).toBe(1050000);
  });
  it("preserves model facts and signals an unreviewed endpoint card", async () => {
    const value = manifest("openai");
    const source = value.sources[0];
    if (source === undefined) throw new Error("Missing OpenAI catalog source");
    const body = (await fixture("openai/catalog.json")).replace(
      "v1/chat/completions",
      "v1/conversations",
    );
    let finding: SourceContractEvidence | undefined;
    const models = parseSource({
      provider: provider(value),
      source,
      body,
      observedAt,
      onContractFinding: (value) => {
        finding = value;
      },
    }).models;
    expect(models).not.toHaveLength(0);
    expect(finding).toMatchObject({ disposition: "accept_with_signal" });
  });
  it("parses scoped API inventory without treating it as the global catalog", async () => {
    const models = await parsed("openai", "openai/api.json", "openai-api");
    expect(models.map((model) => model.model_id)).toEqual(["gpt-5.4", "ft:gpt-5.4:example"]);
  });
  it("reads optional API shutdown dates independently of inventory and creation time", async () => {
    const value = manifest("openai");
    const source = value.sources.find(({ id }) => id === "openai-api");
    if (!source) throw new Error("Missing API source");
    const data = [
      { id: "gpt-5.4", shutdown_date: "2027-01-14" },
      { id: "gpt-realtime", shutdown_date: "2026-07-20" },
      { id: "gpt-6-luna", shutdown_date: null },
      { id: "gpt-invalid", shutdown_date: "2026-02-30" },
      { id: "account-private" },
      { id: "public-alias" },
    ].map((item) => ({ object: "model", created: 1772668800, owned_by: "openai", ...item }));
    const models = parseSource({
      provider: provider(value),
      source,
      observedAt,
      body: JSON.stringify({ data }),
      catalogModels: ["gpt-6-luna", "gpt-invalid"].map((id) => ({
        ...baseModel({
          providerId: "openai",
          id,
          name: id,
          sourceId: "openai-models",
          observedAt,
        }),
        aliases: ["public-alias"],
      })),
    }).models;
    expect(
      models.map(({ model_id, status, retired_at, release_date }) => ({
        model_id,
        status,
        retired_at,
        release_date,
      })),
    ).toEqual([
      {
        model_id: "gpt-5.4",
        status: "deprecated",
        retired_at: "2027-01-14",
        release_date: undefined,
      },
      {
        model_id: "gpt-realtime",
        status: "retired",
        retired_at: "2026-07-20",
        release_date: undefined,
      },
      { model_id: "gpt-6-luna", status: "active", retired_at: undefined, release_date: undefined },
      {
        model_id: "gpt-invalid",
        status: "unknown",
        retired_at: undefined,
        release_date: undefined,
      },
      {
        model_id: "account-private",
        status: "unknown",
        retired_at: undefined,
        release_date: undefined,
      },
      {
        model_id: "public-alias",
        status: "unknown",
        retired_at: undefined,
        release_date: undefined,
      },
    ]);
  });
  it("reads current deprecation headers without admitting endpoint retirements", async () => {
    const models = await parsed("openai", "openai/deprecations-current.md", "openai-deprecations");
    expect(
      models.map(({ model_id, retired_at, replacement_model_ids }) => ({
        model_id,
        retired_at,
        replacement_model_ids,
      })),
    ).toEqual([
      {
        model_id: "gpt-4o-2024-05-13",
        retired_at: "2026-09-28",
        replacement_model_ids: ["gpt-6-luna"],
      },
      {
        model_id: "gpt-realtime",
        retired_at: "2027-01-20",
        replacement_model_ids: ["gpt-realtime-2"],
      },
    ]);
  });
  it("keeps an explicit routed alias inside its matching Markdown card", async () => {
    const body = (await fixture("openai/catalog.json")).replace(
      "GPT-5.4 is a professional reasoning model.",
      "GPT-5.4 is a professional reasoning model. The `gpt-5.4-latest` alias routes requests to GPT-5.4.",
    );
    const value = manifest("openai");
    const source = value.sources[0];
    if (source === undefined) throw new Error("Missing OpenAI catalog source");
    const models = parseSource({ provider: provider(value), source, body, observedAt }).models;
    expect(models.find(({ model_id }) => model_id === "gpt-5.4")?.aliases).toEqual([
      "gpt-5.4-2026-03-05",
      "gpt-5.4-latest",
    ]);
  });
  it("reads abbreviated shutdown months and the current family/snapshot header", async () => {
    const models = await parsed(
      "openai",
      "openai/deprecations-abbreviated.md",
      "openai-deprecations",
    );
    expect(models.map(({ model_id, retired_at }) => ({ model_id, retired_at }))).toEqual([
      { model_id: "gpt-5.3-codex", retired_at: "2027-04-01" },
      { model_id: "gpt-realtime", retired_at: "2027-01-20" },
      { model_id: "tts-1", retired_at: "2027-01-06" },
      { model_id: "whisper-1", retired_at: "2027-02-26" },
    ]);
    const invalid = await parsed(
      "openai",
      "openai/deprecations-abbreviated.md",
      "openai-deprecations",
      (body) => body.replace("Apr 1, 2027", "Apr 31, 2027"),
    );
    expect(invalid.map(({ model_id }) => model_id)).toEqual(["gpt-realtime", "tts-1", "whisper-1"]);
  });
  it("skips an irregular deprecation row without losing valid siblings", async () => {
    const models = await parsed("openai", "openai/deprecations.md", "openai-deprecations", (body) =>
      body.replace("| 2026-09-28", "| malformed |\n| 2026-09-28"),
    );
    expect(models.map(({ model_id }) => model_id)).toEqual([
      "gpt-4o-2024-05-13",
      "gpt-5.4",
      "text-embedding-3-large",
    ]);
  });
  it.each([false, true])(
    "keeps alias evidence when an earlier shutdown is encountered later (%s)",
    async (reverse) => {
      const rows = [
        "| 2026-09-01 | `gpt-test` \\| `gpt-old-alias` |",
        "| 2026-10-01 | `gpt-test` \\| `gpt-new-alias` |",
      ];
      const models = await parsed("openai", "openai/deprecations.md", "openai-deprecations", () =>
        [
          "| Shutdown date | Model |",
          "| --- | --- |",
          ...(reverse ? rows.toReversed() : rows),
        ].join("\n"),
      );
      expect(models[0]?.retired_at).toBe("2026-10-01");
      expect(models[0]?.aliases.toSorted()).toEqual(["gpt-new-alias", "gpt-old-alias"]);
    },
  );
  it("skips a bounded shutdown date without unresolved contract drift", async () => {
    const value = manifest("openai");
    const source = value.sources.find(({ id }) => id === "openai-deprecations");
    if (source === undefined) throw new Error("Missing OpenAI lifecycle source");
    const body = await fixture("openai/deprecations.md");
    const findings: SourceContractEvidence[] = [];
    const models = parseSource({
      provider: provider(value),
      source,
      body,
      observedAt,
      onContractFinding: (evidence) => findings.push(evidence),
    }).models;
    expect(models.map(({ model_id }) => model_id)).toEqual([
      "gpt-4o-2024-05-13",
      "gpt-5.4",
      "text-embedding-3-large",
    ]);
    expect(findings).toEqual([]);
    const unreadableFindings: SourceContractEvidence[] = [];
    parseSource({
      provider: provider(value),
      source,
      body: body.replace("at earliest 2024-06-13", "sometime soon"),
      observedAt,
      onContractFinding: (evidence) => unreadableFindings.push(evidence),
    });
    expect(
      unreadableFindings.flatMap(({ diagnostics }) => diagnostics.map(({ path }) => path)),
    ).toEqual(["/deprecations/shutdown-date"]);
  });
  it("parses lifecycle dates and replacements from deprecation tables", async () => {
    const models = await parsed("openai", "openai/deprecations.md", "openai-deprecations");
    expect(
      models.map(({ model_id, status, retired_at, replacement_model_ids }) => ({
        model_id,
        status,
        retired_at,
        replacement_model_ids,
      })),
    ).toEqual([
      {
        model_id: "gpt-4o-2024-05-13",
        status: "deprecated",
        retired_at: "2026-10-23",
        replacement_model_ids: ["gpt-5.6-sol"],
      },
      {
        model_id: "gpt-5.4",
        status: "deprecated",
        retired_at: "2026-09-28",
        replacement_model_ids: ["gpt-5.6-sol"],
      },
      {
        model_id: "text-embedding-3-large",
        status: "retired",
        retired_at: "2026-02-17",
        replacement_model_ids: ["text-embedding-3-small"],
      },
    ]);
    const value = manifest("openai");
    const lifecycleSource = value.sources.find(({ id }) => id === "openai-deprecations");
    if (lifecycleSource === undefined) throw new Error("Missing OpenAI lifecycle source");
    const current = baseModel({
      providerId: "openai",
      id: "gpt-5.4",
      name: "GPT-5.4",
      sourceId: "openai-models",
      observedAt,
    });
    const bounded = parseSource({
      provider: provider(value),
      source: lifecycleSource,
      body: await fixture("openai/deprecations.md"),
      observedAt,
      catalogModels: [current],
    }).models;
    expect(bounded.map(({ model_id }) => model_id)).toEqual(["gpt-4o-2024-05-13", "gpt-5.4"]);
    expect(bounded.find(({ model_id }) => model_id === "gpt-5.4")?.aliases).toEqual([
      "gpt-5.4-completions",
    ]);
  });
  it("keeps indexed identity when a model page is missing or malformed", async () => {
    const value = manifest("openai");
    const source = value.sources[0];
    if (source === undefined) throw new Error("Missing OpenAI catalog source");
    let finding: SourceContractEvidence | undefined;
    const models = parseSource({
      provider: provider(value),
      source,
      body: await fixture("openai/broken-catalog.json"),
      observedAt,
      onContractFinding: (value) => {
        finding = value;
      },
    }).models;
    expect(models).toEqual([
      expect.objectContaining({ model_id: "gpt-5.4", name: "GPT-5.4", status: "active" }),
    ]);
    expect(finding).toMatchObject({ disposition: "accept_with_signal" });
  });

  it("accepts an indexed shutdown without a card but still signals missing live or invalid cards", async () => {
    const value = manifest("openai");
    const source = value.sources.find(({ id }) => id === "openai-models");
    if (source === undefined) throw new Error("Missing OpenAI catalog source");
    const bundle = linkedBundle(await fixture("openai/compact-catalog.json"));
    const entry = await fixture("openai/shutdown-index.md");
    const parse = (line: string, cards: typeof bundle.documents = []) => {
      const findings: SourceContractEvidence[] = [];
      const { models, inference_prices } = parseSource({
        provider: provider(value),
        source,
        body: JSON.stringify({
          index: { ...bundle.index, body: `${bundle.index.body}\n${line}` },
          documents: [...bundle.documents, ...cards],
        }),
        observedAt,
        onContractFinding: (finding) => findings.push(finding),
      });
      return {
        model: models.find(({ model_id }) => model_id === "o3-mini"),
        inference_prices,
        paths: findings.flatMap(({ diagnostics }) => diagnostics.map(({ path }) => path)),
      };
    };

    const shutdown = parse(entry);
    expect(shutdown.paths).toEqual([]);
    expect(shutdown.model).toEqual({
      ...openAiModel("o3-mini", []),
      status: "retired",
      pricing_state: "not_applicable",
    });
    expect(shutdown.inference_prices?.filter(({ model_id }) => model_id === "o3-mini")).toEqual([]);

    for (const badge of ["", "Deprecated. "]) {
      const missing = parse(entry.replace("Shut down. ", badge));
      expect(missing.paths).toEqual(["/models/o3-mini/document"]);
      expect(missing.model?.pricing_state).toBe("unknown");
    }
    const invalidCard = {
      url: "https://developers.openai.com/api/docs/models/o3-mini.md",
      body: "# Wrong card\n\nModel ID: `o3`",
    };
    expect(parse(entry, [invalidCard]).paths).toEqual(["/models/o3-mini/card"]);
    expect(parse(entry, [invalidCard, invalidCard]).paths).toEqual(["/models/o3-mini/document"]);
  });
});
describe("OpenAI fixed search content", () => {
  it("admits a model-bound content rule without a model row in that pricing source", async () => {
    const value = manifest("openai");
    const source = value.sources.find(({ id }) => id === "openai-pricing");
    if (source === undefined) throw new Error("Missing OpenAI pricing source");
    const model = openAiModel("gpt-4o-mini", ["text_generation"]);
    const quote = (await fixture("openai/fixed-search.md")).match(/For gpt-4o-mini[^\n]+/)?.[0];
    if (quote === undefined) throw new Error("Missing fixed-content quote");
    const result = parseSource({
      provider: provider(value),
      source,
      observedAt,
      catalogModels: [model],
      body: `Tools\n${quote}`,
    });
    expect(result.models).toEqual([]);
    expect(result.commercial_facts).toEqual([
      expect.objectContaining({
        resource_key: "web-search-content:gpt-4o-mini",
        model_refs: [model.uid],
      }),
    ]);
    const partition = assembleParsedProviderPricing(
      "openai",
      observedAt,
      [{ source, ...result }],
      [model],
      value.pricingCategoricalLabels,
    );
    validateParsedPricing(value, source, [model], partition);
    expect(partition?.books[0]?.offers[0]?.terms[0]).toMatchObject({
      kind: "contribution",
      variants: [],
      raw_variants: [expect.objectContaining({ reason: "target_rate_not_normalized" })],
    });
  });
  it.each([false, true])(
    "preserves unrecognized fixed-content evidence alongside normalized rules: %s",
    async (includeKnown) => {
      const value = manifest("openai");
      const source = value.sources.find(({ id }) => id === "openai-pricing");
      if (source === undefined) throw new Error("Missing OpenAI pricing source");
      const body = await fixture("openai/fixed-search.md");
      const fragment =
        "For gpt-4o-mini and gpt-4.1-mini with the non-preview web search tool, search content tokens have an unpublished fixed block size.";
      const modelsSource = parseSource({
        provider: provider(value),
        source,
        body: includeKnown
          ? `${body}\n${fragment}`
          : body.replace(/For gpt-4o-mini[^\n]+/, fragment),
        observedAt,
        catalogModels: [],
      });
      const models = modelsSource.models;
      const partition = assembleParsedProviderPricing(
        "openai",
        observedAt,
        [{ source, ...modelsSource }],
        models,
        value.pricingCategoricalLabels,
      );
      validateParsedPricing(value, source, models, partition);
      const term = partition?.books.find(
        ({ book_key }) => book_key === "service:web-search-content:gpt-4o-mini",
      )?.offers[0]?.terms[0];
      expect(term?.kind).toBe("contribution");
      if (term?.kind !== "contribution") throw new Error("Missing fixed-content term");
      const raw = term.raw_variants;
      expect(raw).toHaveLength(1);
      expect(raw[0]?.observations).toEqual([
        expect.objectContaining({ raw: expect.objectContaining({ fragment }) }),
      ]);
      expect(term.variants).toHaveLength(includeKnown ? 1 : 0);
    },
  );
  it("contributes fixed tokens to the model rate without copying prices or requiring a runtime locator", async () => {
    const value = manifest("openai");
    const source = value.sources.find(({ id }) => id === "openai-pricing");
    if (source === undefined) throw new Error("Missing OpenAI pricing source");
    const body = await fixture("openai/fixed-search.md");
    const parse = (text: string) =>
      parseSource({ provider: provider(value), source, body: text, observedAt, catalogModels: [] });
    const parsedSource = parse(body);
    const facts = parsedSource.commercial_facts ?? [];
    expect(
      facts
        .filter(({ resource_key }) => resource_key.startsWith("web-search-content:"))
        .map(({ model_refs }) => model_refs),
    ).toEqual([["openai/gpt-4.1-mini"], ["openai/gpt-4o-mini"]]);
    const assemble = (result: SourceParseResult) =>
      assembleParsedProviderPricing(
        "openai",
        observedAt,
        [{ source, ...result }],
        result.models,
        value.pricingCategoricalLabels,
      );
    const priceBasis = (text: string, evidence?: string) => {
      const result = parse(text);
      if (evidence !== undefined) {
        const term = result.commercial_facts?.find(
          ({ resource_key }) => resource_key === "web-search-content:gpt-4o-mini",
        )?.terms?.[0];
        const observation = term?.variants[0]?.observations[0];
        if (observation === undefined) throw new Error("Missing fixed-content observation");
        observation.raw["fragment"] = evidence;
      }
      const partition = assemble(result);
      validateParsedPricing(value, source, result.models, partition);
      const term = partition?.books.find(
        ({ book_key }) => book_key === "service:web-search-content:gpt-4o-mini",
      )?.offers[0]?.terms[0];
      if (term?.kind !== "contribution" || term.variants[0] === undefined)
        throw new Error("Missing fixed search rate binding");
      const contribution = term.variants[0];
      const binding = contribution.charge_bindings[0];
      const target = partition?.books
        .flatMap(({ offers }) => offers.flatMap(({ terms }) => terms))
        .find(({ id }) => contribution.target_rate_refs.includes(id));
      if (binding === undefined || target?.kind !== "rate" || target.variants[0] === undefined)
        throw new Error("Missing referenced model input rate");
      return { price: target.variants[0].price.value, methods: binding.quantity_methods };
    };
    expect(priceBasis(body).price).toEqual({ numerator: "3", denominator: "20000000" });
    expect(priceBasis(body.replace("$0.15", "$0.25")).price).toEqual({
      numerator: "1",
      denominator: "4000000",
    });
    expect(priceBasis(body.replace("8,000", "9,000")).methods).not.toEqual(
      priceBasis(body).methods,
    );
    expect(priceBasis(body, "A 999,000-token fixed block.")).toEqual(priceBasis(body));
  });
  it("reads fixed search content when model names use inline code spans", async () => {
    const value = manifest("openai");
    const source = value.sources.find(({ id }) => id === "openai-pricing");
    if (source === undefined) throw new Error("Missing OpenAI pricing source");
    const body = (await fixture("openai/fixed-search.md")).replace(
      "For gpt-4o-mini and gpt-4.1-mini with the non-preview web search tool",
      "For `gpt-4o-mini` and `gpt-4.1-mini` with the non-preview web search tool",
    );
    const items: PricingReconciliationItem[] = [];
    const result = parseSource({
      provider: provider(value),
      source,
      body,
      observedAt,
      catalogModels: [],
      onPricingReconciliation: (item) => items.push(item),
    });
    const partition = assembleParsedProviderPricing(
      "openai",
      observedAt,
      [{ source, ...result }],
      result.models,
      value.pricingCategoricalLabels,
    );
    validateParsedPricing(value, source, result.models, partition);
    if (partition !== undefined) validateAdoptedTopology(partition);
    const term = partition?.books.find(
      ({ book_key }) => book_key === "service:web-search-content:gpt-4o-mini",
    )?.offers[0]?.terms[0];
    expect(term?.kind).toBe("contribution");
    if (term?.kind !== "contribution") throw new Error("Missing fixed-content term");
    expect(term.variants).toHaveLength(1);
    expect(term.raw_variants).toEqual([]);
    expect(term.variants[0]?.observations).toEqual([
      expect.objectContaining({
        raw: expect.objectContaining({
          fragment:
            "For `gpt-4o-mini` and `gpt-4.1-mini` with the non-preview web search tool, search content tokens are billed as a fixed block of 8,000 input tokens per call.",
        }),
      }),
    ]);
    expect(
      items.filter(({ reason_code }) => reason_code === "fixed_search_content_rule"),
    ).toHaveLength(1);
  });
  it.each(["missing", "unreadable", "conflicting", "equal", "outside-tools"] as const)(
    "contains fixed-content dependency and source ownership failures: %s",
    async (scenario) => {
      const value = manifest("openai");
      const source = value.sources.find(({ id }) => id === "openai-pricing");
      if (source === undefined) throw new Error("Missing OpenAI pricing source");
      let body = await fixture("openai/fixed-search.md");
      const quote = body.match(/For gpt-4o-mini[^\n]+/)?.[0];
      if (quote === undefined) throw new Error("Missing fixed-content fixture quote");
      switch (scenario) {
        case "missing":
          body = body.replace("$0.15", "-");
          break;
        case "unreadable":
          body = body.replace("$0.15", "TBD");
          break;
        case "conflicting":
          body += `\n${quote.replace("8,000", "9,000")}`;
          break;
        case "equal":
          body += `\n${quote.replace("8,000", "8000")}`;
          break;
        case "outside-tools":
          body = body.replace(quote, `Finetuning\n${quote}`);
          break;
      }
      const items: PricingReconciliationItem[] = [];
      const result = parseSource({
        provider: provider(value),
        source,
        body,
        observedAt,
        catalogModels: [],
        onPricingReconciliation: (item) => items.push(item),
      });
      const partition = assembleParsedProviderPricing(
        "openai",
        observedAt,
        [{ source, ...result }],
        result.models,
        value.pricingCategoricalLabels,
      );
      validateParsedPricing(value, source, result.models, partition);
      const term = partition?.books.find(
        ({ book_key }) => book_key === "service:web-search-content:gpt-4o-mini",
      )?.offers[0]?.terms[0];
      if (scenario === "outside-tools") {
        expect(term).toBeUndefined();
        return;
      }
      if (term?.kind !== "contribution") throw new Error("Missing fixed-content contribution");
      expect(term.variants).toHaveLength(scenario === "equal" ? 1 : 0);
      expect(term.raw_variants.map(({ reason }) => reason)).toEqual(
        scenario === "equal"
          ? []
          : [scenario === "conflicting" ? "conflicting_values" : "target_rate_not_normalized"],
      );
      expect(
        items.filter(({ reason_code }) => reason_code === "fixed_search_content_rule"),
      ).toHaveLength(scenario === "equal" || scenario === "conflicting" ? 2 : 1);
    },
  );
});
