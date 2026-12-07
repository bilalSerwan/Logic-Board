import { describe, expect, test } from 'vitest';
import { WorkspaceConfig, jiraUrl, type Board } from '../src/schema.js';
import { searchBoards } from '../src/search.js';

const board = (id: string, title: string, rest: Partial<Board> = {}): { id: string; board: Board } => ({
  id,
  board: {
    version: 1,
    id,
    title,
    created: '2026-01-01',
    cards: [],
    links: [],
    notes: [],
    ...rest,
  } as unknown as Board,
});

const visa = board('visa', 'Visa Card Auto Renew', {
  refs: { jira: 'FL-1234' },
  cards: [
    {
      id: 'c1',
      type: 'contract',
      method: 'GET',
      endpoint: '/home',
      fields: [{ name: 'homeSubtitle', type: 'string', nullable: true }],
    },
    {
      id: 's1',
      type: 'screen',
      name: 'Home',
      elements: [{ name: 'subtitleLabel', description: 'Renew hint' }],
    },
    {
      id: 'f1',
      type: 'function',
      name: 'useHomeHeader',
      file: 'src/features/home/useHomeHeader.ts',
      symbol: 'useHomeHeader',
    },
  ],
  notes: [{ id: 'n1', text: 'What if the subtitle is empty?', assignee: 'human', resolved: false }],
} as unknown as Partial<Board>);
const login = board('login', 'Login with OTP', {
  cards: [{ id: 's1', type: 'screen', name: 'Login', elements: [{ name: 'otpField' }] }],
} as unknown as Partial<Board>);

describe('searchBoards', () => {
  test('matches labels first, then rows and notes, case-insensitive, across boards', () => {
    const hits = searchBoards([visa, login], 'SUBTITLE');
    expect(hits.map((h) => `${h.boardId}/${h.itemId}/${h.kind}`)).toEqual([
      'visa/c1/contract',
      'visa/s1/screen',
      'visa/n1/note',
    ]);
    expect(hits[0]!.label).toBe('GET /home');
    expect(hits[0]!.match).toBe('homeSubtitle: string');

    expect(searchBoards([visa, login], 'home').map((h) => h.itemId)).toEqual(['c1', 's1', 'f1']);
  });

  test('board title and refs; file paths; empty query', () => {
    expect(searchBoards([visa, login], 'fl-12')).toEqual([
      {
        boardId: 'visa',
        boardTitle: 'Visa Card Auto Renew',
        kind: 'board',
        label: 'Visa Card Auto Renew',
        match: 'FL-1234',
      },
    ]);
    expect(searchBoards([visa, login], 'features/home')[0]!.itemId).toBe('f1');
    expect(searchBoards([visa, login], 'otp').map((h) => h.kind)).toEqual(['board', 'screen']);
    expect(searchBoards([visa, login], '  ')).toEqual([]);
  });

  test('long text is shortened around the match', () => {
    const long = board('x', 'X', {
      notes: [
        { id: 'n1', text: `${'a'.repeat(100)} needle ${'b'.repeat(100)}`, assignee: 'ai', resolved: false },
      ],
    } as unknown as Partial<Board>);
    const [hit] = searchBoards([long], 'needle');
    expect(hit!.match).toMatch(/^…a+ needle b+…$/);
    expect(hit!.match.length).toBeLessThanOrEqual(82);
  });
});

describe('jiraUrl', () => {
  test('links a key when the site is set', () => {
    expect(jiraUrl({ jiraBaseUrl: 'https://acme.atlassian.net/' }, 'FL-1234')).toBe(
      'https://acme.atlassian.net/browse/FL-1234',
    );
    expect(jiraUrl({}, 'FL-1234')).toBeUndefined();
    expect(jiraUrl({ jiraBaseUrl: 'https://acme.atlassian.net' }, 'not a key')).toBeUndefined();
    expect(WorkspaceConfig.safeParse({ schemaVersion: 1, jiraBaseUrl: 'javascript:alert(1)' }).success).toBe(
      false,
    );
  });
});
