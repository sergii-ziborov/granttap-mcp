import { createHash } from "node:crypto";
import { lstat, mkdir, mkdtemp, rm, writeFile } from "node:fs/promises";
import { lstatSync, readdirSync, rmSync } from 'node:fs';
import { tmpdir } from "node:os";
import { basename, join, resolve } from "node:path";
import { MAX_USER_ATTACHMENTS, type UserAttachment } from "../../../../../packages/protocol/schema";
import type { ReplyResult } from "./types";
import { configDir } from '../../config';
import { retryPrelaunch } from '../prelaunch';

export type StagedAttachments = { directory: string; names: string[] };
export type PreparedAttachments = { prompt: string; claudePrompt: string; images: string[]; staged?: StagedAttachments };

function attachmentWorkspace(configRoot: string): string {
  const owner = createHash('sha256').update(resolve(configRoot)).digest('hex').slice(0, 24);
  return resolve(tmpdir(), `granttap-message-attachments-${owner}`);
}

/** Where a phone message's attachments are staged for this GrantTap config; a pod sees it read-only. */
export function attachmentRoot(): string {
  return attachmentWorkspace(configDir());
}

export async function withAttachments(
  attachments: UserAttachment[],
  text: string,
  run: (prepared: PreparedAttachments) => Promise<ReplyResult>,
  timeoutMs = 240_000,
): Promise<ReplyResult> {
  if (attachments.length === 0) return run({ prompt: text, claudePrompt: text, images: [] });
  const root = attachmentWorkspace(configDir());
  let stage: Awaited<ReturnType<typeof stageAttachments>>;
  try { stage = await retryPrelaunch(() => stageAttachments(root, attachments), timeoutMs); }
  catch (error) { return { ok: false, error: `Could not prepare attachment: ${(error as Error).message}` }; }
  const { directory, files } = stage;
  let retained = false;
  try {
    const documents = files.filter((file) => !file.image);
    const documentNote = documents.length === 0 ? "" : `\n\nAttached files available locally:\n${documents.map(fileLine).join("\n")}`;
    const claudeNote = `\n\nAttached files available locally (inspect them as part of this request):\n${files.map(fileLine).join("\n")}`;
    const result = await run({
      prompt: `${text || "Please inspect the attached content."}${documentNote}`,
      claudePrompt: `${text || "Please inspect the attached content."}${claudeNote}`,
      images: files.filter((file) => file.image).map((file) => file.path),
      staged: { directory, names: files.map((file) => file.name) },
    });
    retained = result.delivery === 'native' && files.length > 0;
    return result;
  } catch (error) {
    return { ok: false, error: `Could not prepare attachment: ${(error as Error).message}` };
  } finally {
    if (!retained) await rm(directory, { recursive: true, force: true }).catch(() => {});
  }
}

async function stageAttachments(root: string, attachments: UserAttachment[]) {
  try { await mkdir(root, { mode: 0o700 }); }
  catch (error) { if ((error as NodeJS.ErrnoException).code !== 'EEXIST') throw error; }
  if (!isPrivateDirectory(await lstat(root))) throw new Error('The temporary attachment folder is not private.');
  const directory = await mkdtemp(join(root, "granttap-attachments-"));
  try { return { directory, files: await writeAttachments(directory, attachments) }; }
  catch (error) {
    await rm(directory, { recursive: true, force: true }).catch(() => {});
    throw error;
  }
}

/** Native admission queues a turn before it reads local files. Retain images and documents for one day. */
export function prunePreparedAttachments(now = Date.now()): number {
  const configRoot = configDir();
  const root = attachmentWorkspace(configRoot);
  const stat = lstatSync(root, { throwIfNoEntry: false });
  return (stat && isPrivateDirectory(stat) ? pruneAttachmentDirectory(root, now) : 0)
    + pruneAttachmentDirectory(join(configRoot, 'workspaces', 'message-attachments'), now)
    + pruneAttachmentDirectory(join(configRoot, 'message-attachments'), now);
}

function isPrivateDirectory(stat: { isDirectory(): boolean; uid: number; mode: number }): boolean {
  const uid = process.getuid?.();
  return stat.isDirectory() && (uid === undefined || (stat.uid === uid && (stat.mode & 0o077) === 0));
}

function pruneAttachmentDirectory(root: string, now: number): number {
  if (!lstatSync(root, { throwIfNoEntry: false })?.isDirectory()) return 0;
  let count = 0;
  for (const entry of readdirSync(root, { withFileTypes: true })) {
    if (!entry.isDirectory() || !/^granttap-attachments-[a-zA-Z0-9]+$/.test(entry.name)) continue;
    try {
      const path = join(root, entry.name);
      const stat = lstatSync(path);
      const uid = process.getuid?.();
      if (!stat.isDirectory() || (uid !== undefined && stat.uid !== uid) || stat.mtimeMs > now - 86_400_000) continue;
      rmSync(path, { recursive: true, force: true });
      count++;
    } catch { /* A concurrent delivery may already have removed its own stage. */ }
  }
  return count;
}

type StagedFile = { path: string; image: boolean; name: string };

async function writeAttachments(directory: string, attachments: UserAttachment[]): Promise<StagedFile[]> {
  const files: StagedFile[] = [];
  for (const [index, attachment] of attachments.slice(0, MAX_USER_ATTACHMENTS).entries()) {
    const name = basename(attachment.name).replace(/[^\p{L}\p{N}._ -]/gu, "_") || `attachment-${index + 1}`;
    const bytes = Buffer.from(attachment.data, "base64");
    if (bytes.length > 6_000_000) throw new Error(`${name} is larger than 6 MB.`);
    const path = join(directory, `${index + 1}-${name}`);
    await writeFile(path, bytes, { mode: 0o600 });
    files.push({ path, image: attachment.mimeType.startsWith("image/"), name });
  }
  return files;
}

function fileLine(file: StagedFile): string {
  return `- ${file.name}: ${file.path}`;
}
