import type { BoardOpInput } from './ops/inputs.js';
import type { OpResult } from './ops/ops.js';
import type { AssetFile, Board, BoardRefs, Layout, WorkspaceConfig } from './schema.js';

/** Sidebar row. Mirrors BoardStore's BoardSummary, kept here so the browser build has no Node imports. */
export interface BoardListItem {
  id: string;
  title: string;
  archived: boolean;
  updatedAt: string;
  error?: string;
}

export interface BoardSnapshot {
  board: Board;
  layout: Layout;
  rev: number;
}

// ---- WebSocket messages (path: /ws) ------------------------------------------------

export type ClientMessage =
  | { type: 'subscribe'; boardId: string }
  | { type: 'unsubscribe'; boardId: string }
  | {
      type: 'layout:set-free';
      boardId: string;
      baseRev: number;
      elements: unknown[];
      files?: Record<string, AssetFile>;
    }
  /** Edits from the inspector, as the person (no NEW/CHANGED badges). Answered by board:applied. */
  | { type: 'board:apply'; boardId: string; requestId: string; ops: BoardOpInput[] }
  /** A card or note was dragged: save where it is, pinned (or unpin it). */
  | { type: 'layout:set-position'; boardId: string; itemId: string; x: number; y: number; pinned: boolean }
  /** The Re-layout button; unpinAll also moves pinned cards. */
  | { type: 'board:relayout'; boardId: string; unpinAll?: boolean };

export type ServerMessage =
  | { type: 'hello'; version: string; root: string; workspace: boolean; editor: WorkspaceConfig['editor'] }
  | { type: 'boards:list'; boards: BoardListItem[] }
  | ({ type: 'board:snapshot'; boardId: string } & BoardSnapshot)
  | { type: 'layout:ack'; boardId: string; rev: number }
  | { type: 'board:applied'; boardId: string; requestId: string; rev: number; results: OpResult[] }
  | { type: 'error'; boardId?: string; requestId?: string; code: string; message: string };

// ---- REST bodies --------------------------------------------------------------

export interface CreateBoardBody {
  title: string;
  refs?: BoardRefs;
}

export interface PatchBoardBody {
  title?: string;
  archived?: boolean;
  refs?: BoardRefs | null;
}

export interface ApiErrorBody {
  error: { code: string; message: string };
}
