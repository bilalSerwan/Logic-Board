import { mkdtemp, readFile, readdir, rm } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { afterEach, beforeEach, describe, expect, test, vi } from 'vitest';
import { BoardStore, ChangeSet, boardPaths, type BoardOpInput, type StoreEvent } from '../src/index.js';

let root: string;
let store: BoardStore;
let clock = new Date('2026-12-06T19:00:00.000Z');
const tick = (ms: number) => (clock = new Date(clock.getTime() + ms));

beforeEach(async () => {
  clock = new Date('2026-12-06T19:00:00.000Z');
  root = await mkdtemp(join(tmpdir(), 'lb-apply-'));
  store = await BoardStore.open(root, { init: true, debounceMs: 5, now: () => clock, autoEndMs: 60_000 });
});

afterEach(async () => {
  vi.useRealTimers();
  await store.close();
  await rm(root, { recursive: true, force: true });
});

const home: BoardOpInput = {
  op: 'upsertContract',
  method: 'GET',
  endpoint: '/home',
  fields: ['homeTitle: string'],
};

async function readChangesets(boardId: string): Promise<ChangeSet[]> {
  const dir = boardPaths(root, boardId).changesets;
  const files = (await readdir(dir).catch(() => [])).sort();
  return Promise.all(
    files.map(async (f) => ChangeSet.parse(JSON.parse(await readFile(join(dir, f), 'utf8')))),
  );
}

describe('store.apply', () => {
  test('applies, bumps rev and persists board.json', async () => {
    const { id } = await store.create({ title: 'Visa' });
    const { rev } = store.get(id);
    const r = await store.apply(id, 'human', [
      home,
      { op: 'upsertScreen', name: 'Home', elements: ['titleLabel'] },
    ]);
    expect(r).toMatchObject({ rev: rev + 1, changed: true, structural: true });
    expect(r.results.map((x) => x.cardId)).toEqual(['c1', 's1']);
    expect(r.changesetId).toBeUndefined();
    await store.flush();
    const disk = JSON.parse(await readFile(boardPaths(root, id).board, 'utf8'));
    expect(disk.cards.map((c: { id: string }) => c.id)).toEqual(['c1', 's1']);
    expect(disk.seq).toEqual({ c: 1, s: 1 });
  });

  test('all or nothing: a failing op leaves the board untouched', async () => {
    const { id } = await store.create({ title: 'Visa' });
    const before = structuredClone(store.get(id));
    await expect(
      store.apply(id, 'ai', [
        home,
        { op: 'link', from: 'c1.homeTitle', to: 'Home.titleLabel', type: 'displays' },
      ]),
    ).rejects.toThrow(/ops\[1\] \(link\): Nothing on this board is called "Home.titleLabel"/);
    expect(store.get(id)).toEqual(before);
    expect(store.openChangeset(id)).toBeUndefined();
  });

  test('invalid input names the op and field', async () => {
    const { id } = await store.create({ title: 'Visa' });
    await expect(store.apply(id, 'ai', [{ op: 'upsertScreen' } as unknown as BoardOpInput])).rejects.toThrow(
      /name/,
    );
    await expect(store.apply(id, 'ai', [{ op: 'nope' } as unknown as BoardOpInput])).rejects.toThrow(/op/);
  });

  test('a no-op write does not bump rev or open a change set', async () => {
    const { id } = await store.create({ title: 'Visa' });
    await store.apply(id, 'human', [home]);
    const rev = store.get(id).rev;
    const r = await store.apply(id, 'ai', [home]);
    expect(r).toMatchObject({ rev, changed: false });
    expect(store.openChangeset(id)).toBeUndefined();
  });

  test('a text-only change is not structural', async () => {
    const { id } = await store.create({ title: 'Visa' });
    await store.apply(id, 'human', [home]);
    const r = await store.apply(id, 'human', [
      { op: 'upsertContract', method: 'GET', endpoint: '/home', fields: ['homeTitle: number'] },
    ]);
    expect(r.structural).toBe(false);
  });
});

describe('change sets', () => {
  test('begin → writes → end records ops and summarizes', async () => {
    const { id } = await store.create({ title: 'Visa' });
    await store.apply(id, 'human', [{ op: 'upsertScreen', name: 'Home', elements: ['titleLabel'] }]);
    const events: StoreEvent[] = [];
    store.on((e) => events.push(e));

    const { changeset } = store.beginChangeset(id, 'Add home subtitle', 'claude-code');
    expect(changeset.id).toBe('2026-12-06T19-00-00-add-home-subtitle');
    tick(1000);
    const r = await store.apply(id, 'ai', [
      home,
      { op: 'upsertScreen', name: 'Home', elements: ['subtitleLabel'] },
      { op: 'link', from: 'c1.homeTitle', to: 's1.titleLabel', type: 'displays' },
      { op: 'addNote', text: 'Hide when expired?', on: 's1' },
    ]);
    expect(r.changesetId).toBe(changeset.id);
    const summary = store.endChangeset(changeset.id);
    expect(summary.counts).toEqual({ new: 2, changed: 1, removed: 0 });
    expect(summary.touched.map((t) => [t.id, t.kind])).toEqual([
      ['s1', 'changed'],
      ['c1', 'new'],
      ['n1', 'new'],
    ]);
    expect(summary.text).toMatch(/Review mode/);
    expect(
      events.filter((e) => e.type === 'changeset').map((e) => e.type === 'changeset' && e.phase),
    ).toEqual(['started', 'ended']);

    await store.flush();
    const [cs] = await readChangesets(id);
    expect(cs).toMatchObject({
      id: changeset.id,
      title: 'Add home subtitle',
      client: 'claude-code',
      endedAt: expect.any(String),
    });
    expect(cs!.ops.map((o) => `${o.op} ${o.target} ${o.id}`)).toEqual([
      'update card s1',
      'add card c1',
      'add link l1',
      'add note n1',
    ]);
    expect(store.openChangeset(id)).toBeUndefined();
    // Ending twice returns the same summary; an id that never existed is still an error.
    expect(store.endChangeset(changeset.id).id).toBe(changeset.id);
    expect(() => store.endChangeset('cs-nope')).toThrow(/not open/);
  });

  test('human writes are not recorded', async () => {
    const { id } = await store.create({ title: 'Visa' });
    const { changeset } = store.beginChangeset(id, 'x');
    await store.apply(id, 'human', [home]);
    expect(store.openChangeset(id)?.ops).toEqual([]);
    store.endChangeset(changeset.id);
  });

  test('beginning a new change set ends the open one', async () => {
    const { id } = await store.create({ title: 'Visa' });
    const a = store.beginChangeset(id, 'first');
    await store.apply(id, 'ai', [home]);
    tick(1000);
    const b = store.beginChangeset(id, 'second');
    expect(b.previous).toMatchObject({ id: a.changeset.id, counts: { new: 1 } });
    expect(store.openChangeset(id)?.id).toBe(b.changeset.id);
  });

  test('an AI write outside a change set auto-opens one that ends after the quiet period', async () => {
    // ELK (layout) waits on timers internally, so this store skips layout under fake timers.
    await store.close();
    store = await BoardStore.open(root, {
      debounceMs: 5,
      now: () => clock,
      autoEndMs: 60_000,
      autoLayout: false,
    });
    vi.useFakeTimers();
    const { id } = await store.create({ title: 'Visa' });
    const r = await store.apply(id, 'ai', [home]);
    expect(r.changesetId).toMatch(/untitled-ai-change$/);
    vi.advanceTimersByTime(50_000);
    await store.apply(id, 'ai', [{ op: 'upsertScreen', name: 'Home' }]);
    vi.advanceTimersByTime(50_000);
    expect(store.openChangeset(id)?.ops).toHaveLength(2); // the second write reset the timer
    vi.advanceTimersByTime(10_001);
    expect(store.openChangeset(id)).toBeUndefined();
    vi.useRealTimers();
    await store.flush();
    const files = await readChangesets(id);
    expect(files).toHaveLength(1);
    expect(files[0]!.endedAt).toBeDefined();
  });

  test('a card added and removed within one change set is not counted', async () => {
    const { id } = await store.create({ title: 'Visa' });
    const { changeset } = store.beginChangeset(id, 'x');
    await store.apply(id, 'ai', [home]);
    await store.apply(id, 'ai', [{ op: 'removeCard', cardId: 'c1' }]);
    expect(store.endChangeset(changeset.id).counts).toEqual({ new: 0, changed: 0, removed: 0 });
  });
});

describe('layout in the store', () => {
  test('new cards arrive with positions in the same snapshot', async () => {
    const { id } = await store.create({ title: 'Visa' });
    const revs: number[] = [];
    store.on((e) => e.type === 'board' && revs.push(e.rev));
    const r = await store.apply(id, 'ai', [
      home,
      { op: 'upsertScreen', name: 'Home', elements: ['titleLabel'] },
    ]);
    expect(revs).toEqual([r.rev]);
    const { layout } = store.get(id);
    expect(Object.keys(layout.positions).sort()).toEqual(['c1', 's1']);
    expect(layout.positions.s1!.x).toBeGreaterThan(layout.positions.c1!.x);
  });

  test('text edits do not move cards; a card that grows pushes the next one down', async () => {
    const { id } = await store.create({ title: 'Visa' });
    await store.apply(id, 'ai', [home, { op: 'upsertState', name: 'cardStore', keys: ['a'] }]);
    const before = structuredClone(store.get(id).layout.positions);
    await store.apply(id, 'ai', [
      { op: 'upsertContract', method: 'GET', endpoint: '/home', fields: ['homeTitle: number'] },
    ]);
    expect(store.get(id).layout.positions).toEqual(before);
    await store.apply(id, 'ai', [
      {
        op: 'upsertContract',
        method: 'GET',
        endpoint: '/home',
        fields: ['a: string', 'b: string', 'c: string'],
      },
    ]);
    const after = store.get(id).layout.positions;
    const lower = after.c1!.y < after.st1!.y ? 'st1' : 'c1';
    const upper = lower === 'st1' ? 'c1' : 'st1';
    expect(after[lower]!.y).toBeGreaterThanOrEqual(after[upper]!.y + after[upper]!.h! + 40);
  });

  test('dragging pins a card; re-layout keeps it; unpinAll frees it', async () => {
    const { id } = await store.create({ title: 'Visa' });
    await store.apply(id, 'ai', [home]);
    store.setPosition(id, 'c1', { x: 500.4, y: 300.6 });
    expect(store.get(id).layout.positions.c1).toMatchObject({ x: 500, y: 301, pinned: true });
    await store.apply(id, 'ai', [{ op: 'upsertScreen', name: 'Home' }]);
    await store.relayout(id);
    expect(store.get(id).layout.positions.c1).toMatchObject({ x: 500, y: 301, pinned: true });
    await store.relayout(id, { unpinAll: true });
    expect(store.get(id).layout.positions.c1).toMatchObject({ x: 0, pinned: false });
    expect(() => store.setPosition(id, 'c9', { x: 0, y: 0 })).toThrow(/not a card or note/);
  });

  test('a board.json edited on disk gets positions for its new cards', async () => {
    const { id } = await store.create({ title: 'Visa' });
    await store.flush();
    const file = boardPaths(root, id).board;
    const board = JSON.parse(await readFile(file, 'utf8'));
    board.cards.push({ id: 's1', type: 'screen', name: 'Home', elements: [] });
    board.seq = { s: 1 };
    const { writeFile } = await import('node:fs/promises');
    await writeFile(file, JSON.stringify(board));
    await store.handleFileChange(file);
    await store.flush();
    expect(store.get(id).layout.positions.s1).toMatchObject({ x: 760, y: 0 });
  });
});
