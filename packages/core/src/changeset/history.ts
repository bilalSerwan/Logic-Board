import { cardLabel } from '../refs.js';
import type { Board, Card } from '../schema.js';

/**
 * Board history (FR-21): one saved version compared with the one before it, as badges. The
 * version's own review statuses are cleared first, so the badges say what changed in that save.
 */

export interface VersionDiff {
  /** The version with `status` set on what is new or changed since the previous version. */
  board: Board;
  counts: { new: number; changed: number; removed: number };
  /** Cards and notes that the previous version had and this one does not. */
  removed: string[];
}

const ROWS = ['fields', 'elements', 'keys'] as const;

type Loose = Record<string, unknown> & { id?: string; name?: string; status?: string };

function stripStatus<T>(item: T): T {
  const copy = { ...(item as Loose) };
  delete copy.status;
  for (const key of ROWS) {
    const rows = copy[key];
    if (Array.isArray(rows))
      copy[key] = (rows as Loose[]).filter((r) => r.status !== 'removed').map((r) => stripStatus(r));
  }
  return copy as T;
}

/** Without review statuses, and without rows or items already marked removed. */
export function cleanBoard(board: Board): Board {
  const keep = <T extends { status?: string | undefined }>(xs: readonly T[]) =>
    xs.filter((x) => x.status !== 'removed').map((x) => stripStatus(x));
  return { ...board, cards: keep(board.cards), links: keep(board.links), notes: keep(board.notes) };
}

const same = (a: unknown, b: unknown) => JSON.stringify(a) === JSON.stringify(b);

export function compareVersions(previous: Board | undefined, version: Board): VersionDiff {
  const now = cleanBoard(version);
  const before = previous ? cleanBoard(previous) : undefined;
  const counts = { new: 0, changed: 0, removed: 0 };
  const mark = <T extends { id: string }>(items: T[], old: readonly T[] | undefined, count: boolean): T[] => {
    if (!old) return items;
    const byId = new Map(old.map((x) => [x.id, x]));
    return items.map((item) => {
      const prev = byId.get(item.id);
      if (!prev) {
        if (count) counts.new++;
        return { ...item, status: 'new' };
      }
      if (same(prev, item)) return item;
      if (count) counts.changed++;
      const out: Loose = { ...(item as unknown as Loose), status: 'changed' };
      for (const key of ROWS) {
        const rows = out[key] as Loose[] | undefined;
        const prevRows = (prev as unknown as Loose)[key] as Loose[] | undefined;
        if (!rows || !prevRows) continue;
        const prevByName = new Map(prevRows.map((r) => [r.name, r]));
        out[key] = rows.map((r) => {
          const p = prevByName.get(r.name);
          return !p ? { ...r, status: 'new' } : same(p, r) ? r : { ...r, status: 'changed' };
        });
      }
      return out as unknown as T;
    });
  };
  const board: Board = {
    ...now,
    cards: mark(now.cards, before?.cards, true),
    links: mark(now.links, before?.links, false),
    notes: mark(now.notes, before?.notes, true),
  };
  const removed: string[] = [];
  if (before) {
    const ids = new Set([...now.cards, ...now.notes].map((x) => x.id));
    for (const c of before.cards)
      if (!ids.has(c.id)) removed.push(`${c.type} ${cardLabel(c as Card).slice(0, 60)}`);
    for (const n of before.notes) if (!ids.has(n.id)) removed.push(`note "${n.text.slice(0, 50)}"`);
    counts.removed = removed.length;
  }
  return { board, counts, removed };
}
