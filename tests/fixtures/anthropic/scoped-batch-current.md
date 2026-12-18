### Extended output (beta)

Use extended output for long single-turn responses, such as book-length drafts, technical documentation, exhaustive data extraction, large code scaffolds, and long reasoning chains. Send the `output-300k-2026-03-24` beta header to raise a batch request’s `max_tokens` (java, php: `maxTokens`; csharp, go: `MaxTokens`) cap from 128,000 to 300,000.

Extended output works only on the Message Batches API. Use a model that has a batches ceiling in the [output limits table](https://platform.claude.com/docs/en/build-with-claude/thinking#output-limits).

The following example requests extended output from Claude Opus 5.5:
