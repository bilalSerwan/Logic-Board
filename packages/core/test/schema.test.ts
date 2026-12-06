import { describe, expect, test } from 'vitest';
import { Board, Layout, formatZodError } from '../src/index.js';

const visa = {
  schemaVersion: 1,
  id: 'visa-auto-renew',
  title: 'Visa Card Auto Renew',
  refs: { jira: 'FL-1234', branch: 'feature/visa-auto-renew' },
  cards: [
    {
      id: 'c1',
      type: 'contract',
      method: 'GET',
      endpoint: '/home',
      fields: [
        { name: 'homeTitle', type: 'string', status: 'new' },
        { name: 'homeSubtitle', type: 'string', nullable: true, status: 'new' },
      ],
    },
    { id: 's1', type: 'screen', name: 'Home', elements: [{ name: 'titleLabel' }, { name: 'subtitleLabel' }] },
    {
      id: 'r1',
      type: 'rule',
      text: 'Show subtitle only when auto-renew is ON',
      affects: ['s1.subtitleLabel'],
    },
    {
      id: 'f1',
      type: 'function',
      name: 'useHomeHeader',
      file: 'src/home/useHomeHeader.ts',
      symbol: 'useHomeHeader',
    },
    { id: 'st1', type: 'state', name: 'cardStore', keys: [{ name: 'autoRenew', type: 'boolean' }] },
    {
      id: 'd1',
      type: 'decision',
      text: 'Keep subtitle optional',
      reason: 'Old cards have none',
      date: '2026-12-06',
    },
  ],
  links: [{ id: 'l1', from: 'c1.homeSubtitle', to: 's1.subtitleLabel', type: 'displays' }],
  notes: [{ id: 'n1', text: 'What if the card is already expired?', on: 'r1', assignee: 'ai' }],
  seq: { c: 1, s: 1, r: 1, f: 1, st: 1, d: 1, l: 1, n: 1 },
  updatedAt: '2026-12-06T19:00:00.000Z',
};

describe('schema', () => {
  test('the BRD example board parses, with defaults filled in', () => {
    const board = Board.parse(visa);
    expect(board.cards).toHaveLength(6);
    expect(board.cards[0]).toMatchObject({ fields: [{ nullable: false }, { nullable: true }] });
    expect(board.notes[0]?.resolved).toBe(false);
  });

  test('errors name the path and what was expected', () => {
    const bad = structuredClone(visa) as unknown as {
      cards: Array<Record<string, unknown>>;
      links: Array<Record<string, unknown>>;
    };
    bad.cards[0] = { ...bad.cards[0], endpoint: 'home' };
    bad.links[0] = { ...bad.links[0], from: 'homeSubtitle' };
    const result = Board.safeParse(bad);
    expect(result.success).toBe(false);
    const msg = result.success ? '' : formatZodError('board.json', result.error);
    expect(msg).toContain('board.json › cards[0].endpoint: endpoint must start with "/"');
    expect(msg).toContain('board.json › links[0].from: expected a ref like "c1" or "c1.fieldName"');
  });

  test('layout keeps unknown Excalidraw properties', () => {
    const el = {
      id: 'x',
      type: 'freedraw',
      points: [
        [0, 0],
        [1, 1],
      ],
      strokeColor: '#1e1e1e',
    };
    expect(Layout.parse({ schemaVersion: 1, free: [el] }).free[0]).toEqual(el);
  });
});
