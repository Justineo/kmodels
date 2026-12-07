# Amazon Ergo-1.0

## Programmatic Access

Use the following model IDs and endpoint URLs to access this model programmatically. Amazon Ergo-1.0 is available through US Geo and Global cross-Region inference only. In-Region inference is not supported. For more information about the available APIs and endpoints, see [APIs supported](apis.html) and [Endpoints supported](endpoints.html).

| **Endpoint**    | **Model ID**    | **Geo inference ID**                 | **Global inference ID** |
| --------------- | --------------- | ------------------------------------ | ----------------------- |
| bedrock-runtime | amazon.ergo-1.0 | us.amazon.ergo-1.0 in the US Regions | global.amazon.ergo-1.0  |

## Regional Availability

_**Regional availability at a glance**_

Amazon Bedrock offers three inference options. **In-Region** keeps requests within a single Region for strict compliance. **Geo Cross-Region** routes across Regions within a geography while respecting data residency. **Global Cross-Region** routes anywhere worldwide when there are no residency constraints. For more information, see [Regional availability by models](models-region-compatibility.md).

Amazon Ergo-1.0 is available through US Geo cross-Region inference (using the `us.amazon.ergo-1.0` profile) and Global cross-Region inference (using the `global.amazon.ergo-1.0` profile). In-Region inference is not supported.

**Availability using the `bedrock-runtime` endpoint**

| **Region**              | **In-Region**                                                                                   | **Geo** | **Global** |
| ----------------------- | ----------------------------------------------------------------------------------------------- | ------- | ---------- |
| us-east-1 (N. Virginia) | ![not-supported](https://docs.aws.amazon.com/bedrock/latest/userguide/images/icons/icon-no.png) | ✓       | ✓          |
