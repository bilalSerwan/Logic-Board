import type { ClientMessage, ServerMessage } from '@logicboard/core/browser';

type Listener = (msg: ServerMessage) => void;

/** One WebSocket to the LogicBoard server that reconnects with backoff. */
export class Connection {
  private ws: WebSocket | undefined;
  private retry = 0;
  private closed = false;
  private readonly listeners = new Set<Listener>();
  private readonly statusListeners = new Set<(open: boolean) => void>();

  constructor(private readonly url: string) {}

  start(): void {
    this.closed = false;
    this.open();
  }

  stop(): void {
    this.closed = true;
    this.ws?.close();
  }

  get isOpen(): boolean {
    return this.ws?.readyState === WebSocket.OPEN;
  }

  /** Returns false when offline; the caller keeps its change and retries later. */
  send(msg: ClientMessage): boolean {
    if (!this.isOpen) return false;
    this.ws?.send(JSON.stringify(msg));
    return true;
  }

  onMessage(listener: Listener): () => void {
    this.listeners.add(listener);
    return () => this.listeners.delete(listener);
  }

  onStatus(listener: (open: boolean) => void): () => void {
    this.statusListeners.add(listener);
    return () => this.statusListeners.delete(listener);
  }

  private open(): void {
    const ws = new WebSocket(this.url);
    this.ws = ws;
    ws.onopen = () => {
      this.retry = 0;
      for (const l of this.statusListeners) l(true);
    };
    ws.onmessage = (event) => {
      const msg = JSON.parse(String(event.data)) as ServerMessage;
      for (const l of this.listeners) l(msg);
    };
    ws.onclose = () => {
      for (const l of this.statusListeners) l(false);
      if (this.closed) return;
      const delay = Math.min(5000, 250 * 2 ** this.retry++);
      setTimeout(() => this.open(), delay);
    };
  }
}

export function defaultWsUrl(): string {
  const proto = location.protocol === 'https:' ? 'wss:' : 'ws:';
  return `${proto}//${location.host}/ws`;
}
