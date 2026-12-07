import type { Board, Layout } from '@logicboard/core/browser';
import { create } from 'zustand';
import { showToast, useApp } from './store';

/** Board history (FR-21): the saved versions of the open board, and the one on screen. */

export interface Version {
  rev: number;
  at: string;
}
export interface VersionView extends Version {
  previous?: number;
  board: Board;
  layout: Layout;
  counts: { new: number; changed: number; removed: number };
  removed: string[];
}
export interface HistoryState {
  boardId: string | undefined;
  /** Oldest first, so the slider runs left (old) to right (new). */
  versions: Version[];
  index: number;
  view: VersionView | undefined;
}

export const useHistory = create<HistoryState>(() => ({
  boardId: undefined,
  versions: [],
  index: 0,
  view: undefined,
}));

const base = (id: string) => `/api/boards/${encodeURIComponent(id)}/history`;

export async function openHistory(): Promise<void> {
  const boardId = useApp.getState().currentId;
  if (!boardId) return;
  const res = await fetch(base(boardId));
  const data = (await res.json()) as {
    versions: Version[];
    unavailable?: string;
    error?: { message: string };
  };
  if (!res.ok) return showToast(data.error?.message ?? 'Could not load the history.');
  if (data.unavailable) return showToast(data.unavailable);
  if (!data.versions.length) return showToast('No saved versions yet.');
  const versions = [...data.versions].reverse();
  useHistory.setState({ boardId, versions, index: versions.length - 1, view: undefined });
  await showVersion(versions.length - 1);
}

let request = 0;
export async function showVersion(index: number): Promise<void> {
  const { boardId, versions } = useHistory.getState();
  const v = versions[index];
  if (!boardId || !v) return;
  useHistory.setState({ index });
  const mine = ++request;
  const res = await fetch(`${base(boardId)}/${v.rev}`);
  const data = (await res.json()) as VersionView & { error?: { message: string } };
  if (mine !== request) return; // the slider moved on
  if (!res.ok) return showToast(data.error?.message ?? 'Could not load that version.');
  useHistory.setState({ view: data });
}

export function closeHistory(): void {
  request++;
  useHistory.setState({ boardId: undefined, versions: [], index: 0, view: undefined });
}

// Another board: leave history.
useApp.subscribe((s, prev) => {
  if (s.currentId !== prev.currentId && useHistory.getState().boardId) closeHistory();
});
