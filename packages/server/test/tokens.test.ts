import { mkdtemp, readFile, rm, stat } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { Client } from '@modelcontextprotocol/sdk/client/index.js';
import { StreamableHTTPClientTransport } from '@modelcontextprotocol/sdk/client/streamableHttp.js';
import { afterEach, beforeEach, describe, expect, test } from 'vitest';
import { credentialsFile, login, logout, savedLogin, serverUrl } from '../src/credentials.js';
import { startHosted, type HostedServer } from '../src/index.js';
import { tempRoot } from './helpers.js';

let root: string;
let cleanup: () => Promise<void>;
let srv: HostedServer;
let cookie: string;

beforeEach(async () => {
  ({ root, cleanup } = await tempRoot());
  srv = await startHosted({ dataDir: root, port: 0, debounceMs: 5 });
  const res = await fetch(`${srv.url}/api/auth/signup`, {
    method: 'POST',
    headers: { 'content-type': 'application/json' },
    body: JSON.stringify({ email: 'sara@example.com', name: 'Sara', password: 'password1' }),
  });
  cookie = res.headers.getSetCookie()[0]!.split(';')[0]!;
});
afterEach(async () => {
  await srv.close();
  await cleanup();
});

const api = (path: string, init: RequestInit & { auth?: string } = {}) =>
  fetch(`${srv.url}${path}`, {
    ...init,
    headers: {
      ...(init.body ? { 'content-type': 'application/json' } : {}),
      ...(init.auth ? { authorization: `Bearer ${init.auth}` } : { cookie }),
    },
  });

describe('personal API tokens', () => {
  test('create, use, list with last used, revoke', async () => {
    const made = await api('/api/auth/tokens', { method: 'POST', body: JSON.stringify({ name: 'CI' }) });
    expect(made.status).toBe(201);
    const { token, info } = (await made.json()) as { token: string; info: { id: string } };
    expect(token).toMatch(/^lbp_/);
    expect((await api('/api/boards', { auth: token })).status).toBe(200);
    const list = (await (await api('/api/auth/tokens')).json()) as Array<{
      name: string;
      lastUsedAt: string;
    }>;
    expect(list).toEqual([expect.objectContaining({ name: 'CI', lastUsedAt: expect.any(String) })]);
    expect(JSON.stringify(list)).not.toContain(token); // never shown again
    await api(`/api/auth/tokens/${info.id}`, { method: 'DELETE' });
    expect((await api('/api/boards', { auth: token })).status).toBe(401);
  });

  test('MCP with a token credits the person on change sets', async () => {
    const { token } = (await (
      await api('/api/auth/tokens', { method: 'POST', body: JSON.stringify({ name: 'Agent' }) })
    ).json()) as { token: string };
    const client = new Client({ name: 'claude-code', version: '1.0.0' });
    await client.connect(
      new StreamableHTTPClientTransport(new URL(`${srv.url}/mcp`), {
        requestInit: { headers: { authorization: `Bearer ${token}` } },
      }),
    );
    await client.callTool({ name: 'create_board', arguments: { title: 'Payments' } });
    await client.callTool({
      name: 'begin_changeset',
      arguments: { boardId: 'payments', title: 'Add refund' },
    });
    await client.callTool({
      name: 'upsert_rule',
      arguments: { boardId: 'payments', text: 'Refund only within 30 days' },
    });
    await client.close();
    const row = srv.accounts.db.get<{ content: Uint8Array }>(
      "SELECT content FROM documents WHERE path LIKE 'boards/payments/changesets/%'",
    );
    const cs = JSON.parse(Buffer.from(row!.content).toString('utf8')) as { person: string; client: string };
    expect(cs).toMatchObject({ person: 'Sara', client: 'claude-code' });
  });
});

describe('logicboard login', () => {
  let configDir: string;
  beforeEach(async () => {
    configDir = await mkdtemp(join(tmpdir(), 'lb-config-'));
    process.env.LOGICBOARD_CONFIG_DIR = configDir;
  });
  afterEach(async () => {
    delete process.env.LOGICBOARD_CONFIG_DIR;
    await rm(configDir, { recursive: true, force: true });
  });

  test('server url normalising', () => {
    expect(serverUrl('board.example.com/')).toBe('https://board.example.com');
    expect(serverUrl('localhost:4317')).toBe('http://localhost:4317');
    expect(serverUrl('http://10.0.0.5:4317')).toBe('http://10.0.0.5:4317');
  });

  test('approve in the browser, the CLI saves a token; logout revokes it', async () => {
    const lines: string[] = [];
    const saved = await login(srv.url, {
      log: (l) => lines.push(l),
      intervalMs: 20,
      // The "browser": the signed-in person opens the page and approves.
      openBrowser: async (url) => {
        const code = url.split('/device/')[1]!;
        const info = (await (await api(`/api/auth/device/${code}`)).json()) as { client: string };
        expect(info.client).toBe('logicboard CLI');
        await api(`/api/auth/device/${code}/approve`, { method: 'POST' });
      },
    });
    expect(lines[0]).toMatch(/approve code [A-Z2-9]{4}-[A-Z2-9]{4}/);
    expect(saved).toMatchObject({ name: 'Sara', email: 'sara@example.com' });
    expect((await stat(credentialsFile())).mode & 0o777).toBe(0o600);
    expect(JSON.parse(await readFile(credentialsFile(), 'utf8'))).toMatchObject({
      servers: { [srv.url]: { token: expect.stringMatching(/^lbp_/) } },
    });
    expect((await api('/api/boards', { auth: saved.token })).status).toBe(200);
    // The token is named for this computer in Settings.
    const tokens = (await (await api('/api/auth/tokens')).json()) as Array<{ name: string }>;
    expect(tokens[0]!.name).toMatch(/^logicboard CLI on /);

    await logout(srv.url, () => undefined);
    expect(await savedLogin(srv.url)).toBeUndefined();
    expect((await api('/api/boards', { auth: saved.token })).status).toBe(401);
  });

  test('a denied login fails', async () => {
    await expect(
      login(srv.url, {
        log: () => undefined,
        intervalMs: 20,
        openBrowser: async (url) => {
          await api(`/api/auth/device/${url.split('/device/')[1]!}/deny`, { method: 'POST' });
        },
      }),
    ).rejects.toThrow(/denied/);
  });

  test('approving needs a signed-in person', async () => {
    const start = (await (
      await fetch(`${srv.url}/api/auth/device`, {
        method: 'POST',
        headers: { 'content-type': 'application/json' },
        body: '{}',
      })
    ).json()) as {
      userCode: string;
    };
    const res = await fetch(`${srv.url}/api/auth/device/${start.userCode}/approve`, { method: 'POST' });
    expect(res.status).toBe(401);
  });
});
