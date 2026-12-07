import { join } from 'node:path';
import { BoardStore } from '@logicboard/core';
import { afterEach, beforeEach, describe, expect, test } from 'vitest';
import { AccountDb, SqliteBackend } from '../src/accounts/db.js';
import { tempRoot } from './helpers.js';

let root: string;
let cleanup: () => Promise<void>;
let db: AccountDb;

beforeEach(async () => {
  ({ root, cleanup } = await tempRoot());
  db = new AccountDb(join(root, 'data', 'logicboard.db'));
  db.run("INSERT INTO teams (id, name, created_at) VALUES ('t1', 'Fastlink', '2026-12-07')");
  db.run("INSERT INTO teams (id, name, created_at) VALUES ('t2', 'Other', '2026-12-07')");
});
afterEach(async () => {
  db.close();
  await cleanup();
});

describe('AccountDb', () => {
  test('migrations run once and set the schema version', () => {
    expect(db.schemaVersion).toBe(2);
    db.close();
    db = new AccountDb(db.file); // reopen: nothing to migrate, data kept
    expect(db.schemaVersion).toBe(2);
    expect(db.all('SELECT id FROM teams ORDER BY id')).toEqual([{ id: 't1' }, { id: 't2' }]);
  });

  test('a failing transaction leaves nothing behind', () => {
    expect(() =>
      db.transaction(() => {
        db.run("INSERT INTO teams (id, name, created_at) VALUES ('t3', 'X', 'now')");
        throw new Error('boom');
      }),
    ).toThrow('boom');
    expect(db.get("SELECT id FROM teams WHERE id = 't3'")).toBeUndefined();
  });
});

describe('SqliteBackend', () => {
  test('documents per team, folders, versions of board files only', async () => {
    const a = new SqliteBackend(db, 't1');
    const b = new SqliteBackend(db, 't2');
    await a.write('config.json', '{}');
    await a.write('boards/visa/board.json', '{"v":1}');
    await a.write('boards/visa/board.json', '{"v":2}');
    await a.write('boards/visa/assets/x.png', new Uint8Array([1, 2]));
    await a.write('boards/visa/changesets/c1.json', '{}');
    await a.write('boards/login/board.json', '{}');

    expect(await a.readText('boards/visa/board.json')).toBe('{"v":2}');
    expect(await b.readText('boards/visa/board.json')).toBeUndefined(); // teams never see each other
    expect([...(await a.readBytes('boards/visa/assets/x.png'))!]).toEqual([1, 2]);
    expect(await a.list('boards', 'dirs')).toEqual(['login', 'visa']);
    expect(await a.list('boards/visa/changesets', 'files')).toEqual(['c1.json']);
    expect(await a.list('boards/visa', 'files')).toEqual(['board.json']);
    expect(await a.exists('boards/visa')).toBe(true);
    expect(await a.exists('boards/vis')).toBe(false);

    const versions = a.versions('boards/visa/board.json');
    expect(versions).toHaveLength(2);
    expect(a.version('boards/visa/board.json', versions[1]!.id)).toBe('{"v":1}');
    expect(a.versions('boards/visa/changesets/c1.json')).toEqual([]);
  });

  test('a BoardStore runs on it: boards, ops, change sets, assets survive a restart', async () => {
    const backend = new SqliteBackend(db, 't1');
    let store = await BoardStore.open(root, { backend, init: true, debounceMs: 5 });
    const board = await store.create({ title: 'Visa Card Auto Renew' });
    const cs = store.beginChangeset(board.id, 'Add home', 'claude-code').changeset;
    await store.apply(board.id, 'ai', [
      { op: 'upsertContract', method: 'GET', endpoint: '/home', fields: ['homeTitle: string'] },
    ]);
    store.endChangeset(cs.id);
    await store.saveAsset(board.id, 'shot', 'image/png', new Uint8Array([9]));
    await store.close();

    store = await BoardStore.open(root, { backend, debounceMs: 5 });
    expect(await store.exists()).toBe(true);
    expect(store.list().map((b) => b.id)).toEqual(['visa-card-auto-renew']);
    expect(store.get(board.id).board.cards[0]).toMatchObject({ endpoint: '/home', status: 'new' });
    expect((await store.listChangesets(board.id))[0]!.changeset.title).toBe('Add home');
    expect([...(await store.readAsset(board.id, 'shot.png'))!]).toEqual([9]);
    await store.close();
  });
});
