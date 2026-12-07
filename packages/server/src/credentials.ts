import { chmod, mkdir, readFile } from 'node:fs/promises';
import { homedir, hostname } from 'node:os';
import { dirname, join } from 'node:path';
import { writeFileAtomic } from '@logicboard/core';

/**
 * Tokens from `logicboard login <server>`, one per server, in
 * ~/.config/logicboard/credentials.json (readable by you only). LOGICBOARD_CONFIG_DIR moves it.
 */

export interface SavedLogin {
  token: string;
  name?: string;
  email?: string;
  savedAt: string;
}

interface CredentialsFile {
  servers: Record<string, SavedLogin>;
}

export function credentialsFile(): string {
  const base =
    process.env.LOGICBOARD_CONFIG_DIR ??
    join(process.env.XDG_CONFIG_HOME ?? join(homedir(), '.config'), 'logicboard');
  return join(base, 'credentials.json');
}

/** "board.example.com" → "https://board.example.com"; localhost gets http. No trailing slash. */
export function serverUrl(input: string): string {
  const raw = input.trim().replace(/\/+$/, '');
  if (/^https?:\/\//i.test(raw)) return raw;
  const local = /^(localhost|127\.|\[::1\])/.test(raw);
  return `${local ? 'http' : 'https'}://${raw}`;
}

async function read(): Promise<CredentialsFile> {
  try {
    const parsed = JSON.parse(await readFile(credentialsFile(), 'utf8')) as Partial<CredentialsFile>;
    return { servers: parsed.servers ?? {} };
  } catch {
    return { servers: {} };
  }
}

async function write(data: CredentialsFile): Promise<void> {
  const file = credentialsFile();
  await mkdir(dirname(file), { recursive: true });
  await writeFileAtomic(file, `${JSON.stringify(data, null, 2)}\n`);
  await chmod(file, 0o600).catch(() => undefined);
}

export async function savedLogin(server: string): Promise<SavedLogin | undefined> {
  return (await read()).servers[serverUrl(server)];
}

export async function saveLogin(server: string, login: SavedLogin): Promise<void> {
  const data = await read();
  data.servers[serverUrl(server)] = login;
  await write(data);
}

export async function forgetLogin(server: string): Promise<SavedLogin | undefined> {
  const data = await read();
  const key = serverUrl(server);
  const was = data.servers[key];
  delete data.servers[key];
  await write(data);
  return was;
}

/** The token for a server: LOGICBOARD_API_TOKEN, else the saved login. */
export async function tokenFor(server: string): Promise<string | undefined> {
  return process.env.LOGICBOARD_API_TOKEN || (await savedLogin(server))?.token;
}

export interface LoginOptions {
  log?: (line: string) => void;
  /** Open the approval page in a browser (default: try to). */
  openBrowser?: (url: string) => Promise<void>;
  /** Poll interval override (tests). */
  intervalMs?: number;
}

/** `logicboard login <server>`: show a code, wait for approval in the browser, save the token. */
export async function login(server: string, opts: LoginOptions = {}): Promise<SavedLogin> {
  const log = opts.log ?? console.log;
  const base = serverUrl(server);
  const res = await fetch(`${base}/api/auth/device`, {
    method: 'POST',
    headers: { 'content-type': 'application/json' },
    body: JSON.stringify({ client: 'logicboard CLI', device: hostname().slice(0, 60) }),
  }).catch((err: Error) => {
    throw new Error(`Could not reach ${base}: ${err.message}`);
  });
  if (res.status === 404)
    throw new Error(`${base} is not a LogicBoard account server (run it with "logicboard serve").`);
  if (!res.ok) throw new Error(`${base} refused the login (${res.status}).`);
  const start = (await res.json()) as {
    deviceCode: string;
    userCode: string;
    verifyUrl: string;
    interval: number;
    expiresIn: number;
  };
  log(`To sign in, open this page and approve code ${start.userCode}:`);
  log(`  ${start.verifyUrl}`);
  await opts.openBrowser?.(start.verifyUrl).catch(() => undefined);
  const deadline = Date.now() + start.expiresIn * 1000;
  const wait = opts.intervalMs ?? start.interval * 1000;
  while (Date.now() < deadline) {
    await new Promise((r) => setTimeout(r, wait));
    const poll = await fetch(`${base}/api/auth/device/token`, {
      method: 'POST',
      headers: { 'content-type': 'application/json' },
      body: JSON.stringify({ deviceCode: start.deviceCode }),
    });
    const body = (await poll.json()) as {
      status: 'pending' | 'approved' | 'denied' | 'expired';
      token?: string;
      user?: { name: string; email: string };
    };
    if (body.status === 'pending') continue;
    if (body.status === 'approved' && body.token) {
      const saved: SavedLogin = {
        token: body.token,
        ...(body.user ? { name: body.user.name, email: body.user.email } : {}),
        savedAt: new Date().toISOString(),
      };
      await saveLogin(base, saved);
      log(`Signed in to ${base}${body.user ? ` as ${body.user.name} (${body.user.email})` : ''}.`);
      log(`Token saved in ${credentialsFile()}`);
      return saved;
    }
    throw new Error(
      body.status === 'denied' ? 'The login was denied.' : 'The login code expired. Run it again.',
    );
  }
  throw new Error('The login code expired. Run it again.');
}

/** `logicboard logout <server>`: revoke the token on the server and forget it here. */
export async function logout(server: string, log: (line: string) => void = console.log): Promise<void> {
  const base = serverUrl(server);
  const saved = await forgetLogin(base);
  if (!saved) return void log(`Not signed in to ${base}.`);
  await fetch(`${base}/api/auth/tokens/current`, {
    method: 'DELETE',
    headers: { authorization: `Bearer ${saved.token}` },
  }).catch(() => undefined);
  log(`Signed out of ${base}.`);
}
