import { z } from "zod";
import { modelIdSchema } from "./identity.ts";
import {
  assertItemCount,
  assertSourceConstraint,
  parseSourceJson,
  recognizeValue,
} from "./source-contract.ts";

export const vercelListSchema = z.strictObject({
  object: z.literal("list"),
  data: z.array(z.unknown()),
});

const discoverySchema = vercelListSchema.extend({
  data: z.array(
    z.looseObject({
      id: modelIdSchema.refine((id) => {
        const segments = id.split("/");
        const slug = segments[1];
        return segments.length === 2 && slug !== "" && slug !== "." && slug !== "..";
      }),
      pricing: z.record(z.string(), z.unknown()),
    }),
  ),
});

export function recognizeVercelDiscovery(
  body: string,
  { minModels, maxModels }: { minModels: number; maxModels: number },
) {
  const label = "Vercel model index";
  const { data } = recognizeValue(label, discoverySchema, parseSourceJson(body, label));
  assertItemCount(label, data.length, minModels, maxModels, ["data"]);
  const ids = data.map(({ id }) => id);
  assertSourceConstraint("Vercel model IDs were not unique", new Set(ids).size === ids.length, ids);
  return { ids, data };
}
