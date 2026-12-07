import { afterEach, beforeEach, describe, expect, test } from 'vitest';
import { findRunningServer, startServer, type RunningServer } from '../src/index.js';
import { parseArgs } from '../src/cli.js';
import { TestClient, tempRoot } from './helpers.js';

const TOKEN = 'team-secret-0123456789';
let root: string;
let cleanup: () => Promise<void>;
let server: RunningServer;

beforeEach(async () => {
  ({ root, cleanup } = await tempRoot());
  server = await startServer({ root, port: 0, debounceMs: 5, token: TOKEN });
  await fetch(`${server.url}/api/workspace/init`, {
    method: 'POST',
    headers: { authorization: `Bearer ${TOKEN}` },
  });
});

afterEach(async () => {
  await server.close();
  await cleanup();
});

const bearer = { authorization: `Bearer ${TOKEN}` };

describe('team mode', () => {
  test('no token, wrong token: 401 (JSON for the API, a short page for browsers)', async () => {
    expect((await fetch(`${server.url}/api/boards`)).status).toBe(401);
    const wrong = await fetch(`${server.url}/api/boards`, { headers: { authorization: 'Bearer nope' } });
    expect(wrong.status).toBe(401);
    expect(((await wrong.json()) as { error: { code: string } }).error.code).toBe('UNAUTHORIZED');
    const page = await fetch(`${server.url}/`, { headers: { accept: 'text/html' } });
    expect(page.status).toBe(401);
    expect(await page.text()).toMatch(/shared with a team/);
  });

  test('Bearer header works for agents and scripts', async () => {
    expect((await fetch(`${server.url}/api/boards`, { headers: bearer })).status).toBe(200);
  });

  test('the shared link logs a browser in with a cookie and drops the token from the address', async () => {
    const res = await fetch(`${server.url}/b/x?token=${TOKEN}&a=1`, { redirect: 'manual' });
    expect(res.status).toBe(303);
    expect(res.headers.get('location')).toBe('/b/x?a=1');
    const cookie = res.headers.get('set-cookie')!;
    expect(cookie).toMatch(/^lb_token=[0-9a-f]{64}; Path=\/; HttpOnly; SameSite=Lax/);
    expect(cookie).not.toContain(TOKEN);
    const value = cookie.split(';')[0]!;
    expect((await fetch(`${server.url}/api/boards`, { headers: { cookie: value } })).status).toBe(200);
    // The WebSocket goes through the same check.
    const ws = await TestClient.connect(server.url, { cookie: value });
    expect(await ws.waitFor('hello')).toBeTruthy();
    ws.close();
    await expect(TestClient.connect(server.url)).rejects.toThrow(/401/);
  });

  test('remote agents may use /mcp with the token (local-only otherwise)', async () => {
    const init = (headers: Record<string, string>) =>
      fetch(`${server.url}/mcp`, {
        method: 'POST',
        headers: {
          host: 'build-box:4317',
          'content-type': 'application/json',
          accept: 'application/json, text/event-stream',
          ...headers,
        },
        body: JSON.stringify({
          jsonrpc: '2.0',
          id: 1,
          method: 'initialize',
          params: {
            protocolVersion: '2025-06-18',
            capabilities: {},
            clientInfo: { name: 't', version: '1' },
          },
        }),
      });
    expect((await init({})).status).toBe(401);
    expect((await init(bearer)).status).toBe(200);
  });

  test('local tools find the server through the runtime file (which holds the token)', async () => {
    expect((await findRunningServer(root))?.token).toBe(TOKEN);
  });

  test('sharing on the network without a token is refused', async () => {
    await expect(startServer({ root, host: '0.0.0.0', port: 0 })).rejects.toThrow(/without a team token/);
    expect(() => parseArgs(['--token', 'short'])).toThrow(/12 characters/);
    expect(parseArgs(['--host', '0.0.0.0', '--token', 'auto']).token).toMatch(/^[\w-]{24}$/);
  });
});
