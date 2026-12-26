import { finalizePricingInputs } from "./pricing-input.ts";
import { openApiYamlSchemaReader } from "./openapi-yaml.ts";
import { yamlBlock, yamlPath } from "./yaml.ts";
import type { PricingReconciliationItem } from "./pricing-reconciliation.ts";
import type { SourcePricingInputFact } from "./pricing-source.ts";
import { contractExtensionEvidence, type SourceContractEvidence } from "./source-contract.ts";

interface Input {
  documents: ReadonlyMap<string, string>;
  sourceRef: string;
  onFinding?: (evidence: SourceContractEvidence) => void;
  onReconciliation?: (item: PricingReconciliationItem) => void;
}

interface Contract {
  fact: Omit<SourcePricingInputFact, "source_ref">;
  requirements: readonly { url: string; markers: readonly RegExp[] }[];
  nativeUsage?: {
    schema: NativeOperation["response" | "stream"];
    releaseMarkers: readonly RegExp[];
  };
  openAiUsage?: { operation: OpenAiOperation; conversion: RegExp };
}

const usageUrl = "https://docs.ollama.com/api/usage.md";
const compatibilityUrl = "https://docs.ollama.com/api/openai-compatibility.md";
const openapiUrl = "https://docs.ollama.com/openapi.yaml";
export const ollamaUsageRelease = "v0.40.16";
export const ollamaUsageSourceBase = `https://raw.githubusercontent.com/ollama/ollama/${ollamaUsageRelease}`;
const typesUrl = `${ollamaUsageSourceBase}/api/types.go`;
const openaiUrl = `${ollamaUsageSourceBase}/openai/openai.go`;
const responsesUrl = `${ollamaUsageSourceBase}/openai/responses.go`;
const middlewareUrl = `${ollamaUsageSourceBase}/middleware/openai.go`;

const nativeOperations = [
  {
    protocol: "generate",
    path: "/api/generate",
    response: "GenerateResponse",
    stream: "GenerateStreamEvent",
  },
  { protocol: "chat", path: "/api/chat", response: "ChatResponse", stream: "ChatStreamEvent" },
] as const;
type NativeOperation = (typeof nativeOperations)[number];

const openAiOperations = [
  {
    protocol: "chat",
    path: "/v1/chat/completions",
    response: "OpenAIChatCompletionResponse",
    writer: "ChatWriter",
    converter: "ToUsage",
  },
  {
    protocol: "completions",
    path: "/v1/completions",
    response: "OpenAITextCompletionResponse",
    writer: "CompleteWriter",
    converter: "ToUsageGenerate",
  },
] as const;
type OpenAiOperation = (typeof openAiOperations)[number];

const contracts: readonly Contract[] = [
  ...nativeOperations.flatMap(nativeContracts),
  ...openAiOperations.flatMap(openAiContracts),
  ...responsesContracts(),
];
const requiredUrls = new Set([
  typesUrl,
  openaiUrl,
  ...contracts.flatMap(({ requirements }) => requirements.map(({ url }) => url)),
]);

export function extractOllamaPricingInputs(input: Input): SourcePricingInputFact[] {
  const documents = new Map<string, string>();
  for (const url of requiredUrls) {
    const body = input.documents.get(url);
    if (body !== undefined)
      documents.set(url, body.replace(/\\([_$*])/g, "$1").replace(/\s+/g, " "));
  }
  const nativeTypes = documents.get(typesUrl);
  const openapi = input.documents.get(openapiUrl) ?? "";
  const openAiTypes = documents.get(openaiUrl);
  const middleware = input.documents.get(middlewareUrl) ?? "";
  const nativeSchemaUsage =
    nativeTypes === undefined
      ? openApiNativeUsage(openapi, documents.get(usageUrl) ?? "", middleware, openAiTypes ?? "")
      : undefined;
  const openApiUsage = openAiTypes === undefined ? openApiCompletionUsage(openapi) : undefined;
  const streamPaths = new Set(
    openAiOperations
      .filter((operation) => hasCompletionUsageChunk(middleware, operation))
      .map(({ path }) => path),
  );
  const facts = contracts.flatMap(
    ({ fact, requirements, nativeUsage, openAiUsage }): SourcePricingInputFact[] => {
      const present =
        requirements.every(({ url, markers }) => {
          const body = documents.get(url);
          return body !== undefined && markers.every((marker) => marker.test(body));
        }) &&
        (nativeUsage === undefined ||
          (nativeTypes === undefined
            ? nativeSchemaUsage?.(nativeUsage.schema, fact) === true
            : nativeUsage.releaseMarkers.every((marker) => marker.test(nativeTypes)))) &&
        (openAiUsage === undefined ||
          ((fact.channel !== "stream_event" || streamPaths.has(openAiUsage.operation.path)) &&
            (openAiTypes === undefined
              ? openApiUsage?.(openAiUsage.operation, fact) === true
              : openAiUsage.conversion.test(openAiTypes))));
      if (!present) {
        input.onFinding?.(contractExtensionEvidence([`/pricing-inputs/${fact.key}`]));
        return [];
      }
      return [{ ...fact, source_ref: input.sourceRef }];
    },
  );
  const systemOne = systemOneInput(input);
  return finalizePricingInputs(
    [...facts, ...systemOne.facts],
    contracts.length + systemOne.expected,
    "Ollama pricing inputs",
    input.onReconciliation,
  );
}

function systemOneInput(input: Input): { facts: SourcePricingInputFact[]; expected: number } {
  const body = input.documents.get(openapiUrl) ?? "";
  const operation = yamlPath(body, ["paths", "/v1/systemone", "post"]);
  if (operation === undefined) return { facts: [], expected: 0 };
  const servers = yamlBlock(operation, "servers", 6);
  const schema = yamlPath(body, [
    "paths",
    "/v1/systemone",
    "post",
    "responses",
    "200",
    "content",
    "application/json",
    "schema",
  ]);
  const reference = schema?.match(
    /^\s{16}\$ref: ["']#\/components\/schemas\/SystemOneResponse["']$/gm,
  );
  const types = openApiYamlSchemaReader(body)("SystemOneResponse", ["usage", "input_tokens"]);
  if (
    !/^        - url: https:\/\/ollama\.com$/m.test(servers ?? "") ||
    reference?.length !== 1 ||
    types.length !== 1 ||
    types[0] !== "integer"
  ) {
    input.onFinding?.(contractExtensionEvidence(["/pricing-inputs/systemone.input_tokens"]));
    return { facts: [], expected: 1 };
  }
  return {
    expected: 1,
    facts: [
      {
        key: "systemone.input_tokens",
        channel: "response",
        locator: { kind: "json_pointer", value: "/usage/input_tokens" },
        availability: "success_only",
        source_ref: input.sourceRef,
      },
    ],
  };
}

function nativeContracts(operation: NativeOperation): Contract[] {
  return [
    ...nativeUsage(operation, "input_tokens", "prompt_eval_count", "PromptEvalCount"),
    ...nativeUsage(
      operation,
      "cached_input_tokens",
      "prompt_eval_cached_count",
      "PromptEvalCachedCount",
    ),
    ...nativeUsage(operation, "output_tokens", "eval_count", "EvalCount"),
  ];
}

function nativeUsage(
  { protocol, path, response, stream }: NativeOperation,
  signal: "cached_input_tokens" | "input_tokens" | "output_tokens",
  field: string,
  goField: string,
): Contract[] {
  const requirements = [
    { url: usageUrl, markers: [new RegExp(`\\b${field}\\b`)] },
    { url: openapiUrl, markers: [new RegExp(`${escapeRegExp(path)}:`)] },
  ];
  const releaseMarkers = [
    new RegExp(`type ${response} struct \\{[\\s\\S]{0,3000}\\bMetrics\\b`),
    new RegExp(`${goField}[^\n]*json:"${field}(?:,omitempty)?"`),
  ];
  return [
    {
      ...contract(
        `native.${protocol}.${signal}`,
        "response",
        `/${field}`,
        "success_only",
        requirements,
      ),
      nativeUsage: { schema: response, releaseMarkers },
    },
    {
      ...contract(
        `native.${protocol}.stream.${signal}`,
        "stream_event",
        `/${field}`,
        "terminal_only",
        [...requirements, { url: usageUrl, markers: [/final chunk[^.]*done[^.]*true/i] }],
      ),
      nativeUsage: { schema: stream, releaseMarkers },
    },
  ];
}

function openApiNativeUsage(body: string, guide: string, middleware: string, openAiTypes: string) {
  const schemaReader = openApiYamlSchemaReader(body);
  const linkedSchemas = new Set(
    nativeOperations.flatMap(({ path, response, stream }) => {
      const content = ["paths", path, "post", "responses", "200", "content"];
      return (
        [
          ["application/json", response],
          ["application/x-ndjson", stream],
        ] as const
      ).flatMap(([mediaType, schema]) =>
        schemaReference(yamlPath(body, [...content, mediaType, "schema"]), 16) === schema
          ? [schema]
          : [],
      );
    }),
  );
  // ChatWriter decodes a ChatResponse from the bytes sent to the stream writer before
  // forwarding the optional cache counter. Use it to corroborate the usage guide, not as
  // a substitute for the native operation and schemas.
  const chatUsage = openAiTypes.match(
    /\bfunc ToUsage\(r api\.ChatResponse\) Usage \{(.*?) return usage \}/,
  )?.[1];
  const chatCacheUsage =
    linkedSchemas.has("ChatResponse") &&
    schemaReader("ChatResponse", ["prompt_eval_cached_count"]).join() === "integer" &&
    hasUndeclaredChatStreamCache(body) &&
    /`prompt_eval_cached_count`: How many prompt tokens were read from the cache/i.test(guide) &&
    /usage fields are included (?:as part of|in) the final chunk,? where `done` is `true`/i.test(
      guide,
    ) &&
    hasCompletionUsageChunk(middleware, openAiOperations[0], true) &&
    /if r\.Metrics\.PromptEvalCachedCount != nil \{ usage\.PromptTokensDetails = &PromptTokensDetails\{CachedTokens:\s*\*r\.Metrics\.PromptEvalCachedCount\} \}/.test(
      chatUsage ?? "",
    );
  return (schema: NativeOperation["response" | "stream"], fact: Contract["fact"]): boolean =>
    linkedSchemas.has(schema) &&
    (fact.channel !== "stream_event" || schemaReader(schema, ["done"]).join() === "boolean") &&
    (schemaReader(schema, [fact.locator.value.slice(1)]).join() === "integer" ||
      (fact.key === "native.chat.stream.cached_input_tokens" && chatCacheUsage));
}

function hasUndeclaredChatStreamCache(body: string): boolean {
  // The usage guide and pinned writer can fill an omission, not override an explicit schema.
  const schema = yamlPath(body, ["components", "schemas", "ChatStreamEvent"]);
  if (schema === undefined) return false;
  const keys = schema.match(/^ {6}\S.*$/gm);
  const properties = yamlBlock(schema, "properties", 6);
  return (
    keys?.length === 2 &&
    keys.includes("      type: object") &&
    properties !== undefined &&
    !/^ {8}["']?prompt_eval_cached_count["']?:/m.test(properties)
  );
}

function openAiContracts(operation: OpenAiOperation): Contract[] {
  return [
    ...openAiUsage(operation, "input_tokens", "prompt_tokens"),
    ...openAiUsage(operation, "cached_input_tokens", "prompt_tokens_details/cached_tokens"),
    ...openAiUsage(operation, "output_tokens", "completion_tokens"),
  ];
}

function openAiUsage(
  operation: OpenAiOperation,
  signal: "cached_input_tokens" | "input_tokens" | "output_tokens",
  fieldPath: string,
): Contract[] {
  const { protocol, path, converter } = operation;
  const requirements = [{ url: compatibilityUrl, markers: [new RegExp(escapeRegExp(path))] }];
  return [
    contract(
      `openai.${protocol}.${signal}`,
      "response",
      `/usage/${fieldPath}`,
      "success_only",
      requirements,
    ),
    contract(
      `openai.${protocol}.stream.${signal}`,
      "stream_event",
      `/usage/${fieldPath}`,
      "terminal_only",
      [...requirements, { url: compatibilityUrl, markers: [/stream_options/, /include_usage/] }],
    ),
  ].map((entry) => ({
    ...entry,
    openAiUsage: { operation, conversion: conversion(converter, signal) },
  }));
}

// The JSON schema cannot establish when a usage chunk is emitted.
function hasCompletionUsageChunk(
  body: string,
  { writer, converter }: OpenAiOperation,
  requireChatDecode = false,
): boolean {
  const method = body.match(
    new RegExp(String.raw`^func \(w \*${writer}\) writeResponse\([^\n]+\n([\s\S]*?)^\}`, "m"),
  )?.[1];
  if (method === undefined) return false;
  const terminal = method.match(
    new RegExp(
      String.raw`^(\t+)if (\w+)\.Done \{\r?\n(?:\1\t[^\n]*\r?\n|\r?\n)*?` +
        String.raw`\1\tif w\.streamOptions != nil && w\.streamOptions\.IncludeUsage \{\r?\n` +
        String.raw`\1\t\tu := openai\.${converter}\(\2\)\r?\n\1\t\t(\w+)\.Usage = &u\r?\n` +
        String.raw`(?:\1\t\t\3\.Timings = [^\n]+\r?\n)?\1\t\t\3\.Choices = \[\]openai\.\w+\{\}\r?\n` +
        String.raw`\1\t\t(\w+), err := json\.Marshal\(\3\)\r?\n(?:\1\t\t[^\n]*\r?\n)*?` +
        String.raw`\1\t\t_, err = w\.ResponseWriter\.Write\(\[\]byte\(fmt\.Sprintf\("data: %s\\n\\n", \4\)\)\)\r?$`,
      "m",
    ),
  );
  const response = terminal?.[2];
  return (
    response !== undefined &&
    (!requireChatDecode ||
      (terminal?.[1] === "\t\t" &&
        new RegExp(
          String.raw`^\tvar ${response} api\.ChatResponse\r?\n\terr := json\.Unmarshal\(data, &${response}\)\r?\n` +
            String.raw`[\s\S]*?^\tif w\.stream \{`,
          "m",
        ).test(method.slice(0, terminal.index))))
  );
}

function openApiCompletionUsage(body: string) {
  const schemaReader = openApiYamlSchemaReader(body);
  const operations = new Map(
    openAiOperations.flatMap(({ path, response }) => {
      const route = ["paths", path, "post"];
      const operation = yamlPath(body, route);
      if (operation === undefined) return [];
      const servers = yamlBlock(operation, "servers", 6);
      const responseContent = [...route, "responses", "200", "content"];
      const json = yamlPath(body, [...responseContent, "application/json", "schema"]);
      if (
        !/^        - url: https:\/\/ollama\.com$/m.test(servers ?? "") ||
        schemaReference(json, 16) !== response
      )
        return [];
      const request = schemaReference(
        yamlPath(body, [...route, "requestBody", "content", "application/json", "schema"]),
        14,
      );
      const stream =
        yamlPath(body, [...responseContent, "text/event-stream"]) !== undefined &&
        request !== undefined &&
        schemaReader(request, ["stream_options", "include_usage"]).join() === "boolean";
      return [[path, stream]] as const;
    }),
  );
  return ({ path, response }: OpenAiOperation, fact: Contract["fact"]): boolean =>
    operations.has(path) &&
    (fact.channel !== "stream_event" || operations.get(path) === true) &&
    schemaReader(response, fact.locator.value.slice(1).split("/")).join() === "integer";
}

function schemaReference(block: string | undefined, indentation: number): string | undefined {
  const prefix = `${" ".repeat(indentation)}$ref:`;
  const declarations = block?.split(/\r?\n/).filter((line) => line.startsWith(prefix));
  return declarations?.length === 1
    ? declarations[0]
        ?.slice(prefix.length)
        .trim()
        .match(/^["']#\/components\/schemas\/([\w-]+)["']$/)?.[1]
    : undefined;
}

function responsesContracts(): Contract[] {
  return [
    ...responsesUsage(
      "input_tokens",
      "input_tokens",
      /InputTokens:\s*chatResponse\.PromptEvalCount/,
      /"input_tokens":\s*r\.PromptEvalCount/,
    ),
    ...responsesUsage(
      "cached_input_tokens",
      "input_tokens_details/cached_tokens",
      /InputTokensDetails:\s*ResponsesInputTokensDetails\{CachedTokens:\s*intValue\(chatResponse\.PromptEvalCachedCount\)\}/,
      /"cached_tokens":\s*intValue\(r\.PromptEvalCachedCount\)/,
    ),
    ...responsesUsage(
      "output_tokens",
      "output_tokens",
      /OutputTokens:\s*chatResponse\.EvalCount/,
      /"output_tokens":\s*r\.EvalCount/,
    ),
  ];
}

function responsesUsage(
  signal: "cached_input_tokens" | "input_tokens" | "output_tokens",
  fieldPath: string,
  responseMapping: RegExp,
  streamMapping: RegExp,
): Contract[] {
  const common = [
    { url: compatibilityUrl, markers: [/\/v1\/responses/] },
    { url: middlewareUrl, markers: [/ResponsesWriter/, /openai\.ToResponse/] },
  ];
  return [
    contract(`openai.responses.${signal}`, "response", `/usage/${fieldPath}`, "success_only", [
      ...common,
      { url: responsesUrl, markers: [/func ToResponse\(/, responseMapping] },
    ]),
    contract(
      `openai.responses.stream.${signal}`,
      "stream_event",
      `/response/usage/${fieldPath}`,
      "terminal_only",
      [
        ...common,
        { url: responsesUrl, markers: [/response\.completed/, streamMapping] },
        {
          url: middlewareUrl,
          markers: [/NewResponsesStreamConverter/, /Content-Type[^\n]*text\/event-stream/],
        },
      ],
    ),
  ];
}

function conversion(
  converter: "ToUsage" | "ToUsageGenerate",
  signal: "cached_input_tokens" | "input_tokens" | "output_tokens",
): RegExp {
  const prefix = `func ${converter}\\(`;
  switch (signal) {
    case "input_tokens":
      return new RegExp(`${prefix}[\\s\\S]{0,600}PromptTokens:\\s*r\\.Metrics\\.PromptEvalCount`);
    case "cached_input_tokens":
      return new RegExp(
        `${prefix}[\\s\\S]{0,900}PromptTokensDetails\\s*=\\s*&PromptTokensDetails\\{CachedTokens:\\s*\\*r\\.Metrics\\.PromptEvalCachedCount\\}`,
      );
    case "output_tokens":
      return new RegExp(`${prefix}[\\s\\S]{0,600}CompletionTokens:\\s*r\\.Metrics\\.EvalCount`);
  }
}

function contract(
  key: string,
  channel: SourcePricingInputFact["channel"],
  pointer: string,
  availability: SourcePricingInputFact["availability"],
  requirements: Contract["requirements"],
): Contract {
  return {
    fact: {
      key,
      channel,
      locator: { kind: "json_pointer", value: pointer },
      availability,
    },
    requirements,
  };
}

function escapeRegExp(value: string): string {
  return value.replace(/[.*+?^${}()|[\]\\]/g, "\\$&");
}
