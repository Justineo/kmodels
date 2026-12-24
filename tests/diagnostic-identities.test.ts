import { expect, it } from "vite-plus/test";
import { hasCredentialIdentity } from "./diagnostic-identities.ts";

it("recognizes only the GUID slot of an Azure Retail obligation", () => {
  const digits = "123456789012";
  const guid = "9ad3ba02-51b4-58d1-8b6f-" + digits;
  const check = (meter: string, region = "westus", provider_id = "azure") =>
    hasCredentialIdentity({
      refresh: {
        providers: [
          {
            provider_id,
            attempt: {
              sources: [
                {
                  source_id: "azure-retail-prices",
                  pricing_obligations: { retail: [JSON.stringify(["azure/model", meter, region])] },
                },
              ],
            },
          },
        ],
      },
    });
  expect(check(guid)).toBe(false);
  expect(check(digits)).toBe(true);
  expect(check(guid, digits)).toBe(true);
  expect(check(guid, "westus", "other")).toBe(true);
  for (const message of [guid, "arn:aws:iam::example", "test@example.com"])
    expect(hasCredentialIdentity({ warnings: [message] })).toBe(true);
});
