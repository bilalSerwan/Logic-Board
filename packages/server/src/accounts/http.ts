import { randomBytes } from 'node:crypto';
import { join } from 'node:path';
import { BoardStore, LogicBoardError } from '@logicboard/core';
import type { FastifyInstance, FastifyReply, FastifyRequest } from 'fastify';
import { z } from 'zod';
import { makeWorkspace, type Workspace } from '../workspace.js';
import { SqliteBackend } from './db.js';
import {
  SESSION_DAYS,
  newSecret,
  sha256,
  type Accounts,
  type Role,
  type TeamInfo,
  type User,
} from './service.js';

export const SESSION_COOKIE = 'lb_session';
export const TEAM_COOKIE = 'lb_team';
export const TEAM_HEADER = 'x-logicboard-team';

interface DeviceLogin {
  deviceHash: string;
  client: string;
  device: string;
  expires: number;
  token?: string;
  user?: { name: string; email: string };
  denied?: boolean;
}

const DEVICE_MS = 10 * 60_000;
/** Easy to read and type: no 0/O, 1/I. */
const CODE_CHARS = 'ABCDEFGHJKLMNPQRSTUVWXYZ23456789';
const newUserCode = () => {
  const bytes = randomBytes(8);
  const chars = [...bytes].map((b) => CODE_CHARS[b % CODE_CHARS.length]).join('');
  return `${chars.slice(0, 4)}-${chars.slice(4)}`;
};

export interface HostedOptions {
  accounts: Accounts;
  /** Folder for files the server writes besides the database (exports). */
  dataDir: string;
  debounceMs?: number;
  url?: () => string | undefined;
}

export function parseCookies(header: string | undefined): Record<string, string> {
  const out: Record<string, string> = {};
  for (const part of (header ?? '').split(';')) {
    const at = part.indexOf('=');
    if (at > 0) {
      try {
        out[part.slice(0, at).trim()] = decodeURIComponent(part.slice(at + 1).trim());
      } catch {
        // A malformed cookie is ignored.
      }
    }
  }
  return out;
}

const SignUpBody = z.object({
  email: z.string(),
  name: z.string(),
  password: z.string(),
  invite: z.string().optional(),
});
const InviteBody = z.object({
  email: z.string().optional(),
  role: z.enum(['owner', 'member']).default('member'),
});
const RoleBody = z.object({ role: z.enum(['owner', 'member']) });
const ResetBody = z.object({ password: z.string() });
const SignInBody = z.object({ email: z.string(), password: z.string() });
const TokenBody = z.object({ name: z.string() });
const DeviceBody = z.object({ client: z.string().max(80).optional(), device: z.string().max(80).optional() });
const DeviceTokenBody = z.object({ deviceCode: z.string() });
const PasswordBody = z.object({ current: z.string(), next: z.string() });
const MeBody = z.object({ name: z.string() });
const TeamBody = z.object({ name: z.string() });

export function parse<T>(schema: z.ZodType<T>, body: unknown): T {
  const result = schema.safeParse(body ?? {});
  if (!result.success) throw new LogicBoardError('INVALID', z.prettifyError(result.error));
  return result.data;
}

/** Paths that need a signed-in person and a team. Pages and /api/auth/* do not. */
const needsTeam = (path: string) =>
  path === '/ws' || path === '/mcp' || (path.startsWith('/api/') && !isPublicApi(path));
const isPublicApi = (path: string) => path === '/api/health' || path.startsWith('/api/auth/');

/**
 * The account server's sign-in: a session cookie (browser) or `Authorization: Bearer` (agents)
 * resolves every request to a person; API, WebSocket and MCP requests also pick one of that
 * person's teams (header, `?team=` or the last team used) and get that team's boards.
 */
export function registerAccounts(
  app: FastifyInstance,
  opts: HostedOptions,
): { close: () => Promise<void>; closeAll: () => void; workspace: (teamId: string) => Promise<Workspace> } {
  const { accounts } = opts;
  const open = new Map<string, Promise<Workspace>>();
  let closing = false;

  const workspace = (teamId: string): Promise<Workspace> => {
    let ws = open.get(teamId);
    if (!ws) {
      ws = (async () => {
        const store = await BoardStore.open(join(opts.dataDir, 'teams', teamId), {
          backend: new SqliteBackend(accounts.db, teamId),
          init: true,
          ...(opts.debounceMs === undefined ? {} : { debounceMs: opts.debounceMs }),
        });
        // No repository on the server, so no code checks.
        return makeWorkspace(teamId, store, opts.url ? { url: opts.url } : {});
      })();
      open.set(teamId, ws);
      ws.catch(() => open.delete(teamId));
    }
    return ws;
  };

  const devices = new Map<string, DeviceLogin>();
  const sweepDevices = () => {
    const now = Date.now();
    for (const [code, d] of devices) if (d.expires <= now) devices.delete(code);
  };
  const pendingDevice = (code: string): DeviceLogin => {
    sweepDevices();
    const d = devices.get(code.toUpperCase());
    if (!d || d.token || d.denied)
      throw new LogicBoardError(
        'NOT_FOUND',
        'This login code is not valid any more. Run logicboard login again.',
      );
    return d;
  };

  /** A removed member's open tabs for that team are closed, so they stop seeing its boards. */
  const closeTabs = (teamId: string, userId: string) => {
    void open.get(teamId)?.then(
      (w) => w.hub.disconnectUser(userId),
      () => undefined,
    );
  };

  const userFor = (req: FastifyRequest): { user: User; token?: string; apiTokenId?: string } | undefined => {
    const bearer = /^Bearer\s+(\S+)\s*$/i.exec(req.headers.authorization ?? '')?.[1];
    if (bearer) {
      if (bearer.startsWith('lbp_')) {
        const found = accounts.tokenUser(bearer);
        return found ? { user: found.user, apiTokenId: found.tokenId } : undefined;
      }
      const user = accounts.sessionUser(bearer);
      return user ? { user } : undefined;
    }
    const token = parseCookies(req.headers.cookie)[SESSION_COOKIE];
    if (!token) return undefined;
    const user = accounts.sessionUser(token);
    return user ? { user, token } : undefined;
  };

  const pickTeam = (req: FastifyRequest, user: User): TeamInfo | undefined => {
    const teams = accounts.teams(user.id);
    const wanted =
      (req.headers[TEAM_HEADER] as string | undefined) ??
      new URL(req.url, 'http://local').searchParams.get('team') ??
      parseCookies(req.headers.cookie)[TEAM_COOKIE];
    if (wanted) {
      const team = teams.find((t) => t.id === wanted);
      // An explicit choice that is not allowed is an error; a stale cookie falls back.
      if (!team && wanted !== parseCookies(req.headers.cookie)[TEAM_COOKIE])
        throw new LogicBoardError('FORBIDDEN', 'You are not a member of that team.');
      if (team) return team;
    }
    return teams[0];
  };

  const refuse = (req: FastifyRequest, reply: FastifyReply, err: LogicBoardError) => {
    const status = err.code === 'FORBIDDEN' ? 403 : 401;
    if (req.headers.upgrade) {
      // A refused WebSocket upgrade: close the socket, or it lingers and keeps the server from stopping.
      reply.raw.writeHead(status, { connection: 'close', 'content-type': 'text/plain' });
      reply.raw.end(err.message);
      req.raw.socket.destroy();
      return reply.hijack();
    }
    return reply.code(status).send({ error: { code: err.code, message: err.message } });
  };

  app.addHook('onRequest', async (req, reply) => {
    const path = req.url.split('?')[0] ?? '';
    const found = userFor(req);
    if (found) {
      req.user = found.user;
      if (found.token) req.sessionToken = found.token;
      if (found.apiTokenId) req.apiTokenId = found.apiTokenId;
    }
    // A signed-in browser's state-changing request must come from this site's own pages.
    if (found?.token && !['GET', 'HEAD', 'OPTIONS'].includes(req.method) && req.headers.origin) {
      let sameSite = false;
      try {
        sameSite = new URL(req.headers.origin).host === req.headers.host;
      } catch {
        sameSite = false;
      }
      if (!sameSite)
        return refuse(req, reply, new LogicBoardError('FORBIDDEN', 'Cross-site request refused.'));
    }
    if (!needsTeam(path)) return;
    if (closing) return refuse(req, reply, new LogicBoardError('UNAUTHORIZED', 'The server is stopping.'));
    if (!found) return refuse(req, reply, new LogicBoardError('UNAUTHORIZED', 'Sign in first.'));
    try {
      const team = pickTeam(req, found.user);
      if (!team)
        throw new LogicBoardError(
          'FORBIDDEN',
          'You are not in a team yet. Create one or open an invite link.',
        );
      req.team = team;
      req.workspace = await workspace(team.id);
    } catch (err) {
      if (err instanceof LogicBoardError) return refuse(req, reply, err);
      throw err;
    }
  });

  const cookie = (req: FastifyRequest, name: string, value: string, maxAge: number) =>
    `${name}=${encodeURIComponent(value)}; Path=/; HttpOnly; SameSite=Lax; Max-Age=${maxAge}${
      req.protocol === 'https' ? '; Secure' : ''
    }`;

  /** Fastify adds each set-cookie, so one answer can set the session and the team together. */
  const setCookie = (reply: FastifyReply, value: string) => reply.header('set-cookie', value);

  const startSession = (req: FastifyRequest, reply: FastifyReply, user: User) => {
    const { token } = accounts.createSession(user.id);
    setCookie(reply, cookie(req, SESSION_COOKIE, token, SESSION_DAYS * 24 * 3600));
    return me(user);
  };

  const selectTeam = (req: FastifyRequest, reply: FastifyReply, teamId: string) =>
    setCookie(reply, cookie(req, TEAM_COOKIE, teamId, 365 * 24 * 3600));

  /** Links people open in a browser: this server's address as the browser sees it. */
  const link = (req: FastifyRequest, route: string) => `${req.protocol}://${req.headers.host}/#/${route}`;

  const teamOf = (req: FastifyRequest, need?: Role): { user: User; team: TeamInfo } => {
    if (!req.user || !req.team) throw new LogicBoardError('UNAUTHORIZED', 'Sign in first.');
    if (need === 'owner' && req.team.role !== 'owner')
      throw new LogicBoardError('FORBIDDEN', 'Only a team owner can do that.');
    return { user: req.user, team: req.team };
  };

  const me = (user: User) => ({ user, teams: accounts.teams(user.id) });

  const signedIn = (req: FastifyRequest): User => {
    if (!req.user) throw new LogicBoardError('UNAUTHORIZED', 'Sign in first.');
    return req.user;
  };

  // What the sign-in page needs to know, signed in or not.
  app.get('/api/auth/state', async (req) => ({
    mode: 'accounts',
    signupOpen: accounts.signupOpen,
    firstUser: !accounts.hasUsers,
    ...(req.user ? me(req.user) : {}),
  }));

  app.post('/api/auth/signup', async (req, reply) => {
    const { invite, ...body } = parse(SignUpBody, req.body);
    let joined: TeamInfo | undefined;
    const user = await accounts.signUp(
      invite ? { ...body, join: (id) => void (joined = accounts.useInvite(invite, id)) } : body,
    );
    if (joined) selectTeam(req, reply, joined.id);
    return reply.code(201).send(startSession(req, reply, user));
  });

  app.post('/api/auth/signin', async (req, reply) => {
    const body = parse(SignInBody, req.body);
    const user = await accounts.signIn(body.email, body.password, req.ip);
    return startSession(req, reply, user);
  });

  app.post('/api/auth/signout', async (req, reply) => {
    if (req.sessionToken) accounts.endSession(req.sessionToken);
    setCookie(reply, cookie(req, SESSION_COOKIE, '', 0));
    return { ok: true };
  });

  app.get('/api/auth/me', async (req) => me(signedIn(req)));

  app.patch('/api/auth/me', async (req) => {
    const user = signedIn(req);
    return me(accounts.rename(user.id, parse(MeBody, req.body).name));
  });

  app.post('/api/auth/password', async (req) => {
    const user = signedIn(req);
    const body = parse(PasswordBody, req.body);
    await accounts.changePassword(user.id, body.current, body.next, req.sessionToken);
    return { ok: true };
  });

  app.post('/api/auth/teams', async (req, reply) => {
    const user = signedIn(req);
    const team = accounts.createTeam(user.id, parse(TeamBody, req.body).name);
    return reply.code(201).send(team);
  });

  // Remember the team a browser works in, so the WebSocket and reloads open the same one.
  app.post<{ Params: { id: string } }>('/api/auth/teams/:id/select', async (req, reply) => {
    const user = signedIn(req);
    const team = accounts.teams(user.id).find((t) => t.id === req.params.id);
    if (!team) throw new LogicBoardError('FORBIDDEN', 'You are not a member of that team.');
    selectTeam(req, reply, team.id);
    return team;
  });

  // ---- personal API tokens ----------------------------------------------------------

  app.get('/api/auth/tokens', async (req) => accounts.apiTokens(signedIn(req).id));

  app.post('/api/auth/tokens', async (req, reply) => {
    const user = signedIn(req);
    return reply.code(201).send(accounts.createApiToken(user.id, parse(TokenBody, req.body).name));
  });

  // "current": the token this request was sent with (logicboard logout).
  app.delete<{ Params: { id: string } }>('/api/auth/tokens/:id', async (req) => {
    const user = signedIn(req);
    const id = req.params.id === 'current' ? req.apiTokenId : req.params.id;
    if (!id) throw new LogicBoardError('INVALID', 'This request was not made with an API token.');
    accounts.revokeApiToken(user.id, id);
    return { ok: true };
  });

  // ---- device login (logicboard login <server>) ------------------------------------
  // The CLI asks for a code, the person approves it in a signed-in browser, the CLI picks up a
  // personal API token. Pending logins live in memory for 10 minutes.

  app.post('/api/auth/device', async (req) => {
    const body = parse(DeviceBody, req.body);
    sweepDevices();
    if (devices.size > 1000)
      throw new LogicBoardError('RATE_LIMITED', 'Too many pending logins. Try again later.');
    const deviceCode = newSecret('lbd');
    let userCode: string;
    do userCode = newUserCode();
    while (devices.has(userCode));
    devices.set(userCode, {
      deviceHash: sha256(deviceCode),
      client: body.client ?? 'logicboard CLI',
      device: body.device ?? '',
      expires: Date.now() + DEVICE_MS,
    });
    return {
      deviceCode,
      userCode,
      verifyUrl: link(req, `device/${userCode}`),
      interval: 2,
      expiresIn: DEVICE_MS / 1000,
    };
  });

  app.get<{ Params: { code: string } }>('/api/auth/device/:code', async (req) => {
    signedIn(req);
    const d = pendingDevice(req.params.code);
    return { userCode: req.params.code.toUpperCase(), client: d.client, device: d.device };
  });

  app.post<{ Params: { code: string } }>('/api/auth/device/:code/approve', async (req) => {
    const user = signedIn(req);
    const d = pendingDevice(req.params.code);
    const name = `${d.client}${d.device ? ` on ${d.device}` : ''}`.slice(0, 80);
    d.token = accounts.createApiToken(user.id, name).token;
    d.user = { name: user.name, email: user.email };
    return { ok: true };
  });

  app.post<{ Params: { code: string } }>('/api/auth/device/:code/deny', async (req) => {
    signedIn(req);
    pendingDevice(req.params.code).denied = true;
    return { ok: true };
  });

  app.post('/api/auth/device/token', async (req) => {
    const { deviceCode } = parse(DeviceTokenBody, req.body);
    sweepDevices();
    const hash = sha256(deviceCode);
    const entry = [...devices.entries()].find(([, d]) => d.deviceHash === hash);
    if (!entry) return { status: 'expired' };
    const [code, d] = entry;
    if (d.denied) {
      devices.delete(code);
      return { status: 'denied' };
    }
    if (!d.token) return { status: 'pending' };
    devices.delete(code); // handed out once
    return { status: 'approved', token: d.token, user: d.user };
  });

  // ---- invite links (public: the page shows them before sign-in) ------------------

  app.get<{ Params: { token: string } }>('/api/auth/invites/:token', async (req) =>
    accounts.inviteInfo(req.params.token),
  );

  app.post<{ Params: { token: string } }>('/api/auth/invites/:token/accept', async (req, reply) => {
    const user = signedIn(req);
    const team = accounts.acceptInvite(req.params.token, user.id);
    selectTeam(req, reply, team.id);
    return { team, ...me(user) };
  });

  // ---- password reset links ------------------------------------------------------

  app.get<{ Params: { token: string } }>('/api/auth/reset/:token', async (req) => {
    const user = accounts.resetUser(req.params.token);
    if (!user)
      throw new LogicBoardError('NOT_FOUND', 'This reset link is not valid any more. Ask for a new one.');
    return { email: user.email, name: user.name };
  });

  app.post<{ Params: { token: string } }>('/api/auth/reset/:token', async (req, reply) => {
    const user = await accounts.useResetLink(req.params.token, parse(ResetBody, req.body).password);
    return startSession(req, reply, user);
  });

  // ---- the current team ------------------------------------------------------------

  app.get('/api/team', async (req) => {
    const { team } = teamOf(req);
    return {
      team,
      members: accounts.members(team.id),
      // Only owners see pending invites.
      invites: team.role === 'owner' ? accounts.invites(team.id) : [],
    };
  });

  app.patch('/api/team', async (req) => {
    const { team } = teamOf(req, 'owner');
    accounts.renameTeam(team.id, parse(TeamBody, req.body).name);
    return { team: accounts.teams(req.user!.id).find((t) => t.id === team.id) };
  });

  app.post('/api/team/invites', async (req, reply) => {
    const { user, team } = teamOf(req, 'owner');
    const body = parse(InviteBody, req.body);
    const { invite, token } = accounts.createInvite(team.id, user.id, {
      email: body.email?.trim() || undefined,
      role: body.role,
    });
    return reply.code(201).send({ invite, url: link(req, `invite/${token}`) });
  });

  app.delete<{ Params: { id: string } }>('/api/team/invites/:id', async (req) => {
    const { team } = teamOf(req, 'owner');
    accounts.revokeInvite(team.id, req.params.id);
    return { ok: true };
  });

  app.patch<{ Params: { id: string } }>('/api/team/members/:id', async (req) => {
    const { team } = teamOf(req, 'owner');
    accounts.setRole(team.id, req.params.id, parse(RoleBody, req.body).role);
    return { members: accounts.members(team.id) };
  });

  // Remove someone (owners), or leave the team yourself (anyone).
  app.delete<{ Params: { id: string } }>('/api/team/members/:id', async (req) => {
    const { user, team } = teamOf(req, req.params.id === req.user?.id ? undefined : 'owner');
    accounts.removeMember(team.id, req.params.id);
    if (req.params.id !== user.id) closeTabs(team.id, req.params.id);
    return { members: accounts.members(team.id) };
  });

  app.post<{ Params: { id: string } }>('/api/team/members/:id/reset-link', async (req) => {
    const { user, team } = teamOf(req, 'owner');
    if (!accounts.role(req.params.id, team.id))
      throw new LogicBoardError('NOT_FOUND', 'That person is not in this team.');
    const { token, expiresAt } = accounts.createResetLink(user.id, req.params.id);
    return { url: link(req, `reset/${token}`), expiresAt };
  });

  return {
    workspace,
    closeAll: () => {
      closing = true;
      for (const ws of open.values())
        void ws.then(
          (w) => w.hub.closeAll(),
          () => undefined,
        );
    },
    close: async () => {
      closing = true;
      const all = await Promise.allSettled(open.values());
      open.clear();
      for (const r of all)
        if (r.status === 'fulfilled') {
          await r.value.close();
          await r.value.store.close();
        }
    },
  };
}
