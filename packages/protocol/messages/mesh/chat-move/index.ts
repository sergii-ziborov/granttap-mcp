/**
 * Phone → the computer a chat runs on: put the chat in another Mesh (GrantTap MCP 0.8.227+, heartbeat
 * `meshChatMove`). The chat's Task goes to `projectId` and stays there; its folder's repository keeps the Mesh it
 * has, so other chats there do not move. Naming the Mesh its folder belongs to takes the chat home. Only the
 * computer's own paired phones may ask.
 *
 * From 0.8.229 (heartbeat `meshChatFolders`) a move may name `folder` in place of `projectId`: a repository the
 * computer listed in the chat's folder with no Mesh yet (`mesh.chat.folders`). The computer makes that
 * repository's Mesh, binds the repository to it, and puts the chat there. A chat begun in `~/dev` that works on
 * `~/dev/pythilo` had no Pythilo Mesh to go to (2 December 2026).
 */
import { z } from "zod";
import { Identifier, MeshProvider } from "../endpoint";

const Folder = z.string().min(1).max(1_024).refine(value => !/[\x00-\x1f\x7f]/.test(value), "a folder is one path");

export const MeshChatMove = z.object({
  type: z.literal("mesh.chat.move"),
  requestId: Identifier,
  endpointId: z.string().min(1).max(160),
  agent: MeshProvider,
  sessionId: Identifier,
  projectId: Identifier.optional(),
  folder: Folder.optional(),
  createdAt: z.number().finite(),
}).strict().refine(value => (value.projectId === undefined) !== (value.folder === undefined),
  "a move names a Mesh or a folder, not both");
export type MeshChatMove = z.infer<typeof MeshChatMove>;

/**
 * Computer → the asking phone. `projectId` is the Mesh the chat is in now (the new one for a folder).
 * `unknown-mesh`: this computer holds no such Mesh. `unknown-chat`: no chat with that id runs here.
 * `unknown-folder`: the folder is no repository in the chat's folder any more. `unavailable`: the choice could not
 * be saved. Readers show a code they do not know as a refusal. A refused folder move echoes the chat's id as
 * `projectId`, since no Mesh was made.
 */
export const MeshChatMoveResult = z.object({
  type: z.literal("mesh.chat.move.result"),
  requestId: Identifier,
  endpointId: z.string().min(1).max(160),
  sessionId: Identifier,
  projectId: Identifier,
  ok: z.boolean(),
  reason: z.string().regex(/^[a-z][a-z_-]{0,39}$/).optional(),
  checkedAt: z.number().finite(),
}).strict().refine(value => value.ok === (value.reason === undefined), "a refusal names its reason");
export type MeshChatMoveResult = z.infer<typeof MeshChatMoveResult>;

/** Phone → the chat's computer: the repositories in the chat's folder that have no Mesh on it yet. */
export const MeshChatFolders = z.object({
  type: z.literal("mesh.chat.folders"),
  requestId: Identifier,
  endpointId: z.string().min(1).max(160),
  agent: MeshProvider,
  sessionId: Identifier,
  createdAt: z.number().finite(),
}).strict();
export type MeshChatFolders = z.infer<typeof MeshChatFolders>;

/**
 * Computer → the asking phone: the chat's folder as people read it (`~/dev`), and each repository directly in it
 * with no Mesh, by path and folder name, at most 200. A chat whose folder holds none gets an empty list.
 */
export const MeshChatFoldersResult = z.object({
  type: z.literal("mesh.chat.folders.result"),
  requestId: Identifier,
  endpointId: z.string().min(1).max(160),
  sessionId: Identifier,
  folder: z.string().max(1_024),
  folders: z.array(z.object({ path: Folder, name: z.string().min(1).max(255) }).strict()).max(200),
  checkedAt: z.number().finite(),
}).strict();
export type MeshChatFoldersResult = z.infer<typeof MeshChatFoldersResult>;
