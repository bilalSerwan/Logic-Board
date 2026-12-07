import { BoardStore } from '@logicboard/core';
import type { FastifyInstance } from 'fastify';
import { afterEach, beforeEach, describe, expect, test } from 'vitest';
import { buildApp } from '../src/index.js';
import { tempRoot } from './helpers.js';

let root: string;
let cleanup: () => Promise<void>;
let store: BoardStore;
let app: FastifyInstance;

beforeEach(async () => {
  ({ root, cleanup } = await tempRoot());
  store = await BoardStore.open(root, { debounceMs: 5 });
  ({ app } = await buildApp({ store }));
});

afterEach(async () => {
  await app.close();
  await store.close();
  await cleanup();
});

const init = () => app.inject({ method: 'POST', url: '/api/workspace/init' });
const create = (title: string) => app.inject({ method: 'POST', url: '/api/boards', payload: { title } });

describe('workspace', () => {
  test('reports a missing workspace, then creates it', async () => {
    expect((await app.inject('/api/workspace')).json()).toMatchObject({ root, exists: false });
    expect((await create('Too early')).statusCode).toBe(404);
    expect((await init()).json()).toMatchObject({ exists: true, config: { port: 4317 } });
    expect((await app.inject('/api/workspace')).json()).toMatchObject({ exists: true });
  });

  test('health', async () => {
    expect((await app.inject('/api/health')).json()).toEqual({ ok: true, version: '0.1.0', root });
  });
});

describe('boards API', () => {
  beforeEach(async () => {
    await init();
  });

  test('create, list, get', async () => {
    const res = await create('Visa Card Auto Renew');
    expect(res.statusCode).toBe(201);
    expect(res.json()).toMatchObject({ id: 'visa-card-auto-renew', title: 'Visa Card Auto Renew' });
    expect((await app.inject('/api/boards')).json()).toEqual([
      expect.objectContaining({ id: 'visa-card-auto-renew', archived: false }),
    ]);
    const snap = (await app.inject('/api/boards/visa-card-auto-renew')).json();
    expect(snap).toMatchObject({ rev: 1, layout: { free: [] }, board: { cards: [] } });
  });

  test('create from a template', async () => {
    const res = await app.inject({
      method: 'POST',
      url: '/api/boards',
      payload: { title: 'Crash on login', template: 'bug' },
    });
    expect(res.statusCode).toBe(201);
    expect(res.json().cards.map((c: { type: string }) => c.type)).toEqual(['screen', 'rule']);
    const bad = await app.inject({
      method: 'POST',
      url: '/api/boards',
      payload: { title: 'X', template: 'nope' },
    });
    expect(bad.statusCode).toBe(400);
  });

  test('search across boards', async () => {
    await app.inject({
      method: 'POST',
      url: '/api/boards',
      payload: { title: 'Crash on login', template: 'bug' },
    });
    const hits = (await app.inject('/api/search?q=brokenElement')).json();
    expect(hits).toEqual([
      expect.objectContaining({ boardId: 'crash-on-login', kind: 'screen', label: 'AffectedScreen' }),
    ]);
    expect((await app.inject('/api/search?q=')).json()).toEqual([]);
  });

  test('rename and archive via PATCH', async () => {
    await create('Login with OTP');
    const res = await app.inject({
      method: 'PATCH',
      url: '/api/boards/login-with-otp',
      payload: { title: 'OTP sign-in', archived: true },
    });
    expect(res.json()).toMatchObject({
      rev: 2,
      board: { id: 'login-with-otp', title: 'OTP sign-in', archived: true },
    });
  });

  test('invalid input gives 400 with a readable message', async () => {
    const empty = await create('');
    expect(empty.statusCode).toBe(400);
    expect(empty.json().error.message).toMatch(/board › title/);
    await create('X');
    const unknownKey = await app.inject({ method: 'PATCH', url: '/api/boards/x', payload: { name: 'Y' } });
    expect(unknownKey.statusCode).toBe(400);
    expect(unknownKey.json().error.message).toMatch(/name/);
  });

  test('unknown board gives 404', async () => {
    const res = await app.inject('/api/boards/nope');
    expect(res.statusCode).toBe(404);
    expect(res.json()).toEqual({ error: { code: 'NOT_FOUND', message: expect.stringContaining('"nope"') } });
  });

  test('upload and read back an image asset', async () => {
    await create('Pics');
    const png = Buffer.from([0x89, 0x50, 0x4e, 0x47]);
    const up = await app.inject({
      method: 'POST',
      url: '/api/boards/pics/assets?fileId=abc123',
      headers: { 'content-type': 'image/png' },
      payload: png,
    });
    expect(up.statusCode).toBe(201);
    expect(up.json()).toEqual({ mimeType: 'image/png', path: 'assets/abc123.png' });
    const down = await app.inject('/api/boards/pics/assets/abc123.png');
    expect(down.headers['content-type']).toBe('image/png');
    expect(down.rawPayload).toEqual(png);
    expect((await app.inject('/api/boards/pics/assets/..%2Fboard.json')).statusCode).toBe(404);
  });
});
