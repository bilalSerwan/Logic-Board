import type { Board, Card, Layout } from '@logicboard/core/browser';
import { linksOf, notesOn, overview, rowsOf } from './model';

/**
 * Review mode, pure: what changed on a card, which items are still unreviewed, and in which order
 * the change-set bar steps through them.
 */

export interface RowChange {
  name: string;
  kind: 'new' | 'changed' | 'removed';
  /** The row at the last review ("string"), for changed rows. */
  was?: string;
  now: string;
}

const pending = (s: string | undefined) => !!s && s !== 'unchanged';

/** "string?" for a field, the description for an element or key. */
const rowNow = (r: ReturnType<typeof rowsOf>[number]) =>
  r.type !== undefined ? `${r.type}${r.nullable ? '?' : ''}` : (r.description ?? '');

export function rowChanges(card: Card): RowChange[] {
  return rowsOf(card).flatMap((r): RowChange[] =>
    r.status === 'new' || r.status === 'changed' || r.status === 'removed'
      ? [{ name: r.name, kind: r.status, now: rowNow(r), ...(r.was !== undefined ? { was: r.was } : {}) }]
      : [],
  );
}

/** The card, a row or one of its links / notes still waits for review. */
export function cardTouched(board: Board, card: Card): boolean {
  return (
    pending(card.status) ||
    rowChanges(card).length > 0 ||
    linksOf(board, card.id).some((l) => pending(l.status)) ||
    notesOn(board, card.id).some((n) => pending(n.status))
  );
}

/** Ids the Accept button on one card accepts: the card, and its unreviewed links and notes. */
export function acceptIdsFor(board: Board, id: string): string[] {
  return [
    id,
    ...linksOf(board, id)
      .filter((l) => pending(l.status))
      .map((l) => l.id),
    ...notesOn(board, id)
      .filter((n) => pending(n.status))
      .map((n) => n.id),
  ];
}

/** Unreviewed cards and loose notes, left lane first, top to bottom. */
export function touchedItems(board: Board, layout: Layout): string[] {
  const ids = [
    ...board.cards.filter((c) => cardTouched(board, c)).map((c) => c.id),
    ...board.notes.filter((n) => pending(n.status) && !n.on).map((n) => n.id),
  ];
  const at = (id: string) => layout.positions[id] ?? { x: Infinity, y: Infinity };
  return ids.sort((a, b) => at(a).x - at(b).x || at(a).y - at(b).y);
}

/** Everything left to review: cards, rows, links and notes. */
export function unreviewedCount(board: Board): number {
  return overview(board).unreviewed;
}
