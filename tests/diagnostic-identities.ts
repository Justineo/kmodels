import { z } from "zod";

const meterKey = z.tuple([z.string(), z.guid(), z.string()]);
const retailSource = z.object({
  source_id: z.literal("azure-retail-prices"),
  pricing_obligations: z.unknown(),
});

// Only the native meter slot can contain a GUID with a 12-digit tail.
// Keep the owner, region, malformed tuples and all other text in the scan.
function maskMeter(value: unknown) {
  if (typeof value !== "string") return value;
  try {
    const key = meterKey.safeParse(JSON.parse(value)).data;
    return key ? JSON.stringify([key[0], "[meter]", key[2]]) : value;
  } catch {
    return value;
  }
}

export function hasCredentialIdentity(diagnostics: unknown) {
  const retail = new Set<unknown>();
  const sources = z.object({
    providers: z.array(
      z.object({
        provider_id: z.string(),
        attempt: z.object({ sources: z.array(z.unknown()) }).optional(),
      }),
    ),
  });
  const refresh = z.object({ refresh: sources }).safeParse(diagnostics).data?.refresh;
  for (const provider of refresh?.providers ?? []) {
    if (provider.provider_id !== "azure") continue;
    for (const source of provider.attempt?.sources ?? []) {
      const match = retailSource.safeParse(source);
      if (match.success) retail.add(match.data.pricing_obligations);
    }
  }
  const text = JSON.stringify(diagnostics, function (key, value: unknown) {
    return key === "retail" && retail.has(this) && Array.isArray(value)
      ? value.map(maskMeter)
      : value;
  });
  return /\barn:aws(?:-[a-z0-9-]+)?:|\b\d{12}\b|\b[\w.+-]+@[\w.-]+\.[a-z]{2,}\b/i.test(text);
}
