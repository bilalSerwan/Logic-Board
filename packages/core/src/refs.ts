import { LogicBoardError } from './errors.js';
import type { Board, Card, Note } from './schema.js';

/** A resolved reference: a card or note id, plus an optional row (field, element or key). */
export interface ResolvedRef {
  id: string;
  sub?: string;
  /** Canonical form: "c1" or "c1.homeTitle". */
  ref: string;
}

const ID_RE = /^(c|s|r|f|st|d|n)\d+$/;

/** "c1.user.address.city" → { id: "c1", sub: "user.address.city" }. Splits on the first dot. */
export function splitRef(ref: string): { id: string; sub?: string } {
  const dot = ref.indexOf('.');
  if (dot === -1) return { id: ref };
  return { id: ref.slice(0, dot), sub: ref.slice(dot + 1) };
}

/** Human-readable name of a card, used in summaries and friendly refs. */
export function cardLabel(card: Card): string {
  switch (card.type) {
    case 'contract':
      return `${card.method} ${card.endpoint}`;
    case 'screen':
    case 'state':
      return card.name;
    case 'function':
      return `${card.name}()`;
    case 'rule':
    case 'decision':
      return card.text;
  }
}

/** Names of a card's rows: contract fields, screen elements or state keys. */
export function rowNames(card: Card): string[] {
  switch (card.type) {
    case 'contract':
      return card.fields.map((f) => f.name);
    case 'screen':
      return card.elements.map((e) => e.name);
    case 'state':
      return card.keys.map((k) => k.name);
    default:
      return [];
  }
}

/** Names someone might use for a card in a friendly ref, longest first. */
function friendlyNames(card: Card): string[] {
  switch (card.type) {
    case 'contract':
      return [`${card.method} ${card.endpoint}`, card.endpoint];
    case 'screen':
    case 'state':
      return [card.name];
    case 'function':
      return [card.name, `${card.name}()`, card.symbol];
    default:
      return [];
  }
}

function describeCard(card: Card): string {
  return `${card.id} (${card.type} "${cardLabel(card).slice(0, 40)}")`;
}

/**
 * Resolve "c1", "c1.homeTitle", "Home.subtitleLabel", "GET /home.homeSubtitle", "useHomeHeader" or
 * "n1" against a board. Throws an error with a hint when nothing matches.
 */
export function resolveRef(
  board: Board,
  input: string,
  opts: { allowSub?: boolean; allowNotes?: boolean } = {},
): ResolvedRef {
  const allowSub = opts.allowSub ?? true;
  const raw = input.trim();
  let target: Card | Note | undefined;
  let sub: string | undefined;

  const { id, sub: idSub } = splitRef(raw);
  if (ID_RE.test(id)) {
    target =
      board.cards.find((c) => c.id === id) ??
      (opts.allowNotes ? board.notes.find((n) => n.id === id) : undefined);
    if (!target) {
      throw new LogicBoardError('NOT_FOUND', `"${id}" not found on this board. ${listCards(board)}`);
    }
    sub = idSub;
  } else {
    // Friendly ref: longest card name that the input equals or starts with (followed by ".").
    let best: { card: Card; name: string } | undefined;
    for (const card of board.cards) {
      for (const name of friendlyNames(card)) {
        const matches = raw === name || raw.startsWith(`${name}.`);
        if (matches && (!best || name.length > best.name.length)) best = { card, name };
      }
    }
    if (!best) {
      throw new LogicBoardError('NOT_FOUND', `Nothing on this board is called "${raw}". ${listCards(board)}`);
    }
    target = best.card;
    sub = raw.length > best.name.length ? raw.slice(best.name.length + 1) : undefined;
  }

  if (sub !== undefined) {
    if (!allowSub)
      throw new LogicBoardError('INVALID', `"${raw}" points to a row; give the card only ("${target.id}").`);
    if (!('type' in target)) throw new LogicBoardError('INVALID', `Notes have no rows ("${raw}").`);
    const names = rowNames(target);
    if (!names.includes(sub)) {
      const label = cardLabel(target);
      const hint = names.length ? `${label} has: ${names.join(', ')}` : `${label} has no rows`;
      throw new LogicBoardError('NOT_FOUND', `"${raw}" not found; ${hint}.${closest(sub, names)}`);
    }
  }
  return sub === undefined
    ? { id: target.id, ref: target.id }
    : { id: target.id, sub, ref: `${target.id}.${sub}` };
}

function listCards(board: Board): string {
  if (!board.cards.length) return 'The board has no cards yet.';
  const shown = board.cards.slice(0, 12).map(describeCard).join(', ');
  return `Cards: ${shown}${board.cards.length > 12 ? ', …' : ''}.`;
}

function closest(word: string, options: string[]): string {
  const w = word.toLowerCase();
  const partial = options.filter((o) => o.toLowerCase().includes(w) || w.includes(o.toLowerCase()));
  if (partial.length === 1) return ` Did you mean "${partial[0]}"?`;
  let best: { name: string; d: number } | undefined;
  for (const name of options) {
    const d = distance(word.toLowerCase(), name.toLowerCase());
    if (!best || d < best.d) best = { name, d };
  }
  return best && best.d <= Math.max(2, Math.floor(word.length / 3)) ? ` Did you mean "${best.name}"?` : '';
}

function distance(a: string, b: string): number {
  const dp = Array.from({ length: b.length + 1 }, (_, j) => j);
  for (let i = 1; i <= a.length; i++) {
    let prev = dp[0]!;
    dp[0] = i;
    for (let j = 1; j <= b.length; j++) {
      const tmp = dp[j]!;
      dp[j] = Math.min(dp[j]! + 1, dp[j - 1]! + 1, prev + (a[i - 1] === b[j - 1] ? 0 : 1));
      prev = tmp;
    }
  }
  return dp[b.length]!;
}
