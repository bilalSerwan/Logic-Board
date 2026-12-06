import { existsSync } from 'node:fs';
import { BoardStore } from '@logicboard/core';
import { buildApp } from './app.js';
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
}

export interface RunningServer {
  url: string;
  port: number;
  store: BoardStore;
  close: () => Promise<void>;
}

export async function startServer(opts: StartOptions): Promise<RunningServer> {
  const host = opts.host ?? '127.0.0.1';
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
  const { app, hub } = await buildApp({
    store,
    webDir: opts.webDir,
    logger: opts.logger ?? false,
    url: () => info?.url,
    onWorkspaceCreated: async () => {
      await startWatching();
      if (info)
        await writeRuntime({
          ...info,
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
      info = { url: `http://${host}:${actual}`, port: actual };
      break;
    } catch (err) {
      if ((err as NodeJS.ErrnoException).code !== 'EADDRINUSE' || port >= first + retries) throw err;
    }
  }

  await startWatching();
  if (await store.exists()) {
    await writeRuntime({ ...info, pid: process.pid, root: opts.root, startedAt: new Date().toISOString() });
  }

  let closed = false;
  return {
    ...info,
    store,
    close: async () => {
      if (closed) return;
      closed = true;
      hub.closeAll();
      await watcher?.close();
      await app.close();
      await store.close();
      await removeRuntime(opts.root);
    },
  };
}
