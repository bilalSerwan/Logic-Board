import { existsSync } from 'node:fs';
import { appendFile, readFile } from 'node:fs/promises';
import { dirname, join, resolve } from 'node:path';
import { fileURLToPath } from 'node:url';
import { BoardStore, VERSION, WORKSPACE_DIR, slugify } from '@logicboard/core';
import { authHeaders, isLoopback, newToken } from './auth.js';
import { EXPORT_FORMATS, TEXT_FORMATS, exportBoard, type ExportFormat } from './export.js';
import { findRunningServer } from './runtime.js';
import { gettingStartedSketch } from './sketch.js';
import { startServer } from './start.js';

const HELP = `LogicBoard ${VERSION}: one board per feature, drawn and read by your AI agents.

Usage
  logicboard [--cwd <dir>] [--port <n>] [--no-open]   Start the board for this repo and open the browser
  logicboard --host 0.0.0.0 --token <secret|auto>     Team mode: share the board on your network
                                                      (every request needs the token; env LOGICBOARD_TOKEN)
  logicboard init [--cwd <dir>]                       Create .logicboard/ with a sample board
  logicboard mcp [--cwd <dir>]                        MCP server over stdio for AI agents (starts the board if needed)
  logicboard mcp --server <url> [--team <id>]         Same, for a team's boards on an account server
                                                      (uses your login, or env LOGICBOARD_API_TOKEN)
  logicboard login <url>                              Sign this computer in to an account server (approve in the browser)
  logicboard logout <url>                             Sign out and revoke this computer's token
  logicboard push --server <url> [--team <id>] [board …]
                                                      Copy this repo's boards to a team (same id: replaced)
  logicboard pull --server <url> [--team <id>] [board …]
                                                      Copy a team's boards into this repo's .logicboard/
  logicboard export <board> [--format md|prompt|png|svg|excalidraw] [--cwd <dir>]
                                                      Export a board to .logicboard/exports/ (default md;
                                                      prompt = text to paste into any AI chat;
                                                      png/svg/excalidraw need the board open in a browser)
  logicboard serve [--data <dir>] [--host <h>] [--port <n>] [--no-open-signup]
                                                      Account server: people sign up, create teams and
                                                      invite each other; boards live in <dir>/logicboard.db
                                                      (default ./logicboard-data; env LOGICBOARD_DATA)
  logicboard --version | --help
`;

export interface CliArgs {
  command: string;
  positional: string[];
  cwd: string;
  port: number | undefined;
  open: boolean;
  help: boolean;
  version: boolean;
  format: string | undefined;
  host: string | undefined;
  token: string | undefined;
  data: string | undefined;
  openSignup: boolean;
  server: string | undefined;
  team: string | undefined;
}

export function parseArgs(argv: string[]): CliArgs {
  const args: CliArgs = {
    command: 'start',
    positional: [],
    cwd: process.cwd(),
    port: undefined,
    open: !process.env.CI,
    help: false,
    version: false,
    format: undefined,
    host: undefined,
    token: process.env.LOGICBOARD_TOKEN || undefined,
    data: process.env.LOGICBOARD_DATA || undefined,
    openSignup: true,
    server: process.env.LOGICBOARD_SERVER || undefined,
    team: undefined,
  };
  const rest = [...argv];
  while (rest.length) {
    const arg = rest.shift()!;
    if (arg === '--cwd') args.cwd = resolve(rest.shift() ?? '.');
    else if (arg === '--port') args.port = Number(rest.shift());
    else if (arg === '--no-open') args.open = false;
    else if (arg === '--format') args.format = rest.shift();
    else if (arg === '--host') args.host = rest.shift();
    else if (arg === '--token') args.token = rest.shift();
    else if (arg === '--data') args.data = rest.shift();
    else if (arg === '--no-open-signup') args.openSignup = false;
    else if (arg === '--server') args.server = rest.shift();
    else if (arg === '--team') args.team = rest.shift();
    else if (arg === '--help' || arg === '-h') args.help = true;
    else if (arg === '--version' || arg === '-v') args.version = true;
    else if (arg.startsWith('-')) throw new Error(`Unknown option ${arg}\n\n${HELP}`);
    else if (
      args.command === 'start' &&
      args.positional.length === 0 &&
      ['init', 'mcp', 'export', 'start', 'serve', 'login', 'logout', 'push', 'pull'].includes(arg)
    )
      args.command = arg;
    else args.positional.push(arg);
  }
  if (args.port !== undefined && !Number.isInteger(args.port)) throw new Error('--port needs a number');
  if (args.token === 'auto') args.token = newToken();
  if (args.token !== undefined && args.token.length < 12)
    throw new Error('--token needs at least 12 characters (or --token auto to generate one).');
  return args;
}

/** The repo root: the nearest folder (from cwd up) with `.logicboard/` or `.git`, else cwd. */
export function findRoot(cwd: string): string {
  for (const marker of [WORKSPACE_DIR, '.git']) {
    let dir = resolve(cwd);
    for (;;) {
      if (existsSync(join(dir, marker))) return dir;
      const parent = dirname(dir);
      if (parent === dir) break;
      dir = parent;
    }
  }
  return resolve(cwd);
}

/** The built web app: next to the compiled CLI when installed, or packages/web/dist in this monorepo. */
function findWebDir(): string | undefined {
  const here = dirname(fileURLToPath(import.meta.url));
  return [join(here, 'web'), join(here, '..', '..', 'web', 'dist')].find((d) =>
    existsSync(join(d, 'index.html')),
  );
}

const GITIGNORE_LINES = [`${WORKSPACE_DIR}/.runtime.json`, `${WORKSPACE_DIR}/exports/`];

export async function init(
  root: string,
  log: (line: string) => void = console.log,
  opts: { sample?: boolean } = {},
): Promise<void> {
  const store = await BoardStore.open(root);
  const existed = await store.exists();
  await store.init();
  if ((opts.sample ?? true) && (!existed || store.list().length === 0)) {
    const board = await store.create({ title: 'Getting started' });
    store.setFree(board.id, { elements: gettingStartedSketch() });
  }
  await store.close();

  const gitignore = join(root, '.gitignore');
  const current = existsSync(gitignore) ? await readFile(gitignore, 'utf8') : '';
  const missing = GITIGNORE_LINES.filter((l) => !current.split(/\r?\n/).includes(l));
  if (missing.length) {
    const prefix = current && !current.endsWith('\n') ? '\n' : '';
    await appendFile(gitignore, `${prefix}${missing.join('\n')}\n`);
  }

  log(existed ? `LogicBoard workspace already exists in ${root}` : `Created ${join(root, WORKSPACE_DIR)}/`);
  log('');
  log('Next:');
  log('  npx logicboard                                   # open the board in your browser');
  log('  claude mcp add logicboard -- npx logicboard mcp  # let Claude Code read and draw');
}

async function start(args: CliArgs): Promise<void> {
  const root = findRoot(args.cwd);
  const openBrowser = async (url: string) => {
    if (!args.open) return;
    const { default: open } = await import('open');
    await open(url).catch(() => undefined);
  };

  const running = await findRunningServer(root);
  if (running) {
    console.log(`LogicBoard is already running for ${root}\n  ${running.url}`);
    await openBrowser(running.url);
    return;
  }

  const webDir = findWebDir();
  if (args.host && !isLoopback(args.host) && !args.token)
    throw new Error(
      `--host ${args.host} shares the board on your network, so it needs a team token: add --token <secret> or --token auto.`,
    );
  const server = await startServer({
    root,
    ...(args.port ? { port: args.port } : {}),
    ...(args.host ? { host: args.host } : {}),
    ...(args.token ? { token: args.token } : {}),
    webDir,
  });
  const workspace = await server.store.exists();
  console.log(`LogicBoard ${VERSION}`);
  console.log(
    `  repo   ${root}${workspace ? '' : '  (no .logicboard/ yet: create it from the browser or run `logicboard init`)'}`,
  );
  console.log(`  board  ${server.url}`);
  if (server.shareUrl) {
    console.log(`  team   ${server.shareUrl}`);
    console.log(
      '         share this link: opening it once logs a browser in. Agents send "Authorization: Bearer <token>".',
    );
  }
  if (!webDir) console.log('  note   web app not built: run `pnpm build` (API and WebSocket still work)');
  console.log('  stop   Ctrl+C');
  await openBrowser(server.shareUrl ?? server.url);

  const stop = async () => {
    // Never hang on shutdown: give open connections a few seconds, then exit anyway.
    setTimeout(() => process.exit(0), 3000).unref();
    await server.close();
    process.exit(0);
  };
  process.once('SIGINT', () => void stop());
  process.once('SIGTERM', () => void stop());
}

async function serve(args: CliArgs): Promise<void> {
  const { startHosted } = await import('./serve.js');
  const webDir = findWebDir();
  const server = await startHosted({
    dataDir: args.data ?? resolve(args.cwd, 'logicboard-data'),
    ...(args.host ? { host: args.host } : {}),
    ...(args.port !== undefined ? { port: args.port } : {}),
    openSignup: args.openSignup,
    webDir,
  });
  console.log(`LogicBoard ${VERSION} account server`);
  console.log(`  data   ${resolve(args.data ?? resolve(args.cwd, 'logicboard-data'))}`);
  console.log(`  open   ${server.url}`);
  console.log(
    server.accounts.hasUsers
      ? `  signup ${args.openSignup ? 'open to anyone' : 'by invite link only'}`
      : '  first  the first account you create becomes the admin',
  );
  if (!webDir) console.log('  note   web app not built: run `pnpm build`');
  console.log('  stop   Ctrl+C');
  const stop = async () => {
    setTimeout(() => process.exit(0), 3000).unref();
    await server.close();
    process.exit(0);
  };
  process.once('SIGINT', () => void stop());
  process.once('SIGTERM', () => void stop());
}

/**
 * `logicboard export <board> --format …`. Goes through the running server when there is one (it
 * can ask the open tab to draw PNG / SVG); Markdown also works with no server.
 */
export async function exportCommand(
  root: string,
  board: string | undefined,
  format: string,
  log: (line: string) => void = console.log,
): Promise<string> {
  if (!board) throw new Error('Usage: logicboard export <board> [--format md|prompt|png|svg|excalidraw]');
  if (!(EXPORT_FORMATS as readonly string[]).includes(format))
    throw new Error(`Unknown format "${format}". Use md, prompt, png, svg or excalidraw.`);
  const running = await findRunningServer(root);
  if (running) {
    const headers = authHeaders(running.token);
    const boards = (await (await fetch(`${running.url}/api/boards`, { headers })).json()) as Array<{
      id: string;
      title: string;
    }>;
    const id = boards.find((b) => b.id === board || b.title === board || b.id === slugify(board))?.id;
    if (!id) throw new Error(`No board "${board}". Boards: ${boards.map((b) => b.id).join(', ') || 'none'}.`);
    const res = await fetch(`${running.url}/api/boards/${encodeURIComponent(id)}/export`, {
      method: 'POST',
      headers: { ...headers, 'content-type': 'application/json' },
      body: JSON.stringify({ format }),
    });
    const body = (await res.json()) as { path?: string; error?: { message: string } };
    if (!res.ok || !body.path) throw new Error(body.error?.message ?? `Export failed (${res.status}).`);
    log(`Wrote ${body.path}`);
    return body.path;
  }
  if (!TEXT_FORMATS.includes(format as ExportFormat)) {
    throw new Error(
      `${format} export is drawn by the board in your browser. Start LogicBoard (\`logicboard\`), keep the board open, and run this again. Markdown and prompt work without it: --format md or --format prompt.`,
    );
  }
  const store = await BoardStore.open(root);
  try {
    if (!(await store.exists()))
      throw new Error(`No .logicboard/ workspace in ${root}. Run \`logicboard init\` first.`);
    const id = store.list().find((b) => b.id === board || b.title === board || b.id === slugify(board))?.id;
    if (!id)
      throw new Error(
        `No board "${board}". Boards: ${
          store
            .list()
            .map((b) => b.id)
            .join(', ') || 'none'
        }.`,
      );
    const r = await exportBoard(store, id, format as ExportFormat);
    log(`Wrote ${r.path}`);
    return r.path;
  } finally {
    await store.close();
  }
}

export async function main(argv = process.argv.slice(2)): Promise<void> {
  const args = parseArgs(argv);
  if (args.version) return void console.log(VERSION);
  if (args.help) return void console.log(HELP);
  switch (args.command) {
    case 'start':
      return start(args);
    case 'init':
      return init(findRoot(args.cwd));
    case 'mcp': {
      const { runBridge } = await import('./mcp/bridge.js');
      if (args.server) {
        const { serverUrl, tokenFor } = await import('./credentials.js');
        const url = serverUrl(args.server);
        const token = await tokenFor(url);
        if (!token)
          throw new Error(
            `Not signed in to ${url}. Run: logicboard login ${url}  (or set LOGICBOARD_API_TOKEN)`,
          );
        await runBridge({ root: findRoot(args.cwd), remote: { url, token, team: args.team } });
        return;
      }
      await runBridge({ root: findRoot(args.cwd) });
      return;
    }
    case 'login': {
      const target = args.positional[0] ?? args.server;
      if (!target) throw new Error('Usage: logicboard login <server url>');
      const { login } = await import('./credentials.js');
      await login(target, {
        openBrowser: async (url) => {
          if (!args.open) return;
          const { default: open } = await import('open');
          await open(url);
        },
      });
      return;
    }
    case 'logout': {
      const target = args.positional[0] ?? args.server;
      if (!target) throw new Error('Usage: logicboard logout <server url>');
      const { logout } = await import('./credentials.js');
      await logout(target);
      return;
    }
    case 'serve':
      return serve(args);
    case 'push':
    case 'pull': {
      if (!args.server)
        throw new Error(`Usage: logicboard ${args.command} --server <url> [--team <id>] [board …]`);
      const remote = await import('./sync-remote.js');
      await remote[args.command](findRoot(args.cwd), {
        server: args.server,
        team: args.team,
        boards: args.positional,
      });
      return;
    }
    case 'export':
      await exportCommand(findRoot(args.cwd), args.positional[0], args.format ?? 'md');
      return;
  }
}

const isEntry = process.argv[1] && resolve(process.argv[1]) === fileURLToPath(import.meta.url);
if (isEntry) {
  main().catch((err: unknown) => {
    console.error(err instanceof Error ? err.message : err);
    process.exit(1);
  });
}
