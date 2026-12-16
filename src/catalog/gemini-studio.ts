import { load } from "cheerio";
import { markdownProse } from "./markdown.ts";

export function geminiStudioMarkdown(body: string): string | undefined {
  if (!body.includes("https://aistudio.google.com/llms.txt")) return;
  if (body.startsWith("> ## AI Agent Context")) return body;
  const fallback = load(body, { scriptingEnabled: false })("noscript > pre");
  const markdown = fallback.text();
  if (fallback.length === 1 && markdown.startsWith("> ## AI Agent Context")) return markdown;
}

export function studioMarkup(body: string, changelog = false): string {
  const inline = (value: string) =>
    value
      .replace(/&/g, "&amp;")
      .replace(/</g, "&lt;")
      .replace(/>/g, "&gt;")
      .replace(/{% badge\b([^%]*)\/%}/g, (_match, attributes: string) => {
        const types = [...attributes.matchAll(/(?:^|\s)type="([^"]*)"/g)];
        const type = types.length === 1 ? types[0]?.[1] : undefined;
        if (type === "supported") return ' <span class="gemini-api-supported">Supported</span> ';
        if (type === "not-supported")
          return ' <span class="gemini-api-not-supported">Not supported</span> ';
        if (type === "experimental")
          return ' <span class="gemini-api-experimental">Experimental</span> ';
        return ' <span class="gemini-api-unknown"></span> ';
      })
      .replace(/{% section(?: [^%]*)? %}/g, "<section>")
      .replace(/{% \/section %}/g, "</section>")
      .replace(/{%[^%]*%}/g, " ")
      .replace(/\[([^\]]+)\]\([^\s)]+\)/g, "$1")
      .replace(/`([^`\n]+)`/g, "<code>$1</code>")
      .replace(/\*\*([^*\n]+)\*\*/g, "<b>$1</b>")
      .replace(/\\+[ \t]*\r?\n[ \t]*/g, "<br>")
      .replace(/ {2,}\n[ \t]*/g, "<br>");
  const renderTable = (rows: string[][], retired: boolean) => {
    const [headers, ...values] = rows;
    if (headers === undefined || headers.length < 2) return "";
    return `<table><thead><tr>${headers.map((cell) => `<th>${inline(cell)}</th>`).join("")}</tr></thead><tbody>${values
      .filter((row) => row.length === headers.length || row.length === 1)
      .map(
        (row) =>
          `<tr${retired ? ' class="row-gray"' : ""}>${row.map((cell) => `<td>${inline(cell)}</td>`).join("")}</tr>`,
      )
      .join("")}</tbody></table>`;
  };
  const title = body.match(/^# (.+)$/m)?.[1] ?? "";
  let retired = false;
  const parts = markdownProse(body).split(
    /(<table>[\s\S]*?<\/table>|{% table[^%]*%}[\s\S]*?{% \/table %}|(?:^\|[^\n]*\n)+|^#{2,3} [^\n]*)/m,
  );
  const rendered = parts.map((part) => {
    const heading = part.match(/^(#{2,3}) (.+)$/);
    if (heading?.[2] !== undefined) {
      const level = heading[1]?.length ?? 2;
      if (level === 2) retired = /^Deprecated (?:models|agents)\b/i.test(heading[2]);
      return `<h${level}>${inline(heading[2])}</h${level}>`;
    }
    if (part.startsWith("<table>")) {
      // The noscript export also embeds Markdown cells in plain HTML tables.
      // Decode only rows and cells, then escape their contents through the same renderer.
      const table = load(part);
      const rows = table("tr")
        .toArray()
        .map((row) =>
          table(row)
            .children("td, th")
            .toArray()
            .map((cell) =>
              table(cell)
                .text()
                .trim()
                .replace(
                  /^\[\*\*([^\n*]+)\*\*]\([^)]+\)\s*\n\s*(supported|not-supported|experimental)(?: \([^\n]*\))?[ \t]*$/gim,
                  (_text, label: string, status: string) =>
                    `{% section %}**${label}** {% badge type="${status.toLowerCase()}" /%}{% /section %}`,
                ),
            ),
        );
      return renderTable(rows, retired);
    }
    if (part.startsWith("{% table")) {
      const content = part.replace(/^{% table[^%]*%}|{% \/table %}$/g, "");
      return renderTable(
        content.split(/^\s{2}---\s*$/m).map((row) =>
          row
            .split(/^ {2}\* /m)
            .slice(1)
            .map((cell) => cell.trim()),
        ),
        retired,
      );
    }
    if (part.startsWith("|")) {
      const rows = part
        .trim()
        .split("\n")
        .map((line) => line.trim().split("|").slice(1, -1));
      if (rows[1]?.every((cell) => /^\s*:?-+:?\s*$/.test(cell)) === true)
        return renderTable(
          rows.filter((_row, index) => index !== 1),
          retired,
        );
    }
    return changelog
      ? `<ul>${part
          .split(/^\s*[-*] /m)
          .slice(1)
          .map((item) => `<li>${inline(item)}</li>`)
          .join("")}</ul>`
      : "";
  });
  const intro =
    body
      .split(/^# .+$/m)[1]
      ?.trim()
      .split(/\n\s*\n/)[0] ?? "";
  return `<h1 class="devsite-page-title">${inline(title)}</h1><div class="devsite-article-body"><p>${inline(intro)}</p>${rendered.join("")}</div>`;
}

export function studioPriceMarkup(body: string): string {
  const $ = load('<div class="devsite-article-body"></div>');
  const article = $(".devsite-article-body");
  for (const section of markdownProse(body).split(/^## /m).slice(1)) {
    const header = section.split(/{% hr \/%}|{% (?:tabs|table)\b|<table>/)[0] ?? "";
    const ids = Array.from(
      new Set(
        [
          ...header.matchAll(
            /\[`([a-z0-9][a-z0-9.-]+)`\]\(\/docs\/models\/[a-z0-9.-]+(?:#[a-z0-9._-]+)?\)/g,
          ),
        ].flatMap((match) => match[1] ?? []),
      ),
    );
    if (ids.length === 0) continue;
    const group = $('<div class="models-section"><div class="heading-group"></div></div>');
    for (const id of ids) group.children().append($("<code></code>").text(id));
    article.append(group);
    // Normalize the flat export to the same tier blocks as the template.
    const scoped = section.replace(
      /^(Standard|Batch|Flex|Priority|Contributor)[ \t]*\r?\n\s*((?:>[^\n]*\n\s*)*<table>[\s\S]*?<\/table>)/gm,
      (_match, tier: string, table: string) =>
        `{% tab title="${tier}" %}${table.replace(/^> ?/gm, "")}{% /tab %}`,
    );
    const tabs = [...scoped.matchAll(/{% tab title="([^"]+)" %}([\s\S]*?){% \/tab %}/g)];
    const blocks = tabs.length
      ? tabs.map((tab) => [tab[1] ?? "", tab[2] ?? ""] as const)
      : [["", section] as const];
    const searchNote = section.match(
      /A customer-submitted request to Gemini may result in one or\s+more queries to Google Search\. You will be charged for each individual search\s+query performed\./,
    )?.[0];
    if (searchNote !== undefined)
      article.append($("<p></p>").text(searchNote.replace(/\s+/g, " ").trim()));
    for (const [tier, block] of blocks) {
      const parsed = load(studioMarkup(block));
      const tables = parsed("table").addClass("pricing-table");
      if (tables.length === 0) continue;
      const panel = $("<section></section>");
      if (tier !== "") panel.append($("<h3></h3>").text(tier));
      const contributor = block.match(
        /Contributor Tier is offered as a private preview on an\s+invite-only basis/,
      )?.[0];
      if (contributor !== undefined)
        panel.append($("<p></p>").text(contributor.replace(/\s+/g, " ").trim()));
      panel.append(parsed.html(tables));
      article.append(panel);
    }
  }
  return $.html();
}
