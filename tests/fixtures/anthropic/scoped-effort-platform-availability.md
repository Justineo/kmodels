## Availability

### API support

- **[Messages API](https://platform.claude.com/docs/en/build-with-claude/working-with-messages)**: Always on. Set `output_config.effort` on the request. With no value, the model’s default level applies.
- **[Managed Agents](https://platform.claude.com/docs/en/managed-agents/overview)**: Always on. Set `effort` on the agent’s model object, or in a session’s model override. With no value, a default level applies, which for some models differs from the Messages API default.

#### Claude API

| API                                                                                         | Status    | Models                                                                                                                                                                                                                                                                                                                                                                                                                |
| ------------------------------------------------------------------------------------------- | --------- | --------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| [Messages API](https://platform.claude.com/docs/en/build-with-claude/working-with-messages) | Available | [Claude Opus 5.5](https://platform.claude.com/docs/en/models/opus-5-5/overview), [Claude Haiku 5.5](https://platform.claude.com/docs/en/models/haiku-5-5/overview), [Claude Opus 4.7](https://platform.claude.com/docs/en/models/opus-4-7/overview), [Claude Opus 4.6](https://platform.claude.com/docs/en/models/opus-4-6/overview), [Claude Opus 4.5](https://platform.claude.com/docs/en/models/opus-4-5/overview) |
| [Managed Agents](https://platform.claude.com/docs/en/managed-agents/overview)               | Available | Claude Opus 5.5, Claude Haiku 5.5, Claude Opus 4.7, Claude Opus 4.6, Claude Opus 4.5                                                                                                                                                                                                                                                                                                                                  |

#### [Amazon Bedrock](https://platform.claude.com/docs/en/build-with-claude/claude-in-amazon-bedrock)

| API                                                                                         | Status    | Models                                             |
| ------------------------------------------------------------------------------------------- | --------- | -------------------------------------------------- |
| [Messages API](https://platform.claude.com/docs/en/build-with-claude/working-with-messages) | Available | Claude Opus 5.5, Claude Haiku 5.5, Claude Opus 4.7 |
