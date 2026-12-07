import { describe, expect, test } from 'vitest';
import {
  Layout,
  SCHEMA_VERSION,
  autoLayout,
  cardGeometry,
  laneOf,
  lineCount,
  type Board,
  type Position,
} from '../src/index.js';
import { emptyBoard, run, visaBoard } from './fixtures.js';

const emptyLayout = (positions: Record<string, Partial<Position>> = {}) =>
  Layout.parse({ schemaVersion: SCHEMA_VERSION, positions });

function assertNoOverlaps(positions: Record<string, Position>) {
  const rects = Object.entries(positions);
  for (let i = 0; i < rects.length; i++) {
    for (let j = i + 1; j < rects.length; j++) {
      const [ia, a] = rects[i]!;
      const [ib, b] = rects[j]!;
      const hit = a.x < b.x + b.w! && b.x < a.x + a.w! && a.y < b.y + b.h! && b.y < a.y + a.h!;
      expect(hit, `${ia} overlaps ${ib}`).toBe(false);
    }
  }
}

function fullBoard(): Board {
  const b = visaBoard();
  run(b, [
    { op: 'upsertState', name: 'cardStore', keys: ['autoRenew: boolean', 'expiresAt: Date'] },
    { op: 'upsertFunction', name: 'useHomeHeader', file: 'src/home/useHomeHeader.ts' },
    { op: 'upsertScreen', name: 'Settings', elements: ['renewToggle', 'saveButton'] },
    {
      op: 'upsertContract',
      method: 'PUT',
      endpoint: '/cards/:id/auto-renew',
      fields: ['autoRenew: boolean'],
    },
    {
      op: 'addDecision',
      text: 'Hide, do not remove, the subtitle',
      reason: 'Keeps the header height stable',
    },
    { op: 'link', from: 'Home', to: 'useHomeHeader', type: 'calls' },
    { op: 'link', from: 'useHomeHeader', to: 'GET /home', type: 'uses' },
    { op: 'link', from: 'useHomeHeader', to: 'cardStore', type: 'uses' },
    { op: 'addNote', text: 'What if the card is expired?', on: 'Home.subtitleLabel' },
    { op: 'addNote', text: 'Loose idea' },
  ]);
  return b;
}

describe('metrics', () => {
  test('lineCount wraps words and caps', () => {
    expect(lineCount(undefined, 10, 3)).toBe(0);
    expect(lineCount('short', 10, 3)).toBe(1);
    expect(lineCount('one two three four', 10, 5)).toBe(2);
    expect(lineCount('a '.repeat(100), 10, 3)).toBe(3);
  });

  test('contract rows line up under the header', () => {
    const b = visaBoard();
    const g = cardGeometry(b.cards[0]!);
    expect(g.w).toBe(260);
    expect(g.rows.map((r) => [r.name, r.y])).toEqual([
      ['homeTitle', 42],
      ['homeSubtitle', 70],
    ]);
    expect(g.h).toBe(42 + 2 * 28 + 12);
  });

  test('screens are phone frames at least 200 × 434', () => {
    const g = cardGeometry(visaBoard().cards.find((c) => c.type === 'screen')!);
    expect([g.w, g.h]).toEqual([200, 434]);
  });
});

describe('auto-layout', () => {
  test('lanes: contracts/state, then logic, then screens', async () => {
    const b = fullBoard();
    const pos = await autoLayout(b, emptyLayout());
    const xs = (lane: number) => new Set(b.cards.filter((c) => laneOf(c) === lane).map((c) => pos[c.id]!.x));
    expect([...xs(0)]).toEqual([0]);
    expect([...xs(1)]).toEqual([380]);
    expect([...xs(2)]).toEqual([760]);
    // Every card and note has a position with a size.
    for (const id of [...b.cards.map((c) => c.id), ...b.notes.map((n) => n.id)])
      expect(pos[id]).toMatchObject({ w: expect.any(Number), h: expect.any(Number), pinned: false });
  });

  test('no overlaps', async () => {
    assertNoOverlaps(await autoLayout(fullBoard(), emptyLayout()));
  });

  test('a note sits under its card; a loose note after the lanes', async () => {
    const b = fullBoard();
    const pos = await autoLayout(b, emptyLayout());
    const s1 = pos.s1!;
    expect(pos.n1!.x).toBe(s1.x + 24);
    expect(pos.n1!.y).toBeGreaterThan(s1.y + s1.h!);
    expect(pos.n2!.x).toBeGreaterThan(760 + 200);
  });

  test('same input gives the same output', async () => {
    const b = fullBoard();
    expect(await autoLayout(b, emptyLayout())).toEqual(await autoLayout(structuredClone(b), emptyLayout()));
  });

  test('pinned cards keep their place; others move out of their way', async () => {
    const b = fullBoard();
    const first = await autoLayout(b, emptyLayout());
    // Pin the contract where another lane-0 card would go.
    const second = await autoLayout(b, emptyLayout({ st1: { ...first.c1!, pinned: true } }));
    expect(second.st1).toEqual({ ...first.c1!, w: second.st1!.w, h: second.st1!.h, pinned: true });
    assertNoOverlaps(second);
  });

  test('adding a card does not move pinned cards; unpinAll re-lays them', async () => {
    const b = fullBoard();
    const pins = { s1: { x: 1200, y: 600, pinned: true }, c1: { x: -400, y: 900, pinned: true } };
    run(b, { op: 'upsertScreen', name: 'Profile', elements: ['avatar'] });
    const pos = await autoLayout(b, emptyLayout(pins));
    expect(pos.s1).toMatchObject(pins.s1);
    expect(pos.c1).toMatchObject(pins.c1);
    const all = await autoLayout(b, emptyLayout(pins), { unpinAll: true });
    expect(all.s1).toMatchObject({ x: 760, pinned: false });
  });

  test('cards are ordered so arrows do not cross', async () => {
    const b = emptyBoard();
    run(b, [
      { op: 'upsertContract', method: 'GET', endpoint: '/a', fields: ['x: string'] },
      { op: 'upsertContract', method: 'GET', endpoint: '/b', fields: ['y: string'] },
      { op: 'upsertScreen', name: 'A', elements: ['xLabel'] },
      { op: 'upsertScreen', name: 'B', elements: ['yLabel'] },
      // Crosswise in model order: /a → B, /b → A.
      { op: 'link', from: 'c1.x', to: 's2.yLabel', type: 'displays' },
      { op: 'link', from: 'c2.y', to: 's1.xLabel', type: 'displays' },
    ]);
    const pos = await autoLayout(b, emptyLayout());
    expect(Math.sign(pos.c1!.y - pos.c2!.y)).toBe(Math.sign(pos.s2!.y - pos.s1!.y));
  });

  test('an arrow from a contract straight to a screen does not cross the logic lane', async () => {
    const b = emptyBoard();
    run(b, [
      { op: 'upsertContract', method: 'GET', endpoint: '/home', fields: ['title: string', 'sub: string'] },
      { op: 'upsertScreen', name: 'Home', elements: ['titleLabel', 'subLabel'] },
      { op: 'upsertFunction', name: 'useHome', file: 'src/useHome.ts' },
      { op: 'upsertRule', text: 'Show sub when ON', affects: ['Home.subLabel'] },
      { op: 'link', from: 'c1.title', to: 's1.titleLabel', type: 'displays' },
      { op: 'link', from: 'c1.sub', to: 's1.subLabel', type: 'displays' },
      { op: 'link', from: 'useHome', to: 'GET /home', type: 'uses' },
    ]);
    const pos = await autoLayout(b, emptyLayout());
    const rowY = (id: string, row: string) => {
      const card = b.cards.find((c) => c.id === id)!;
      return pos[id]!.y + cardGeometry(card).rows.find((r) => r.name === row)!.y + 14;
    };
    // Rows that display each other line up, so the arrows are straight.
    expect(rowY('c1', 'title')).toBe(rowY('s1', 'titleLabel'));
    // The logic cards sit below both arrows.
    const lowest = Math.max(rowY('c1', 'sub'), rowY('s1', 'subLabel'));
    for (const id of ['f1', 'r1']) expect(pos[id]!.y, id).toBeGreaterThan(lowest);
  });

  test('cards without links go to the bottom of their lane', async () => {
    const b = fullBoard();
    const pos = await autoLayout(b, emptyLayout());
    const decision = b.cards.find((c) => c.type === 'decision')!.id;
    const logic = b.cards.filter((c) => laneOf(c) === 1 && c.id !== decision);
    for (const c of logic) expect(pos[decision]!.y).toBeGreaterThan(pos[c.id]!.y);
  });

  test('an empty board has no positions', async () => {
    expect(await autoLayout(emptyBoard(), emptyLayout())).toEqual({});
  });
});
