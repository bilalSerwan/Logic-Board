import { dirname, join } from 'node:path';
import { fileURLToPath } from 'node:url';
import { Client } from '@modelcontextprotocol/sdk/client/index.js';
import { StdioClientTransport } from '@modelcontextprotocol/sdk/client/stdio.js';
import type { CallToolResult } from '@modelcontextprotocol/sdk/types.js';
import { afterEach, beforeEach, expect, test } from 'vitest';
import { init } from '../src/cli.js';
import { findRunningServer, readRuntime } from '../src/runtime.js';
import { startServer } from '../src/start.js';
import { tempRoot } from './helpers.js';

const cli = join(dirname(fileURLToPath(import.meta.url)), '..', 'src', 'cli.ts');
const tsx = import.meta.resolve('tsx');
let root: string;
let cleanup: () => Promise<void>;

beforeEach(async () => {
  ({ root, cleanup } = await tempRoot());
});

afterEach(async () => {
  const info = await readRuntime(root);
  if (info) {
    try {
      process.kill(info.pid);
    } catch {
      // already gone
    }
  }
  await cleanup();
});

function bridge(): StdioClientTransport {
  return new StdioClientTransport({
    command: process.execPath,
    args: ['--conditions=@logicboard/source', '--import', tsx, cli, 'mcp', '--cwd', root],
    cwd: root,
    env: { ...process.env, CI: '1' } as Record<string, string>,
    stderr: 'pipe',
  });
}

test(
  'logicboard mcp starts the server when none runs, then forwards tools over stdio',
  { timeout: 30_000 },
  async () => {
    expect(await findRunningServer(root)).toBeUndefined();
    const client = new Client({ name: 'claude-code', version: '2.1' });
    await client.connect(bridge());
    expect(client.getServerVersion()?.name).toBe('logicboard');

    const res = (await client.callTool({
      name: 'create_board',
      arguments: { title: 'Via stdio' },
    })) as CallToolResult;
    expect(res.structuredContent).toEqual({ boardId: 'via-stdio', created: true, template: 'blank' });
    const list = (await client.callTool({ name: 'list_boards', arguments: {} })) as CallToolResult;
    expect(list.content[0]).toMatchObject({ text: 'via-stdio: Via stdio (0 open notes, 0 to review)' });
    await client.close();

    // The server keeps running for the browser and the next agent.
    const running = await findRunningServer(root);
    expect(running).toBeDefined();
    const boards = (await (await fetch(`${running!.url}/api/boards`)).json()) as Array<{ id: string }>;
    expect(boards.map((b) => b.id)).toEqual(['via-stdio']); // no sample board for agent-made workspaces
  },
);

test('logicboard mcp reuses a running server', { timeout: 30_000 }, async () => {
  await init(root, () => undefined);
  const server = await startServer({ root, port: 4617, portRetries: 50 });
  try {
    const client = new Client({ name: 'gemini-cli', version: '1' });
    await client.connect(bridge());
    await client.callTool({ name: 'create_board', arguments: { title: 'Shared' } });
    expect(server.store.has('shared')).toBe(true);
    await client.close();
  } finally {
    await server.close();
  }
});
