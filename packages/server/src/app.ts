import { existsSync } from 'node:fs';
import { join } from 'node:path';
import fastifyStatic from '@fastify/static';
import fastifyWebsocket from '@fastify/websocket';
import { LogicBoardError, type BoardStore, type BrowserExportFormat } from '@logicboard/core';
import Fastify, { type FastifyInstance } from 'fastify';
import { registerAuth } from './auth.js';
import { CodeIndex } from './code.js';
import { registerRoutes } from './http/routes.js';
import { registerMcp } from './mcp/http.js';
import { Hub } from './ws/hub.js';

export interface AppOptions {
  store: BoardStore;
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
};

export async function buildApp(
  opts: AppOptions,
): Promise<{ app: FastifyInstance; hub: Hub; mcp: ReturnType<typeof registerMcp>; code: CodeIndex }> {
  // forceCloseConnections: on shutdown, close idle keep-alive connections instead of waiting for them.
  const app = Fastify({ logger: opts.logger ?? false, bodyLimit: 1024 * 1024, forceCloseConnections: true });
  registerAuth(app, opts.token);
  const code = new CodeIndex(opts.store, { watch: opts.watchCode ?? true });
  const hub = new Hub(opts.store, code);
  void code.start();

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
  hub.register(app);
  const onWorkspaceCreated = opts.onWorkspaceCreated ?? (async () => {});
  const render = (boardId: string, format: BrowserExportFormat) =>
    hub.renderExport(boardId, format, opts.url?.());
  registerRoutes(app, { store: opts.store, onWorkspaceCreated, render });
  const mcp = registerMcp(
    app,
    {
      store: opts.store,
      onWorkspaceCreated,
      render,
      code,
      ...(opts.url ? { url: opts.url } : {}),
    },
    // With a team token, remote agents are allowed: the token is the check.
    { remote: !!opts.token },
  );
  app.addHook('onClose', async () => {
    await mcp.close();
    await code.close();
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

  return { app, hub, mcp, code };
}
