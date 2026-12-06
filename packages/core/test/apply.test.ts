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
    const r = store.apply(id, 'human', [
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
    expect(() =>
      store.apply(id, 'ai', [
        home,
        { op: 'link', from: 'c1.homeTitle', to: 'Home.titleLabel', type: 'displays' },
      ]),
    ).toThrow(/ops\[1\] \(link\): Nothing on this board is called "Home.titleLabel"/);
    expect(store.get(id)).toEqual(before);
    expect(store.openChangeset(id)).toBeUndefined();
  });

  test('invalid input names the op and field', async () => {
    const { id } = await store.create({ title: 'Visa' });
    expect(() => store.apply(id, 'ai', [{ op: 'upsertScreen' } as unknown as BoardOpInput])).toThrow(/name/);
    expect(() => store.apply(id, 'ai', [{ op: 'nope' } as unknown as BoardOpInput])).toThrow(/op/);
  });

  test('a no-op write does not bump rev or open a change set', async () => {
    const { id } = await store.create({ title: 'Visa' });
    store.apply(id, 'human', [home]);
    const rev = store.get(id).rev;
    const r = store.apply(id, 'ai', [home]);
    expect(r).toMatchObject({ rev, changed: false });
    expect(store.openChangeset(id)).toBeUndefined();
  });

  test('a text-only change is not structural', async () => {
    const { id } = await store.create({ title: 'Visa' });
    store.apply(id, 'human', [home]);
    const r = store.apply(id, 'human', [
      { op: 'upsertContract', method: 'GET', endpoint: '/home', fields: ['homeTitle: number'] },
    ]);
    expect(r.structural).toBe(false);
  });
});

describe('change sets', () => {
  test('begin → writes → end records ops and summarizes', async () => {
    const { id } = await store.create({ title: 'Visa' });
    store.apply(id, 'human', [{ op: 'upsertScreen', name: 'Home', elements: ['titleLabel'] }]);
    const events: StoreEvent[] = [];
    store.on((e) => events.push(e));

    const { changeset } = store.beginChangeset(id, 'Add home subtitle', 'claude-code');
    expect(changeset.id).toBe('2026-12-06T19-00-00-add-home-subtitle');
    tick(1000);
    const r = store.apply(id, 'ai', [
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
    expect(() => store.endChangeset(changeset.id)).toThrow(/not open/);
  });

  test('human writes are not recorded', async () => {
    const { id } = await store.create({ title: 'Visa' });
    const { changeset } = store.beginChangeset(id, 'x');
    store.apply(id, 'human', [home]);
    expect(store.openChangeset(id)?.ops).toEqual([]);
    store.endChangeset(changeset.id);
  });

  test('beginning a new change set ends the open one', async () => {
    const { id } = await store.create({ title: 'Visa' });
    const a = store.beginChangeset(id, 'first');
    store.apply(id, 'ai', [home]);
    tick(1000);
    const b = store.beginChangeset(id, 'second');
    expect(b.previous).toMatchObject({ id: a.changeset.id, counts: { new: 1 } });
    expect(store.openChangeset(id)?.id).toBe(b.changeset.id);
  });

  test('an AI write outside a change set auto-opens one that ends after the quiet period', async () => {
    vi.useFakeTimers();
    const { id } = await store.create({ title: 'Visa' });
    const r = store.apply(id, 'ai', [home]);
    expect(r.changesetId).toMatch(/untitled-ai-change$/);
    vi.advanceTimersByTime(50_000);
    store.apply(id, 'ai', [{ op: 'upsertScreen', name: 'Home' }]);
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
    store.apply(id, 'ai', [home]);
    store.apply(id, 'ai', [{ op: 'removeCard', cardId: 'c1' }]);
    expect(store.endChangeset(changeset.id).counts).toEqual({ new: 0, changed: 0, removed: 0 });
  });
});
