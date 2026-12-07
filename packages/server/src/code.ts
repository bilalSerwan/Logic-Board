import { dirname, join } from 'node:path';
import {
  checkBoardCode,
  insideRoot,
  referencedFiles,
  type BoardStore,
  type CodeStatus,
} from '@logicboard/core';
import { watch, type FSWatcher } from 'chokidar';

const DEBOUNCE_MS = 150;

/**
 * Keeps each board's Function cards checked against the code (FR-17). Re-checks a board when its
 * cards change and when a file in a folder its cards point at changes, then reports the new
 * status (the hub sends it to open tabs). Only the folders cards point at are watched, never the
 * whole repository.
 */
export class CodeIndex {
  private readonly status = new Map<string, CodeStatus>();
  private readonly running = new Map<string, Promise<CodeStatus>>();
  private readonly timers = new Map<string, NodeJS.Timeout>();
  /** Watched folder (absolute) → boards with Function cards in it. */
  private readonly dirs = new Map<string, Set<string>>();
  private watcher: FSWatcher | undefined;
  private readonly listeners = new Set<(boardId: string, status: CodeStatus) => void>();
  private closed = false;
  private readonly off: () => void;

  constructor(
    private readonly store: BoardStore,
    private readonly opts: { watch?: boolean } = {},
  ) {
    this.off = store.on((event) => {
      if (event.type === 'board') this.schedule(event.boardId);
    });
  }

  onChange(listener: (boardId: string, status: CodeStatus) => void): () => void {
    this.listeners.add(listener);
    return () => this.listeners.delete(listener);
  }

  /** The last status, checking now if the board was never checked. */
  async get(boardId: string): Promise<CodeStatus> {
    return this.status.get(boardId) ?? (await this.refresh(boardId));
  }

  /** Check a board now. Concurrent calls share one run. */
  refresh(boardId: string): Promise<CodeStatus> {
    const busy = this.running.get(boardId);
    if (busy) return busy.then(() => this.refresh(boardId));
    const run = (async () => {
      if (!this.store.has(boardId)) {
        this.status.delete(boardId);
        return {};
      }
      const { board } = this.store.get(boardId);
      this.watchFolders(boardId, referencedFiles(board));
      const next = await checkBoardCode(this.store.root, board);
      const prev = this.status.get(boardId);
      this.status.set(boardId, next);
      if (JSON.stringify(prev) !== JSON.stringify(next)) for (const l of this.listeners) l(boardId, next);
      return next;
    })().finally(() => this.running.delete(boardId));
    this.running.set(boardId, run);
    return run;
  }

  private schedule(boardId: string): void {
    if (this.closed) return;
    clearTimeout(this.timers.get(boardId));
    const timer = setTimeout(() => {
      this.timers.delete(boardId);
      void this.refresh(boardId).catch(() => {});
    }, DEBOUNCE_MS);
    timer.unref?.();
    this.timers.set(boardId, timer);
  }

  private watchFolders(boardId: string, files: string[]): void {
    if (this.opts.watch === false || this.closed) return;
    const wanted = new Set(
      files.flatMap((f) => {
        const abs = insideRoot(this.store.root, f);
        return abs ? [dirname(abs)] : [];
      }),
    );
    for (const [dir, boards] of this.dirs) {
      if (wanted.has(dir)) continue;
      boards.delete(boardId);
      if (!boards.size) {
        this.dirs.delete(dir);
        void this.watcher?.unwatch(dir);
      }
    }
    for (const dir of wanted) {
      const boards = this.dirs.get(dir) ?? new Set<string>();
      if (!boards.size) {
        this.watcher ??= this.createWatcher();
        this.watcher.add(dir);
      }
      boards.add(boardId);
      this.dirs.set(dir, boards);
    }
  }

  private createWatcher(): FSWatcher {
    const w = watch([], { ignoreInitial: true, depth: 0 });
    const changed = (path: string) => {
      const dir = dirname(path);
      for (const boardId of this.dirs.get(dir) ?? []) this.schedule(boardId);
      // A folder that appeared or vanished: its parent may be what we watch.
      for (const boardId of this.dirs.get(join(path)) ?? []) this.schedule(boardId);
    };
    w.on('add', changed).on('change', changed).on('unlink', changed);
    w.on('error', () => {});
    return w;
  }

  /** Check every board once (server start). */
  async start(): Promise<void> {
    for (const b of this.store.list()) if (!b.error) await this.refresh(b.id).catch(() => {});
  }

  async close(): Promise<void> {
    this.closed = true;
    this.off();
    for (const t of this.timers.values()) clearTimeout(t);
    this.timers.clear();
    await Promise.allSettled(this.running.values());
    await this.watcher?.close();
  }
}
