import type { WebsitePricingSummary } from "./website-schema.ts";

interface GroupableModel {
  readonly provider_id: string;
  readonly model_id: string;
  readonly uid: string;
}

interface NamedGroupableModel extends GroupableModel {
  readonly name: string;
}

export interface ModelGroup<T extends GroupableModel> {
  key: string;
  provider_id: string;
  model_id: string;
  models: T[];
}

export type ModelTableRow<T extends GroupableModel> =
  | {
      kind: "group";
      key: string;
      group: ModelGroup<T>;
    }
  | {
      kind: "model";
      key: string;
      model: T;
      nested: boolean;
    };

export function modelGroupKey(providerId: string, modelId: string): string {
  return `${providerId}\0${modelId}`;
}

export function preferredModelGroupName<T extends NamedGroupableModel>(
  group: ModelGroup<T>,
): string {
  return group.models.find((model) => model.name !== group.model_id)?.name ?? group.model_id;
}

export function groupModels<T extends GroupableModel>(models: readonly T[]): ModelGroup<T>[] {
  const groups = new Map<string, ModelGroup<T>>();
  for (const model of models) {
    const key = modelGroupKey(model.provider_id, model.model_id);
    const group = groups.get(key);
    if (group === undefined) {
      groups.set(key, {
        key,
        provider_id: model.provider_id,
        model_id: model.model_id,
        models: [model],
      });
      continue;
    }
    group.models.push(model);
  }
  return [...groups.values()];
}

export function modelTableRows<T extends GroupableModel>(
  groups: readonly ModelGroup<T>[],
  expandedGroupKeys: ReadonlySet<string>,
): ModelTableRow<T>[] {
  return groups.flatMap((group) => {
    if (group.models.length === 1) {
      const model = group.models[0];
      return model === undefined
        ? []
        : [{ kind: "model", key: `model:${model.uid}`, model, nested: false }];
    }

    const parent: ModelTableRow<T> = {
      kind: "group",
      key: `group:${group.key}`,
      group,
    };
    if (!expandedGroupKeys.has(group.key)) return [parent];
    return [
      parent,
      ...group.models.map((model): ModelTableRow<T> => ({
        kind: "model",
        key: `model:${model.uid}`,
        model,
        nested: true,
      })),
    ];
  });
}

type GroupPricingCell = WebsitePricingSummary["input"];

type MergedGroupPricingCell =
  | { kind: "shared"; value: GroupPricingCell }
  | { kind: "varies"; description: string };

interface VersionedPricingCell {
  readonly version?: string | undefined;
  readonly cell: GroupPricingCell;
}

// Compare the quote before combining the explanations for equal-priced versions.
function sharedRate(entries: readonly VersionedPricingCell[]) {
  const first = entries[0]?.cell;
  if (!first || "varies" in first) return;
  const byBasis = new Map<string, string[]>();
  for (const { version, cell } of entries) {
    if (
      !cell ||
      "varies" in cell ||
      cell.amount !== first.amount ||
      cell.displayUnit !== first.displayUnit ||
      cell.accessibleText !== first.accessibleText
    )
      return;
    const label = cell.basis ?? "Invariant across offer";
    const versions = byBasis.get(label) ?? [];
    versions.push(version === undefined ? "unversioned" : `@${version}`);
    byBasis.set(label, versions);
  }
  if (byBasis.size === 1) return first;
  const basis = [...byBasis]
    .map(([label, versions]) => `${versions.join(", ")} — ${label}`)
    .join(". ");
  return { ...first, basis };
}

export function mergeGroupPricingCells(
  entries: readonly VersionedPricingCell[],
  variesLabel: string,
): MergedGroupPricingCell {
  if (entries.length === 0) {
    return { kind: "varies", description: `${variesLabel} by version.` };
  }
  if (entries.every(({ cell }) => cell === undefined)) {
    return { kind: "shared", value: undefined };
  }
  if (entries.every(({ cell }) => cell && "varies" in cell)) {
    return {
      kind: "varies",
      description: `${variesLabel} with usage conditions in every version.`,
    };
  }

  const rate = sharedRate(entries);
  if (rate) return { kind: "shared", value: rate };

  const values = new Set<string>();
  for (const { cell } of entries) {
    if (!cell) values.add("Not published");
    else values.add("varies" in cell ? "Varies" : cell.accessibleText);
  }
  return {
    kind: "varies",
    description: `${variesLabel} by version: ${[...values].join("; ")}.`,
  };
}
