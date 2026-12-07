## Pricing

Prices are USD per 1M tokens.

| Model                                                                                          | Mode     | Input  | Cached input | Output  |
| ---------------------------------------------------------------------------------------------- | -------- | ------ | ------------ | ------- |
| [GLM 5.3](https://app.fireworks.ai/models/fireworks/glm-5p3)                                   | Spot     | \$0.70 | \$0.13       | \$2.20  |
| [GLM 5.3](https://app.fireworks.ai/models/fireworks/glm-5p3)                                   | Standard | \$1.40 | \$0.26       | \$4.40  |
| [Kimi K3](https://app.fireworks.ai/models/fireworks/kimi-k3)                                   | Spot     | \$1.50 | \$0.15       | \$7.50  |
| [Kimi K3](https://app.fireworks.ai/models/fireworks/kimi-k3)                                   | Standard | \$3.00 | \$0.30       | \$15.00 |
| [DeepSeek V4.1 Flash](https://app.fireworks.ai/models/fireworks/deepseek-v4p1-flash)           | Spot     | \$0.15 | \$0.003      | \$0.60  |
| [DeepSeek V4.1 Flash](https://app.fireworks.ai/models/fireworks/deepseek-v4p1-flash)           | Standard | \$0.30 | \$0.006      | \$1.20  |
| [DeepSeek V4.1 Flash 1017](https://app.fireworks.ai/models/fireworks/deepseek-v4p1-flash-1017) | Spot     | \$0.15 | \$0.003      | \$0.60  |
| [DeepSeek V4.1 Flash 1017](https://app.fireworks.ai/models/fireworks/deepseek-v4p1-flash-1017) | Standard | \$0.30 | \$0.006      | \$1.20  |

See [Serverless pricing](https://docs.fireworks.ai/serverless/pricing.md) for every mode.

## Use Spot

There are two ways to send a request to Spot. Both use the same API and the same GLM 5.3 model.

| Model                    | Model ID (with `service_tier: "spot"`)               | Spot model ID                                              |
| ------------------------ | ---------------------------------------------------- | ---------------------------------------------------------- |
| GLM 5.3                  | `accounts/fireworks/models/glm-5p3`                  | `accounts/fireworks/models/glm-5p3-spot`                   |
| Kimi K3                  | `accounts/fireworks/models/kimi-k3`                  | `accounts/fireworks/routers/kimi-k3-spot`                  |
| DeepSeek V4.1 Flash      | `accounts/fireworks/models/deepseek-v4p1-flash`      | `accounts/fireworks/routers/deepseek-v4p1-flash-spot`      |
| DeepSeek V4.1 Flash 1017 | `accounts/fireworks/models/deepseek-v4p1-flash-1017` | `accounts/fireworks/routers/deepseek-v4p1-flash-1017-spot` |

The examples below use GLM 5.3. For the `service_tier: "spot"` examples, including the [fallback example](#fall-back-to-standard), use the model's Standard model ID from the table. Use the Spot model IDs only with [Use the Spot model ID](#use-the-spot-model-id).

### Set `service_tier` to `"spot"`

Keep the GLM 5.3 model ID, `accounts/fireworks/models/glm-5p3`, and set `service_tier: "spot"`. This works on OpenAI-compatible chat completions and completions, and on the [Anthropic-compatible](https://docs.fireworks.ai/tools-sdks/anthropic-compatibility.md) `messages` API.

### Use the Spot model ID

Set `model` to `accounts/fireworks/models/glm-5p3-spot`. No `service_tier` parameter is needed.
