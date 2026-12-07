import type { SessionInfo } from "../../../../../../packages/protocol/schema";

/** Local observations passed from provider scanners to the computer's catalog. */
export const editedWorktrees = Symbol("editedWorktrees");

export function sessionEditedWorktrees(session: SessionInfo): readonly string[] {
  return (session as SessionInfo & { [editedWorktrees]?: readonly string[] })[editedWorktrees] ?? [];
}
