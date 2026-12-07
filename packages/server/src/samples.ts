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
      description: 'The MCP tools.',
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
    // Phase 3 (review mode and export), reviewed
    {
      op: 'upsertContract',
      method: 'GET',
      endpoint: '/ws',
      fields: [
        'changesets: ChangeSetInfo[]',
        'accept: ids?',
        'exportRequest: png | svg | excalidraw',
        'setPosition: Position',
      ],
      mode: 'merge',
    },
    {
      op: 'upsertScreen',
      name: 'Board',
      elements: ['reviewBar', 'exportMenu'],
    },
    {
      op: 'upsertFunction',
      name: 'ReviewBar',
      file: 'packages/web/src/panels/ReviewBar.tsx',
      description: 'Latest unreviewed change set, ‹ › through touched cards, Accept all.',
    },
    {
      op: 'upsertFunction',
      name: 'renderBoardFile',
      file: 'packages/web/src/canvas/exporter.ts',
      description: "PNG / SVG / .excalidraw with Excalidraw's own exporters; answers export:request.",
    },
    {
      op: 'upsertRule',
      text: 'PNG and SVG exports need an open board tab; Markdown works anywhere',
      condition: "format !== 'md' && !tabOpen → UNAVAILABLE (503)",
      affects: ['Board.exportMenu'],
    },
    {
      op: 'addDecision',
      text: 'The browser draws exports, not the server',
      reason: 'One renderer, so files match the canvas; no headless browser dependency.',
      by: 'ai',
    },
    { op: 'link', from: 'GET /ws.changesets', to: 'Board.reviewBar', type: 'displays' },
    { op: 'link', from: 'Board.reviewBar', to: 'ReviewBar', type: 'calls' },
    { op: 'link', from: 'Board.exportMenu', to: 'renderBoardFile', type: 'calls' },
    { op: 'link', from: 'ReviewBar', to: 'useApp', type: 'uses' },
    { op: 'link', from: 'renderBoardFile', to: 'GET /ws', type: 'uses' },
    {
      op: 'answerNote',
      noteId: 'n1',
      answer: 'Done in Phase 3. Turn on Review mode to see this change set.',
    },
    // Phase 4 (code awareness), reviewed
    {
      op: 'upsertContract',
      method: 'GET',
      endpoint: '/ws',
      fields: ['codeStatus: CodeStatus'],
    },
    {
      op: 'upsertContract',
      method: 'POST',
      endpoint: '/mcp',
      fields: ['jsonrpc: "2.0"', 'method: string', 'params: object?'],
      description:
        'MCP Streamable HTTP: 21 tools (sync_from_code, update_card new), one session per agent. `logicboard mcp` bridges stdio here.',
    },
    { op: 'upsertScreen', name: 'Board', elements: ['codeSection'] },
    {
      op: 'upsertFunction',
      name: 'declarationLine',
      file: 'packages/core/src/code/symbols.ts',
      description: 'Line patterns for TS/JS, Dart, Kotlin, Swift, Python: where a symbol is declared.',
    },
    {
      op: 'upsertFunction',
      name: 'CodeIndex',
      file: 'packages/server/src/code.ts',
      description: 'Re-checks Function cards when cards or their folders change; sends code:status.',
    },
    {
      op: 'upsertFunction',
      name: 'syncFromCode',
      file: 'packages/server/src/sync.ts',
      description: 'Changed files (git) → proposals: card fixes, renames, new exports, contract fields.',
    },
    {
      op: 'upsertRule',
      text: 'sync_from_code only proposes; the agent applies inside its change set',
      condition: 'readOnlyHint: true',
    },
    {
      op: 'addDecision',
      text: 'Scan code with line patterns, not parsers',
      reason:
        'No language toolchains as dependencies; finding declarations in 5 languages is enough to keep cards true.',
      by: 'ai',
    },
    { op: 'link', from: 'GET /ws.codeStatus', to: 'Board.codeSection', type: 'displays' },
    { op: 'link', from: 'Board.codeSection', to: 'Inspector', type: 'calls' },
    { op: 'link', from: 'CodeIndex', to: 'BoardStore', type: 'uses' },
    { op: 'link', from: 'syncFromCode', to: 'BoardStore', type: 'uses' },
    // Phase 5 (team mode), reviewed
    {
      op: 'upsertContract',
      method: 'POST',
      endpoint: '/mcp',
      fields: ['jsonrpc: "2.0"', 'method: string', 'params: object?', 'authorization: Bearer?'],
      description:
        'MCP Streamable HTTP: 22 tools (search new, create_board templates), one session per agent. In team mode remote agents send the token.',
    },
    {
      op: 'upsertContract',
      method: 'GET',
      endpoint: '/api/search',
      fields: ['q: string', 'hits: SearchHit[]'],
      description: 'Cards, rows and notes on every board that contain q.',
    },
    { op: 'upsertContract', method: 'GET', endpoint: '/ws', fields: ['presence: Peer[]'] },
    { op: 'upsertState', name: 'useApp', keys: ['peers: Peer[]', 'myName: string'] },
    { op: 'upsertScreen', name: 'Board', elements: ['people', 'searchResults', 'templatePicker'] },
    {
      op: 'upsertFunction',
      name: 'registerAuth',
      file: 'packages/server/src/auth.ts',
      description:
        'Team token on every page, API call, WebSocket and MCP request; ?token= link sets a cookie.',
    },
    {
      op: 'upsertFunction',
      name: 'searchBoards',
      file: 'packages/core/src/search.ts',
      description: 'In-memory substring search over every board; card names first.',
    },
    {
      op: 'upsertFunction',
      name: 'People',
      file: 'packages/web/src/panels/TopBar.tsx',
      description: 'Avatars of everyone on the board; click your own to set your name.',
    },
    {
      op: 'upsertRule',
      text: 'Listening beyond this machine needs a team token',
      condition: '!isLoopback(host) && !token → refuse to start',
    },
    {
      op: 'addDecision',
      text: 'One shared token per team, no accounts',
      reason: 'Self-hosted and small teams: a link to share is enough; accounts and roles can come later.',
      by: 'ai',
    },
    { op: 'link', from: 'GET /ws.presence', to: 'Board.people', type: 'displays' },
    { op: 'link', from: 'GET /api/search.hits', to: 'Board.searchResults', type: 'displays' },
    { op: 'link', from: 'Board.people', to: 'People', type: 'calls' },
    { op: 'link', from: 'Board.searchResults', to: 'searchBoards', type: 'calls' },
    { op: 'link', from: 'People', to: 'useApp', type: 'uses' },
    { op: 'link', from: 'searchBoards', to: 'GET /api/search', type: 'uses' },
    { op: 'link', from: 'registerAuth', to: 'POST /mcp', type: 'uses' },
    // Phase 6 (reviewed).
    {
      op: 'upsertContract',
      method: 'GET',
      endpoint: '/ws',
      fields: ['reject: ids?'],
    },
    { op: 'upsertScreen', name: 'Board', elements: ['rejectButton', 'copyAsPrompt', 'screenshot'] },
    {
      op: 'upsertFunction',
      name: 'boardToPrompt',
      file: 'packages/core/src/export/prompt.ts',
      description: 'The board as plain text for any AI chat: contracts, screens, rules, links as sentences.',
    },
    {
      op: 'upsertFunction',
      name: 'rejectPlan',
      file: 'packages/core/src/ops/reject.ts',
      description: 'Last reviewed state of each item, from the change sets; new items go away.',
    },
    {
      op: 'upsertFunction',
      name: 'attachScreenshot',
      file: 'packages/web/src/state/screenshots.ts',
      description: 'Uploads to assets/ and points the Screen card at it; paste with the card selected.',
    },
    {
      op: 'upsertRule',
      text: 'Reject restores exactly what was reviewed before the AI change',
      condition: "first clean `before`, walking the item's ops back",
      affects: ['Board.rejectButton'],
    },
    {
      op: 'addDecision',
      text: 'Board history waits for the server database (Phase 7)',
      reason: 'Boards move to the server; versions saved there replace git as the source of history.',
      by: 'ai',
    },
    { op: 'link', from: 'Board.rejectButton', to: 'rejectPlan', type: 'calls' },
    { op: 'link', from: 'Board.copyAsPrompt', to: 'boardToPrompt', type: 'calls' },
    { op: 'link', from: 'Board.screenshot', to: 'attachScreenshot', type: 'calls' },
    { op: 'link', from: 'rejectPlan', to: 'BoardStore', type: 'uses' },
    { op: 'link', from: 'rejectPlan', to: 'GET /ws', type: 'uses' },
  ],
  // Phase 7 as the AI change set it was, so this board opens ready for review mode.
  change: {
    title: 'Phase 7: accounts, teams, invites, history',
    client: 'claude-code',
    ops: [
      {
        op: 'upsertContract',
        method: 'POST',
        endpoint: '/api/auth/signup',
        fields: ['email: string', 'name: string', 'password: string', 'invite?: string'],
        description: 'First account is the admin; an invite link joins its team.',
      },
      {
        op: 'upsertContract',
        method: 'POST',
        endpoint: '/api/team/invites',
        fields: ['email?: string', 'role: owner | member', 'url: string'],
        description: 'Invite link: 7 days, one use, optionally for one email.',
      },
      {
        op: 'upsertContract',
        method: 'GET',
        endpoint: '/api/boards/:id/history',
        fields: ['versions: {rev, at}[]'],
      },
      { op: 'upsertScreen', name: 'Board', elements: ['teamSwitcher', 'historySlider'] },
      { op: 'upsertScreen', name: 'SignIn', elements: ['email', 'password', 'inviteBanner'] },
      {
        op: 'upsertState',
        name: 'database',
        keys: [
          'users',
          'teams',
          'memberships',
          'invites',
          'sessions',
          'api_tokens',
          'documents',
          'document_versions',
        ],
      },
      {
        op: 'upsertFunction',
        name: 'registerAccounts',
        file: 'packages/server/src/accounts/http.ts',
        description: "Every API, WebSocket and MCP request → a person and one of their teams' boards.",
      },
      {
        op: 'upsertFunction',
        name: 'SqliteBackend',
        file: 'packages/server/src/accounts/db.ts',
        description: "A team's .logicboard/ in the database, with a version per save.",
      },
      {
        op: 'upsertFunction',
        name: 'login',
        file: 'packages/server/src/credentials.ts',
        description: 'logicboard login: code in the terminal, approve in the browser, token saved.',
      },
      {
        op: 'upsertRule',
        text: "Members see only their own teams' boards",
        condition: 'membership(user, team) required on every request',
        affects: ['Board.teamSwitcher'],
      },
      {
        op: 'upsertRule',
        text: 'The last owner cannot leave or step down',
      },
      {
        op: 'addDecision',
        text: 'SQLite built into Node, one file per server',
        reason: 'No new dependency and easy backups; Postgres can come behind the same StoreBackend.',
        by: 'ai',
      },
      {
        op: 'addDecision',
        text: 'Invite and reset links instead of email',
        reason: 'No mail server to set up; owners share links in Slack or WhatsApp.',
        by: 'ai',
      },
      { op: 'link', from: 'POST /api/auth/signup.invite', to: 'SignIn.inviteBanner', type: 'displays' },
      {
        op: 'link',
        from: 'GET /api/boards/:id/history.versions',
        to: 'Board.historySlider',
        type: 'displays',
      },
      { op: 'link', from: 'registerAccounts', to: 'database', type: 'uses' },
      { op: 'link', from: 'SqliteBackend', to: 'database', type: 'uses' },
      { op: 'link', from: 'registerAccounts', to: 'POST /api/team/invites', type: 'uses' },
    ],
  },
};

/** Apply a sample to an existing board: the base as the person, then the AI change set. */
export async function applySample(store: BoardStore, boardId: string, sample: SampleBoard): Promise<void> {
  await store.apply(boardId, 'human', sample.base);
  if (!sample.change) return;
  const { changeset } = store.beginChangeset(boardId, sample.change.title, sample.change.client);
  await store.apply(boardId, 'ai', sample.change.ops);
  store.endChangeset(changeset.id);
}
