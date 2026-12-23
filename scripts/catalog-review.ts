import { load } from "cheerio";
import { z } from "zod";
import { isCredentialLikeIdentifier, modelIdSchema } from "../src/catalog/identity.ts";
import { markdownProse, markdownTableRows } from "../src/catalog/markdown.ts";
import { reviewedPublicSource } from "../src/catalog/public-evidence.ts";
import { sha256, stableCompactJson } from "../src/catalog/io.ts";
import { modelCapabilitiesSchema } from "../src/catalog/model-capability-details.ts";
import { modalitySchema } from "../src/catalog/schema.ts";
import { catalogCase, type CatalogReview } from "./review-registry.ts";

const record = z.record(z.string(), z.unknown());
const key = (s: string) =>
  s
    .replace(/([a-z])([A-Z])/g, "$1 $2")
    .toLowerCase()
    .replace(/[_-]/g, " ")
    .replace(/\s+/g, " ")
    .trim();
const identityKeys = new Set([
  "model id",
  "api model id",
  "api model string",
  "model string",
  "api id",
  "model identifier",
  "id",
]);
const scoped =
  /\b(?:examples?|hypothetical|preview only|regions?|regional|tiers?|tiered|scope|condition(?:al)?s?|historical|legacy|beta header|fine.tun|batch only|deprecated models|archived|per.question)\b/i;
type Row = { id: string; fields: Record<string, unknown>; context: string };
export function declaresModel({ fields }: Row) {
  return (
    fields.object === "model" ||
    Object.keys(fields).some((k) => /^(?:api )?model (?:id|string)$/.test(key(k)))
  );
}
export function isScoped(row: Row) {
  return (
    scoped.test(row.context) ||
    /\b(?:deprecated|retired|downloadable|open.weights?|subscription.only)\b/i.test(row.context) ||
    Object.entries(row.fields).some(
      ([k, v]) =>
        scoped.test(key(k)) ||
        (/^(?:deprecated|retired)$/i.test(k) && v !== false && v !== "false") ||
        (/^(?:status|availability)$/i.test(k) && !/^(?:active|available|live)$/i.test(String(v))),
    )
  );
}
export function uniqueGlobalRows(rows: readonly Row[]) {
  const counts = new Map<string, number>();
  for (const row of rows) counts.set(row.id, (counts.get(row.id) ?? 0) + 1);
  return rows.filter((row) => counts.get(row.id) === 1 && !isScoped(row));
}
export function documentRows(body: string) {
  const rows: Row[] = [];
  function add(fields: Record<string, unknown>, context: string) {
    const identities = Object.entries(fields).filter(([k]) => identityKeys.has(key(k)));
    if (identities.length !== 1) return;
    const raw = identities[0]?.[1];
    const id = modelIdSchema.safeParse(
      typeof raw === "string" ? raw.replace(/^`([^`]+)`$/, "$1") : raw,
    ).data;
    if (id && !isCredentialLikeIdentifier(id)) rows.push({ id, fields, context });
  }
  const definitions = new Map<string, Set<string>>();
  function tableRecords(records: Record<string, unknown>[], context: string) {
    if (!records.length) return;
    // A request schema can declare a single literal model argument. Code samples
    // and free-form descriptions of the argument are not declarations.
    const parameters = records.filter((r) => r.Field === "`model`");
    const description = parameters.length === 1 && parameters[0]?.["What it sets"];
    if (typeof description === "string") {
      const literal = /^The model ID, `([^`]+)`\.$/.exec(description);
      if (literal) add({ "Model ID": literal[1] }, context);
    }
    for (const rec of records) {
      add(rec, context);
      // A first-party data dictionary can define an unfamiliar native field without changing the verifier.
      const cols = Object.entries(rec),
        field = cols.find(([k]) => ["field", "field name", "property"].includes(key(k)))?.[1],
        definition = cols.find(([k]) => ["meaning", "definition", "title"].includes(key(k)))?.[1];
      if (!scoped.test(context) && typeof field === "string" && typeof definition === "string") {
        const meanings = definitions.get(field) ?? new Set<string>();
        meanings.add(definition);
        definitions.set(field, meanings);
      }
    }
    const first = records[0],
      columns = Object.keys(first ?? {}),
      label = columns[0];
    if (label === undefined || !records.some((row) => identityKeys.has(key(String(row[label])))))
      return;
    for (const column of columns.slice(1)) {
      const pairs = records.map((row) => [String(row[label]), row[column]] as const);
      if (new Set(pairs.map(([k]) => k)).size === pairs.length)
        add(Object.fromEntries(pairs), context);
    }
  }
  let prose = body;
  if (/^\s*(?:\{|\[\s*(?:\{|\]|\[|"))/.test(body)) {
    const value: unknown = JSON.parse(body);
    const top = record.safeParse(value).data;
    const lists = Array.isArray(value)
      ? [["inventory", value] as const]
      : Object.entries(top ?? {}).filter(([, v]) => Array.isArray(v));
    for (const [name, list] of lists) {
      if (!Array.isArray(list) || list.length > 10000 || scoped.test(key(name))) continue;
      const records = list.flatMap((row) => {
        const r = record.safeParse(row).data;
        return r ? [r] : [];
      });
      tableRecords(
        records,
        [name, ...Object.keys(top ?? {}).filter((k) => scoped.test(key(k)))].join(" "),
      );
    }
  } else if (/^\s*</.test(body)) {
    const $ = load(body);
    $("script,style,nav,pre,template").remove();
    $("table").each((_, table) => {
      const lines = $(table).find("tr").toArray();
      const headers = $(lines[0])
        .children("th")
        .toArray()
        .map((h) => $(h).text().trim());
      if (!headers.length || new Set(headers).size !== headers.length) return;
      const context = [
        $(table).find("caption").text(),
        ...$(table)
          .parents()
          .addBack()
          .toArray()
          .flatMap((n) => [
            $(n).prevAll("h1,h2,h3,h4,h5,h6").first().text(),
            $(n).is("section,article") ? $(n).children("h1,h2,h3,h4,h5,h6").first().text() : "",
          ]),
      ].join(" ");
      const records = [];
      for (const line of lines.slice(1)) {
        const cells = $(line).children("td").toArray();
        if (cells.length === headers.length && !cells.some((c) => $(c).is("[colspan],[rowspan]")))
          records.push(Object.fromEntries(headers.map((h, i) => [h, $(cells[i]).text().trim()])));
      }
      tableRecords(records, context);
    });
    const content = $("main").length ? $("main") : $("body");
    prose = content
      .find("*")
      .addBack()
      .contents()
      .toArray()
      .flatMap((node) => (node.type === "text" ? [node.data] : []))
      .join(" ");
  } else {
    prose = markdownProse(body);
    const headings: string[] = [];
    let table: string[] = [];
    const flush = () => {
      if (table.length > 2)
        try {
          tableRecords(
            markdownTableRows(table.join("\n"), []).map((row) => Object.fromEntries(row)),
            headings.join(" "),
          );
        } catch {
          /* A malformed table supplies no declarations. */
        }
      table = [];
    };
    for (const line of prose.split("\n")) {
      if (line.trim().startsWith("|")) table.push(line.trim());
      else {
        flush();
        const heading = /^(#{1,6}) (.*)$/.exec(line);
        if (heading?.[1]) {
          headings.length = heading[1].length - 1;
          headings.push(heading[2] ?? "");
        }
      }
    }
    flush();
  }
  return { rows, prose, definitions };
}
export function sampleDocument(
  body: string,
  ids: readonly string[],
): (Record<string, unknown> & { id: string })[] {
  const { rows, prose } = documentRows(body);
  const byId = new Map<string, Row[]>();
  for (const r of rows) {
    const group = byId.get(r.id) ?? [];
    group.push(r);
    byId.set(r.id, group);
  }
  const text = prose.replace(/\s+/g, " ");
  // A shorter model ID embedded in another API ID is not a mention.
  function mention(id: string) {
    const part = /[a-zA-Z0-9_./:@-]/;
    for (let at = text.indexOf(id); at >= 0; at = text.indexOf(id, at + id.length)) {
      if (!part.test(text[at - 1] ?? "") && !part.test(text[at + id.length] ?? "")) return at;
    }
    return -1;
  }
  return ids
    .map((id) => ({ id, at: mention(id), rank: byId.has(id) ? 0 : 1, tie: sha256(id) }))
    .filter((r) => !r.rank || r.at >= 0)
    .sort((a, b) => a.rank - b.rank || a.tie.localeCompare(b.tie))
    .map(({ id, at }) => {
      const matches = byId.get(id);
      if (matches?.length === 1 && matches[0])
        return { ...matches[0].fields, id, id_context: matches[0].context };
      return {
        id,
        source_excerpt: text.slice(Math.max(0, at - 160), at + 640),
        identity_match: "mention only",
      };
    });
}
// The reviewer selects literal columns. The trusted interpreter determines ownership, units and scope.
export const fieldBinding = z.object({
  field: z.string().min(1).max(100),
  target: z.union([
    z.enum([
      "limits.context_tokens",
      "limits.max_input_tokens",
      "limits.max_output_tokens",
      "modalities.input",
      "modalities.output",
    ]),
    z.templateLiteral(["capabilities.", modelCapabilitiesSchema.keyof()]),
  ]),
});
export type FieldBinding = z.infer<typeof fieldBinding>;
function meaning(field: string): FieldBinding["target"] | undefined {
  const k = key(field);
  const capability = modelCapabilitiesSchema.keyof().safeParse(k.replaceAll(" ", "_")).data;
  if (capability) return `capabilities.${capability}`;
  if (k === "function calling" || k === "tool calling") return "capabilities.tool_call";
  if (k === "structured outputs") return "capabilities.structured_output";
  if (/^(?:max(?:imum)? )?context (?:window \(tokens\)|length \(tokens\)|tokens)$/.test(k))
    return "limits.context_tokens";
  if (/^(?:max|maximum) input tokens$/.test(k)) return "limits.max_input_tokens";
  if (/^(?:max|maximum) output tokens$/.test(k)) return "limits.max_output_tokens";
  if (/^(?:supported )?input modalities$/.test(k)) return "modalities.input";
  if (/^(?:supported )?output modalities$/.test(k)) return "modalities.output";
}
function literal(value: unknown, target: FieldBinding["target"]) {
  if (target.startsWith("capabilities."))
    return value === true || (typeof value === "string" && /^(?:yes|supported|true)$/i.test(value))
      ? ["true"]
      : [];
  if (target.startsWith("limits.")) {
    if (
      typeof value === "string" &&
      /^(?:[1-9]\d*|[1-9]\d{0,2}(?:,\d{3})+)(?: tokens)?$/.test(value)
    )
      value = Number(value.replaceAll(",", "").replace(" tokens", ""));
    return typeof value === "number" && Number.isSafeInteger(value) && value > 0
      ? [String(value)]
      : [];
  }
  const parts = typeof value === "string" ? value.split(/[,;]/) : value;
  const parsed = z
    .array(
      z
        .string()
        .transform((s) => s.toLowerCase().trim())
        .pipe(modalitySchema),
    )
    .min(1)
    .safeParse(parts);
  return parsed.success ? [...new Set(parsed.data)].sort() : [];
}
export function declaredFacts(kind: CatalogReview, body: string, binding: FieldBinding) {
  return ownedFacts(kind, documentRows(body), binding);
}
export function ownedFacts(
  kind: CatalogReview,
  { rows, definitions }: ReturnType<typeof documentRows>,
  binding: FieldBinding,
  sourceId = catalogCase(kind).source,
) {
  const source = reviewedPublicSource(sourceId);
  const group = binding.target.startsWith("limits.")
    ? "limits"
    : binding.target.startsWith("capabilities.")
      ? "capabilities"
      : "modalities";
  if (source.scope !== "global" || source.fillOnly || !source.fields.includes(group)) return [];
  const explicit = definitions.get(binding.field),
    native = meaning(binding.field);
  if (explicit && (explicit.size !== 1 || meaning([...explicit][0] ?? "") !== binding.target))
    return [];
  if (native !== binding.target && (native || !explicit)) return [];
  return uniqueGlobalRows(rows)
    .flatMap((r) => {
      const values = literal(r.fields[binding.field], binding.target);
      return values.length ? [{ id: r.id, values }] : [];
    })
    .sort((a, b) => a.id.localeCompare(b.id));
}
export type Models = readonly { model_id: string; variants: readonly Record<string, unknown>[] }[];
export function apiVariants(models: Models) {
  return new Map(models.map((m) => [m.model_id, m.variants.filter((v) => v.id_kind === "api_id")]));
}
export function matchesDeclaration(
  variant: Record<string, unknown>,
  target: FieldBinding["target"],
  value: string,
) {
  const [group, name] = target.split(".");
  if (!group || !name) return;
  const v = record.safeParse(variant[group]).data?.[name];
  if (group === "capabilities" && v === false) return;
  return literal(v, target).includes(value);
}
export function bindingChecks(
  kind: CatalogReview,
  guide: string,
  bindings: readonly string[],
  models: Models,
) {
  if (!bindings.length) return { complete: true, checks: [] };
  return checkBindings(kind, documentRows(guide), bindings, models);
}
function checkBindings(
  kind: CatalogReview,
  parsed: ReturnType<typeof documentRows>,
  bindings: readonly string[],
  models: Models,
) {
  const subjects = new Map(models.map((m) => [m.model_id, m.variants]));
  const checks = [];
  let complete = subjects.size === models.length;
  for (const raw of bindings) {
    const binding = fieldBinding.parse(JSON.parse(raw)),
      facts = ownedFacts(kind, parsed, binding);
    const before = checks.length;
    for (const { id, values } of facts) {
      const vs = subjects.get(id)?.filter((v) => v.id_kind === "api_id") ?? [];
      if (vs.length !== 1 || !vs[0]) continue;
      for (const value of values) {
        const ok = matchesDeclaration(vs[0], binding.target, value);
        if (ok === undefined) continue;
        checks.push({
          id,
          path: "/declarations/" + id + "/" + binding.target + "/" + value,
          ok,
        });
      }
    }
    if (checks.length === before) complete = false;
  }
  return { complete, checks };
}
export function proposalBinding(source: string, target: string) {
  const field = source.replace(/^(?:official\.|source\.)/, ""),
    normalized = target.replace(/^(?:published\.0\.)/, "");
  const targetField = normalized.split(".").slice(0, 2).join(".");
  const binding = fieldBinding.safeParse({ field, target: targetField }).data;
  if (
    binding &&
    (normalized === targetField ||
      (targetField.startsWith("modalities.") &&
        normalized.split(".").length === 3 &&
        modalitySchema.safeParse(normalized.split(".")[2]).success))
  )
    return stableCompactJson(binding);
}
export function* nativeBindings({ rows, definitions }: ReturnType<typeof documentRows>) {
  const keys = new Set(rows.flatMap((r) => Object.keys(r.fields)));
  for (const field of keys) {
    const def = definitions.get(field),
      target = meaning(field) ?? (def?.size === 1 ? meaning([...def][0] ?? "") : undefined);
    if (target && field.length <= 100) yield { field, target };
  }
}
export function learnDeclarations(kind: CatalogReview, guide: string, models: Models) {
  const learned = [];
  const parsed = documentRows(guide);
  for (const { field, target } of nativeBindings(parsed)) {
    const binding = stableCompactJson({ field, target }),
      rule = [binding];
    const { complete, checks } = checkBindings(kind, parsed, rule, models);
    const controls = [...new Set(checks.filter((c) => c.ok).map((c) => c.id))];
    if (!complete || controls.length < 2) continue;
    // An assertion must actually depend on the selected field of the exact API identity.
    const subject = controls[0],
      [group, name] = target.split(".");
    if (!group || !name) continue;
    const erased = models
      .filter((m) => m.model_id === subject)
      .map((m) => ({
        ...m,
        variants: m.variants.map((v) => ({
          ...v,
          [group]: Object.fromEntries(
            Object.entries(record.safeParse(v[group]).data ?? {}).filter(([k]) => k !== name),
          ),
        })),
      }));
    if (!checkBindings(kind, parsed, rule, erased).checks.some((c) => !c.ok)) continue;
    if (learned.length === 64) break;
    learned.push({
      binding,
      controls: controls.slice(0, 2),
      checked: checks.length,
      counterfactual: subject,
      failed: checks.filter((c) => !c.ok).map((c) => c.path),
    });
  }
  return learned;
}
