import { extname } from 'node:path';
import {
  Board,
  BoardRefs,
  Layout,
  LogicBoardError,
  compareVersions,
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
import { EXPORT_FORMATS, exportBoard } from '../export.js';
import { workspaceOf } from '../workspace.js';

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

const ExportBody = z.object({ format: z.enum(EXPORT_FORMATS) });
const BundleBody = z.object({
  board: z.record(z.string(), z.unknown()),
  layout: z.unknown(),
  assets: z.record(z.string(), z.string()).default({}),
});

/** Board routes. Each request works on its own workspace (the repo, or the signed-in team). */
export function registerRoutes(app: FastifyInstance): void {
  // Markdown spec of a board, for the Export menu (downloads as a file).
  app.get<{ Params: { id: string } }>('/api/boards/:id/export.md', async (req, reply) => {
    const { store } = workspaceOf(req);
    const { board } = store.get(req.params.id);
    return reply
      .header('content-type', 'text/markdown; charset=utf-8')
      .header('content-disposition', `attachment; filename="${board.id}.md"`)
      .send(boardToMarkdown(board));
  });

  // The board as a prompt block, for the Export menu's "Copy as prompt".
  app.get<{ Params: { id: string } }>('/api/boards/:id/export.prompt', async (req, reply) => {
    const { store } = workspaceOf(req);
    const { board } = store.get(req.params.id);
    return reply.header('content-type', 'text/plain; charset=utf-8').send(boardToPrompt(board));
  });

  // Write an export to .logicboard/exports/ (used by `logicboard export`).
  app.post<{ Params: { id: string } }>('/api/boards/:id/export', async (req) => {
    const { store, render } = workspaceOf(req);
    const { format } = parseBody(ExportBody, req.body);
    const r = await exportBoard(store, req.params.id, format, render);
    return { path: r.path, format: r.format, bytes: r.bytes };
  });

  app.get('/api/health', async (req) => ({
    ok: true,
    version: VERSION,
    ...(req.workspace ? { root: req.workspace.store.root } : {}),
  }));

  app.get('/api/workspace', async (req) => {
    const { store } = workspaceOf(req);
    return { root: store.root, exists: await store.exists(), config: store.config };
  });

  app.post('/api/workspace/init', async (req) => {
    const { store, onWorkspaceCreated } = workspaceOf(req);
    await store.init();
    await onWorkspaceCreated();
    return { root: store.root, exists: true, config: store.config };
  });

  app.get('/api/boards', async (req) => workspaceOf(req).store.list());

  app.get<{ Querystring: { q?: string } }>('/api/search', async (req) => {
    const { store } = workspaceOf(req);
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
    const { store } = workspaceOf(req);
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
    const { store } = workspaceOf(req);
    const { board, layout, rev } = store.get(req.params.id);
    return { board, layout, rev };
  });

  app.patch<{ Params: { id: string } }>('/api/boards/:id', async (req) => {
    const { store } = workspaceOf(req);
    const body = parseBody(PatchBody, req.body);
    const patch: Parameters<BoardStore['updateMeta']>[1] = {};
    if (body.title !== undefined) patch.title = body.title;
    if (body.archived !== undefined) patch.archived = body.archived;
    if (body.refs !== undefined) patch.refs = body.refs;
    const { board, rev } = store.updateMeta(req.params.id, patch);
    return { board, rev };
  });

  // A whole board with its images, for logicboard push / pull.
  app.get<{ Params: { id: string } }>('/api/boards/:id/bundle', async (req) => {
    const { store } = workspaceOf(req);
    const { board, layout } = store.get(req.params.id);
    const assets: Record<string, string> = {};
    for (const name of await store.listAssets(req.params.id)) {
      const bytes = await store.readAsset(req.params.id, name);
      if (bytes) assets[name] = Buffer.from(bytes).toString('base64');
    }
    return { board, layout, assets };
  });

  app.put<{ Params: { id: string } }>(
    '/api/boards/:id/bundle',
    { bodyLimit: 50 * 1024 * 1024 },
    async (req) => {
      const { store } = workspaceOf(req);
      const body = parseBody(BundleBody, req.body);
      if ((body.board as { id?: unknown }).id !== req.params.id)
        throw new LogicBoardError('INVALID', 'The board id in the body does not match the address.');
      if (!(await store.exists())) await store.init();
      const assets = Object.fromEntries(
        Object.entries(body.assets).map(([name, b64]) => [name, Buffer.from(b64, 'base64')]),
      );
      const board = await store.importBoard({ board: body.board, layout: body.layout, assets });
      return { id: board.id, title: board.title };
    },
  );

  // Board history (FR-21): every saved version, on servers whose storage keeps them.
  app.get<{ Params: { id: string } }>('/api/boards/:id/history', async (req) => {
    const { store } = workspaceOf(req);
    store.get(req.params.id);
    const backend = store.backend;
    if (!backend.versions)
      return {
        versions: [],
        unavailable: `History is kept on the account server (logicboard serve). In a repo, use git log .logicboard/boards/${req.params.id}/`,
      };
    return {
      versions: backend
        .versions(`boards/${req.params.id}/board.json`, 500)
        .map((v) => ({ rev: v.id, at: v.at })),
    };
  });

  app.get<{ Params: { id: string; rev: string } }>('/api/boards/:id/history/:rev', async (req) => {
    const { store } = workspaceOf(req);
    const { layout: liveLayout } = store.get(req.params.id);
    const backend = store.backend;
    const rev = Number(req.params.rev);
    if (!backend.versions || !backend.version || !Number.isInteger(rev))
      throw new LogicBoardError('NOT_FOUND', 'No such version.');
    const path = `boards/${req.params.id}/board.json`;
    const list = backend.versions(path, 500);
    const at = list.findIndex((v) => v.id === rev);
    if (at < 0) throw new LogicBoardError('NOT_FOUND', `Version ${rev} of this board is not kept.`);
    const board = Board.parse(JSON.parse(backend.version(path, rev)!));
    const prevRev = list[at + 1]?.id;
    const previous =
      prevRev === undefined ? undefined : Board.parse(JSON.parse(backend.version(path, prevRev)!));
    // The layout is saved just after its board: take the last one before the next board version.
    const nextRev = at > 0 ? list[at - 1]!.id : undefined;
    const layoutText =
      nextRev === undefined ? undefined : backend.version(`boards/${req.params.id}/layout.json`, nextRev - 1);
    const layout = layoutText ? Layout.parse(JSON.parse(layoutText)) : liveLayout;
    const diff = compareVersions(previous, board);
    return {
      rev,
      at: list[at]!.at,
      ...(prevRev === undefined ? {} : { previous: prevRev }),
      board: diff.board,
      layout,
      counts: diff.counts,
      removed: diff.removed,
    };
  });

  app.post<{ Params: { id: string }; Querystring: { fileId?: string } }>(
    '/api/boards/:id/assets',
    async (req, reply) => {
      const { store } = workspaceOf(req);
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
    const { store } = workspaceOf(req);
    const bytes = await store.readAsset(req.params.id, req.params.name);
    if (!bytes) throw new LogicBoardError('NOT_FOUND', `Asset "${req.params.name}" not found`);
    return reply
      .type(MIME_BY_EXT[extname(req.params.name)] ?? 'application/octet-stream')
      .header('cache-control', 'no-cache')
      .send(Buffer.from(bytes));
  });
}
