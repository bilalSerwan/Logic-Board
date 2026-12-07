import { readFile, writeFile } from 'node:fs/promises';
import { createServer, type Server } from 'node:net';
import { boardPaths } from '@logicboard/core';
import { afterEach, beforeEach, describe, expect, test } from 'vitest';
import { findRunningServer, startServer, type RunningServer } from '../src/index.js';
import { TestClient, tempRoot } from './helpers.js';

let root: string;
let cleanup: () => Promise<void>;
let server: RunningServer;
const clients: TestClient[] = [];

beforeEach(async () => {
  ({ root, cleanup } = await tempRoot());
  server = await startServer({ root, port: 0, debounceMs: 5 });
  await fetch(`${server.url}/api/workspace/init`, { method: 'POST' });
  await server.store.create({ title: 'Live' });
});

afterEach(async () => {
  for (const c of clients.splice(0)) c.close();
  await server.close();
  await cleanup();
});

const connect = async () => {
  const c = await TestClient.connect(server.url);
  clients.push(c);
  return c;
};

describe('websocket', () => {
  test('hello + board list on connect, snapshot on subscribe', async () => {
    const c = await connect();
    expect(await c.waitFor('hello')).toMatchObject({ workspace: true, root });
    expect((await c.waitFor('boards:list')).boards.map((b) => b.id)).toEqual(['live']);
    c.send({ type: 'subscribe', boardId: 'live' });
    expect(await c.waitFor('board:snapshot')).toMatchObject({
      boardId: 'live',
      rev: 1,
      board: { title: 'Live' },
    });
  });

  test('free drawing from one tab reaches the other tab and is saved to layout.json', async () => {
    const a = await connect();
    const b = await connect();
    for (const c of [a, b]) c.send({ type: 'subscribe', boardId: 'live' });
    const { rev } = await a.waitFor('board:snapshot');
    await b.waitFor('board:snapshot');

    const rect = { id: 'r1', type: 'rectangle', x: 1, y: 2, version: 1 };
    const fromB = b.messages.length;
    const fromA = a.messages.length;
    a.send({ type: 'layout:set-free', boardId: 'live', baseRev: rev, elements: [rect] });

    expect(await a.waitFor('layout:ack', undefined, { from: fromA })).toEqual({
      type: 'layout:ack',
      boardId: 'live',
      rev: rev + 1,
    });
    const snap = await b.waitFor('board:snapshot', (m) => m.rev === rev + 1, { from: fromB });
    expect(snap.layout.free).toEqual([rect]);
    // The sender does not get an echo of its own change.
    expect(a.messages.slice(fromA).some((m) => m.type === 'board:snapshot')).toBe(false);

    await server.store.flush();
    const layout = JSON.parse(await readFile(boardPaths(root, 'live').layout, 'utf8'));
    expect(layout.free).toEqual([rect]);
  });

  test('a stale baseRev gets a CONFLICT error and a fresh snapshot', async () => {
    const c = await connect();
    c.send({ type: 'subscribe', boardId: 'live' });
    await c.waitFor('board:snapshot');
    const from = c.messages.length;
    c.send({ type: 'layout:set-free', boardId: 'live', baseRev: 99, elements: [] });
    expect(await c.waitFor('error', undefined, { from })).toMatchObject({
      code: 'CONFLICT',
      boardId: 'live',
    });
    expect(await c.waitFor('board:snapshot', undefined, { from })).toMatchObject({ rev: 1 });
  });

  test('malformed messages get a readable error', async () => {
    const c = await connect();
    c.send({ type: 'layout:set-free', boardId: 'live' });
    expect((await c.waitFor('error')).message).toMatch(/baseRev/);
    c.send({ type: 'subscribe', boardId: 'missing' });
    expect(await c.waitFor('error', (m) => m.code === 'NOT_FOUND')).toBeTruthy();
  });

  test('REST changes reach subscribed tabs (rename → list + snapshot)', async () => {
    const c = await connect();
    c.send({ type: 'subscribe', boardId: 'live' });
    await c.waitFor('board:snapshot');
    const from = c.messages.length;
    await fetch(`${server.url}/api/boards/live`, {
      method: 'PATCH',
      headers: { 'content-type': 'application/json' },
      body: JSON.stringify({ title: 'Live 2' }),
    });
    expect((await c.waitFor('boards:list', undefined, { from })).boards[0]?.title).toBe('Live 2');
    expect((await c.waitFor('board:snapshot', undefined, { from })).board.title).toBe('Live 2');
  });
});

describe('file watcher', () => {
  test('editing board.json on disk updates subscribed tabs within 300 ms', async () => {
    await server.store.flush();
    const c = await connect();
    c.send({ type: 'subscribe', boardId: 'live' });
    await c.waitFor('board:snapshot');
    await new Promise((r) => setTimeout(r, 100)); // let the watcher settle after the initial write

    const file = boardPaths(root, 'live').board;
    const json = JSON.parse(await readFile(file, 'utf8'));
    const from = c.messages.length;
    const t0 = performance.now();
    await writeFile(file, JSON.stringify({ ...json, title: 'Edited on disk' }, null, 2));
    const snap = await c.waitFor('board:snapshot', (m) => m.board.title === 'Edited on disk', { from });
    const ms = performance.now() - t0;
    expect(snap.board.title).toBe('Edited on disk');
    expect(ms).toBeLessThan(300);
  });

  test('a broken file on disk sends an error and keeps the last valid board', async () => {
    await server.store.flush();
    const c = await connect();
    c.send({ type: 'subscribe', boardId: 'live' });
    await c.waitFor('board:snapshot');
    await new Promise((r) => setTimeout(r, 100));
    await writeFile(boardPaths(root, 'live').board, '{ "oops": ');
    expect((await c.waitFor('error')).message).toMatch(/live\/board\.json: not valid JSON/);
    expect(server.store.get('live').board.title).toBe('Live');
  });

  test('a new board folder from git shows up in the list', async () => {
    const c = await connect();
    await c.waitFor('boards:list');
    const from = c.messages.length;
    const { mkdir } = await import('node:fs/promises');
    const p = boardPaths(root, 'from-git');
    await mkdir(p.dir, { recursive: true });
    await writeFile(
      p.board,
      JSON.stringify({
        schemaVersion: 1,
        id: 'from-git',
        title: 'From git',
        updatedAt: new Date().toISOString(),
      }),
    );
    const list = await c.waitFor('boards:list', (m) => m.boards.some((b) => b.id === 'from-git'), { from });
    expect(list.boards.map((b) => b.id)).toEqual(['from-git', 'live']);
  });
});

describe('runtime', () => {
  test('writes .runtime.json, is found by findRunningServer, removes it on close', async () => {
    expect(await findRunningServer(root)).toMatchObject({ url: server.url, pid: process.pid });
    await server.close();
    expect(await findRunningServer(root)).toBeUndefined();
  });

  test('falls back to the next port when the first is taken', async () => {
    const blocker: Server = createServer();
    await new Promise<void>((r) => blocker.listen(0, '127.0.0.1', () => r()));
    const taken = (blocker.address() as { port: number }).port;
    const other = await tempRoot();
    const second = await startServer({ root: other.root, port: taken });
    try {
      expect(second.port).toBeGreaterThan(taken);
    } finally {
      await second.close();
      blocker.close();
      await other.cleanup();
    }
  });
});

describe('typed edits over websocket', () => {
  test('board:apply edits as the human, acks with results, and every tab gets the snapshot', async () => {
    const a = await connect();
    const b = await connect();
    for (const c of [a, b]) {
      c.send({ type: 'subscribe', boardId: 'live' });
      await c.waitFor('board:snapshot');
    }
    const from = a.messages.length;
    a.send({
      type: 'board:apply',
      boardId: 'live',
      requestId: 'r1',
      ops: [{ op: 'upsertScreen', name: 'Home', elements: ['titleLabel'] }],
    });
    const ack = await a.waitFor('board:applied', (m) => m.requestId === 'r1', { from });
    expect(ack.results).toEqual([expect.objectContaining({ cardId: 's1', created: true })]);
    const snap = await b.waitFor('board:snapshot', (m) => m.board.cards.length === 1);
    expect(snap.board.cards[0]).not.toHaveProperty('status'); // human edits get no badge
    expect(snap.layout.positions.s1).toMatchObject({ pinned: false });
    await a.waitFor('board:snapshot', (m) => m.board.cards.length === 1, { from });
  });

  test('an invalid edit returns an error with the request id and changes nothing', async () => {
    const a = await connect();
    a.send({
      type: 'board:apply',
      boardId: 'live',
      requestId: 'bad',
      ops: [{ op: 'link', from: 'x', to: 'y', type: 'calls' }],
    });
    const err = await a.waitFor('error', (m) => m.requestId === 'bad');
    expect(err).toMatchObject({ code: 'NOT_FOUND', boardId: 'live' });
    expect(server.store.get('live').board.links).toEqual([]);
  });

  test('layout:set-position pins a card; board:relayout with unpinAll frees it', async () => {
    await server.store.apply('live', 'human', [{ op: 'upsertScreen', name: 'Home' }]);
    const a = await connect();
    a.send({ type: 'subscribe', boardId: 'live' });
    await a.waitFor('board:snapshot');
    a.send({ type: 'layout:set-position', boardId: 'live', itemId: 's1', x: 1000, y: 500, pinned: true });
    await a.waitFor('board:snapshot', (m) => m.layout.positions.s1?.pinned === true);
    const from = a.messages.length;
    a.send({ type: 'board:relayout', boardId: 'live' });
    a.send({ type: 'board:relayout', boardId: 'live', unpinAll: true });
    const snap = await a.waitFor('board:snapshot', (m) => m.layout.positions.s1?.pinned === false, { from });
    expect(snap.layout.positions.s1).toMatchObject({ x: 760, y: 0 });
    await server.store.flush();
    const layout = JSON.parse(await readFile(boardPaths(root, 'live').layout, 'utf8'));
    expect(layout.positions.s1.pinned).toBe(false);
    a.send({ type: 'layout:set-position', boardId: 'live', itemId: 'nope', x: 0, y: 0, pinned: true });
    expect(await a.waitFor('error')).toMatchObject({ code: 'NOT_FOUND' });
  });

  test('hello says which editor opens files', async () => {
    const a = await connect();
    expect(await a.waitFor('hello')).toMatchObject({ editor: 'vscode' });
  });
});

describe('review mode over websocket', () => {
  async function aiChange() {
    const { changeset } = server.store.beginChangeset('live', 'Add home', 'claude-code');
    await server.store.apply('live', 'ai', [
      { op: 'upsertContract', method: 'GET', endpoint: '/home', fields: ['title: string'] },
    ]);
    server.store.endChangeset(changeset.id);
  }

  test('change sets reach the tab; Accept all clears badges and marks them reviewed', async () => {
    const a = await connect();
    a.send({ type: 'subscribe', boardId: 'live' });
    expect((await a.waitFor('changesets:list')).changesets).toEqual([]);
    await aiChange();
    const list = await a.waitFor('changesets:list', (m) => m.changesets.some((c) => c.endedAt));
    expect(list.changesets[0]).toMatchObject({
      title: 'Add home',
      client: 'claude-code',
      open: false,
      summary: { counts: { new: 1, changed: 0, removed: 0 } },
    });
    const from = a.messages.length;
    a.send({ type: 'board:accept', boardId: 'live' });
    const snap = await a.waitFor('board:snapshot', (m) => !m.board.cards[0]?.status, { from });
    expect(snap.board.cards[0]).not.toHaveProperty('status');
    const after = await a.waitFor('changesets:list', (m) => !!m.changesets[0]?.reviewedAt, { from });
    expect(after.changesets[0]!.reviewedAt).toBeDefined();
  });

  test('Reject all removes what the AI added and marks the change set reviewed', async () => {
    const a = await connect();
    a.send({ type: 'subscribe', boardId: 'live' });
    await a.waitFor('changesets:list');
    await aiChange();
    await a.waitFor('board:snapshot', (m) => m.board.cards.length === 1);
    const from = a.messages.length;
    a.send({ type: 'board:reject', boardId: 'live' });
    await a.waitFor('board:snapshot', (m) => m.board.cards.length === 0, { from });
    const after = await a.waitFor('changesets:list', (m) => !!m.changesets[0]?.reviewedAt, { from });
    expect(after.changesets[0]!.reviewedAt).toBeDefined();
  });
});

describe('exports drawn by the tab', () => {
  test('the server asks an open tab and writes the file it returns', async () => {
    const tab = await connect();
    tab.send({ type: 'subscribe', boardId: 'live' });
    await tab.waitFor('board:snapshot');
    const pending = fetch(`${server.url}/api/boards/live/export`, {
      method: 'POST',
      headers: { 'content-type': 'application/json' },
      body: JSON.stringify({ format: 'png' }),
    });
    const req = await tab.waitFor('export:request');
    expect(req).toMatchObject({ boardId: 'live', format: 'png' });
    const png = Buffer.from([0x89, 0x50, 0x4e, 0x47]);
    tab.send({
      type: 'export:result',
      requestId: req.requestId,
      ok: true,
      data: png.toString('base64'),
      mimeType: 'image/png',
    });
    const res = await pending;
    const body = (await res.json()) as { path: string; bytes: number };
    expect(res.status).toBe(200);
    expect(body.bytes).toBe(4);
    expect(await readFile(body.path)).toEqual(png);
  });

  test('without a tab: a clear error; Markdown still works', async () => {
    const res = await fetch(`${server.url}/api/boards/live/export`, {
      method: 'POST',
      headers: { 'content-type': 'application/json' },
      body: JSON.stringify({ format: 'svg' }),
    });
    expect(res.status).toBe(503);
    expect(((await res.json()) as { error: { message: string } }).error.message).toMatch(
      /no LogicBoard tab is open/,
    );
    const md = await fetch(`${server.url}/api/boards/live/export.md`);
    expect(md.headers.get('content-disposition')).toContain('live.md');
    expect(await md.text()).toMatch(/^# Live/);
  });
});

describe('code awareness', () => {
  test('function cards are checked against the code, live as files change', async () => {
    const { mkdir } = await import('node:fs/promises');
    const { join } = await import('node:path');
    await mkdir(join(root, 'src'), { recursive: true });
    const file = join(root, 'src', 'renew.ts');
    await writeFile(file, 'export async function toggleAutoRenew() {}\n');
    await server.store.apply('live', 'human', [
      { op: 'upsertFunction', name: 'toggleAutoRenew', file: 'src/renew.ts' },
    ]);
    const c = await connect();
    c.send({ type: 'subscribe', boardId: 'live' });
    expect(await c.waitFor('code:status', (m) => !!m.symbols.f1)).toMatchObject({
      symbols: { f1: { state: 'ok', line: 1 } },
    });

    // Rename the function in the code → the card is reported missing, without touching the board.
    const from = c.messages.length;
    await writeFile(file, 'export async function setAutoRenew() {}\n');
    expect(
      await c.waitFor('code:status', (m) => m.symbols.f1?.state === 'missing', { from, timeout: 5000 }),
    ).toBeTruthy();
  });
});

describe('presence', () => {
  test('each tab sees the others (not itself), with pointer, selection and a color; leaving removes it', async () => {
    const a = await connect();
    const b = await connect();
    for (const c of [a, b]) c.send({ type: 'subscribe', boardId: 'live' });
    await a.waitFor('presence:list');
    const from = a.messages.length;
    b.send({
      type: 'presence:update',
      boardId: 'live',
      name: 'Sara',
      pointer: { x: 10, y: 20 },
      selection: 'c1',
    });
    const seen = await a.waitFor('presence:list', (m) => m.peers.length === 1, { from });
    expect(seen.peers[0]).toMatchObject({ name: 'Sara', pointer: { x: 10, y: 20 }, selection: 'c1' });
    expect(seen.peers[0]!.color).toMatch(/^#[0-9a-f]{6}$/);
    // B does not get itself back.
    expect(b.messages.filter((m) => m.type === 'presence:list').every((m) => m.peers.length === 0)).toBe(
      true,
    );

    const gone = a.messages.length;
    b.close();
    expect(await a.waitFor('presence:list', (m) => m.peers.length === 0, { from: gone })).toBeTruthy();
  });

  test('presence for a board the tab did not subscribe to is ignored', async () => {
    const a = await connect();
    a.send({ type: 'subscribe', boardId: 'live' });
    await a.waitFor('presence:list');
    const b = await connect();
    const from = a.messages.length;
    b.send({ type: 'presence:update', boardId: 'live', name: 'Spy' });
    await new Promise((r) => setTimeout(r, 100));
    expect(a.messages.slice(from).some((m) => m.type === 'presence:list')).toBe(false);
  });
});
