# Generate

POST https://api.cohere.com/v1/generate

## Request

### Body (application/json)

- `model` (string, optional) — The identifier of the model to generate with. See the available [Cohere models](https://docs.cohere.com/docs/models). Smaller, "light" models are faster, while larger models will perform better. [Custom models](https://docs.cohere.com/docs/training-custom-models) can also be supplied with their full ID.
