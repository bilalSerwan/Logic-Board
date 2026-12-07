import { readFile } from 'node:fs/promises';
import { join } from 'node:path';
import { BoardStore, boardPaths } from '@logicboard/core';
import { Client } from '@modelcontextprotocol/sdk/client/index.js';
import { StreamableHTTPClientTransport } from '@modelcontextprotocol/sdk/client/streamableHttp.js';
import { InMemoryTransport } from '@modelcontextprotocol/sdk/inMemory.js';
import type { CallToolResult } from '@modelcontextprotocol/sdk/types.js';
import { afterEach, beforeEach, describe, expect, test } from 'vitest';
import { createMcpServer } from '../src/mcp/tools.js';
import { startServer, type RunningServer } from '../src/start.js';
import { tempRoot } from './helpers.js';

let root: string;
let cleanup: () => Promise<void>;
let store: BoardStore;
let client: Client;

beforeEach(async () => {
  ({ root, cleanup } = await tempRoot());
  store = await BoardStore.open(root, { debounceMs: 5 });
  const [clientSide, serverSide] = InMemoryTransport.createLinkedPair();
  await createMcpServer({ store }).connect(serverSide);
  client = new Client({ name: 'test-agent', version: '1.0.0' });
  await client.connect(clientSide);
});

afterEach(async () => {
  await client.close();
  await store.close();
  await cleanup();
});

async function call(name: string, args: Record<string, unknown> = {}) {
  const res = (await client.callTool({ name, arguments: args })) as CallToolResult;
  const text = res.content.map((c) => (c.type === 'text' ? c.text : '')).join('\n');
  // Tool results are loosely typed JSON; tests read nested fields directly.
  // eslint-disable-next-line @typescript-eslint/no-explicit-any
  return { ...res, text, data: (res.structuredContent ?? {}) as Record<string, any> };
}

async function ok(name: string, args: Record<string, unknown> = {}) {
  const res = await call(name, args);
  expect(res.isError, res.text).toBeFalsy();
  return res;
}

async function fails(name: string, args: Record<string, unknown>, message: RegExp) {
  const res = await call(name, args);
  expect(res.isError).toBe(true);
  expect(res.text).toMatch(message);
}

/** The acceptance example, through the tools. */
async function visa() {
  await ok('create_board', { title: 'Visa Card Auto Renew', refs: { jira: 'FL-1234' } });
  await ok('upsert_contract', {
    boardId: 'visa-card-auto-renew',
    method: 'GET',
    endpoint: '/home',
    fields: ['homeTitle: string', 'homeSubtitle: string?'],
  });
  await ok('upsert_screen', {
    boardId: 'visa-card-auto-renew',
    name: 'Home',
    elements: ['titleLabel', 'subtitleLabel', 'renewToggle'],
  });
  await ok('upsert_rule', {
    boardId: 'visa-card-auto-renew',
    text: 'Show subtitle only when auto-renew is ON',
    condition: 'card.autoRenew === true',
    affects: ['Home.subtitleLabel'],
  });
}
const B = 'visa-card-auto-renew';

describe('tool list', () => {
  test('22 tools, each with a description that says when to use it', async () => {
    const { tools } = await client.listTools();
    expect(tools.map((t) => t.name).sort()).toEqual(
      [
        'add_decision',
        'add_note',
        'answer_note',
        'begin_changeset',
        'create_board',
        'draw_raw',
        'end_changeset',
        'export_board',
        'get_board',
        'get_open_notes',
        'link',
        'list_boards',
        'remove_card',
        'search',
        'sync_from_code',
        'unlink',
        'update_card',
        'upsert_contract',
        'upsert_function',
        'upsert_rule',
        'upsert_screen',
        'upsert_state',
      ].sort(),
    );
    for (const t of tools) expect(t.description, t.name).toMatch(/^(Use|Escape hatch)/);
    const contract = tools.find((t) => t.name === 'upsert_contract')!;
    expect(contract.inputSchema.required).toEqual(expect.arrayContaining(['boardId', 'method', 'endpoint']));
  });

  test('server instructions describe the workflow', () => {
    expect(client.getInstructions()).toMatch(/begin_changeset/);
  });
});

describe('boards', () => {
  test('create_board makes the workspace and is idempotent by name', async () => {
    const a = await ok('create_board', { title: 'Visa Card Auto Renew' });
    expect(a.data).toEqual({ boardId: B, created: true, template: 'blank' });
    expect(await store.exists()).toBe(true);
    const b = await ok('create_board', { title: 'visa card auto renew' });
    expect(b.data).toEqual({ boardId: B, created: false });
    await fails('create_board', { title: '' }, /title/);
  });

  test('create_board from each template gives valid placeholder cards and open notes', async () => {
    for (const template of ['api-screen', 'bug', 'refactor'] as const) {
      const res = await ok('create_board', { title: `T ${template}`, template });
      expect(res.text).toMatch(new RegExp(`"${template}" template`));
      const { board } = store.get(res.data.boardId);
      expect(board.cards.length).toBeGreaterThan(0);
      expect(board.notes.filter((n) => !n.resolved).length).toBeGreaterThan(0);
      // Applied as the person: nothing waits for review.
      expect(board.cards.every((c) => !c.status)).toBe(true);
    }
    const api = store.get('t-api-screen').board;
    expect(api.links.map((l) => l.type)).toEqual(['displays', 'displays', 'decides']);
    await fails('create_board', { title: 'X', template: 'nope' }, /template/);
  });

  test('search finds cards, rows and notes across boards', async () => {
    await visa();
    await ok('create_board', { title: 'Login', template: 'api-screen' });
    const res = await ok('search', { query: 'homeTitle' });
    expect(res.text).toMatch(/^visa-card-auto-renew › GET \/home \(contract\) c\d+: homeTitle: string/);
    expect(res.data.hits[0]).toMatchObject({ boardId: B, kind: 'contract' });
    expect(
      (await ok('search', { query: 'Screen', boardId: 'login' })).data.hits.every(
        (h: { boardId: string }) => h.boardId === 'login',
      ),
    ).toBe(true);
    expect((await ok('search', { query: 'zzz-nothing' })).text).toBe('Nothing matches "zzz-nothing".');
  });

  test('list_boards', async () => {
    expect((await ok('list_boards')).text).toMatch(/No boards yet/);
    await visa();
    const res = await ok('list_boards');
    expect(res.data.boards).toEqual([expect.objectContaining({ id: B, openNotes: 0, unreviewed: 4 })]);
    expect(res.text).toBe(`${B}: Visa Card Auto Renew (0 open notes, 4 to review)`);
  });

  test('get_board summary, json, png; boards found by title', async () => {
    await visa();
    const summary = await ok('get_board', { boardId: 'Visa Card Auto Renew' });
    expect(summary.text).toContain(
      'Contracts: c1 GET /home [NEW] → homeTitle:string [NEW], homeSubtitle:string? [NEW]',
    );
    const json = await ok('get_board', { boardId: B, format: 'json' });
    expect(json.data.board.cards).toHaveLength(3);
    // Pictures are drawn by an open browser tab; without one there is a clear error.
    await fails('get_board', { boardId: B, format: 'png' }, /UNAVAILABLE: png export needs/);
    await fails('get_board', { boardId: 'nope' }, /Board "nope" not found. Boards: visa-card-auto-renew/);
  });
});

describe('cards', () => {
  test('upsert_contract returns a field diff and never duplicates', async () => {
    await visa();
    const res = await ok('upsert_contract', {
      boardId: B,
      method: 'GET',
      endpoint: '/home',
      fields: ['homeSubtitle: string', 'renewDate: Date'],
    });
    expect(res.data).toMatchObject({
      cardId: 'c1',
      created: false,
      fieldDiff: { added: ['renewDate'], changed: [{ name: 'homeSubtitle' }] },
    });
    expect(store.get(B).board.cards.filter((c) => c.type === 'contract')).toHaveLength(1);
    await fails(
      'upsert_contract',
      { boardId: B, method: 'FETCH', endpoint: '/x' },
      /INVALID: method "FETCH"/,
    );
  });

  test('upsert_screen with a screenshot path, upsert_state, upsert_function', async () => {
    await visa();
    expect(
      (
        await ok('upsert_screen', {
          boardId: B,
          name: 'Settings',
          elements: [{ name: 'saveButton' }],
          screenshotPath: 'assets/settings.png',
        })
      ).data,
    ).toMatchObject({ cardId: 's2', elementDiff: { added: ['saveButton'] } });
    expect(
      (await ok('upsert_state', { boardId: B, name: 'cardStore', keys: ['autoRenew: boolean'] })).data.cardId,
    ).toBe('st1');
    expect(
      (
        await ok('upsert_function', {
          boardId: B,
          name: 'useHomeHeader',
          file: 'src/useHomeHeader.ts',
          line: 4,
        })
      ).data.cardId,
    ).toBe('f1');
    await fails('upsert_screen', { boardId: B, elements: [] }, /name/);
    await fails('upsert_state', { boardId: B, name: 's', keys: ['a', 'a'] }, /listed twice/);
    await fails('upsert_function', { boardId: B, name: 'x' }, /file/);
  });

  test('upsert_rule draws decides links', async () => {
    await visa();
    const rule = store.get(B).board.links.find((l) => l.type === 'decides');
    expect(rule).toMatchObject({ from: 'r1', to: 's1.subtitleLabel' });
    await fails(
      'upsert_rule',
      { boardId: B, text: 'x', affects: ['Home.subtitle'] },
      /Did you mean "subtitleLabel"/,
    );
  });

  test('add_decision', async () => {
    await visa();
    expect(
      (await ok('add_decision', { boardId: B, text: 'Hide the subtitle', reason: 'Stable height' })).data
        .cardId,
    ).toBe('d1');
    await fails('add_decision', { boardId: B, text: 'x' }, /reason/);
  });

  test('link and unlink', async () => {
    await visa();
    const res = await ok('link', {
      boardId: B,
      from: 'GET /home.homeSubtitle',
      to: 'Home.subtitleLabel',
      type: 'displays',
    });
    expect(res.data.linkId).toBe('l2');
    expect(
      (await ok('link', { boardId: B, from: 'c1.homeSubtitle', to: 's1.subtitleLabel', type: 'displays' }))
        .data,
    ).toMatchObject({ linkId: 'l2', created: false });
    await fails(
      'link',
      { boardId: B, from: 'Home', to: 'GET /home', type: 'displays' },
      /contract field → screen element/,
    );
    await ok('unlink', { boardId: B, linkId: 'l2' });
    await fails('unlink', { boardId: B, linkId: 'l2' }, /Link "l2" not found/);
  });

  test('remove_card', async () => {
    await visa();
    await ok('remove_card', { boardId: B, cardId: 'Home', reason: 'redo' });
    expect(store.get(B).board.cards.map((c) => c.id)).toEqual(['c1', 'r1']);
    await fails('remove_card', { boardId: B, cardId: 'Home' }, /Nothing on this board is called "Home"/);
  });
});

describe('notes', () => {
  test('add_note, get_open_notes, answer_note', async () => {
    await visa();
    await ok('add_note', { boardId: B, text: 'Ask product about expired cards', assignee: 'human' });
    const n = await ok('add_note', { boardId: B, text: 'Check the expired case', on: 'r1', assignee: 'ai' });
    expect(n.data.noteId).toBe('n2');
    const open = await ok('get_open_notes', {});
    expect(open.data.notes).toEqual([
      { boardId: B, noteId: 'n2', text: 'Check the expired case', on: 'r1', onLabel: 'rule r1' },
    ]);
    await ok('answer_note', { boardId: B, noteId: 'n2', answer: 'Handled by r2' });
    expect((await ok('get_open_notes', { boardId: B })).text).toBe('No open notes for the AI.');
    await fails('add_note', { boardId: B, text: 'x', on: 'Profile' }, /Nothing on this board/);
    await fails('answer_note', { boardId: B, noteId: 'n9', answer: 'x' }, /Note "n9" not found/);
  });
});

describe('change sets', () => {
  test('begin → writes → end, with the client name stored', async () => {
    await ok('create_board', { title: 'Visa Card Auto Renew' });
    const begin = await ok('begin_changeset', { boardId: B, title: 'Add home subtitle' });
    const csId = begin.data.changesetId as string;
    const w = await ok('upsert_contract', {
      boardId: B,
      method: 'GET',
      endpoint: '/home',
      fields: ['homeTitle: string'],
    });
    expect(w.data.changesetId).toBe(csId);
    const end = await ok('end_changeset', { changesetId: csId });
    expect(end.text).toMatch(/Open LogicBoard/);
    expect(end.data.counts).toEqual({ new: 1, changed: 0, removed: 0 });
    await store.flush();
    const file = JSON.parse(await readFile(join(boardPaths(root, B).changesets, `${csId}.json`), 'utf8'));
    expect(file).toMatchObject({ title: 'Add home subtitle', client: 'test-agent' });
    await fails('end_changeset', { changesetId: 'cs-nope' }, /is not open/);
    await fails('begin_changeset', { boardId: B }, /title/);
  });
});

describe('draw_raw and export', () => {
  test('draw_raw adds complete Excalidraw elements to the free layer', async () => {
    await ok('create_board', { title: 'Visa Card Auto Renew' });
    const res = await ok('draw_raw', {
      boardId: B,
      elements: [
        { type: 'rectangle', x: 0, y: 0, text: 'Retry' },
        { type: 'arrow', x: 160, y: 40, width: 100 },
      ],
    });
    expect(res.data.elementIds).toHaveLength(3);
    const free = store.get(B).layout.free as Array<Record<string, unknown>>;
    expect(free.map((e) => e.type)).toEqual(['rectangle', 'text', 'arrow']);
    expect(free[1]).toMatchObject({ containerId: free[0]!.id, text: 'Retry', version: 1, isDeleted: false });
    expect(free[2]).toMatchObject({
      points: [
        [0, 0],
        [100, 0],
      ],
      endArrowhead: 'arrow',
    });
    await fails('draw_raw', { boardId: B, elements: [{ type: 'star', x: 0, y: 0 }] }, /type/);
  });

  test('export_board md works anywhere; drawn formats need a tab', async () => {
    await visa();
    const md = await ok('export_board', { boardId: B, format: 'md' });
    expect(md.data.path).toBe(join(root, '.logicboard', 'exports', `${B}.md`));
    expect(await readFile(md.data.path, 'utf8')).toMatch(/^# Visa Card Auto Renew/);
    const prompt = await ok('export_board', { boardId: B, format: 'prompt' });
    expect(prompt.data.path).toBe(join(root, '.logicboard', 'exports', `${B}.prompt.txt`));
    expect(prompt.text).toMatch(/<feature-board title="Visa Card Auto Renew">[\s\S]*homeTitle: string/);
    await fails('export_board', { boardId: B, format: 'svg' }, /UNAVAILABLE/);
    await fails('export_board', { boardId: B, format: 'pdf' }, /format/);
  });
});

describe('over HTTP', () => {
  let server: RunningServer;
  afterEach(() => server?.close());

  test('a round trip through /mcp, and the write reaches the store', async () => {
    server = await startServer({ root, port: 4517, portRetries: 50, debounceMs: 5 });
    const http = new Client({ name: 'codex', version: '0.1' });
    await http.connect(new StreamableHTTPClientTransport(new URL(`${server.url}/mcp`)));
    const res = (await http.callTool({
      name: 'create_board',
      arguments: { title: 'Over HTTP' },
    })) as CallToolResult;
    expect(res.structuredContent).toEqual({ boardId: 'over-http', created: true, template: 'blank' });
    await http.callTool({ name: 'upsert_screen', arguments: { boardId: 'over-http', name: 'Home' } });
    expect(server.store.get('over-http').board.cards).toHaveLength(1);
    expect(server.store.openChangeset('over-http')?.client).toBe('codex');
    await http.close();
  });

  test('rejects non-local origins and requests without a session', async () => {
    server = await startServer({ root, port: 4517, portRetries: 50 });
    const post = (headers: Record<string, string>, body: unknown) =>
      fetch(`${server.url}/mcp`, {
        method: 'POST',
        headers: {
          'content-type': 'application/json',
          accept: 'application/json, text/event-stream',
          ...headers,
        },
        body: JSON.stringify(body),
      });
    expect((await post({ origin: 'https://evil.example' }, {})).status).toBe(403);
    expect((await post({}, { jsonrpc: '2.0', id: 1, method: 'tools/list' })).status).toBe(400);
    expect(
      (await post({ 'mcp-session-id': 'nope' }, { jsonrpc: '2.0', id: 1, method: 'tools/list' })).status,
    ).toBe(404);
  });
});

describe('code awareness', () => {
  const sh = async (args: string[]) => {
    const { execFileSync } = await import('node:child_process');
    execFileSync('git', ['-C', root, ...args], { stdio: 'ignore' });
  };
  const put = async (file: string, body: string) => {
    const { mkdir, writeFile } = await import('node:fs/promises');
    const { dirname } = await import('node:path');
    await mkdir(dirname(join(root, file)), { recursive: true });
    await writeFile(join(root, file), body);
  };

  test('sync_from_code: renamed function, new export, contract fields from a type; nothing is written', async () => {
    await visa();
    await put('src/home/useHomeHeader.ts', 'export function useHomeHeader() {}\n');
    await ok('upsert_function', { boardId: B, name: 'useHomeHeader', file: 'src/home/useHomeHeader.ts' });
    await sh(['init', '-q', '-b', 'main']);
    await sh(['-c', 'user.email=t@t', '-c', 'user.name=t', 'add', '.']);
    await sh(['-c', 'user.email=t@t', '-c', 'user.name=t', 'commit', '-q', '-m', 'base']);

    // The code changes: the hook is renamed, a helper is added, the response type grows.
    await put('src/home/useHomeHeader.ts', '\nexport function useHomeBanner() {}\n');
    await put('src/home/renew.ts', 'export async function toggleAutoRenew(id: string) {}\n');
    await put(
      'src/api/home.ts',
      'export interface HomeResponse {\n  homeTitle: string;\n  homeSubtitle?: string;\n  renewsOn: string | null;\n}\n',
    );
    const rev = store.get(B).rev;
    const res = await ok('sync_from_code', { boardId: B });
    expect(res.text).toMatch(/Scanned 3 source files \(uncommitted changes\)/);
    const kinds = res.data.proposals.map((p: { kind: string }) => p.kind);
    expect(kinds).toEqual(['renamed-function', 'new-function', 'contract-fields']);
    expect(res.data.proposals[0].ops).toEqual([
      { op: 'updateCard', cardId: 'f1', patch: { name: 'useHomeBanner', symbol: 'useHomeBanner', line: 2 } },
    ]);
    expect(res.data.proposals[1].ops[0]).toMatchObject({ op: 'upsertFunction', name: 'toggleAutoRenew' });
    expect(res.data.proposals[2].ops).toEqual([
      { op: 'upsertContract', method: 'GET', endpoint: '/home', fields: ['renewsOn: string?'] },
    ]);
    expect(res.text).toMatch(/→ update_card \{"boardId":"visa-card-auto-renew","cardId":"f1"/);
    expect(store.get(B).rev).toBe(rev); // read-only

    // The agent applies the rename with update_card.
    await ok('update_card', {
      boardId: B,
      cardId: 'f1',
      patch: { name: 'useHomeBanner', symbol: 'useHomeBanner' },
    });
    const card = store.get(B).board.cards.find((c) => c.id === 'f1');
    expect(card).toMatchObject({ symbol: 'useHomeBanner', status: 'new' });
  });

  test('sync_from_code with explicit files, outside git', async () => {
    await visa();
    await put(
      'lib/x.dart',
      'class HomeResponse {\n  final String homeTitle;\n  final String? homeSubtitle;\n}\n',
    );
    const res = await ok('sync_from_code', { boardId: B, files: ['lib/x.dart', '../../etc/passwd'] });
    expect(res.text).toMatch(/nothing to propose/);
    await fails('sync_from_code', { boardId: B }, /not a git repository/);
  });

  test('end_changeset reminds the agent of notes left for it', async () => {
    await visa();
    await ok('add_note', { boardId: B, text: 'Hide when expired?', assignee: 'ai' });
    const { data } = await ok('begin_changeset', { boardId: B, title: 'Work' });
    await ok('upsert_screen', { boardId: B, name: 'Home', elements: ['x'] });
    const end = await ok('end_changeset', { changesetId: data.changesetId });
    expect(end.text).toMatch(/Still open for you .*n1 "Hide when expired\?"/);
  });
});
