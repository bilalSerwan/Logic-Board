import { join, resolve } from 'node:path';
import { AccountDb } from './accounts/db.js';
import { Accounts } from './accounts/service.js';
import { buildApp } from './app.js';

export interface HostedServerOptions {
  /** Folder for the database (logicboard.db) and exports. */
  dataDir: string;
  host?: string;
  port?: number;
  webDir?: string | undefined;
  openSignup?: boolean;
  logger?: boolean;
  debounceMs?: number;
}

export interface HostedServer {
  url: string;
  port: number;
  accounts: Accounts;
  close: () => Promise<void>;
}

/**
 * The account server (`logicboard serve`): people sign in, each team has its boards in one
 * SQLite file. Put an HTTPS proxy (Caddy, nginx) in front of it for use beyond this machine.
 */
export async function startHosted(opts: HostedServerOptions): Promise<HostedServer> {
  const dataDir = resolve(opts.dataDir);
  const db = new AccountDb(join(dataDir, 'logicboard.db'));
  const accounts = new Accounts(db, { openSignup: opts.openSignup ?? true });
  // Known once listening; MCP results link to it.
  const where: { url?: string } = {};
  const { app, closeAll } = await buildApp({
    hosted: {
      accounts,
      dataDir,
      ...(opts.debounceMs === undefined ? {} : { debounceMs: opts.debounceMs }),
    },
    webDir: opts.webDir,
    logger: opts.logger ?? false,
    url: () => where.url,
  });
  const host = opts.host ?? '127.0.0.1';
  await app.listen({ host, port: opts.port ?? 4317 });
  const port = (app.server.address() as { port: number }).port;
  const local = host === '0.0.0.0' || host === '::' ? '127.0.0.1' : host.includes(':') ? `[${host}]` : host;
  const url = `http://${local}:${port}`;
  where.url = url;
  let closed = false;
  return {
    url,
    port,
    accounts,
    close: async () => {
      if (closed) return;
      closed = true;
      closeAll();
      await app.close();
      db.close();
    },
  };
}
