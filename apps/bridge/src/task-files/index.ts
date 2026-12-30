import { isUtf8 } from 'node:buffer';
import { closeSync, lstatSync, openSync, readSync, readdirSync, realpathSync, statSync } from 'node:fs';
import { isAbsolute, relative, resolve, sep } from 'node:path';
import { archiveEntries, archiveEntryBytes } from './archive';
import type { SessionInfo } from '../../../../packages/protocol/schema';
export type TaskWorkspaceQuery = {
    /** `data` returns the bytes of any file, for a picture, a document or a copy to keep. */
    mode: 'directory' | 'file' | 'data';
    path: string;
    offset?: number;
};
export type TaskWorkspaceEntry = {
    path: string;
    name: string;
    kind: 'directory' | 'file';
    size?: number;
};
export type TaskWorkspaceRead = {
    path: string;
    entries?: TaskWorkspaceEntry[];
    text?: string;
    dataBase64?: string;
    totalBytes?: number;
    truncated: boolean;
    nextOffset?: number;
};
const PAGE = 200, PIECE = 128 * 1024;
export const MAX_TASK_FILE_BYTES = 100 * 1024 * 1024;
const protectedPath = (path: string) => path.split('/').some(part => /^\.env(?:\.|$)/i.test(part)
    || ['.git', '.ssh', '.aws', '.private_keys', '.codex', '.claude', '.cursor', '.granttap', '.nodvox'].includes(part)
    || /\.(?:p8|pem|key)$/i.test(part));
function admittedPath(root: string, path: string): string | undefined {
    if (path.includes('\0') || path.includes('\\') || isAbsolute(path) || /^[A-Za-z]:/.test(path)
        || path.split('/').includes('..') || protectedPath(path))
        return undefined;
    try {
        const target = realpathSync(resolve(root, path));
        const within = relative(root, target);
        return within === '..' || within.startsWith('..' + sep) || isAbsolute(within)
            || protectedPath(within.split(sep).join('/')) ? undefined : target;
    }
    catch {
        return undefined;
    }
}
/** Only the exact known native execution's workspace is readable. */
export function readTaskWorkspace(session: SessionInfo, query: TaskWorkspaceQuery): TaskWorkspaceRead | undefined {
    const path = session.worktree ?? session.cwd;
    if (!path || !['directory', 'file', 'data'].includes(query.mode))
        return undefined;
    try {
        const root = realpathSync(path);
        if (!statSync(root).isDirectory())
            return undefined;
        const offset = query.offset ?? 0;
        if (!Number.isSafeInteger(offset) || offset < 0)
            return undefined;
        const archive = insideArchive(root, query);
        if (archive)
            return archive.within === undefined ? undefined : readArchive(archive.target, archive.within, query, offset);
        const target = admittedPath(root, query.path);
        if (!target)
            return undefined;
        if (query.mode !== 'directory')
            return file(target, query, offset);
        if (!statSync(target).isDirectory())
            return undefined;
        const entries = readdirSync(target).flatMap(name => {
            const path = query.path ? query.path + '/' + name : name;
            const full = admittedPath(root, path);
            if (!full)
                return [];
            const info = statSync(full);
            if (!info.isDirectory() && !info.isFile())
                return [];
            return [{ path, name, kind: info.isDirectory() ? 'directory' as const : 'file' as const,
                    ...(info.isFile() ? { size: info.size } : {}) }];
        });
        return page(query.path, entries, offset);
    }
    catch {
        return undefined;
    }
}
function page(path: string, entries: TaskWorkspaceEntry[], offset: number): TaskWorkspaceRead {
    entries.sort((a, b) => a.kind === b.kind ? a.name.localeCompare(b.name) : a.kind === 'directory' ? -1 : 1);
    const next = offset + PAGE, truncated = next < entries.length;
    return { path, entries: entries.slice(offset, next), truncated, ...(truncated ? { nextOffset: next } : {}) };
}
/** A ZIP archive opens like a folder: the phone sees its list and takes only the file it needs. */
function insideArchive(root: string, query: TaskWorkspaceQuery): { target: string; within?: string } | undefined {
    const parts = query.path.split('/');
    for (let index = 0; index < parts.length; index++) {
        if (!/\.zip$/i.test(parts[index]!) || index === parts.length - 1 && query.mode !== 'directory')
            continue;
        const target = admittedPath(root, parts.slice(0, index + 1).join('/'));
        if (!target || !statSync(target).isFile())
            continue;
        const within = parts.slice(index + 1).join('/');
        return { target, ...(within.split('/').includes('..') || protectedPath(within) ? {} : { within }) };
    }
    return undefined;
}
function readArchive(target: string, within: string, query: TaskWorkspaceQuery, offset: number): TaskWorkspaceRead | undefined {
    if (query.mode !== 'directory') {
        const bytes = archiveEntryBytes(target, within);
        return bytes && offset <= bytes.length
            ? piece(query, bytes.subarray(offset, offset + PIECE), offset, bytes.length) : undefined;
    }
    const files = archiveEntries(target), prefix = within ? within + '/' : '';
    if (!files || within && !files.some(entry => entry.path.startsWith(prefix)))
        return undefined;
    const found = new Map<string, TaskWorkspaceEntry>();
    for (const entry of files) {
        const rest = entry.path.startsWith(prefix) ? entry.path.slice(prefix.length) : '';
        const [name, ...deeper] = rest.split('/');
        if (!name || protectedPath(prefix + name) || found.has(name))
            continue;
        found.set(name, { path: query.path + '/' + name, name,
            ...(deeper.length ? { kind: 'directory' } : { kind: 'file', size: entry.size }) });
    }
    return page(query.path, [...found.values()], offset);
}
function file(target: string, query: TaskWorkspaceQuery, offset: number): TaskWorkspaceRead | undefined {
    const info = lstatSync(target);
    if (!info.isFile() || offset > info.size || query.mode === 'data' && info.size > MAX_TASK_FILE_BYTES)
        return undefined;
    const fd = openSync(target, 'r');
    try {
        const bytes = Buffer.alloc(Math.min(info.size - offset, PIECE));
        return piece(query, bytes.subarray(0, readSync(fd, bytes, 0, bytes.length, offset)), offset, info.size);
    }
    finally {
        closeSync(fd);
    }
}
function piece(query: TaskWorkspaceQuery, bytes: Buffer, offset: number, size: number): TaskWorkspaceRead | undefined {
    let read = bytes;
    if (query.mode === 'file') {
        // A bounded preview may end inside a UTF8 character; invalid interior bytes remain refused.
        if (size > offset + bytes.length)
            for (let trim = 1; trim <= 3 && !isUtf8(read); trim++)
                read = bytes.subarray(0, bytes.length - trim);
        if (!isUtf8(read) || /[\x00-\x08\x0B\x0C\x0E-\x1F]/.test(read.toString('utf8')))
            return undefined;
    }
    const next = offset + read.length, truncated = size > next;
    return { path: query.path, ...(query.mode === 'file' ? { text: read.toString('utf8') }
        : { dataBase64: read.toString('base64'), totalBytes: size }), truncated, ...(truncated ? { nextOffset: next } : {}) };
}
