# Create a chat completion

Generate a model response from a conversation supplied as a list of messages.

## POST /chat/completions

Generate a chat completion.

### Request body

#### Content Type: application/json

[`CreateChatCompletionRequest`](https://dev.meta.ai/docs/api-reference/chat-completions/schemas#create-chat-completion-request)

### Response

`HTTP 200` — OK

#### Content Type: application/json

[`CreateChatCompletionResponse`](https://dev.meta.ai/docs/api-reference/chat-completions/schemas#create-chat-completion-response)

#### Content Type: text/event-stream

[`CreateChatCompletionStreamResponse`](https://dev.meta.ai/docs/api-reference/chat-completions/schemas#create-chat-completion-stream-response)

```shell
curl -X POST "https://api.meta.ai/v1/chat/completions" \
  -H "Authorization: Bearer $MODEL_API_KEY" \
  -H "Content-Type: application/json" \
  -d '{
  "model": "muse-spark-1.3",
  "messages": [
    {
      "role": "user",
      "content": "What are three differences between TCP and UDP?"
    }
  ]
}'
```
