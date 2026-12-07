import { randomUUID } from 'node:crypto';
import {
  LogicBoardError,
  VERSION,
  type BoardStore,
  type BrowserExportFormat,
  type ChangeSetInfo,
  type ClientMessage,
  type Peer,
  type ServerMessage,
} from '@logicboard/core';
import type { WebSocket } from 'ws';
import { z } from 'zod';
import type { CodeIndex } from '../code.js';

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
  z.object({
    type: z.literal('board:accept'),
    boardId: z.string(),
    ids: z.array(z.string()).max(500).optional(),
  }),
  z.object({
    type: z.literal('board:reject'),
    boardId: z.string(),
    ids: z.array(z.string()).max(500).optional(),
  }),
  z.object({
    type: z.literal('presence:update'),
    boardId: z.string(),
    name: z.string().trim().min(1).max(40),
    pointer: z.object({ x: z.number(), y: z.number() }).nullable().optional(),
    selection: z.string().max(40).nullable().optional(),
  }),
  z.object({
    type: z.literal('export:result'),
    requestId: z.string(),
    ok: z.boolean(),
    data: z.string().optional(),
    mimeType: z.string().optional(),
    error: z.string().optional(),
  }),
]);

/** What a tab drew for an export request. */
export interface RenderedExport {
  data: Buffer;
  mimeType: string;
}

const EXPORT_TIMEOUT_MS = 20_000;

interface Client {
  socket: WebSocket;
  boards: Set<string>;
  id: string;
  color: string;
  /** Presence per board, once the tab sent presence:update. */
  presence: Map<string, Omit<Peer, 'id' | 'color'>>;
  /** Account server: who opened the tab. Their account name is shown instead of the tab's. */
  user?: { id: string; name: string };
}

/** Cursor colors, distinct in light and dark. */
const PEER_COLORS = ['#e8590c', '#1971c2', '#2f9e44', '#c2255c', '#6741d9', '#0c8599', '#f08c00', '#5c940d'];

/**
 * One WebSocket hub per server. Every tab gets the board list; tabs subscribed to a board get a
 * snapshot whenever it changes (from the API, from another tab, or from disk). The tab that made a
 * change gets a small ack instead of an echo of its own change.
 */
export class Hub {
  private readonly clients = new Set<Client>();
  /** Set while a client's own message is being applied, so its change is not echoed back. */
  private origin: Client | undefined;
  private readonly exports = new Map<
    string,
    { resolve: (r: RenderedExport) => void; reject: (e: Error) => void; timer: ReturnType<typeof setTimeout> }
  >();

  constructor(
    private readonly store: BoardStore,
    private readonly code?: CodeIndex,
  ) {
    code?.onChange((boardId, symbols) =>
      this.broadcastBoard(boardId, { type: 'code:status', boardId, symbols }),
    );
    store.on((event) => {
      if (event.type === 'list') this.broadcast({ type: 'boards:list', boards: store.list() });
      else if (event.type === 'error')
        this.broadcastBoard(event.boardId, {
          type: 'error',
          boardId: event.boardId,
          code: 'INVALID',
          message: event.message,
        });
      else if (event.type === 'board') {
        this.sendSnapshot(event.boardId);
        // An open change set's summary grows with each write.
        if (store.openChangeset(event.boardId)) void this.sendChangesets(event.boardId);
      } else if (event.type === 'changeset') void this.sendChangesets(event.boardId);
    });
  }

  get size(): number {
    return this.clients.size;
  }

  closeAll(): void {
    for (const p of this.exports.values()) {
      clearTimeout(p.timer);
      p.reject(new LogicBoardError('UNAVAILABLE', 'The server is shutting down.'));
    }
    this.exports.clear();
    this.closing = true;
    for (const client of this.clients) {
      client.socket.close(1001, 'server shutting down');
      // Do not wait for the browser's close handshake: it may be busy or already reconnecting.
      setTimeout(() => client.socket.terminate(), 200).unref();
    }
  }

  /** Close a person's tabs (removed from the team). */
  disconnectUser(userId: string): void {
    for (const client of this.clients)
      if (client.user?.id === userId) client.socket.close(4003, 'removed from the team');
  }

  /** Set by closeAll: tabs reconnecting during shutdown are turned away. */
  private closing = false;

  private nextColor = 0;

  /** A tab opened /ws for this workspace (the app's /ws route picks the hub). */
  connect(socket: WebSocket, user?: { id: string; name: string }): void {
    if (this.closing) {
      socket.terminate();
      return;
    }
    const client: Client = {
      socket,
      boards: new Set(),
      id: randomUUID().slice(0, 8),
      color: PEER_COLORS[this.nextColor++ % PEER_COLORS.length]!,
      presence: new Map(),
      ...(user ? { user } : {}),
    };
    this.clients.add(client);
    socket.on('close', () => {
      this.clients.delete(client);
      for (const boardId of client.presence.keys()) this.sendPresence(boardId);
    });
    socket.on('message', (data) => this.receive(client, data.toString()));
    this.send(client, {
      type: 'hello',
      version: VERSION,
      root: this.store.root,
      workspace: this.store.existsNow,
      editor: this.store.config.editor,
      ...(this.store.config.jiraBaseUrl ? { jiraBaseUrl: this.store.config.jiraBaseUrl } : {}),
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
          void this.sendChangesets(msg.boardId, client);
          this.sendPresenceTo(client, msg.boardId);
          if (this.code)
            void this.code
              .get(msg.boardId)
              .then((symbols) => this.send(client, { type: 'code:status', boardId: msg.boardId, symbols }))
              .catch(() => {});
          break;
        }
        case 'unsubscribe':
          client.boards.delete(msg.boardId);
          if (client.presence.delete(msg.boardId)) this.sendPresence(msg.boardId);
          break;
        case 'presence:update': {
          if (!client.boards.has(msg.boardId)) break;
          client.presence.set(msg.boardId, {
            name: client.user?.name ?? msg.name,
            ...(msg.pointer ? { pointer: msg.pointer } : {}),
            ...(msg.selection ? { selection: msg.selection } : {}),
          });
          this.sendPresence(msg.boardId, client);
          break;
        }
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
        case 'board:accept':
          await this.store.acceptChanges(msg.boardId, msg.ids);
          await this.sendChangesets(msg.boardId);
          break;
        case 'board:reject':
          await this.store.rejectChanges(msg.boardId, msg.ids);
          await this.sendChangesets(msg.boardId);
          break;
        case 'export:result': {
          const pending = this.exports.get(msg.requestId);
          if (!pending) break;
          this.exports.delete(msg.requestId);
          clearTimeout(pending.timer);
          if (msg.ok && typeof msg.data === 'string') {
            const binary = msg.mimeType === 'image/png';
            pending.resolve({
              data: Buffer.from(msg.data, binary ? 'base64' : 'utf8'),
              mimeType: msg.mimeType,
            });
          } else {
            const why = msg.ok ? 'empty answer' : msg.error;
            pending.reject(new LogicBoardError('IO', `The browser could not draw the export: ${why}`));
          }
          break;
        }
      }
    } catch (err) {
      if (msg.type === 'export:result') return;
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

  /**
   * Ask an open tab to draw a board as PNG, SVG or .excalidraw, exactly as it looks on the canvas.
   * Prefers a tab showing that board. Fails with UNAVAILABLE when no tab is open.
   */
  async renderExport(boardId: string, format: BrowserExportFormat, url?: string): Promise<RenderedExport> {
    this.store.get(boardId);
    const clients = [...this.clients].filter((c) => c.socket.readyState === c.socket.OPEN);
    const client = clients.find((c) => c.boards.has(boardId)) ?? clients[0];
    if (!client) {
      throw new LogicBoardError(
        'UNAVAILABLE',
        `${format.toUpperCase()} export is drawn by the board in the browser, and no LogicBoard tab is open. ` +
          `Open ${url ? `${url}/#/b/${boardId}` : 'the board in a browser'} and try again. Markdown export ("md") works without a browser.`,
      );
    }
    const requestId = randomUUID();
    return new Promise((resolve, reject) => {
      const timer = setTimeout(() => {
        this.exports.delete(requestId);
        reject(
          new LogicBoardError('UNAVAILABLE', 'The browser tab did not answer the export request in time.'),
        );
      }, EXPORT_TIMEOUT_MS);
      this.exports.set(requestId, { resolve, reject, timer });
      this.send(client, { type: 'export:request', requestId, boardId, format });
    });
  }

  private async sendChangesets(boardId: string, only?: Client): Promise<void> {
    if (!this.store.has(boardId)) return;
    let changesets: ChangeSetInfo[];
    try {
      changesets = (await this.store.listChangesets(boardId)).map(({ changeset: cs, summary, open }) => ({
        id: cs.id,
        title: cs.title,
        client: cs.client,
        person: cs.person,
        startedAt: cs.startedAt,
        endedAt: cs.endedAt,
        reviewedAt: cs.reviewedAt,
        open,
        summary: { counts: summary.counts, touched: summary.touched, text: summary.text },
      }));
    } catch {
      return;
    }
    const msg: ServerMessage = { type: 'changesets:list', boardId, changesets };
    if (only) this.send(only, msg);
    else this.broadcastBoard(boardId, msg);
  }

  private sendSnapshot(boardId: string): void {
    if (!this.store.has(boardId)) return;
    const { board, layout, rev } = this.store.get(boardId);
    const msg: ServerMessage = { type: 'board:snapshot', boardId, board, layout, rev };
    for (const client of this.clients) {
      if (client !== this.origin && client.boards.has(boardId)) this.send(client, msg);
    }
  }

  /** Everyone on the board gets the others (not themselves); `changed` does not need its own copy. */
  private sendPresence(boardId: string, changed?: Client): void {
    for (const c of this.clients) if (c !== changed && c.boards.has(boardId)) this.sendPresenceTo(c, boardId);
  }

  private sendPresenceTo(client: Client, boardId: string): void {
    const peers: Peer[] = [];
    for (const c of this.clients) {
      const p = c !== client && c.boards.has(boardId) ? c.presence.get(boardId) : undefined;
      if (p) peers.push({ id: c.id, color: c.color, ...p });
    }
    this.send(client, { type: 'presence:list', boardId, peers });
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
