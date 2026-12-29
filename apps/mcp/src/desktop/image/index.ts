import {
  artifactImages, artifactImageChunk, canOfferWorkspaceImage, isOutsideWorkspace, workspaceArtifactChunk,
  type ArtifactImage,
} from "./artifacts";
export { workspaceArtifactChunk } from "./artifacts";
import { desktopTaskActivity } from "../task-activity";
import type { ActivityEntry, SessionInfo, SessionActivity } from '../../../../../packages/protocol/schema';
import { nativeTranscriptImage, nativeTranscriptEntry } from '../../../../bridge/src/transcript-history';
import { readStoreState } from '../../../../bridge/src/mesh/store/state';
import { configDir } from '../../../../bridge/src/config';
import { helperRunPictureChunk, isHelperRunImageId } from '../../../../bridge/src/helper-runs/pictures/store';
import { join } from 'node:path';

/** Advertise the artifacts an authenticated chunk request can actually read. */
export function transcriptImages(activity: SessionActivity, session?: SessionInfo, storePath?: string): ActivityEntry[] {
  let workspace: string | null | undefined;
  return activity.entries.map(entry => {
    const links = artifactImages(entry);
    if (links.length === 0) return entry;
    if (workspace === undefined) {
      workspace = session?.sessionId === activity.sessionId && session.agent === activity.agent
        ? sessionArtifactWorkspace(session, storePath) ?? null : null;
    }
    const linkedIds = new Set(links.map(image => image.id));
    const originals = entry.images ?? [];
    const native = originals.filter(image => !linkedIds.has(image.id));
    const authorizedWorkspace = workspace;
    const offered = authorizedWorkspace
      ? links.filter(image => canOfferWorkspaceImage(authorizedWorkspace, image)) : [];
    // Clear stale tiles for links outside the workspace and retain previously downloaded workspace images.
    const allOutside = authorizedWorkspace && offered.length === 0
      && links.every(image => isOutsideWorkspace(authorizedWorkspace, image));
    if (!allOutside && offered.length === 0 && native.length === originals.length) return entry;
    return { ...entry, images: [...native, ...offered.map(({ id, name, markdown }) => ({ id, name, markdown }))]
      .slice(0, 32) };
  });
}

function sessionArtifact(session: SessionInfo, activity: { entries: Array<Parameters<typeof artifactImages>[0]> },
  imageId: string, cursor?: string) {
  const current = activity.entries.flatMap(artifactImages).find(image => image.id === imageId);
  if (current) return current;
  const entryId = imageId.match(/^(.*):image:[a-f0-9]{24}$/)?.[1];
  const saved = entryId ? nativeTranscriptEntry(session, entryId, cursor) : undefined;
  return saved ? artifactImages(saved).find(image => image.id === imageId) : undefined;
}

export function sessionImageChunk(session: SessionInfo, activity: SessionActivity,
  imageId: string, offset: number, cursor?: string, storePath?: string) {
  if (activity.sessionId !== session.sessionId) return undefined;
  const native = activity.entries.some(entry => entry.id === imageId && entry.kind === 'user'
    && entry.attachments?.includes('Image'));
  if (!imageId.includes(':image:') && (native || imageId.startsWith(`${session.sessionId}:`))) {
    const picture = nativeTranscriptImage(session, imageId, offset, cursor);
    if (picture) return picture;
  }
  const located = locateWorkspaceImage(session, activity, { imageId, cursor, storePath });
  return located ? workspaceArtifactChunk(located.workspace, located.image, offset) : undefined;
}

export type LocatedWorkspaceImage = { workspace: string; image: ArtifactImage };

/** The picture this chat's own answer links to, and the one workspace it may be read from. */
export function locateWorkspaceImage(session: SessionInfo, activity: SessionActivity,
  wanted: { imageId: string; cursor?: string; storePath?: string }): LocatedWorkspaceImage | undefined {
  if (activity.sessionId !== session.sessionId) return undefined;
  const image = sessionArtifact(session, activity, wanted.imageId, wanted.cursor);
  const workspace = image ? sessionArtifactWorkspace(session, wanted.storePath) : undefined;
  return image && workspace ? { workspace, image } : undefined;
}

function sessionArtifactWorkspace(session: SessionInfo, storePath?: string): string | undefined {
  const loaded = readStoreState(storePath ?? join(configDir(), 'project-mesh.json'));
  if (loaded.status !== 'ok') return undefined;
  const links = loaded.state.executions.filter(link => link.sessionId === session.sessionId
    && link.provider === session.agent);
  const taskIds = new Set(links.map(link => link.taskId));
  if (taskIds.size !== 1) return undefined;
  const tasks = loaded.state.tasks.filter(task => taskIds.has(task.taskId));
  if (tasks.length !== 1) return undefined;
  return links.find(link => link.taskId === tasks[0]!.taskId)?.workspace;
}

/** Only an image row in the exact Task's linked native conversation is readable. */
export function desktopTaskImage(input: unknown, storePath?: string,
  cachedActivity?: ReturnType<typeof desktopTaskActivity>) {
  if (input === null || typeof input !== "object" || Array.isArray(input)) return undefined;
  const query = input as Record<string, unknown>;
  const imageId = query.image_id;
  const offset = typeof query.offset === "string" ? Number(query.offset) : query.offset;
  if (typeof imageId !== "string" || imageId.length > 512
    || typeof offset !== "number" || !Number.isSafeInteger(offset)
    || offset < 0) return undefined;
  const activity = cachedActivity ?? desktopTaskActivity(query, storePath);
  if (!activity?.session_id || !activity.agent
    || activity.project_id !== query.project_id || activity.task_id !== query.task_id) return undefined;
  const session: SessionInfo = { sessionId: activity.session_id, agent: activity.agent,
    state: "idle", startedAt: 0, lastActivityAt: 0, tokensSession: 0, tokensLastTurn: 0 };
  if (isHelperRunImageId(imageId)) {
    // A picture kept from a helper run this Task's chat started.
    const chunk = helperRunPictureChunk(activity.session_id, imageId, offset);
    return chunk ? { operation: "desktop.task_image", image_id: imageId, ...chunk } : undefined;
  }
  const cursor = query.history_cursor;
  if (cursor !== undefined && (typeof cursor !== "string" || cursor.length > 512)) return undefined;
  const artifact = sessionArtifact(session, activity, imageId, cursor as string | undefined);
  if (artifact) {
    const chunk = artifactImageChunk({ projectId: activity.project_id, taskId: activity.task_id,
      sessionId: activity.session_id, provider: activity.agent, image: artifact, offset, storePath });
    return chunk ? { operation: "desktop.task_image", image_id: imageId, ...chunk } : undefined;
  }
  if (!["codex", "claude"].includes(activity.agent)
    || !activity.entries.some((entry) => entry.id === imageId
      && entry.kind === "user" && entry.attachments?.includes("Image"))) return undefined;
  const chunk = nativeTranscriptImage(session, imageId, offset, cursor as string | undefined);
  return chunk ? { operation: "desktop.task_image", image_id: imageId, ...chunk } : undefined;
}
