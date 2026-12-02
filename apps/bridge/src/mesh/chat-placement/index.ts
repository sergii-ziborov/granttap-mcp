/**
 * Putting a chat in the Mesh the person chooses on the phone (`mesh.chat.move`). The choice is kept here and the
 * catalog honours it on every reading: the chat's Task is in that Mesh, and the chat's folder binds nothing there,
 * so the repository and its other chats stay where they were. See `../catalog/README.md`.
 */
import type { RelayClient } from "../../../../../packages/core/relay-client";
import type { MeshChatMove, MeshChatMoveResult, SessionInfo } from "../../../../../packages/protocol/schema";
import { loadConfig, machineConfigPath } from "../../config";
import { scanSessionHistory, scanSessions } from "../../sessions";
import { observedComputerId } from "../identity/computer";
import { localMeshStore } from "../local-remote/local";
import { pinChatMesh } from "./pins";
export { chatMeshPin, pinChatMesh } from "./pins";

type Holder = { project(projectId: string): unknown };

/** Saves the choice; a refusal comes back as its reason. */
export function moveChat(request: Pick<MeshChatMove, "agent" | "sessionId" | "projectId">, store: Holder = localMeshStore(),
  chats: () => Pick<SessionInfo, "agent" | "sessionId">[] = () => [...scanSessions().sessions, ...scanSessionHistory()],
  now = Date.now()): string | undefined {
  if (!store.project(request.projectId)) return "unknown-mesh";
  if (!chats().some((chat) => chat.agent === request.agent && chat.sessionId === request.sessionId)) return "unknown-chat";
  try {
    pinChatMesh(request.agent, request.sessionId, request.projectId, now);
  } catch {
    return "unavailable";
  }
  process.stderr.write(`[mesh] ${request.agent} chat ${request.sessionId.slice(0, 8)} put in Mesh ${request.projectId.slice(0, 16)} from the phone\n`);
  return undefined;
}

/** `mesh.chat.move` from one of this computer's own paired phones; a Mesh member's device is not asked. */
export async function handleMeshChatMove(client: RelayClient, request: MeshChatMove, peerPublicKey: string | undefined,
  publish: () => Promise<void>): Promise<boolean> {
  if (!peerPublicKey) return false;
  try {
    const machine = loadConfig(machineConfigPath());
    if (machine.role !== "machine" || machine.room !== client.room
      || (machine.peerPublicKey !== peerPublicKey && !machine.extraPeerPublicKeys?.includes(peerPublicKey))) return false;
    const endpointId = observedComputerId();
    if (request.endpointId !== endpointId) return false;
    const reason = moveChat(request);
    const result: MeshChatMoveResult = { type: "mesh.chat.move.result", requestId: request.requestId, endpointId,
      sessionId: request.sessionId, projectId: request.projectId, ok: reason === undefined,
      ...(reason ? { reason } : {}), checkedAt: Date.now() };
    await client.sendToPeer(result, peerPublicKey);
    if (!reason) void publish().catch(() => {});
    return true;
  } catch {
    return false;
  }
}
