# Kmodels

A credential-free, auditable catalog of AI models and public pricing across providers.

[Explore the catalog](https://kmodels.void.app) · [JSON exports](#json-exports) · [Design decisions](./design.md)

Kmodels collects reviewed official sources into one versioned, static dataset. Model identity stays exact at `(provider_id, model_id, version)` granularity; pricing retains the conditions that change a rate.

## JSON exports

Every profile is generated from the same validated catalog snapshot and carries its version and generation time.

For complete pricing downloads, use [the pricing manifest](https://kmodels.void.app/pricing/manifest.json)
and [verified pages](./docs/price-lookup.md#downloading-large-exports). A single large JSON response
can end prematurely even after HTTP 200. Existing JSON paths and schemas remain available.

| Profile          | Best for                                                                           | JSON                                                                                    |
| ---------------- | ---------------------------------------------------------------------------------- | --------------------------------------------------------------------------------------- |
| **IDs**          | Small provider → model ID lookup                                                   | [`catalog/ids.json`](https://kmodels.void.app/catalog/ids.json)                         |
| **Summary**      | Flat rows with provider, ID, version, tasks, and status                            | [`catalog/summary.json`](https://kmodels.void.app/catalog/summary.json)                 |
| **Models**       | Default semantic catalog, grouped by provider and model ID with every version      | [`catalog/models.json`](https://kmodels.void.app/catalog/models.json)                   |
| **Full catalog** | Audit-rich model, source, coverage, warning, and provenance data                   | [`catalog/index.json`](https://kmodels.void.app/catalog/index.json)                     |
| **Providers**    | Provider metadata and provider-scoped coverage                                     | [`providers/index.json`](https://kmodels.void.app/providers/index.json)                 |
| **Pricing**      | Canonical price books, conditions, validity, and source observations               | [`pricing/index.json`](https://kmodels.void.app/pricing/index.json)                     |
| **Unit prices**  | Complete provider partitions for the [portable price lookup](docs/price-lookup.md) | [`pricing/lookup/index.json`](https://kmodels.void.app/pricing/lookup/index.json)       |
| **Coverage**     | Unit-price coverage by offer, operation, and term                                  | [`pricing/lookup/coverage.json`](https://kmodels.void.app/pricing/lookup/coverage.json) |

Provider-specific exports are available at:

```text
https://kmodels.void.app/providers/<provider>/index.json
https://kmodels.void.app/providers/<provider>/models/index.json
https://kmodels.void.app/pricing/lookup/providers/<provider>.json
```

Profiles never guess a “latest” version. Pricing is bound to the exact catalog snapshot; an absent price is unknown, not free.

## Reliability

- Official hosts and parsing rules are reviewed in [`src/catalog/manifests.ts`](./src/catalog/manifests.ts).
- Refreshes validate schema drift, model drops, price changes, and provenance per provider.
- A failed provider refresh retains its last validated partition instead of publishing partial data.
- Raw responses and credentials are never published. Optional account-scoped sources cannot redefine the public catalog.

## Development

```sh
vp install
vp node scripts/catalog-snapshot.ts hydrate
vp dev
```

| Command                  | Purpose                                                         |
| ------------------------ | --------------------------------------------------------------- |
| `vp run collect`         | Refresh catalog, pricing, projections, and the semantic summary |
| `vp run compile:pricing` | Recompile canonical pricing offline from retained parsed inputs |
| `vp run prepare:assets`  | Regenerate UI and export assets from the accepted pair          |
| `vp run report:refresh`  | Render the latest structured refresh report                     |
| `vp check`               | Format, lint, and type-check                                    |
| `vp test --run`          | Run fixtures, drift guards, and behavior tests                  |
| `vp run build`           | Build the static site and materialize validated JSON exports    |

Run hydration again after switching to a checkout with a different snapshot pointer. GitHub Actions
refreshes public sources hourly and commits the verified snapshot pointer. Deployment and optional
source credentials are documented in [`docs/automation.md`](./docs/automation.md).
