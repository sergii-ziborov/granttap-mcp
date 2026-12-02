/**
 * Phone → the computer a chat runs on: put the chat in another Mesh (GrantTap MCP 0.8.227+, heartbeat
 * `meshChatMove`). The chat's Task goes to `projectId` and stays there; its folder's repository keeps the Mesh it
 * has, so other chats there do not move. Naming the Mesh its folder belongs to takes the chat home. Only the
 * computer's own paired phones may ask.
 */
import { z } from "zod";
import { Identifier, MeshProvider } from "../endpoint";

export const MeshChatMove = z.object({
  type: z.literal("mesh.chat.move"),
  requestId: Identifier,
  endpointId: z.string().min(1).max(160),
  agent: MeshProvider,
  sessionId: Identifier,
  projectId: Identifier,
  createdAt: z.number().finite(),
}).strict();
export type MeshChatMove = z.infer<typeof MeshChatMove>;

/**
 * Computer → the asking phone. `unknown-mesh`: this computer holds no such Mesh. `unknown-chat`: no chat with that
 * id runs here. `unavailable`: the choice could not be saved. Readers show a code they do not know as a refusal.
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
