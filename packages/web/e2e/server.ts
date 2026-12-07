import { spawn, type ChildProcess } from 'node:child_process';
import { cp, mkdtemp, readFile, rm, writeFile } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';

export const repoRoot = join(import.meta.dirname, '..', '..', '..');

export interface TestServer {
  url: string;
  workdir: string;
  boardFile: (id: string, file: 'board.json' | 'layout.json') => string;
  readJson: (file: string) => Promise<Record<string, unknown>>;
  stop: () => Promise<void>;
}

/** Run the built `logicboard` CLI on a fresh temp copy of examples/demo-repo. */
export async function startServer(
  extraArgs: string[] = [],
  config: Record<string, unknown> = {},
): Promise<TestServer> {
  const workdir = await mkdtemp(join(tmpdir(), 'lb-e2e-'));
  await cp(join(repoRoot, 'examples', 'demo-repo'), workdir, { recursive: true });
  if (Object.keys(config).length) {
    const file = join(workdir, '.logicboard', 'config.json');
    const current = JSON.parse(await readFile(file, 'utf8')) as Record<string, unknown>;
    await writeFile(file, JSON.stringify({ ...current, ...config }, null, 2));
  }
  await rm(join(workdir, '.logicboard', '.runtime.json'), { force: true });
  const server: ChildProcess = spawn(
    process.execPath,
    [
      join(repoRoot, 'packages', 'server', 'bin', 'logicboard.js'),
      '--cwd',
      workdir,
      '--no-open',
      '--port',
      '0',
      ...extraArgs,
    ],
    { stdio: ['ignore', 'pipe', 'inherit'] },
  );
  const url = await new Promise<string>((resolve, reject) => {
    let out = '';
    server.stdout!.on('data', (chunk: Buffer) => {
      out += chunk.toString();
      const m = /board\s+(http:\/\/\S+)/.exec(out);
      if (m?.[1]) resolve(m[1]);
    });
    server.once('exit', (code) => reject(new Error(`server exited with ${code}: ${out}`)));
    setTimeout(() => reject(new Error(`server did not start: ${out}`)), 15_000);
  });
  return {
    url,
    workdir,
    boardFile: (id, file) => join(workdir, '.logicboard', 'boards', id, file),
    readJson: async (file) => JSON.parse(await readFile(file, 'utf8')) as Record<string, unknown>,
    stop: async () => {
      if (server.exitCode === null) {
        server.kill('SIGTERM');
        await new Promise((r) => server.once('exit', r));
      }
      await rm(workdir, { recursive: true, force: true });
    },
  };
}

/** Run `logicboard serve` (the account server) on a fresh data folder. */
export async function startAccountServer(extraArgs: string[] = []): Promise<{
  url: string;
  dataDir: string;
  stop: () => Promise<void>;
}> {
  const dataDir = await mkdtemp(join(tmpdir(), 'lb-e2e-data-'));
  const server: ChildProcess = spawn(
    process.execPath,
    [
      join(repoRoot, 'packages', 'server', 'bin', 'logicboard.js'),
      'serve',
      '--data',
      dataDir,
      '--port',
      '0',
      ...extraArgs,
    ],
    { stdio: ['ignore', 'pipe', 'inherit'] },
  );
  const url = await new Promise<string>((resolve, reject) => {
    let out = '';
    server.stdout!.on('data', (chunk: Buffer) => {
      out += chunk.toString();
      const m = /open\s+(http:\/\/\S+)/.exec(out);
      if (m?.[1]) resolve(m[1]);
    });
    server.once('exit', (code) => reject(new Error(`server exited with ${code}: ${out}`)));
    setTimeout(() => reject(new Error(`server did not start: ${out}`)), 15_000);
  });
  return {
    url,
    dataDir,
    stop: async () => {
      if (server.exitCode === null) {
        server.kill('SIGTERM');
        await new Promise((r) => server.once('exit', r));
      }
      await rm(dataDir, { recursive: true, force: true });
    },
  };
}

/** A minimal MCP client over Streamable HTTP (plain fetch), as an agent would connect. */
export async function mcpClient(url: string, name = 'e2e-agent', headers: Record<string, string> = {}) {
  let session: string | undefined;
  let id = 0;
  const post = async (body: Record<string, unknown>) => {
    const res = await fetch(`${url}/mcp`, {
      method: 'POST',
      headers: {
        'content-type': 'application/json',
        accept: 'application/json, text/event-stream',
        ...headers,
        ...(session ? { 'mcp-session-id': session } : {}),
      },
      body: JSON.stringify({ jsonrpc: '2.0', ...body }),
    });
    session ??= res.headers.get('mcp-session-id') ?? undefined;
    const text = await res.text();
    if (!res.ok) throw new Error(`MCP ${res.status}: ${text}`);
    if (!text) return undefined;
    const json = res.headers.get('content-type')?.includes('event-stream')
      ? text
          .split('\n')
          .filter((l) => l.startsWith('data:'))
          .map((l) => l.slice(5))
          .join('')
      : text;
    return JSON.parse(json) as { result?: Record<string, unknown>; error?: { message: string } };
  };
  await post({
    id: ++id,
    method: 'initialize',
    params: { protocolVersion: '2025-06-18', capabilities: {}, clientInfo: { name, version: '1.0.0' } },
  });
  await post({ method: 'notifications/initialized' });
  return {
    async call(tool: string, args: Record<string, unknown>) {
      const r = await post({ id: ++id, method: 'tools/call', params: { name: tool, arguments: args } });
      const result = r?.result as { isError?: boolean; content: Array<{ text: string }> } | undefined;
      if (!result || result.isError) throw new Error(r?.error?.message ?? result?.content[0]?.text);
      return result;
    },
  };
}
