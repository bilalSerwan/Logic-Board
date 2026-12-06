import { describe, expect, test } from 'vitest';
import {
  LogicBoardError,
  parseField,
  type ContractCard,
  type RuleCard,
  type ScreenCard,
} from '../src/index.js';
import { emptyBoard, run, visaBoard } from './fixtures.js';

const contract = (b: ReturnType<typeof emptyBoard>, id = 'c1') =>
  b.cards.find((c) => c.id === id) as ContractCard;

function expectError(fn: () => unknown, code: string, text: string | RegExp) {
  try {
    fn();
  } catch (err) {
    expect(err).toBeInstanceOf(LogicBoardError);
    expect((err as LogicBoardError).code).toBe(code);
    expect((err as Error).message).toMatch(text);
    return;
  }
  throw new Error('expected an error');
}

describe('field shorthand', () => {
  test.each([
    ['homeTitle: string', { name: 'homeTitle', type: 'string', nullable: false }],
    ['homeSubtitle: string?', { name: 'homeSubtitle', type: 'string', nullable: true }],
    ['homeSubtitle?: string', { name: 'homeSubtitle', type: 'string', nullable: true }],
    ['renewDate: string | null', { name: 'renewDate', type: 'string', nullable: true }],
    ['x: null | Date', { name: 'x', type: 'Date', nullable: true }],
    ['bare', { name: 'bare', type: 'unknown', nullable: false }],
  ])('%s', (input, expected) => expect(parseField(input)).toEqual(expected));

  test('object form keeps description; "| null" in type sets nullable', () => {
    expect(parseField({ name: 'a', type: 'number | null', description: 'd' })).toEqual({
      name: 'a',
      type: 'number',
      nullable: true,
      description: 'd',
    });
  });

  test('a field without a name is rejected', () =>
    expectError(() => parseField(': string'), 'INVALID', /no name/));
});

describe('upsertContract', () => {
  test('creates a card with new fields', () => {
    const b = emptyBoard();
    const [r] = run(b, {
      op: 'upsertContract',
      method: 'get',
      endpoint: 'home',
      fields: ['homeTitle: string'],
    });
    expect(r).toMatchObject({ cardId: 'c1', created: true, diff: { added: ['homeTitle'] } });
    expect(r!.message).toMatch(/Created contract c1 GET \/home/);
    expect(contract(b)).toMatchObject({
      method: 'GET',
      endpoint: '/home',
      status: 'new',
      fields: [{ name: 'homeTitle', status: 'new' }],
    });
  });

  test('natural key: same method + endpoint never duplicates', () => {
    const b = emptyBoard();
    run(b, { op: 'upsertContract', method: 'GET', endpoint: '/home', fields: ['homeTitle: string'] });
    const [r] = run(b, {
      op: 'upsertContract',
      method: 'GET',
      endpoint: '/home',
      fields: ['homeTitle: string'],
    });
    expect(b.cards).toHaveLength(1);
    expect(r).toMatchObject({ created: false, message: expect.stringMatching(/already up to date/) });
  });

  test('merge adds and changes; reports a diff with the old value', () => {
    const b = emptyBoard();
    run(
      b,
      {
        op: 'upsertContract',
        method: 'GET',
        endpoint: '/home',
        fields: ['homeTitle: string', 'renewDate: string'],
      },
      'human',
    );
    const [r] = run(b, {
      op: 'upsertContract',
      method: 'GET',
      endpoint: '/home',
      fields: ['homeSubtitle: string?', 'renewDate: Date'],
    });
    expect(r!.diff).toEqual({
      added: ['homeSubtitle'],
      changed: [{ name: 'renewDate', was: { name: 'renewDate', type: 'string', nullable: false } }],
      removed: [],
    });
    const c = contract(b);
    expect(c.status).toBe('changed');
    expect(c.fields.map((f) => [f.name, f.status])).toEqual([
      ['homeTitle', undefined],
      ['renewDate', 'changed'],
      ['homeSubtitle', 'new'],
    ]);
  });

  test('replace marks unlisted fields removed (AI) or deletes them (human)', () => {
    const b = emptyBoard();
    run(
      b,
      { op: 'upsertContract', method: 'GET', endpoint: '/home', fields: ['a: string', 'b: string'] },
      'human',
    );
    const [r] = run(b, {
      op: 'upsertContract',
      method: 'GET',
      endpoint: '/home',
      fields: ['a: string'],
      mode: 'replace',
    });
    expect(r!.diff!.removed).toEqual(['b']);
    expect(contract(b).fields.find((f) => f.name === 'b')?.status).toBe('removed');

    const h = emptyBoard();
    run(
      h,
      { op: 'upsertContract', method: 'GET', endpoint: '/home', fields: ['a: string', 'b: string'] },
      'human',
    );
    run(
      h,
      { op: 'upsertContract', method: 'GET', endpoint: '/home', fields: ['a: string'], mode: 'replace' },
      'human',
    );
    expect(contract(h).fields.map((f) => f.name)).toEqual(['a']);
  });

  test('a field still "new" stays new when changed again', () => {
    const b = emptyBoard();
    run(b, { op: 'upsertContract', method: 'GET', endpoint: '/home', fields: ['a: string'] });
    run(b, { op: 'upsertContract', method: 'GET', endpoint: '/home', fields: ['a: number'] });
    expect(contract(b).fields[0]).toMatchObject({ type: 'number', status: 'new' });
    expect(contract(b).status).toBe('new');
  });

  test('human edits never set statuses (decision 6)', () => {
    const b = visaBoard('human');
    expect(JSON.stringify(b)).not.toMatch(/"status"/);
  });

  test('invalid: bad method, duplicate field', () => {
    expectError(
      () => run(emptyBoard(), { op: 'upsertContract', method: 'FETCH', endpoint: '/x' }),
      'INVALID',
      /not one of GET/,
    );
    expectError(
      () =>
        run(emptyBoard(), {
          op: 'upsertContract',
          method: 'GET',
          endpoint: '/x',
          fields: ['a: string', 'a: number'],
        }),
      'INVALID',
      /listed twice/,
    );
  });
});

describe('upsertScreen / upsertState / upsertFunction', () => {
  test('screen by name, merge rows', () => {
    const b = emptyBoard();
    run(b, { op: 'upsertScreen', name: 'Home', elements: ['titleLabel'] });
    const [r] = run(b, {
      op: 'upsertScreen',
      name: 'Home',
      elements: ['titleLabel', { name: 'renewToggle', description: 'Switch' }],
    });
    expect(b.cards).toHaveLength(1);
    expect(r!.diff!.added).toEqual(['renewToggle']);
    expect((b.cards[0] as ScreenCard).elements[1]).toMatchObject({
      name: 'renewToggle',
      description: 'Switch',
    });
  });

  test('state keys accept "name: type"', () => {
    const b = emptyBoard();
    const [r] = run(b, { op: 'upsertState', name: 'cardStore', keys: ['autoRenew: boolean', 'expiresAt'] });
    expect(r!.cardId).toBe('st1');
    expect(b.cards[0]).toMatchObject({
      type: 'state',
      keys: [{ name: 'autoRenew', type: 'boolean' }, { name: 'expiresAt' }],
    });
    expectError(
      () => run(b, { op: 'upsertState', name: 'x', keys: ['a', 'a'] }),
      'INVALID',
      /Key "a" is listed twice/,
    );
  });

  test('function matches on file + symbol; ./ is stripped', () => {
    const b = emptyBoard();
    run(b, { op: 'upsertFunction', name: 'useHomeHeader', file: './src/home/useHomeHeader.ts', line: 3 });
    const [r] = run(b, {
      op: 'upsertFunction',
      name: 'useHomeHeader',
      file: 'src/home/useHomeHeader.ts',
      line: 9,
    });
    expect(b.cards).toHaveLength(1);
    expect(r).toMatchObject({ created: false });
    expect(b.cards[0]).toMatchObject({ symbol: 'useHomeHeader', file: 'src/home/useHomeHeader.ts', line: 9 });
    run(b, { op: 'upsertFunction', name: 'useHomeHeader', file: 'src/other.ts' });
    expect(b.cards).toHaveLength(2);
  });

  test('invalid: empty screen name', () => {
    expect(() => run(emptyBoard(), { op: 'upsertScreen', name: '' })).toThrow();
  });
});

describe('rules', () => {
  test('affects creates decides links; matching by exact text', () => {
    const b = visaBoard();
    const rule = b.cards.find((c) => c.type === 'rule') as RuleCard;
    expect(rule.affects).toEqual(['s1.subtitleLabel']);
    expect(b.links.filter((l) => l.type === 'decides')).toEqual([
      expect.objectContaining({ from: 'r1', to: 's1.subtitleLabel', status: 'new' }),
    ]);
    run(b, {
      op: 'upsertRule',
      text: 'Show subtitle only when auto-renew is ON',
      affects: ['s1.titleLabel'],
    });
    expect(b.cards.filter((c) => c.type === 'rule')).toHaveLength(1);
    // The old decides link was new, so it is deleted; the new one replaces it.
    expect(b.links.filter((l) => l.type === 'decides').map((l) => l.to)).toEqual(['s1.titleLabel']);
  });

  test('update by id keeps the condition unless given', () => {
    const b = visaBoard();
    run(b, {
      op: 'upsertRule',
      id: 'r1',
      text: 'Subtitle shows when auto-renew is ON',
      affects: ['Home.subtitleLabel'],
    });
    expect(b.cards.find((c) => c.id === 'r1')).toMatchObject({
      text: 'Subtitle shows when auto-renew is ON',
      condition: 'card.autoRenew === true',
    });
  });

  test('invalid: affects must be a screen element; unknown id', () => {
    const b = visaBoard();
    expectError(
      () => run(b, { op: 'upsertRule', text: 'x', affects: ['c1.homeTitle'] }),
      'INVALID',
      /contract card/,
    );
    expectError(() => run(b, { op: 'upsertRule', id: 'r9', text: 'x' }), 'NOT_FOUND', /r9/);
  });
});

describe('links', () => {
  test('friendly refs resolve and the same link is not added twice', () => {
    const b = visaBoard();
    expect(b.links.filter((l) => l.type === 'displays').map((l) => `${l.from}->${l.to}`)).toEqual([
      'c1.homeTitle->s1.titleLabel',
      'c1.homeSubtitle->s1.subtitleLabel',
    ]);
    const [r] = run(b, { op: 'link', from: 'c1.homeTitle', to: 's1.titleLabel', type: 'displays' });
    expect(r).toMatchObject({ created: false });
  });

  test('direction is checked', () => {
    const b = visaBoard();
    expectError(
      () => run(b, { op: 'link', from: 's1.titleLabel', to: 'c1.homeTitle', type: 'displays' }),
      'INVALID',
      /contract field → screen element.*got screen s1 → contract c1/,
    );
    run(b, { op: 'upsertFunction', name: 'useHome', file: 'src/useHome.ts' });
    run(b, [
      { op: 'link', from: 's1', to: 'f1', type: 'calls' },
      { op: 'link', from: 'f1', to: 'GET /home', type: 'uses' },
    ]);
    expectError(
      () => run(b, { op: 'link', from: 'f1', to: 's1', type: 'uses' }),
      'INVALID',
      /function → contract or state/,
    );
  });

  test('a decides link via link() also updates the rule', () => {
    const b = visaBoard();
    run(b, { op: 'link', from: 'r1', to: 'Home.titleLabel', type: 'decides' });
    expect((b.cards.find((c) => c.id === 'r1') as RuleCard).affects).toEqual([
      's1.subtitleLabel',
      's1.titleLabel',
    ]);
  });

  test('unlink: AI marks reviewed links removed, deletes new ones', () => {
    const b = visaBoard('human');
    run(b, { op: 'unlink', linkId: 'l2' });
    expect(b.links.find((l) => l.id === 'l2')?.status).toBe('removed');
    const n = visaBoard();
    run(n, { op: 'unlink', linkId: 'l2' });
    expect(n.links.find((l) => l.id === 'l2')).toBeUndefined();
    expectError(() => run(n, { op: 'unlink', linkId: 'l99' }), 'NOT_FOUND', /Links: l1/);
  });

  test('note-on attaches a note', () => {
    const b = visaBoard();
    run(b, [
      { op: 'addNote', text: 'What if expired?' },
      { op: 'link', from: 'n1', to: 'Home', type: 'note-on' },
    ]);
    expect(b.notes[0]!.on).toBe('s1');
  });
});

describe('notes and decisions', () => {
  test('add, answer, update and remove a note', () => {
    const b = visaBoard();
    const [r] = run(b, { op: 'addNote', text: 'Hide when card expired?', on: 'Home.subtitleLabel' });
    expect(r).toMatchObject({ noteId: 'n1' });
    expect(b.notes[0]).toMatchObject({
      on: 's1.subtitleLabel',
      assignee: 'human',
      resolved: false,
      status: 'new',
    });
    run(b, { op: 'answerNote', noteId: 'n1', answer: 'Yes, hide it' });
    expect(b.notes[0]).toMatchObject({ answer: 'Yes, hide it', resolved: true });
    run(b, { op: 'updateNote', noteId: 'n1', on: null, assignee: 'ai' }, 'human');
    expect(b.notes[0]!.on).toBeUndefined();
    run(b, { op: 'removeNote', noteId: 'n1' });
    expect(b.notes).toEqual([]);
    expectError(
      () => run(b, { op: 'answerNote', noteId: 'n1', answer: 'x' }),
      'NOT_FOUND',
      /Note "n1" not found/,
    );
  });

  test('decision records date and author', () => {
    const b = emptyBoard();
    run(b, { op: 'addDecision', text: 'Use Zustand', reason: 'Already in the app' });
    expect(b.cards[0]).toMatchObject({ id: 'd1', type: 'decision', date: '2026-12-06', by: 'ai' });
    expect(() => run(b, { op: 'addDecision', text: 'x', reason: '' })).toThrow();
  });
});

describe('removeCard', () => {
  test('a reviewed card is marked removed with its links; a new card is deleted outright', () => {
    const b = visaBoard('human');
    run(b, { op: 'removeCard', cardId: 'Home', reason: 'replaced' });
    expect(b.cards.find((c) => c.id === 's1')?.status).toBe('removed');
    expect(b.links.every((l) => l.status === 'removed')).toBe(true);

    const n = visaBoard();
    run(n, { op: 'removeCard', cardId: 's1' });
    expect(n.cards.map((c) => c.id)).toEqual(['c1', 'r1']);
    expect(n.links).toEqual([]);
    expect((n.cards.find((c) => c.id === 'r1') as RuleCard).affects).toEqual([]);
  });

  test('an upsert brings a removed card back as changed', () => {
    const b = visaBoard('human');
    run(b, { op: 'removeCard', cardId: 'c1' });
    run(b, { op: 'upsertContract', method: 'GET', endpoint: '/home' });
    expect(contract(b).status).toBe('changed');
  });

  test('invalid: unknown card, row ref', () => {
    expectError(
      () => run(visaBoard(), { op: 'removeCard', cardId: 'Profile' }),
      'NOT_FOUND',
      /Nothing on this board is called "Profile"/,
    );
    expectError(
      () => run(visaBoard(), { op: 'removeCard', cardId: 'c1.homeTitle' }),
      'INVALID',
      /give the card only/,
    );
  });
});

describe('updateCard (inspector)', () => {
  test('patch and row rename carry links and rule targets along', () => {
    const b = visaBoard('human');
    const s1 = b.cards.find((c) => c.id === 's1') as ScreenCard;
    const elements = s1.elements.map((e) =>
      e.name === 'subtitleLabel' ? { ...e, name: 'subtitleText' } : e,
    );
    run(
      b,
      { op: 'updateCard', cardId: 's1', patch: { elements }, renames: { subtitleLabel: 'subtitleText' } },
      'human',
    );
    expect(b.links.map((l) => l.to)).toContain('s1.subtitleText');
    expect((b.cards.find((c) => c.id === 'r1') as RuleCard).affects).toEqual(['s1.subtitleText']);
    expect(JSON.stringify(b)).not.toMatch(/"status"/);
  });

  test('invalid: changing id or type', () => {
    expectError(
      () => run(visaBoard(), { op: 'updateCard', cardId: 'c1', patch: { type: 'screen' } }, 'human'),
      'INVALID',
      /cannot change/,
    );
  });

  test('a rename without renames leaves a dangling ref, which validation catches', () => {
    const b = visaBoard('human');
    const s1 = b.cards.find((c) => c.id === 's1') as ScreenCard;
    expect(() =>
      run(
        b,
        {
          op: 'updateCard',
          cardId: 's1',
          patch: { elements: s1.elements.filter((e) => e.name !== 'titleLabel') },
        },
        'human',
      ),
    ).toThrow(/s1.titleLabel/);
  });
});
