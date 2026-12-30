import { isUtf8 } from 'node:buffer';
import { closeSync, fstatSync, openSync, readSync } from 'node:fs';
import { inflateRawSync } from 'node:zlib';

/** One file inside a ZIP archive, as its central directory describes it. */
export type ArchiveEntry = { path: string; size: number; compressed: number; method: number; header: number };
export const MAX_ARCHIVE_ENTRY_BYTES = 32 * 1024 * 1024;
const MAX_DIRECTORY_BYTES = 16 * 1024 * 1024;
const END_BYTES = 22;
const KEEP_MS = 60_000;

type Kept = { key: string; at: number };
let listed: Kept & { entries: ArchiveEntry[] } | undefined;
let extracted: Kept & { bytes: Buffer } | undefined;

function block(fd: number, length: number, position: number): Buffer | undefined {
    const bytes = Buffer.alloc(length);
    return readSync(fd, bytes, 0, length, position) === length ? bytes : undefined;
}

function opened<T>(target: string, read: (fd: number, size: number, key: string) => T): T {
    const fd = openSync(target, 'r');
    try {
        const { size, mtimeMs } = fstatSync(fd);
        return read(fd, size, [target, size, mtimeMs].join('\0'));
    } finally { closeSync(fd); }
}

const fresh = (kept: Kept | undefined, key: string) => kept?.key === key && Date.now() - kept.at < KEEP_MS;

/** A name that would leave the archive, and the copies macOS adds beside each file, are not offered. */
function entryPath(raw: Buffer): string | undefined {
    const path = (isUtf8(raw) ? raw.toString('utf8') : raw.toString('latin1')).replaceAll('\\', '/');
    const parts = path.replace(/\/$/, '').split('/');
    return path.includes('\0') || path.length > 2048 || /^[A-Za-z]:/.test(path) || parts[0] === '__MACOSX'
        || parts.at(-1) === '.DS_Store' || parts.some(part => !part || part === '.' || part === '..') ? undefined : path;
}

function directory(fd: number, size: number): ArchiveEntry[] | undefined {
    const tail = block(fd, Math.min(size, END_BYTES + 0xffff), Math.max(0, size - END_BYTES - 0xffff));
    const end = tail?.lastIndexOf(Buffer.from([0x50, 0x4b, 5, 6])) ?? -1;
    if (!tail || end < 0 || end + END_BYTES > tail.length) return undefined;
    const length = tail.readUInt32LE(end + 12), start = tail.readUInt32LE(end + 16);
    if (length > MAX_DIRECTORY_BYTES || start + length > size) return undefined;
    const table = block(fd, length, start);
    if (!table) return undefined;
    const entries: ArchiveEntry[] = [];
    for (let at = 0; at + 46 <= table.length && table.readUInt32LE(at) === 0x02014b50;) {
        const name = table.readUInt16LE(at + 28), next = at + 46 + name + table.readUInt16LE(at + 30) + table.readUInt16LE(at + 32);
        const path = entryPath(table.subarray(at + 46, at + 46 + name)), encrypted = table.readUInt16LE(at + 8) & 1;
        if (path && !encrypted) entries.push({ path, method: table.readUInt16LE(at + 10),
            compressed: table.readUInt32LE(at + 20), size: table.readUInt32LE(at + 24), header: table.readUInt32LE(at + 42) });
        at = next;
    }
    return entries;
}

/** The files of a ZIP archive; `undefined` for a file that is not one, or is damaged. */
export function archiveEntries(target: string): ArchiveEntry[] | undefined {
    return opened(target, (fd, size, key) => {
        if (fresh(listed, key)) return listed!.entries;
        const entries = size >= END_BYTES ? directory(fd, size) : undefined;
        if (entries) listed = { key, at: Date.now(), entries };
        return entries;
    });
}

/** The bytes of one file. The last one is kept for a minute, because a phone reads it piece by piece. */
export function archiveEntryBytes(target: string, path: string): Buffer | undefined {
    const entry = archiveEntries(target)?.find(entry => entry.path === path);
    if (!entry || path.endsWith('/') || entry.size > MAX_ARCHIVE_ENTRY_BYTES
        || entry.compressed > MAX_ARCHIVE_ENTRY_BYTES || ![0, 8].includes(entry.method)) return undefined;
    return opened(target, (fd, size, key) => {
        const kept = key + '\0' + path;
        if (fresh(extracted, kept)) return extracted!.bytes;
        const header = block(fd, 30, entry.header);
        if (header?.readUInt32LE(0) !== 0x04034b50) return undefined;
        const start = entry.header + 30 + header.readUInt16LE(26) + header.readUInt16LE(28);
        const packed = start + entry.compressed <= size ? block(fd, entry.compressed, start) : undefined;
        if (!packed) return undefined;
        const bytes = entry.method === 0 ? packed
            : inflateRawSync(packed, { maxOutputLength: Math.max(1, entry.size) });
        if (bytes.length !== entry.size) return undefined;
        extracted = { key: kept, at: Date.now(), bytes };
        setTimeout(() => { if (extracted?.key === kept) extracted = undefined; }, KEEP_MS).unref();
        return bytes;
    });
}
