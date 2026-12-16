> ## AI Agent Context
>
> - Full documentation index: https://aistudio.google.com/llms.txt

### GenerateContentBatch {#Resource:GenerateContentBatch}

**responsesFile**: `string`

Output only. The file ID of the file containing the responses. The file will be a JSONL file with a single response per line. The responses will be `GenerateContentResponse` messages formatted as JSON. The responses will be written in the same order as the input requests.

**inlinedResponses**: `InlinedResponses`

Output only. The responses to the requests in the batch. Returned when the batch was built using inlined requests. The responses will be in the same order as the input requests.
