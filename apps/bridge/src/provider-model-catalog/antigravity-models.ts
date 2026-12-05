import type { AdvertisedModel } from "../../../../packages/protocol/schema";

const effortLevels = ["low", "medium", "high", "xhigh", "max"] as const;
type EffortLevel = typeof effortLevels[number];

/** The CLI lists a slug per effort. Its base slug accepts a separate --effort flag. */
export function antigravityModels(output: string, endpointId: string, now: number): AdvertisedModel[] {
  const models = new Map<string, { label: string; efforts: Set<EffortLevel> }>();
  for (const line of output.split("\n")) {
    const row = /^([a-z0-9][a-z0-9.-]{0,119})\t([^\t]+)$/.exec(line.trim());
    if (!row?.[1] || !row[2]) continue;
    const [, id, name] = row;
    const effort = effortLevels.find(level => id.endsWith(`-${level}`)
      && name.toLowerCase().endsWith(` (${level})`));
    const modelId = effort ? id.slice(0, -effort.length - 1) : id;
    const label = effort ? name.slice(0, -effort.length - 3) : name;
    const model = models.get(modelId) ?? { label: label.slice(0, 160), efforts: new Set<EffortLevel>() };
    if (effort) model.efforts.add(effort);
    models.set(modelId, model);
  }
  return [...models].slice(0, 240).map(([modelId, model], priority) => ({
    modelId, label: model.label, provider: "antigravity", endpointId, observedAt: now,
    source: "advertised", priority, supportedEfforts: effortLevels.filter(level => model.efforts.has(level)),
  }));
}
