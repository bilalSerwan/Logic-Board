import { createReadStream } from 'node:fs';
import { stat } from 'node:fs/promises';
import { extname } from 'node:path';
import {
  BoardRefs,
  LogicBoardError,
  TEMPLATES,
  TEMPLATE_NAMES,
  searchBoards,
  VERSION,
  boardToMarkdown,
  boardToPrompt,
  type BoardStore,
  type BoardSnapshot,
} from '@logicboard/core';
import type { FastifyInstance } from 'fastify';
import { z } from 'zod';
import { EXPORT_FORMATS, exportBoard, type Renderer } from '../export.js';

const CreateBody = z.object({
  title: z.string(),
  refs: BoardRefs.optional(),
  template: z.enum(TEMPLATE_NAMES).default('blank'),
});
const PatchBody = z
  .object({ title: z.string(), archived: z.boolean(), refs: BoardRefs.nullable() })
  .partial()
  .strict();

const MIME_BY_EXT: Record<string, string> = {
  '.png': 'image/png',
  '.jpg': 'image/jpeg',
  '.gif': 'image/gif',
  '.webp': 'image/webp',
  '.svg': 'image/svg+xml',
};

function parseBody<T>(schema: z.ZodType<T>, body: unknown): T {
  const result = schema.safeParse(body ?? {});
  if (!result.success) throw new LogicBoardError('INVALID', z.prettifyError(result.error));
  return result.data;
}

export interface RouteOptions {
  store: BoardStore;
  /** Called after `.logicboard/` is created through the API, so the server can start watching it. */
  onWorkspaceCreated: () => Promise<void>;
  /** Draws png / svg / excalidraw exports in an open tab. */
  render?: Renderer;
}

const ExportBody = z.object({ format: z.enum(EXPORT_FORMATS) });

export function registerRoutes(
  app: FastifyInstance,
  { store, onWorkspaceCreated, render }: RouteOptions,
): void {
  // Markdown spec of a board, for the Export menu (downloads as a file).
  app.get<{ Params: { id: string } }>('/api/boards/:id/export.md', async (req, reply) => {
    const { board } = store.get(req.params.id);
    return reply
      .header('content-type', 'text/markdown; charset=utf-8')
      .header('content-disposition', `attachment; filename="${board.id}.md"`)
      .send(boardToMarkdown(board));
  });

  // The board as a prompt block, for the Export menu's "Copy as prompt".
  app.get<{ Params: { id: string } }>('/api/boards/:id/export.prompt', async (req, reply) => {
    const { board } = store.get(req.params.id);
    return reply.header('content-type', 'text/plain; charset=utf-8').send(boardToPrompt(board));
  });

  // Write an export to .logicboard/exports/ (used by `logicboard export`).
  app.post<{ Params: { id: string } }>('/api/boards/:id/export', async (req) => {
    const { format } = parseBody(ExportBody, req.body);
    const r = await exportBoard(store, req.params.id, format, render);
    return { path: r.path, format: r.format, bytes: r.bytes };
  });

  app.get('/api/health', async () => ({ ok: true, version: VERSION, root: store.root }));

  app.get('/api/workspace', async () => ({
    root: store.root,
    exists: await store.exists(),
    config: store.config,
  }));

  app.post('/api/workspace/init', async () => {
    await store.init();
    await onWorkspaceCreated();
    return { root: store.root, exists: true, config: store.config };
  });

  app.get('/api/boards', async () => store.list());

  app.get<{ Querystring: { q?: string } }>('/api/search', async (req) => {
    const ids = store
      .list()
      .filter((b) => !b.error)
      .map((b) => b.id);
    return searchBoards(
      ids.map((id) => ({ id, board: store.get(id).board })),
      String(req.query.q ?? '').slice(0, 200),
    );
  });

  app.post('/api/boards', async (req, reply) => {
    const body = parseBody(CreateBody, req.body);
    if (!(await store.exists())) {
      throw new LogicBoardError(
        'NOT_FOUND',
        'No .logicboard/ workspace here yet. Run `logicboard init` first.',
      );
    }
    const board = await store.create(
      body.refs ? { title: body.title, refs: body.refs } : { title: body.title },
    );
    const ops = TEMPLATES[body.template].ops;
    if (ops.length) await store.apply(board.id, 'human', ops);
    return reply.code(201).send(ops.length ? store.get(board.id).board : board);
  });

  app.get<{ Params: { id: string } }>('/api/boards/:id', async (req): Promise<BoardSnapshot> => {
    const { board, layout, rev } = store.get(req.params.id);
    return { board, layout, rev };
  });

  app.patch<{ Params: { id: string } }>('/api/boards/:id', async (req) => {
    const body = parseBody(PatchBody, req.body);
    const patch: Parameters<BoardStore['updateMeta']>[1] = {};
    if (body.title !== undefined) patch.title = body.title;
    if (body.archived !== undefined) patch.archived = body.archived;
    if (body.refs !== undefined) patch.refs = body.refs;
    const { board, rev } = store.updateMeta(req.params.id, patch);
    return { board, rev };
  });

  app.post<{ Params: { id: string }; Querystring: { fileId?: string } }>(
    '/api/boards/:id/assets',
    async (req, reply) => {
      const mimeType = (req.headers['content-type'] ?? '').split(';')[0]?.trim() ?? '';
      if (!(req.body instanceof Buffer)) {
        throw new LogicBoardError(
          'INVALID',
          'Send the image bytes as the request body with an image/* content type.',
        );
      }
      const asset = await store.saveAsset(req.params.id, req.query.fileId ?? '', mimeType, req.body);
      return reply.code(201).send(asset);
    },
  );

  app.get<{ Params: { id: string; name: string } }>('/api/boards/:id/assets/:name', async (req, reply) => {
    const file = store.assetPath(req.params.id, req.params.name);
    if (!file || !(await stat(file).catch(() => undefined))) {
      throw new LogicBoardError('NOT_FOUND', `Asset "${req.params.name}" not found`);
    }
    return reply
      .type(MIME_BY_EXT[extname(file)] ?? 'application/octet-stream')
      .header('cache-control', 'no-cache')
      .send(createReadStream(file));
  });
}
