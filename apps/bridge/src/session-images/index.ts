import type { SessionImageQuery, SessionInfo, SessionActivity } from '../../../../packages/protocol/schema';
import { SessionImageChunk } from '../../../../packages/protocol/schema';
import type { RelayClient } from '../../../../packages/core/relay-client';
import { sendSessionPayload } from '../host/session-keys';
import { readTranscriptHistory } from '../transcript-history';
import { publishedSession } from '../session-catalog';
import { cachedSessionActivity } from '../monitor/support/session-activity';
import { findSessionCooperatively } from '../sessions';
import { locateWorkspaceImage, sessionImageChunk, transcriptImages } from '../../../mcp/src/desktop/image';
import { helperRunPictureChunk, isHelperRunImageId } from '../helper-runs/pictures/store';
import { withChatPictures } from '../helper-runs/pictures/chats';
import { createLocatedImages } from './located';

const locatedImages = createLocatedImages();

/** Pictures a message links to in its workspace, and those the computer kept from the chat's own answers. */
export function activityWithImages(activity: SessionActivity, session?: SessionInfo, storePath?: string): SessionActivity {
  return withChatPictures({ ...activity, entries: transcriptImages(activity, session, storePath) }, session);
}

/** Exact advertised row only. No request-supplied filesystem path is accepted. */
export function readSessionImage(query: SessionImageQuery, session: SessionInfo,
  activity: SessionActivity) {
  if (session.sessionId !== query.sessionId || activity.sessionId !== query.sessionId) return undefined;
  return sessionImageChunk(session, activity, query.imageId, query.offset, query.historyCursor);
}

export async function publishSessionImage(client: RelayClient, query: SessionImageQuery,
  peerPublicKey?: string): Promise<boolean> {
  const chunk = isHelperRunImageId(query.imageId)
    // A picture kept from a helper run, offered only to the chat that started the run.
    ? helperRunPictureChunk(query.sessionId, query.imageId, query.offset)
    : await transcriptImageChunk(client, query);
  await sendSessionPayload(client, SessionImageChunk.parse({ type: 'session.image.chunk', sessionId: query.sessionId,
    requestId: query.requestId, imageId: query.imageId, offset: query.offset,
    ...(chunk ? { mimeType: chunk.mime_type, totalBytes: chunk.total_bytes,
      dataBase64: chunk.data_base64 } : { unavailable: true }) }), query.sessionId,
    'phone', { ttlMs: 20_000, reliable: false, peerPublicKey });
  return chunk !== undefined;
}

async function transcriptImageChunk(client: RelayClient, query: SessionImageQuery) {
  const known = locatedImages.chunk(query.sessionId, query.imageId, query.offset);
  if (known) return known;
  const session = publishedSession(client, query.sessionId)
    ?? await findSessionCooperatively(query.sessionId);
  const activity = session ? readTranscriptHistory(session, query.historyCursor)
    ?? cachedSessionActivity(session) : undefined;
  if (!session || !activity) return undefined;
  const located = query.imageId.includes(':image:')
    ? locateWorkspaceImage(session, activity, { imageId: query.imageId, cursor: query.historyCursor }) : undefined;
  if (located) locatedImages.remember(session, query.imageId, located);
  return (located && locatedImages.chunk(query.sessionId, query.imageId, query.offset))
    ?? readSessionImage(query, session, activity);
}
