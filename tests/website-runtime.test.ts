import { describe, expect, it } from "vite-plus/test";
import { parseWebsiteCatalog } from "../src/catalog/website-runtime.ts";
import { websitePricingSummariesSchema } from "../src/catalog/website-schema.ts";

const catalog = {
  schema_version: 4,
  data_version: "1".repeat(64),
  generated_at: "2026-07-29T00:00:00.000Z",
  providers: [
    {
      id: "test",
      name: "Test",
      pricing_coverage: {
        representative_models: 1,
        offer_models: 1,
        unknown_models: 0,
        not_applicable_models: 0,
        standalone_resources: 0,
        detail_chunks: 0,
      },
    },
  ],
  models: [[0, "model", "v1", "Model", [0], "2026-07", 0, 0, 128_000, 2, ["model-latest"]]],
};
const pricing = {
  schema_version: 3,
  data_version: catalog.data_version,
  statuses: [],
  cells: [["$1", "/ 1M tokens", "$1 per 1 million input tokens"]],
  pricing: [[2, null, 0, null, null]],
};

describe("website runtime catalog parser", () => {
  it("validates both core chunks and derives browser-only fields", () => {
    expect(parseWebsiteCatalog(catalog, pricing).models[0]).toMatchObject({
      uid: "test/model@v1",
      aliases: ["model-latest"],
      detail_chunk: 2,
      pricing: {
        outcome: "offers",
        input: {
          amount: "$1",
        },
      },
    });
    expect(
      parseWebsiteCatalog(
        {
          ...catalog,
          models: [[0, "model", "v1", null, [0], "2026-07", 0, 0, 128_000, 2, []]],
        },
        pricing,
      ).models[0]?.name,
    ).toBe("model");
  });

  it("rejects unknown fields and unresolved provider references", () => {
    expect(() => parseWebsiteCatalog({ ...catalog, audit: true }, pricing)).toThrow(
      "unexpected field audit",
    );
    expect(() =>
      parseWebsiteCatalog(
        {
          ...catalog,
          models: [[1, "model", "v1", "Model", [0], "2026-07", 0, 0, 128_000, 2, []]],
        },
        pricing,
      ),
    ).toThrow("unknown provider");
  });

  it("rejects pricing that does not match the catalog", () => {
    expect(() =>
      parseWebsiteCatalog(catalog, {
        ...pricing,
        data_version: "2".repeat(64),
      }),
    ).toThrow("does not match");
  });

  it("rejects malformed compact rows and missing dictionary entries", () => {
    expect(() => parseWebsiteCatalog({ ...catalog, models: [[0, "model"]] }, pricing)).toThrow(
      "11-item array",
    );
    expect(() =>
      parseWebsiteCatalog(catalog, {
        ...pricing,
        pricing: [[2, null, 1, null, null]],
      }),
    ).toThrow("does not exist");
    expect(() =>
      parseWebsiteCatalog(catalog, {
        ...pricing,
        cells: [["$1", "/ 1M tokens", "$1 per 1 million input tokens", 0]],
      }),
    ).toThrow("3-item array");
  });

  it.each([3, 4])(
    "validates v%i cell lengths and dictionary references in both readers",
    (version) => {
      const invalid = [
        { cells: [["Varies", "Conditional", "Details", ""]] },
        { pricing: [[2, null, null, null, 1]] },
        { pricing: [[2, 0, null, null, null]] },
      ];
      if (version === 3) invalid.push({ cells: [["Varies", "Conditional"]] });
      for (const change of invalid) {
        const data = { ...pricing, schema_version: version, ...change };
        expect(websitePricingSummariesSchema.safeParse(data).success).toBe(false);
        expect(() => parseWebsiteCatalog(catalog, data)).toThrow();
      }
    },
  );

  it("parses schema v4 reference and slot-level Varies cells and rejects malformed v4 cells", () => {
    const v4 = {
      ...pricing,
      schema_version: 4,
      cells: [
        ["$1", "1M tokens", "input_text: USD 1 per 1M tokens", "Reference price (Request)."],
        ["Varies", "Cache price varies by route."],
        ["$4", "1M tokens", "output_text: USD 4 per 1M tokens"],
      ],
      pricing: [[2, null, 0, 1, 2]],
    };
    expect(parseWebsiteCatalog(catalog, v4).models[0]?.pricing).toEqual({
      outcome: "offers",
      input: {
        amount: "$1",
        displayUnit: "1M tokens",
        accessibleText: "input_text: USD 1 per 1M tokens",
        basis: "Reference price (Request).",
      },
      cache: {
        varies: true,
        description: "Cache price varies by route.",
      },
      output: {
        amount: "$4",
        displayUnit: "1M tokens",
        accessibleText: "output_text: USD 4 per 1M tokens",
      },
    });
    expect(() =>
      parseWebsiteCatalog(catalog, {
        ...v4,
        cells: [["Other", "bad"]],
        pricing: [[2, null, 0, null, null]],
      }),
    ).toThrow('must be "Varies"');
  });
});
