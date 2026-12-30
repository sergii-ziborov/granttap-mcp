import assert from 'node:assert/strict';
import test from 'node:test';
import { mkdtempSync, rmSync, writeFileSync } from 'node:fs';
import { join } from 'node:path';
import { crc32, deflateRawSync } from 'node:zlib';
import { readTaskWorkspace } from '..';
import { SessionWorkspaceQuery, SessionWorkspaceResult, type SessionInfo } from '../../../../../packages/protocol/schema';

type Item = { name: string; bytes: Buffer; store?: boolean; encrypted?: boolean; claims?: number };
function zip(items: Item[]): Buffer {
    const files: Buffer[] = [], table: Buffer[] = [];
    let at = 0;
    for (const { name, bytes, store, encrypted, claims } of items) {
        const title = Buffer.from(name), packed = store ? bytes : deflateRawSync(bytes), head = Buffer.alloc(30);
        head.writeUInt32LE(0x04034b50, 0); head.writeUInt16LE(title.length, 26);
        const row = Buffer.alloc(46);
        row.writeUInt32LE(0x02014b50, 0); row.writeUInt16LE(encrypted ? 1 : 0, 8); row.writeUInt16LE(store ? 0 : 8, 10);
        row.writeUInt32LE(crc32(bytes), 16); row.writeUInt32LE(packed.length, 20);
        row.writeUInt32LE(claims ?? bytes.length, 24); row.writeUInt16LE(title.length, 28); row.writeUInt32LE(at, 42);
        files.push(head, title, packed); table.push(row, title);
        at += 30 + title.length + packed.length;
    }
    const directory = Buffer.concat(table), end = Buffer.alloc(22);
    end.writeUInt32LE(0x06054b50, 0); end.writeUInt16LE(items.length, 10);
    end.writeUInt32LE(directory.length, 12); end.writeUInt32LE(at, 16);
    return Buffer.concat([...files, directory, end]);
}
function workspace(t: test.TestContext) {
    const root = mkdtempSync('/tmp/granttap-archive-');
    t.after(() => rmSync(root, { recursive: true, force: true }));
    return { root, session: { sessionId: 'archive', agent: 'claude-code', state: 'idle', startedAt: 1,
        lastActivityAt: 2, tokensSession: 0, tokensLastTurn: 0, cwd: root } as SessionInfo };
}
const picture = Buffer.from(Array.from({ length: 300_000 }, (_, index) => (index * 31 + (index >> 7)) % 256));

test('an archive opens like a folder and gives one file at a time', t => {
    const { root, session } = workspace(t);
    writeFileSync(join(root, 'screens.zip'), zip([
        { name: 'iPhone/', bytes: Buffer.alloc(0), store: true }, { name: 'iPhone/1.png', bytes: picture },
        { name: 'iPad\\1.png', bytes: picture, store: true }, { name: 'notes.txt', bytes: Buffer.from('Снимки\n') },
        { name: '__MACOSX/._notes.txt', bytes: Buffer.from('x') }, { name: '.DS_Store', bytes: Buffer.from('x') }]));
    const open = (path: string) => readTaskWorkspace(session, { mode: 'directory', path })?.entries;
    assert.deepEqual(open('')?.map(entry => [entry.name, entry.kind]), [['screens.zip', 'file']]);
    assert.deepEqual(open('screens.zip')?.map(entry => [entry.path, entry.kind, entry.size]), [
        ['screens.zip/iPad', 'directory', undefined], ['screens.zip/iPhone', 'directory', undefined],
        ['screens.zip/notes.txt', 'file', 13]]);
    assert.deepEqual(open('screens.zip/iPhone')?.map(entry => entry.path), ['screens.zip/iPhone/1.png']);
    assert.equal(open('screens.zip/absent'), undefined);
    assert.equal(readTaskWorkspace(session, { mode: 'file', path: 'screens.zip/notes.txt' })?.text, 'Снимки\n');
    for (const path of ['screens.zip/iPhone/1.png', 'screens.zip/iPad/1.png']) {
        const pieces: Buffer[] = [];
        for (let offset: number | undefined = 0; offset !== undefined;) {
            const part = readTaskWorkspace(session, { mode: 'data', path, offset });
            assert.equal(part?.totalBytes, picture.length);
            assert.ok(SessionWorkspaceResult.safeParse({ type: 'session.workspace.result', sessionId: 's', requestId: 'r',
                ...part, createdAt: 1 }).success);
            pieces.push(Buffer.from(part!.dataBase64!, 'base64'));
            offset = part!.nextOffset;
        }
        assert.equal(pieces.length, 3);
        assert.ok(Buffer.concat(pieces).equals(picture), path);
    }
});

test('the whole archive and any other file can be copied as bytes', t => {
    const { root, session } = workspace(t);
    const archive = zip([{ name: 'a.txt', bytes: Buffer.from('a') }]);
    writeFileSync(join(root, 'a.zip'), archive);
    const read = readTaskWorkspace(session, { mode: 'data', path: 'a.zip' });
    assert.ok(Buffer.from(read!.dataBase64!, 'base64').equals(archive));
    assert.equal(read?.truncated, false);
    writeFileSync(join(root, 'empty.bin'), '');
    assert.deepEqual(readTaskWorkspace(session, { mode: 'data', path: 'empty.bin' }),
        { path: 'empty.bin', dataBase64: '', totalBytes: 0, truncated: false });
    assert.ok(SessionWorkspaceQuery.safeParse({ type: 'session.workspace.query', sessionId: 's', requestId: 'r',
        mode: 'data', path: 'a.zip', offset: 0, createdAt: 1 }).success);
});

test('credentials, names that leave the archive, encrypted and damaged entries are refused', t => {
    const { root, session } = workspace(t);
    writeFileSync(join(root, '.env'), 'KEY=fixture');
    writeFileSync(join(root, 'mixed.zip'), zip([
        { name: '../outside.txt', bytes: Buffer.from('x') }, { name: '/absolute.txt', bytes: Buffer.from('x') },
        { name: '.env', bytes: Buffer.from('KEY=fixture') }, { name: 'keys/server.pem', bytes: Buffer.from('x') },
        { name: 'locked.txt', bytes: Buffer.from('x'), encrypted: true },
        { name: 'bomb.txt', bytes: Buffer.alloc(100_000), claims: 10 }, { name: 'fine.txt', bytes: Buffer.from('ok') }]));
    assert.deepEqual(readTaskWorkspace(session, { mode: 'directory', path: 'mixed.zip' })?.entries?.map(entry => entry.name),
        ['keys', 'bomb.txt', 'fine.txt']);
    assert.deepEqual(readTaskWorkspace(session, { mode: 'directory', path: 'mixed.zip/keys' })?.entries, []);
    for (const path of ['.env', 'mixed.zip/.env', 'mixed.zip/keys/server.pem', 'mixed.zip/../.env', 'mixed.zip/locked.txt',
        'mixed.zip/bomb.txt', 'mixed.zip/outside.txt'])
        assert.equal(readTaskWorkspace(session, { mode: 'data', path }), undefined, path);
    assert.equal(readTaskWorkspace(session, { mode: 'data', path: 'mixed.zip/fine.txt' })?.dataBase64, 'b2s=');
    writeFileSync(join(root, 'broken.zip'), Buffer.from('not an archive at all, only text'));
    assert.equal(readTaskWorkspace(session, { mode: 'directory', path: 'broken.zip' }), undefined);
});
