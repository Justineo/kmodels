# Models

Jev is TypeSafe's flagship model and the first [System One model](https://docs.typesafe.ai/concepts/system-one.md). Use the `model` field in [`POST /v1/systemone`](https://docs.typesafe.ai/api) to select a model.

## Current models

> [!NOTE]
>
> **50% off Jev 1.16 API usage through December 31, 2026 (UTC).**
>
> The introductory rate for `jev-1.16.0` is \$0.021 per million input tokens. The standard rate of \$0.042 per million input tokens applies automatically starting January 1, 2027 at 00:00 UTC. Output tokens remain free.

|                                      | Jev 1.16                                 | Jev 1.14                           | Jev 1.13                           |
| :----------------------------------- | :--------------------------------------- | :--------------------------------- | :--------------------------------- |
| Model ID                             | `jev-1.16.0`                             | `jev-1.14.0`                       | `jev-1.13.0`                       |
| Long-term support                    | [LTSafe](#long-term-support) (24 months) | —                                  | —                                  |
| Standard price (per Btok / per Mtok) | \$42 / \$0.042                           | \$42 / \$0.042                     | \$42 / \$0.042                     |
| Context length                       | 64k per-request / 32k per-question       | 64k per-request / 32k per-question | 64k per-request / 32k per-question |
| Input                                | Text, images                             | Text, images                       | Text, images                       |
| Question types                       | Choice, Score, Noul, Box                 | Choice, Score, Noul, Box           | Choice, Score, Noul                |

- **Price:** You pay per input token. Output tokens are free. A Btok is a billion tokens and an Mtok is a million tokens.

## Regional endpoints

By default, `api.typesafe.ai` routes requests based on your location and current service load. Processing regions can vary between requests.

For US-only processing, use `api.us.typesafe.ai`. Requests to this endpoint cost **1.1× the model’s rate**. See [Regional endpoints](https://docs.typesafe.ai/api/regional-endpoints.md) for configuration examples.

## Aliases

An alias is a model name that points to a versioned model ID. Send it in the `model` field the same way you send a model ID.

| Alias         | Points to    | Meaning                                                              |
| :------------ | :----------- | :------------------------------------------------------------------- |
| `jev-latest`  | `jev-1.14.0` | The latest stable release and the default in our client SDKs.        |
| `jev-preview` | `jev-1.16.0` | The latest preview when available. Otherwise it tracks `jev-latest`. |
