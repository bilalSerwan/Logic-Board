import { mkdtemp, rm } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { afterEach, beforeEach, describe, expect, test } from 'vitest';
import { BoardStore, validateBoard, type BoardOpInput } from '../src/index.js';
import { emptyBoard, run } from './fixtures.js';

const home = (fields: string[], mode: 'merge' | 'replace' = 'merge'): BoardOpInput => ({
  op: 'upsertContract',
  method: 'GET',
  endpoint: '/home',
  fields,
  mode,
});

describe('field diff (was)', () => {
  test('an AI change keeps what the person last reviewed', () => {
    const b = emptyBoard();
    run(b, [home(['homeTitle: string', 'count: number'])], 'human');
    run(b, [home(['homeTitle: number'])], 'ai');
    run(b, [home(['homeTitle: boolean?'])], 'ai'); // a second AI change keeps the first "was"
    const card = b.cards[0]!;
    const row = card.type === 'contract' ? card.fields[0] : undefined;
    expect(row).toMatchObject({ type: 'boolean', nullable: true, status: 'changed', was: 'string' });
  });

  test('rows the AI added have no was; a person editing clears it', () => {
    const b = emptyBoard();
    run(b, [home(['a: string'])], 'human');
    run(b, [home(['a: number', 'b: string'])], 'ai');
    const fields = () => (b.cards[0] as { fields: Array<Record<string, unknown>> }).fields;
    expect(fields()[1]).toEqual({ name: 'b', type: 'string', nullable: false, status: 'new' });
    run(b, [home(['a: Date'])], 'human');
    expect(fields()[0]!.was).toBeUndefined();
  });

  test('screen elements remember their old description', () => {
    const b = emptyBoard();
    run(
      b,
      [{ op: 'upsertScreen', name: 'Home', elements: [{ name: 'title', description: 'Hello' }] }],
      'human',
    );
    run(
      b,
      [{ op: 'upsertScreen', name: 'Home', elements: [{ name: 'title', description: 'Hi there' }] }],
      'ai',
    );
    expect(b.cards[0]).toMatchObject({ elements: [{ name: 'title', status: 'changed', was: 'Hello' }] });
  });
});

describe('acceptChanges', () => {
  function reviewed() {
    const b = emptyBoard();
    run(
      b,
      [
        home(['title: string', 'old: string']),
        { op: 'upsertScreen', name: 'Home', elements: ['titleLabel', 'oldLabel'] },
        { op: 'link', from: 'c1.old', to: 's1.oldLabel', type: 'displays' },
        { op: 'upsertState', name: 'legacyStore', keys: ['x'] },
      ],
      'human',
    );
    run(
      b,
      [
        home(['title: number'], 'replace'),
        { op: 'upsertScreen', name: 'Home', elements: ['titleLabel', 'subtitleLabel'], mode: 'replace' },
        { op: 'link', from: 'c1.title', to: 's1.titleLabel', type: 'displays' },
        { op: 'removeCard', cardId: 'legacyStore' },
        { op: 'addNote', text: 'Check copy', on: 's1' },
      ],
      'ai',
    );
    return b;
  }

  test('accepting everything deletes removed items and clears every badge', () => {
    const b = reviewed();
    expect(b.cards.find((c) => c.id === 'st1')?.status).toBe('removed');
    const r = run(b, [{ op: 'acceptChanges' }], 'human');
    expect(r[0]!.message).toMatch(/Accepted \d+ changes/);
    expect(b.cards.map((c) => c.id)).toEqual(['c1', 's1']);
    expect(JSON.stringify(b)).not.toMatch(/"status"|"was"/);
    expect(b.cards[0]).toMatchObject({ fields: [{ name: 'title', type: 'number' }] });
    expect(b.links.map((l) => l.from)).toEqual(['c1.title']);
    expect(validateBoard(b)).toEqual([]);
  });

  test('accepting one card leaves the rest for review', () => {
    const b = reviewed();
    run(b, [{ op: 'acceptChanges', ids: ['c1'] }], 'human');
    expect(b.cards[0]!.status).toBeUndefined();
    expect(b.cards.find((c) => c.id === 's1')?.status).toBe('changed');
    expect(b.notes[0]!.status).toBe('new');
    expect(validateBoard(b)).toEqual([]);
  });

  test('unknown ids are refused', () => {
    expect(() => run(reviewed(), [{ op: 'acceptChanges', ids: ['zz9'] }], 'human')).toThrow(/zz9/);
  });
});

describe('store: change sets for review', () => {
  let root: string;
  let store: BoardStore;
  beforeEach(async () => {
    root = await mkdtemp(join(tmpdir(), 'lb-review-'));
    store = await BoardStore.open(root, {
      init: true,
      debounceMs: 5,
      now: () => new Date('2026-12-07T10:00:00Z'),
    });
  });
  afterEach(async () => {
    await store.close();
    await rm(root, { recursive: true, force: true });
  });

  test('lists change sets with summaries; accept all marks them reviewed', async () => {
    const { id } = await store.create({ title: 'Visa' });
    const { changeset } = store.beginChangeset(id, 'Add home', 'claude-code');
    await store.apply(id, 'ai', [home(['title: string'])]);
    store.endChangeset(changeset.id);
    let list = await store.listChangesets(id);
    expect(list).toHaveLength(1);
    expect(list[0]).toMatchObject({
      open: false,
      summary: { counts: { new: 1 } },
      changeset: { client: 'claude-code' },
    });
    expect(list[0]!.changeset.reviewedAt).toBeUndefined();

    await store.acceptChanges(id);
    expect(store.get(id).board.cards[0]!.status).toBeUndefined();
    list = await store.listChangesets(id);
    expect(list[0]!.changeset.reviewedAt).toBe('2026-12-07T10:00:00.000Z');
    await store.flush();
    await store.close();
    store = await BoardStore.open(root, { debounceMs: 5 });
    expect((await store.listChangesets(id))[0]!.changeset.reviewedAt).toBeDefined();
  });

  test('accept all closes the open change set; the next AI write starts a fresh one', async () => {
    const { id } = await store.create({ title: 'Visa' });
    const { changeset } = store.beginChangeset(id, 'Add home', 'claude-code');
    await store.apply(id, 'ai', [home(['title: string'])]);
    await store.acceptChanges(id);
    expect(store.openChangeset(id)).toBeUndefined();
    // The agent ends its task afterwards: it still gets the summary, not an error.
    expect(store.endChangeset(changeset.id).counts.new).toBe(1);

    await store.apply(id, 'ai', [home(['title: number'])]);
    const [latest] = await store.listChangesets(id);
    expect(latest).toMatchObject({ open: true, summary: { counts: { new: 0, changed: 1 } } });
  });
});
