import { BoardStore, slugify } from '@logicboard/core';
import { serverUrl, tokenFor } from './credentials.js';

/**
 * `logicboard push` / `pull`: copy boards between this repo's .logicboard/ and a team on an
 * account server. A board with the same id is replaced on the other side; change sets stay.
 */

export interface RemoteOptions {
  server: string;
  team?: string | undefined;
  /** Board ids or titles; all boards when empty. */
  boards: string[];
  log?: (line: string) => void;
}

interface Bundle {
  board: { id: string; title: string };
  layout: unknown;
  assets: Record<string, string>;
}

async function remote(opts: RemoteOptions) {
  const base = serverUrl(opts.server);
  const token = await tokenFor(base);
  if (!token) throw new Error(`Not signed in to ${base}. Run: logicboard login ${base}`);
  const headers: Record<string, string> = {
    authorization: `Bearer ${token}`,
    ...(opts.team ? { 'x-logicboard-team': opts.team } : {}),
  };
  const call = async <T>(method: string, path: string, body?: unknown): Promise<T> => {
    const res = await fetch(`${base}${path}`, {
      method,
      headers: body === undefined ? headers : { ...headers, 'content-type': 'application/json' },
      ...(body === undefined ? {} : { body: JSON.stringify(body) }),
    });
    const data = (await res.json().catch(() => ({}))) as T & { error?: { message: string } };
    if (res.status === 401)
      throw new Error(`${base} did not accept your login. Run: logicboard login ${base}`);
    if (!res.ok) throw new Error(data.error?.message ?? `${method} ${path} failed (${res.status})`);
    return data;
  };
  return { base, call };
}

const pick = <T extends { id: string; title: string }>(all: T[], wanted: string[]): T[] => {
  if (!wanted.length) return all;
  return wanted.map((w) => {
    const hit = all.find((b) => b.id === w || b.title === w || b.id === slugify(w));
    if (!hit) throw new Error(`No board "${w}". Boards: ${all.map((b) => b.id).join(', ') || 'none'}.`);
    return hit;
  });
};

export async function push(root: string, opts: RemoteOptions): Promise<string[]> {
  const log = opts.log ?? console.log;
  const { base, call } = await remote(opts);
  const store = await BoardStore.open(root);
  try {
    if (!(await store.exists())) throw new Error(`No .logicboard/ in ${root}. Nothing to push.`);
    const boards = pick(
      store.list().filter((b) => !b.error),
      opts.boards,
    );
    for (const b of boards) {
      const { board, layout } = store.get(b.id);
      const assets: Record<string, string> = {};
      for (const name of await store.listAssets(b.id)) {
        const bytes = await store.readAsset(b.id, name);
        if (bytes) assets[name] = Buffer.from(bytes).toString('base64');
      }
      await call('PUT', `/api/boards/${encodeURIComponent(b.id)}/bundle`, { board, layout, assets });
      log(`pushed ${b.id}  (${board.title})`);
    }
    log(`${boards.length} board${boards.length === 1 ? '' : 's'} pushed to ${base}`);
    return boards.map((b) => b.id);
  } finally {
    await store.close();
  }
}

export async function pull(root: string, opts: RemoteOptions): Promise<string[]> {
  const log = opts.log ?? console.log;
  const { base, call } = await remote(opts);
  const list = await call<Array<{ id: string; title: string; error?: string }>>('GET', '/api/boards');
  const boards = pick(
    list.filter((b) => !b.error),
    opts.boards,
  );
  const store = await BoardStore.open(root, { init: true });
  try {
    for (const b of boards) {
      const bundle = await call<Bundle>('GET', `/api/boards/${encodeURIComponent(b.id)}/bundle`);
      const assets = Object.fromEntries(
        Object.entries(bundle.assets).map(([name, b64]) => [name, Buffer.from(b64, 'base64')]),
      );
      await store.importBoard({ board: bundle.board, layout: bundle.layout, assets });
      log(`pulled ${b.id}  (${b.title})`);
    }
    log(
      `${boards.length} board${boards.length === 1 ? '' : 's'} from ${base} written to ${root}/.logicboard/`,
    );
    return boards.map((b) => b.id);
  } finally {
    await store.close();
  }
}
