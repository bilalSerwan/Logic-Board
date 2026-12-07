import {
  LANES,
  METRICS,
  cardGeometry,
  laneOf,
  noteGeometry,
  splitRef,
  type Board,
  type Card,
  type Layout,
} from '@logicboard/core/browser';
import type { CardTokens } from '../../theme/tokens';
import { renderCard, renderNote } from './cards';
import { FONT } from './text';
import type { RenderContext, Skeleton } from './types';

type Box = { x: number; y: number; w: number; h: number };

/** Where an arrow attaches: a row, or the card's frame. */
interface Anchor {
  elementId: string;
  box: Box;
  lane: number;
  accent: string;
}

function accentOf(t: CardTokens, card: Card | undefined): string {
  return card ? t.accent[card.type].stroke : t.accent.note.stroke;
}

/** Element ids and boxes for every card, note and row that an arrow can attach to. */
function anchors(board: Board, layout: Layout, t: CardTokens): Map<string, Anchor> {
  const out = new Map<string, Anchor>();
  for (const card of board.cards) {
    const pos = layout.positions[card.id];
    if (!pos) continue;
    const g = cardGeometry(card);
    const lane = laneOf(card);
    const accent = accentOf(t, card);
    out.set(card.id, {
      elementId: `lb:${card.id}:frame`,
      box: { x: pos.x, y: pos.y, w: g.w, h: g.h },
      lane,
      accent,
    });
    const inset = card.type === 'screen' ? 10 : 6;
    for (const r of g.rows) {
      out.set(`${card.id}.${r.name}`, {
        elementId: `lb:${card.id}:row:${r.name}`,
        box: { x: pos.x + inset, y: pos.y + r.y + 1, w: g.w - 2 * inset, h: r.h - 2 },
        lane,
        accent,
      });
    }
  }
  for (const note of board.notes) {
    const pos = layout.positions[note.id];
    if (!pos) continue;
    const g = noteGeometry(note);
    out.set(note.id, {
      elementId: `lb:${note.id}:frame`,
      box: { x: pos.x, y: pos.y, ...g },
      lane: 3,
      accent: t.accent.note.stroke,
    });
  }
  return out;
}

function arrow(
  id: string,
  from: Anchor,
  to: Anchor,
  style: Record<string, unknown>,
  label: string | undefined,
  tag: { cardId: string; sub: string },
): Skeleton {
  // Leave from the side facing the target, so arrows run between lanes instead of across cards.
  // Boxes stacked in the same column (a note under its card) join top to bottom instead.
  const a = from.box;
  const b = to.box;
  const stacked = a.x < b.x + b.w && b.x < a.x + a.w;
  let sx: number, sy: number, ex: number, ey: number;
  if (stacked) {
    const down = a.y + a.h / 2 <= b.y + b.h / 2;
    sx = a.x + a.w / 2;
    ex = Math.min(Math.max(sx, b.x + 16), b.x + b.w - 16);
    sy = down ? a.y + a.h : a.y;
    ey = down ? b.y : b.y + b.h;
  } else {
    const rightward = a.x + a.w / 2 <= b.x + b.w / 2;
    sx = rightward ? a.x + a.w : a.x;
    sy = a.y + a.h / 2;
    ex = rightward ? b.x : b.x + b.w;
    ey = b.y + b.h / 2;
  }
  return {
    id,
    type: 'arrow',
    x: sx,
    y: sy,
    width: Math.abs(ex - sx),
    height: Math.abs(ey - sy),
    points: [
      [0, 0],
      [ex - sx, ey - sy],
    ],
    roughness: 0,
    strokeWidth: 2,
    strokeStyle: 'solid',
    endArrowhead: 'arrow',
    start: { id: from.elementId },
    end: { id: to.elementId },
    ...(label
      ? { label: { text: label, fontSize: 12, fontFamily: FONT.ui, strokeColor: style.strokeColor } }
      : {}),
    ...style,
    customData: { lb: { cardId: tag.cardId, role: 'link', sub: tag.sub } },
  };
}

function renderLinks(board: Board, layout: Layout, ctx: RenderContext): Skeleton[] {
  const t = ctx.tokens;
  const at = anchors(board, layout, t);
  const find = (ref: string) => at.get(ref) ?? at.get(splitRef(ref).id);
  const out: Skeleton[] = [];
  for (const link of board.links) {
    const from = find(link.from);
    const to = find(link.to);
    if (!from || !to) continue;
    const removed = link.status === 'removed';
    const status = ctx.badges && link.status && link.status !== 'unchanged' ? link.status : undefined;
    out.push(
      arrow(
        `lb:link:${link.id}`,
        from,
        to,
        {
          strokeColor: removed && ctx.badges ? t.status.removed.solid : from.accent,
          strokeStyle: link.type === 'note-on' || removed ? 'dashed' : 'solid',
          opacity: removed ? 50 : ctx.review && !status ? 25 : 100,
        },
        status ? `${link.type} · ${status.toUpperCase()}` : link.type,
        { cardId: link.id, sub: link.id },
      ),
    );
  }
  // Notes point at the card they are about.
  for (const note of board.notes) {
    if (!note.on) continue;
    const from = at.get(note.id);
    const to = find(note.on);
    if (!from || !to) continue;
    out.push(
      arrow(
        `lb:noteon:${note.id}`,
        from,
        to,
        {
          strokeColor: t.accent.note.stroke,
          strokeStyle: 'dashed',
          strokeWidth: 1,
          opacity: ctx.review && !note.status ? 25 : note.resolved ? 50 : 100,
        },
        undefined,
        { cardId: note.id, sub: 'note-on' },
      ),
    );
  }
  return out;
}

/** Lane titles above the columns, and dashed dividers between them. Locked: part of the background. */
function renderLanes(board: Board, layout: Layout, t: CardTokens): Skeleton[] {
  const boxes = board.cards.flatMap((c) => {
    const p = layout.positions[c.id];
    return p ? [{ lane: laneOf(c), y: p.y, h: p.h ?? cardGeometry(c).h }] : [];
  });
  if (!boxes.length) return [];
  const top = Math.min(...boxes.map((b) => b.y)) - 64;
  const bottom = Math.max(...boxes.map((b) => b.y + b.h)) + 40;
  const step = METRICS.cardW + METRICS.laneGap;
  const out: Skeleton[] = [];
  const base = { roughness: 0, locked: true, opacity: 100 };
  for (const lane of LANES) {
    if (!boxes.some((b) => b.lane === lane.lane)) continue;
    out.push({
      ...base,
      id: `lb:lane:${lane.lane}:title`,
      type: 'text',
      x: lane.lane * step,
      y: top,
      text: lane.title.toUpperCase(),
      fontSize: 13,
      fontFamily: FONT.ui,
      strokeColor: t.textMuted,
      customData: { lb: { cardId: `lane${lane.lane}`, role: 'lane' } },
    });
  }
  for (const lane of [1, 2]) {
    const x = lane * step - METRICS.laneGap / 2;
    out.push({
      ...base,
      id: `lb:lane:${lane}:divider`,
      type: 'line',
      x,
      y: top - 8,
      width: 0,
      height: bottom - top + 8,
      points: [
        [0, 0],
        [0, bottom - top + 8],
      ],
      strokeColor: t.border,
      strokeWidth: 1,
      strokeStyle: 'dashed',
      customData: { lb: { cardId: `lane${lane}`, role: 'lane' } },
    });
  }
  return out;
}

/**
 * Every generated element for a board: lanes first (bottom), then cards and notes, then arrows on
 * top. Cards without a position yet (the server is laying them out) are skipped until it has.
 */
export function renderBoard(board: Board, layout: Layout, ctx: RenderContext): Skeleton[] {
  const cards = board.cards.flatMap((c) => {
    const p = layout.positions[c.id];
    return p ? renderCard(c, p, ctx) : [];
  });
  const notes = board.notes.flatMap((n) => {
    const p = layout.positions[n.id];
    return p ? renderNote(n, p, ctx) : [];
  });
  return [...renderLanes(board, layout, ctx.tokens), ...cards, ...notes, ...renderLinks(board, layout, ctx)];
}
