import { mkdtemp, rm } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import type { ServerMessage } from '@logicboard/core';
import WebSocket from 'ws';

export async function tempRoot(): Promise<{ root: string; cleanup: () => Promise<void> }> {
  const root = await mkdtemp(join(tmpdir(), 'lb-server-'));
  return { root, cleanup: () => rm(root, { recursive: true, force: true }) };
}

/** A WebSocket test client that records every message and can wait for one. */
export class TestClient {
  readonly messages: ServerMessage[] = [];
  private waiters: Array<() => void> = [];

  private constructor(readonly ws: WebSocket) {
    ws.on('message', (data) => {
      this.messages.push(JSON.parse(data.toString()) as ServerMessage);
      for (const w of this.waiters) w();
    });
  }

  static async connect(url: string, headers: Record<string, string> = {}): Promise<TestClient> {
    const ws = new WebSocket(`${url.replace('http', 'ws')}/ws`, { headers });
    const client = new TestClient(ws);
    await new Promise<void>((resolve, reject) => ws.once('open', () => resolve()).once('error', reject));
    return client;
  }

  send(msg: unknown): void {
    this.ws.send(JSON.stringify(msg));
  }

  /** Resolve with the first message (after `from`) matching the predicate. */
  waitFor<T extends ServerMessage['type']>(
    type: T,
    pred: (m: Extract<ServerMessage, { type: T }>) => boolean = () => true,
    { timeout = 2000, from = 0 } = {},
  ): Promise<Extract<ServerMessage, { type: T }>> {
    return new Promise((resolve, reject) => {
      const check = () => {
        const hit = this.messages
          .slice(from)
          .find((m): m is Extract<ServerMessage, { type: T }> => m.type === type && pred(m as never));
        if (hit) {
          clearTimeout(timer);
          this.waiters = this.waiters.filter((w) => w !== check);
          resolve(hit);
        }
      };
      const timer = setTimeout(() => {
        this.waiters = this.waiters.filter((w) => w !== check);
        reject(
          new Error(`timed out waiting for ${type}; got ${this.messages.map((m) => m.type).join(', ')}`),
        );
      }, timeout);
      this.waiters.push(check);
      check();
    });
  }

  close(): void {
    this.ws.close();
  }
}
