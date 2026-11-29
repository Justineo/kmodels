import { z } from "zod";
import { nextFlightRecords } from "./next-flight.ts";

const componentSchema = z.tuple([
  z.literal("$"),
  z.string(),
  z.unknown(),
  z.object({
    children: z.unknown().optional(),
    href: z.string().optional(),
    model: z.unknown().optional(),
    models: z.array(z.unknown()).optional(),
  }),
]);

export function mistralModelProps(body: string) {
  const models: z.infer<typeof componentSchema>[3][] = [];
  const visit = (value: unknown): void => {
    if (!Array.isArray(value)) return;
    const component = componentSchema.safeParse(value);
    if (!component.success) {
      for (const child of value) visit(child);
      return;
    }
    const props = component.data[3];
    if (props.model !== undefined || props.models !== undefined) models.push(props);
    visit(props.children);
  };
  for (const record of nextFlightRecords(body, "Mistral").records) visit(record);
  return models;
}
