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
  ...nativeContracts("generate", "/api/generate", "GenerateResponse"),
  ...nativeContracts("chat", "/api/chat", "ChatResponse"),
  ...openAiOperations.flatMap(openAiContracts),
  ...responsesContracts(),
];
const requiredUrls = new Set([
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
  const openAiTypes = documents.get(openaiUrl);
  const openApiUsage =
    openAiTypes === undefined
      ? openApiCompletionUsage(input.documents.get(openapiUrl) ?? "")
      : undefined;
  const streamPaths = new Set(
    openAiOperations
      .filter((operation) =>
        hasCompletionUsageChunk(input.documents.get(middlewareUrl) ?? "", operation),
      )
      .map(({ path }) => path),
  );
  const facts = contracts.flatMap(
    ({ fact, requirements, openAiUsage }): SourcePricingInputFact[] => {
      const present =
        requirements.every(({ url, markers }) => {
          const body = documents.get(url);
          return body !== undefined && markers.every((marker) => marker.test(body));
        }) &&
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

function nativeContracts(
  protocol: "chat" | "generate",
  path: string,
  responseType: "ChatResponse" | "GenerateResponse",
): Contract[] {
  return [
    ...nativeUsage(
      protocol,
      path,
      responseType,
      "input_tokens",
      "prompt_eval_count",
      "PromptEvalCount",
    ),
    ...nativeUsage(
      protocol,
      path,
      responseType,
      "cached_input_tokens",
      "prompt_eval_cached_count",
      "PromptEvalCachedCount",
    ),
    ...nativeUsage(protocol, path, responseType, "output_tokens", "eval_count", "EvalCount"),
  ];
}

function nativeUsage(
  protocol: "chat" | "generate",
  path: string,
  responseType: "ChatResponse" | "GenerateResponse",
  signal: "cached_input_tokens" | "input_tokens" | "output_tokens",
  field: string,
  goField: string,
): Contract[] {
  const requirements = [
    { url: usageUrl, markers: [new RegExp(`\\b${field}\\b`)] },
    { url: openapiUrl, markers: [new RegExp(`${escapeRegExp(path)}:`)] },
    {
      url: typesUrl,
      markers: [
        new RegExp(`type ${responseType} struct \\{[\\s\\S]{0,3000}\\bMetrics\\b`),
        new RegExp(`${goField}[^\n]*json:"${field}(?:,omitempty)?"`),
      ],
    },
  ];
  return [
    contract(`native.${protocol}.${signal}`, "response", `/${field}`, "success_only", requirements),
    contract(`native.${protocol}.stream.${signal}`, "stream_event", `/${field}`, "terminal_only", [
      ...requirements,
      { url: usageUrl, markers: [/final chunk[^.]*done[^.]*true/i] },
    ]),
  ];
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
function hasCompletionUsageChunk(body: string, { writer, converter }: OpenAiOperation): boolean {
  const method = body.match(
    new RegExp(String.raw`^func \(w \*${writer}\) writeResponse\([^\n]+\n([\s\S]*?)^\}`, "m"),
  )?.[1];
  if (method === undefined) return false;
  return new RegExp(
    String.raw`^(\t+)if (\w+)\.Done \{\r?\n(?:\1\t[^\n]*\r?\n|\r?\n)*?` +
      String.raw`\1\tif w\.streamOptions != nil && w\.streamOptions\.IncludeUsage \{\r?\n` +
      String.raw`\1\t\tu := openai\.${converter}\(\2\)\r?\n\1\t\t(\w+)\.Usage = &u\r?\n` +
      String.raw`(?:\1\t\t\3\.Timings = [^\n]+\r?\n)?\1\t\t\3\.Choices = \[\]openai\.\w+\{\}\r?\n` +
      String.raw`\1\t\t(\w+), err := json\.Marshal\(\3\)\r?\n(?:\1\t\t[^\n]*\r?\n)*?` +
      String.raw`\1\t\t_, err = w\.ResponseWriter\.Write\(\[\]byte\(fmt\.Sprintf\("data: %s\\n\\n", \4\)\)\)\r?$`,
    "m",
  ).test(method);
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
