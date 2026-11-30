# Images schemas

The full schema and model definitions referenced by the [Images](https://dev.meta.ai/docs/api-reference/images/create-image) endpoints. Each endpoint page links here for the detailed shape of its request and response objects.

## Schemas

### Images Response

| Field  | Type                                                                                         | Required | Description                |
| ------ | -------------------------------------------------------------------------------------------- | -------- | -------------------------- |
| `data` | array of [`ImageObject`](https://dev.meta.ai/docs/api-reference/images/schemas#image-object) | Yes      | Array of generated images. |
