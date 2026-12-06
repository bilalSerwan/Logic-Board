import { slugify } from '../ids.js';
import { cardLabel } from '../refs.js';
import type { Board, Card, ChangeSet, Op } from '../schema.js';

type Item = { id: string; status?: string | undefined };

/** Card, link and note level differences between two versions of a board, as change-set ops. */
export function diffBoards(before: Board, after: Board, at: string): Op[] {
  const ops: Op[] = [];
  const compare = (target: 'card' | 'link' | 'note', a: readonly Item[], b: readonly Item[]) => {
    const old = new Map(a.map((x) => [x.id, x]));
    const now = new Map(b.map((x) => [x.id, x]));
    for (const [id, item] of now) {
      const prev = old.get(id);
      if (!prev) ops.push({ op: 'add', target, id, after: item, at });
      else if (JSON.stringify(prev) !== JSON.stringify(item))
        ops.push({ op: 'update', target, id, before: prev, after: item, at });
    }
    for (const [id, item] of old) if (!now.has(id)) ops.push({ op: 'remove', target, id, before: item, at });
  };
  compare('card', before.cards, after.cards);
  compare('link', before.links, after.links);
  compare('note', before.notes, after.notes);
  return ops;
}

/** "2026-12-06T19-04-12-add-home-fields" */
export function changesetId(title: string, at: Date): string {
  return `${at.toISOString().slice(0, 19).replace(/:/g, '-')}-${slugify(title)}`;
}

export type ChangeKind = 'new' | 'changed' | 'removed';

export interface ChangeSetSummary {
  id: string;
  boardId: string;
  title: string;
  counts: Record<ChangeKind, number>;
  touched: Array<{ id: string; kind: ChangeKind; label: string; details?: string }>;
  /** Short text for the agent's final reply. */
  text: string;
}

const ROW_KEY: Partial<Record<Card['type'], 'fields' | 'elements' | 'keys'>> = {
  contract: 'fields',
  screen: 'elements',
  state: 'keys',
};

function rowDetails(card: Card): string | undefined {
  const key = ROW_KEY[card.type];
  if (!key) return undefined;
  const rows = (card as unknown as Record<string, Array<{ name: string; status?: string }>>)[key] ?? [];
  const by = (s: string) => rows.filter((r) => r.status === s).map((r) => r.name);
  const parts = (['new', 'changed', 'removed'] as const)
    .map((s) => (by(s).length ? `${s}: ${by(s).join(', ')}` : ''))
    .filter(Boolean);
  return parts.length ? parts.join('; ') : undefined;
}

/** What a change set did, per card and note: first `before` vs last `after`. */
export function summarizeChangeset(cs: ChangeSet, board: Board, boardTitle = board.title): ChangeSetSummary {
  const first = new Map<string, Op>();
  const last = new Map<string, Op>();
  for (const op of cs.ops) {
    if (op.target === 'link' || op.target === 'board') continue;
    const key = `${op.target}:${op.id}`;
    if (!first.has(key)) first.set(key, op);
    last.set(key, op);
  }
  const counts: Record<ChangeKind, number> = { new: 0, changed: 0, removed: 0 };
  const touched: ChangeSetSummary['touched'] = [];
  for (const [key, end] of last) {
    const start = first.get(key)!;
    const after = end.op === 'remove' ? undefined : (end.after as Item & Record<string, unknown>);
    let kind: ChangeKind;
    if (start.op === 'add') {
      if (!after) continue; // added and removed again within the change set
      kind = 'new';
    } else if (!after || after.status === 'removed') kind = 'removed';
    else kind = 'changed';
    counts[kind] += 1;
    const id = key.slice(key.indexOf(':') + 1);
    const card =
      board.cards.find((c) => c.id === id) ??
      ((after ?? ('before' in start ? start.before : undefined)) as Card | undefined);
    const isNote = key.startsWith('note:');
    const label = isNote
      ? `note "${String(((after ?? ('before' in start ? start.before : undefined)) as Record<string, unknown> | undefined)?.text ?? '').slice(0, 50)}"`
      : card && 'type' in card
        ? `${card.type} ${cardLabel(card).slice(0, 60)}`
        : id;
    const details = !isNote && card && 'type' in card && kind !== 'removed' ? rowDetails(card) : undefined;
    touched.push({ id, kind, label, ...(details ? { details } : {}) });
  }
  const sign: Record<ChangeKind, string> = { new: '+', changed: '~', removed: '-' };
  const lines = [
    `Change set "${cs.title}" on ${boardTitle}: ${counts.new} new, ${counts.changed} changed, ${counts.removed} removed.`,
    ...touched.map((t) => `${sign[t.kind]} ${t.id} ${t.label}${t.details ? ` (${t.details})` : ''}`),
    `Open LogicBoard → ${boardTitle} → Review mode`,
  ];
  return { id: cs.id, boardId: cs.boardId, title: cs.title, counts, touched, text: lines.join('\n') };
}
