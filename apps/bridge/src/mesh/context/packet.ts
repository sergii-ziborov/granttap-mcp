import { cortexContextForView } from "../../cortex/integration";
import { compileProjectContext } from "../../engine/runtime/engine-projects";
import { DEFAULT_CORTEX_MAX_TOKENS } from "../../cortex/config";
import { loadRuntimeConfig } from "../../config/runtime";
import type { ScopedMeshView } from "../snapshot/scoped-view";
import type { CompactProjectContext } from "./project";
import { compactEvidence, worthCompiling } from "./selection";

export type MeshContextPacket = {
  schema: "granttap.mesh-context.v2";
  taskId: string;
  state: "disabled" | "unavailable" | "succeeded" | "degraded";
  compiler: "cortex-context";
  version?: string;
  revision?: string;
  packetId?: string;
  snapshotId?: string;
  content?: string;
  included?: string[];
  omitted?: string[];
  rawEstimatedTokens?: number;
  selectedEstimatedTokens?: number;
  omittedEstimatedTokens?: number;
  deduplicatedLines?: number;
  requiresUpstream?: boolean;
};

/** Compile the permitted Task evidence through the linked Cortex library. */
export async function compileMeshContext(view: ScopedMeshView): Promise<MeshContextPacket> {
  const taskId = view.task?.taskId ?? view.execution.taskId;
  const enabled = loadRuntimeConfig().cortexByProject[view.project.projectId]?.enabled === true;
  if (!enabled) return {
    schema: "granttap.mesh-context.v2", taskId, state: "disabled", compiler: "cortex-context",
  };
  return packetFrom(taskId, await cortexContextForView(view));
}

/**
 * The same library for a compact answer: only the texts it shows, and only when enough of them repeat. It reads no
 * repository, so it costs the computer next to nothing, and works unless Cortex was switched off for the Project.
 */
export async function compileCompactContext(view: ScopedMeshView, base: CompactProjectContext,
  compile: typeof compileProjectContext = compileProjectContext): Promise<MeshContextPacket> {
  const taskId = view.task?.taskId ?? view.execution.taskId;
  const config = loadRuntimeConfig().cortexByProject[view.project.projectId];
  const evidence = config?.enabled === false ? [] : compactEvidence(base);
  if (!worthCompiling(evidence)) return {
    schema: "granttap.mesh-context.v2", taskId, state: "disabled", compiler: "cortex-context",
  };
  return packetFrom(taskId, await compile({ projectId: view.project.projectId, taskId,
    maxTokens: config?.maxTokens ?? DEFAULT_CORTEX_MAX_TOKENS, evidence }));
}

function packetFrom(taskId: string, compilation: Awaited<ReturnType<typeof compileProjectContext>>): MeshContextPacket {
  if (!compilation) return {
    schema: "granttap.mesh-context.v2", taskId, state: "unavailable", compiler: "cortex-context",
  };
  const packet = compilation.packet;
  return {
    schema: "granttap.mesh-context.v2",
    taskId,
    state: packet.requires_upstream ? "degraded" : "succeeded",
    compiler: "cortex-context",
    version: compilation.cortex_version,
    revision: compilation.cortex_revision,
    packetId: packet.packet_id ?? undefined,
    snapshotId: packet.snapshot_id ?? undefined,
    content: packet.content,
    included: packet.included_ids,
    omitted: packet.omitted_ids,
    rawEstimatedTokens: packet.raw_estimated_tokens,
    selectedEstimatedTokens: packet.selected_estimated_tokens,
    omittedEstimatedTokens: packet.omitted_estimated_tokens,
    deduplicatedLines: packet.deduplicated_lines,
    requiresUpstream: packet.requires_upstream,
  };
}
