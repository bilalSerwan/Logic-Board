import { cardLabel } from './refs.js';
import type { Board, Card } from './schema.js';

/**
 * Search across boards (FR-25): plain substring match over card titles, rows, descriptions,
 * notes and the board's refs. In memory: boards are small and already loaded, so no index files.
 */
export interface SearchHit {
  boardId: string;
  boardTitle: string;
  /** Card or note id to open; absent when the board itself matched (title or refs). */
  itemId?: string;
  /** "contract", "screen", …, "note" or "board". */
  kind: string;
  /** What to show: the card label, or the board title. */
  label: string;
  /** The text that matched, shortened around the match. */
  match: string;
}

const SNIPPET = 80;

function snippet(text: string, at: number): string {
  if (text.length <= SNIPPET) return text;
  const start = Math.max(0, Math.min(at - 20, text.length - SNIPPET));
  const out = text.slice(start, start + SNIPPET);
  return `${start > 0 ? '…' : ''}${out}${start + SNIPPET < text.length ? '…' : ''}`.replace(/\s+/g, ' ');
}

function cardTexts(card: Card): string[] {
  const out = [cardLabel(card)];
  switch (card.type) {
    case 'contract':
      out.push(
        ...card.fields.map((f) => `${f.name}: ${f.type}${f.description ? ` — ${f.description}` : ''}`),
      );
      if (card.description) out.push(card.description);
      break;
    case 'screen':
      out.push(...card.elements.map((e) => (e.description ? `${e.name} — ${e.description}` : e.name)));
      break;
    case 'state':
      out.push(...card.keys.map((k) => (k.type ? `${k.name}: ${k.type}` : k.name)));
      break;
    case 'function':
      out.push(card.file, card.symbol);
      if (card.description) out.push(card.description);
      break;
    case 'rule':
      if (card.condition) out.push(card.condition);
      break;
    case 'decision':
      out.push(card.reason);
      if (card.by) out.push(card.by);
      break;
  }
  return out;
}

/** Every match, best first: labels before rows and notes, then in board order. At most `limit`. */
export function searchBoards(boards: { id: string; board: Board }[], query: string, limit = 50): SearchHit[] {
  const q = query.trim().toLowerCase();
  if (!q) return [];
  const first: SearchHit[] = [];
  const rest: SearchHit[] = [];
  const find = (text: string) => text.toLowerCase().indexOf(q);

  for (const { id, board } of boards) {
    const boardTitle = board.title;
    const refs = board.refs
      ? Object.values(board.refs).filter((v): v is string => typeof v === 'string')
      : [];
    for (const text of [board.title, ...refs]) {
      const at = find(text);
      if (at >= 0) {
        first.push({ boardId: id, boardTitle, kind: 'board', label: boardTitle, match: snippet(text, at) });
        break;
      }
    }
    for (const card of board.cards) {
      const texts = cardTexts(card);
      const index = texts.findIndex((t) => find(t) >= 0);
      if (index < 0) continue;
      const text = texts[index]!;
      (index === 0 ? first : rest).push({
        boardId: id,
        boardTitle,
        itemId: card.id,
        kind: card.type,
        label: texts[0]!,
        match: snippet(text, find(text)),
      });
    }
    for (const note of board.notes) {
      const text = [note.text, note.answer ?? ''].find((t) => find(t) >= 0);
      if (text === undefined) continue;
      rest.push({
        boardId: id,
        boardTitle,
        itemId: note.id,
        kind: 'note',
        label: note.text,
        match: snippet(text, find(text)),
      });
    }
  }
  return [...first, ...rest].slice(0, limit);
}
