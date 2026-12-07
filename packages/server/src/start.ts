import { existsSync } from 'node:fs';
import { hostname } from 'node:os';
import { BoardStore } from '@logicboard/core';
import { buildApp } from './app.js';
import { isLoopback } from './auth.js';
import { removeRuntime, writeRuntime } from './runtime.js';
import { watchBoards } from './watch.js';

export interface StartOptions {
  root: string;
  host?: string;
  /** First port to try. Default: config.json `port`, else 4317. */
  port?: number;
  /** How many following ports to try when the first is taken. Default 20. */
  portRetries?: number;
  webDir?: string | undefined;
  logger?: boolean;
  debounceMs?: number;
  /** Team mode: required for any host other than loopback. */
  token?: string | undefined;
}

export interface RunningServer {
  /** Address for this machine (local tools, runtime file). */
  url: string;
  /** Team mode: the link to share, with the token, e.g. http://build-box:4317/?token=…. */
  shareUrl?: string;
  port: number;
  store: BoardStore;
  close: () => Promise<void>;
}

export async function startServer(opts: StartOptions): Promise<RunningServer> {
  const host = opts.host ?? '127.0.0.1';
  if (!isLoopback(host) && !opts.token)
    throw new Error(
      `Refusing to listen on ${host} without a team token: anyone on the network could edit your boards. Add --token <secret> (or --token auto).`,
    );
  const store = await BoardStore.open(
    opts.root,
    opts.debounceMs === undefined ? {} : { debounceMs: opts.debounceMs },
  );

  let watcher: { close: () => Promise<void> } | undefined;
  const startWatching = async () => {
    if (watcher || !existsSync(store.paths.boards)) return;
    watcher = watchBoards(store, (err) => console.error('[logicboard] watcher:', err));
  };

  let info: { url: string; port: number } | undefined;
  let shareUrl: string | undefined;
  const { app, closeAll } = await buildApp({
    store,
    webDir: opts.webDir,
    logger: opts.logger ?? false,
    token: opts.token,
    url: () => info?.url,
    onWorkspaceCreated: async () => {
      await startWatching();
      if (info)
        await writeRuntime({
          ...info,
          ...(opts.token ? { token: opts.token } : {}),
          pid: process.pid,
          root: opts.root,
          startedAt: new Date().toISOString(),
        });
    },
  });

  const first = opts.port ?? store.config.port;
  const retries = opts.portRetries ?? 20;
  for (let port = first; ; port++) {
    try {
      await app.listen({ host, port });
      const actual = (app.server.address() as { port: number }).port;
      // Bound to all interfaces: local tools use loopback; people get the machine's name.
      const anyHost = host === '0.0.0.0' || host === '::';
      const local = anyHost ? '127.0.0.1' : host.includes(':') ? `[${host}]` : host;
      info = { url: `http://${local}:${actual}`, port: actual };
      if (opts.token)
        shareUrl = `http://${anyHost ? hostname() : local}:${actual}/?token=${encodeURIComponent(opts.token)}`;
      break;
    } catch (err) {
      if ((err as NodeJS.ErrnoException).code !== 'EADDRINUSE' || port >= first + retries) throw err;
    }
  }

  await startWatching();
  if (await store.exists()) {
    await writeRuntime({
      ...info,
      ...(opts.token ? { token: opts.token } : {}),
      pid: process.pid,
      root: opts.root,
      startedAt: new Date().toISOString(),
    });
  }

  let closed = false;
  return {
    ...info,
    ...(shareUrl ? { shareUrl } : {}),
    store,
    close: async () => {
      if (closed) return;
      closed = true;
      closeAll();
      await watcher?.close();
      await app.close();
      await store.close();
      await removeRuntime(opts.root);
    },
  };
}
