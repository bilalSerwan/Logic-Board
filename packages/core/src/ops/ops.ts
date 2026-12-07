import { LogicBoardError } from '../errors.js';
import { nextId } from '../ids.js';
import { cardLabel, resolveRef, rowNames, splitRef } from '../refs.js';
import {
  HttpMethod,
  type Author,
  type Board,
  type Card,
  type ContractCard,
  type Field,
  type Link,
  type LinkType,
  type Note,
  type ScreenCard,
  type ScreenElement,
  type StateCard,
  type StateKey,
  type Status,
} from '../schema.js';
import type { BoardOp, FieldInput, RowInput } from './inputs.js';
import { applyReject, type Restore } from './reject.js';

export interface OpContext {
  author: Author;
  now: Date;
}

export interface RowDiff {
  added: string[];
  changed: Array<{ name: string; was: Record<string, unknown> }>;
  removed: string[];
}

export interface OpResult {
  /** One line for people and agents, e.g. "Created contract c1 GET /home (2 new fields)". */
  message: string;
  cardId?: string;
  linkId?: string;
  noteId?: string;
  created?: boolean;
  diff?: RowDiff;
  links?: string[];
}

type Mutable<T> = { -readonly [K in keyof T]: T[K] };
type Row = { name: string; status?: Status | undefined; was?: string | undefined };

const ai = (ctx: OpContext) => ctx.author === 'ai';

/** Mark an item changed by the AI. Items that are still "new" (never reviewed) stay "new". */
function markChanged(item: { status?: Status | undefined }, ctx: OpContext): void {
  if (ai(ctx) && item.status !== 'new') item.status = 'changed';
}

function newStatus(ctx: OpContext): { status?: Status | undefined } {
  return ai(ctx) ? { status: 'new' } : {};
}

function setOptional<T extends object, K extends keyof T>(obj: T, key: K, value: T[K] | undefined): void {
  if (value === undefined) delete obj[key];
  else obj[key] = value;
}

const same = (a: unknown, b: unknown) => JSON.stringify(a) === JSON.stringify(b);
const withoutStatus = <T extends { status?: Status | undefined; was?: string | undefined }>(item: T) => {
  const { status: _status, was: _was, ...rest } = item;
  return rest;
};

/** A row in one short string, for the field diff: "string?" for fields, else type or description. */
export function rowText(row: {
  type?: string | undefined;
  nullable?: boolean;
  description?: string | undefined;
}): string {
  if (row.type !== undefined) return `${row.type}${row.nullable ? '?' : ''}`;
  return row.description ?? '';
}

// ---- input parsing -------------------------------------------------------------------

/** "homeSubtitle: string?" / { name, type, nullable } → Field. */
export function parseField(input: FieldInput): Omit<Field, 'status'> {
  if (typeof input !== 'string') {
    let type = input.type.trim();
    let nullable = input.nullable;
    const t = stripNullable(type);
    if (t.nullable) {
      type = t.type;
      nullable ??= true;
    }
    return {
      name: input.name.trim(),
      type,
      nullable: nullable ?? false,
      ...(input.description ? { description: input.description } : {}),
    };
  }
  const colon = input.indexOf(':');
  let name = (colon === -1 ? input : input.slice(0, colon)).trim();
  let type = colon === -1 ? 'unknown' : input.slice(colon + 1).trim() || 'unknown';
  let nullable = false;
  if (name.endsWith('?')) {
    name = name.slice(0, -1);
    nullable = true;
  }
  const t = stripNullable(type);
  if (t.nullable) {
    type = t.type;
    nullable = true;
  }
  if (!name) throw new LogicBoardError('INVALID', `Field "${input}" has no name. Use "name: type".`);
  return { name, type, nullable };
}

function stripNullable(type: string): { type: string; nullable: boolean } {
  if (type.endsWith('?')) return { type: type.slice(0, -1).trim(), nullable: true };
  const m = /^(.*?)\s*\|\s*(null|undefined)$/.exec(type) ?? /^(null|undefined)\s*\|\s*(.*)$/.exec(type);
  if (m) {
    const rest = m[1] === 'null' || m[1] === 'undefined' ? m[2] : m[1];
    return { type: (rest ?? '').trim(), nullable: true };
  }
  return { type, nullable: false };
}

function parseElement(input: RowInput): Omit<ScreenElement, 'status'> {
  if (typeof input === 'string') return { name: input.trim() };
  return { name: input.name.trim(), ...(input.description ? { description: input.description } : {}) };
}

function parseKey(input: RowInput): Omit<StateKey, 'status'> {
  if (typeof input !== 'string')
    return { name: input.name.trim(), ...(input.type ? { type: input.type } : {}) };
  const colon = input.indexOf(':');
  if (colon === -1) return { name: input.trim() };
  return { name: input.slice(0, colon).trim(), type: input.slice(colon + 1).trim() };
}

function rejectDuplicates(names: string[], what: string): void {
  const seen = new Set<string>();
  for (const n of names) {
    if (seen.has(n)) throw new LogicBoardError('INVALID', `${what} "${n}" is listed twice.`);
    seen.add(n);
  }
}

// ---- rows (fields, elements, keys) ------------------------------------------------------

/** Merge incoming rows into existing ones, setting statuses and computing a diff. */
function mergeRows<R extends Row>(
  existing: R[],
  incoming: Array<Omit<R, 'status'>>,
  mode: 'merge' | 'replace',
  ctx: OpContext,
): { rows: R[]; diff: RowDiff } {
  const diff: RowDiff = { added: [], changed: [], removed: [] };
  const rows = existing.map((r) => ({ ...r }));
  const listed = new Set<string>();
  for (const inc of incoming) {
    listed.add(inc.name);
    const i = rows.findIndex((r) => r.name === inc.name);
    if (i === -1) {
      rows.push({ ...inc, ...newStatus(ctx) } as R);
      diff.added.push(inc.name);
      continue;
    }
    const cur = rows[i]!;
    const next = { ...cur, ...inc } as R;
    if (cur.status === 'removed') {
      // Listed again after being removed: it is back.
      if (ai(ctx)) next.status = 'changed';
      else delete next.status;
      diff.changed.push({ name: inc.name, was: withoutStatus(cur) });
    } else if (!same(withoutStatus(cur), withoutStatus(next))) {
      markChanged(next, ctx);
      // Keep what the person last reviewed, for the field diff ("string → number").
      if (ai(ctx) && cur.status !== 'new' && cur.was === undefined) next.was = rowText(cur as never);
      if (!ai(ctx)) delete next.was;
      diff.changed.push({ name: inc.name, was: withoutStatus(cur) });
    }
    rows[i] = next;
  }
  if (mode === 'replace') {
    for (let i = rows.length - 1; i >= 0; i--) {
      const r = rows[i]!;
      if (listed.has(r.name) || r.status === 'removed') continue;
      diff.removed.push(r.name);
      if (ai(ctx) && r.status !== 'new') rows[i] = { ...r, status: 'removed' };
      else rows.splice(i, 1);
    }
  }
  return { rows, diff };
}

const diffIsEmpty = (d: RowDiff) => !d.added.length && !d.changed.length && !d.removed.length;

function describeDiff(d: RowDiff, noun: string): string {
  const parts = [
    d.added.length ? `${d.added.length} new` : '',
    d.changed.length ? `${d.changed.length} changed` : '',
    d.removed.length ? `${d.removed.length} removed` : '',
  ].filter(Boolean);
  return parts.length ? ` (${noun}: ${parts.join(', ')})` : '';
}

// ---- card helpers -------------------------------------------------------------------

function findCard(board: Board, ref: string): Card {
  const { id } = resolveRef(board, ref, { allowSub: false });
  const card = board.cards.find((c) => c.id === id);
  if (!card) throw new LogicBoardError('NOT_FOUND', `"${ref}" is not a card.`);
  return card;
}

/** A card the AI updates again after it was marked removed comes back as changed. */
function revive(card: { status?: Status | undefined }, ctx: OpContext): boolean {
  if (card.status !== 'removed') return false;
  if (ai(ctx)) card.status = 'changed';
  else delete card.status;
  return true;
}

function finishCardUpdate(card: Card, changed: boolean, ctx: OpContext): void {
  if (changed) markChanged(card, ctx);
}

// ---- links -------------------------------------------------------------------------

const LINK_RULES: Record<LinkType, { from: Card['type'][]; to: Card['type'][]; hint: string }> = {
  displays: {
    from: ['contract'],
    to: ['screen'],
    hint: 'contract field → screen element, e.g. "c1.homeTitle" → "s1.titleLabel"',
  },
  calls: { from: ['screen'], to: ['function'], hint: 'screen (or element) → function, e.g. "s1" → "f1"' },
  uses: {
    from: ['function'],
    to: ['contract', 'state'],
    hint: 'function → contract or state, e.g. "f1" → "c1"',
  },
  decides: { from: ['rule'], to: ['screen'], hint: 'rule → screen element, e.g. "r1" → "s1.subtitleLabel"' },
  'note-on': { from: [], to: [], hint: 'note → any card; prefer add_note with "on"' },
};

function cardOf(board: Board, ref: string): Card | undefined {
  return board.cards.find((c) => c.id === splitRef(ref).id);
}

function checkDirection(board: Board, from: string, to: string, type: LinkType): void {
  const rule = LINK_RULES[type];
  const a = cardOf(board, from);
  const b = cardOf(board, to);
  if (!a || !b) throw new LogicBoardError('INVALID', `A "${type}" link needs two cards (${rule.hint}).`);
  if (!rule.from.includes(a.type) || !rule.to.includes(b.type)) {
    throw new LogicBoardError(
      'INVALID',
      `A "${type}" link goes ${rule.hint}; got ${a.type} ${a.id} → ${b.type} ${b.id}.`,
    );
  }
}

function addLink(
  board: Board,
  from: string,
  to: string,
  type: LinkType,
  ctx: OpContext,
): { link: Link; created: boolean } {
  const existing = board.links.find((l) => l.from === from && l.to === to && l.type === type);
  if (existing) {
    revive(existing, ctx);
    return { link: existing, created: false };
  }
  const link: Link = { id: nextId(board.seq, 'l'), from, to, type, ...newStatus(ctx) };
  board.links.push(link);
  return { link, created: true };
}

function dropLink(board: Board, link: Link, ctx: OpContext): void {
  if (ai(ctx) && link.status !== 'new') link.status = 'removed';
  else board.links = board.links.filter((l) => l !== link);
}

/** Point links, rule targets and notes at a renamed row. */
function renameRowRefs(board: Board, cardId: string, from: string, to: string): void {
  const oldRef = `${cardId}.${from}`;
  const newRef = `${cardId}.${to}`;
  for (const l of board.links) {
    if (l.from === oldRef) l.from = newRef;
    if (l.to === oldRef) l.to = newRef;
  }
  for (const c of board.cards)
    if (c.type === 'rule') c.affects = c.affects.map((a) => (a === oldRef ? newRef : a));
  for (const n of board.notes) if (n.on === oldRef) n.on = newRef;
}

const touches = (ref: string, cardId: string) => ref === cardId || ref.startsWith(`${cardId}.`);

// ---- operations ---------------------------------------------------------------------

export function applyOp(board: Board, op: BoardOp, ctx: OpContext): OpResult {
  switch (op.op) {
    case 'upsertContract': {
      const method = HttpMethod.safeParse(op.method.trim().toUpperCase());
      if (!method.success) {
        throw new LogicBoardError(
          'INVALID',
          `method "${op.method}" is not one of ${HttpMethod.options.join(', ')}.`,
        );
      }
      const endpoint = op.endpoint.trim().startsWith('/') ? op.endpoint.trim() : `/${op.endpoint.trim()}`;
      const fields = op.fields.map(parseField);
      rejectDuplicates(
        fields.map((f) => f.name),
        'Field',
      );
      let card = board.cards.find(
        (c): c is ContractCard =>
          c.type === 'contract' && c.method === method.data && c.endpoint === endpoint,
      );
      if (!card) {
        card = {
          id: nextId(board.seq, 'c'),
          ...newStatus(ctx),
          type: 'contract',
          method: method.data,
          endpoint,
          fields: fields.map((f) => ({ ...f, ...newStatus(ctx) })),
          ...(op.description ? { description: op.description } : {}),
        };
        board.cards.push(card);
        const diff: RowDiff = { added: fields.map((f) => f.name), changed: [], removed: [] };
        return {
          message: `Created contract ${card.id} ${method.data} ${endpoint}${describeDiff(diff, 'fields')}`,
          cardId: card.id,
          created: true,
          diff,
        };
      }
      const revived = revive(card, ctx);
      const { rows, diff } = mergeRows<Field>(card.fields, fields, op.mode, ctx);
      card.fields = rows;
      let changed = !diffIsEmpty(diff) || revived;
      if (op.description !== undefined && op.description !== card.description) {
        card.description = op.description;
        changed = true;
      }
      finishCardUpdate(card, changed, ctx);
      return {
        message: changed
          ? `Updated contract ${card.id} ${card.method} ${card.endpoint}${describeDiff(diff, 'fields')}`
          : `Contract ${card.id} ${card.method} ${card.endpoint} already up to date`,
        cardId: card.id,
        created: false,
        diff,
      };
    }

    case 'upsertScreen': {
      const elements = op.elements.map(parseElement);
      rejectDuplicates(
        elements.map((e) => e.name),
        'Element',
      );
      const name = op.name.trim();
      let card = board.cards.find((c): c is ScreenCard => c.type === 'screen' && c.name === name);
      if (!card) {
        card = {
          id: nextId(board.seq, 's'),
          ...newStatus(ctx),
          type: 'screen',
          name,
          elements: elements.map((e) => ({ ...e, ...newStatus(ctx) })),
          ...(op.screenshot ? { screenshot: op.screenshot } : {}),
        };
        board.cards.push(card);
        const diff: RowDiff = { added: elements.map((e) => e.name), changed: [], removed: [] };
        return {
          message: `Created screen ${card.id} ${name}${describeDiff(diff, 'elements')}`,
          cardId: card.id,
          created: true,
          diff,
        };
      }
      const revived = revive(card, ctx);
      const { rows, diff } = mergeRows<ScreenElement>(card.elements, elements, op.mode, ctx);
      card.elements = rows;
      let changed = !diffIsEmpty(diff) || revived;
      if (op.screenshot !== undefined && op.screenshot !== card.screenshot) {
        card.screenshot = op.screenshot;
        changed = true;
      }
      finishCardUpdate(card, changed, ctx);
      return {
        message: changed
          ? `Updated screen ${card.id} ${name}${describeDiff(diff, 'elements')}`
          : `Screen ${card.id} ${name} already up to date`,
        cardId: card.id,
        created: false,
        diff,
      };
    }

    case 'upsertRule': {
      const text = op.text.trim();
      let card = op.id
        ? board.cards.find((c) => c.id === op.id)
        : board.cards.find((c) => c.type === 'rule' && c.text === text);
      if (op.id && !card) throw new LogicBoardError('NOT_FOUND', `Rule "${op.id}" not found.`);
      if (card && card.type !== 'rule')
        throw new LogicBoardError('INVALID', `"${op.id}" is a ${card.type} card, not a rule.`);
      const affects = op.affects.map((a) => resolveRef(board, a).ref);
      for (const a of affects) {
        const target = cardOf(board, a);
        if (target?.type !== 'screen') {
          throw new LogicBoardError(
            'INVALID',
            `Rules affect screen elements; "${a}" is a ${target?.type ?? 'unknown'} card.`,
          );
        }
      }
      let created = false;
      let changed = false;
      if (!card) {
        card = {
          id: nextId(board.seq, 'r'),
          ...newStatus(ctx),
          type: 'rule',
          text,
          ...(op.condition ? { condition: op.condition } : {}),
          affects,
        };
        board.cards.push(card);
        created = true;
      } else if (card.type === 'rule') {
        changed = revive(card, ctx);
        const before = { text: card.text, condition: card.condition, affects: card.affects };
        card.text = text;
        if (op.condition !== undefined) setOptional(card, 'condition', op.condition || undefined);
        card.affects = affects;
        changed ||= !same(before, { text: card.text, condition: card.condition, affects: card.affects });
        finishCardUpdate(card, changed, ctx);
      }
      const rule = card;
      // Keep "decides" links in step with affects.
      const links: string[] = [];
      for (const a of affects) {
        const { link, created: made } = addLink(board, rule.id, a, 'decides', ctx);
        links.push(link.id);
        if (made && !created) markChanged(rule, ctx);
      }
      for (const l of [...board.links]) {
        if (l.type === 'decides' && l.from === rule.id && !affects.includes(l.to) && l.status !== 'removed')
          dropLink(board, l, ctx);
      }
      return {
        message: created
          ? `Created rule ${rule.id}${links.length ? ` deciding ${affects.join(', ')}` : ''}`
          : changed
            ? `Updated rule ${rule.id}`
            : `Rule ${rule.id} already up to date`,
        cardId: rule.id,
        created,
        links,
      };
    }

    case 'upsertFunction': {
      const symbol = (op.symbol ?? op.name).trim();
      const file = op.file.trim().replace(/^\.\//, '');
      let card = board.cards.find((c) => c.type === 'function' && c.file === file && c.symbol === symbol);
      if (!card) {
        card = {
          id: nextId(board.seq, 'f'),
          ...newStatus(ctx),
          type: 'function',
          name: op.name.trim(),
          file,
          symbol,
          ...(op.line ? { line: op.line } : {}),
          ...(op.description ? { description: op.description } : {}),
        };
        board.cards.push(card);
        return {
          message: `Created function ${card.id} ${card.name}() in ${file}`,
          cardId: card.id,
          created: true,
        };
      }
      if (card.type !== 'function') throw new LogicBoardError('INVALID', 'unreachable');
      let changed = revive(card, ctx);
      const before = { name: card.name, line: card.line, description: card.description };
      card.name = op.name.trim();
      if (op.line !== undefined) card.line = op.line;
      if (op.description !== undefined) card.description = op.description;
      changed ||= !same(before, { name: card.name, line: card.line, description: card.description });
      finishCardUpdate(card, changed, ctx);
      return {
        message: changed
          ? `Updated function ${card.id} ${card.name}()`
          : `Function ${card.id} already up to date`,
        cardId: card.id,
        created: false,
      };
    }

    case 'upsertState': {
      const keys = op.keys.map(parseKey);
      rejectDuplicates(
        keys.map((k) => k.name),
        'Key',
      );
      const name = op.name.trim();
      let card = board.cards.find((c): c is StateCard => c.type === 'state' && c.name === name);
      if (!card) {
        card = {
          id: nextId(board.seq, 'st'),
          ...newStatus(ctx),
          type: 'state',
          name,
          keys: keys.map((k) => ({ ...k, ...newStatus(ctx) })),
        };
        board.cards.push(card);
        const diff: RowDiff = { added: keys.map((k) => k.name), changed: [], removed: [] };
        return {
          message: `Created state ${card.id} ${name}${describeDiff(diff, 'keys')}`,
          cardId: card.id,
          created: true,
          diff,
        };
      }
      const revived = revive(card, ctx);
      const { rows, diff } = mergeRows<StateKey>(card.keys, keys, op.mode, ctx);
      card.keys = rows;
      const changed = !diffIsEmpty(diff) || revived;
      finishCardUpdate(card, changed, ctx);
      return {
        message: changed
          ? `Updated state ${card.id} ${name}${describeDiff(diff, 'keys')}`
          : `State ${card.id} already up to date`,
        cardId: card.id,
        created: false,
        diff,
      };
    }

    case 'addDecision': {
      const card: Card = {
        id: nextId(board.seq, 'd'),
        ...newStatus(ctx),
        type: 'decision',
        text: op.text.trim(),
        reason: op.reason.trim(),
        date: ctx.now.toISOString().slice(0, 10),
        ...(op.by ? { by: op.by } : { by: ctx.author }),
      };
      board.cards.push(card);
      return { message: `Recorded decision ${card.id}`, cardId: card.id, created: true };
    }

    case 'addNote': {
      const on = op.on ? resolveRef(board, op.on, { allowNotes: true }).ref : undefined;
      const note: Note = {
        id: nextId(board.seq, 'n'),
        text: op.text.trim(),
        ...(on ? { on } : {}),
        assignee: op.assignee,
        resolved: false,
        ...newStatus(ctx),
      };
      board.notes.push(note);
      return {
        message: `Added note ${note.id} for ${op.assignee === 'ai' ? 'AI' : 'the human'}${on ? ` on ${on}` : ''}`,
        noteId: note.id,
        created: true,
      };
    }

    case 'answerNote': {
      const note = findNote(board, op.noteId);
      note.answer = op.answer;
      note.resolved = op.resolve;
      markChanged(note, ctx);
      return { message: `Answered note ${note.id}${op.resolve ? ' and resolved it' : ''}`, noteId: note.id };
    }

    case 'updateNote': {
      const note = findNote(board, op.noteId);
      if (op.text !== undefined) note.text = op.text;
      if (op.assignee !== undefined) note.assignee = op.assignee;
      if (op.resolved !== undefined) note.resolved = op.resolved;
      if (op.on !== undefined)
        setOptional(
          note,
          'on',
          op.on === null ? undefined : resolveRef(board, op.on, { allowNotes: true }).ref,
        );
      markChanged(note, ctx);
      return { message: `Updated note ${note.id}`, noteId: note.id };
    }

    case 'removeNote': {
      const note = findNote(board, op.noteId);
      if (ai(ctx) && note.status !== 'new') note.status = 'removed';
      else board.notes = board.notes.filter((n) => n !== note);
      return { message: `Removed note ${note.id}`, noteId: note.id };
    }

    case 'link': {
      if (op.type === 'note-on') {
        const note = findNote(board, op.from);
        const to = resolveRef(board, op.to, { allowNotes: true }).ref;
        note.on = to;
        markChanged(note, ctx);
        return { message: `Attached note ${note.id} to ${to}`, noteId: note.id };
      }
      const from = resolveRef(board, op.from).ref;
      const to = resolveRef(board, op.to).ref;
      checkDirection(board, from, to, op.type);
      const { link, created } = addLink(board, from, to, op.type, ctx);
      if (op.type === 'decides') {
        const rule = cardOf(board, from);
        if (rule?.type === 'rule' && !rule.affects.includes(to)) rule.affects = [...rule.affects, to];
      }
      return {
        message: created
          ? `Linked ${from} → ${to} (${op.type}) as ${link.id}`
          : `Link ${link.id} already exists`,
        linkId: link.id,
        created,
      };
    }

    case 'unlink': {
      const link = board.links.find((l) => l.id === op.linkId);
      if (!link) {
        const ids = board.links.map((l) => `${l.id} (${l.from}→${l.to})`).join(', ') || 'none';
        throw new LogicBoardError('NOT_FOUND', `Link "${op.linkId}" not found. Links: ${ids}.`);
      }
      dropLink(board, link, ctx);
      if (link.type === 'decides') {
        const rule = cardOf(board, link.from);
        if (rule?.type === 'rule') rule.affects = rule.affects.filter((a) => a !== link.to);
      }
      return { message: `Removed link ${link.id}`, linkId: link.id };
    }

    case 'removeCard': {
      const card = findCard(board, op.cardId);
      const deleteOutright = !ai(ctx) || card.status === 'new';
      if (deleteOutright) {
        board.cards = board.cards.filter((c) => c !== card);
        board.links = board.links.filter((l) => !touches(l.from, card.id) && !touches(l.to, card.id));
        for (const n of board.notes) if (n.on && touches(n.on, card.id)) delete n.on;
        for (const c of board.cards)
          if (c.type === 'rule') c.affects = c.affects.filter((a) => !touches(a, card.id));
      } else {
        card.status = 'removed';
        for (const l of board.links)
          if (touches(l.from, card.id) || touches(l.to, card.id)) dropLink(board, l, ctx);
      }
      return {
        message: `Removed ${card.type} ${card.id} ${cardLabel(card).slice(0, 60)}${op.reason ? ` (${op.reason})` : ''}`,
        cardId: card.id,
      };
    }

    case 'acceptChanges':
      return acceptChanges(board, op.ids);

    case 'rejectChanges':
      return applyReject(board, op.restore as Restore[]);

    case 'updateCard': {
      const card = findCard(board, op.cardId);
      const patch = { ...op.patch };
      if ('id' in patch || 'type' in patch)
        throw new LogicBoardError('INVALID', "A card's id and type cannot change.");
      for (const [from, to] of Object.entries(op.renames)) renameRowRefs(board, card.id, from, to);
      const before = JSON.stringify(card);
      Object.assign(card as Mutable<Card>, patch);
      for (const [k, v] of Object.entries(patch))
        if (v === undefined || v === null) delete (card as Record<string, unknown>)[k];
      if (JSON.stringify(card) !== before) markChanged(card, ctx);
      return { message: `Updated ${card.type} ${card.id}`, cardId: card.id };
    }
  }
}

function findNote(board: Board, id: string): Note {
  const note = board.notes.find((n) => n.id === id.trim());
  if (!note) {
    const ids = board.notes.map((n) => n.id).join(', ') || 'none';
    throw new LogicBoardError('NOT_FOUND', `Note "${id}" not found. Notes: ${ids}.`);
  }
  return note;
}

// ---- whole-board checks ------------------------------------------------------------------

/** Rules Zod cannot express: unique natural keys, and every ref pointing at something that exists. */
export function validateBoard(board: Board): string[] {
  const errors: string[] = [];
  const keys = new Map<string, string>();
  for (const c of board.cards) {
    const key =
      c.type === 'contract'
        ? `contract ${c.method} ${c.endpoint}`
        : c.type === 'screen'
          ? `screen "${c.name}"`
          : c.type === 'function'
            ? `function ${c.file}#${c.symbol}`
            : c.type === 'state'
              ? `state "${c.name}"`
              : undefined;
    if (key) {
      const prev = keys.get(key);
      if (prev) errors.push(`cards ${prev} and ${c.id} are both ${key}; names must be unique.`);
      else keys.set(key, c.id);
    }
    const rows = rowNames(c);
    const dup = rows.find((n, i) => rows.indexOf(n) !== i);
    if (dup) errors.push(`${c.id} has two rows named "${dup}".`);
  }
  const ids = new Set(board.cards.map((c) => c.id));
  for (const n of board.notes) if (ids.has(n.id)) errors.push(`id ${n.id} is used twice.`);
  const exists = (ref: string, allowNote = false) => {
    const { id, sub } = splitRef(ref);
    if (allowNote && board.notes.some((n) => n.id === id)) return sub === undefined;
    const card = board.cards.find((c) => c.id === id);
    return !!card && (sub === undefined || rowNames(card).includes(sub));
  };
  for (const l of board.links) {
    if (!exists(l.from)) errors.push(`link ${l.id} starts at "${l.from}", which does not exist.`);
    if (!exists(l.to)) errors.push(`link ${l.id} points to "${l.to}", which does not exist.`);
  }
  for (const c of board.cards) {
    if (c.type === 'rule')
      for (const a of c.affects)
        if (!exists(a)) errors.push(`rule ${c.id} affects "${a}", which does not exist.`);
  }
  for (const n of board.notes)
    if (n.on && !exists(n.on, true)) errors.push(`note ${n.id} is on "${n.on}", which does not exist.`);
  return errors;
}

const ROW_KEYS = ['fields', 'elements', 'keys'] as const;

/**
 * Review mode's Accept: the given cards, notes and links (or everything) become plain, reviewed
 * items. Removed ones are deleted for good, with their links; changed rows forget their `was`.
 */
function acceptChanges(board: Board, ids: string[] | undefined): OpResult {
  const wanted = ids ? new Set(ids.map((i) => i.trim())) : undefined;
  for (const id of wanted ?? []) {
    const known =
      board.cards.some((c) => c.id === id) ||
      board.notes.some((n) => n.id === id) ||
      board.links.some((l) => l.id === id);
    if (!known) throw new LogicBoardError('NOT_FOUND', `Nothing on this board has the id "${id}".`);
  }
  const pick = (id: string) => !wanted || wanted.has(id);
  let count = 0;
  const removedCards = new Set<string>();
  const removedRows = new Set<string>();
  for (const card of board.cards) {
    if (!pick(card.id)) continue;
    if (card.status === 'removed') {
      removedCards.add(card.id);
      count++;
      continue;
    }
    if (card.status) count++;
    delete (card as { status?: Status }).status;
    for (const key of ROW_KEYS) {
      const rows = (card as unknown as Record<string, Row[] | undefined>)[key];
      if (!rows) continue;
      for (const r of rows) if (r.status === 'removed') removedRows.add(`${card.id}.${r.name}`);
      const kept = rows.filter((r) => r.status !== 'removed');
      for (const r of kept) {
        delete r.status;
        delete r.was;
      }
      (card as unknown as Record<string, Row[]>)[key] = kept;
    }
  }
  const gone = (ref: string) => removedRows.has(ref) || [...removedCards].some((id) => touches(ref, id));
  if (removedCards.size || removedRows.size) {
    board.cards = board.cards.filter((c) => !removedCards.has(c.id));
    board.links = board.links.filter((l) => !gone(l.from) && !gone(l.to));
    for (const n of board.notes) if (n.on && gone(n.on)) delete n.on;
    for (const c of board.cards) if (c.type === 'rule') c.affects = c.affects.filter((a) => !gone(a));
  }
  const settle = <T extends { id: string; status?: Status | undefined }>(items: T[]): T[] =>
    items.filter((x) => {
      if (!pick(x.id) || !x.status) return true;
      count++;
      if (x.status === 'removed') return false;
      delete x.status;
      return true;
    });
  board.links = settle(board.links);
  board.notes = settle(board.notes);
  return { message: count ? `Accepted ${count} change${count === 1 ? '' : 's'}` : 'Nothing to accept' };
}
