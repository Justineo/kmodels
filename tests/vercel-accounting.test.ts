import { readFile } from "node:fs/promises";
import { expect, it } from "vite-plus/test";
import { extractVercelPricingInputs } from "../src/catalog/vercel-accounting.ts";

const fixture = (name: string) =>
  readFile(new URL(`./fixtures/vercel/${name}.md`, import.meta.url), "utf8");

it("recognizes served Fast and standard fallback from the current response contract", async () => {
  const path = "/docs/ai-gateway/models-and-providers/fast-mode.md";
  const body = await fixture("fast-mode-usage");
  const extract = (content: string) =>
    extractVercelPricingInputs(new Map([[path, content]]), "vercel-models");
  const current = extract(body);
  expect(current).toEqual([
    expect.objectContaining({
      key: "gateway.served_speed",
      locator: { kind: "provider_field", value: "providerMetadata.gateway.routing.speed" },
      selector_absent_value: "standard",
      availability: "terminal_only",
    }),
  ]);
  const legacy = body
    .replace(
      "sets `speed` to `fast` only when the provider served the fast tier",
      "only sets this field to `fast` when the request was genuinely served fast",
    )
    .replace(
      "At standard speed, including after fallback to the base model, AI Gateway omits `speed`.",
      "The field is omitted for standard speed.",
    );
  expect(extract(legacy)).toEqual(current);
  expect(extract(body.replace("the provider served the fast tier", "you requested fast"))).toEqual(
    [],
  );
  expect(
    extract(body.replace("AI Gateway omits `speed`.", "AI Gateway omits `serviceTier`.")),
  ).toEqual([]);
});

it("counts returned images from the AI SDK's current generateImage example", async () => {
  const path = "/docs/ai-gateway/getting-started/image.md";
  const body = await fixture("image-usage");
  const extract = (content: string) =>
    extractVercelPricingInputs(new Map([[path, content]]), "vercel-models");
  expect(extract(body)).toEqual([
    expect.objectContaining({
      key: "image.generated_images",
      locator: { kind: "provider_field", value: "AiSdkGenerateImageResult.images" },
      reduction: { kind: "array_length" },
      availability: "success_only",
    }),
  ]);
  expect(extract(body.replace("const { images }", "const { usage }"))).toEqual([]);
});

it("recovers documented successful search counts across actual Markdown line wrapping", async () => {
  const path = "/docs/ai-gateway/models-and-providers/web-search.md";
  const body = await fixture("search-usage-wrapped");
  const facts = extractVercelPricingInputs(new Map([[path, body]]), "vercel-models");
  expect(facts.map(({ key }) => key).toSorted()).toEqual([
    "search.exa.successful_calls",
    "search.parallel.successful_calls",
    "search.perplexity.successful_calls",
    "search.tako.successful_calls",
  ]);
  expect(
    facts.every(
      ({ channel, availability }) => channel === "response" && availability === "terminal_only",
    ),
  ).toBe(true);
  expect(
    extractVercelPricingInputs(
      new Map([
        [path, body.replace("successful search-call counts", "attempted search-call counts")],
      ]),
      "vercel-models",
    ),
  ).toEqual([]);
  expect(
    extractVercelPricingInputs(
      new Map([[path, body.replace("\nfor successful", "\n\nfor successful")]]),
      "vercel-models",
    ),
  ).toEqual([]);
});

it("recognizes current standard-tier omission wording without treating absent client metadata as evidence", async () => {
  const path = "/docs/ai-gateway/models-and-providers/service-tiers.md";
  const body = await fixture("service-tier-usage");
  expect(extractVercelPricingInputs(new Map([[path, body]]), "vercel-models")).toEqual([
    expect.objectContaining({
      key: "gateway.served_service_tier",
      locator: { kind: "provider_field", value: "providerMetadata.gateway.serviceTier" },
      selector_absent_value: "standard",
      availability: "terminal_only",
    }),
  ]);
  expect(
    extractVercelPricingInputs(
      new Map([
        [
          path,
          body.replace(
            "If the provider reports the standard tier, AI Gateway omits this field.",
            "",
          ),
        ],
      ]),
      "vercel-models",
    ),
  ).toEqual([]);
  expect(
    extractVercelPricingInputs(
      new Map([[path, body.replace("the tier the provider served", "the tier you requested")]]),
      "vercel-models",
    ),
  ).toEqual([]);
});

it("recovers the documented default-region boundary across Markdown line wrapping", async () => {
  const path = "/docs/ai-gateway/security-and-compliance/regional-inference.md";
  expect(
    extractVercelPricingInputs(
      new Map([[path, await fixture("region-usage-wrapped")]]),
      "vercel-models",
    ),
  ).toEqual([
    expect.objectContaining({
      key: "gateway.served_region",
      selector_absent_value: "default",
      locator: {
        kind: "provider_field",
        value:
          "providerMetadata.gateway.routing.modelAttempts[successful].providerAttempts[successful].inferenceEndpoint.geoRegion",
      },
    }),
  ]);
});

it("keeps the resolved-region field without guessing a response default from request omission", async () => {
  const path = "/docs/ai-gateway/security-and-compliance/regional-inference.md";
  const body = (await fixture("region-usage-wrapped")).replace(
    /When\s+you don't pin a region,[\s\S]+?doesn't pin a region\./,
    "",
  );
  const facts = extractVercelPricingInputs(new Map([[path, body]]), "vercel-models");
  expect(facts).toEqual([expect.objectContaining({ key: "gateway.served_region" })]);
  expect(facts[0]?.selector_absent_value).toBeUndefined();
});
