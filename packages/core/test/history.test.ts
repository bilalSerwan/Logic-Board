import { describe, expect, test } from 'vitest';
import { compareVersions, type Board } from '../src/index.js';

const board = (cards: unknown[], notes: unknown[] = []): Board =>
  ({
    schemaVersion: 1,
    id: 'b',
    title: 'B',
    archived: false,
    cards,
    links: [],
    notes,
    seq: {},
    createdAt: '2026-12-07T10:00:00.000Z',
    updatedAt: '2026-12-07T10:00:00.000Z',
  }) as unknown as Board;

const contract = (fields: unknown[], status?: string) => ({
  id: 'c1',
  type: 'contract',
  method: 'GET',
  endpoint: '/home',
  fields,
  ...(status ? { status } : {}),
});
const rule = { id: 'r1', type: 'rule', text: 'Show subtitle when on' };

describe('compareVersions', () => {
  test('the first version has no badges', () => {
    const d = compareVersions(undefined, board([contract([{ name: 'a', type: 'string' }])]));
    expect(d.counts).toEqual({ new: 0, changed: 0, removed: 0 });
    expect(d.board.cards[0]!.status).toBeUndefined();
  });

  test('new, changed (with rows) and removed against the previous version', () => {
    const before = board([contract([{ name: 'a', type: 'string' }]), rule]);
    const after = board(
      [
        contract([
          { name: 'a', type: 'number' },
          { name: 'b', type: 'string' },
        ]),
        { ...rule, id: 'r2' },
      ],
      [{ id: 'n1', text: 'Why?', assignee: 'human', resolved: false }],
    );
    const d = compareVersions(before, after);
    expect(d.counts).toEqual({ new: 2, changed: 1, removed: 1 });
    const c = d.board.cards[0] as unknown as {
      status: string;
      fields: Array<{ name: string; status?: string }>;
    };
    expect(c.status).toBe('changed');
    expect(c.fields.map((f) => f.status)).toEqual(['changed', 'new']);
    expect(d.board.cards[1]!.status).toBe('new');
    expect(d.removed).toEqual(['rule Show subtitle when on']);
  });

  test('review statuses saved in a version are not mistaken for changes', () => {
    const before = board([contract([{ name: 'a', type: 'string' }])]);
    const after = board([contract([{ name: 'a', type: 'string', status: 'new' }], 'changed')]);
    const d = compareVersions(before, after);
    expect(d.counts).toEqual({ new: 0, changed: 0, removed: 0 });
    expect(d.board.cards[0]!.status).toBeUndefined();
  });
});
