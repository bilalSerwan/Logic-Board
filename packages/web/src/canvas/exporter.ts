import { exportToBlob, exportToSvg, serializeAsJSON } from '@excalidraw/excalidraw';
import type { ExcalidrawElement } from '@excalidraw/excalidraw/element/types';
import type { BinaryFiles, ExcalidrawImperativeAPI } from '@excalidraw/excalidraw/types';
import type { BoardSnapshot, BrowserExportFormat } from '@logicboard/core/browser';
import { api } from '../state/api';
import { useApp } from '../state/store';
import { buildCardElements } from './cardScene';

/**
 * Board exports drawn with Excalidraw's own exporters, so a file looks like the canvas. Always in
 * the light theme: exports end up in docs and PRs. Used by the Export menu and by the server
 * (MCP export_board, `logicboard export`) through export:request.
 */

const live = () =>
  (window as unknown as { __logicboard?: { excalidraw: ExcalidrawImperativeAPI } }).__logicboard?.excalidraw;

const blobToBase64 = (blob: Blob) =>
  new Promise<string>((resolve, reject) => {
    const reader = new FileReader();
    reader.onload = () => resolve(String(reader.result).split(',')[1] ?? '');
    reader.onerror = () => reject(reader.error ?? new Error('could not read the image'));
    reader.readAsDataURL(blob);
  });

const isLb = (el: { customData?: unknown }) =>
  !!el.customData && typeof el.customData === 'object' && 'lb' in el.customData;

/** Cards (light theme, badges kept) plus the free drawings and their images. */
async function sceneFor(boardId: string): Promise<{ elements: ExcalidrawElement[]; files: BinaryFiles }> {
  const state = useApp.getState();
  const excalidraw = live();
  let snapshot: BoardSnapshot;
  let free: ExcalidrawElement[];
  let files: BinaryFiles = {};
  if (state.current?.boardId === boardId && excalidraw) {
    snapshot = state.current;
    free = excalidraw.getSceneElements().filter((el) => !isLb(el));
    files = excalidraw.getFiles();
  } else {
    snapshot = await api.getBoard(boardId);
    free = snapshot.layout.free as unknown as ExcalidrawElement[];
  }
  const code = state.current?.boardId === boardId ? state.code : undefined;
  const cards = buildCardElements(snapshot.board, snapshot.layout, 'light', { code });
  return { elements: [...cards, ...free], files };
}

const appState = { exportBackground: true, viewBackgroundColor: '#ffffff', exportWithDarkMode: false };

export async function renderBoardFile(
  boardId: string,
  format: BrowserExportFormat,
): Promise<{ data: string; mimeType: string }> {
  const { elements, files } = await sceneFor(boardId);
  if (!elements.length) throw new Error('The board is empty: nothing to draw.');
  if (format === 'png') {
    const blob = await exportToBlob({ elements, appState, files, mimeType: 'image/png', exportPadding: 32 });
    return { data: await blobToBase64(blob), mimeType: 'image/png' };
  }
  if (format === 'svg') {
    const svg = await exportToSvg({ elements, appState, files, exportPadding: 32 });
    return { data: svg.outerHTML, mimeType: 'image/svg+xml' };
  }
  return {
    data: serializeAsJSON(elements, appState, files, 'local'),
    mimeType: 'application/vnd.excalidraw+json',
  };
}

/** Export menu: save the file in the browser. */
export async function downloadBoardFile(boardId: string, format: BrowserExportFormat): Promise<void> {
  const { data, mimeType } = await renderBoardFile(boardId, format);
  const blob =
    format === 'png'
      ? new Blob([Uint8Array.from(atob(data), (c) => c.charCodeAt(0))], { type: mimeType })
      : new Blob([data], { type: mimeType });
  const a = document.createElement('a');
  a.href = URL.createObjectURL(blob);
  a.download = `${boardId}.${format}`;
  document.body.append(a);
  a.click();
  a.remove();
  setTimeout(() => URL.revokeObjectURL(a.href), 1000);
}
