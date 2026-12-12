# Amazon Ergo-1.0

## ![Amazon logo.](https://docs.aws.amazon.com/bedrock/latest/userguide/images/models/nova2pro.png) Amazon — Ergo-1.0

## Model Details

- **Model launch date:** December 1, 2026
- **Model lifecycle:** Active
- **Context window:** 1M tokens
- **Max output tokens:** 128K tokens (131,072)

| **Input modalities** | **Output modalities** | **[APIs supported](apis.html)**                                                | **[Endpoints supported](endpoints.html)** |
| -------------------- | --------------------- | ------------------------------------------------------------------------------ | ----------------------------------------- |
| Text                 | Text                  | + `Responses`<br />+ `Chat Completions`<br />+ `Converse`<br />+ `InvokeModel` | bedrock-runtime                           |

## Pricing

For complete pricing information, see the [Amazon Bedrock Pricing](https://aws.amazon.com/bedrock/pricing/) page. The following table shows on-demand prices per 1 million tokens.

| **Inference option**        | **Input** | **Output** | **Cache read** | **Cache write (TTL 30 mins)** |
| --------------------------- | --------- | ---------- | -------------- | ----------------------------- |
| Global CRIS (Standard tier) | $1.00     | $3.00      | $0.03          | $1.25                         |
| US CRIS (Standard tier)     | $1.10     | $3.30      | $0.033         | $1.375                        |

Amazon Ergo-1.0 supports Standard (on-demand), Flex, and Batch service tiers at the same rate. They are available through the same US Geo and Global cross-Region inference profiles and source Regions as Standard tier.

## Programmatic Access

Use the following model IDs and endpoint URLs to access this model programmatically. Amazon Ergo-1.0 is available through US Geo and Global cross-Region inference only. In-Region inference is not supported. For more information about the available APIs and endpoints, see [APIs supported](apis.html) and [Endpoints supported](endpoints.html).

| **Endpoint**    | **Model ID**    | **Geo inference ID**                 | **Global inference ID** |
| --------------- | --------------- | ------------------------------------ | ----------------------- |
| bedrock-runtime | amazon.ergo-1.0 | us.amazon.ergo-1.0 in the US Regions | global.amazon.ergo-1.0  |

## Regional Availability

**Availability using the `bedrock-runtime` endpoint**

| **Region**              | **In-Region**                                                                                   | **Geo**                                                                                         | **Global** |
| ----------------------- | ----------------------------------------------------------------------------------------------- | ----------------------------------------------------------------------------------------------- | ---------- |
| us-east-1 (N. Virginia) | ![not-supported](https://docs.aws.amazon.com/bedrock/latest/userguide/images/icons/icon-no.png) | ✓                                                                                               | ✓          |
| ca-central-1            | ![not-supported](https://docs.aws.amazon.com/bedrock/latest/userguide/images/icons/icon-no.png) | ![not-supported](https://docs.aws.amazon.com/bedrock/latest/userguide/images/icons/icon-no.png) | ✓          |
