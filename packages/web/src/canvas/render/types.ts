import type { CodeStatus } from '@logicboard/core/browser';
import type { CardTokens } from '../../theme/tokens';

/** What the canvas knows about any generated element (DESIGN §1, decision 4). */
export interface LbTag {
  cardId: string;
  role: 'frame' | 'title' | 'row' | 'badge' | 'icon' | 'text' | 'link' | 'lane';
  sub?: string;
}

/**
 * An Excalidraw element skeleton (the input of convertToExcalidrawElements), kept loose here so
 * the renderer stays plain data and is easy to test.
 */
export interface SkeletonBase {
  id: string;
  type: 'rectangle' | 'ellipse' | 'diamond' | 'text' | 'arrow' | 'line';
  x: number;
  y: number;
  [key: string]: unknown;
}

export interface Skeleton extends SkeletonBase {
  customData: { lb: LbTag };
}

export interface RenderContext {
  tokens: CardTokens;
  /** Show NEW / CHANGED / REMOVED badges and tints. */
  badges: boolean;
  /** Review mode: unchanged items are dimmed and changed rows show "was → now". */
  review?: boolean;
  /** Function cards checked against the code: missing or moved symbols get a warning. */
  code?: CodeStatus | undefined;
}

export const isLb = (el: { customData?: Record<string, unknown> | undefined | null }): boolean =>
  !!el.customData && 'lb' in el.customData;
