import { load } from "cheerio";
import type { LinkedBundle } from "./bundle.ts";
import { geminiGuideHeadings } from "./gemini-guide-markdown.ts";
import { modelIdSchema } from "./identity.ts";
import { markdownProse, markdownSection, markdownTableRows } from "./markdown.ts";
import type { CapabilityStatement } from "./model-capability-details.ts";
import type { ParsedProviderModel } from "./pricing-source.ts";
import {
  addCapabilityDetailGroup,
  capabilityDetailFinding,
  modelDocumentEvidence,
} from "./source-model-details.ts";
import type { SourceParseInput } from "./source-parse.ts";

type Document = LinkedBundle["index"];
export interface GeminiCapabilityPage {
  model: ParsedProviderModel;
  document: Document;
}
type Markup = (body: string) => string | undefined;
const apis = [
  {
    scope: "Gemini Interactions API",
    key: "interactions",
    query: "",
    endpoint: () => "/v1beta/interactions",
  },
  {
    scope: "Gemini GenerateContent API",
    key: "generate_content",
    query: "?generate-content=true",
    endpoint: (id: string) => `/v1beta/models/${id}:generateContent`,
  },
] as const;

/** Binds a statement to the native route of the guide variant that evidenced it. */
function applicability(
  page: GeminiCapabilityPage,
  api: (typeof apis)[number],
  parameter?: string,
): NonNullable<CapabilityStatement["applicability"]> {
  return {
    interface: api.scope,
    ...(parameter === undefined ? {} : { parameter }),
    endpoint: api.endpoint(page.model.model_id),
  };
}

function requiredSection(body: string, depth: number, heading: string): string {
  const section = markdownSection(body, depth, heading);
  if (section === undefined) throw new Error("Missing or repeated Gemini guide section");
  return section;
}

function declaration(candidates: Iterable<RegExpMatchArray>): string {
  const matches = [...candidates];
  if (matches.length !== 1 || !matches[0]) throw new Error("Expected one Gemini declaration");
  return matches[0][0];
}

function pageProse(page: GeminiCapabilityPage, markdown: Markup): string {
  return markdownProse(markdown(page.document.body) ?? "");
}

function callable(page: GeminiCapabilityPage, markdown: Markup, indexProse: string): boolean {
  const { status, replacement_model_ids: replacements, tasks } = page.model;
  const redirects = [pageProse(page, markdown), indexProse].some((body) =>
    [
      ...body.matchAll(
        /\b(?:requests?|calls?)\s+to\s+\x60([a-z0-9._-]+)\x60\s+(?:are|will)\s+automatically rout(?:ed|e)\b/gi,
      ),
    ].some((match) => match[1] === page.model.model_id),
  );
  return (
    status !== "retired" &&
    status !== "legacy" &&
    !(status === "deprecated" && replacements.length > 0) &&
    !redirects &&
    tasks.some((task) => task === "text_generation" || task === "image_generation")
  );
}

function matchingPages<T>(
  pages: readonly GeminiCapabilityPage[],
  facts: ReadonlyMap<string, T>,
  key: (model: ParsedProviderModel) => string,
): [GeminiCapabilityPage, T][] {
  return pages.flatMap((page) => {
    const value = key(page.model);
    const fact = facts.get(value);
    return fact !== undefined && pages.filter(({ model }) => key(model) === value).length === 1
      ? [[page, fact]]
      : [];
  });
}

function tableMap<T>(rows: [string, T][]): Map<string, T> {
  const map = new Map(rows);
  if (map.size !== rows.length || !map.size || map.has(""))
    throw new Error("Duplicate or missing Gemini guide identity");
  return map;
}

function cacheModes(
  input: SourceParseInput,
  document: Document,
  body: string,
  pages: readonly GeminiCapabilityPage[],
  markdown: Markup,
  api: (typeof apis)[number],
  claim: string,
  liveInteractionIds: ReadonlySet<string>,
): void {
  const prose = geminiGuideHeadings(markdownProse(body));
  const section = requiredSection(prose, 2, "Implicit caching");
  const enabled = declaration(
    section.matchAll(
      /^Implicit caching is enabled by default (?:for|on) all Gemini \d+(?:\.\d+)? and newer models\./gm,
    ),
  );
  const headers = [
    ...section.matchAll(/^\|\s*Model\s*\|\s*(Min token limit|Minimum input tokens)\s*\|/gm),
  ];
  const minimumColumn = headers[0]?.[1];
  if (headers.length !== 1 || !minimumColumn)
    throw new Error("Missing or repeated Gemini cache model table");
  const hasModelIds = minimumColumn === "Minimum input tokens";
  const ids = new Set<string>();
  const namedModels = tableMap(
    markdownTableRows(section, ["Model", minimumColumn]).map((row) => {
      const label = row.get("Model") ?? "";
      const minimum = row.get(minimumColumn) ?? "";
      const native = hasModelIds ? /^(.+) \(\x60([a-z0-9][a-z0-9._-]*)\x60\)$/.exec(label) : null;
      const id = native?.[2];
      const liveMinimum =
        id !== undefined &&
        liveInteractionIds.has(id) &&
        /^Automatic \((?:session prefix|thinking tokens)\)$/.test(minimum);
      if ((!/^[\d,]+$/.test(minimum) && !liveMinimum) || (hasModelIds && (!id || ids.has(id))))
        throw new Error("Malformed Gemini cache model row");
      if (id !== undefined) ids.add(id);
      return [native?.[1] ?? label, { id, excerpt: `| ${label} | ${minimum} |` }];
    }),
  );
  const intro = prose.slice(0, prose.indexOf("## Implicit caching"));
  const apiScope =
    api.key === "interactions"
      ? declaration([
          ...intro.matchAll(
            /The (?:\*\*Interactions API\*\* only supports implicit caching\. Explicit caching\s+\(manually creating and managing cache objects\) is not supported in the\s+Interactions API|Interactions API and all Gemini 4 models support implicit caching only\.)/g,
          ),
          ...(markdownSection(prose, 2, "Limitations") ?? "").matchAll(
            /^\* No explicit caches on Gemini 4 or the Interactions API: To create explicit cache objects with custom TTLs, use Gemini 3 or Gemini 2\.5 models on \x60generateContent\x60\.$/gm,
          ),
        ])
      : declaration(
          requiredSection(prose, 2, "Explicit caching").matchAll(
            /^(>?)[ \t]*Explicit context caching is currently in Beta\. Endpoints and SDK methods are(?:[ \t]+|[ \t]*\r?\n\1[ \t]*)available under \x60v1beta\x60\./gm,
          ),
        );
  const explicit = new Map<string, string>();
  if (api.key === "generate_content") {
    const example = requiredSection(geminiGuideHeadings(body), 3, "Generate content using a cache");
    for (const block of example.matchAll(
      /^[ \t]*\x60{3}shell\r?\n([\s\S]*?)^[ \t]*\x60{3}[ \t]*$/gm,
    )) {
      const commands = block[1] ?? "";
      if (
        !/https:\/\/generativelanguage\.googleapis\.com\/v1beta\/cachedContents[?"]/.test(commands)
      )
        continue;
      const models = [...commands.matchAll(/"model": "models\/([^"]+)"/g)];
      const uses = [
        ...commands.matchAll(
          /https:\/\/generativelanguage\.googleapis\.com\/v1beta\/models\/([a-z0-9._-]+):generateContent(?=[?"])/g,
        ),
      ];
      // Shell-variable examples do not establish a literal model binding.
      if (
        models.length === 0 &&
        uses.length === 0 &&
        commands.includes(`"model": "'"$MODEL"'"`) &&
        commands.includes(
          'https://generativelanguage.googleapis.com/v1beta/${MODEL}:generateContent"',
        )
      )
        continue;
      const id = models[0]?.[1];
      if (
        models.length !== 1 ||
        uses.length !== 1 ||
        !id ||
        id !== uses[0]?.[1] ||
        !commands.includes('"cachedContent":')
      )
        throw new Error("Unbound GenerateContent cache workflow");
      explicit.set(
        id,
        [models[0]?.[0], "/v1beta/cachedContents", uses[0]?.[0], '"cachedContent":'].join("\n"),
      );
    }
  }
  for (const [page, row] of matchingPages(pages, namedModels, (model) => model.name)) {
    const id = page.model.model_id;
    // A shared table does not bind Live caching to either ordinary route.
    if (liveInteractionIds.has(id) || (row.id !== undefined && row.id !== id)) continue;
    const statements: CapabilityStatement[] = [
      {
        kind: "prompt_cache",
        mode: "implicit",
        scope: api.scope + ". Enabled by default.",
        applicability: applicability(page, api),
      },
    ];
    const excerpt = [apiScope, enabled, row.excerpt];
    const pageBody = pageProse(page, markdown);
    const titles = [...pageBody.matchAll(/^# ([^\r\n]+)$/gm)];
    if (titles.length !== 1 || titles[0]?.[1] !== page.model.name) continue;
    const ownMode = pageBody.match(
      /\[\*\*Context caching\*\*\]\(\/docs\/caching\)\s+\{% badge label=Supported \(Implicit only\) type="supported" \/%\}\s+Note: Explicit caching is not supported\./g,
    );
    const positive = explicit.get(id);
    if ((ownMode?.length ?? 0) > 1 || (ownMode?.length === 1 && positive !== undefined)) {
      capabilityDetailFinding(input, claim);
      continue;
    }
    // The Interactions guide and an implicit-only model page exclude cache objects; only a
    // model-specific GenerateContent workflow establishes the explicit mode.
    if (api.key !== "interactions" && ownMode?.length !== 1 && positive !== undefined) {
      statements.push({
        kind: "prompt_cache",
        mode: "explicit",
        scope: api.scope + ". Create and reference a cache object through the v1beta API.",
        applicability: applicability(page, api),
      });
      excerpt.push(positive);
    }
    addCapabilityDetailGroup(input, page.model, {
      claim,
      statements,
      evidence: [
        modelDocumentEvidence(
          input,
          document,
          "Implicit caching and API cache mode",
          excerpt.join("\n"),
        ),
        modelDocumentEvidence(
          input,
          page.document,
          "Model code; model title and Context caching",
          [id, page.model.name, ownMode?.[0]].filter(Boolean).join("\n"),
        ),
      ],
    });
  }
}

function generateThinkingRows(section: string): [string, string, string][] {
  const [start, end, extra] = section.matchAll(/^(<\/?table>|\{% \/?table %\})[ \t]*\r?$/gm);
  const html = start?.[1] === "<table>";
  if (
    !start ||
    !end ||
    extra ||
    (!html && start[1] !== "{% table %}") ||
    end[1] !== (html ? "</table>" : "{% /table %}")
  )
    throw new Error("Missing or ambiguous GenerateContent thinking table");
  const table = section.slice(start.index, end.index + end[0].length);
  const parts = html
    ? htmlThinkingRows(table)
    : table
        .split(/^[ \t]+---[ \t]*\r?$/m)
        .map((row) => [...row.matchAll(/^[ \t]+\* (.+?)\s*$/gm)].map((match) => match[1]));
  const [headers, ...rows] = parts;
  if (headers?.length !== 3 || headers.join("|") !== "Model|Default thinking|Levels supported")
    throw new Error("GenerateContent thinking table headers changed");
  return rows.map((row) => {
    const [id, state, options] = row;
    if (row.length !== 3 || !id || !state || !options)
      throw new Error("Malformed GenerateContent thinking row");
    return [id, state, options];
  });
}

function htmlThinkingRows(table: string): string[][] {
  const $ = load(table, {}, false);
  const groups = $("table").children();
  const head = groups.first().children();
  const body = groups.last().children();
  if (
    $("table").length !== 1 ||
    groups.length !== 2 ||
    !groups.first().is("thead") ||
    !groups.last().is("tbody") ||
    head.length !== 1 ||
    !head.is("tr") ||
    body.not("tr").length
  )
    throw new Error("Unexpected GenerateContent thinking table structure");
  return head
    .add(body)
    .toArray()
    .map((row) =>
      $(row)
        .children()
        .toArray()
        .map((cell) => {
          if (
            !$(cell).is("th, td") ||
            $(cell).children().length ||
            cell.attribs.colspan ||
            cell.attribs.rowspan
          )
            throw new Error("Malformed GenerateContent thinking cell");
          return $(cell).text().trim();
        }),
    );
}

function thinkingLevels(
  input: SourceParseInput,
  document: Document,
  body: string,
  pages: readonly GeminiCapabilityPage[],
  api: (typeof apis)[number],
  claim: string,
): void {
  const prose = geminiGuideHeadings(markdownProse(body));
  const interactions = api.key === "interactions";
  const section = interactions
    ? requiredSection(prose, 2, "Controlling thinking")
    : requiredSection(prose, 3, "Thinking levels (Gemini 4 and Gemini 3)");
  const table = interactions
    ? markdownTableRows(section, ["Model", "Default Thinking", "Levels Supported"]).map(
        (row): [string, string, string] => [
          row.get("Model") ?? "",
          row.get("Default Thinking") ?? "",
          row.get("Levels Supported") ?? "",
        ],
      )
    : generateThinkingRows(section);
  const parameter = interactions ? "thinking_level" : "thinkingLevel";
  if (
    !section.includes("\x60" + parameter + "\x60 parameter") ||
    (interactions && !/^Interactions API surfaces this reasoning\b/m.test(prose)) ||
    (!interactions && !/^## Generating content with thinking\b/m.test(prose)) ||
    (interactions &&
      [...section.matchAll(/^\|\s*Model\s*\|\s*Default Thinking\s*\|\s*Levels Supported\s*\|/gm)]
        .length !== 1)
  )
    throw new Error("Unproven Gemini thinking API branch");
  const facts = tableMap(
    table.map(([id, state, options]) => {
      const values = options.split(/,\s*/);
      const mode = /^(On|Off)(?: \(([a-z][a-z0-9_-]*)\))?$/.exec(state);
      if (
        !modelIdSchema.safeParse(id).success ||
        !mode ||
        values.some((value) => !/^[a-z][a-z0-9_-]*$/.test(value)) ||
        new Set(values).size !== values.length ||
        (mode[2] !== undefined && !values.includes(mode[2]))
      )
        throw new Error("Malformed Gemini thinking row");
      return [id, { state, options, values, enabled: mode[1] === "On", defaultValue: mode[2] }];
    }),
  );
  for (const [page, row] of matchingPages(pages, facts, (model) => model.model_id)) {
    const id = page.model.model_id;
    addCapabilityDetailGroup(input, page.model, {
      claim,
      statements: [
        {
          kind: "reasoning_effort",
          scope:
            api.scope +
            `. ${parameter} controls dynamic thinking. Thinking is ${row.enabled ? "on" : "off"} when omitted.`,
          applicability: applicability(page, api, parameter),
          supported_values: row.values,
          ...(row.defaultValue === undefined ? {} : { default_value: row.defaultValue }),
        },
      ],
      evidence: [
        modelDocumentEvidence(
          input,
          document,
          "Controlling thinking; model options and default",
          `${id} | ${row.state} | ${row.options}`,
        ),
      ],
    });
  }
}

export function applyGeminiCapabilityDetails(
  input: SourceParseInput,
  pages: readonly GeminiCapabilityPage[],
  bundle: LinkedBundle,
  markdown: Markup,
  liveInteractionIds: ReadonlySet<string>,
): void {
  const indexProse = markdownProse(markdown(bundle.index.body) ?? "");
  const eligible = pages.filter((page) => callable(page, markdown, indexProse));
  for (const api of apis)
    for (const [topic, suffix] of [
      ["caching", "cache_modes"],
      ["thinking", "thinking_levels"],
    ] as const) {
      const claim = `${api.key}_${suffix}`;
      const documents = bundle.documents.filter(
        ({ url }) => url === `https://aistudio.google.com/docs/${topic}${api.query}`,
      );
      if (documents.length === 0) continue;
      try {
        const document = documents[0];
        if (documents.length !== 1 || !document) throw new Error("Duplicate Gemini guide");
        const body = markdown(document.body);
        if (body === undefined) throw new Error("Unrecognized Gemini guide format");
        if (topic === "caching")
          cacheModes(input, document, body, eligible, markdown, api, claim, liveInteractionIds);
        else thinkingLevels(input, document, body, eligible, api, claim);
      } catch {
        capabilityDetailFinding(input, claim);
      }
    }
}
