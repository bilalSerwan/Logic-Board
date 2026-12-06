/**
 * Keeps the free Excalidraw drawing of one board in sync with the server.
 *
 * - Local edits are debounced and sent as `layout:set-free` with the revision they were based on.
 * - Only one send is in flight at a time; edits made meanwhile go out after the ack.
 * - Remote snapshots (another tab, a file edited on disk) are merged per element: the higher
 *   `version` wins, local elements the server never saw are kept, and elements the server
 *   deleted are dropped. Snapshots that arrive while the pointer is down wait until it is up.
 */

export interface SceneElement {
  readonly id: string;
  readonly version: number;
  readonly isDeleted?: boolean;
  readonly type?: string;
  readonly fileId?: string | null;
}

export interface MergeResult<T extends SceneElement> {
  elements: T[];
  /** True when the merged scene has local changes the server does not have yet. */
  hasUnsent: boolean;
}

export function mergeScene<T extends SceneElement>(
  local: readonly T[],
  remote: readonly T[],
  synced: ReadonlyMap<string, number>,
): MergeResult<T> {
  const localById = new Map(local.map((el) => [el.id, el]));
  const remoteIds = new Set<string>();
  const elements: T[] = [];
  let hasUnsent = false;

  for (const r of remote) {
    remoteIds.add(r.id);
    const l = localById.get(r.id);
    if (l && l.version > r.version) {
      elements.push(l);
      hasUnsent = true;
    } else {
      elements.push(r);
    }
  }

  for (const l of local) {
    if (remoteIds.has(l.id)) continue;
    const syncedVersion = synced.get(l.id);
    if (syncedVersion === undefined) {
      // New locally and never sent: keep it (unless it was already deleted again).
      if (!l.isDeleted) {
        elements.push(l);
        hasUnsent = true;
      }
    } else if (l.version > syncedVersion && !l.isDeleted) {
      // Deleted remotely but edited here since: the edit wins.
      elements.push(l);
      hasUnsent = true;
    }
    // Otherwise it was deleted remotely: drop it.
  }

  return { elements, hasUnsent };
}

/** Does the scene differ from what the server last confirmed? */
export function hasLocalChanges(
  elements: readonly SceneElement[],
  synced: ReadonlyMap<string, number>,
): boolean {
  let liveSyncedSeen = 0;
  for (const el of elements) {
    const v = synced.get(el.id);
    if (v === undefined) {
      if (!el.isDeleted) return true;
      continue;
    }
    if (v !== el.version) return true;
    if (!el.isDeleted) liveSyncedSeen++;
  }
  // An element the server has is missing from the scene entirely.
  return liveSyncedSeen !== synced.size;
}

export function versionsOf(elements: readonly SceneElement[]): Map<string, number> {
  const map = new Map<string, number>();
  for (const el of elements) if (!el.isDeleted) map.set(el.id, el.version);
  return map;
}

export interface FreeSyncOptions<T extends SceneElement> {
  boardId: string;
  rev: number;
  elements: readonly T[];
  getElements: () => readonly T[];
  setElements: (elements: T[]) => void;
  getFiles: () => Record<string, { mimeType: string; path: string }>;
  send: (msg: {
    type: 'layout:set-free';
    boardId: string;
    baseRev: number;
    elements: T[];
    files: Record<string, { mimeType: string; path: string }>;
  }) => boolean;
  debounceMs?: number;
}

export class FreeSync<T extends SceneElement> {
  rev: number;
  private synced: Map<string, number>;
  private inflight: Map<string, number> | null = null;
  private timer: ReturnType<typeof setTimeout> | undefined;
  private pointerDown = false;
  private deferred: { rev: number; elements: readonly T[] } | null = null;
  private forceNext = false;
  /** Scene as of the last onChange. */
  private latest: readonly T[] | undefined;
  private readonly debounceMs: number;

  constructor(private readonly opts: FreeSyncOptions<T>) {
    this.rev = opts.rev;
    this.synced = versionsOf(opts.elements);
    this.debounceMs = opts.debounceMs ?? 400;
  }

  /** Call from Excalidraw's onChange with its elements. Cheap when nothing changed. */
  onLocalChange(elements: readonly T[] = this.opts.getElements()): void {
    this.latest = elements;
    if (this.forceNext || hasLocalChanges(elements, this.synced)) this.schedule();
  }

  /** Something outside the elements changed (an image finished uploading): send again. */
  markDirty(): void {
    this.forceNext = true;
    this.schedule();
  }

  setPointerDown(down: boolean): void {
    this.pointerDown = down;
    if (!down && this.deferred) {
      const snap = this.deferred;
      this.deferred = null;
      this.onRemote(snap);
    }
  }

  onAck(rev: number): void {
    this.rev = rev;
    if (this.inflight) this.synced = this.inflight;
    this.inflight = null;
    if (this.forceNext || hasLocalChanges(this.opts.getElements(), this.synced)) this.schedule();
  }

  /** The server refused our change because the board moved on; a fresh snapshot follows. */
  onConflict(): void {
    this.inflight = null;
  }

  onRemote(snap: { rev: number; elements: readonly T[] }): void {
    if (this.pointerDown) {
      this.deferred = snap;
      return;
    }
    const { elements, hasUnsent } = mergeScene(this.opts.getElements(), snap.elements, this.synced);
    this.rev = snap.rev;
    this.synced = versionsOf(snap.elements);
    this.opts.setElements(elements);
    this.latest = elements;
    if (hasUnsent) this.schedule();
  }

  /** Send pending changes now (e.g. before switching boards). */
  flush(elements: readonly T[] = this.opts.getElements()): void {
    clearTimeout(this.timer);
    this.timer = undefined;
    if (this.inflight) return; // goes out after the ack
    if (!this.forceNext && !hasLocalChanges(elements, this.synced)) return;
    const live = elements.filter((el) => !el.isDeleted);
    const sent = this.opts.send({
      type: 'layout:set-free',
      boardId: this.opts.boardId,
      baseRev: this.rev,
      elements: live,
      files: this.opts.getFiles(),
    });
    if (sent) {
      this.inflight = versionsOf(live);
      this.forceNext = false;
    }
  }

  /**
   * The canvas is closing. Send an edit that is still waiting for its debounce, using the scene from
   * the last onChange: while unmounting, Excalidraw may already report an empty scene, and sending
   * that would delete everything.
   */
  dispose(): void {
    const pending = this.timer !== undefined;
    clearTimeout(this.timer);
    this.timer = undefined;
    if (pending && this.latest) this.flush(this.latest);
  }

  private schedule(): void {
    clearTimeout(this.timer);
    this.timer = setTimeout(() => this.flush(), this.debounceMs);
  }
}
