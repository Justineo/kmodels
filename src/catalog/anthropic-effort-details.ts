import { markdownProse, markdownSection, markdownTableRows } from "./markdown.ts";
import type { CapabilityStatement } from "./model-capability-details.ts";
import type { ParsedProviderModel } from "./pricing-source.ts";
import { contractExtensionEvidence } from "./source-contract.ts";
import { addCapabilityDetailGroup, modelDocumentEvidence } from "./source-model-details.ts";
import type { SourceParseInput } from "./source-parse.ts";
import { yamlBlock } from "./yaml.ts";

export const anthropicEffortUrl = "https://platform.claude.com/docs/en/build-with-claude/effort.md";

interface Document {
  url: string;
  body: string;
}

interface Card {
  model: ParsedProviderModel;
  document: Document;
  prose: string;
}

const claim = "messages_reasoning_effort";
const messagesLink =
  "[Messages API](https://platform.claude.com/docs/en/build-with-claude/working-with-messages)";
const messagesUsage =
  "Set `output_config.effort` on the request. With no value, the model’s default level applies.";

function frontmatter(body: string): string {
  return /^---\r?\n([\s\S]*?)\r?\n---(?:\r?\n|$)/.exec(body)?.[1] ?? "";
}

function signal(input: SourceParseInput, reason: string): void {
  input.onContractFinding?.(contractExtensionEvidence([`/capability_details/${claim}/${reason}`]));
}

function uniqueMatch(body: string, pattern: RegExp): RegExpMatchArray {
  const matches = [...body.matchAll(pattern)];
  const match = matches[0];
  if (matches.length !== 1 || match === undefined) throw new Error("Ambiguous effort declaration");
  return match;
}

function nativeNames(value: string): string[] {
  const names = value.split(/,\s+(?:and\s+|or\s+)?|\s+(?:and|or)\s+/);
  if (names.some((name) => !/^Claude [\w. -]+$/.test(name)) || new Set(names).size !== names.length)
    throw new Error("Invalid effort support cohort");
  return names;
}

function cardPath(url: string): string | undefined {
  const parsed = new URL(url);
  const path = parsed.pathname.replace(/\.md$/, "");
  if (
    parsed.origin === "https://platform.claude.com" &&
    !parsed.username &&
    !parsed.password &&
    !parsed.search &&
    !parsed.hash &&
    /^\/docs\/en\/models\/[a-z0-9-]+\/overview$/.test(path)
  )
    return path;
}

function messagesModels(prose: string) {
  const availability = markdownSection(prose, 2, "Availability") ?? "";
  const apiSupport = markdownSection(availability, 3, "API support") ?? "";
  const claudeApi = markdownSection(apiSupport, 4, "Claude API");
  const section = claudeApi ?? markdownSection(apiSupport, 4, messagesLink) ?? "";
  const usage =
    claudeApi === undefined
      ? `Usage: ${messagesUsage}`
      : `**${messagesLink}**: Always on. ${messagesUsage}`;
  const usageSection =
    claudeApi === undefined ? section : (apiSupport.split(/^#{1,6} /m, 1)[0] ?? "");
  const hasBullet = (body: string, label: string) =>
    body.split(/\r?\n/).some((line) => /^[*-] /.test(line) && line.slice(2) === label);
  if (!hasBullet(prose, `**Messages API**: ${messagesUsage}`) || !hasBullet(usageSection, usage))
    throw new Error("Missing direct Messages effort scope");
  const rows =
    claudeApi === undefined
      ? markdownTableRows(section, ["Status", "Cloud platforms", "Models"])
      : markdownTableRows(section, ["API", "Status", "Models"]).filter(
          (row) => row.get("API") === messagesLink,
        );
  const row = rows[0];
  if (
    rows.length !== 1 ||
    row?.get("Status") !== "Available" ||
    (claudeApi === undefined && row.get("Cloud platforms") !== "All supported platforms")
  )
    throw new Error("Messages effort availability changed");
  const models = new Map<string, { path?: string; excerpt: string }>();
  for (const cell of (row.get("Models") ?? "").split(/,\s+/)) {
    const link = /^\[([^\]]+)\]\(([^)]+)\)$/.exec(cell);
    const name = link?.[1] ?? cell;
    const path = link?.[2] === undefined ? undefined : cardPath(link[2]);
    if (
      !/^Claude [\w. -]+$/.test(name) ||
      (link !== null && path === undefined) ||
      models.has(name)
    )
      throw new Error("Unrecognized Messages effort model");
    models.set(name, { ...(path === undefined ? {} : { path }), excerpt: cell });
  }
  return {
    models,
    locator: claudeApi === undefined ? "Messages API" : "Claude API / Messages API",
  };
}

function recommendationSections(prose: string): Map<string, string> {
  const section = markdownSection(prose, 2, "Recommended effort levels") ?? "";
  const headings = [
    ...section.matchAll(
      /^\*\*(\[[^\]\r\n]+\]\([^)\r\n]+\)(?: & \[[^\]\r\n]+\]\([^)\r\n]+\))*)\*\*(?: — [^\r\n]+)?\r?$/gm,
    ),
  ];
  const result = new Map<string, string>();
  for (const [index, heading] of headings.entries()) {
    for (const link of (heading[1] ?? "").matchAll(/\[([^\]]+)\]\([^)]+\)/g)) {
      const name = link[1];
      if (name === undefined || result.has(name))
        throw new Error("Duplicate effort recommendation");
      result.set(
        name,
        section.slice(heading.index + heading[0].length, headings[index + 1]?.index),
      );
    }
  }
  return result;
}

interface EffortLevel {
  text: string;
  supports?: (title: string) => boolean;
}

function inlineDefaults(effort: string, levels: ReadonlyMap<string, EffortLevel>) {
  const summarized = uniqueMatch(
    effort,
    /^Most Claude models default to ([a-z][a-z0-9_-]*) effort, [^;\n]+; (.+?) default to ([a-z][a-z0-9_-]*)\./gm,
  );
  const general = summarized[1] ?? "";
  const exception = summarized[3] ?? "";
  const exceptions = nativeNames(summarized[2] ?? "");
  const generalRow = levels.get(general)?.text ?? "";
  const exceptionRow = levels.get(exception)?.text ?? "";
  const excepted = /\. The default on every model that supports effort except (.+)\.$/.exec(
    generalRow,
  )?.[1];
  const named = /\. The default on (.+)\.$/.exec(exceptionRow)?.[1];
  const sameExceptions = (value: string | undefined) => {
    const names = value === undefined ? [] : nativeNames(value);
    return names.length === exceptions.length && names.every((name) => exceptions.includes(name));
  };
  const omission = uniqueMatch(
    effort,
    /Setting `effort` to the model’s default \(`"([^"]+)"` on (.+?), `"([^"]+)"` on other models\) produces exactly the same behavior as omitting the `effort` parameter entirely\./g,
  );
  if (
    general === exception ||
    !sameExceptions(excepted) ||
    !sameExceptions(named) ||
    omission[1] !== exception ||
    omission[3] !== general ||
    !sameExceptions(omission[2])
  )
    throw new Error("Contradictory effort default cohorts");
  return { exceptions, general, exception, excerpt: omission[0] };
}

function sectionDefaults(section: string) {
  const body = markdownSection(section, 4, "Default effort level")?.trim() ?? "";
  const match =
    /^The following models default to `([a-z][a-z0-9_-]*)`:\r?\n\s*([\s\S]+?)\r?\n\s*Every other \[model that supports effort\]\(https:\/\/platform\.claude\.com\/docs\/en\/build-with-claude\/effort#feature-availability\) defaults to `([a-z][a-z0-9_-]*)`\. Setting the effort parameter to the model’s default produces exactly the same behavior as omitting it\.$/.exec(
      body,
    );
  if (!match?.[1] || !match[2] || !match[3] || match[1] === match[3])
    throw new Error("Unrecognized effort default section");
  const exceptions = nativeNames(
    match[2]
      .split(/\r?\n/)
      .map((line) => {
        const bullet = /^[*-] (Claude .+)$/.exec(line)?.[1];
        if (!bullet) throw new Error("Invalid effort default exception");
        return bullet;
      })
      .join(", "),
  );
  return { exceptions, general: match[3], exception: match[1], excerpt: body };
}

const versionCohortLink =
  "[most models](https://platform.claude.com/docs/en/build-with-claude/effort#models-that-support-max-and-xhigh)";

function versionCohort(section: string) {
  const body = markdownSection(section, 4, "Models that support `max` and `xhigh`")?.trim() ?? "";
  const match =
    /^Claude (\d+)\.(\d+) and later models support both levels\. The only other models that support `max` are (.+)\. They don’t support `xhigh`\.$/.exec(
      body,
    );
  if (!match?.[1] || !match[2] || !match[3]) throw new Error("Unrecognized effort option section");
  const major = Number(match[1]);
  const minor = Number(match[2]);
  const maxOnly = nativeNames(match[3]);
  return {
    excerpt: body,
    supports(value: "max" | "xhigh", title: string) {
      const version = /^Claude [A-Za-z]+ (\d+)(?:\.(\d+))?$/.exec(title);
      if (!version && !maxOnly.includes(title)) throw new Error("Unrecognized Claude version");
      const modelMajor = Number(version?.[1]);
      const both =
        modelMajor > major || (modelMajor === major && Number(version?.[2] ?? 0) >= minor);
      if (both && maxOnly.includes(title)) throw new Error("Conflicting effort option cohorts");
      return both || (value === "max" && maxOnly.includes(title));
    },
  };
}

function effortContract(document: Document, ids: string[]) {
  const metadata = yamlBlock(frontmatter(document.body), "featureMetadata", 0);
  const platforms = metadata && yamlBlock(metadata, "supportedPlatforms", 2);
  if (uniqueMatch(platforms ?? "", /^    Claude API: (\S+)\r?$/gm)[1] !== "stable")
    throw new Error("Missing direct Claude API support");
  const prose = markdownProse(document.body);
  const messages = messagesModels(prose);
  const effort = markdownSection(prose, 2, "How effort works") ?? "";
  const section = markdownSection(effort, 3, "Effort levels") ?? "";
  const cohort = section.includes(versionCohortLink) ? versionCohort(section) : undefined;
  const levels = new Map<string, EffortLevel>();
  for (const row of markdownTableRows(section, ["Level", "Description", "Typical use case"])) {
    const value = /^`([a-z][a-z0-9_-]*)`$/.exec(row.get("Level") ?? "")?.[1];
    const text = row.get("Description") ?? "";
    if (value === undefined || levels.has(value) || text === "")
      throw new Error("Invalid effort option row");
    const declaration = /\. Available on (.+)\.$/.exec(text)?.[1];
    if (cohort && (value === "max" || value === "xhigh")) {
      if (declaration !== versionCohortLink) throw new Error("Missing effort option cohort link");
      levels.set(value, { text, supports: (title) => cohort.supports(value, title) });
    } else if (declaration !== undefined) {
      const members = nativeNames(declaration);
      levels.set(value, { text, supports: (title) => members.includes(title) });
    } else {
      levels.set(value, { text });
    }
  }
  const defaults = cohort ? sectionDefaults(section) : inlineDefaults(effort, levels);
  if (
    !["low", defaults.general, defaults.exception].every((value) => levels.has(value)) ||
    (cohort && (!levels.has("max") || !levels.has("xhigh"))) ||
    [...levels].some(
      ([value, { supports }]) =>
        supports === undefined && !["low", defaults.general, defaults.exception].includes(value),
    )
  )
    throw new Error("Unowned effort option cohort");
  return {
    ids: new Set(ids),
    levels,
    messages,
    ...defaults,
    cohortExcerpt: cohort?.excerpt,
    recommendations: recommendationSections(prose),
  };
}

function cardDefault(card: Card): string {
  const capabilities = markdownSection(card.prose, 3, "Capabilities") ?? "";
  const defaults = markdownTableRows(capabilities, ["Feature", "Value"]).filter(
    (row) =>
      row.get("Feature") ===
      "[Default effort](https://platform.claude.com/docs/en/build-with-claude/effort)",
  );
  const value = /^`([a-z][a-z0-9_-]*)`$/.exec(defaults[0]?.get("Value") ?? "")?.[1];
  if (defaults.length !== 1 || value === undefined) throw new Error("Ambiguous card default");
  return value;
}

function verifyRecommendation(
  title: string,
  options: string[],
  defaultValue: string,
  section: string,
): string[] {
  const defaults = [
    ...section.matchAll(
      /(?:API default is `([^\x60]+)`|`([^\x60]+)` is the default|defaults to `([^\x60]+)` effort|Start with `([^\x60]+)`, the default)/g,
    ),
  ];
  const allFive = section
    .split(/\r?\n/)
    .find((line) => line.startsWith(`${title} supports all five effort levels`));
  if (
    defaults.some((match) => (match[1] ?? match[2] ?? match[3] ?? match[4]) !== defaultValue) ||
    (allFive !== undefined && options.length !== 5)
  )
    throw new Error("Conflicting model-specific effort recommendation");
  return defaults.map((match) => match[0]);
}

export function applyAnthropicEffortDetails(
  input: SourceParseInput,
  cards: readonly Card[],
  document: Document | undefined,
  ids: string[] | undefined,
): void {
  if (document === undefined || ids === undefined) {
    signal(input, "guide");
    return;
  }
  try {
    const contract = effortContract(document, ids);
    const titles = cards.map((card) => {
      const names = [...frontmatter(card.prose).matchAll(/^title: "?([^"\r\n]+)"?\r?$/gm)];
      return { card, title: names.length === 1 ? names[0]?.[1] : undefined };
    });
    for (const { card, title } of titles) {
      if (
        !contract.ids.has(card.model.model_id) ||
        card.model.status === "retired" ||
        input.catalogModels?.some(
          ({ uid, status }) => uid === card.model.uid && status === "retired",
        )
      )
        continue;
      const direct = title === undefined ? undefined : contract.messages.models.get(title);
      if (
        title === undefined ||
        direct?.path === undefined ||
        direct.path !== cardPath(card.document.url) ||
        titles.filter((other) => other.title === title).length !== 1
      ) {
        signal(input, "identity");
        continue;
      }
      try {
        const listed = [...contract.levels].filter(([, { supports }]) => supports?.(title) ?? true);
        const values = listed.map(([value]) => value);
        const defaultValue = contract.exceptions.includes(title)
          ? contract.exception
          : contract.general;
        if (!values.includes(defaultValue) || cardDefault(card) !== defaultValue) {
          signal(input, "default");
          continue;
        }
        const recommendation = verifyRecommendation(
          title,
          values,
          defaultValue,
          contract.recommendations.get(title) ?? "",
        );
        const statement = {
          kind: "reasoning_effort",
          scope:
            "Direct Claude API Messages. Top-level effort with the model’s default thinking configuration.",
          // The effort guide's Messages usage line evidences the route and request field.
          applicability: {
            interface: "Claude Messages API",
            parameter: "output_config.effort",
            endpoint: "v1/messages",
          },
          supported_values: values,
          default_value: defaultValue,
        } satisfies CapabilityStatement;
        const cardExcerpt = card.prose
          .split(/\r?\n/)
          .filter((line) =>
            /^title: |^Model ID: |^\| Claude API\s*\||^\| \[Default effort\]/.test(line),
          )
          .map((line) => line.replace(/ {2,}/g, " "))
          .join("\n");
        const guideExcerpt = [
          messagesUsage,
          direct.excerpt,
          contract.excerpt,
          ...(contract.cohortExcerpt === undefined ? [] : [contract.cohortExcerpt]),
          ...listed.map(([value, { text }]) => `${value} | ${text}`),
          ...recommendation,
        ].join("\n");
        addCapabilityDetailGroup(input, card.model, {
          claim,
          statements: [statement],
          evidence: [
            modelDocumentEvidence(
              input,
              card.document,
              "Title; Model IDs / Claude API; Capabilities / Default effort",
              cardExcerpt,
            ),
            modelDocumentEvidence(
              input,
              document,
              `Availability / API support / ${contract.messages.locator}; How effort works / Effort levels`,
              guideExcerpt,
            ),
          ],
        });
      } catch {
        signal(input, "card");
      }
    }
  } catch {
    signal(input, "guide");
  }
}
