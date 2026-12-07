import { spawn } from 'node:child_process';
import { StreamableHTTPClientTransport } from '@modelcontextprotocol/sdk/client/streamableHttp.js';
import { StdioServerTransport } from '@modelcontextprotocol/sdk/server/stdio.js';
import { isJSONRPCRequest, type JSONRPCMessage } from '@modelcontextprotocol/sdk/types.js';
import { existsSync } from 'node:fs';
import { WORKSPACE_DIR } from '@logicboard/core';
import { join } from 'node:path';
import { init } from '../cli.js';
import { authHeaders } from '../auth.js';
import { findRunningServer, type RuntimeInfo } from '../runtime.js';

export interface BridgeOptions {
  root: string;
  /** An account server instead of the repo's local server, with a personal API token. */
  remote?: { url: string; token: string; team?: string | undefined };
  /** Command that starts the server in the background; default: this CLI with --no-open. */
  serverCommand?: { command: string; args: string[] };
  /** How long to wait for a started server. Default 20 s. */
  startTimeoutMs?: number;
  log?: (msg: string) => void;
  stdin?: NodeJS.ReadableStream;
  stdout?: NodeJS.WritableStream;
}

/** The running server for this repo, starting one in the background when there is none. */
export async function ensureServer(opts: BridgeOptions): Promise<RuntimeInfo> {
  // Connecting an agent means this repo uses LogicBoard: create .logicboard/ (without the sample board).
  if (!existsSync(join(opts.root, WORKSPACE_DIR, 'config.json'))) {
    await init(opts.root, () => undefined, { sample: false });
    opts.log?.(`created ${join(opts.root, WORKSPACE_DIR)}/`);
  }
  const running = await findRunningServer(opts.root);
  if (running) return running;
  const cmd = opts.serverCommand ?? {
    command: process.execPath,
    args: [...process.execArgv, process.argv[1]!, '--cwd', opts.root, '--no-open'],
  };
  opts.log?.(`starting LogicBoard for ${opts.root}`);
  const child = spawn(cmd.command, cmd.args, {
    detached: true,
    stdio: 'ignore',
    env: { ...process.env, CI: '' },
  });
  child.unref();
  const deadline = Date.now() + (opts.startTimeoutMs ?? 20_000);
  while (Date.now() < deadline) {
    await new Promise((r) => setTimeout(r, 150));
    const info = await findRunningServer(opts.root);
    if (info) return info;
  }
  throw new Error(
    `LogicBoard did not start within ${Math.round((opts.startTimeoutMs ?? 20_000) / 1000)} s. Run "npx logicboard" in ${opts.root} to see why.`,
  );
}

/**
 * `logicboard mcp`: an MCP server on stdio that forwards every message to the running app's
 * /mcp endpoint. The app is the only process that writes .logicboard/, so several agents and the
 * browser never write the same files at once.
 */
export async function runBridge(opts: BridgeOptions): Promise<{ close: () => Promise<void>; url: string }> {
  const log = opts.log ?? ((m: string) => process.stderr.write(`[logicboard] ${m}\n`));
  const info = opts.remote ? { url: opts.remote.url } : await ensureServer({ ...opts, log });
  const headers = opts.remote
    ? {
        authorization: `Bearer ${opts.remote.token}`,
        ...(opts.remote.team ? { 'x-logicboard-team': opts.remote.team } : {}),
      }
    : authHeaders((info as RuntimeInfo).token);
  const http = new StreamableHTTPClientTransport(new URL(`${info.url}/mcp`), {
    requestInit: { headers },
  });
  const stdio = new StdioServerTransport(
    opts.stdin as ConstructorParameters<typeof StdioServerTransport>[0],
    opts.stdout as ConstructorParameters<typeof StdioServerTransport>[1],
  );
  let closing = false;

  const close = async () => {
    if (closing) return;
    closing = true;
    await http.close().catch(() => undefined);
    await stdio.close().catch(() => undefined);
  };

  stdio.onmessage = (message: JSONRPCMessage) => {
    http.send(message).catch((err: unknown) => {
      const text = `LogicBoard at ${info.url} is not reachable (${err instanceof Error ? err.message : String(err)}). Restart your agent's MCP connection.`;
      log(text);
      if (isJSONRPCRequest(message)) {
        void stdio.send({ jsonrpc: '2.0', id: message.id, error: { code: -32000, message: text } });
      }
    });
  };
  http.onmessage = (message: JSONRPCMessage) => {
    void stdio.send(message);
  };
  http.onerror = (err: Error) => log(`http: ${err.message}`);
  stdio.onclose = () => void close();

  await http.start();
  await stdio.start();
  log(`MCP bridge connected to ${info.url}/mcp`);
  return { close, url: info.url };
}
