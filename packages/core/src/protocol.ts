import type { AssetFile, Board, BoardRefs, Layout } from './schema.js';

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
    };

export type ServerMessage =
  | { type: 'hello'; version: string; root: string; workspace: boolean }
  | { type: 'boards:list'; boards: BoardListItem[] }
  | ({ type: 'board:snapshot'; boardId: string } & BoardSnapshot)
  | { type: 'layout:ack'; boardId: string; rev: number }
  | { type: 'error'; boardId?: string; code: string; message: string };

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
