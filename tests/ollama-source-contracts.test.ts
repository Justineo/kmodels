import { readFile } from "node:fs/promises";
import { expect, it } from "vite-plus/test";
import { parseSource } from "../src/catalog/adapters.ts";
import { normalizeOllamaModelPage } from "../src/catalog/fetch.ts";
import { manifests } from "../src/catalog/manifests.ts";
import {
  extractOllamaPricingInputs,
  ollamaUsageSourceBase,
} from "../src/catalog/ollama-accounting.ts";
import { assembleParsedProviderPricing } from "../src/catalog/pricing-adapter.ts";

const manifest = manifests.find(({ provider }) => provider.id === "ollama");
if (!manifest) throw Error("Missing Ollama");
const provider = { ...manifest.provider, source_ids: manifest.sources.map(({ id }) => id) };
const observedAt = "2026-11-15T00:00:00.000Z";
const fixture = (file: string) =>
  readFile(new URL(`./fixtures/ollama/${file}`, import.meta.url), "utf8");
function source(kind: "ollama-library" | "ollama-cloud") {
  const configured = manifest?.sources.find(({ extractor }) => extractor.kind === kind);
  if (!configured) throw Error("Missing source");
  return { ...configured, extractor: { kind, minModels: 1, maxModels: 30 } };
}

it.each([
  "types absent",
  "noninteger generate response counter",
  "detached chat response",
  "no terminal guide",
  "nonboolean generate stream done",
  "contradictory pinned types",
  "no chat wire decode",
  "no chat cache forwarding",
  "closed chat stream schema",
  "contradictory chat stream field",
  "explicit chat stream field",
])("uses owned native usage witnesses: %s", async (witness) => {
  let schema = await fixture("native-usage-openapi.yaml");
  let guide = await fixture("usage.md");
  let middleware = await fixture("openai-middleware.go");
  let converter = await fixture("openai-types.go");
  const lacksChatStreamCache = [
    "detached chat response",
    "no chat wire decode",
    "no chat cache forwarding",
    "closed chat stream schema",
    "contradictory chat stream field",
  ].includes(witness);
  const missing = (key: string) => {
    if (witness === "contradictory pinned types") return key.endsWith(".cached_input_tokens");
    if (lacksChatStreamCache && key === "native.chat.stream.cached_input_tokens") return true;
    switch (witness) {
      case "noninteger generate response counter":
        return key === "native.generate.input_tokens";
      case "detached chat response":
        return key.startsWith("native.chat.") && !key.includes(".stream.");
      case "no terminal guide":
        return key.includes(".stream.");
      case "nonboolean generate stream done":
        return key.startsWith("native.generate.stream.");
      default:
        return false;
    }
  };
  if (witness === "noninteger generate response counter")
    schema = schema.replace(
      "prompt_eval_count:\n          type: integer",
      "prompt_eval_count:\n          type: string",
    );
  if (witness === "detached chat response")
    schema = schema.replace('/schemas/ChatResponse"', '/schemas/GenerateResponse"');
  if (witness === "no terminal guide") guide = guide.replace("final chunk", "stream");
  if (witness === "nonboolean generate stream done")
    schema = schema.replace(
      "type: boolean\n          description: Indicates whether the stream has finished",
      "type: string\n          description: Indicates whether the stream has finished",
    );
  if (witness === "no chat wire decode" || witness === "explicit chat stream field")
    middleware = middleware.replace(
      "json.Unmarshal(data, &chatResponse)",
      "json.Unmarshal(data, &other)",
    );
  if (witness === "no chat cache forwarding")
    converter = converter.replace(
      "CachedTokens: *r.Metrics.PromptEvalCachedCount",
      "CachedTokens: 0",
    );
  if (witness === "closed chat stream schema")
    schema = schema.replace(
      "ChatStreamEvent:\n      type: object",
      "ChatStreamEvent:\n      type: object\n      additionalProperties: false",
    );
  if (witness === "contradictory chat stream field" || witness === "explicit chat stream field")
    schema = schema.replace(
      "ChatStreamEvent:\n      type: object\n      properties:",
      `ChatStreamEvent:
      type: object
      properties:
        prompt_eval_cached_count:
          type: ${witness === "explicit chat stream field" ? "integer" : "string"}`,
    );
  const documents = new Map([
    ["https://docs.ollama.com/openapi.yaml", schema],
    ["https://docs.ollama.com/api/usage.md", guide],
    [`${ollamaUsageSourceBase}/middleware/openai.go`, middleware],
    [`${ollamaUsageSourceBase}/openai/openai.go`, converter],
  ]);
  if (witness === "contradictory pinned types")
    documents.set(
      `${ollamaUsageSourceBase}/api/types.go`,
      (await fixture("api-types.go")).replace("prompt_eval_cached_count", "future_cached_count"),
    );
  const sourceRef = "ollama-cloud-models";
  const findings: string[] = [];
  const inputs = extractOllamaPricingInputs({
    documents,
    sourceRef,
    onFinding: ({ diagnostics }) => findings.push(...diagnostics.map(({ path }) => path)),
  });
  const expected = ["generate", "chat"].flatMap((protocol) =>
    [
      ["input_tokens", "prompt_eval_count"],
      ["cached_input_tokens", "prompt_eval_cached_count"],
      ["output_tokens", "eval_count"],
    ].flatMap(([signal, field]) => [
      {
        key: `native.${protocol}.${signal}`,
        channel: "response",
        locator: { kind: "json_pointer", value: `/${field}` },
        availability: "success_only",
        source_ref: sourceRef,
      },
      {
        key: `native.${protocol}.stream.${signal}`,
        channel: "stream_event",
        locator: { kind: "json_pointer", value: `/${field}` },
        availability: "terminal_only",
        source_ref: sourceRef,
      },
    ]),
  );
  const known = expected.filter(({ key }) => !missing(key));
  expect(inputs).toHaveLength(known.length);
  expect(inputs).toEqual(expect.arrayContaining(known));
  expect(findings.filter((path) => path.startsWith("/pricing-inputs/native."))).toEqual(
    expected.filter(({ key }) => missing(key)).map(({ key }) => `/pricing-inputs/${key}`),
  );
});

it.each([
  "converter absent",
  "unreviewed cached counter",
  "local-only chat",
  "detached text response",
  "no stream request option",
  "no text SSE response",
  "no chat terminal guard",
  "unwritten chat usage",
  "contradictory converter",
  "middleware absent",
  "middleware absent, no terminal documentation",
  "middleware absent, no chat chunk usage",
  "middleware absent, noninteger cached counter",
  "middleware absent, contradictory converter",
  "middleware absent, contradictory chat converter",
])("uses owned completion usage witnesses: %s", async (witness) => {
  let schema = await fixture("completion-usage-openapi.yaml");
  let middleware = await fixture("openai-middleware.go");
  let converter = await fixture("openai-types.go");
  const converterUrl = `${ollamaUsageSourceBase}/openai/openai.go`;
  const missing = (key: string) => {
    switch (witness) {
      case "unreviewed cached counter":
      case "contradictory converter":
      case "middleware absent, contradictory converter":
        return key.endsWith(".cached_input_tokens");
      case "middleware absent, contradictory chat converter":
        return key.startsWith("openai.chat.") && key.endsWith(".cached_input_tokens");
      case "middleware absent, noninteger cached counter":
        return key.includes(".stream.") && key.endsWith(".cached_input_tokens");
      case "local-only chat":
        return key.startsWith("openai.chat.");
      case "detached text response":
        return key.startsWith("openai.completions.");
      case "no stream request option":
      case "middleware absent, no terminal documentation":
        return key.includes(".stream.");
      case "no text SSE response":
        return key.startsWith("openai.completions.stream.");
      case "no chat terminal guard":
      case "unwritten chat usage":
      case "middleware absent, no chat chunk usage":
        return key.startsWith("openai.chat.stream.");
      default:
        return false;
    }
  };
  if (
    witness === "unreviewed cached counter" ||
    witness === "middleware absent, noninteger cached counter"
  )
    schema = schema.replace(
      "cached_tokens:\n              type: integer",
      "cached_tokens:\n              type: string",
    );
  if (witness === "local-only chat")
    schema = schema.replace(
      "        - url: https://ollama.com\n          description: Ollama's cloud\n",
      "",
    );
  if (witness === "detached text response")
    schema = schema.replace(
      '$ref: "#/components/schemas/OpenAITextCompletionResponse"',
      "type: object",
    );
  if (witness === "no stream request option")
    schema = schema.replace("include_usage:", "unsupported_option:");
  if (witness === "no text SSE response") {
    const textOperation = schema.indexOf("  /v1/completions:");
    schema =
      schema.slice(0, textOperation) +
      schema.slice(textOperation).replace("text/event-stream:", "text/plain:");
  }
  if (witness === "no chat terminal guard")
    middleware = middleware.replace("if chatResponse.Done {", "if chatResponse.Partial {");
  if (witness === "unwritten chat usage")
    middleware = middleware.replace("w.ResponseWriter.Write", "w.Buffer.Write");
  if (witness === "middleware absent, no terminal documentation")
    schema = schema.replace(
      "Include a final usage chunk when streaming",
      "Include usage when streaming",
    );
  if (witness === "middleware absent, no chat chunk usage")
    converter = converter.replace('`json:"usage,omitempty"`', '`json:"future_usage,omitempty"`');
  if (witness.endsWith("contradictory converter"))
    converter = converter.replaceAll(
      "CachedTokens: *r.Metrics.PromptEvalCachedCount",
      "CachedTokens: *r.Metrics.FutureCachedCount",
    );
  if (witness === "middleware absent, contradictory chat converter")
    converter = converter.replace(
      "CachedTokens: *r.Metrics.PromptEvalCachedCount",
      "CachedTokens: *r.Metrics.FutureCachedCount",
    );
  const documents = new Map([
    ["https://docs.ollama.com/openapi.yaml", schema],
    [
      "https://docs.ollama.com/api/openai-compatibility.md",
      await fixture("openai-compatibility.md"),
    ],
  ]);
  if (!witness.startsWith("middleware absent"))
    documents.set(`${ollamaUsageSourceBase}/middleware/openai.go`, middleware);
  if (witness.startsWith("middleware absent") || witness.endsWith("contradictory converter"))
    documents.set(converterUrl, converter);
  const sourceRef = "ollama-cloud-models";
  const findings: string[] = [];
  const inputs = extractOllamaPricingInputs({
    documents,
    sourceRef,
    onFinding: ({ diagnostics }) => findings.push(...diagnostics.map(({ path }) => path)),
  });
  const expected = ["chat", "completions"].flatMap((protocol) =>
    [
      ["input_tokens", "prompt_tokens"],
      ["cached_input_tokens", "prompt_tokens_details/cached_tokens"],
      ["output_tokens", "completion_tokens"],
    ].flatMap(([signal, field]) => [
      {
        key: `openai.${protocol}.${signal}`,
        channel: "response",
        locator: { kind: "json_pointer", value: `/usage/${field}` },
        availability: "success_only",
        source_ref: sourceRef,
      },
      {
        key: `openai.${protocol}.stream.${signal}`,
        channel: "stream_event",
        locator: { kind: "json_pointer", value: `/usage/${field}` },
        availability: "terminal_only",
        source_ref: sourceRef,
      },
    ]),
  );
  const known = expected.filter(({ key }) => !missing(key));
  expect(inputs).toHaveLength(known.length);
  expect(inputs).toEqual(expect.arrayContaining(known));
  expect(
    findings.filter((path) => /^\/pricing-inputs\/openai\.(chat|completions)\./.test(path)),
  ).toEqual(expected.filter(({ key }) => missing(key)).map(({ key }) => `/pricing-inputs/${key}`));
});

it.each([
  { witness: "middleware absent", missing: [] },
  {
    witness: "no final event description",
    missing: ["stream.input_tokens", "stream.cached_input_tokens", "stream.output_tokens"],
  },
  {
    witness: "no terminal conversion",
    missing: ["stream.input_tokens", "stream.cached_input_tokens", "stream.output_tokens"],
  },
  {
    witness: "missing usage envelope",
    missing: ["stream.input_tokens", "stream.cached_input_tokens", "stream.output_tokens"],
  },
  { witness: "changed cache counter", missing: ["stream.cached_input_tokens"] },
  { witness: "noninteger output counter", missing: ["output_tokens", "stream.output_tokens"] },
  {
    witness: "present incompatible middleware",
    missing: [
      "input_tokens",
      "cached_input_tokens",
      "output_tokens",
      "stream.input_tokens",
      "stream.cached_input_tokens",
      "stream.output_tokens",
    ],
  },
])("binds Responses usage only with reviewed witnesses: $witness", async ({ witness, missing }) => {
  let schema = await fixture("completion-usage-openapi.yaml");
  let converter = await fixture("responses-types.go");
  if (witness === "no final event description")
    schema = schema.replace("event contains the final", "event contains a partial");
  if (witness === "no terminal conversion")
    converter = converter.replace("if r.Done", "if r.Partial");
  if (witness === "missing usage envelope") converter = converter.replace('"usage":', '"other":');
  if (witness === "changed cache counter")
    converter = converter.replace(
      "intValue(r.PromptEvalCachedCount)",
      "intValue(r.FutureCachedCount)",
    );
  if (witness === "noninteger output counter")
    schema = schema.replace(
      "output_tokens:\n              type: integer",
      "output_tokens:\n              type: string",
    );
  const documents = new Map([
    ["https://docs.ollama.com/openapi.yaml", schema],
    [
      "https://docs.ollama.com/api/openai-compatibility.md",
      await fixture("openai-compatibility.md"),
    ],
    [`${ollamaUsageSourceBase}/openai/responses.go`, converter],
  ]);
  if (witness === "present incompatible middleware")
    documents.set(`${ollamaUsageSourceBase}/middleware/openai.go`, "package middleware");
  const sourceRef = "ollama-cloud-models";
  const findings: string[] = [];
  const inputs = extractOllamaPricingInputs({
    documents,
    sourceRef,
    onFinding: ({ diagnostics }) => findings.push(...diagnostics.map(({ path }) => path)),
  });
  const expected = [
    ["input_tokens", "input_tokens"],
    ["cached_input_tokens", "input_tokens_details/cached_tokens"],
    ["output_tokens", "output_tokens"],
  ].flatMap(([signal, field]) => [
    {
      key: `openai.responses.${signal}`,
      channel: "response",
      locator: { kind: "json_pointer", value: `/usage/${field}` },
      availability: "success_only",
      source_ref: sourceRef,
    },
    {
      key: `openai.responses.stream.${signal}`,
      channel: "stream_event",
      locator: { kind: "json_pointer", value: `/response/usage/${field}` },
      availability: "terminal_only",
      source_ref: sourceRef,
    },
  ]);
  const unknown = new Set(missing.map((key) => `openai.responses.${key}`));
  expect(inputs.filter(({ key }) => key.startsWith("openai.responses."))).toEqual(
    expected.filter(({ key }) => !unknown.has(key)).sort((a, b) => a.key.localeCompare(b.key)),
  );
  expect(findings.filter((path) => path.startsWith("/pricing-inputs/openai.responses."))).toEqual(
    expected.filter(({ key }) => unknown.has(key)).map(({ key }) => `/pricing-inputs/${key}`),
  );
});

it("limits local dispositions to verified Library cards without a Cloud identity", () => {
  const library = source("ollama-library");
  const card = (id: string, badges = "<span>2 Tags</span>") =>
    `<a href="/library/${id}"><div><h2>${id}</h2><p>Model</p></div>${badges}</a>`;
  const result = parseSource({
    provider,
    source: library,
    observedAt,
    body: [
      card("local"),
      card("both"),
      card("cloud", '<span class="bg-cyan">cloud</span><span>2 Tags</span>'),
      card("partial", ""),
      card("unknown", '<span class="bg-indigo">hosted</span><span>1 Tag</span>'),
      card("ambiguous"),
      card("ambiguous", "<span>Cloud</span><span>2 Tags</span>"),
    ].join(""),
  });
  const published = result.models.map((model) =>
    model.model_id === "both"
      ? { ...model, service_families: ["Ollama Cloud", "Ollama Library"] }
      : model,
  );
  const partition = assembleParsedProviderPricing(
    "ollama",
    observedAt,
    [{ source: library, ...result }],
    published,
  );
  expect(partition?.model_dispositions).toMatchObject([
    { model_ref: "ollama/local", state: "not_applicable" },
  ]);
  expect(partition?.books).toEqual([]);
});

it("reads the current first-party speech assertion without treating any audio mention as speech output", async () => {
  const card = await fixture("phonon-current.txt");
  for (const owned of [true, false]) {
    const [model] = parseSource({
      provider,
      source: source("ollama-library"),
      observedAt,
      body: owned ? card : card.replace("Phonon is Gradium’s", "Use Phonon with Gradium’s"),
    }).models;
    expect(model?.tasks).toEqual([owned ? "speech_synthesis" : "text_generation"]);
    expect(model?.modalities).toEqual({ input: ["text"], output: [owned ? "audio" : "text"] });
    expect(model?.price_facts).toEqual([]);
  }
});

it.each(["owned", "foreign", "outside-section"])(
  "scopes the relocated Cloud lifecycle table (%s)",
  async (witness) => {
    const body = await fixture("lifecycle-current.txt");
    const result = parseSource({
      provider,
      source: source("ollama-cloud"),
      observedAt,
      body: JSON.stringify({
        list: { models: [{ model: "qwen3.5:397b" }, { model: "glm-5.3" }] },
        documents: [
          {
            url:
              witness === "foreign"
                ? "https://example.test/cloud/model-lifecycle.md"
                : "https://docs.ollama.com/cloud/model-lifecycle.md",
            body:
              witness === "outside-section"
                ? body.replace("## Past retirements", "## Examples")
                : body,
          },
        ],
      }),
    });
    const retired = witness === "owned";
    expect(result.models.find(({ model_id }) => model_id === "qwen3.5:397b")).toMatchObject({
      status: retired ? "retired" : "active",
      ...(retired ? { retired_at: "2026-09-25", replacement_model_ids: ["glm-5.3"] } : {}),
    });
    expect(result.inference_prices?.some(({ model_id }) => model_id === "qwen3.5:397b")).toBe(
      !retired,
    );
    expect(result.inference_prices?.some(({ model_id }) => model_id === "glm-5.3")).toBe(true);
  },
);

it.each(["owned", "local-only", "wrong-type", "duplicate-field"])(
  "binds input-only Decision billing to its owned System One response (%s)",
  async (witness) => {
    const schema = await fixture("systemone-current.txt");
    const body =
      witness === "local-only"
        ? schema.replace("https://ollama.com", "https://example.test")
        : witness === "wrong-type"
          ? schema.replace(
              "input_tokens:\n              type: integer",
              "input_tokens:\n              type: string",
            )
          : witness === "duplicate-field"
            ? schema.replace(
                "            input_tokens:\n",
                "            input_tokens:\n              type: integer\n            input_tokens:\n",
              )
            : schema;
    const cloud = source("ollama-cloud");
    const parsed = parseSource({
      provider,
      source: cloud,
      observedAt,
      body: JSON.stringify({
        list: { models: [{ model: "clef" }] },
        details: [{ model: "clef", status: 200, body: { capabilities: ["decision"] } }],
        pages: [
          {
            model: "clef",
            url: "https://ollama.com/library/clef",
            body: JSON.parse(normalizeOllamaModelPage("clef", await fixture("clef-billing.html"))),
          },
        ],
        documents: [
          { url: "https://docs.ollama.com/openapi.yaml", body },
          { url: "https://ollama.com/pricing", body: await fixture("pricing.html") },
        ],
      }),
    });
    expect(parsed.pricing_inputs?.some(({ key }) => key === "systemone.input_tokens")).toBe(
      witness === "owned",
    );
    const partition = assembleParsedProviderPricing(
      "ollama",
      observedAt,
      [{ source: cloud, ...parsed }],
      parsed.models,
    );
    const term = partition?.books
      .flatMap(({ offers }) => offers.flatMap(({ terms }) => terms))
      .find((term) => term.kind === "rate" && term.meter.value === "input_text");
    if (term?.kind !== "rate") throw Error("Missing independent input price");
    const bindings = term.variants.map(({ charge_binding }) => charge_binding);
    expect(bindings.map((binding) => binding?.signal.value)).toEqual(["input_tokens"]);
    expect(
      bindings.flatMap(
        (binding) =>
          binding?.quantity_methods?.flatMap(
            ({ input_sources }) => input_sources?.map(({ locator }) => locator.value) ?? [],
          ) ?? [],
      ),
    ).toEqual(witness === "owned" ? ["/usage/input_tokens"] : []);
  },
);
