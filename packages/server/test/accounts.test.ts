import type { FastifyInstance } from 'fastify';
import { afterEach, beforeEach, describe, expect, test } from 'vitest';
import { AccountDb } from '../src/accounts/db.js';
import { Accounts, hashPassword, verifyPassword } from '../src/accounts/service.js';
import { buildApp } from '../src/index.js';
import { TestClient, tempRoot } from './helpers.js';

describe('passwords', () => {
  test('hash and verify; the hash never contains the password', async () => {
    const hash = await hashPassword('correct horse');
    expect(hash).toMatch(/^scrypt\$16384\$8\$1\$/);
    expect(hash).not.toContain('correct horse');
    expect(await verifyPassword('correct horse', hash)).toBe(true);
    expect(await verifyPassword('wrong horse', hash)).toBe(false);
    expect(await hashPassword('correct horse')).not.toBe(hash); // salted
  });
});

describe('Accounts', () => {
  let db: AccountDb;
  beforeEach(() => {
    db = new AccountDb(':memory:');
  });
  afterEach(() => db.close());

  test('first account is admin and gets a team; emails are unique', async () => {
    const accounts = new Accounts(db);
    const sara = await accounts.signUp({
      email: ' Sara@Example.com ',
      name: 'Sara Ali',
      password: 'password1',
    });
    expect(sara).toMatchObject({ email: 'sara@example.com', name: 'Sara Ali', isAdmin: true });
    expect(accounts.teams(sara.id)).toEqual([
      expect.objectContaining({ name: "Sara's team", role: 'owner' }),
    ]);
    const omar = await accounts.signUp({ email: 'omar@example.com', name: 'Omar', password: 'password2' });
    expect(omar.isAdmin).toBe(false);
    await expect(
      accounts.signUp({ email: 'SARA@example.com', name: 'X', password: 'password3' }),
    ).rejects.toMatchObject({ code: 'CONFLICT' });
  });

  test('checks input', async () => {
    const accounts = new Accounts(db);
    await expect(accounts.signUp({ email: 'nope', name: 'A', password: 'password1' })).rejects.toMatchObject({
      code: 'INVALID',
    });
    await expect(accounts.signUp({ email: 'a@b.co', name: 'A', password: 'short' })).rejects.toMatchObject({
      code: 'INVALID',
    });
    await expect(
      accounts.signUp({ email: 'a@b.co', name: '  ', password: 'password1' }),
    ).rejects.toMatchObject({
      code: 'INVALID',
    });
  });

  test('closed sign-up still lets the first account in', async () => {
    const accounts = new Accounts(db, { openSignup: false });
    expect(accounts.signupOpen).toBe(true);
    await accounts.signUp({ email: 'admin@example.com', name: 'Admin', password: 'password1' });
    expect(accounts.signupOpen).toBe(false);
    await expect(
      accounts.signUp({ email: 'b@example.com', name: 'B', password: 'password1' }),
    ).rejects.toMatchObject({ code: 'FORBIDDEN' });
  });

  test('sessions: sign in, expire, sign out, password change signs out other sessions', async () => {
    let now = new Date('2026-12-07T10:00:00Z');
    const accounts = new Accounts(db, { now: () => now });
    const u = await accounts.signUp({ email: 'a@example.com', name: 'A', password: 'password1' });
    await expect(accounts.signIn('a@example.com', 'nope-nope')).rejects.toMatchObject({
      code: 'UNAUTHORIZED',
    });
    await expect(accounts.signIn('who@example.com', 'password1')).rejects.toMatchObject({
      code: 'UNAUTHORIZED',
    });
    expect((await accounts.signIn('A@example.com', 'password1')).id).toBe(u.id);

    const a = accounts.createSession(u.id);
    const b = accounts.createSession(u.id);
    expect(a.token).toMatch(/^lbs_/);
    expect(db.get('SELECT 1 FROM sessions WHERE token_hash = ?', a.token)).toBeUndefined(); // stored hashed
    expect(accounts.sessionUser(a.token)?.id).toBe(u.id);

    await accounts.changePassword(u.id, 'password1', 'password2', a.token);
    expect(accounts.sessionUser(a.token)?.id).toBe(u.id);
    expect(accounts.sessionUser(b.token)).toBeUndefined();
    await expect(accounts.changePassword(u.id, 'password1', 'password3')).rejects.toMatchObject({
      code: 'UNAUTHORIZED',
    });

    accounts.endSession(a.token);
    expect(accounts.sessionUser(a.token)).toBeUndefined();

    const c = accounts.createSession(u.id);
    now = new Date('2027-01-07T10:00:01Z'); // 31 days later
    expect(accounts.sessionUser(c.token)).toBeUndefined();
  });

  test('too many failed sign-ins are rate limited', async () => {
    const accounts = new Accounts(db);
    await accounts.signUp({ email: 'a@example.com', name: 'A', password: 'password1' });
    for (let i = 0; i < 10; i++)
      await expect(accounts.signIn('a@example.com', `wrong-${i}xx`, '1.2.3.4')).rejects.toMatchObject({
        code: 'UNAUTHORIZED',
      });
    await expect(accounts.signIn('a@example.com', 'password1', '5.6.7.8')).rejects.toMatchObject({
      code: 'RATE_LIMITED',
    });
  });
});

describe('account server (HTTP)', () => {
  let root: string;
  let cleanup: () => Promise<void>;
  let db: AccountDb;
  let app: FastifyInstance;

  beforeEach(async () => {
    ({ root, cleanup } = await tempRoot());
    db = new AccountDb(':memory:');
    ({ app } = await buildApp({ hosted: { accounts: new Accounts(db), dataDir: root, debounceMs: 5 } }));
  });
  afterEach(async () => {
    await app.close();
    db.close();
    await cleanup();
  });

  const cookieOf = (res: { headers: Record<string, unknown> }) =>
    String(res.headers['set-cookie']).split(';')[0]!;

  async function signUp(email: string, name: string) {
    const res = await app.inject({
      method: 'POST',
      url: '/api/auth/signup',
      payload: { email, name, password: 'password1' },
    });
    expect(res.statusCode).toBe(201);
    expect(String(res.headers['set-cookie'])).toMatch(/HttpOnly; SameSite=Lax/);
    return { cookie: cookieOf(res), body: res.json() as { teams: Array<{ id: string }> } };
  }

  test('signed out: pages work, the API asks to sign in', async () => {
    expect((await app.inject('/api/auth/state')).json()).toMatchObject({
      mode: 'accounts',
      signupOpen: true,
      firstUser: true,
    });
    expect((await app.inject('/api/health')).statusCode).toBe(200);
    const res = await app.inject('/api/boards');
    expect(res.statusCode).toBe(401);
    expect(res.json()).toMatchObject({ error: { code: 'UNAUTHORIZED' } });
  });

  test('each person sees only their team’s boards', async () => {
    const sara = await signUp('sara@example.com', 'Sara');
    const omar = await signUp('omar@example.com', 'Omar');
    const created = await app.inject({
      method: 'POST',
      url: '/api/boards',
      headers: { cookie: sara.cookie },
      payload: { title: 'Visa auto-renew' },
    });
    expect(created.statusCode).toBe(201);
    const list = (cookie: string) => app.inject({ url: '/api/boards', headers: { cookie } });
    expect((await list(sara.cookie)).json()).toEqual([expect.objectContaining({ id: 'visa-auto-renew' })]);
    expect((await list(omar.cookie)).json()).toEqual([]);
    expect(
      (await app.inject({ url: '/api/boards/visa-auto-renew', headers: { cookie: omar.cookie } })).statusCode,
    ).toBe(404);
    // Asking for someone else's team is refused.
    const res = await app.inject({
      url: '/api/boards',
      headers: { cookie: omar.cookie, 'x-logicboard-team': sara.body.teams[0]!.id },
    });
    expect(res.statusCode).toBe(403);
    // The board is in the database.
    expect(
      db.get('SELECT 1 FROM documents WHERE path = ?', 'boards/visa-auto-renew/board.json'),
    ).toBeTruthy();
  });

  test('sign in, me, rename, sign out', async () => {
    await signUp('sara@example.com', 'Sara');
    const bad = await app.inject({
      method: 'POST',
      url: '/api/auth/signin',
      payload: { email: 'sara@example.com', password: 'nope-nope' },
    });
    expect(bad.statusCode).toBe(401);
    const ok = await app.inject({
      method: 'POST',
      url: '/api/auth/signin',
      payload: { email: 'sara@example.com', password: 'password1' },
    });
    const cookie = cookieOf(ok);
    expect((await app.inject({ url: '/api/auth/me', headers: { cookie } })).json()).toMatchObject({
      user: { email: 'sara@example.com', name: 'Sara' },
    });
    const renamed = await app.inject({
      method: 'PATCH',
      url: '/api/auth/me',
      headers: { cookie },
      payload: { name: 'Sara Ali' },
    });
    expect(renamed.json()).toMatchObject({ user: { name: 'Sara Ali' } });
    await app.inject({ method: 'POST', url: '/api/auth/signout', headers: { cookie } });
    expect((await app.inject({ url: '/api/auth/me', headers: { cookie } })).statusCode).toBe(401);
  });

  test('a second team, chosen with select', async () => {
    const sara = await signUp('sara@example.com', 'Sara');
    const team = await app.inject({
      method: 'POST',
      url: '/api/auth/teams',
      headers: { cookie: sara.cookie },
      payload: { name: 'Payments' },
    });
    const id = (team.json() as { id: string }).id;
    const select = await app.inject({
      method: 'POST',
      url: `/api/auth/teams/${id}/select`,
      headers: { cookie: sara.cookie },
    });
    const both = `${sara.cookie}; ${cookieOf(select)}`;
    await app.inject({
      method: 'POST',
      url: '/api/boards',
      headers: { cookie: both },
      payload: { title: 'Refunds' },
    });
    expect((await app.inject({ url: '/api/boards', headers: { cookie: both } })).json()).toHaveLength(1);
    expect((await app.inject({ url: '/api/boards', headers: { cookie: sara.cookie } })).json()).toEqual([]);
  });

  test('cross-site writes are refused', async () => {
    const sara = await signUp('sara@example.com', 'Sara');
    const res = await app.inject({
      method: 'POST',
      url: '/api/boards',
      headers: { cookie: sara.cookie, origin: 'https://evil.example', host: 'board.example.com' },
      payload: { title: 'X' },
    });
    expect(res.statusCode).toBe(403);
  });

  test('WebSocket and MCP need a session', async () => {
    const sara = await signUp('sara@example.com', 'Sara');
    await app.listen({ port: 0, host: '127.0.0.1' });
    const url = `http://127.0.0.1:${(app.server.address() as { port: number }).port}`;
    await expect(TestClient.connect(url)).rejects.toThrow(/401/);
    const tab = await TestClient.connect(url, { cookie: sara.cookie });
    await tab.waitFor('boards:list');
    tab.close();

    const init = {
      jsonrpc: '2.0',
      id: 1,
      method: 'initialize',
      params: { protocolVersion: '2025-03-26', capabilities: {}, clientInfo: { name: 'test', version: '1' } },
    };
    const headers = { 'content-type': 'application/json', accept: 'application/json, text/event-stream' };
    const refused = await fetch(`${url}/mcp`, { method: 'POST', headers, body: JSON.stringify(init) });
    expect(refused.status).toBe(401);
    const token = sara.cookie.split('=')[1]!;
    const ok = await fetch(`${url}/mcp`, {
      method: 'POST',
      headers: { ...headers, authorization: `Bearer ${decodeURIComponent(token)}` },
      body: JSON.stringify(init),
    });
    expect(ok.status).toBe(200);
    await ok.body?.cancel();
  });
});
