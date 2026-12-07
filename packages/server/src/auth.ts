import { createHash, randomBytes, timingSafeEqual } from 'node:crypto';
import type { FastifyInstance, FastifyReply, FastifyRequest } from 'fastify';

/**
 * Team mode (Phase 5): one shared token per team, no user accounts. People open the link the
 * server prints (`/?token=…`) once; the server answers with a cookie and drops the token from the
 * address bar. Agents and scripts send `Authorization: Bearer <token>`. Without a token the server
 * stays local-only, as before.
 */

export const TOKEN_COOKIE = 'lb_token';
const COOKIE_MAX_AGE = 30 * 24 * 3600;

const digest = (token: string) => createHash('sha256').update(token).digest('hex');

export const newToken = (): string => randomBytes(18).toString('base64url');

const LOOPBACK = new Set(['127.0.0.1', 'localhost', '::1', '[::1]']);
export const isLoopback = (host: string): boolean => LOOPBACK.has(host) || host.startsWith('127.');

function parseCookies(header: string | undefined): Record<string, string> {
  const out: Record<string, string> = {};
  for (const part of (header ?? '').split(';')) {
    const at = part.indexOf('=');
    if (at > 0) out[part.slice(0, at).trim()] = decodeURIComponent(part.slice(at + 1).trim());
  }
  return out;
}

const LOGIN_PAGE = `<!doctype html><html lang="en"><head><meta charset="utf-8"><title>LogicBoard</title>
<meta name="viewport" content="width=device-width, initial-scale=1">
<style>body{font:15px/1.5 system-ui,sans-serif;max-width:520px;margin:15vh auto;padding:0 24px;color:#1d1d1b}
code{background:#f1efe8;padding:2px 6px;border-radius:4px}</style></head><body>
<h1>This LogicBoard is shared with a team</h1>
<p>Open the link your team shared, the one that ends in <code>?token=…</code>. You only need it once on this browser.</p>
<p>Running the server? The link is printed when it starts.</p>
</body></html>`;

/** Check every request (pages, API, WebSocket, MCP) against the team token. */
export function registerAuth(app: FastifyInstance, token: string | undefined): void {
  if (!token) return;
  const want = Buffer.from(digest(token));
  const matches = (candidateDigest: string) => {
    const got = Buffer.from(candidateDigest);
    return got.length === want.length && timingSafeEqual(got, want);
  };

  app.addHook('onRequest', async (req: FastifyRequest, reply: FastifyReply) => {
    const url = new URL(req.url, 'http://local');
    const fromQuery = url.searchParams.get('token');
    if (fromQuery && matches(digest(fromQuery))) {
      reply.header(
        'set-cookie',
        `${TOKEN_COOKIE}=${want.toString()}; Path=/; HttpOnly; SameSite=Lax; Max-Age=${COOKIE_MAX_AGE}`,
      );
      // A page load: continue at the same address without the token in it.
      const isPage =
        req.method === 'GET' &&
        !url.pathname.startsWith('/api/') &&
        url.pathname !== '/mcp' &&
        url.pathname !== '/ws';
      if (isPage) {
        url.searchParams.delete('token');
        return reply.redirect(`${url.pathname}${url.search}`, 303);
      }
      return;
    }
    const bearer = /^Bearer\s+(\S+)\s*$/i.exec(req.headers.authorization ?? '')?.[1];
    if (bearer && matches(digest(bearer))) return;
    const cookie = parseCookies(req.headers.cookie)[TOKEN_COOKIE];
    if (cookie && matches(cookie)) return;

    // A refused WebSocket upgrade: close the socket, or it lingers and keeps the server from stopping.
    if (req.headers.upgrade) {
      reply.raw.writeHead(401, { connection: 'close', 'content-type': 'text/plain' });
      reply.raw.end('Unauthorized');
      req.raw.socket.destroy();
      return reply.hijack();
    }
    if (req.method === 'GET' && (req.headers.accept ?? '').includes('text/html'))
      return reply.code(401).type('text/html; charset=utf-8').send(LOGIN_PAGE);
    return reply.code(401).send({
      error: {
        code: 'UNAUTHORIZED',
        message:
          'This LogicBoard is shared with a team and needs its token: open the shared link (…/?token=…) or send "Authorization: Bearer <token>".',
      },
    });
  });
}

/** Headers for local tools (CLI, stdio bridge) talking to a server that may need the token. */
export const authHeaders = (token: string | undefined): Record<string, string> =>
  token ? { authorization: `Bearer ${token}` } : {};
