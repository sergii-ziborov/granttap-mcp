/**
 * Putting a chat in the Mesh the person chooses on the phone (`mesh.chat.move`). The choice is kept here and the
 * catalog honours it on every reading: the chat's Task is in that Mesh, and the chat's folder binds nothing there,
 * so the repository and its other chats stay where they were. A move may name a repository in the chat's folder
 * with no Mesh yet (`mesh.chat.folders`); its Mesh is made first (`folders.ts`). See `../catalog/README.md`.
 */
import type { RelayClient } from "../../../../../packages/core/relay-client";
import type { MeshChatFolders, MeshChatFoldersResult, MeshChatMove, MeshChatMoveResult, SessionInfo }
  from "../../../../../packages/protocol/schema";
import { loadConfig, machineConfigPath } from "../../config";
import { scanSessionHistory, scanSessions } from "../../sessions";
import { observedComputerId } from "../identity/computer";
import { localMeshStore } from "../local-remote/local";
import type { MeshStore } from "../store";
import { foldersWithoutMesh, meshForFolder, ownCheckout, readablePath } from "./folders";
import { pinChatMesh } from "./pins";
export { chatMeshPin, pinChatMesh } from "./pins";
export { checkoutsIn, foldersWithoutMesh, meshForFolder, MAX_CHAT_FOLDERS, ownCheckout, readablePath } from "./folders";

type Chat = Pick<SessionInfo, "agent" | "sessionId" | "cwd" | "worktree">;
type Moving = Pick<MeshChatMove, "agent" | "sessionId" | "projectId" | "folder">;
const everyChat = (): Chat[] => [...scanSessions().sessions, ...scanSessionHistory()];

/** Saves the choice: the Mesh the chat is in now, or why not. */
export function moveChat(request: Moving, store: MeshStore = localMeshStore(), chats: () => Chat[] = everyChat,
  now = Date.now(), computerId: () => string = observedComputerId): { projectId?: string; reason?: string } {
  const chat = chats().find((item) => item.agent === request.agent && item.sessionId === request.sessionId);
  if (request.folder === undefined && (!request.projectId || !store.project(request.projectId))) return { reason: "unknown-mesh" };
  if (!chat) return { reason: "unknown-chat" };
  let projectId = request.projectId;
  if (request.folder !== undefined) {
    try {
      projectId = chat.cwd ? meshForFolder(chat.cwd, request.folder, store, computerId(), now, undefined,
        ownCheckout(chat)?.path) : undefined;
    } catch {
      return { reason: "unavailable" };
    }
    if (!projectId) return { reason: "unknown-folder" };
  }
  try {
    pinChatMesh(request.agent, request.sessionId, projectId!, now);
  } catch {
    return { reason: "unavailable" };
  }
  process.stderr.write(`[mesh] ${request.agent} chat ${request.sessionId.slice(0, 8)} put in Mesh ${projectId!.slice(0, 16)} from the phone\n`);
  return { projectId };
}

/** Whether `peerPublicKey` is one of this computer's own paired phones, in this room; a member's device is not. */
function ownPhone(client: RelayClient, peerPublicKey: string | undefined): peerPublicKey is string {
  if (!peerPublicKey) return false;
  const machine = loadConfig(machineConfigPath());
  return machine.role === "machine" && machine.room === client.room
    && (machine.peerPublicKey === peerPublicKey || machine.extraPeerPublicKeys?.includes(peerPublicKey) === true);
}

/** `mesh.chat.move` from one of this computer's own paired phones. */
export async function handleMeshChatMove(client: RelayClient, request: MeshChatMove, peerPublicKey: string | undefined,
  publish: () => Promise<void>): Promise<boolean> {
  try {
    if (!ownPhone(client, peerPublicKey)) return false;
    const endpointId = observedComputerId();
    if (request.endpointId !== endpointId) return false;
    const { projectId, reason } = moveChat(request);
    const result: MeshChatMoveResult = { type: "mesh.chat.move.result", requestId: request.requestId, endpointId,
      sessionId: request.sessionId, projectId: projectId ?? request.projectId ?? request.sessionId, ok: reason === undefined,
      ...(reason ? { reason } : {}), checkedAt: Date.now() };
    await client.sendToPeer(result, peerPublicKey);
    if (!reason) void publish().catch(() => {});
    return true;
  } catch {
    return false;
  }
}

/** `mesh.chat.folders` from one of this computer's own paired phones: the repositories a move can make a Mesh for. */
export async function handleMeshChatFolders(client: RelayClient, request: MeshChatFolders,
  peerPublicKey: string | undefined, chats: () => Chat[] = everyChat): Promise<boolean> {
  try {
    if (!ownPhone(client, peerPublicKey)) return false;
    const endpointId = observedComputerId();
    if (request.endpointId !== endpointId) return false;
    const chat = chats().find((item) => item.agent === request.agent && item.sessionId === request.sessionId);
    const cwd = chat?.cwd;
    const folders = cwd ? await foldersWithoutMesh(cwd, localMeshStore(), endpointId, undefined, ownCheckout(chat!)) : [];
    const result: MeshChatFoldersResult = { type: "mesh.chat.folders.result", requestId: request.requestId, endpointId,
      sessionId: request.sessionId, folder: cwd ? readablePath(cwd) : "", folders, checkedAt: Date.now() };
    await client.sendToPeer(result, peerPublicKey);
    return true;
  } catch {
    return false;
  }
}
