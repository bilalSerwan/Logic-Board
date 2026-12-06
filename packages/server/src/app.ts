import { existsSync } from 'node:fs';
import { join } from 'node:path';
import fastifyStatic from '@fastify/static';
import fastifyWebsocket from '@fastify/websocket';
import { LogicBoardError, type BoardStore } from '@logicboard/core';
import Fastify, { type FastifyInstance } from 'fastify';
import { registerRoutes } from './http/routes.js';
import { Hub } from './ws/hub.js';

export interface AppOptions {
  store: BoardStore;
  /** Folder with the built web app (index.html). Omit to serve the API only. */
  webDir?: string | undefined;
  logger?: boolean;
  onWorkspaceCreated?: () => Promise<void>;
}

const STATUS_BY_CODE: Record<string, number> = { NOT_FOUND: 404, INVALID: 400, CONFLICT: 409, IO: 500 };

export async function buildApp(opts: AppOptions): Promise<{ app: FastifyInstance; hub: Hub }> {
  const app = Fastify({ logger: opts.logger ?? false, bodyLimit: 1024 * 1024 });
  const hub = new Hub(opts.store);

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
  registerRoutes(app, { store: opts.store, onWorkspaceCreated: opts.onWorkspaceCreated ?? (async () => {}) });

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
        !/\.[a-z0-9]+$/i.test(path)
      ) {
        return reply.sendFile('index.html');
      }
      return reply
        .code(404)
        .send({ error: { code: 'NOT_FOUND', message: `${req.method} ${req.url} not found` } });
    });
  }

  return { app, hub };
}
