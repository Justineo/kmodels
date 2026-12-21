import type { LinkedBundle } from "./bundle.ts";
import { markdownProse, markdownSection, markdownTableRows } from "./markdown.ts";
import type { ParsedProviderModel } from "./pricing-source.ts";
import type { SourceParseInput } from "./source-parse.ts";
import {
  addLimitDetailGroup,
  limitDetailFinding,
  modelDocumentEvidence,
  limitTokenCount,
} from "./source-model-details.ts";

interface Card {
  model: ParsedProviderModel;
  document: { url: string; body: string };
  prose: string;
}

const batchOutputLabel =
  "[Max output (Batch API, beta)](https://platform.claude.com/docs/en/build-with-claude/batch-processing#extended-output-beta)";

function title(body: string): string | undefined {
  const values = [...body.matchAll(/^title: ([^\r\n]+)$/gm)].map((m) =>
    m[1]?.replace(/^"(.*)"$/, "$1"),
  );
  return values.length === 1 ? values[0] : undefined;
}

function outputRows(body: string, label: string): string[] {
  const section = markdownSection(markdownProse(body), 3, "Capabilities");
  if (!section) return [];
  return markdownTableRows(section, ["Feature", "Value"])
    .filter((row) => row.get("Feature") === label)
    .flatMap((row) => row.get("Value") ?? []);
}
function identityExcerpt(card: Card): string {
  return card.prose
    .split(/\r?\n/)
    .filter((line) => /^title: |^Model ID: |^\| Claude API\s*\|/.test(line))
    .join("\n");
}

function batchOutputContract(body: string) {
  const section = markdownSection(markdownProse(body), 3, "Extended output (beta)") ?? "";
  const legacy = [
    ...section.matchAll(
      /^The `([^`]+)` beta header raises the `max_tokens` cap to ([\d,]+) for batch requests using (.+?)\. Include the header to generate outputs far longer than the standard ([\d.]+[kKmM]?) `max_tokens` limit in a single turn\.$/gm,
    ),
  ];
  const current = [
    ...section.matchAll(
      /(?:^|(?<=\. ))Send the `([^`]+)` beta header to raise a batch request’s `max_tokens`(?: \(java, php: `maxTokens`; csharp, go: `MaxTokens`\))? cap from ([\d,]+) to ([\d,]+)\.$/gm,
    ),
  ];
  const declaration = legacy[0] ?? current[0];
  const header = declaration?.[1];
  const tokens = limitTokenCount(legacy[0]?.[2] ?? current[0]?.[3] ?? "");
  const standard = limitTokenCount(legacy[0]?.[4] ?? current[0]?.[2] ?? "");
  const names = legacy[0]?.[3]?.split(/,\s+(?:or\s+)?|\s+or\s+/);
  const scopes = [
    ...section.matchAll(
      current.length > 0
        ? /^ {0,3}Extended output works only on the Message Batches API\. Use a model that has a batches ceiling in the \[output limits table\]\(https:\/\/platform\.claude\.com\/docs\/en\/build-with-claude\/thinking(?:#output-limits|\/reference\/configuration#output-limit)\)\.(?: On (Claude [A-Za-z]+ \d+(?:\.\d+)? and Claude [A-Za-z]+ \d+(?:\.\d+)?), a request for more than ([\d,]+) output tokens fails, even with the header\. You might not see the error until the batch ends\.)?$/gm
        : /^ {0,3}Extended output is available on the Message Batches API only, not the synchronous Messages API\.(?: It is available on the Claude API and Claude Platform on AWS\.)?$/gm,
    ),
  ];
  const scope = scopes[0];
  const excludedNames = scope?.[1]?.split(" and ") ?? [];
  if (
    legacy.length + current.length !== 1 ||
    !declaration ||
    !header ||
    !/^[A-Za-z0-9][A-Za-z0-9._-]*$/.test(header) ||
    tokens === undefined ||
    standard === undefined ||
    tokens <= standard ||
    (names !== undefined &&
      (names.some((name) => !name.trim()) || new Set(names).size !== names.length)) ||
    scopes.length !== 1 ||
    !scope ||
    (excludedNames.length > 0 &&
      (new Set(excludedNames).size !== excludedNames.length ||
        limitTokenCount(scope[2] ?? "") !== standard))
  )
    return;
  return {
    header,
    tokens,
    standard,
    names,
    excludedNames,
    excerpt: `${declaration[0]}\n${scope[0]}`,
  };
}

export function applyAnthropicLimitDetails(
  input: SourceParseInput,
  cards: readonly Card[],
  bundle: LinkedBundle,
  batchEndpoint: string,
): void {
  for (const card of cards) {
    const { model, document, prose: body } = card;
    try {
      const rows = outputRows(body, "Max output");
      const tokens = rows.length === 1 ? limitTokenCount(rows[0] ?? "") : undefined;
      const caption = body.match(/^[*-] \*\*Max output:\*\* Synchronous Messages API limit\./gm);
      if (tokens === undefined || caption?.length !== 1) {
        limitDetailFinding(input, "card_limits");
        continue;
      }
      addLimitDetailGroup(input, model, {
        claim: "card_limits",
        statements: [
          {
            quantity: "output_tokens",
            kind: "maximum",
            tokens,
            measurement: "per_response",
            scope:
              "Claude API synchronous Messages API max_tokens ceiling per generated response; the separately qualified Message Batches beta does not replace it.",
          },
        ],
        evidence: [
          modelDocumentEvidence(
            input,
            document,
            "Model ID; Specifications / Model IDs / Claude API; Capabilities / Max output; Max output caption",
            `${identityExcerpt(card)}\n${body.split(/\r?\n/).find((line) => /^\| Max output\s*\|/.test(line)) ?? ""}\n${caption[0]}`,
          ),
        ],
      });
    } catch {
      limitDetailFinding(input, "card_limits");
    }
  }

  const guides = bundle.documents.filter(
    ({ url }) =>
      url === "https://platform.claude.com/docs/en/build-with-claude/batch-processing.md",
  );
  if (guides.length === 0) return;
  const document = guides[0];
  if (guides.length !== 1 || !document) {
    limitDetailFinding(input, "batch_output_beta");
    return;
  }
  const contract = batchOutputContract(document.body);
  if (!contract) {
    limitDetailFinding(input, "batch_output_beta");
    return;
  }
  const { header, tokens, standard, names, excludedNames, excerpt } = contract;
  // The current guide refers readers to a separate limits table. Without that table,
  // require the exact model card's explicit row rather than treating the example as a list.
  const candidates =
    names === undefined
      ? cards
      : names.map((name) => cards.find((card) => title(card.prose) === name));
  for (const card of candidates) {
    try {
      const betaRows = card ? outputRows(card.prose, batchOutputLabel) : [];
      if (names === undefined && betaRows.length === 0) continue;
      const name = card && title(card.prose);
      if (!card || !name || cards.filter((other) => title(other.prose) === name).length !== 1) {
        limitDetailFinding(input, "batch_output_beta/identity");
        continue;
      }
      const captions = card.prose.match(/^[*-] \*\*Max output:\*\*[^\r\n]+/gm) ?? [];
      const footnotes = captions.filter((caption) =>
        caption.includes("On the Message Batches API,"),
      );
      if (footnotes.length > 0) {
        const footnote = footnotes[0];
        const beta =
          footnote === undefined
            ? undefined
            : /On the Message Batches API, (.+?) support up to ([\d.]+[kKmM]?) output tokens with the ([A-Za-z0-9][A-Za-z0-9._-]*) beta header\.$/.exec(
                footnote,
              );
        const footnoteNames = beta?.[1]?.split(/,\s+(?:(?:or|and)\s+)?|\s+(?:or|and)\s+/);
        if (
          footnotes.length !== 1 ||
          !beta ||
          !footnoteNames ||
          new Set(footnoteNames).size !== footnoteNames.length ||
          footnoteNames.filter((candidate) => candidate === name).length !== 1 ||
          (names !== undefined && footnoteNames.some((candidate) => !names.includes(candidate))) ||
          limitTokenCount(beta[2] ?? "") !== tokens ||
          beta[3] !== header
        ) {
          limitDetailFinding(input, "batch_output_beta/footnote");
          continue;
        }
      }
      if (
        excludedNames.includes(name) ||
        betaRows.length > 1 ||
        betaRows.some((row) => limitTokenCount(row) !== tokens)
      ) {
        limitDetailFinding(input, "batch_output_beta/conflict");
        continue;
      }
      const betaHeader = { name: "anthropic-beta", value: header };
      addLimitDetailGroup(input, card.model, {
        claim: "batch_output_beta",
        statements: [
          {
            quantity: "output_tokens",
            kind: "maximum",
            tokens,
            measurement: "per_response",
            applicability: {
              endpoint: batchEndpoint,
              beta_header: { ...betaHeader, present: true },
            },
            scope: `Claude API Message Batches only; requires anthropic-beta: ${header}. max_tokens ceiling per generated turn; excludes synchronous Messages.`,
          },
          {
            quantity: "output_tokens",
            kind: "maximum",
            tokens: standard,
            measurement: "per_response",
            applicability: {
              endpoint: batchEndpoint,
              beta_header: { ...betaHeader, present: false },
            },
            scope: `Claude API standard Message Batches max_tokens ceiling per generated turn without the ${header} extended-output beta.`,
          },
        ],
        evidence: [
          modelDocumentEvidence(
            input,
            card.document,
            "Native title; Model ID; Specifications / Model IDs / Claude API; Capabilities",
            [
              identityExcerpt(card),
              ...(markdownSection(card.prose, 3, "Capabilities") ?? "")
                .split(/\r?\n/)
                .filter((line) => line.startsWith(`| ${batchOutputLabel}`)),
              ...footnotes,
            ].join("\n"),
          ),
          modelDocumentEvidence(input, document, "Extended output (beta)", excerpt),
        ],
      });
    } catch {
      limitDetailFinding(input, "batch_output_beta");
    }
  }
}
