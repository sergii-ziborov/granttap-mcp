import type { MeshSnapshot } from '../../../../../packages/protocol/schema';
import { enrichMeshSnapshot } from '../../mesh/runtime/snapshot/enriched';
/**
 * Publish ready Projects independently so one slow binding cannot hold other reports. A Project that could not
 * be enriched is given to `plain`, and retried on the next publication tick.
 */
export async function publishEnrichedMeshes(snapshots: MeshSnapshot[], send: (snapshot: MeshSnapshot) => Promise<void>,
    enrich: typeof enrichMeshSnapshot = enrichMeshSnapshot, plain?: (snapshot: MeshSnapshot) => Promise<void>): Promise<void> {
    await Promise.all(snapshots.map(async (snapshot) => {
        let enriched: MeshSnapshot;
        try { enriched = await enrich(snapshot); }
        catch { await plain?.(snapshot).catch(() => {}); return; }
        await send(enriched).catch(() => {});
    }));
}
