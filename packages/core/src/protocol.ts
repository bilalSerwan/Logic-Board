import type { ChangeSetSummary } from './changeset/changeset.js';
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
  | { type: 'board:relayout'; boardId: string; unpinAll?: boolean }
  /** Review mode's Accept: the given items, or everything (which also marks change sets reviewed). */
  | { type: 'board:accept'; boardId: string; ids?: string[] }
  /** Review mode's Reject (FR-20): back to how these items were before the AI changed them. */
  | { type: 'board:reject'; boardId: string; ids?: string[] }
  /** The tab's answer to export:request: base64 for png, text for svg and excalidraw. */
  | { type: 'export:result'; requestId: string; ok: true; data: string; mimeType: string }
  | { type: 'export:result'; requestId: string; ok: false; error: string }
  /** Team mode: who I am, where my pointer is (scene coordinates) and what I selected. */
  | {
      type: 'presence:update';
      boardId: string;
      name: string;
      pointer?: { x: number; y: number } | null;
      selection?: string | null;
    };

/** Someone else looking at the same board. */
export interface Peer {
  /** Per connection, not per person. */
  id: string;
  name: string;
  /** Assigned by the server so peers are told apart. */
  color: string;
  pointer?: { x: number; y: number };
  /** Card or note id. */
  selection?: string;
}

/** Formats only a browser can draw (Excalidraw renders in the page). */
export type BrowserExportFormat = 'png' | 'svg' | 'excalidraw';

/** One change set for review mode (without its raw ops). */
export interface ChangeSetInfo {
  id: string;
  title: string;
  client?: string | undefined;
  person?: string | undefined;
  startedAt: string;
  endedAt?: string | undefined;
  reviewedAt?: string | undefined;
  open: boolean;
  summary: Pick<ChangeSetSummary, 'counts' | 'touched' | 'text'>;
}

export type ServerMessage =
  | {
      type: 'hello';
      version: string;
      root: string;
      workspace: boolean;
      editor: WorkspaceConfig['editor'];
      /** config.json `jiraBaseUrl`: turns the board's Jira key into a link. */
      jiraBaseUrl?: string;
    }
  | { type: 'boards:list'; boards: BoardListItem[] }
  | ({ type: 'board:snapshot'; boardId: string } & BoardSnapshot)
  | { type: 'layout:ack'; boardId: string; rev: number }
  | { type: 'board:applied'; boardId: string; requestId: string; rev: number; results: OpResult[] }
  | { type: 'error'; boardId?: string; requestId?: string; code: string; message: string }
  /** The board's change sets, newest first. Sent on subscribe and whenever they change. */
  | { type: 'changesets:list'; boardId: string; changesets: ChangeSetInfo[] }
  /** Draw this board in the page and answer with export:result (used by MCP and the CLI). */
  | { type: 'export:request'; requestId: string; boardId: string; format: BrowserExportFormat }
  /** The other people on this board (the receiver is left out). */
  | { type: 'presence:list'; boardId: string; peers: Peer[] }
  /** Where each Function card's symbol is in the code. Sent on subscribe and when code or cards change. */
  | { type: 'code:status'; boardId: string; symbols: CodeStatus };

// ---- code awareness -----------------------------------------------------------

/**
 * A Function card checked against the code: `ok` (declared at the card's line, or the card has no
 * line), `line` (declared, at another line), `moved` (no longer in its file, found in a nearby
 * file), `missing` (the file exists, the symbol is not declared there), `missing-file`.
 */
export type SymbolStatus =
  | { state: 'ok'; line: number }
  | { state: 'line'; line: number }
  | { state: 'moved'; file: string; line: number }
  | { state: 'missing' }
  | { state: 'missing-file' };

/** Function card id → status. Cards whose code was not checked are left out. */
export type CodeStatus = Record<string, SymbolStatus>;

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
