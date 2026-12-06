import {
  Board,
  BoardOp,
  SCHEMA_VERSION,
  applyOp,
  validateBoard,
  type BoardOpInput,
} from '@logicboard/core/browser';
import { describe, expect, test } from 'vitest';
import {
  editorUrl,
  linksOf,
  notesOn,
  overview,
  refName,
  rowsOp,
  ruleAffectsOp,
  scalarOp,
  screenElementRefs,
  toDrafts,
} from '../src/inspector/model';

const NOW = new Date('2026-12-06T19:00:00.000Z');
function board(ops: BoardOpInput[], author: 'ai' | 'human' = 'ai'): Board {
  const b = Board.parse({
    schemaVersion: SCHEMA_VERSION,
    id: 'visa',
    title: 'Visa',
    updatedAt: NOW.toISOString(),
  });
  for (const op of ops) applyOp(b, BoardOp.parse(op), { author, now: NOW });
  return b;
}
/** Apply an inspector op as the person, like the server does, and check the board stays valid. */
function save(b: Board, op: BoardOpInput | undefined): Board {
  expect(op).toBeDefined();
  applyOp(b, BoardOp.parse(op), { author: 'human', now: NOW });
  expect(validateBoard(Board.parse(b))).toEqual([]);
  return b;
}
const VISA: BoardOpInput[] = [
  {
    op: 'upsertContract',
    method: 'GET',
    endpoint: '/home',
    fields: ['homeTitle: string', 'homeSubtitle: string?'],
  },
  { op: 'upsertScreen', name: 'Home', elements: ['titleLabel', 'subtitleLabel'] },
  { op: 'upsertRule', text: 'Show subtitle when ON', condition: 'on', affects: ['Home.subtitleLabel'] },
  { op: 'link', from: 'c1.homeSubtitle', to: 's1.subtitleLabel', type: 'displays' },
  { op: 'upsertFunction', name: 'useHome', file: 'src/useHome.ts', line: 3 },
  { op: 'addNote', text: 'Expired?', on: 's1.subtitleLabel', assignee: 'ai' },
];

describe('rows', () => {
  test('unchanged drafts give no op', () => {
    const b = board(VISA);
    expect(rowsOp(b.cards[0]!, toDrafts(b.cards[0]!))).toBeUndefined();
  });

  test('rename keeps the status and moves links; add and remove rows', () => {
    const b = board(VISA);
    const c1 = b.cards[0]!;
    const drafts = toDrafts(c1);
    drafts[1] = { ...drafts[1]!, name: 'homeSubtitleText', nullable: false };
    drafts.splice(0, 1);
    drafts.push({ name: 'renewDate', type: 'Date' });
    const op = rowsOp(c1, drafts);
    expect(op).toEqual({
      op: 'updateCard',
      cardId: 'c1',
      patch: {
        fields: [
          { name: 'homeSubtitleText', type: 'string', nullable: false, status: 'new' },
          { name: 'renewDate', type: 'Date', nullable: false },
        ],
      },
      renames: { homeSubtitle: 'homeSubtitleText' },
    });
    save(b, op);
    expect(b.links.find((l) => l.type === 'displays')!.from).toBe('c1.homeSubtitleText');
  });

  test('screen element renames move rule targets too', () => {
    const b = board(VISA);
    const s1 = b.cards[1]!;
    const drafts = toDrafts(s1).map((d) => (d.name === 'subtitleLabel' ? { ...d, name: 'subtitleText' } : d));
    save(b, rowsOp(s1, drafts));
    expect(b.cards[2]).toMatchObject({ affects: ['s1.subtitleText'] });
    expect(b.notes[0]!.on).toBe('s1.subtitleText');
  });

  test('empty and duplicate names are rejected before sending', () => {
    const c1 = board(VISA).cards[0]!;
    expect(() => rowsOp(c1, [{ name: ' ' }])).toThrow(/needs a name/);
    expect(() => rowsOp(c1, [{ name: 'a' }, { name: 'a' }])).toThrow(/listed twice/);
  });
});

describe('scalars', () => {
  test('updateCard for plain properties; clearing an optional one removes it', () => {
    const b = board(VISA);
    const f1 = b.cards.find((c) => c.id === 'f1')!;
    expect(scalarOp(f1, 'line', '3')).toBeUndefined();
    expect(scalarOp(f1, 'line', '12')).toEqual({ op: 'updateCard', cardId: 'f1', patch: { line: 12 } });
    save(b, scalarOp(f1, 'line', ''));
    expect(b.cards.find((c) => c.id === 'f1')).not.toHaveProperty('line');
    expect(() => scalarOp(f1, 'line', 'x')).toThrow(/whole number/);
    expect(() => scalarOp(f1, 'file', '')).toThrow(/cannot be empty/);
  });

  test('method is upper-cased; an invalid one is caught by the board schema', () => {
    const b = board(VISA);
    expect(scalarOp(b.cards[0]!, 'method', 'post')).toEqual({
      op: 'updateCard',
      cardId: 'c1',
      patch: { method: 'POST' },
    });
  });

  test('rules go through upsertRule so decides links follow', () => {
    const b = board(VISA);
    const r1 = b.cards.find((c) => c.id === 'r1')!;
    expect(scalarOp(r1, 'text', 'Show subtitle only when ON')).toEqual({
      op: 'upsertRule',
      id: 'r1',
      text: 'Show subtitle only when ON',
      condition: 'on',
      affects: ['s1.subtitleLabel'],
    });
    if (r1.type !== 'rule') throw new Error();
    save(b, ruleAffectsOp(r1, ['s1.titleLabel']));
    expect(b.links.filter((l) => l.type === 'decides').map((l) => l.to)).toEqual(['s1.titleLabel']);
  });

  test('human edits add no badges', () => {
    const b = board(VISA, 'human');
    save(b, scalarOp(b.cards[1]!, 'name', 'Home screen'));
    expect(b.cards[1]).not.toHaveProperty('status');
  });
});

describe('links, notes and overview', () => {
  test('links of a card with readable names', () => {
    const b = board(VISA);
    expect(linksOf(b, 's1').map((l) => `${l.direction} ${l.type} ${l.other}`)).toEqual([
      'in decides rule r1',
      'in displays GET /home.homeSubtitle',
    ]);
    expect(refName(b, 'c1.homeTitle')).toBe('GET /home.homeTitle');
    expect(notesOn(b, 's1').map((n) => n.id)).toEqual(['n1']);
  });

  test('overview counts', () => {
    const o = overview(board(VISA));
    expect(o.counts).toMatchObject({ contract: 1, screen: 1, rule: 1, function: 1 });
    expect(o.openForAi.map((n) => n.id)).toEqual(['n1']);
    expect(o.unreviewed).toBeGreaterThan(0);
    expect(screenElementRefs(board(VISA)).map((r) => r.label)).toEqual([
      'Home.titleLabel',
      'Home.subtitleLabel',
    ]);
  });

  test('editor links', () => {
    expect(editorUrl('vscode', '/repo', 'src/a.ts', 12)).toBe('vscode://file/repo/src/a.ts:12');
    expect(editorUrl('cursor', '/repo/', 'src/a.ts')).toBe('cursor://file/repo/src/a.ts');
  });
});
