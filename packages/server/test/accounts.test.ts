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

describe('invites, members, reset links', () => {
  let db: AccountDb;
  let accounts: Accounts;
  let now: Date;
  beforeEach(() => {
    db = new AccountDb(':memory:');
    now = new Date('2026-12-07T10:00:00Z');
    accounts = new Accounts(db, { now: () => now, openSignup: false });
  });
  afterEach(() => db.close());

  const person = (email: string, join?: (id: string) => void) =>
    accounts.signUp({ email, name: email.split('@')[0]!, password: 'password1', ...(join ? { join } : {}) });

  test('an invite link joins once, within 7 days, for its email only', async () => {
    const owner = await person('owner@example.com');
    const team = accounts.teams(owner.id)[0]!;
    const { token, invite } = accounts.createInvite(team.id, owner.id);
    expect(token).toMatch(/^lbi_/);
    expect(accounts.invites(team.id)).toEqual([invite]);
    expect(accounts.inviteInfo(token)).toMatchObject({
      teamName: team.name,
      invitedBy: 'owner',
      role: 'member',
    });

    // Sign-up is closed, but an invite lets a new person in, straight into the team.
    const sara = await person('sara@example.com', (id) => accounts.useInvite(token, id));
    expect(accounts.teams(sara.id)).toEqual([{ id: team.id, name: team.name, role: 'member' }]);
    expect(accounts.invites(team.id)).toEqual([]);
    expect(() => accounts.inviteInfo(token)).toThrow(/already used/);

    const forOmar = accounts.createInvite(team.id, owner.id, { email: 'Omar@example.com' });
    const other = await person('other@example.com', (id) =>
      accounts.useInvite(accounts.createInvite(team.id, owner.id).token, id),
    );
    expect(() => accounts.acceptInvite(forOmar.token, other.id)).toThrow(/for omar@example.com/);

    const late = accounts.createInvite(team.id, owner.id);
    now = new Date('2026-12-14T10:00:01Z');
    expect(() => accounts.inviteInfo(late.token)).toThrow(/expired/);
  });

  test('a refused invite does not create the account', async () => {
    const owner = await person('owner@example.com');
    const team = accounts.teams(owner.id)[0]!;
    const { token, invite } = accounts.createInvite(team.id, owner.id);
    accounts.revokeInvite(team.id, invite.id);
    await expect(person('sara@example.com', (id) => accounts.useInvite(token, id))).rejects.toThrow(
      /cancelled/,
    );
    expect(accounts.userByEmail('sara@example.com')).toBeUndefined();
  });

  test('roles: the last owner cannot step down or leave', async () => {
    const owner = await person('owner@example.com');
    const team = accounts.teams(owner.id)[0]!;
    const sara = await person('sara@example.com', (id) =>
      accounts.useInvite(accounts.createInvite(team.id, owner.id).token, id),
    );
    expect(() => accounts.setRole(team.id, owner.id, 'member')).toThrow(/at least one owner/);
    expect(() => accounts.removeMember(team.id, owner.id)).toThrow(/last owner/);
    accounts.setRole(team.id, sara.id, 'owner');
    accounts.removeMember(team.id, owner.id);
    expect(accounts.members(team.id)).toEqual([expect.objectContaining({ id: sara.id, role: 'owner' })]);
  });

  test('reset links: made by an owner or the admin, one use, sign out everywhere', async () => {
    const admin = await person('admin@example.com');
    const team = accounts.teams(admin.id)[0]!;
    const sara = await person('sara@example.com', (id) =>
      accounts.useInvite(accounts.createInvite(team.id, admin.id).token, id),
    );
    expect(() => accounts.createResetLink(sara.id, admin.id)).toThrow(/owner or the admin/);
    const session = accounts.createSession(sara.id);
    const { token } = accounts.createResetLink(admin.id, sara.id);
    expect(accounts.resetUser(token)?.id).toBe(sara.id);
    await accounts.useResetLink(token, 'new-password');
    expect(accounts.sessionUser(session.token)).toBeUndefined();
    expect((await accounts.signIn('sara@example.com', 'new-password')).id).toBe(sara.id);
    await expect(accounts.useResetLink(token, 'again-again')).rejects.toMatchObject({ code: 'NOT_FOUND' });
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

  test('invite flow over HTTP: owner invites, a new person signs up with the link and edits', async () => {
    const owner = await signUp('owner@example.com', 'Owner');
    await app.inject({
      method: 'POST',
      url: '/api/boards',
      headers: { cookie: owner.cookie },
      payload: { title: 'Checkout' },
    });
    const made = await app.inject({
      method: 'POST',
      url: '/api/team/invites',
      headers: { cookie: owner.cookie, host: 'board.example.com' },
      payload: {},
    });
    expect(made.statusCode).toBe(201);
    const { url } = made.json() as { url: string };
    expect(url).toMatch(/^http:\/\/board\.example\.com\/#\/invite\/lbi_/);
    const token = url.split('/invite/')[1]!;
    expect((await app.inject(`/api/auth/invites/${token}`)).json()).toMatchObject({ invitedBy: 'Owner' });

    const res = await app.inject({
      method: 'POST',
      url: '/api/auth/signup',
      payload: { email: 'sara@example.com', name: 'Sara', password: 'password1', invite: token },
    });
    expect(res.statusCode).toBe(201);
    const cookies = ([] as string[])
      .concat(res.headers['set-cookie'] as string[])
      .map((c) => c.split(';')[0]);
    expect(cookies).toHaveLength(2); // session + team
    const sara = cookies.join('; ');
    expect((await app.inject({ url: '/api/boards', headers: { cookie: sara } })).json()).toEqual([
      expect.objectContaining({ id: 'checkout' }),
    ]);

    const team = (await app.inject({ url: '/api/team', headers: { cookie: owner.cookie } })).json() as {
      members: Array<{ id: string; name: string }>;
    };
    expect(team.members.map((m) => m.name).sort()).toEqual(['Owner', 'Sara']);
    // Members cannot manage; they see no invites.
    const asSara = await app.inject({ url: '/api/team', headers: { cookie: sara } });
    expect(asSara.json()).toMatchObject({ team: { role: 'member' }, invites: [] });
    expect(
      (await app.inject({ method: 'POST', url: '/api/team/invites', headers: { cookie: sara }, payload: {} }))
        .statusCode,
    ).toBe(403);

    // The owner removes Sara: she no longer sees the team's boards.
    const saraId = team.members.find((m) => m.name === 'Sara')!.id;
    await app.inject({
      method: 'DELETE',
      url: `/api/team/members/${saraId}`,
      headers: { cookie: owner.cookie },
    });
    expect((await app.inject({ url: '/api/boards', headers: { cookie: sara } })).statusCode).toBe(403);
  });

  test('reset link over HTTP', async () => {
    const owner = await signUp('owner@example.com', 'Owner');
    const made = await app.inject({
      method: 'POST',
      url: '/api/team/invites',
      headers: { cookie: owner.cookie },
      payload: {},
    });
    const token = (made.json() as { url: string }).url.split('/invite/')[1]!;
    await app.inject({
      method: 'POST',
      url: '/api/auth/signup',
      payload: { email: 'sara@example.com', name: 'Sara', password: 'password1', invite: token },
    });
    const team = (await app.inject({ url: '/api/team', headers: { cookie: owner.cookie } })).json() as {
      members: Array<{ id: string; name: string }>;
    };
    const saraId = team.members.find((m) => m.name === 'Sara')!.id;
    const link = await app.inject({
      method: 'POST',
      url: `/api/team/members/${saraId}/reset-link`,
      headers: { cookie: owner.cookie },
    });
    const reset = (link.json() as { url: string }).url.split('/reset/')[1]!;
    expect((await app.inject(`/api/auth/reset/${reset}`)).json()).toEqual({
      email: 'sara@example.com',
      name: 'Sara',
    });
    const done = await app.inject({
      method: 'POST',
      url: `/api/auth/reset/${reset}`,
      payload: { password: 'brand-new-1' },
    });
    expect(done.statusCode).toBe(200);
    const signin = await app.inject({
      method: 'POST',
      url: '/api/auth/signin',
      payload: { email: 'sara@example.com', password: 'brand-new-1' },
    });
    expect(signin.statusCode).toBe(200);
  });
});
