<!-- Reviewed excerpt from https://vercel.com/docs/ai-gateway/models-and-providers/web-search.md, 2026-12-23. -->

> Browserbase Fetch is priced per option. A plain `raw` fetch costs $1 per 1,000
> requests. Routing through proxies adds $3 per 1,000, and extraction (`markdown`
> or `json` format) adds another $3 per 1,000, so a proxied extraction costs $7
> per 1,000. The surcharges depend on the options sent upstream and
> reported in the gateway usage metadata.

```typescript
    tools: {
      browserbase_fetch: gateway.tools.browserbaseFetch({ format: 'markdown' }),
    },
```
