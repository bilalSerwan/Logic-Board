import { mkdir, readdir, stat } from 'node:fs/promises';
import { join, relative, sep } from 'node:path';
import type { z } from 'zod';
import { LogicBoardError, formatZodError } from '../errors.js';
import { uniqueSlug } from '../ids.js';
import {
  Board,
  Layout,
  SCHEMA_VERSION,
  WorkspaceConfig,
  type AssetFile,
  type BoardRefs,
  type FreeElement,
} from '../schema.js';
import { toStableJson } from '../stable-json.js';
import { boardPaths, hashText, readTextIfExists, workspacePaths, writeFileAtomic } from './fs.js';

export interface BoardEntry {
  board: Board;
  layout: Layout;
  /** Increases by one on every change, whether it came from the API or from disk. */
  rev: number;
}

export interface BoardSummary {
  id: string;
  title: string;
  archived: boolean;
  updatedAt: string;
  /** Set when board.json on disk is invalid; the last valid version (if any) is still served. */
  error?: string;
}

export type StoreEvent =
  | { type: 'board'; boardId: string; rev: number; source: 'api' | 'disk' }
  | { type: 'list' }
  | { type: 'error'; boardId: string; message: string };

export interface StoreOptions {
  /** Delay before changes are written to disk. Default 200 ms. */
  debounceMs?: number;
  now?: () => Date;
}

export interface MetaPatch {
  title?: string;
  archived?: boolean;
  refs?: BoardRefs | null;
}

type Dirty = { board: boolean; layout: boolean };

const EXT_BY_MIME: Record<string, string> = {
  'image/png': 'png',
  'image/jpeg': 'jpg',
  'image/gif': 'gif',
  'image/webp': 'webp',
  'image/svg+xml': 'svg',
};

/**
 * In-memory boards backed by `<root>/.logicboard/`. The single writer for those files: every change
 * is validated, applied in memory, announced to listeners, and written to disk shortly after.
 */
export class BoardStore {
  readonly root: string;
  config: WorkspaceConfig = WorkspaceConfig.parse({ schemaVersion: SCHEMA_VERSION });

  private readonly entries = new Map<string, BoardEntry>();
  private readonly errors = new Map<string, string>();
  /** Hash of the content we last wrote to (or read from) each file, to ignore our own writes. */
  private readonly knownHash = new Map<string, string>();
  private readonly dirty = new Map<string, Dirty>();
  private readonly timers = new Map<string, NodeJS.Timeout>();
  private readonly inflight = new Set<Promise<void>>();
  private readonly listeners = new Set<(event: StoreEvent) => void>();
  private readonly debounceMs: number;
  private readonly now: () => Date;

  private constructor(root: string, opts: StoreOptions) {
    this.root = root;
    this.debounceMs = opts.debounceMs ?? 200;
    this.now = opts.now ?? (() => new Date());
  }

  /** Open a workspace. With `init: true`, creates `.logicboard/` if it does not exist. */
  static async open(root: string, opts: StoreOptions & { init?: boolean } = {}): Promise<BoardStore> {
    const store = new BoardStore(root, opts);
    if (opts.init) await store.init();
    await store.load();
    return store;
  }

  get paths() {
    return workspacePaths(this.root);
  }

  async exists(): Promise<boolean> {
    return (await readTextIfExists(this.paths.config)) !== undefined;
  }

  async init(): Promise<void> {
    await mkdir(this.paths.boards, { recursive: true });
    if (!(await this.exists())) {
      await this.writeTracked(this.paths.config, toStableJson(this.config));
    }
  }

  async load(): Promise<void> {
    const configText = await readTextIfExists(this.paths.config);
    if (configText !== undefined) {
      this.config = parseJson(WorkspaceConfig, configText, 'config.json');
    }
    let names: string[] = [];
    try {
      names = (await readdir(this.paths.boards, { withFileTypes: true }))
        .filter((d) => d.isDirectory())
        .map((d) => d.name);
    } catch (err) {
      if ((err as NodeJS.ErrnoException).code !== 'ENOENT') throw err;
    }
    for (const id of names) await this.loadBoard(id, 'load');
  }

  // ---- reads -----------------------------------------------------------------

  list(): BoardSummary[] {
    const ids = new Set([...this.entries.keys(), ...this.errors.keys()]);
    return [...ids]
      .map((id): BoardSummary => {
        const entry = this.entries.get(id);
        const error = this.errors.get(id);
        return {
          id,
          title: entry?.board.title ?? id,
          archived: entry?.board.archived ?? false,
          updatedAt: entry?.board.updatedAt ?? '',
          ...(error ? { error } : {}),
        };
      })
      .sort((a, b) => a.title.localeCompare(b.title) || a.id.localeCompare(b.id));
  }

  has(id: string): boolean {
    return this.entries.has(id);
  }

  get(id: string): BoardEntry {
    const entry = this.entries.get(id);
    if (!entry) {
      const error = this.errors.get(id);
      if (error) throw new LogicBoardError('INVALID', error);
      const known = [...this.entries.keys()].join(', ') || '(none)';
      throw new LogicBoardError('NOT_FOUND', `Board "${id}" not found. Known boards: ${known}`);
    }
    return entry;
  }

  // ---- writes ----------------------------------------------------------------

  async create(input: { title: string; refs?: BoardRefs }): Promise<Board> {
    const taken = new Set([...this.entries.keys(), ...this.errors.keys()]);
    const id = uniqueSlug(input.title, taken);
    const board = parseValue(
      Board,
      {
        schemaVersion: SCHEMA_VERSION,
        id,
        title: input.title,
        ...(input.refs ? { refs: input.refs } : {}),
        updatedAt: this.now().toISOString(),
      },
      'board',
    );
    const layout = Layout.parse({ schemaVersion: SCHEMA_VERSION });
    this.entries.set(id, { board, layout, rev: 1 });
    this.markDirty(id, { board: true, layout: true });
    await this.flush(id);
    this.emit({ type: 'board', boardId: id, rev: 1, source: 'api' });
    this.emit({ type: 'list' });
    return board;
  }

  /** Change title, archived flag or refs. The slug (folder name) never changes. */
  updateMeta(id: string, patch: MetaPatch): BoardEntry {
    const entry = this.get(id);
    const next: Record<string, unknown> = { ...entry.board, updatedAt: this.now().toISOString() };
    if (patch.title !== undefined) next.title = patch.title;
    if (patch.archived !== undefined) next.archived = patch.archived;
    if (patch.refs === null) delete next.refs;
    else if (patch.refs !== undefined) next.refs = patch.refs;
    entry.board = parseValue(Board, next, 'board');
    this.bump(id, entry, { board: true, layout: false });
    this.emit({ type: 'list' });
    return entry;
  }

  /**
   * Replace the free Excalidraw elements (and their image files) of a board. With `baseRev`, the
   * write is refused when someone else changed the board since that revision.
   */
  setFree(
    id: string,
    input: { elements: unknown[]; files?: Record<string, AssetFile> },
    baseRev?: number,
  ): BoardEntry {
    const entry = this.get(id);
    if (baseRev !== undefined && baseRev !== entry.rev) {
      throw new LogicBoardError(
        'CONFLICT',
        `Board "${id}" is at revision ${entry.rev}, but the change was based on revision ${baseRev}.`,
      );
    }
    const elements = (input.elements as Array<Partial<FreeElement>>).filter((el) => !el.isDeleted);
    entry.layout = parseValue(
      Layout,
      { ...entry.layout, free: elements, files: input.files ?? entry.layout.files },
      'layout',
    );
    this.bump(id, entry, { board: false, layout: true });
    return entry;
  }

  /** Save an image into the board's assets/ folder and return its layout entry. */
  async saveAsset(id: string, fileId: string, mimeType: string, bytes: Uint8Array): Promise<AssetFile> {
    this.get(id);
    const ext = EXT_BY_MIME[mimeType];
    if (!ext) {
      throw new LogicBoardError(
        'INVALID',
        `Unsupported image type "${mimeType}". Use one of: ${Object.keys(EXT_BY_MIME).join(', ')}`,
      );
    }
    const safeId = fileId.replace(/[^A-Za-z0-9_-]/g, '').slice(0, 64);
    if (!safeId) throw new LogicBoardError('INVALID', 'fileId must contain letters or digits');
    const name = `${safeId}.${ext}`;
    await writeFileAtomic(join(boardPaths(this.root, id).assets, name), bytes);
    return { mimeType, path: `assets/${name}` };
  }

  /** Absolute path of an asset, or undefined when the name is unsafe. */
  assetPath(id: string, name: string): string | undefined {
    if (!/^[A-Za-z0-9_-]+\.[a-z0-9]+$/.test(name) || !this.entries.has(id)) return undefined;
    return join(boardPaths(this.root, id).assets, name);
  }

  // ---- disk → memory ---------------------------------------------------------

  /**
   * Called by the file watcher for any path under `.logicboard/boards/`. Ignores our own writes;
   * reloads the board when board.json or layout.json changed from outside (editor, git pull).
   */
  async handleFileChange(absPath: string): Promise<void> {
    const rel = relative(this.paths.boards, absPath);
    if (rel.startsWith('..')) return;
    const parts = rel.split(sep);
    const id = parts[0];
    if (!id) return;
    if (parts.length === 1) {
      // The folder itself was added or removed. Content changes arrive as file events.
      const known = this.entries.has(id) || this.errors.has(id);
      if (known && (await pathExists(absPath))) return;
      await this.loadBoard(id, 'disk');
      return;
    }
    const file = parts[1];
    if (parts.length !== 2 || (file !== 'board.json' && file !== 'layout.json')) return;
    const text = await readTextIfExists(absPath);
    if (text !== undefined && this.knownHash.get(absPath) === hashText(text)) return;
    await this.loadBoard(id, 'disk');
  }

  // ---- lifecycle ---------------------------------------------------------------

  on(listener: (event: StoreEvent) => void): () => void {
    this.listeners.add(listener);
    return () => this.listeners.delete(listener);
  }

  /** Write pending changes now (one board, or all). */
  async flush(id?: string): Promise<void> {
    const ids = id ? [id] : [...this.dirty.keys()];
    await Promise.all(ids.map((boardId) => this.persist(boardId)));
    await Promise.all([...this.inflight]);
  }

  async close(): Promise<void> {
    await this.flush();
    for (const timer of this.timers.values()) clearTimeout(timer);
    this.timers.clear();
    this.listeners.clear();
  }

  // ---- internals -------------------------------------------------------------

  private async loadBoard(id: string, source: 'load' | 'disk'): Promise<void> {
    const paths = boardPaths(this.root, id);
    const boardText = await readTextIfExists(paths.board);
    const hadEntry = this.entries.has(id) || this.errors.has(id);

    if (boardText === undefined) {
      // While we create a board its folder exists before board.json does: not a removal.
      if (source === 'disk' && this.entries.has(id) && (await pathExists(paths.dir))) return;
      // board.json is gone (folder deleted, or branch switched).
      this.entries.delete(id);
      this.errors.delete(id);
      if (hadEntry) this.emit({ type: 'list' });
      return;
    }

    const layoutText = await readTextIfExists(paths.layout);
    try {
      const board = parseJson(Board, boardText, `${id}/board.json`);
      if (board.id !== id) {
        throw new LogicBoardError(
          'INVALID',
          `${id}/board.json › id: must match its folder name "${id}" (found "${board.id}")`,
        );
      }
      const layout =
        layoutText === undefined
          ? Layout.parse({ schemaVersion: SCHEMA_VERSION })
          : parseJson(Layout, layoutText, `${id}/layout.json`);

      const prev = this.entries.get(id);
      const rev = (prev?.rev ?? 0) + 1;
      this.entries.set(id, { board, layout, rev });
      this.knownHash.set(paths.board, hashText(boardText));
      if (layoutText !== undefined) this.knownHash.set(paths.layout, hashText(layoutText));
      const hadError = this.errors.delete(id);

      if (source === 'disk') {
        this.emit({ type: 'board', boardId: id, rev, source: 'disk' });
        if (!prev || hadError || prev.board.title !== board.title || prev.board.archived !== board.archived) {
          this.emit({ type: 'list' });
        }
      }
    } catch (err) {
      const message = err instanceof Error ? err.message : String(err);
      this.errors.set(id, message);
      if (source === 'disk') {
        this.emit({ type: 'error', boardId: id, message });
        this.emit({ type: 'list' });
      }
    }
  }

  private bump(id: string, entry: BoardEntry, dirty: Dirty): void {
    entry.rev += 1;
    this.markDirty(id, dirty);
    this.emit({ type: 'board', boardId: id, rev: entry.rev, source: 'api' });
  }

  private markDirty(id: string, dirty: Dirty): void {
    const prev = this.dirty.get(id) ?? { board: false, layout: false };
    this.dirty.set(id, { board: prev.board || dirty.board, layout: prev.layout || dirty.layout });
    clearTimeout(this.timers.get(id));
    this.timers.set(
      id,
      setTimeout(() => {
        void this.persist(id).catch((err: unknown) =>
          this.emit({ type: 'error', boardId: id, message: `Could not save: ${String(err)}` }),
        );
      }, this.debounceMs),
    );
  }

  private async persist(id: string): Promise<void> {
    clearTimeout(this.timers.get(id));
    this.timers.delete(id);
    const dirty = this.dirty.get(id);
    const entry = this.entries.get(id);
    this.dirty.delete(id);
    if (!dirty || !entry) return;
    const paths = boardPaths(this.root, id);
    const jobs: Promise<void>[] = [];
    if (dirty.board) jobs.push(this.writeTracked(paths.board, toStableJson(entry.board)));
    if (dirty.layout) jobs.push(this.writeTracked(paths.layout, toStableJson(entry.layout)));
    await Promise.all(jobs);
  }

  private async writeTracked(file: string, text: string): Promise<void> {
    this.knownHash.set(file, hashText(text));
    const job = writeFileAtomic(file, text);
    this.inflight.add(job);
    try {
      await job;
    } finally {
      this.inflight.delete(job);
    }
  }

  private emit(event: StoreEvent): void {
    for (const listener of this.listeners) listener(event);
  }
}

function parseJson<T extends z.ZodType>(schema: T, text: string, label: string): z.infer<T> {
  let raw: unknown;
  try {
    raw = JSON.parse(text);
  } catch (err) {
    throw new LogicBoardError('INVALID', `${label}: not valid JSON (${(err as Error).message})`);
  }
  return parseValue(schema, raw, label);
}

function parseValue<T extends z.ZodType>(schema: T, raw: unknown, label: string): z.infer<T> {
  const result = schema.safeParse(raw);
  if (!result.success) throw new LogicBoardError('INVALID', formatZodError(label, result.error));
  return result.data;
}

async function pathExists(path: string): Promise<boolean> {
  return stat(path).then(
    () => true,
    () => false,
  );
}
