> ## AI Agent Context
>
> - Full documentation index: https://aistudio.google.com/llms.txt

### Interaction {#Resource:Interaction}

**usage**: `Usage`

Output only. Statistics on the interaction request's token usage.

**total_input_tokens**: `integer`

Number of tokens in the prompt (context).

**initial_input_tokens**: `integer`

Number of input tokens used in the first turn of this interaction.

**input_tokens_by_modality**: `ModalityTokens array`

A breakdown of input token usage by modality.

**modality**: `ResponseModality`

The modality associated with the token count.

Possible values:

- `text`: Indicates the model should return text.
- `image`: Indicates the model should return images.
- `audio`: Indicates the model should return audio.
- `video`: Indicates the model should return video.
- `document`: Indicates the model should return documents.

**tokens**: `integer`

Number of tokens for the modality.

**total_cached_tokens**: `integer`

Number of tokens in the cached part of the prompt (the cached content).

**cached_tokens_by_modality**: `ModalityTokens array`

A breakdown of cached token usage by modality.

**modality**: `ResponseModality`

The modality associated with the token count.

Possible values:

- `text`: Indicates the model should return text.
- `image`: Indicates the model should return images.
- `audio`: Indicates the model should return audio.
- `video`: Indicates the model should return video.
- `document`: Indicates the model should return documents.

**tokens**: `integer`

Number of tokens for the modality.

**total_output_tokens**: `integer`

Total number of tokens across all the generated responses.

**output_tokens_by_modality**: `ModalityTokens array`

A breakdown of output token usage by modality.

**modality**: `ResponseModality`

The modality associated with the token count.

Possible values:

- `text`: Indicates the model should return text.
- `image`: Indicates the model should return images.
- `audio`: Indicates the model should return audio.
- `video`: Indicates the model should return video.
- `document`: Indicates the model should return documents.

**tokens**: `integer`

Number of tokens for the modality.

**total_tool_use_tokens**: `integer`

Number of tokens present in tool-use prompt(s).

**tool_use_tokens_by_modality**: `ModalityTokens array`

A breakdown of tool-use token usage by modality.

**modality**: `ResponseModality`

The modality associated with the token count.

Possible values:

- `text`: Indicates the model should return text.
- `image`: Indicates the model should return images.
- `audio`: Indicates the model should return audio.
- `video`: Indicates the model should return video.
- `document`: Indicates the model should return documents.

**tokens**: `integer`

Number of tokens for the modality.

**total_thought_tokens**: `integer`

Number of tokens of thoughts for thinking models.

**total_tokens**: `integer`

Total token count for the interaction request (prompt + responses + other internal tokens).

**grounding_tool_count**: `GroundingToolCount array`

Grounding tool count.

**type**: `string enum`

The grounding tool type associated with the count.

Possible values:

- `google_search`: Grounding with Google Web Search and Image Search, & Web Grounding for Enterprise.
- `google_maps`: Grounding with Google Maps.

**count**: `integer`

The number of grounding tool counts.

**response_format**: [`ResponseFormat`](/api-reference/interactions-api#Resource:ResponseFormat) or [`ResponseFormat`](/api-reference/interactions-api#Resource:ResponseFormat) `array`

Enforces that the generated response is a JSON object that complies with the JSON schema specified in this field.
