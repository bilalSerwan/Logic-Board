import { mkdir, writeFile } from 'node:fs/promises';
import { join } from 'node:path';
import {
  LogicBoardError,
  boardToMarkdown,
  workspacePaths,
  type BoardStore,
  type BrowserExportFormat,
} from '@logicboard/core';
import type { RenderedExport } from './ws/hub.js';

export const EXPORT_FORMATS = ['md', 'png', 'svg', 'excalidraw'] as const;
export type ExportFormat = (typeof EXPORT_FORMATS)[number];

/** Draws png / svg / excalidraw in an open browser tab (Hub.renderExport). */
export type Renderer = (boardId: string, format: BrowserExportFormat) => Promise<RenderedExport>;

export interface ExportResult {
  path: string;
  format: ExportFormat;
  bytes: number;
  /** The file content, for callers that also return it (MCP get_board png). */
  data: Buffer;
  mimeType: string;
}

/** Write a board export to .logicboard/exports/<board>.<ext> (that folder is gitignored). */
export async function exportBoard(
  store: BoardStore,
  boardId: string,
  format: ExportFormat,
  render?: Renderer,
): Promise<ExportResult> {
  if (!EXPORT_FORMATS.includes(format))
    throw new LogicBoardError(
      'INVALID',
      `Unknown format "${String(format)}". Use md, png, svg or excalidraw.`,
    );
  const { board } = store.get(boardId);
  let data: Buffer;
  let mimeType: string;
  if (format === 'md') {
    data = Buffer.from(boardToMarkdown(board));
    mimeType = 'text/markdown';
  } else {
    if (!render)
      throw new LogicBoardError(
        'UNAVAILABLE',
        `${format} export needs the LogicBoard server and an open board tab.`,
      );
    ({ data, mimeType } = await render(boardId, format));
  }
  const dir = join(workspacePaths(store.root).dir, 'exports');
  await mkdir(dir, { recursive: true });
  const path = join(dir, `${boardId}.${format}`);
  await writeFile(path, data);
  return { path, format, bytes: data.length, data, mimeType };
}
