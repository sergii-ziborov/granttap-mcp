import type { SessionInfo } from '../../../../packages/protocol/schema';
import { workspaceArtifactChunk, type LocatedWorkspaceImage } from '../../../mcp/src/desktop/image';

const KEEP_MS = 60_000, MAX_PICTURES = 32;

/**
 * Where a picture being fetched was found. A picture leaves in 64 KB pieces, and each piece used to look for it
 * again through the transcript and the whole Mesh file. The file itself is opened and checked for every piece.
 */
export function createLocatedImages(now: () => number = Date.now) {
  const found = new Map<string, { located: LocatedWorkspaceImage; until: number }>();
  const key = (sessionId: string, imageId: string) => `${sessionId}\0${imageId}`;
  return {
    chunk(sessionId: string, imageId: string, offset: number) {
      const id = key(sessionId, imageId), known = found.get(id);
      if (!known) return undefined;
      const piece = known.until > now() ? workspaceArtifactChunk(known.located.workspace, known.located.image, offset) : undefined;
      if (!piece) found.delete(id);
      return piece;
    },
    remember(session: SessionInfo, imageId: string, located: LocatedWorkspaceImage) {
      const id = key(session.sessionId, imageId);
      found.delete(id);
      if (found.size >= MAX_PICTURES) found.delete(found.keys().next().value!);
      found.set(id, { located, until: now() + KEEP_MS });
    },
  };
}
