import { chmod, readFile, rm } from 'node:fs/promises';
import { join } from 'node:path';
import { WORKSPACE_DIR, writeFileAtomic } from '@logicboard/core';
import { authHeaders } from './auth.js';

export interface RuntimeInfo {
  url: string;
  port: number;
  pid: number;
  root: string;
  startedAt: string;
  /** Team mode: the token, so local tools (CLI, `logicboard mcp`) can still talk to the server. */
  token?: string;
}

export const runtimeFile = (root: string) => join(root, WORKSPACE_DIR, '.runtime.json');

export async function writeRuntime(info: RuntimeInfo): Promise<void> {
  await writeFileAtomic(runtimeFile(info.root), `${JSON.stringify(info, null, 2)}\n`);
  // Holds the team token: readable by this user only.
  if (info.token) await chmod(runtimeFile(info.root), 0o600).catch(() => undefined);
}

export async function readRuntime(root: string): Promise<RuntimeInfo | undefined> {
  try {
    return JSON.parse(await readFile(runtimeFile(root), 'utf8')) as RuntimeInfo;
  } catch {
    return undefined;
  }
}

export async function removeRuntime(root: string, pid = process.pid): Promise<void> {
  const info = await readRuntime(root);
  if (info?.pid === pid) await rm(runtimeFile(root), { force: true });
}

/** A server that answers /api/health for the same repo, if one is running. */
export async function findRunningServer(root: string): Promise<RuntimeInfo | undefined> {
  const info = await readRuntime(root);
  if (!info) return undefined;
  try {
    const res = await fetch(`${info.url}/api/health`, {
      signal: AbortSignal.timeout(800),
      headers: authHeaders(info.token),
    });
    const health = (await res.json()) as { root?: string };
    return health.root === root ? info : undefined;
  } catch {
    return undefined;
  }
}
