import type { Board, Card, Note } from '../schema.js';

/**
 * Fixed card metrics. The server lays cards out with these sizes and the web renderer draws them
 * with the same numbers, so nothing needs to measure text. Long text is cut to fit.
 */
export const METRICS = {
  cardW: 260,
  headerH: 42,
  rowH: 28,
  pad: 12,
  lineH: 20,
  smallLineH: 18,
  screenW: 200,
  screenMinH: 434,
  /** Screen: notch + name before the first element row. */
  screenTopH: 64,
  /** Screen with a screenshot: the picture's box below the name (FR-10), then the element rows. */
  screenShotH: 300,
  stateTopH: 16,
  noteW: 200,
  noteMinH: 120,
  /** Roughly how many characters fit on one line, per text style. */
  charsPerLine: { title: 30, body: 34, mono: 30, note: 24 },
  maxLines: { ruleText: 3, condition: 3, description: 2, decision: 3, reason: 4, note: 8 },
  laneGap: 120,
  cardGap: 40,
  noteGap: 16,
} as const;

export type Lane = 0 | 1 | 2;
export const LANES: Array<{ lane: Lane; title: string; types: Card['type'][] }> = [
  { lane: 0, title: 'Contracts · State', types: ['contract', 'state'] },
  { lane: 1, title: 'Logic · Functions · Decisions', types: ['rule', 'function', 'decision'] },
  { lane: 2, title: 'Screens', types: ['screen'] },
];

export function laneOf(card: Card): Lane {
  return LANES.find((l) => l.types.includes(card.type))!.lane;
}

/** Number of wrapped lines a text needs, between 1 and max. */
export function lineCount(text: string | undefined, charsPerLine: number, max: number): number {
  if (!text) return 0;
  let lines = 1;
  let len = 0;
  for (const word of text.split(/\s+/)) {
    const w = word.length;
    if (len && len + 1 + w > charsPerLine) {
      lines += 1 + Math.floor(Math.max(0, w - 1) / charsPerLine);
      len = w % charsPerLine;
    } else {
      len += (len ? 1 : 0) + w;
    }
  }
  return Math.min(max, lines);
}

export interface RowBox {
  name: string;
  /** Top of the row, relative to the card's top. */
  y: number;
  h: number;
}

export interface CardGeometry {
  w: number;
  h: number;
  /** Fields, elements or keys, in order; empty for other cards. */
  rows: RowBox[];
}

function rowsFrom(names: string[], top: number): RowBox[] {
  return names.map((name, i) => ({ name, y: top + i * METRICS.rowH, h: METRICS.rowH }));
}

export function cardGeometry(card: Card): CardGeometry {
  const M = METRICS;
  const C = M.charsPerLine;
  switch (card.type) {
    case 'contract': {
      const descH = lineCount(card.description, C.body, M.maxLines.description) * M.smallLineH;
      const top = M.headerH + (descH ? descH + 6 : 0);
      const rows = rowsFrom(
        card.fields.map((f) => f.name),
        top,
      );
      return { w: M.cardW, h: top + Math.max(1, rows.length) * M.rowH + M.pad, rows };
    }
    case 'state': {
      const top = M.stateTopH + M.headerH;
      const rows = rowsFrom(
        card.keys.map((k) => k.name),
        top,
      );
      return { w: M.cardW, h: top + Math.max(1, rows.length) * M.rowH + M.pad, rows };
    }
    case 'screen': {
      const top = M.screenTopH + (card.screenshot ? M.screenShotH + M.pad : 0);
      const rows = rowsFrom(
        card.elements.map((e) => e.name),
        top,
      );
      const h = Math.max(M.screenMinH, top + rows.length * M.rowH + 2 * M.pad + 24);
      return { w: M.screenW, h, rows };
    }
    case 'rule': {
      const text = lineCount(card.text, C.title, M.maxLines.ruleText) * M.lineH;
      const cond = card.condition
        ? lineCount(card.condition, C.mono, M.maxLines.condition) * M.smallLineH + 16 + 8
        : 0;
      return { w: M.cardW, h: M.headerH + text + cond + M.pad, rows: [] };
    }
    case 'function': {
      const desc = lineCount(card.description, C.body, M.maxLines.description) * M.smallLineH;
      return { w: M.cardW, h: M.headerH + 22 + (desc ? desc + 4 : 0) + M.pad, rows: [] };
    }
    case 'decision': {
      const text = lineCount(card.text, C.title, M.maxLines.decision) * M.lineH;
      const reason = lineCount(card.reason, C.body, M.maxLines.reason) * M.smallLineH;
      return { w: M.cardW, h: M.pad + 24 + text + 6 + reason + 6 + M.smallLineH + M.pad, rows: [] };
    }
  }
}

export function noteGeometry(note: Note): { w: number; h: number } {
  const M = METRICS;
  const text = lineCount(note.text, M.charsPerLine.note, M.maxLines.note) * M.lineH;
  const answer = note.answer ? lineCount(note.answer, M.charsPerLine.note, 3) * M.smallLineH + 8 : 0;
  return { w: M.noteW, h: Math.max(M.noteMinH, M.pad + text + answer + 36) };
}

/** Sizes of everything on a board, keyed by card or note id. */
export function boardSizes(board: Board): Map<string, { w: number; h: number }> {
  const sizes = new Map<string, { w: number; h: number }>();
  for (const c of board.cards) {
    const g = cardGeometry(c);
    sizes.set(c.id, { w: g.w, h: g.h });
  }
  for (const n of board.notes) sizes.set(n.id, noteGeometry(n));
  return sizes;
}
