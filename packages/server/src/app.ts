import { existsSync } from 'node:fs';
import { join } from 'node:path';
import fastifyStatic from '@fastify/static';
import fastifyWebsocket from '@fastify/websocket';
import { LogicBoardError, type BoardStore } from '@logicboard/core';
import Fastify, { type FastifyInstance } from 'fastify';
import type { HostedOptions } from './accounts/http.js';
import { registerAuth } from './auth.js';
import { registerRoutes } from './http/routes.js';
import { registerMcp } from './mcp/http.js';
import { makeWorkspace, workspaceOf, type Workspace } from './workspace.js';

export interface AppOptions {
  /** Local mode: the repo's boards. Give this or `hosted`. */
  store?: BoardStore;
  /** Account server: people sign in and each team has its own boards in the database. */
  hosted?: HostedOptions;
  /** Folder with the built web app (index.html). Omit to serve the API only. */
  webDir?: string | undefined;
  logger?: boolean;
  onWorkspaceCreated?: () => Promise<void>;
  /** Base URL once listening, for links in MCP results. */
  url?: () => string | undefined;
  /** Watch the folders Function cards point at (default true). Tests turn it off. */
  watchCode?: boolean;
  /** Team mode: every request needs this token (cookie, Bearer header or ?token=). */
  token?: string | undefined;
}

const STATUS_BY_CODE: Record<string, number> = {
  NOT_FOUND: 404,
  INVALID: 400,
  CONFLICT: 409,
  IO: 500,
  UNAVAILABLE: 503,
  UNAUTHORIZED: 401,
  FORBIDDEN: 403,
  RATE_LIMITED: 429,
};

export async function buildApp(opts: AppOptions): Promise<{
  app: FastifyInstance;
  /** Local mode: the repo's workspace. */
  local?: Workspace;
  mcp: ReturnType<typeof registerMcp>;
  closeAll: () => void;
}> {
  // forceCloseConnections: on shutdown, close idle keep-alive connections instead of waiting for them.
  const app = Fastify({
    logger: opts.logger ?? false,
    bodyLimit: 1024 * 1024,
    forceCloseConnections: true,
    // The account server runs behind an HTTPS proxy: trust its X-Forwarded-* headers.
    trustProxy: !!opts.hosted,
  });

  let local: Workspace | undefined;
  let closeWorkspaces: () => Promise<void>;
  let closeAll: () => void;
  if (opts.hosted) {
    // Loaded only for the account server: local mode never touches node:sqlite.
    const { registerAccounts } = await import('./accounts/http.js');
    const hosted = registerAccounts(app, { ...opts.hosted, ...(opts.url ? { url: opts.url } : {}) });
    closeWorkspaces = hosted.close;
    closeAll = hosted.closeAll;
  } else {
    if (!opts.store) throw new Error('buildApp needs a store (local mode) or hosted options.');
    registerAuth(app, opts.token);
    const ws = makeWorkspace('local', opts.store, {
      code: { watch: opts.watchCode ?? true },
      ...(opts.url ? { url: opts.url } : {}),
      ...(opts.onWorkspaceCreated ? { onWorkspaceCreated: opts.onWorkspaceCreated } : {}),
    });
    local = ws;
    app.addHook('onRequest', async (req) => {
      req.workspace = ws;
    });
    // The web app asks which sign-in, if any, this server has.
    app.get('/api/auth/state', async () => ({ mode: opts.token ? 'team' : 'local' }));
    closeWorkspaces = ws.close;
    closeAll = () => ws.hub.closeAll();
  }

  app.addContentTypeParser(
    /^image\//,
    { parseAs: 'buffer', bodyLimit: 10 * 1024 * 1024 },
    (_req, body, done) => done(null, body),
  );

  app.setErrorHandler((err, _req, reply) => {
    if (err instanceof LogicBoardError) {
      return reply
        .code(STATUS_BY_CODE[err.code] ?? 500)
        .send({ error: { code: err.code, message: err.message } });
    }
    const status = (err as { statusCode?: number }).statusCode ?? 500;
    if (status >= 500) app.log.error(err);
    return reply
      .code(status)
      .send({ error: { code: status >= 500 ? 'IO' : 'INVALID', message: (err as Error).message } });
  });

  await app.register(fastifyWebsocket);
  app.get('/ws', { websocket: true }, (socket, req) => {
    // The auth hook already refused upgrades without access; this is a last guard.
    if (!req.workspace) return socket.close(1008, 'sign in first');
    req.workspace.hub.connect(socket, req.user ? { id: req.user.id, name: req.user.name } : undefined);
  });
  registerRoutes(app);
  const mcp = registerMcp(
    app,
    (req) => {
      const ws = workspaceOf(req);
      return {
        store: ws.store,
        render: ws.render,
        onWorkspaceCreated: ws.onWorkspaceCreated,
        ...(ws.code ? { code: ws.code } : {}),
        ...(opts.url ? { url: opts.url } : {}),
        ...(req.user ? { person: req.user.name } : {}),
      };
    },
    // With a team token or accounts, remote agents are allowed: the token or session is the check.
    {
      remote: !!opts.token || !!opts.hosted,
      owner: (req) => `${req.user?.id ?? ''}/${req.workspace?.key ?? ''}`,
    },
  );
  app.addHook('onClose', async () => {
    await mcp.close();
    await closeWorkspaces();
  });

  if (opts.webDir && existsSync(join(opts.webDir, 'index.html'))) {
    await app.register(fastifyStatic, { root: opts.webDir, wildcard: false });
    // Single-page app: unknown non-API GETs get index.html.
    app.setNotFoundHandler((req, reply) => {
      const path = req.url.split('?')[0] ?? '';
      // Routes like /b/x get the app; missing files (/fonts/x.woff2) get a real 404.
      if (
        req.method === 'GET' &&
        !path.startsWith('/api/') &&
        path !== '/ws' &&
        path !== '/mcp' &&
        !/\.[a-z0-9]+$/i.test(path)
      ) {
        return reply.sendFile('index.html');
      }
      return reply
        .code(404)
        .send({ error: { code: 'NOT_FOUND', message: `${req.method} ${req.url} not found` } });
    });
  }

  return { app, ...(local ? { local } : {}), mcp, closeAll };
}
