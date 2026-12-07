import { mkdtemp, rm } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { BoardStore } from '@logicboard/core';
import { afterEach, beforeEach, expect, test } from 'vitest';
import { saveLogin } from '../src/credentials.js';
import { startHosted, type HostedServer } from '../src/index.js';
import { pull, push } from '../src/sync-remote.js';
import { tempRoot } from './helpers.js';

let dirs: Array<() => Promise<void>> = [];
let srv: HostedServer;

beforeEach(async () => {
  const data = await tempRoot();
  dirs.push(data.cleanup);
  const config = await mkdtemp(join(tmpdir(), 'lb-config-'));
  dirs.push(() => rm(config, { recursive: true, force: true }));
  process.env.LOGICBOARD_CONFIG_DIR = config;
  srv = await startHosted({ dataDir: data.root, port: 0, debounceMs: 5 });
  const user = await srv.accounts.signUp({ email: 'a@example.com', name: 'A', password: 'password1' });
  await saveLogin(srv.url, { token: srv.accounts.createApiToken(user.id, 'test').token, savedAt: '' });
});
afterEach(async () => {
  delete process.env.LOGICBOARD_CONFIG_DIR;
  await srv.close();
  for (const d of dirs) await d();
  dirs = [];
});

async function repo() {
  const r = await tempRoot();
  dirs.push(r.cleanup);
  return r.root;
}

test('push a repo board to the team, pull it into another repo', async () => {
  const a = await repo();
  const local = await BoardStore.open(a, { init: true, debounceMs: 0 });
  await local.create({ title: 'Login with OTP' });
  await local.apply('login-with-otp', 'human', [{ op: 'upsertRule', text: 'Lock after 3 wrong codes' }]);
  await local.saveAsset('login-with-otp', 'shot1', 'image/png', new Uint8Array([137, 80, 78, 71]));
  await local.close();

  const lines: string[] = [];
  expect(await push(a, { server: srv.url, boards: [], log: (l) => lines.push(l) })).toEqual([
    'login-with-otp',
  ]);
  expect(lines.at(-1)).toMatch(/1 board pushed/);

  const b = await repo();
  expect(await pull(b, { server: srv.url, boards: ['Login with OTP'], log: () => undefined })).toEqual([
    'login-with-otp',
  ]);
  const copy = await BoardStore.open(b);
  expect(copy.get('login-with-otp').board.cards.map((c) => (c as { text?: string }).text)).toEqual([
    'Lock after 3 wrong codes',
  ]);
  expect([...(await copy.readAsset('login-with-otp', 'shot1.png'))!]).toEqual([137, 80, 78, 71]);
  await copy.close();

  // Pushing again replaces the team's board (no duplicate).
  await push(a, { server: srv.url, boards: [], log: () => undefined });
  await expect(push(a, { server: srv.url, boards: ['nope'], log: () => undefined })).rejects.toThrow(
    /No board "nope"/,
  );
});

test('push without a login says how to log in', async () => {
  delete process.env.LOGICBOARD_CONFIG_DIR;
  process.env.LOGICBOARD_CONFIG_DIR = await mkdtemp(join(tmpdir(), 'lb-config-empty-'));
  await expect(push(await repo(), { server: srv.url, boards: [] })).rejects.toThrow(/logicboard login/);
});
