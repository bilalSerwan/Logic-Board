import {
  cardLabel,
  splitRef,
  type Board,
  type BoardOpInput,
  type Card,
  type Link,
  type Note,
  type Status,
} from '@logicboard/core/browser';

/**
 * Inspector form ↔ board operations. Pure, so the mapping is unit-tested; the React panel only
 * renders drafts and sends what these functions return.
 */

/** One editable row (contract field, screen element or state key). `orig` is the name it had. */
export interface RowDraft {
  orig?: string | undefined;
  name: string;
  type?: string | undefined;
  nullable?: boolean | undefined;
  description?: string | undefined;
}

export type RowKey = 'fields' | 'elements' | 'keys';

export function rowKey(card: Card): RowKey | undefined {
  return card.type === 'contract'
    ? 'fields'
    : card.type === 'screen'
      ? 'elements'
      : card.type === 'state'
        ? 'keys'
        : undefined;
}

type AnyRow = {
  name: string;
  type?: string | undefined;
  nullable?: boolean;
  description?: string | undefined;
  status?: Status | undefined;
  was?: string | undefined;
};

export function rowsOf(card: Card): AnyRow[] {
  const key = rowKey(card);
  return key ? ((card as unknown as Record<RowKey, AnyRow[]>)[key] ?? []) : [];
}

export function toDrafts(card: Card): RowDraft[] {
  return rowsOf(card).map((r) => ({
    orig: r.name,
    name: r.name,
    ...(r.type !== undefined ? { type: r.type } : {}),
    ...(r.nullable !== undefined ? { nullable: r.nullable } : {}),
    ...(r.description !== undefined ? { description: r.description } : {}),
  }));
}

/**
 * The op that saves edited rows, or undefined when nothing changed. Renamed rows keep their status
 * and carry their links along (renames); rows left out are deleted.
 */
export function rowsOp(card: Card, drafts: RowDraft[]): BoardOpInput | undefined {
  const key = rowKey(card);
  if (!key) return undefined;
  const before = rowsOf(card);
  const byName = new Map(before.map((r) => [r.name, r]));
  const names = drafts.map((d) => d.name.trim());
  if (names.some((n) => !n)) throw new Error('Every row needs a name.');
  const dup = names.find((n, i) => names.indexOf(n) !== i);
  if (dup) throw new Error(`"${dup}" is listed twice.`);

  const rows = drafts.map((d) => {
    const prev = d.orig ? byName.get(d.orig) : undefined;
    const name = d.name.trim();
    const description = d.description?.trim();
    const row: Record<string, unknown> = { name };
    if (key === 'fields') {
      row.type = d.type?.trim() || 'unknown';
      row.nullable = d.nullable ?? false;
    } else if (key === 'keys' && d.type?.trim()) {
      row.type = d.type.trim();
    }
    if (description && key !== 'keys') row.description = description;
    if (prev?.status) row.status = prev.status;
    if (prev?.was !== undefined) row.was = prev.was;
    return row;
  });
  const renames = Object.fromEntries(
    drafts.filter((d) => d.orig && d.orig !== d.name.trim()).map((d) => [d.orig!, d.name.trim()]),
  );
  if (JSON.stringify(rows) === JSON.stringify(before)) return undefined;
  return { op: 'updateCard', cardId: card.id, patch: { [key]: rows }, renames };
}

/** Editable scalar properties per card type, in form order. */
export const SCALARS: Record<
  Card['type'],
  Array<{ key: string; label: string; multiline?: boolean; mono?: boolean; optional?: boolean }>
> = {
  contract: [
    { key: 'method', label: 'Method' },
    { key: 'endpoint', label: 'Endpoint', mono: true },
    { key: 'description', label: 'Description', multiline: true, optional: true },
  ],
  screen: [
    { key: 'name', label: 'Name' },
    { key: 'screenshot', label: 'Screenshot (assets/…)', mono: true, optional: true },
  ],
  rule: [
    { key: 'text', label: 'Rule', multiline: true },
    { key: 'condition', label: 'Condition', mono: true, multiline: true, optional: true },
  ],
  function: [
    { key: 'name', label: 'Name', mono: true },
    { key: 'file', label: 'File', mono: true },
    { key: 'symbol', label: 'Symbol', mono: true },
    { key: 'line', label: 'Line', optional: true },
    { key: 'description', label: 'Description', multiline: true, optional: true },
  ],
  state: [{ key: 'name', label: 'Name', mono: true }],
  decision: [
    { key: 'text', label: 'Decision', multiline: true },
    { key: 'reason', label: 'Reason', multiline: true },
    { key: 'by', label: 'By', optional: true },
  ],
};

export function scalarValue(card: Card, key: string): string {
  const v = (card as unknown as Record<string, unknown>)[key];
  return v === undefined || v === null ? '' : String(v);
}

/**
 * The op that saves one scalar property, or undefined when unchanged. Rules go through upsertRule
 * so their "decides" links stay in step; clearing an optional value removes it.
 */
export function scalarOp(card: Card, key: string, raw: string): BoardOpInput | undefined {
  const value = raw.trim();
  if (value === scalarValue(card, key)) return undefined;
  const spec = SCALARS[card.type].find((s) => s.key === key);
  if (!spec) throw new Error(`Unknown property "${key}".`);
  if (!value && !spec.optional) throw new Error(`${spec.label} cannot be empty.`);
  if (card.type === 'rule') {
    return {
      op: 'upsertRule',
      id: card.id,
      text: key === 'text' ? value : card.text,
      condition: key === 'condition' ? value : (card.condition ?? ''),
      affects: card.affects,
    };
  }
  let v: unknown = value || null;
  if (key === 'line' && value) {
    const n = Number(value);
    if (!Number.isInteger(n) || n < 1) throw new Error('Line must be a whole number from 1.');
    v = n;
  }
  if (key === 'method') v = value.toUpperCase();
  return { op: 'updateCard', cardId: card.id, patch: { [key]: v } };
}

export function ruleAffectsOp(card: Extract<Card, { type: 'rule' }>, affects: string[]): BoardOpInput {
  return {
    op: 'upsertRule',
    id: card.id,
    text: card.text,
    ...(card.condition ? { condition: card.condition } : {}),
    affects,
  };
}

// ---- links, notes, overview ---------------------------------------------------------------

/** "GET /home.homeTitle" for c1.homeTitle; falls back to the ref. */
export function refName(board: Board, ref: string): string {
  const { id, sub } = splitRef(ref);
  const card = board.cards.find((c) => c.id === id);
  if (card) {
    const label =
      card.type === 'rule' || card.type === 'decision' ? `${card.type} ${card.id}` : cardLabel(card);
    return sub ? `${label}.${sub}` : label;
  }
  const note = board.notes.find((n) => n.id === id);
  return note ? `note ${note.id}` : ref;
}

export type CardLink = Link & { direction: 'out' | 'in'; other: string };

export function linksOf(board: Board, id: string): CardLink[] {
  return board.links.flatMap((l): CardLink[] => {
    const from = splitRef(l.from).id;
    const to = splitRef(l.to).id;
    if (from === id) return [{ ...l, direction: 'out', other: refName(board, l.to) }];
    if (to === id) return [{ ...l, direction: 'in', other: refName(board, l.from) }];
    return [];
  });
}

export function notesOn(board: Board, id: string): Note[] {
  return board.notes.filter((n) => n.on && splitRef(n.on).id === id);
}

export function overview(board: Board) {
  const counts = Object.fromEntries(
    (['contract', 'screen', 'rule', 'function', 'state', 'decision'] as const).map((t) => [
      t,
      board.cards.filter((c) => c.type === t).length,
    ]),
  ) as Record<Card['type'], number>;
  const open = board.notes.filter((n) => !n.resolved && n.status !== 'removed');
  // Cards, links and notes, plus the rows inside cards: the same count as the Review mode button.
  const pending = (x: { status?: string | undefined }) => !!x.status && x.status !== 'unchanged';
  const unreviewed =
    [...board.cards, ...board.links, ...board.notes].filter(pending).length +
    board.cards.reduce((n, c) => n + rowsOf(c).filter(pending).length, 0);
  return {
    counts,
    links: board.links.length,
    openForMe: open.filter((n) => n.assignee === 'human'),
    openForAi: open.filter((n) => n.assignee === 'ai'),
    unreviewed,
  };
}

/** Screen elements a rule could affect, as refs ("s1.subtitleLabel"). */
export function screenElementRefs(board: Board): Array<{ ref: string; label: string }> {
  return board.cards.flatMap((c) =>
    c.type === 'screen'
      ? c.elements.map((e) => ({ ref: `${c.id}.${e.name}`, label: `${c.name}.${e.name}` }))
      : [],
  );
}

/** Link to open a file in the editor from config.json, e.g. vscode://file/<abs>:12. */
export function editorUrl(editor: 'vscode' | 'cursor', root: string, file: string, line?: number): string {
  const abs = file.startsWith('/') ? file : `${root.replace(/\/$/, '')}/${file}`;
  return `${editor}://file${abs.startsWith('/') ? '' : '/'}${abs}${line ? `:${line}` : ''}`;
}
