import { join } from 'node:path';
import { BoardStore, LogicBoardError } from '@logicboard/core';
import type { FastifyInstance, FastifyReply, FastifyRequest } from 'fastify';
import { z } from 'zod';
import { makeWorkspace, type Workspace } from '../workspace.js';
import { SqliteBackend } from './db.js';
import { SESSION_DAYS, type Accounts, type TeamInfo, type User } from './service.js';

export const SESSION_COOKIE = 'lb_session';
export const TEAM_COOKIE = 'lb_team';
export const TEAM_HEADER = 'x-logicboard-team';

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

const SignUpBody = z.object({ email: z.string(), name: z.string(), password: z.string() });
const SignInBody = z.object({ email: z.string(), password: z.string() });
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

  const userFor = (req: FastifyRequest): { user: User; token?: string } | undefined => {
    const bearer = /^Bearer\s+(\S+)\s*$/i.exec(req.headers.authorization ?? '')?.[1];
    if (bearer) {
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

  const startSession = (req: FastifyRequest, reply: FastifyReply, user: User) => {
    const { token } = accounts.createSession(user.id);
    reply.header('set-cookie', cookie(req, SESSION_COOKIE, token, SESSION_DAYS * 24 * 3600));
    return me(user);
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
    const body = parse(SignUpBody, req.body);
    const user = await accounts.signUp(body);
    return reply.code(201).send(startSession(req, reply, user));
  });

  app.post('/api/auth/signin', async (req, reply) => {
    const body = parse(SignInBody, req.body);
    const user = await accounts.signIn(body.email, body.password, req.ip);
    return startSession(req, reply, user);
  });

  app.post('/api/auth/signout', async (req, reply) => {
    if (req.sessionToken) accounts.endSession(req.sessionToken);
    reply.header('set-cookie', cookie(req, SESSION_COOKIE, '', 0));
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
    reply.header('set-cookie', cookie(req, TEAM_COOKIE, team.id, 365 * 24 * 3600));
    return team;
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
