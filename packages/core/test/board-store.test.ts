import { mkdtemp, readFile, readdir, rm, writeFile } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { afterEach, beforeEach, describe, expect, test } from 'vitest';
import {
  Board,
  BoardStore,
  LogicBoardError,
  SCHEMA_VERSION,
  boardPaths,
  slugify,
  toStableJson,
  type StoreEvent,
} from '../src/index.js';

let root: string;
let store: BoardStore;
const fixedNow = () => new Date('2026-12-06T19:00:00.000Z');

beforeEach(async () => {
  root = await mkdtemp(join(tmpdir(), 'lb-core-'));
  store = await BoardStore.open(root, { init: true, debounceMs: 5, now: fixedNow });
});

afterEach(async () => {
  await store.close();
  await rm(root, { recursive: true, force: true });
});

const readJson = async (file: string) => JSON.parse(await readFile(file, 'utf8')) as Record<string, unknown>;

describe('slugs', () => {
  test('slugify', () => {
    expect(slugify('Visa Card Auto Renew')).toBe('visa-card-auto-renew');
    expect(slugify('  Login with OTP!! ')).toBe('login-with-otp');
    expect(slugify('Café déjà vu')).toBe('cafe-deja-vu');
    expect(slugify('تجديد تلقائي')).toBe('board');
  });

  test('collisions get a numeric suffix', async () => {
    const a = await store.create({ title: 'Login' });
    const b = await store.create({ title: 'login' });
    const c = await store.create({ title: 'LOGIN!' });
    expect([a.id, b.id, c.id]).toEqual(['login', 'login-2', 'login-3']);
  });
});

describe('board store', () => {
  test('init creates config.json and boards/', async () => {
    expect(await readJson(join(root, '.logicboard', 'config.json'))).toEqual({
      schemaVersion: 1,
      editor: 'vscode',
      port: 4317,
      theme: 'system',
    });
    expect(await readdir(join(root, '.logicboard', 'boards'))).toEqual([]);
  });

  test('round-trip: create → reopen gives the same board', async () => {
    const created = await store.create({
      title: 'Visa Card Auto Renew',
      refs: { jira: 'FL-1234', branch: 'feature/visa-auto-renew' },
    });
    const reopened = await BoardStore.open(root);
    expect(reopened.get(created.id).board).toEqual(created);
    expect(reopened.list()).toEqual([
      {
        id: 'visa-card-auto-renew',
        title: 'Visa Card Auto Renew',
        archived: false,
        updatedAt: fixedNow().toISOString(),
      },
    ]);
    await reopened.close();
  });

  test('files are stable: schema key order, 2-space indent, trailing newline, byte-identical rewrites', async () => {
    const board = await store.create({ title: 'Stable' });
    const file = boardPaths(root, board.id).board;
    const first = await readFile(file, 'utf8');
    expect(first.endsWith('}\n')).toBe(true);
    expect(Object.keys(JSON.parse(first))).toEqual([
      'schemaVersion',
      'id',
      'title',
      'archived',
      'cards',
      'links',
      'notes',
      'seq',
      'updatedAt',
    ]);
    store.updateMeta(board.id, { title: 'Stable' });
    await store.flush();
    expect(await readFile(file, 'utf8')).toBe(first);
    // Parsing input with keys in a different order still writes schema order.
    const shuffled = {
      updatedAt: board.updatedAt,
      notes: [],
      title: 'Stable',
      id: 'stable',
      schemaVersion: 1,
    };
    expect(toStableJson(Board.parse(shuffled))).toBe(first);
  });

  test('rename changes the title but keeps the slug and folder', async () => {
    const board = await store.create({ title: 'Login with OTP' });
    store.updateMeta(board.id, { title: 'OTP sign-in' });
    await store.flush();
    expect(store.get('login-with-otp').board.title).toBe('OTP sign-in');
    expect(await readJson(boardPaths(root, 'login-with-otp').board)).toMatchObject({
      id: 'login-with-otp',
      title: 'OTP sign-in',
    });
  });

  test('archive and unarchive', async () => {
    await store.create({ title: 'Old feature' });
    store.updateMeta('old-feature', { archived: true });
    expect(store.list()[0]?.archived).toBe(true);
    store.updateMeta('old-feature', { archived: false });
    await store.flush();
    expect((await readJson(boardPaths(root, 'old-feature').board)).archived).toBe(false);
  });

  test('refs can be set and cleared', async () => {
    await store.create({ title: 'Refs' });
    store.updateMeta('refs', { refs: { jira: 'FL-1' } });
    expect(store.get('refs').board.refs).toEqual({ jira: 'FL-1' });
    store.updateMeta('refs', { refs: null });
    expect(store.get('refs').board.refs).toBeUndefined();
  });

  test('invalid writes are rejected with a readable message and change nothing', async () => {
    await store.create({ title: 'Valid' });
    const before = store.get('valid').rev;
    expect(() => store.updateMeta('valid', { title: '   ' })).toThrowError(/board › title: /);
    expect(() => store.updateMeta('valid', { refs: { pr: 'not a url' } })).toThrowError(/board › refs\.pr: /);
    expect(store.get('valid').rev).toBe(before);
    expect(store.get('valid').board.title).toBe('Valid');
  });

  test('unknown board gives NOT_FOUND with the known ids', async () => {
    await store.create({ title: 'One' });
    const err = (() => {
      try {
        store.get('two');
      } catch (e) {
        return e;
      }
    })();
    expect(err).toBeInstanceOf(LogicBoardError);
    expect((err as LogicBoardError).code).toBe('NOT_FOUND');
    expect((err as LogicBoardError).message).toContain('Known boards: one');
  });

  test('setFree saves Excalidraw elements to layout.json, dropping deleted ones', async () => {
    await store.create({ title: 'Sketch' });
    const rect = { id: 'a1', type: 'rectangle', x: 10, y: 20, width: 100, height: 50, version: 3 };
    const gone = { id: 'a2', type: 'ellipse', isDeleted: true };
    store.setFree('sketch', {
      elements: [rect, gone],
      files: { f1: { mimeType: 'image/png', path: 'assets/f1.png' } },
    });
    await store.flush();
    const layout = await readJson(boardPaths(root, 'sketch').layout);
    expect(layout).toEqual({
      schemaVersion: 1,
      positions: {},
      free: [rect],
      files: { f1: { mimeType: 'image/png', path: 'assets/f1.png' } },
    });
    expect(() => store.setFree('sketch', { elements: [{ type: 'rectangle' }] })).toThrowError(
      /layout › free\[0\]\.id/,
    );
  });

  test('setFree with a stale baseRev is a CONFLICT', async () => {
    await store.create({ title: 'Race' });
    const { rev } = store.get('race');
    store.setFree('race', { elements: [] }, rev);
    expect(() => store.setFree('race', { elements: [] }, rev)).toThrowError(/revision/);
  });

  test('assets: saved under assets/, unsafe names refused', async () => {
    await store.create({ title: 'Pics' });
    const asset = await store.saveAsset('pics', 'abc/../123', 'image/png', new Uint8Array([1, 2, 3]));
    expect(asset).toEqual({ mimeType: 'image/png', path: 'assets/abc123.png' });
    expect(await readFile(join(boardPaths(root, 'pics').assets, 'abc123.png'))).toEqual(
      Buffer.from([1, 2, 3]),
    );
    await expect(store.saveAsset('pics', 'x', 'application/pdf', new Uint8Array())).rejects.toThrow(
      /Unsupported image type/,
    );
    expect(await store.readAsset('pics', '../board.json')).toBeUndefined();
    expect(Buffer.from((await store.readAsset('pics', 'abc123.png'))!)).toEqual(Buffer.from([1, 2, 3]));
  });

  test('writes are atomic: no temp files are left behind', async () => {
    await store.create({ title: 'Atomic' });
    for (let i = 0; i < 20; i++) store.setFree('atomic', { elements: [{ id: `e${i}`, type: 'line' }] });
    await store.flush();
    const files = await readdir(boardPaths(root, 'atomic').dir);
    expect(files.sort()).toEqual(['board.json', 'layout.json']);
  });

  test('writes are debounced: many changes, one write', async () => {
    await store.create({ title: 'Debounce' });
    const events: StoreEvent[] = [];
    store.on((e) => events.push(e));
    for (let i = 0; i < 10; i++) store.updateMeta('debounce', { title: `T${i}` });
    expect(events.filter((e) => e.type === 'board')).toHaveLength(10);
    await store.flush();
    expect((await readJson(boardPaths(root, 'debounce').board)).title).toBe('T9');
  });
});

describe('external changes', () => {
  test('ignores its own writes', async () => {
    await store.create({ title: 'Own' });
    const events: StoreEvent[] = [];
    store.on((e) => events.push(e));
    await store.handleFileChange(boardPaths(root, 'own').board);
    await store.handleFileChange(boardPaths(root, 'own').layout);
    expect(events).toEqual([]);
  });

  test('reloads a board edited on disk and announces it', async () => {
    await store.create({ title: 'Edited' });
    const events: StoreEvent[] = [];
    store.on((e) => events.push(e));
    const file = boardPaths(root, 'edited').board;
    const json = await readJson(file);
    await writeFile(file, JSON.stringify({ ...json, title: 'Edited in VS Code' }, null, 2));
    await store.handleFileChange(file);
    expect(store.get('edited').board.title).toBe('Edited in VS Code');
    expect(events).toEqual([{ type: 'board', boardId: 'edited', rev: 2, source: 'disk' }, { type: 'list' }]);
  });

  test('an invalid file on disk keeps the last valid board and reports where the problem is', async () => {
    await store.create({ title: 'Broken' });
    const events: StoreEvent[] = [];
    store.on((e) => events.push(e));
    const file = boardPaths(root, 'broken').board;
    const json = await readJson(file);
    await writeFile(
      file,
      JSON.stringify({ ...json, cards: [{ id: 'c1', type: 'contract', method: 'FETCH' }] }),
    );
    await store.handleFileChange(file);
    expect(store.get('broken').board.title).toBe('Broken');
    const error = events.find((e) => e.type === 'error');
    expect(error).toMatchObject({ boardId: 'broken' });
    expect(error && 'message' in error && error.message).toMatch(/broken\/board\.json › cards\[0\]\.method/);
    expect(store.list()[0]?.error).toMatch(/cards\[0\]\.method/);

    // Fixing the file clears the error.
    await writeFile(file, JSON.stringify(json));
    await store.handleFileChange(file);
    expect(store.list()[0]?.error).toBeUndefined();
  });

  test('picks up a new board folder (e.g. after git pull) and a removed one', async () => {
    const id = 'from-git';
    const paths = boardPaths(root, id);
    const board = Board.parse({
      schemaVersion: SCHEMA_VERSION,
      id,
      title: 'From git',
      updatedAt: fixedNow().toISOString(),
    });
    const { mkdir } = await import('node:fs/promises');
    await mkdir(paths.dir, { recursive: true });
    await writeFile(paths.board, toStableJson(board));
    await store.handleFileChange(paths.board);
    expect(store.list().map((b) => b.id)).toEqual([id]);

    await rm(paths.dir, { recursive: true });
    await store.handleFileChange(paths.dir);
    expect(store.list()).toEqual([]);
  });

  test('board.json whose id does not match its folder is reported', async () => {
    const paths = boardPaths(root, 'folder-name');
    const { mkdir } = await import('node:fs/promises');
    await mkdir(paths.dir, { recursive: true });
    await writeFile(
      paths.board,
      toStableJson(
        Board.parse({ schemaVersion: 1, id: 'other', title: 'X', updatedAt: fixedNow().toISOString() }),
      ),
    );
    const reopened = await BoardStore.open(root);
    expect(reopened.list()[0]?.error).toMatch(/must match its folder name "folder-name"/);
    expect(() => reopened.get('folder-name')).toThrow(LogicBoardError);
    await reopened.close();
  });
});

describe('write ordering', () => {
  test('back-to-back saves of one file land in order, newest last', async () => {
    const { id } = await store.create({ title: 'Order' });
    const el = (n: number) => ({ id: `e${n}`, type: 'rectangle' });
    for (let i = 1; i <= 5; i++) {
      store.setFree(id, { elements: [el(i)] });
      void store.flush(id);
    }
    await store.flush();
    const layout = await readJson(boardPaths(root, id).layout);
    expect(layout.free).toEqual([el(5)]);
  });

  test('the watcher ignores echoes of earlier self-writes, not only the last one', async () => {
    const { id } = await store.create({ title: 'Echo' });
    store.setFree(id, { elements: [{ id: 'a', type: 'rectangle' }] });
    await store.flush();
    const older = await readFile(boardPaths(root, id).layout, 'utf8');
    store.setFree(id, { elements: [{ id: 'b', type: 'rectangle' }] });
    await store.flush();
    const events: StoreEvent[] = [];
    store.on((e) => events.push(e));
    // A late watcher event that still sees the older content must not reload it.
    await writeFile(boardPaths(root, id).layout, older);
    await store.handleFileChange(boardPaths(root, id).layout);
    expect(events).toEqual([]);
    expect(store.get(id).layout.free).toEqual([{ id: 'b', type: 'rectangle' }]);
  });
});
