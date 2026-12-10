import { expect, it } from "vite-plus/test";
import {
  tokenQuote,
  quoteMatches,
  type publishedRates,
} from "../scripts/self-heal/review-pricing.ts";
const guide =
  "# Chat models\nAll prices are in USD.\n| Model ID | Input pricing (per 1M tokens) | Output pricing (per 1M tokens) |\n|---|---|---|\n| example-id | Free | $1.25 |";
const rates: ReturnType<typeof publishedRates> = [
  {
    meter: "input_text",
    status: "matched",
    usd_per_token: { numerator: "0", denominator: "1" },
    sources: ["native"],
  },
  {
    meter: "output_text",
    status: "matched",
    usd_per_token: { numerator: "1", denominator: "800000" },
    sources: ["native"],
  },
];
it("requires both exact ordinary token rates, source ownership and an unqualified identity", () => {
  const q = tokenQuote(guide, "example-id");
  expect(q?.map((x) => x.amount)).toEqual(["0", "1.25"]);
  expect(q && quoteMatches(q, rates, "native")).toBe(true);
  expect(q && quoteMatches(q, rates.slice(1), "native")).toBe(false);
  expect(q && quoteMatches(q, rates, "other")).toBe(false);
  expect(
    q &&
      quoteMatches(
        q,
        [...rates.slice(0, 1), { meter: "output_text", status: "different_deployment" }],
        "native",
      ),
  ).toBe(false);
  expect(tokenQuote(guide, "example")).toBeUndefined();
  for (const s of [
    guide.replace("Chat models", "Regional chat models"),
    guide.replace("Free", "Free trial"),
    guide.replace("in USD", "in CAD"),
    guide.replace("Output pricing", "Cached input pricing"),
    guide.replace("$1.25", "1.25"),
    guide + "\n| example-id | Free | Free |",
  ])
    expect(tokenQuote(s, "example-id")).toBeUndefined();
  const different = tokenQuote(guide.replace("$1.25", "$1.26"), "example-id");
  expect(different && quoteMatches(different, rates, "native")).toBe(false);
});
