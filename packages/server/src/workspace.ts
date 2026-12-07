import type { BoardStore, BrowserExportFormat } from '@logicboard/core';
import type { FastifyRequest } from 'fastify';
import { LogicBoardError } from '@logicboard/core';
import { CodeIndex } from './code.js';
import type { Renderer } from './export.js';
import type { TeamInfo, User } from './accounts/service.js';
import { Hub } from './ws/hub.js';

/**
 * One set of boards with what serves it: the store, the WebSocket hub for its tabs and, in a repo,
 * the code checker. Local mode has one workspace (the repo); the account server has one per team.
 */
export interface Workspace {
  /** "local", or the team id. */
  key: string;
  store: BoardStore;
  hub: Hub;
  code?: CodeIndex;
  render: Renderer;
  onWorkspaceCreated: () => Promise<void>;
  close: () => Promise<void>;
}

export function makeWorkspace(
  key: string,
  store: BoardStore,
  opts: {
    code?: { watch: boolean };
    url?: () => string | undefined;
    onWorkspaceCreated?: () => Promise<void>;
  },
): Workspace {
  const code = opts.code ? new CodeIndex(store, { watch: opts.code.watch }) : undefined;
  const hub = new Hub(store, code);
  void code?.start();
  return {
    key,
    store,
    hub,
    ...(code ? { code } : {}),
    render: (boardId: string, format: BrowserExportFormat) => hub.renderExport(boardId, format, opts.url?.()),
    onWorkspaceCreated: opts.onWorkspaceCreated ?? (async () => {}),
    close: async () => {
      hub.closeAll();
      await code?.close();
    },
  };
}

declare module 'fastify' {
  interface FastifyRequest {
    /** The boards this request works on, set by the auth hook. */
    workspace?: Workspace;
    /** Account server: the signed-in person and the team the request is for. */
    user?: User;
    team?: TeamInfo;
    /** The session token (cookie) when the request was signed in with one. */
    sessionToken?: string;
    /** The personal API token's id when the request was signed in with one (lbp_…). */
    apiTokenId?: string;
  }
}

export function workspaceOf(req: FastifyRequest): Workspace {
  if (!req.workspace) throw new LogicBoardError('UNAUTHORIZED', 'Sign in first.');
  return req.workspace;
}
