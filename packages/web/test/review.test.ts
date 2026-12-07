import { BoardOp, Board, Layout, SCHEMA_VERSION, applyOp, type BoardOpInput } from '@logicboard/core/browser';
import { describe, expect, test } from 'vitest';
import { acceptIdsFor, rowChanges, touchedItems, unreviewedCount } from '../src/inspector/review';

const NOW = new Date('2026-12-07T10:00:00.000Z');

function apply(b: Board, ops: BoardOpInput[], author: 'ai' | 'human') {
  for (const op of ops) applyOp(b, BoardOp.parse(op), { author, now: NOW });
}

function reviewed() {
  const b = Board.parse({ schemaVersion: SCHEMA_VERSION, id: 'v', title: 'V', updatedAt: NOW.toISOString() });
  apply(
    b,
    [
      { op: 'upsertContract', method: 'GET', endpoint: '/home', fields: ['title: string', 'old: string'] },
      { op: 'upsertScreen', name: 'Home', elements: ['titleLabel'] },
      { op: 'upsertState', name: 'store', keys: ['x'] },
    ],
    'human',
  );
  apply(
    b,
    [
      {
        op: 'upsertContract',
        method: 'GET',
        endpoint: '/home',
        fields: ['title: number', 'sub: string?'],
        mode: 'replace',
      },
      { op: 'link', from: 'c1.title', to: 's1.titleLabel', type: 'displays' },
      { op: 'addNote', text: 'Copy?', on: 's1' },
      { op: 'addNote', text: 'Loose question' },
    ],
    'ai',
  );
  const layout = Layout.parse({
    schemaVersion: SCHEMA_VERSION,
    positions: {
      c1: { x: 760, y: 0 },
      s1: { x: 0, y: 200 },
      st1: { x: 760, y: 300 },
      n1: { x: 0, y: 0 },
      n2: { x: 380, y: 0 },
    },
  });
  return { b, layout };
}

describe('review helpers', () => {
  test('row changes carry was → now', () => {
    const { b } = reviewed();
    expect(rowChanges(b.cards[0]!)).toEqual([
      { name: 'title', kind: 'changed', was: 'string', now: 'number' },
      { name: 'old', kind: 'removed', now: 'string' },
      { name: 'sub', kind: 'new', now: 'string?' },
    ]);
  });

  test('touched items: left lane first, top to bottom; untouched cards are skipped', () => {
    const { b, layout } = reviewed();
    expect(touchedItems(b, layout)).toEqual(['s1', 'n2', 'c1']);
  });

  test('accepting one card takes its unreviewed links and notes along', () => {
    const { b } = reviewed();
    expect(acceptIdsFor(b, 's1')).toEqual(['s1', b.links[0]!.id, 'n1']);
    expect(unreviewedCount(b)).toBeGreaterThan(4);
  });
});
