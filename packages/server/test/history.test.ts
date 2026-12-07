import { BoardStore } from '@logicboard/core';
import type { FastifyInstance } from 'fastify';
import { afterEach, beforeEach, expect, test } from 'vitest';
import { AccountDb, SqliteBackend } from '../src/accounts/db.js';
import { Accounts } from '../src/accounts/service.js';
import { buildApp } from '../src/index.js';
import { tempRoot } from './helpers.js';

let root: string;
let cleanup: () => Promise<void>;
let db: AccountDb;
let app: FastifyInstance;

beforeEach(async () => {
  ({ root, cleanup } = await tempRoot());
  db = new AccountDb(':memory:');
});
afterEach(async () => {
  await app?.close();
  db.close();
  await cleanup();
});

test('history lists saved versions and shows each one with badges', async () => {
  const accounts = new Accounts(db);
  ({ app } = await buildApp({ hosted: { accounts, dataDir: root, debounceMs: 5 } }));
  const res = await app.inject({
    method: 'POST',
    url: '/api/auth/signup',
    payload: { email: 'a@example.com', name: 'A', password: 'password1' },
  });
  const cookie = String(res.headers['set-cookie']).split(';')[0]!;
  const teamId = (res.json() as { teams: Array<{ id: string }> }).teams[0]!.id;

  // Three saves, written straight to the team's storage before the app opens it.
  const store = await BoardStore.open(root, {
    backend: new SqliteBackend(db, teamId),
    init: true,
    debounceMs: 0,
  });
  await store.create({ title: 'Checkout' });
  await store.flush();
  await store.apply('checkout', 'human', [{ op: 'upsertRule', text: 'Pay with card' }]);
  await store.flush();
  await store.apply('checkout', 'human', [{ op: 'upsertRule', text: 'Pay with Apple Pay' }]);
  await store.flush();
  await store.close();

  const list = (await app.inject({ url: '/api/boards/checkout/history', headers: { cookie } })).json() as {
    versions: Array<{ rev: number; at: string }>;
  };
  expect(list.versions.length).toBeGreaterThanOrEqual(3);
  const [latest] = list.versions;
  const v = (
    await app.inject({ url: `/api/boards/checkout/history/${latest!.rev}`, headers: { cookie } })
  ).json() as {
    board: { cards: Array<{ text: string; status?: string }> };
    counts: { new: number };
    previous: number;
  };
  expect(v.counts.new).toBe(1);
  expect(v.board.cards.find((c) => c.text === 'Pay with Apple Pay')?.status).toBe('new');
  expect(v.board.cards.find((c) => c.text === 'Pay with card')?.status).toBeUndefined();
  expect(typeof v.previous).toBe('number');
  // Every card of the version has a position on the canvas.
  const withLayout = v as unknown as {
    board: { cards: Array<{ id: string }> };
    layout: { positions: Record<string, unknown> };
  };
  for (const c of withLayout.board.cards) expect(withLayout.layout.positions[c.id]).toBeDefined();
  const older = (
    await app.inject({ url: `/api/boards/checkout/history/${list.versions[1]!.rev}`, headers: { cookie } })
  ).json() as { board: { cards: Array<{ id: string }> }; layout: { positions: Record<string, unknown> } };
  for (const c of older.board.cards) expect(older.layout.positions[c.id]).toBeDefined();
  expect(
    (await app.inject({ url: '/api/boards/checkout/history/999999', headers: { cookie } })).statusCode,
  ).toBe(404);
});
