import { relative, sep } from 'node:path';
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
  type Position,
} from '../schema.js';
import { toStableJson } from '../stable-json.js';
import {
  changesetId,
  diffBoards,
  summarizeChangeset,
  type ChangeSetSummary,
} from '../changeset/changeset.js';
import { BoardOp, type BoardOpInput } from '../ops/inputs.js';
import { applyOp, validateBoard, type OpResult } from '../ops/ops.js';
import { rejectPlan } from '../ops/reject.js';
import { splitRef } from '../refs.js';
import { ChangeSet, type Author, type Op } from '../schema.js';
import { hashText, workspacePaths } from './fs.js';
import { FileBackend, type StoreBackend } from './backend.js';
import { autoLayout, type AutoLayoutOptions } from '../layout/auto-layout.js';
import { boardSizes } from '../layout/metrics.js';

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
  | { type: 'error'; boardId: string; message: string }
  | {
      type: 'changeset';
      boardId: string;
      phase: 'started' | 'ended' | 'reviewed';
      changeset: ChangeSet;
      summary?: ChangeSetSummary;
    };

/** A change set with what it did, for review mode. */
export interface ChangeSetEntry {
  changeset: ChangeSet;
  summary: ChangeSetSummary;
  open: boolean;
}

export interface ApplyResult {
  rev: number;
  results: OpResult[];
  /** False when the ops changed nothing (e.g. an upsert with identical data). */
  changed: boolean;
  /** Cards or links were added or removed (layout should run). */
  structural: boolean;
  changesetId?: string;
}

interface OpenChangeset {
  cs: ChangeSet;
  /** Opened automatically by a write outside a change set; ends after a quiet period. */
  auto: boolean;
  timer?: NodeJS.Timeout;
}

export interface StoreOptions {
  /** Delay before changes are written to disk. Default 200 ms. */
  debounceMs?: number;
  now?: () => Date;
  /** Auto-opened change sets end after this long without writes. Default 5 minutes. */
  autoEndMs?: number;
  /** Lay out cards automatically after structural changes. Default true. */
  autoLayout?: boolean;
  /** Where documents are stored. Default: the `.logicboard/` folder under root. */
  backend?: StoreBackend;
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
  /** Hashes of the last few versions the store itself wrote, per file (watcher echoes are ignored). */
  private readonly knownHash = new Map<string, string[]>();
  private readonly dirty = new Map<string, Dirty>();
  private readonly timers = new Map<string, NodeJS.Timeout>();
  private readonly inflight = new Set<Promise<void>>();
  private readonly listeners = new Set<(event: StoreEvent) => void>();
  private readonly debounceMs: number;
  private readonly now: () => Date;
  private readonly autoEndMs: number;
  private readonly open = new Map<string, OpenChangeset>();
  private readonly savedChangesets = new Map<string, Map<string, ChangeSet>>();
  /** The latest write per file; the next write to that file waits for it. */
  private readonly fileWrites = new Map<string, Promise<void>>();
  private readonly layoutJobs = new Map<string, Promise<void>>();
  private readonly autoLayout: boolean;

  /** Where the documents live: the repo's .logicboard/ folder, or a team in the server database. */
  readonly backend: StoreBackend;

  private constructor(root: string, opts: StoreOptions) {
    this.root = root;
    this.backend = opts.backend ?? new FileBackend(root);
    this.debounceMs = opts.debounceMs ?? 200;
    this.now = opts.now ?? (() => new Date());
    this.autoEndMs = opts.autoEndMs ?? 5 * 60_000;
    this.autoLayout = opts.autoLayout ?? true;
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

  /** True once config.json exists; cached after the first check (it is never deleted by us). */
  private known = false;

  async exists(): Promise<boolean> {
    if (!this.known) this.known = (await this.backend.readText('config.json')) !== undefined;
    return this.known;
  }

  /** Whether the workspace existed at the last check (sync, for the WebSocket hello). */
  get existsNow(): boolean {
    return this.known;
  }

  async init(): Promise<void> {
    await this.backend.ensureDir?.('boards'); // the file watcher needs the folder to exist
    if (!(await this.exists())) {
      await this.writeTracked('config.json', toStableJson(this.config));
      this.known = true;
    }
  }

  async load(): Promise<void> {
    const configText = await this.backend.readText('config.json');
    if (configText !== undefined) {
      this.known = true;
      this.config = parseJson(WorkspaceConfig, configText, 'config.json');
    }
    const names = await this.backend.list('boards', 'dirs');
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

  // ---- typed cards: operations and change sets ----------------------------------------

  /**
   * Apply operations as one transaction: all of them apply and the result validates, or nothing
   * changes. AI writes are recorded in the board's open change set (opened automatically if needed).
   */
  async apply(
    id: string,
    author: Author,
    ops: BoardOpInput[],
    opts: { client?: string; person?: string } = {},
  ): Promise<ApplyResult> {
    const entry = this.get(id);
    const parsed = ops.map((op, i) => {
      const r = BoardOp.safeParse(op);
      if (!r.success)
        throw new LogicBoardError('INVALID', formatZodError(ops.length > 1 ? `ops[${i}]` : 'input', r.error));
      return r.data;
    });
    const now = this.now();
    const draft = structuredClone(entry.board);
    const results = parsed.map((op, i) => {
      try {
        return applyOp(draft, op, { author, now });
      } catch (err) {
        if (err instanceof LogicBoardError && parsed.length > 1) {
          throw new LogicBoardError(err.code, `ops[${i}] (${op.op}): ${err.message}`);
        }
        throw err;
      }
    });
    const next = parseValue(Board, { ...draft, updatedAt: now.toISOString() }, 'board');
    const problems = validateBoard(next);
    if (problems.length) throw new LogicBoardError('INVALID', problems.join('\n'));

    const changes = diffBoards(entry.board, next, now.toISOString());
    if (!changes.length) return { rev: entry.rev, results, changed: false, structural: false };

    const prevBoard = entry.board;
    entry.board = next;
    let csId: string | undefined;
    if (author === 'ai') {
      const open = this.ensureChangeset(id, opts.client, opts.person);
      open.cs.ops.push(...changes);
      csId = open.cs.id;
      this.persistChangeset(open.cs);
      if (open.auto) this.scheduleAutoEnd(id, open);
    }
    const structural = changes.some((c: Op) => c.op !== 'update' || isRemoval(c));
    if (this.autoLayout && (structural || sizesChanged(prevBoard, next) || this.missingPositions(entry))) {
      // One snapshot with the new cards already in place.
      this.markDirty(id, { board: true, layout: false });
      await this.runLayout(id, {}, true);
    } else {
      this.bump(id, entry, { board: true, layout: false });
    }
    return {
      rev: this.get(id).rev,
      results,
      changed: true,
      structural,
      ...(csId ? { changesetId: csId } : {}),
    };
  }

  /** Start a change set for an AI task. An open one on the same board is ended first. */
  beginChangeset(
    boardId: string,
    title: string,
    client?: string,
    person?: string,
  ): { changeset: ChangeSet; previous?: ChangeSetSummary } {
    this.get(boardId);
    const prev = this.open.get(boardId);
    const previous = prev ? this.endChangeset(prev.cs.id) : undefined;
    const open = this.startChangeset(boardId, title, false, client, person);
    return { changeset: open.cs, ...(previous ? { previous } : {}) };
  }

  endChangeset(changesetId: string): ChangeSetSummary {
    const found = [...this.open.entries()].find(([, o]) => o.cs.id === changesetId);
    if (!found) {
      // Ended already (accepted in review mode, or ended twice): the agent still gets its summary.
      for (const [boardId, saved] of this.savedChangesets) {
        const cs = saved.get(changesetId);
        if (cs?.endedAt && this.entries.has(boardId)) return summarizeChangeset(cs, this.get(boardId).board);
      }
      const openIds = [...this.open.values()].map((o) => o.cs.id).join(', ') || 'none';
      throw new LogicBoardError(
        'NOT_FOUND',
        `Change set "${changesetId}" is not open (already ended, or never started). Open change sets: ${openIds}.`,
      );
    }
    const [boardId, open] = found;
    clearTimeout(open.timer);
    this.open.delete(boardId);
    open.cs.endedAt = this.now().toISOString();
    this.persistChangeset(open.cs);
    const summary = summarizeChangeset(open.cs, this.get(boardId).board);
    this.emit({ type: 'changeset', boardId, phase: 'ended', changeset: open.cs, summary });
    return summary;
  }

  openChangeset(boardId: string): ChangeSet | undefined {
    return this.open.get(boardId)?.cs;
  }

  private ensureChangeset(boardId: string, client?: string, person?: string): OpenChangeset {
    return this.open.get(boardId) ?? this.startChangeset(boardId, 'Untitled AI change', true, client, person);
  }

  private startChangeset(
    boardId: string,
    title: string,
    auto: boolean,
    client?: string,
    person?: string,
  ): OpenChangeset {
    const at = this.now();
    let id = changesetId(title, at);
    for (let i = 2; [...this.open.values()].some((o) => o.cs.id === id); i++)
      id = `${changesetId(title, at)}-${i}`;
    const cs: ChangeSet = {
      id,
      boardId,
      title,
      author: 'ai',
      ...(client ? { client } : {}),
      ...(person ? { person } : {}),
      startedAt: at.toISOString(),
      ops: [],
    };
    const open: OpenChangeset = { cs, auto };
    this.open.set(boardId, open);
    if (auto) this.scheduleAutoEnd(boardId, open);
    this.emit({ type: 'changeset', boardId, phase: 'started', changeset: cs });
    return open;
  }

  private scheduleAutoEnd(boardId: string, open: OpenChangeset): void {
    clearTimeout(open.timer);
    open.timer = setTimeout(() => {
      if (this.open.get(boardId) === open) this.endChangeset(open.cs.id);
    }, this.autoEndMs);
    open.timer.unref?.();
  }

  private persistChangeset(cs: ChangeSet): void {
    // Remembered too, so listing does not depend on the write having reached the disk yet.
    const saved = this.savedChangesets.get(cs.boardId) ?? new Map<string, ChangeSet>();
    saved.set(cs.id, cs);
    this.savedChangesets.set(cs.boardId, saved);
    void this.writeTracked(`boards/${cs.boardId}/changesets/${cs.id}.json`, toStableJson(cs)).catch(
      (err: unknown) =>
        this.emit({
          type: 'error',
          boardId: cs.boardId,
          message: `Could not save change set: ${String(err)}`,
        }),
    );
  }

  /** The board's change sets, newest first: the open one (if any), then those saved on disk. */
  async listChangesets(boardId: string): Promise<ChangeSetEntry[]> {
    const { board } = this.get(boardId);
    const dir = `boards/${boardId}/changesets`;
    const files = (await this.backend.list(dir, 'files')).filter((f) => f.endsWith('.json'));
    const open = this.open.get(boardId)?.cs;
    const byId = new Map<string, ChangeSet>();
    for (const f of files) {
      const text = await this.backend.readText(`${dir}/${f}`);
      if (!text) continue;
      const r = ChangeSet.safeParse(JSON.parse(text));
      if (r.success) byId.set(r.data.id, r.data);
    }
    for (const [id, cs] of this.savedChangesets.get(boardId) ?? []) byId.set(id, cs);
    if (open) byId.set(open.id, open);
    return [...byId.values()]
      .sort((a, b) => b.startedAt.localeCompare(a.startedAt) || b.id.localeCompare(a.id))
      .map((cs) => ({ changeset: cs, summary: summarizeChangeset(cs, board), open: cs.id === open?.id }));
  }

  /**
   * Review mode's Accept, as the person. With no ids, everything on the board is accepted and
   * every ended change set is marked reviewed.
   */
  async acceptChanges(boardId: string, ids?: string[]): Promise<ApplyResult> {
    const result = await this.apply(boardId, 'human', [{ op: 'acceptChanges', ...(ids ? { ids } : {}) }]);
    if (!ids) {
      // Accepting everything closes the open change set too, so the agent's next write starts a
      // new one that is measured against what was just accepted.
      const open = this.open.get(boardId);
      if (open) this.endChangeset(open.cs.id);
      const at = this.now().toISOString();
      for (const { changeset, open } of await this.listChangesets(boardId)) {
        if (open || changeset.reviewedAt) continue;
        changeset.reviewedAt = at;
        this.persistChangeset(changeset);
        this.emit({ type: 'changeset', boardId, phase: 'reviewed', changeset });
      }
    }
    return result;
  }

  /**
   * Review mode's Reject, as the person (FR-20): the given cards, links and notes (with a card's own
   * unreviewed links and notes), or everything, go back to how they were before the AI changed them.
   * With no ids the change sets are marked reviewed, as Accept all does.
   */
  async rejectChanges(boardId: string, ids?: string[]): Promise<ApplyResult> {
    const { board } = this.get(boardId);
    let wanted = ids;
    if (ids) {
      // A card brings its own unreviewed links and notes, as Accept does in the inspector.
      const extra = new Set(ids);
      for (const id of ids) {
        for (const l of board.links)
          if (l.status && (splitRef(l.from).id === id || splitRef(l.to).id === id)) extra.add(l.id);
        for (const n of board.notes) if (n.status && n.on && splitRef(n.on).id === id) extra.add(n.id);
      }
      wanted = [...extra];
    }
    // Ops from the open change set count too: the agent may still be writing.
    if (!ids) {
      const open = this.open.get(boardId);
      if (open) this.endChangeset(open.cs.id);
    }
    const changesets = (await this.listChangesets(boardId)).map((x) => x.changeset);
    const restore = rejectPlan(board, changesets, wanted);
    const result = await this.apply(boardId, 'human', [{ op: 'rejectChanges', restore }]);
    if (!ids) {
      const at = this.now().toISOString();
      for (const { changeset, open } of await this.listChangesets(boardId)) {
        if (open || changeset.reviewedAt) continue;
        changeset.reviewedAt = at;
        this.persistChangeset(changeset);
        this.emit({ type: 'changeset', boardId, phase: 'reviewed', changeset });
      }
    }
    return result;
  }

  /** The Re-layout button: lay out unpinned cards again (or every card with unpinAll). */
  async relayout(id: string, opts: AutoLayoutOptions = {}): Promise<number> {
    this.get(id);
    await this.runLayout(id, opts, false);
    return this.get(id).rev;
  }

  /** A person dragged a card or note: save where it is and pin it (or unpin it). */
  setPosition(id: string, itemId: string, pos: { x: number; y: number }, pinned = true): number {
    const entry = this.get(id);
    const exists =
      entry.board.cards.some((c) => c.id === itemId) || entry.board.notes.some((n) => n.id === itemId);
    if (!exists)
      throw new LogicBoardError('NOT_FOUND', `"${itemId}" is not a card or note on board "${id}".`);
    const prev = entry.layout.positions[itemId];
    const next = { ...prev, x: Math.round(pos.x), y: Math.round(pos.y), pinned };
    entry.layout = { ...entry.layout, positions: { ...entry.layout.positions, [itemId]: next } };
    this.bump(id, entry, { board: false, layout: true });
    return entry.rev;
  }

  private missingPositions(entry: BoardEntry): boolean {
    const p = entry.layout.positions;
    return entry.board.cards.some((c) => !p[c.id]) || entry.board.notes.some((n) => !p[n.id]);
  }

  /**
   * Lay out a board. Runs one at a time per board, always on the board as it is when the run
   * starts. Positions a person changed meanwhile (pins) win over the result.
   */
  private runLayout(id: string, opts: AutoLayoutOptions, alwaysBump: boolean): Promise<void> {
    const job = (this.layoutJobs.get(id) ?? Promise.resolve()).then(async () => {
      const entry = this.entries.get(id);
      if (!entry) return;
      let positions: Record<string, Position> | undefined;
      try {
        positions = await autoLayout(entry.board, entry.layout, opts);
      } catch (err) {
        this.emit({ type: 'error', boardId: id, message: `Auto-layout failed: ${String(err)}` });
      }
      const current = this.entries.get(id);
      if (!current) return;
      if (positions) {
        if (!opts.unpinAll) {
          for (const [key, p] of Object.entries(current.layout.positions))
            if (p.pinned && positions[key]) positions[key] = p;
        }
        if (JSON.stringify(positions) !== JSON.stringify(current.layout.positions)) {
          current.layout = { ...current.layout, positions };
          this.bump(id, current, { board: false, layout: true });
          return;
        }
      }
      if (alwaysBump) this.bump(id, current, { board: false, layout: false });
    });
    this.layoutJobs.set(id, job);
    void job.finally(() => {
      if (this.layoutJobs.get(id) === job) this.layoutJobs.delete(id);
    });
    return job;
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
    await this.backend.write(`boards/${id}/assets/${name}`, bytes);
    return { mimeType, path: `assets/${name}` };
  }

  /** Names of the board's saved images (assets/). */
  async listAssets(id: string): Promise<string[]> {
    this.get(id);
    return this.backend.list(`boards/${id}/assets`, 'files');
  }

  /**
   * Put a whole board in this workspace (logicboard push / pull): a new board, or a replacement
   * of the board with the same id. Change sets are not copied; they stay where they were made.
   */
  async importBoard(input: {
    board: unknown;
    layout: unknown;
    assets?: Record<string, Uint8Array>;
  }): Promise<Board> {
    const board = parseValue(Board, input.board, 'board');
    const layout = parseValue(Layout, input.layout ?? { schemaVersion: SCHEMA_VERSION }, 'layout');
    const problems = validateBoard(board);
    if (problems.length) throw new LogicBoardError('INVALID', problems.join('\n'));
    for (const name of Object.keys(input.assets ?? {}))
      if (!/^[A-Za-z0-9_-]+\.[a-z0-9]+$/.test(name))
        throw new LogicBoardError('INVALID', `Asset name "${name}" is not allowed.`);
    for (const [name, bytes] of Object.entries(input.assets ?? {}))
      await this.backend.write(`boards/${board.id}/assets/${name}`, bytes);
    const existed = this.entries.has(board.id);
    const rev = (this.entries.get(board.id)?.rev ?? 0) + 1;
    this.errors.delete(board.id);
    this.entries.set(board.id, { board, layout, rev });
    this.markDirty(board.id, { board: true, layout: true });
    await this.flush(board.id);
    this.emit({ type: 'board', boardId: board.id, rev, source: 'api' });
    if (!existed) this.emit({ type: 'list' });
    return board;
  }

  /** An image from the board's assets, or undefined when the name is unsafe or unknown. */
  async readAsset(id: string, name: string): Promise<Uint8Array | undefined> {
    if (!/^[A-Za-z0-9_-]+\.[a-z0-9]+$/.test(name) || !this.entries.has(id)) return undefined;
    return this.backend.readBytes(`boards/${id}/assets/${name}`);
  }

  // ---- disk → memory ---------------------------------------------------------

  /**
   * Called by the file watcher for any path under `.logicboard/boards/`. Ignores our own writes;
   * reloads the board when board.json or layout.json changed from outside (editor, git pull).
   */
  async handleFileChange(absPath: string): Promise<void> {
    if (!(this.backend instanceof FileBackend)) return;
    const rel = relative(this.paths.boards, absPath);
    if (rel.startsWith('..')) return;
    const parts = rel.split(sep);
    const id = parts[0];
    if (!id) return;
    if (parts.length === 1) {
      // The folder itself was added or removed. Content changes arrive as file events.
      const known = this.entries.has(id) || this.errors.has(id);
      if (known && (await this.backend.exists(`boards/${id}`))) return;
      await this.loadBoard(id, 'disk');
      return;
    }
    const file = parts[1];
    if (parts.length !== 2 || (file !== 'board.json' && file !== 'layout.json')) return;
    const doc = `boards/${id}/${file}`;
    const text = await this.backend.readText(doc);
    if (text !== undefined && this.knownHash.get(doc)?.includes(hashText(text))) return;
    await this.loadBoard(id, 'disk');
  }

  // ---- lifecycle ---------------------------------------------------------------

  on(listener: (event: StoreEvent) => void): () => void {
    this.listeners.add(listener);
    return () => this.listeners.delete(listener);
  }

  /** Write pending changes now (one board, or all). */
  async flush(id?: string): Promise<void> {
    await Promise.all(id ? [this.layoutJobs.get(id)] : [...this.layoutJobs.values()]);
    const ids = id ? [id] : [...this.dirty.keys()];
    await Promise.all(ids.map((boardId) => this.persist(boardId)));
    await Promise.all([...this.inflight]);
  }

  async close(): Promise<void> {
    await this.flush();
    for (const timer of this.timers.values()) clearTimeout(timer);
    this.timers.clear();
    for (const open of this.open.values()) clearTimeout(open.timer);
    this.listeners.clear();
  }

  // ---- internals -------------------------------------------------------------

  private async loadBoard(id: string, source: 'load' | 'disk'): Promise<void> {
    const paths = {
      dir: `boards/${id}`,
      board: `boards/${id}/board.json`,
      layout: `boards/${id}/layout.json`,
    };
    const boardText = await this.backend.readText(paths.board);
    const hadEntry = this.entries.has(id) || this.errors.has(id);

    if (boardText === undefined) {
      // While we create a board its folder exists before board.json does: not a removal.
      if (source === 'disk' && this.entries.has(id) && (await this.backend.exists(paths.dir))) return;
      // board.json is gone (folder deleted, or branch switched).
      this.entries.delete(id);
      this.errors.delete(id);
      if (hadEntry) this.emit({ type: 'list' });
      return;
    }

    const layoutText = await this.backend.readText(paths.layout);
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
      this.rememberHash(paths.board, boardText);
      if (layoutText !== undefined) this.rememberHash(paths.layout, layoutText);
      const hadError = this.errors.delete(id);

      if (this.autoLayout && this.missingPositions({ board, layout, rev }))
        void this.runLayout(id, {}, false);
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
    const jobs: Promise<void>[] = [];
    if (dirty.board) jobs.push(this.writeTracked(`boards/${id}/board.json`, toStableJson(entry.board)));
    if (dirty.layout) jobs.push(this.writeTracked(`boards/${id}/layout.json`, toStableJson(entry.layout)));
    await Promise.all(jobs);
  }

  /**
   * Write a file the store owns. Writes to the same file run one after another, so a slow older
   * write can never land after a newer one.
   */
  private rememberHash(file: string, text: string): void {
    const hashes = [...(this.knownHash.get(file) ?? []), hashText(text)];
    this.knownHash.set(file, hashes.slice(-8));
  }

  private async writeTracked(file: string, text: string): Promise<void> {
    this.rememberHash(file, text);
    const job = (this.fileWrites.get(file) ?? Promise.resolve())
      .catch(() => undefined)
      .then(() => this.backend.write(file, text));
    this.fileWrites.set(file, job);
    this.inflight.add(job);
    try {
      await job;
    } finally {
      this.inflight.delete(job);
      if (this.fileWrites.get(file) === job) this.fileWrites.delete(file);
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

/** An update that marks something removed counts as structural (its arrow and box change). */
function isRemoval(op: Op): boolean {
  return op.op === 'update' && (op.after as { status?: string } | undefined)?.status === 'removed';
}

/** A card grew or shrank (e.g. a field was added), so the cards below it must move. */
function sizesChanged(a: Board, b: Board): boolean {
  const before = boardSizes(a);
  for (const [id, size] of boardSizes(b)) {
    const prev = before.get(id);
    if (prev && prev.h !== size.h) return true;
  }
  return false;
}
