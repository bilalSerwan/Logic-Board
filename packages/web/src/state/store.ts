import type {
  BoardListItem,
  BoardOpInput,
  BoardSnapshot,
  ChangeSetInfo,
  CodeStatus,
  Peer,
  OpResult,
  ServerMessage,
  WorkspaceConfig,
} from '@logicboard/core/browser';
import { create } from 'zustand';
import { api } from './api';
import { Connection, defaultWsUrl } from './ws';

export type ThemePref = 'light' | 'dark' | 'system';

export interface AppState {
  connected: boolean;
  /** Server root folder and whether `.logicboard/` exists. Undefined until the first hello. */
  workspace: { root: string; exists: boolean; version: string; jiraBaseUrl?: string } | undefined;
  boards: BoardListItem[];
  currentId: string | undefined;
  /** Latest snapshot of the current board. */
  current: (BoardSnapshot & { boardId: string }) | undefined;
  /** Problem with the current board's files on disk (shown as a banner). */
  boardError: string | undefined;
  toast: string | undefined;
  theme: ThemePref;
  sidebarOpen: boolean;
  /** The sidebar shows its new-board input. */
  creatingBoard: boolean;
  /** Editor for "Open in editor" links, from config.json. */
  editor: WorkspaceConfig['editor'];
  /** Selected card or note id on the current board. */
  selection: string | undefined;
  inspectorOpen: boolean;
  /** Bumped to ask the inspector for its note composer (the N key). */
  composeNote: number;
  /** Change sets of the current board, newest first. */
  changesets: ChangeSetInfo[];
  reviewMode: boolean;
  /** Bumped to ask the canvas to scroll the selection into view. */
  focusRequest: number;
  /** A card to focus once its board has opened (search results on another board). */
  pendingFocus: string | undefined;
  /** The current board's Function cards checked against the code. */
  code: CodeStatus;
  /** Other people on the current board (team mode, or your other tabs). */
  peers: Peer[];
  /** Your name for the others, kept in this browser. */
  myName: string;
}

const NAME_KEY = 'logicboard:name';
const storedName = typeof localStorage !== 'undefined' ? localStorage.getItem(NAME_KEY) : null;

export const connection = new Connection(defaultWsUrl());

const THEME_KEY = 'logicboard:theme';
const storedTheme = (typeof localStorage !== 'undefined' &&
  localStorage.getItem(THEME_KEY)) as ThemePref | null;

export const useApp = create<AppState>(() => ({
  connected: false,
  workspace: undefined,
  boards: [],
  currentId: boardIdFromHash(),
  current: undefined,
  boardError: undefined,
  toast: undefined,
  theme: storedTheme ?? 'system',
  sidebarOpen: true,
  creatingBoard: false,
  editor: 'vscode',
  selection: undefined,
  inspectorOpen: true,
  composeNote: 0,
  changesets: [],
  reviewMode: false,
  focusRequest: 0,
  pendingFocus: undefined,
  code: {},
  peers: [],
  myName: storedName || `Guest ${Math.floor(100 + Math.random() * 900)}`,
}));

/** Listeners that need every server message for the current board (the canvas). */
const boardListeners = new Set<(msg: ServerMessage) => void>();
export function onBoardMessage(listener: (msg: ServerMessage) => void): () => void {
  boardListeners.add(listener);
  return () => boardListeners.delete(listener);
}

function boardIdFromHash(): string | undefined {
  if (typeof location === 'undefined') return undefined;
  const m = /^#\/b\/([^/]+)$/.exec(location.hash);
  return m?.[1] ? decodeURIComponent(m[1]) : undefined;
}

let toastTimer: ReturnType<typeof setTimeout> | undefined;
export function showToast(message: string): void {
  clearTimeout(toastTimer);
  useApp.setState({ toast: message });
  toastTimer = setTimeout(() => useApp.setState({ toast: undefined }), 4000);
}

export function selectBoard(id: string | undefined): void {
  const prev = useApp.getState().currentId;
  if (prev === id) return;
  if (prev) connection.send({ type: 'unsubscribe', boardId: prev });
  useApp.setState({
    currentId: id,
    current: undefined,
    boardError: undefined,
    selection: undefined,
    changesets: [],
    code: {},
    peers: [],
  });
  if (id) {
    connection.send({ type: 'subscribe', boardId: id });
    sendPresence(null);
  }
  const hash = id ? `#/b/${encodeURIComponent(id)}` : '';
  if (location.hash !== hash) history.replaceState(null, '', hash || location.pathname);
}

function handle(msg: ServerMessage): void {
  const state = useApp.getState();
  switch (msg.type) {
    case 'hello':
      useApp.setState({
        workspace: {
          root: msg.root,
          exists: msg.workspace,
          version: msg.version,
          ...(msg.jiraBaseUrl ? { jiraBaseUrl: msg.jiraBaseUrl } : {}),
        },
        editor: msg.editor,
      });
      break;
    case 'boards:list': {
      useApp.setState({ boards: msg.boards });
      const { currentId } = useApp.getState();
      const firstOpen = msg.boards.find((b) => !b.archived && !b.error);
      if (currentId && !msg.boards.some((b) => b.id === currentId)) selectBoard(firstOpen?.id);
      else if (!currentId && firstOpen) selectBoard(firstOpen.id);
      break;
    }
    case 'board:snapshot':
      if (msg.boardId === state.currentId) {
        const sel = state.selection;
        const still =
          !sel || msg.board.cards.some((c) => c.id === sel) || msg.board.notes.some((n) => n.id === sel);
        useApp.setState({
          current: { boardId: msg.boardId, board: msg.board, layout: msg.layout, rev: msg.rev },
          boardError: undefined,
          ...(still ? {} : { selection: undefined }),
        });
      }
      break;
    case 'board:applied':
      settle(msg.requestId, undefined, msg.results);
      break;
    case 'changesets:list':
      if (msg.boardId === state.currentId) useApp.setState({ changesets: msg.changesets });
      break;
    case 'presence:list':
      if (msg.boardId === state.currentId) useApp.setState({ peers: msg.peers });
      break;
    case 'code:status':
      if (msg.boardId === state.currentId) useApp.setState({ code: msg.symbols });
      break;
    case 'export:request':
      // The server (MCP export_board, `logicboard export`) wants a picture drawn exactly like the canvas.
      void import('../canvas/exporter')
        .then((m) => m.renderBoardFile(msg.boardId, msg.format))
        .then(
          (r) => connection.send({ type: 'export:result', requestId: msg.requestId, ok: true, ...r }),
          (err: unknown) =>
            connection.send({
              type: 'export:result',
              requestId: msg.requestId,
              ok: false,
              error: err instanceof Error ? err.message : String(err),
            }),
        );
      break;
    case 'error':
      if (msg.requestId) settle(msg.requestId, new Error(msg.message));
      else if (msg.boardId && msg.boardId === state.currentId && msg.code === 'INVALID') {
        useApp.setState({ boardError: msg.message });
      } else if (msg.code !== 'CONFLICT') {
        showToast(msg.message);
      }
      break;
    case 'layout:ack':
      break;
  }
  if ('boardId' in msg && msg.boardId === useApp.getState().currentId) {
    for (const l of boardListeners) l(msg);
  }
}

// ---- typed edits (inspector) ------------------------------------------------------------

const pending = new Map<
  string,
  { resolve: (r: OpResult[]) => void; reject: (e: Error) => void; timer: ReturnType<typeof setTimeout> }
>();
let requestSeq = 0;

function settle(requestId: string, err: Error | undefined, results?: OpResult[]): void {
  const p = pending.get(requestId);
  if (!p) return;
  pending.delete(requestId);
  clearTimeout(p.timer);
  if (err) p.reject(err);
  else p.resolve(results ?? []);
}

/** Apply ops to the current board as the person. Rejects with the server's message. */
export function applyOps(ops: BoardOpInput[]): Promise<OpResult[]> {
  const boardId = useApp.getState().currentId;
  if (!boardId) return Promise.reject(new Error('No board is open.'));
  const requestId = `r${++requestSeq}`;
  return new Promise((resolve, reject) => {
    if (!connection.send({ type: 'board:apply', boardId, requestId, ops })) {
      reject(new Error('Not connected to the LogicBoard server.'));
      return;
    }
    const timer = setTimeout(() => settle(requestId, new Error('The server did not answer.')), 10_000);
    pending.set(requestId, { resolve, reject, timer });
  });
}

/** Save where a card or note was dragged to (pinned) or unpin it. */
export function setPosition(itemId: string, x: number, y: number, pinned = true): void {
  const boardId = useApp.getState().currentId;
  if (boardId) connection.send({ type: 'layout:set-position', boardId, itemId, x, y, pinned });
}

export function relayout(unpinAll = false): void {
  const boardId = useApp.getState().currentId;
  if (boardId) connection.send({ type: 'board:relayout', boardId, ...(unpinAll ? { unpinAll } : {}) });
}

/** Review mode's Accept: these cards / notes / links, or everything. */
export function acceptChanges(ids?: string[]): void {
  const boardId = useApp.getState().currentId;
  if (boardId) connection.send({ type: 'board:accept', boardId, ...(ids ? { ids } : {}) });
}

/** Review mode's Reject (FR-20): these cards / notes / links, or everything, go back to before the AI. */
export function rejectChanges(ids?: string[]): void {
  const boardId = useApp.getState().currentId;
  if (boardId) connection.send({ type: 'board:reject', boardId, ...(ids ? { ids } : {}) });
}

export function setReviewMode(on: boolean): void {
  useApp.setState({ reviewMode: on });
}

/** Select a card and scroll the canvas to it (review bar, inspector links). */
export function focusItem(id: string): void {
  useApp.setState((s) => ({ selection: id, focusRequest: s.focusRequest + 1 }));
}

/** Open a card or note on any board (search results). */
export function openItem(boardId: string, itemId: string): void {
  if (useApp.getState().currentId === boardId && useApp.getState().current) return focusItem(itemId);
  selectBoard(boardId);
  useApp.setState({ pendingFocus: itemId });
}

/** Called by the canvas once a board is drawn: focus the card a search result asked for. */
export function takePendingFocus(): void {
  const id = useApp.getState().pendingFocus;
  if (!id) return;
  useApp.setState({ pendingFocus: undefined });
  focusItem(id);
}

export function select(id: string | undefined): void {
  if (useApp.getState().selection !== id) useApp.setState({ selection: id });
}

export function startConnection(): void {
  connection.onMessage(handle);
  connection.onStatus((open) => {
    useApp.setState({ connected: open });
    const { currentId } = useApp.getState();
    if (open && currentId) {
      connection.send({ type: 'subscribe', boardId: currentId });
      sendPresence();
    }
  });
  connection.start();
  window.addEventListener('hashchange', () => selectBoard(boardIdFromHash()));
}

export function setTheme(theme: ThemePref): void {
  localStorage.setItem(THEME_KEY, theme);
  useApp.setState({ theme });
}

export async function initWorkspace(): Promise<void> {
  await api.initWorkspace();
  const ws = useApp.getState().workspace;
  if (ws) useApp.setState({ workspace: { ...ws, exists: true } });
}

/** Run an API call and show its error as a toast. */
export async function attempt<T>(fn: () => Promise<T>): Promise<T | undefined> {
  try {
    return await fn();
  } catch (err) {
    showToast(err instanceof Error ? err.message : String(err));
    return undefined;
  }
}

// ---- presence ----------------------------------------------------------------------

let lastPointer: { x: number; y: number } | null = null;
let presenceTimer: ReturnType<typeof setTimeout> | undefined;
let presenceSentAt = 0;

/** Tell the others where my pointer is and what I selected; at most ~20 updates a second. */
export function sendPresence(pointer?: { x: number; y: number } | null): void {
  if (pointer !== undefined) lastPointer = pointer;
  const flush = () => {
    presenceTimer = undefined;
    presenceSentAt = Date.now();
    const { currentId, myName, selection } = useApp.getState();
    if (!currentId) return;
    connection.send({
      type: 'presence:update',
      boardId: currentId,
      name: myName,
      pointer: lastPointer,
      selection: selection ?? null,
    });
  };
  if (presenceTimer) return;
  const wait = Math.max(0, 50 - (Date.now() - presenceSentAt));
  presenceTimer = setTimeout(flush, wait);
}

export function setMyName(name: string): void {
  const clean = name.trim().slice(0, 40);
  if (!clean) return;
  localStorage.setItem(NAME_KEY, clean);
  useApp.setState({ myName: clean });
  sendPresence();
}

// Selection changes are presence too.
useApp.subscribe((s, prev) => {
  if (s.selection !== prev.selection && s.currentId) sendPresence();
});
