import type { AdvertisedModel } from "../../../../packages/protocol/schema";

/**
 * `kimi provider list --json` prints `{ providers, models }`. Only the model aliases and their display names are
 * read; the providers part, which can hold keys, is dropped here and never stored or sent.
 */
export function kimiModels(output: string, endpointId: string, now: number): AdvertisedModel[] {
  let models: unknown;
  try { models = (JSON.parse(output) as { models?: unknown }).models; } catch { return []; }
  if (!models || typeof models !== "object" || Array.isArray(models)) return [];
  return Object.entries(models as Record<string, unknown>)
    .filter(([alias]) => /^[a-zA-Z0-9][a-zA-Z0-9._:/-]{0,159}$/.test(alias))
    .slice(0, 240).map(([modelId, value], priority) => {
      const name = value && typeof value === "object" ? (value as { displayName?: unknown }).displayName : undefined;
      const label = typeof name === "string" && name.trim() ? name.trim().slice(0, 160) : modelId;
      // Print mode takes no effort flag, so none is offered.
      return { modelId, label, provider: "kimi" as const, endpointId, observedAt: now, source: "advertised" as const,
        priority, supportedEfforts: [] };
    });
}
