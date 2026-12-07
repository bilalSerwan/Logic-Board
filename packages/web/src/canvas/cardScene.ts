import { convertToExcalidrawElements } from '@excalidraw/excalidraw';
import type { ExcalidrawElement } from '@excalidraw/excalidraw/element/types';
import type { Board, CodeStatus, Layout } from '@logicboard/core/browser';
import { cardTokens } from '../theme/tokens';
import { renderBoard } from './render/scene';
import { isLb, type LbTag, type Screenshot } from './render/types';

export { isLb };

type Mutable = { -readonly [K in keyof ExcalidrawElement]: ExcalidrawElement[K] } & {
  containerId?: string | null;
};

/**
 * Card, note, link and lane elements for a board. Excalidraw measures the text and binds the arrows;
 * arrow labels it creates get a stable id and the lb tag, so they are never saved as free drawings.
 */
export function buildCardElements(
  board: Board,
  layout: Layout,
  theme: 'light' | 'dark',
  opts: {
    badges?: boolean;
    review?: boolean;
    code?: CodeStatus | undefined;
    screenshots?: Record<string, Screenshot> | undefined;
  } = {},
): ExcalidrawElement[] {
  const skeletons = renderBoard(board, layout, {
    tokens: cardTokens(theme),
    badges: opts.badges ?? true,
    review: opts.review ?? false,
    code: opts.code,
    screenshots: opts.screenshots,
  });
  const elements = convertToExcalidrawElements(skeletons as never, {
    regenerateIds: false,
  }) as unknown as Mutable[];
  const byId = new Map(elements.map((el) => [el.id, el]));
  const renamed = new Map<string, string>();
  for (const el of elements) {
    if (isLb(el) || !el.containerId) continue;
    const container = byId.get(el.containerId);
    if (!container || !isLb(container)) continue;
    const id = `${container.id}:label`;
    renamed.set(el.id, id);
    el.id = id;
    el.customData = { lb: { ...(container.customData!.lb as LbTag), role: 'text' } };
  }
  measureText(elements);
  if (renamed.size) {
    for (const el of elements) {
      if (el.boundElements?.some((b) => renamed.has(b.id))) {
        el.boundElements = el.boundElements.map((b) => ({ ...b, id: renamed.get(b.id) ?? b.id }));
      }
    }
  }
  return elements as unknown as ExcalidrawElement[];
}

export function countCards(board: Board, layout: Layout): number {
  return board.cards.filter((c) => layout.positions[c.id]).length;
}

const FAMILY: Record<number, string> = { 6: 'Nunito', 8: '"Comic Shanns"' };
let measureCtx: CanvasRenderingContext2D | null | undefined;

/**
 * Set text sizes from the real fonts. Excalidraw caches text metrics from its first measurement,
 * which can happen before its fonts load, and too-narrow text is clipped on the canvas.
 */
function measureText(elements: Mutable[]): void {
  measureCtx ??= typeof document === 'undefined' ? null : document.createElement('canvas').getContext('2d');
  if (!measureCtx) return;
  for (const el of elements) {
    if (el.type !== 'text') continue;
    const t = el as unknown as {
      text: string;
      fontSize: number;
      fontFamily: number;
      lineHeight: number;
      width: number;
      height: number;
      x: number;
      y: number;
    };
    const family = FAMILY[t.fontFamily];
    if (!family) continue;
    measureCtx.font = `${t.fontSize}px ${family}`;
    const lines = t.text.split('\n');
    const width = Math.ceil(Math.max(...lines.map((l) => measureCtx!.measureText(l).width)));
    if (el.containerId) t.x += (t.width - width) / 2; // labels stay centred on their arrow
    t.width = width;
    t.height = lines.length * t.fontSize * t.lineHeight;
  }
}
