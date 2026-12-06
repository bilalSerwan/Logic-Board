import type { BoardListItem, BoardSnapshot, ServerMessage } from '@logicboard/core/browser';
import { create } from 'zustand';
import { api } from './api';
import { Connection, defaultWsUrl } from './ws';

export type ThemePref = 'light' | 'dark' | 'system';

export interface AppState {
  connected: boolean;
  /** Server root folder and whether `.logicboard/` exists. Undefined until the first hello. */
  workspace: { root: string; exists: boolean; version: string } | undefined;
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
}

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
  useApp.setState({ currentId: id, current: undefined, boardError: undefined });
  if (id) connection.send({ type: 'subscribe', boardId: id });
  const hash = id ? `#/b/${encodeURIComponent(id)}` : '';
  if (location.hash !== hash) history.replaceState(null, '', hash || location.pathname);
}

function handle(msg: ServerMessage): void {
  const state = useApp.getState();
  switch (msg.type) {
    case 'hello':
      useApp.setState({ workspace: { root: msg.root, exists: msg.workspace, version: msg.version } });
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
        useApp.setState({
          current: { boardId: msg.boardId, board: msg.board, layout: msg.layout, rev: msg.rev },
          boardError: undefined,
        });
      }
      break;
    case 'error':
      if (msg.boardId && msg.boardId === state.currentId && msg.code === 'INVALID') {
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

export function startConnection(): void {
  connection.onMessage(handle);
  connection.onStatus((open) => {
    useApp.setState({ connected: open });
    const { currentId } = useApp.getState();
    if (open && currentId) connection.send({ type: 'subscribe', boardId: currentId });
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
