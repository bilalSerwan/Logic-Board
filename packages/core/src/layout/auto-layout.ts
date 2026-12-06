import ElkBundled from 'elkjs/lib/elk.bundled.js';
import type { ELK as ElkApi, ElkExtendedEdge, ElkNode, ElkPort } from 'elkjs/lib/elk-api.js';
import { splitRef } from '../refs.js';
import type { Board, Card, Layout, Position } from '../schema.js';
import { METRICS, boardSizes, cardGeometry, laneOf } from './metrics.js';

// elkjs is CommonJS: depending on the loader the constructor is the default export or its .default.
const ElkCtor = ((ElkBundled as unknown as { default?: unknown }).default ?? ElkBundled) as new () => ElkApi;
const elk = new ElkCtor();

export interface AutoLayoutOptions {
  /** Lay out pinned cards too (the shift-click "Re-layout everything"). */
  unpinAll?: boolean;
}

type Rect = { x: number; y: number; w: number; h: number };
const overlaps = (a: Rect, b: Rect, gap: number) =>
  a.x < b.x + b.w + gap && b.x < a.x + a.w + gap && a.y < b.y + b.h + gap && b.y < a.y + a.h + gap;

/**
 * Positions for every card and note: lanes left to right (contracts/state → logic → screens),
 * ELK orders cards within a lane to keep arrows short and straight, notes sit under the card
 * they are about, and pinned cards stay where the person put them.
 */
export async function autoLayout(
  board: Board,
  layout: Layout,
  opts: AutoLayoutOptions = {},
): Promise<Record<string, Position>> {
  const sizes = boardSizes(board);
  const pinned = new Map<string, Position>();
  if (!opts.unpinAll) {
    for (const [id, p] of Object.entries(layout.positions)) if (p.pinned && sizes.has(id)) pinned.set(id, p);
  }

  const order = await elkOrder(board);

  // Lane x: fixed columns, so the lanes read as columns even when a lane is empty.
  const laneX = [0, METRICS.cardW + METRICS.laneGap, 2 * (METRICS.cardW + METRICS.laneGap)];
  const notesX = laneX[2]! + METRICS.screenW + METRICS.laneGap;

  // Notes go right under the card they are about; the rest in a column after the lanes.
  const notesOn = new Map<string, string[]>();
  const looseNotes: string[] = [];
  for (const n of board.notes) {
    const target = n.on ? board.cards.find((c) => c.id === splitRef(n.on!).id) : undefined;
    if (target) notesOn.set(target.id, [...(notesOn.get(target.id) ?? []), n.id]);
    else looseNotes.push(n.id);
  }

  const out: Record<string, Position> = {};
  const placed: Rect[] = [...pinned.entries()].map(([, p]) => ({ x: p.x, y: p.y, w: p.w ?? 0, h: p.h ?? 0 }));
  for (const [id, p] of pinned) out[id] = { ...p, ...sizes.get(id)!, pinned: true };

  /** Put a rect at (x, y) or lower, below anything it would overlap. */
  const place = (id: string, x: number, y: number, gap: number): Rect => {
    const size = sizes.get(id)!;
    const rect = { x, y, ...size };
    for (let guard = 0; guard < 1000; guard++) {
      const hit = placed.find((p) => overlaps(rect, p, gap));
      if (!hit) break;
      rect.y = hit.y + hit.h + gap;
    }
    placed.push(rect);
    out[id] = { x: rect.x, y: rect.y, w: rect.w, h: rect.h, pinned: false };
    return rect;
  };

  for (const lane of [0, 1, 2] as const) {
    const cards = order.filter((c) => laneOf(c.card) === lane);
    let cursor = 0;
    for (const { card, y } of cards) {
      let bottom: number;
      const pin = pinned.get(card.id);
      if (pin) {
        bottom = pin.y + (pin.h ?? sizes.get(card.id)!.h);
      } else {
        const rect = place(card.id, laneX[lane]!, Math.max(y, cursor), METRICS.cardGap);
        bottom = rect.y + rect.h;
      }
      for (const noteId of notesOn.get(card.id) ?? []) {
        if (pinned.has(noteId)) continue;
        const target = out[card.id]!;
        const rect = place(
          noteId,
          target.x + 24,
          Math.max(bottom + METRICS.noteGap, cursor),
          METRICS.noteGap,
        );
        bottom = rect.y + rect.h;
      }
      if (!pin) cursor = bottom + METRICS.cardGap;
    }
  }
  let y = 0;
  for (const id of looseNotes) {
    if (pinned.has(id)) continue;
    const rect = place(id, notesX, y, METRICS.noteGap);
    y = rect.y + rect.h + METRICS.noteGap;
  }
  return out;
}

/** Ask ELK for each card's vertical position; the post-pass above turns them into a clean stack. */
async function elkOrder(board: Board): Promise<Array<{ card: Card; y: number }>> {
  if (!board.cards.length) return [];
  const portSide = (id: string, side: 'WEST' | 'EAST') => `${id}:${side === 'WEST' ? 'w' : 'e'}`;
  const children: ElkNode[] = board.cards.map((card) => {
    const g = cardGeometry(card);
    const ports: ElkPort[] = [];
    const add = (id: string, y: number) => {
      ports.push({
        id: portSide(id, 'WEST'),
        x: 0,
        y,
        width: 1,
        height: 1,
        layoutOptions: { 'elk.port.side': 'WEST' },
      });
      ports.push({
        id: portSide(id, 'EAST'),
        x: g.w - 1,
        y,
        width: 1,
        height: 1,
        layoutOptions: { 'elk.port.side': 'EAST' },
      });
    };
    add(card.id, METRICS.headerH / 2);
    for (const r of g.rows) add(`${card.id}.${r.name}`, r.y + r.h / 2);
    return {
      id: card.id,
      width: g.w,
      height: g.h,
      ports,
      layoutOptions: {
        'elk.portConstraints': 'FIXED_POS',
        'elk.partitioning.partition': String(laneOf(card)),
      },
    };
  });
  const lane = new Map(board.cards.map((c) => [c.id, laneOf(c)]));
  const portIds = new Set(children.flatMap((c) => c.ports!.map((p) => p.id)));
  const edges: ElkExtendedEdge[] = [];
  for (const l of board.links) {
    if (l.type === 'note-on') continue;
    const a = splitRef(l.from).id;
    const b = splitRef(l.to).id;
    if (!lane.has(a) || !lane.has(b)) continue;
    // Arrows leave towards the target's lane: right when it is further right, else left.
    const forward = lane.get(a)! <= lane.get(b)!;
    let source = portSide(l.from, forward ? 'EAST' : 'WEST');
    let target = portSide(l.to, forward ? 'WEST' : 'EAST');
    if (!portIds.has(source)) source = portSide(a, forward ? 'EAST' : 'WEST');
    if (!portIds.has(target)) target = portSide(b, forward ? 'WEST' : 'EAST');
    edges.push({ id: l.id, sources: [source], targets: [target] });
  }
  const graph = await elk.layout({
    id: 'root',
    layoutOptions: {
      'elk.algorithm': 'layered',
      'elk.direction': 'RIGHT',
      'elk.partitioning.activate': 'true',
      'elk.randomSeed': '1',
      'elk.spacing.nodeNode': String(METRICS.cardGap),
      'elk.layered.spacing.nodeNodeBetweenLayers': String(METRICS.laneGap),
    },
    children,
    edges,
  });
  const ys = new Map<string, number>((graph.children ?? []).map((n: ElkNode) => [n.id, n.y ?? 0]));
  const top = Math.min(...ys.values()); // ELK adds padding around the graph
  for (const [id, y] of ys) ys.set(id, y - top);
  return board.cards
    .map((card, i) => ({ card, y: ys.get(card.id) ?? 0, i }))
    .sort((a, b) => a.y - b.y || a.i - b.i)
    .map(({ card, y }) => ({ card, y }));
}
