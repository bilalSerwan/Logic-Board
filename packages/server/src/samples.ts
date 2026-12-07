import type { BoardOpInput, BoardStore } from '@logicboard/core';

/**
 * Typed cards for the seeded boards, written as board operations, the same ones the MCP tools
 * send. `base` is applied as the person (accepted, no badges); `change` is applied as an AI
 * change set, so the board opens with NEW / CHANGED badges, ready for review mode.
 */
export interface SampleBoard {
  base: BoardOpInput[];
  change?: { title: string; client: string; ops: BoardOpInput[] };
}

/** Visa Card Auto Renew: before and after the AI added the home subtitle. */
export const visaDemo: SampleBoard = {
  base: [
    {
      op: 'upsertContract',
      method: 'GET',
      endpoint: '/home',
      fields: ['homeTitle: string', 'cards: Card[]'],
      description: 'Home screen payload.',
    },
    {
      op: 'upsertContract',
      method: 'PUT',
      endpoint: '/cards/:id/auto-renew',
      fields: ['enabled: boolean'],
      description: 'Turns auto renew on or off for one card.',
    },
    { op: 'upsertState', name: 'cardStore', keys: ['autoRenew: boolean', 'expiresAt: Date'] },
    {
      op: 'upsertScreen',
      name: 'Home',
      elements: [
        { name: 'titleLabel', description: 'Greeting from the backend' },
        { name: 'renewToggle', description: 'Auto renew switch' },
      ],
    },
    {
      op: 'upsertFunction',
      name: 'useHomeHeader',
      file: 'src/features/home/useHomeHeader.ts',
      description: 'Builds the header texts from GET /home and cardStore.',
    },
    {
      op: 'upsertFunction',
      name: 'toggleAutoRenew',
      file: 'src/features/cards/autoRenew.ts',
      description: 'Optimistic toggle; rolls back when the PUT fails.',
    },
    { op: 'link', from: 'GET /home.homeTitle', to: 'Home.titleLabel', type: 'displays' },
    { op: 'link', from: 'useHomeHeader', to: 'GET /home', type: 'uses' },
    { op: 'link', from: 'useHomeHeader', to: 'cardStore', type: 'uses' },
    { op: 'link', from: 'Home.renewToggle', to: 'toggleAutoRenew', type: 'calls' },
    { op: 'link', from: 'toggleAutoRenew', to: 'PUT /cards/:id/auto-renew', type: 'uses' },
    { op: 'link', from: 'toggleAutoRenew', to: 'cardStore', type: 'uses' },
  ],
  change: {
    title: 'Add home subtitle for auto renew',
    client: 'claude-code',
    ops: [
      { op: 'upsertContract', method: 'GET', endpoint: '/home', fields: ['homeSubtitle: string?'] },
      {
        op: 'upsertScreen',
        name: 'Home',
        elements: [{ name: 'subtitleLabel', description: 'e.g. "Renews on 12 Jan"' }],
      },
      {
        op: 'upsertRule',
        text: 'Show subtitle only when auto-renew is ON',
        condition: 'card.autoRenew === true',
        affects: ['Home.subtitleLabel'],
      },
      { op: 'link', from: 'GET /home.homeSubtitle', to: 'Home.subtitleLabel', type: 'displays' },
      {
        op: 'addDecision',
        text: 'Backend sends the subtitle text',
        reason: 'Copy changes per market; the app only decides whether to show it.',
        by: 'ai',
      },
      { op: 'addNote', text: 'What if the card is already expired?', on: 'r1', assignee: 'human' },
    ],
  },
};

/** LogicBoard describing itself (dogfooding). Updated as the phases land. */
export const selfBoard: SampleBoard = {
  base: [
    // contracts: the server's HTTP surface
    {
      op: 'upsertContract',
      method: 'GET',
      endpoint: '/api/boards',
      fields: ['id: string', 'title: string', 'openNotes: number', 'archived: boolean', 'error: string?'],
      description: 'Sidebar list.',
    },
    {
      op: 'upsertContract',
      method: 'POST',
      endpoint: '/mcp',
      fields: ['jsonrpc: "2.0"', 'method: string', 'params: object?'],
      description:
        'MCP Streamable HTTP: 19 tools, one session per agent. `logicboard mcp` bridges stdio here.',
    },
    {
      op: 'upsertContract',
      method: 'GET',
      endpoint: '/ws',
      fields: ['snapshot: Board+Layout', 'apply: BoardOp[]', 'setPosition: Position'],
      description: 'WebSocket: live snapshots out, inspector edits and drags in.',
    },
    // state
    {
      op: 'upsertState',
      name: 'BoardStore',
      keys: [
        'boards: Map<id, Board+Layout>',
        'openChangesets: Map<id, ChangeSet>',
        'knownHash: last 8 writes',
      ],
    },
    {
      op: 'upsertState',
      name: 'useApp',
      keys: ['current: BoardSnapshot?', 'selection: string?', 'inspectorOpen: boolean'],
    },
    // functions
    {
      op: 'upsertFunction',
      name: 'BoardStore#apply',
      file: 'packages/core/src/store/board-store.ts',
      symbol: 'BoardStore',
      description: 'All-or-nothing ops → validate → change set → auto-layout → one snapshot.',
    },
    {
      op: 'upsertFunction',
      name: 'autoLayout',
      file: 'packages/core/src/layout/auto-layout.ts',
      description:
        'Three lanes; ELK orders, then rows align and arrows skip the logic lane; pinned cards stay.',
    },
    {
      op: 'upsertFunction',
      name: 'createMcpServer',
      file: 'packages/server/src/mcp/tools.ts',
      description: 'The 19 MCP tools.',
    },
    {
      op: 'upsertFunction',
      name: 'Hub',
      file: 'packages/server/src/ws/hub.ts',
      description: 'WebSocket hub.',
    },
    {
      op: 'upsertFunction',
      name: 'renderBoard',
      file: 'packages/web/src/canvas/render/scene.ts',
      description: 'Board → Excalidraw skeletons (lanes, cards, links).',
    },
    {
      op: 'upsertFunction',
      name: 'Inspector',
      file: 'packages/web/src/panels/Inspector.tsx',
      description: 'Typed forms; sends board:apply.',
    },
    // screens
    {
      op: 'upsertScreen',
      name: 'Board',
      elements: ['sidebar', 'topBar', 'reLayoutButton', 'canvas', 'inspector', 'reviewModeButton'],
    },
    // rules
    {
      op: 'upsertRule',
      text: 'AI writes outside a change set open "Untitled AI change"',
      condition: "author === 'ai' && !openChangeset",
    },
    {
      op: 'upsertRule',
      text: 'Generated card shapes are rebuilt from board.json; edit cards in the inspector',
      affects: ['Board.canvas', 'Board.inspector'],
    },
    // decisions
    {
      op: 'addDecision',
      text: 'Inspector edits go as typed ops (board:apply), not JSON Patch',
      reason: 'One validation path for agents and people; no fast-json-patch dependency.',
      by: 'ai',
    },
    {
      op: 'addDecision',
      text: 'Layout runs on the server only',
      reason:
        'elkjs stays out of the browser bundle; agents and the browser get positions in the same snapshot.',
      by: 'ai',
    },
    // links
    { op: 'link', from: 'GET /api/boards.title', to: 'Board.sidebar', type: 'displays' },
    { op: 'link', from: 'GET /ws.snapshot', to: 'Board.canvas', type: 'displays' },
    { op: 'link', from: 'Board.inspector', to: 'Inspector', type: 'calls' },
    { op: 'link', from: 'Board.canvas', to: 'renderBoard', type: 'calls' },
    { op: 'link', from: 'Inspector', to: 'GET /ws', type: 'uses' },
    { op: 'link', from: 'Inspector', to: 'useApp', type: 'uses' },
    { op: 'link', from: 'createMcpServer', to: 'POST /mcp', type: 'uses' },
    { op: 'link', from: 'createMcpServer', to: 'BoardStore', type: 'uses' },
    { op: 'link', from: 'Hub', to: 'BoardStore', type: 'uses' },
    { op: 'link', from: 'BoardStore#apply', to: 'BoardStore', type: 'uses' },
    { op: 'link', from: 'autoLayout', to: 'BoardStore', type: 'uses' },
    // notes
    {
      op: 'addNote',
      text: 'Phase 3 next: review mode (dim unchanged cards, change-set bar), field-level diff, export PNG/SVG/MD.',
      assignee: 'ai',
    },
  ],
};

/** Apply a sample to an existing board: the base as the person, then the AI change set. */
export async function applySample(store: BoardStore, boardId: string, sample: SampleBoard): Promise<void> {
  await store.apply(boardId, 'human', sample.base);
  if (!sample.change) return;
  const { changeset } = store.beginChangeset(boardId, sample.change.title, sample.change.client);
  await store.apply(boardId, 'ai', sample.change.ops);
  store.endChangeset(changeset.id);
}
