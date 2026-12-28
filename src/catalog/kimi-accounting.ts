import { z } from "zod";
import { modelIdSchema } from "./identity.ts";
import { markdownProse, markdownSection } from "./markdown.ts";
import { finalizePricingInputs } from "./pricing-input.ts";
import type { PricingReconciliationItem } from "./pricing-reconciliation.ts";
import type { SourcePricingInputFact } from "./pricing-source.ts";
import { contractExtensionEvidence, type SourceContractEvidence } from "./source-contract.ts";

interface OpenApiInput {
  spec: unknown;
  sourceRef: string;
  baseUrl: string;
  cacheGuide?: string;
  onFinding?: (evidence: SourceContractEvidence) => void;
  onReconciliation?: (item: PricingReconciliationItem) => void;
}

interface DocumentInput {
  documents: readonly { url: string; body: string }[];
  sourceRef: string;
  onFinding?: (evidence: SourceContractEvidence) => void;
  onReconciliation?: (item: PricingReconciliationItem) => void;
}

interface DocumentRequirement {
  path: string;
  markers: readonly RegExp[];
  verify?: (body: string) => boolean;
}

type PricingInputContract = {
  fact: Omit<SourcePricingInputFact, "source_ref">;
  requirements: readonly DocumentRequirement[];
};

export interface KimiEndpointClaim {
  name: string;
  path: string;
  modelIds: string[];
}

export interface KimiOpenApiAccounting {
  endpoints: KimiEndpointClaim[];
  pricingInputs: SourcePricingInputFact[];
}

interface JsonSpec {
  paths: Record<string, unknown>;
  schemas: Record<string, unknown>;
}

interface InputContract {
  key: string;
  channel: SourcePricingInputFact["channel"];
  locator: SourcePricingInputFact["locator"];
  availability: SourcePricingInputFact["availability"];
  verify: (spec: JsonSpec) => void;
}

const openApiSchema = z.object({
  paths: z.record(z.string(), z.unknown()),
  components: z.object({ schemas: z.record(z.string(), z.unknown()) }),
});
const objectSchema = z.record(z.string(), z.unknown());
const schemaRef = z.string().regex(/^#\/components\/schemas\/[A-Za-z0-9]+$/);
const referenceSchema = z.object({ $ref: schemaRef });
const modelDiscriminatorSchema = z.object({
  propertyName: z.literal("model"),
  mapping: z.record(modelIdSchema, schemaRef),
});
const chatPath = "/v1/chat/completions";
const responsesPath = "/v1/responses";
const messagesPath = "/anthropic/v1/messages";

const openApiContracts: readonly InputContract[] = [
  ...chatUsage("input_tokens", "prompt_tokens"),
  ...chatUsage("cached_input_tokens", "cached_tokens"),
  ...chatUsage("output_tokens", "completion_tokens"),
  ...chatUsage("cache_write_tokens", "prompt_tokens_details.cache_write_tokens"),
  responseUsage("input_tokens", ["input_tokens"], /including cached tokens|含命中缓存/i),
  responseUsage("cached_input_tokens", ["input_tokens_details", "cached_tokens"]),
  responseUsage("cache_write_tokens", ["input_tokens_details", "cache_write_tokens"]),
  responseUsage("output_tokens", ["output_tokens"], /including reasoning tokens|含推理 Token/i),
  ...messagesUsage("uncached_input_tokens", ["input_tokens"], /excluding cache hits|不含命中缓存/i),
  ...messagesUsage("cached_input_tokens", ["cache_read_input_tokens"]),
  ...messagesUsage("cache_write_tokens", ["cache_creation_input_tokens"]),
  ...messagesUsage("output_tokens", ["output_tokens"], /including reasoning tokens|含推理 Token/i),
];

export function extractKimiOpenApiAccounting(input: OpenApiInput): KimiOpenApiAccounting {
  const parsed = openApiSchema.parse(input.spec);
  const spec = { paths: parsed.paths, schemas: parsed.components.schemas };
  const endpoints = [
    ...reviewEndpoint(input, "responses_endpoint_contract", () => responsesEndpoint(spec)),
    ...reviewEndpoint(input, "messages_endpoint_contract", () => messagesEndpoint(spec)),
  ];
  const region = regionKey(input.baseUrl);
  const request = object(requestSchema(spec, chatPath));
  const mapping = object(property(property(request, "discriminator"), "mapping"));
  const chatModels = Object.keys(mapping).map((id) => modelIdSchema.parse(id));
  const ttlContracts = [300, 3600]
    .flatMap((ttl) =>
      messagesUsage(
        `cache_write_tokens.ttl_${ttl}`,
        ["cache_creation", ttl === 300 ? "ephemeral_5m_input_tokens" : "ephemeral_1h_input_tokens"],
        ttl === 300 ? /5m|5[- ]minute|5\s*分钟/i : /1h|1[- ]hour|1\s*小时/i,
      ),
    )
    .filter((contract) => {
      try {
        return (
          schemaAt(spec, messageSchema(spec, contract.channel === "stream_event"), [
            "usage",
            "cache_creation",
          ]) !== undefined
        );
      } catch {
        return false;
      }
    });
  const contracts = [...openApiContracts, ...ttlContracts];
  const guidePartition = cachePartition(input.cacheGuide);
  const facts: SourcePricingInputFact[] = [
    {
      key: `request.api_origin.${region}`,
      channel: "request",
      locator: { kind: "provider_field", value: "HttpRequest.api_origin" },
      availability: "always",
      source_ref: input.sourceRef,
    },
    ...contracts.flatMap((contract) => {
      try {
        contract.verify(spec);
        const modelIds = contract.key.startsWith("chat.")
          ? chatModels
          : (endpoints.find(
              ({ path }) =>
                path === (contract.key.startsWith("responses.") ? responsesPath : messagesPath),
            )?.modelIds ?? []);
        if (modelIds.length === 0) return [];
        return [
          {
            key: profiledKey(spec, contract, input.onFinding, guidePartition),
            channel: contract.channel,
            locator: contract.locator,
            availability: contract.availability,
            source_ref: input.sourceRef,
            model_refs: modelIds
              .map((id) => `kimi/${id}`)
              .sort((left, right) => left.localeCompare(right)),
          } satisfies SourcePricingInputFact,
        ];
      } catch {
        input.onFinding?.(contractExtensionEvidence([`/pricing-inputs/${contract.key}`]));
        return [];
      }
    }),
  ];
  const pricingInputs = finalizePricingInputs(
    facts,
    contracts.length + 1,
    "Kimi OpenAPI pricing inputs",
    input.onReconciliation,
  );
  return { endpoints, pricingInputs };
}

export function extractKimiCommercialPricingInputs(input: DocumentInput): SourcePricingInputFact[] {
  const documents = new Map<string, string[]>();
  for (const { url, body } of input.documents) {
    const path = normalizePath(new URL(url).pathname);
    const bodies = documents.get(path) ?? [];
    bodies.push(body);
    documents.set(path, bodies);
  }
  const priceTools = documents.get("/docs/pricing/tools");
  const priceToolsBody = priceTools?.length === 1 ? priceTools[0] : undefined;
  const currentTools = documents.has("/docs/pricing/websearch");
  const retiredChatWebSearch =
    currentTools || (priceToolsBody !== undefined && chatWebSearchRetired(priceToolsBody));
  const chatWebSearchContract: PricingInputContract = {
    fact: {
      key: "web_search.chat.billable_calls",
      channel: "response",
      locator: {
        kind: "provider_field",
        value: "KimiChatResponse.billable_builtin_web_search_calls",
      },
      availability: "success_only",
    },
    requirements: [
      {
        path: "/docs/pricing/tools",
        markers: [/finish_reason\s*=\s*tool_calls/, /tool_call\.function\.name\s*=\s*\$web_search/],
      },
      { path: "/docs/guide/use-web-search", markers: [/\$web_search/, /tool_calls?/] },
    ],
  };
  const contracts: ReadonlyArray<PricingInputContract> = [
    batchContract("input_tokens", "prompt_tokens"),
    batchContract("output_tokens", "completion_tokens"),
    ...(retiredChatWebSearch ? [] : [chatWebSearchContract]),
    ...(currentTools
      ? []
      : [
          {
            fact: {
              key: "web_search.formula.created_fibers",
              channel: "response",
              locator: {
                kind: "provider_field",
                value: "KimiFormulaFiber.created_web_search_fibers",
              },
              availability: "success_only",
            },
            requirements: [
              {
                path: "/docs/guide/use-official-tools",
                markers: [
                  /moonshot\/web-search:latest/,
                  /POST \/v1\/formulas\/\{uri\}\/fibers/,
                  /(?:produces the tool(?:\\)?_call billing|产生\s*(?:工具调用|tool(?:\\)?_call)\s*计费)/i,
                ],
              },
            ],
          } satisfies PricingInputContract,
        ]),
  ];
  const facts = contracts.flatMap(({ fact, requirements }): SourcePricingInputFact[] => {
    const present = requirements.every(({ path, markers, verify }) => {
      const bodies = documents.get(path);
      const body = bodies?.[0];
      return (
        bodies?.length === 1 &&
        body !== undefined &&
        markers.every((marker) => marker.test(body)) &&
        (verify === undefined || verify(body))
      );
    });
    if (!present) {
      input.onFinding?.(contractExtensionEvidence([`/pricing-inputs/${fact.key}`]));
      return [];
    }
    return [{ ...fact, source_ref: input.sourceRef }];
  });
  return finalizePricingInputs(
    facts,
    contracts.length,
    "Kimi commercial pricing inputs",
    input.onReconciliation,
  );
}

/**
 * Kimi retired the billed Chat `$web_search` tool on 2026-10-20. Once the pricing page documents
 * the Responses `web_search` tool and the `/v1/tools` endpoints and drops the Chat trigger, the
 * billed Chat route has no published price or applicability and its input must not be expected.
 */
function chatWebSearchRetired(priceTools: string): boolean {
  const publishesChatTrigger =
    /finish_reason\s*=\s*tool_calls/.test(priceTools) &&
    /tool_call\.function\.name\s*=\s*\$web_search/.test(priceTools);
  return (
    !publishesChatTrigger && /web_search_call/.test(priceTools) && /\/v1\/tools\//.test(priceTools)
  );
}

function chatUsage(signal: string, field: string): InputContract[] {
  return [
    openApiInput(
      `chat.${signal}`,
      "response",
      `/usage/${field.replaceAll(".", "/")}`,
      "success_only",
      (spec) => {
        integerField(spec, responseSchema(spec, chatPath, "application/json"), [
          "usage",
          ...field.split("."),
        ]);
      },
    ),
    openApiInput(
      `chat.stream.${signal}`,
      "stream_event",
      `/usage/${field.replaceAll(".", "/")}`,
      "terminal_only",
      (spec) => {
        integerField(spec, responseSchema(spec, chatPath, "text/event-stream"), [
          "usage",
          ...field.split("."),
        ]);
        chatStreamingUsage(spec);
      },
    ),
  ];
}

function responseUsage(
  signal: string,
  path: readonly string[],
  description?: RegExp,
): InputContract {
  return openApiInput(
    `responses.${signal}`,
    "response",
    `/usage/${path.join("/")}`,
    "success_only",
    (spec) =>
      integerField(
        spec,
        responseSchema(spec, responsesPath, "application/json"),
        ["usage", ...path],
        description,
      ),
  );
}

function messagesUsage(
  signal: string,
  path: readonly string[],
  description?: RegExp,
): InputContract[] {
  return [
    openApiInput(
      `messages.${signal}`,
      "response",
      `/usage/${path.join("/")}`,
      "success_only",
      (spec) => integerField(spec, messageSchema(spec, false), ["usage", ...path], description),
    ),
    openApiInput(
      `messages.stream.${signal}`,
      "stream_event",
      `/usage/${path.join("/")}`,
      "terminal_only",
      (spec) => {
        integerField(spec, messageSchema(spec, true), ["usage", ...path], description);
      },
    ),
  ];
}

function messageSchema(spec: JsonSpec, streaming: boolean): unknown {
  if (!streaming) return responseSchema(spec, messagesPath, "application/json");
  const stream = dereference(spec, responseSchema(spec, messagesPath, "text/event-stream"));
  const delta = oneOf(stream).filter((candidate) => object(candidate).title === "message_delta");
  if (delta.length !== 1) throw new Error("Kimi Messages stream omitted message_delta");
  return delta[0];
}

function profiledKey(
  spec: JsonSpec,
  contract: InputContract,
  onFinding: OpenApiInput["onFinding"],
  guidePartition: boolean,
): string {
  const streaming = contract.channel === "stream_event";
  if (contract.key === "chat.input_tokens" || contract.key === "chat.stream.input_tokens") {
    try {
      const schema = responseSchema(
        spec,
        chatPath,
        streaming ? "text/event-stream" : "application/json",
      );
      integerField(spec, schema, ["usage", "prompt_tokens_details", "cache_write_tokens"]);
      const details = object(schemaAt(spec, schema, ["usage", "prompt_tokens_details"]));
      if (
        guidePartition ||
        /cached_tokens.*cache_write_tokens.*(?:mutually exclusive.*sum to prompt_tokens|互斥.*等于 prompt_tokens)/i.test(
          String(details.description),
        )
      )
        return `${contract.key}.cache_write_partition`;
      onFinding?.(
        contractExtensionEvidence([`/pricing-inputs/${contract.key}/cache_write_partition`]),
      );
    } catch {
      /* A weak total-input contract survives without an unproved partition. */
    }
  }
  if (contract.key === "responses.input_tokens" && guidePartition) {
    try {
      const schema = responseSchema(spec, responsesPath, "application/json");
      integerField(spec, schema, ["usage", "input_tokens_details", "cached_tokens"]);
      integerField(spec, schema, ["usage", "input_tokens_details", "cache_write_tokens"]);
      return `${contract.key}.cache_write_partition`;
    } catch {
      /* Keep the independently typed total after a missing partition field. */
    }
  }
  if (
    contract.key === "messages.uncached_input_tokens" ||
    contract.key === "messages.stream.uncached_input_tokens"
  ) {
    try {
      const schema = messageSchema(spec, streaming);
      integerField(spec, schema, ["usage", "cache_creation_input_tokens"]);
      const field = object(schemaAt(spec, schema, ["usage", "input_tokens"]));
      if (
        /excluding cache hits and cache writes|不含命中缓存与写入缓存/i.test(
          String(field.description),
        )
      )
        return `${contract.key}.excludes_cache_writes`;
      onFinding?.(
        contractExtensionEvidence([`/pricing-inputs/${contract.key}/excludes_cache_writes`]),
      );
    } catch {
      /* Preserve the weaker read-cache-only contract. */
    }
  }
  return contract.key;
}

function cachePartition(body: string | undefined): boolean {
  if (body === undefined) return false;
  const section =
    markdownSection(body, 2, "查看缓存读写用量") ?? markdownSection(body, 2, "Check cache usage");
  const prose = markdownProse(section ?? "")
    .split("\n")
    .filter((line) => !/^\s*>/.test(line))
    .join("\n");
  return (
    [
      "usage.input_tokens",
      "usage.input_tokens_details.cached_tokens",
      "usage.input_tokens_details.cache_write_tokens",
    ].every((field) => prose.includes(`\`${field}\``)) &&
    (prose.includes(
      "对于 Chat Completions API 和 Responses API，缓存读取、缓存写入和未缓存部分互斥，三者之和等于总输入 Token 数",
    ) ||
      prose.includes(
        "For the Chat Completions and Responses APIs, cache reads, cache writes, and the uncached remainder are mutually exclusive and sum to total input tokens",
      ))
  );
}

function openApiInput(
  key: string,
  channel: SourcePricingInputFact["channel"],
  pointer: string,
  availability: SourcePricingInputFact["availability"],
  verify: InputContract["verify"],
): InputContract {
  return {
    key,
    channel,
    locator: { kind: "json_pointer", value: pointer },
    availability,
    verify,
  };
}

function batchContract(signal: string, field: string): PricingInputContract {
  return {
    fact: {
      key: `batch.result.${signal}`,
      channel: "result",
      locator: { kind: "json_pointer", value: `/response/body/usage/${field}` },
      availability: "success_only",
    },
    requirements: [
      {
        path: "/docs/guide/use-batch-api",
        markers: [],
        verify: (body) => batchUsageExample(body, field),
      },
      {
        path: "/docs/api/batch-create",
        markers: [/POST \/v1\/batches/, /\/v1\/chat\/completions/],
      },
    ],
  };
}

function batchUsageExample(body: string, field: string): boolean {
  const usage = z.object({
    response: z.object({ body: z.object({ usage: z.record(z.string(), z.unknown()) }) }),
  });
  const values = [...body.matchAll(/```json\b[^\r\n]*\r?\n([\s\S]*?)```/g)].flatMap((match) => {
    try {
      const parsed = usage.safeParse(JSON.parse(match[1] ?? ""));
      return parsed.success ? [parsed.data.response.body.usage[field]] : [];
    } catch {
      return [];
    }
  });
  return values.length === 1 && z.number().int().nonnegative().safeParse(values[0]).success;
}

function responsesEndpoint(spec: JsonSpec): KimiEndpointClaim {
  const request = object(dereference(spec, requestSchema(spec, responsesPath)));
  let modelIds = discriminatedModelIds(spec, request);
  if (modelIds === undefined) {
    const model = object(schemaAt(spec, request, ["model"]));
    modelIds = documentedModelIds(model);
    if (typeof model.example !== "string" || !modelIds?.includes(model.example))
      throw new Error("Kimi Responses model scope changed");
  }
  responseSchema(spec, responsesPath, "application/json");
  responseSchema(spec, responsesPath, "text/event-stream");
  return { name: "Responses", path: responsesPath, modelIds };
}

function messagesEndpoint(spec: JsonSpec): KimiEndpointClaim {
  const request = object(dereference(spec, requestSchema(spec, messagesPath)));
  let modelIds = discriminatedModelIds(spec, request);
  if (modelIds === undefined) {
    const model = object(schemaAt(spec, request, ["model"]));
    modelIds = z.array(modelIdSchema).parse(model.enum);
    const documented = documentedModelIds(model);
    if (
      documented !== undefined &&
      (modelIds.length !== documented.length || modelIds.some((id) => !documented.includes(id)))
    )
      throw new Error("Kimi Messages model scope changed");
  }
  responseSchema(spec, messagesPath, "application/json");
  responseSchema(spec, messagesPath, "text/event-stream");
  return { name: "Anthropic Messages", path: messagesPath, modelIds };
}

function discriminatedModelIds(
  spec: JsonSpec,
  request: Record<string, unknown>,
): string[] | undefined {
  if (request.discriminator === undefined) return undefined;
  const { mapping } = modelDiscriminatorSchema.parse(request.discriminator);
  const unmatched = new Map(Object.entries(mapping));
  const modelIds = [...unmatched.keys()];
  const branches = oneOf(request).map((branch) => referenceSchema.parse(branch).$ref);
  if (modelIds.length === 0 || branches.length === 0)
    throw new Error("Kimi endpoint omitted discriminated model scope");
  for (const $ref of branches) {
    const model = object(property(inheritedProperties(spec, { $ref }), "model"));
    for (const id of z.array(modelIdSchema).min(1).parse(model.enum)) {
      if (unmatched.get(id) !== $ref)
        throw new Error("Kimi endpoint discriminator disagrees with request model enum");
      unmatched.delete(id);
    }
  }
  if (unmatched.size !== 0)
    throw new Error("Kimi endpoint discriminator maps models outside its request branches");
  return modelIds;
}

function documentedModelIds(model: Record<string, unknown>): string[] | undefined {
  const description = typeof model.description === "string" ? model.description : "";
  const clause = description.match(/(?:currently supports|当前支持)(.+)$/s)?.[1];
  if (clause === undefined) return undefined;
  const ids = [...clause.matchAll(/`([^`]+)`/g)].flatMap((match) => {
    const parsed = modelIdSchema.safeParse(match[1]);
    return parsed.success ? [parsed.data] : [];
  });
  if (ids.length === 0) throw new Error("Kimi endpoint documented no model IDs");
  return ids;
}

function reviewEndpoint(
  input: OpenApiInput,
  reasonCode: string,
  claim: () => KimiEndpointClaim,
): KimiEndpointClaim[] {
  try {
    return [claim()];
  } catch (error) {
    input.onFinding?.(contractExtensionEvidence([`/paths/${reasonCode}`]));
    input.onReconciliation?.({
      disposition: "unbound",
      reason_code: reasonCode,
      sample: error instanceof Error ? error.message : String(error),
    });
    return [];
  }
}

function regionKey(baseUrl: string): "china" | "international" {
  if (baseUrl === "https://api.moonshot.cn") return "china";
  if (baseUrl === "https://api.moonshot.ai") return "international";
  throw new Error(`Unsupported Kimi API origin: ${baseUrl}`);
}

function requestSchema(spec: JsonSpec, path: string): unknown {
  const post = object(property(object(property(spec.paths, path)), "post"));
  const requestBody = object(property(post, "requestBody"));
  const content = object(property(requestBody, "content"));
  return property(object(property(content, "application/json")), "schema");
}

function responseSchema(spec: JsonSpec, path: string, mediaType: string): unknown {
  const post = object(property(object(property(spec.paths, path)), "post"));
  const responses = object(property(post, "responses"));
  const success = object(property(responses, "200"));
  const content = object(property(success, "content"));
  return property(object(property(content, mediaType)), "schema");
}

function chatStreamingUsage(spec: JsonSpec): void {
  const request = object(requestSchema(spec, chatPath));
  const discriminator = object(property(request, "discriminator"));
  const mapping = object(property(discriminator, "mapping"));
  const refs = [
    ...new Set(Object.values(mapping).map((value) => referenceSchema.parse({ $ref: value }).$ref)),
  ];
  for (const ref of refs) {
    const properties = inheritedProperties(spec, { $ref: ref });
    const streamOptions = properties.stream_options;
    if (streamOptions === undefined) throw new Error("Kimi Chat stream omitted include_usage");
    const field = object(schemaAt(spec, streamOptions, ["include_usage"]));
    const description = String(field.description);
    if (
      field.type !== "boolean" ||
      !/(?:entire request|整个请求)/i.test(description) ||
      !/(?:interrupted|流中断)/i.test(description)
    )
      throw new Error("Kimi Chat stream usage scope changed");
  }
}

function inheritedProperties(
  spec: JsonSpec,
  schema: unknown,
  seen: ReadonlySet<string> = new Set(),
): Record<string, unknown> {
  const reference = referenceSchema.safeParse(schema);
  if (reference.success) {
    const ref = reference.data.$ref;
    if (seen.has(ref)) throw new Error("Kimi schema inheritance cycles");
    return inheritedProperties(spec, dereference(spec, { $ref: ref }), new Set([...seen, ref]));
  }
  const value = object(schema);
  const merged: Record<string, unknown> = {};
  const parts = value.allOf === undefined ? [] : z.array(z.unknown()).parse(value.allOf);
  for (const part of parts) Object.assign(merged, inheritedProperties(spec, part, seen));
  if (value.properties !== undefined) Object.assign(merged, object(value.properties));
  if (Object.keys(merged).length === 0)
    throw new Error("Kimi schema published no inherited properties");
  return merged;
}

function integerField(
  spec: JsonSpec,
  schema: unknown,
  path: readonly string[],
  description?: RegExp,
): void {
  const field = object(schemaAt(spec, schema, path));
  if (field.type !== "integer") throw new Error(`Kimi usage field ${path.join(".")} changed`);
  if (description !== undefined && !description.test(String(field.description)))
    throw new Error(`Kimi usage field ${path.join(".")} semantics changed`);
}

function schemaAt(spec: JsonSpec, schema: unknown, path: readonly string[]): unknown {
  let current = dereferenceNonNull(spec, schema);
  for (const segment of path) {
    const properties = object(property(current, "properties"));
    current = dereferenceNonNull(spec, property(properties, segment));
  }
  return current;
}

function dereferenceNonNull(spec: JsonSpec, schema: unknown): unknown {
  const resolved = dereference(spec, schema);
  const variants = oneOf(resolved);
  if (variants.length === 0) return resolved;
  const nonNull = variants.filter((candidate) => object(candidate).type !== "null");
  if (nonNull.length !== 1) throw new Error("Kimi schema union is ambiguous");
  return dereference(spec, nonNull[0]);
}

function dereference(spec: JsonSpec, schema: unknown): unknown {
  const reference = referenceSchema.safeParse(schema);
  if (!reference.success) return schema;
  const name = reference.data.$ref.split("/").at(-1);
  if (name === undefined || spec.schemas[name] === undefined)
    throw new Error(`Kimi schema reference is missing: ${reference.data.$ref}`);
  return spec.schemas[name];
}

function property(value: unknown, key: string): unknown {
  const result = object(value)[key];
  if (result === undefined) throw new Error(`Kimi schema omitted ${key}`);
  return result;
}

function oneOf(value: unknown): unknown[] {
  const variants = object(value).oneOf;
  return variants === undefined ? [] : z.array(z.unknown()).parse(variants);
}

function object(value: unknown): Record<string, unknown> {
  return objectSchema.parse(value);
}

function normalizePath(path: string): string {
  return path.replace(/\/$/, "");
}
