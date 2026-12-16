/** AI Studio guide headings carry either a template ID or a native Markdown anchor. */
export function geminiGuideHeadings(body: string): string {
  return body.replace(
    /^(#{1,6} [^\r\n]+?)[ \t]+(?:\{% id="[^"\r\n]+" %\}|\{#[a-z0-9_-]+\})[ \t]*(?=\r?$)/gm,
    "$1",
  );
}
