import { randomUUID } from 'node:crypto';
import { StreamableHTTPServerTransport } from '@modelcontextprotocol/sdk/server/streamableHttp.js';
import { isInitializeRequest } from '@modelcontextprotocol/sdk/types.js';
import type { FastifyInstance, FastifyReply, FastifyRequest } from 'fastify';
import { createMcpServer, type McpContext } from './tools.js';

const LOCAL_HOSTS = new Set(['127.0.0.1', 'localhost', '::1', '[::1]']);

/** Only local clients: blocks DNS-rebinding pages that try to reach the local server. */
function isLocal(req: FastifyRequest): boolean {
  const host = (req.headers.host ?? '').replace(/:\d+$/, '');
  if (!LOCAL_HOSTS.has(host)) return false;
  const origin = req.headers.origin;
  if (!origin) return true;
  try {
    return LOCAL_HOSTS.has(new URL(origin).hostname);
  } catch {
    return false;
  }
}

function jsonRpcError(reply: FastifyReply, status: number, message: string) {
  return reply.code(status).send({ jsonrpc: '2.0', error: { code: -32000, message }, id: null });
}

/**
 * MCP over Streamable HTTP at /mcp. Each client gets a session with its own MCP server instance,
 * so the client's name (claude-code, codex, …) is known when it writes a change set.
 */
export function registerMcp(
  app: FastifyInstance,
  ctx: McpContext,
  opts: { remote?: boolean } = {},
): { sessions: () => number; close: () => Promise<void> } {
  const sessions = new Map<string, StreamableHTTPServerTransport>();

  const handle = async (req: FastifyRequest, reply: FastifyReply) => {
    if (!opts.remote && !isLocal(req))
      return jsonRpcError(reply, 403, 'LogicBoard only accepts local connections.');
    const sessionId = req.headers['mcp-session-id'];
    let transport = typeof sessionId === 'string' ? sessions.get(sessionId) : undefined;

    if (!transport) {
      if (typeof sessionId === 'string')
        return jsonRpcError(reply, 404, 'Unknown MCP session; reconnect to start a new one.');
      if (req.method !== 'POST' || !isInitializeRequest(req.body)) {
        return jsonRpcError(reply, 400, 'Start with an initialize request (no mcp-session-id header).');
      }
      const created: StreamableHTTPServerTransport = new StreamableHTTPServerTransport({
        sessionIdGenerator: () => randomUUID(),
        onsessioninitialized: (id) => {
          sessions.set(id, created);
        },
      });
      created.onclose = () => {
        if (created.sessionId) sessions.delete(created.sessionId);
      };
      await createMcpServer(ctx).connect(created);
      transport = created;
    }

    reply.hijack();
    await transport.handleRequest(req.raw, reply.raw, req.body);
  };

  app.post('/mcp', handle);
  app.get('/mcp', handle);
  app.delete('/mcp', handle);

  return {
    sessions: () => sessions.size,
    close: async () => {
      await Promise.all([...sessions.values()].map((t) => t.close()));
      sessions.clear();
    },
  };
}
