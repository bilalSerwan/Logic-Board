import { existsSync } from 'node:fs';
import {
  LogicBoardError,
  VERSION,
  type BoardStore,
  type ClientMessage,
  type ServerMessage,
} from '@logicboard/core';
import type { FastifyInstance } from 'fastify';
import type { WebSocket } from 'ws';
import { z } from 'zod';

const ClientMessageSchema = z.discriminatedUnion('type', [
  z.object({ type: z.literal('subscribe'), boardId: z.string() }),
  z.object({ type: z.literal('unsubscribe'), boardId: z.string() }),
  z.object({
    type: z.literal('layout:set-free'),
    boardId: z.string(),
    baseRev: z.number().int(),
    elements: z.array(z.unknown()),
    files: z.record(z.string(), z.object({ mimeType: z.string(), path: z.string() })).optional(),
  }),
  // Ops are validated by the store (BoardOp), which gives better messages.
  z.object({
    type: z.literal('board:apply'),
    boardId: z.string(),
    requestId: z.string().max(64),
    ops: z.array(z.unknown()).min(1).max(100),
  }),
  z.object({
    type: z.literal('layout:set-position'),
    boardId: z.string(),
    itemId: z.string(),
    x: z.number().finite(),
    y: z.number().finite(),
    pinned: z.boolean(),
  }),
  z.object({ type: z.literal('board:relayout'), boardId: z.string(), unpinAll: z.boolean().optional() }),
]);

interface Client {
  socket: WebSocket;
  boards: Set<string>;
}

/**
 * One WebSocket hub per server. Every tab gets the board list; tabs subscribed to a board get a
 * snapshot whenever it changes (from the API, from another tab, or from disk). The tab that made a
 * change gets a small ack instead of an echo of its own change.
 */
export class Hub {
  private readonly clients = new Set<Client>();
  /** Set while a client's own message is being applied, so its change is not echoed back. */
  private origin: Client | undefined;

  constructor(private readonly store: BoardStore) {
    store.on((event) => {
      if (event.type === 'list') this.broadcast({ type: 'boards:list', boards: store.list() });
      else if (event.type === 'error')
        this.broadcastBoard(event.boardId, {
          type: 'error',
          boardId: event.boardId,
          code: 'INVALID',
          message: event.message,
        });
      else if (event.type === 'board') this.sendSnapshot(event.boardId);
    });
  }

  register(app: FastifyInstance): void {
    app.get('/ws', { websocket: true }, (socket) => {
      this.connect(socket);
    });
  }

  get size(): number {
    return this.clients.size;
  }

  closeAll(): void {
    for (const client of this.clients) client.socket.close(1001, 'server shutting down');
  }

  private connect(socket: WebSocket): void {
    const client: Client = { socket, boards: new Set() };
    this.clients.add(client);
    socket.on('close', () => this.clients.delete(client));
    socket.on('message', (data) => this.receive(client, data.toString()));
    this.send(client, {
      type: 'hello',
      version: VERSION,
      root: this.store.root,
      workspace: existsSync(this.store.paths.config),
      editor: this.store.config.editor,
    });
    this.send(client, { type: 'boards:list', boards: this.store.list() });
  }

  private receive(client: Client, raw: string): void {
    void this.receiveAsync(client, raw);
  }

  private async receiveAsync(client: Client, raw: string): Promise<void> {
    let msg: ClientMessage;
    try {
      const parsed = ClientMessageSchema.safeParse(JSON.parse(raw));
      if (!parsed.success) throw new LogicBoardError('INVALID', z.prettifyError(parsed.error));
      msg = parsed.data as ClientMessage;
    } catch (err) {
      this.send(client, { type: 'error', code: 'INVALID', message: errorMessage(err) });
      return;
    }

    try {
      switch (msg.type) {
        case 'subscribe': {
          const { board, layout, rev } = this.store.get(msg.boardId);
          client.boards.add(msg.boardId);
          this.send(client, { type: 'board:snapshot', boardId: msg.boardId, board, layout, rev });
          break;
        }
        case 'unsubscribe':
          client.boards.delete(msg.boardId);
          break;
        case 'layout:set-free': {
          this.origin = client;
          try {
            const entry = this.store.setFree(
              msg.boardId,
              msg.files ? { elements: msg.elements, files: msg.files } : { elements: msg.elements },
              msg.baseRev,
            );
            this.send(client, { type: 'layout:ack', boardId: msg.boardId, rev: entry.rev });
          } finally {
            this.origin = undefined;
          }
          break;
        }
        // The sender gets the snapshot too: the server may have laid out or merged things.
        case 'board:apply': {
          const res = await this.store.apply(msg.boardId, 'human', msg.ops);
          this.send(client, {
            type: 'board:applied',
            boardId: msg.boardId,
            requestId: msg.requestId,
            rev: res.rev,
            results: res.results,
          });
          break;
        }
        case 'layout:set-position':
          this.store.setPosition(msg.boardId, msg.itemId, { x: msg.x, y: msg.y }, msg.pinned);
          break;
        case 'board:relayout':
          await this.store.relayout(msg.boardId, msg.unpinAll ? { unpinAll: true } : {});
          break;
      }
    } catch (err) {
      const code = err instanceof LogicBoardError ? err.code : 'IO';
      const requestId = msg.type === 'board:apply' ? { requestId: msg.requestId } : {};
      this.send(client, {
        type: 'error',
        boardId: msg.boardId,
        ...requestId,
        code,
        message: errorMessage(err),
      });
      // A conflicting client needs the current state to recover.
      if (code === 'CONFLICT' && this.store.has(msg.boardId)) {
        const { board, layout, rev } = this.store.get(msg.boardId);
        this.send(client, { type: 'board:snapshot', boardId: msg.boardId, board, layout, rev });
      }
    }
  }

  private sendSnapshot(boardId: string): void {
    if (!this.store.has(boardId)) return;
    const { board, layout, rev } = this.store.get(boardId);
    const msg: ServerMessage = { type: 'board:snapshot', boardId, board, layout, rev };
    for (const client of this.clients) {
      if (client !== this.origin && client.boards.has(boardId)) this.send(client, msg);
    }
  }

  private broadcastBoard(boardId: string, msg: ServerMessage): void {
    for (const client of this.clients) if (client.boards.has(boardId)) this.send(client, msg);
  }

  private broadcast(msg: ServerMessage): void {
    for (const client of this.clients) this.send(client, msg);
  }

  private send(client: Client, msg: ServerMessage): void {
    if (client.socket.readyState === client.socket.OPEN) client.socket.send(JSON.stringify(msg));
  }
}

function errorMessage(err: unknown): string {
  return err instanceof Error ? err.message : String(err);
}
