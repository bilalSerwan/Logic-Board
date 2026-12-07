import { LogicBoardError } from '../errors.js';
import { rowNames, splitRef } from '../refs.js';
import type { Board, Card, ChangeSet, Link, Note } from '../schema.js';
import type { OpResult } from './ops.js';

/**
 * Review mode's Reject (FR-20). An unreviewed item goes back to how it was before the AI touched
 * it. That state comes from the change sets: walking an item's ops from the newest back, the first
 * `before` with no review badge on it is the last reviewed state; an `add` means the item did not
 * exist, so it goes away.
 */

type Target = 'card' | 'link' | 'note';
type Item = { id: string; status?: string | undefined };
export interface Restore {
  target: Target;
  id: string;
  /** The item as it was; null when it did not exist. */
  before: unknown;
}

const ROW_KEYS = ['fields', 'elements', 'keys'] as const;

/** No badge on the item or any of its rows: it was reviewed (or written by a person). */
function clean(item: unknown): boolean {
  if (!item || typeof item !== 'object') return false;
  const x = item as Item & Record<string, unknown>;
  if (x.status) return false;
  for (const key of ROW_KEYS) {
    const rows = x[key] as Array<{ status?: string }> | undefined;
    if (rows?.some((r) => r.status)) return false;
  }
  return true;
}

const pendingCard = (c: Card) => !clean(c);
const pending = (x: Item) => !!x.status && x.status !== 'unchanged';

/** Which items Reject touches: the given cards (with their unreviewed links and notes), or everything. */
export function rejectTargets(board: Board, ids?: string[]): Array<{ target: Target; id: string }> {
  const out: Array<{ target: Target; id: string }> = [];
  const wanted = ids ? new Set(ids.map((i) => i.trim())) : undefined;
  for (const id of wanted ?? []) {
    const known =
      board.cards.some((c) => c.id === id) ||
      board.notes.some((n) => n.id === id) ||
      board.links.some((l) => l.id === id);
    if (!known) throw new LogicBoardError('NOT_FOUND', `Nothing on this board has the id "${id}".`);
  }
  const pick = (id: string) => !wanted || wanted.has(id);
  for (const c of board.cards) if (pick(c.id) && pendingCard(c)) out.push({ target: 'card', id: c.id });
  for (const l of board.links) if (pick(l.id) && pending(l)) out.push({ target: 'link', id: l.id });
  for (const n of board.notes) if (pick(n.id) && pending(n)) out.push({ target: 'note', id: n.id });
  return out;
}

/** What each item looked like before the AI's unreviewed changes, from the change sets. */
export function rejectPlan(board: Board, changesets: ChangeSet[], ids?: string[]): Restore[] {
  const ops = changesets
    .slice()
    .sort((a, b) => a.startedAt.localeCompare(b.startedAt) || a.id.localeCompare(b.id))
    .flatMap((cs) => cs.ops);
  return rejectTargets(board, ids).map(({ target, id }) => {
    for (let i = ops.length - 1; i >= 0; i--) {
      const op = ops[i]!;
      if (op.target !== target || op.id !== id) continue;
      if (op.op === 'add') return { target, id, before: null };
      if (clean(op.before)) return { target, id, before: op.before };
    }
    // No change set explains it (files edited by hand): drop what is new, keep the rest.
    const item = (target === 'card' ? board.cards : target === 'link' ? board.links : board.notes).find(
      (x) => x.id === id,
    ) as Item | undefined;
    return { target, id, before: item?.status === 'new' ? null : stripBadges(item) };
  });
}

function stripBadges(item: unknown): unknown {
  if (!item || typeof item !== 'object') return item;
  const copy = structuredClone(item) as Item & Record<string, unknown>;
  if (copy.status === 'new') return null;
  delete copy.status;
  for (const key of ROW_KEYS) {
    const rows = copy[key] as Array<{ status?: string; was?: string }> | undefined;
    if (!rows) continue;
    copy[key] = rows
      .filter((r) => r.status !== 'new')
      .map((r) => {
        const { status: _s, was: _w, ...rest } = r;
        return rest;
      });
  }
  return copy;
}

/** Apply a reject plan to a board: restore, drop what was new, and tidy refs that no longer resolve. */
export function applyReject(board: Board, restore: Restore[]): OpResult {
  const put = <T extends { id: string }>(list: T[], r: Restore): T[] => {
    const at = list.findIndex((x) => x.id === r.id);
    if (r.before === null) return at < 0 ? list : list.filter((x) => x.id !== r.id);
    const value = structuredClone(r.before) as T;
    if (at < 0) return [...list, value];
    const next = list.slice();
    next[at] = value;
    return next;
  };
  for (const r of restore) {
    if (r.target === 'card') board.cards = put<Card>(board.cards, r);
    else if (r.target === 'link') board.links = put<Link>(board.links, r);
    else board.notes = put<Note>(board.notes, r);
  }

  // Links, rule targets and note anchors pointing at something that is gone.
  const exists = (ref: string) => {
    const { id, sub } = splitRef(ref);
    const card = board.cards.find((c) => c.id === id);
    if (!card) return !sub && board.notes.some((n) => n.id === id);
    return !sub || rowNames(card).includes(sub);
  };
  board.links = board.links.filter((l) => exists(l.from) && exists(l.to));
  for (const c of board.cards) if (c.type === 'rule') c.affects = c.affects.filter(exists);
  for (const n of board.notes) if (n.on && !exists(n.on)) delete n.on;

  const n = restore.length;
  return { message: n ? `Rejected ${n} change${n === 1 ? '' : 's'}` : 'Nothing to reject' };
}
