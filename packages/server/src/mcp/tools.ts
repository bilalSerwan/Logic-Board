import {
  AddDecisionInput,
  AddNoteInput,
  AnswerNoteInput,
  BoardRefs,
  LinkInput,
  LogicBoardError,
  TEMPLATES,
  TEMPLATE_NAMES,
  searchBoards,
  RemoveCardInput,
  UnlinkInput,
  UpdateCardInput,
  UpsertContractInput,
  UpsertFunctionInput,
  UpsertRuleInput,
  UpsertScreenInput,
  UpsertStateInput,
  VERSION,
  boardSummary,
  cardLabel,
  describeCodeStatus,
  slugify,
  splitRef,
  type Board,
  type BoardOpInput,
  type BoardStore,
  type ChangeSetSummary,
  type OpResult,
} from '@logicboard/core';
import { McpServer } from '@modelcontextprotocol/sdk/server/mcp.js';
import type { CallToolResult } from '@modelcontextprotocol/sdk/types.js';
import { z } from 'zod';
import type { CodeIndex } from '../code.js';
import { EXPORT_FORMATS, exportBoard, type Renderer } from '../export.js';
import { RawElementInput, toExcalidraw } from './raw.js';
import { syncFromCode, syncText } from '../sync.js';

export interface McpContext {
  store: BoardStore;
  /** Base URL of the running app, for "open in browser" hints. */
  url?: () => string | undefined;
  /** Called after a tool created the .logicboard/ workspace (starts the file watcher). */
  onWorkspaceCreated?: () => Promise<void>;
  /** Draws PNG / SVG / .excalidraw in an open browser tab. */
  render?: Renderer;
  /** Function cards checked against the code, for warnings in get_board. */
  code?: CodeIndex;
  /** Account server: the signed-in person, credited on change sets. */
  person?: string;
}

export const SERVER_INSTRUCTIONS = `LogicBoard is a whiteboard with one board per feature. The person reviews your work there visually instead of reading long text.
Workflow: list_boards → get_board (summary) → begin_changeset → upsert_contract / upsert_screen / upsert_rule / upsert_function / upsert_state / link / add_note → end_changeset, then tell the person to open the board in Review mode. After changing code, run sync_from_code and apply the proposals that are right, so Function cards keep pointing at real code.
Upserts match existing cards (contract by method+endpoint, screen/state by name, function by file+symbol), so calling them again updates instead of duplicating. Refer to cards by id ("s1.subtitleLabel") or by name ("Home.subtitleLabel"). Put open questions for the person in add_note instead of guessing.`;

const boardIdParam = z
  .string()
  .min(1)
  .describe('Board id from list_boards or create_board, e.g. "visa-auto-renew" (the title also works).');

type Shape = Record<string, z.ZodType>;

function text(t: string, structured?: Record<string, unknown>): CallToolResult {
  return { content: [{ type: 'text', text: t }], ...(structured ? { structuredContent: structured } : {}) };
}

function failure(err: unknown): CallToolResult {
  const message =
    err instanceof LogicBoardError
      ? `${err.code}: ${err.message}`
      : `Error: ${err instanceof Error ? err.message : String(err)}`;
  return { content: [{ type: 'text', text: message }], isError: true };
}

/** Accept a board id, a title, or something that slugifies to an id. */
export function resolveBoardId(store: BoardStore, input: string): string {
  const raw = input.trim();
  if (store.has(raw)) return raw;
  const list = store.list();
  const byTitle = list.find((b) => b.title.toLowerCase() === raw.toLowerCase());
  if (byTitle) return byTitle.id;
  const slug = slugify(raw);
  if (store.has(slug)) return slug;
  const known = list.map((b) => `${b.id} ("${b.title}")`).join(', ') || 'none yet; use create_board';
  throw new LogicBoardError('NOT_FOUND', `Board "${raw}" not found. Boards: ${known}.`);
}

function countUnreviewed(board: Board): number {
  const s = (x: { status?: string | undefined }) =>
    x.status === 'new' || x.status === 'changed' || x.status === 'removed';
  return board.cards.filter(s).length + board.links.filter(s).length + board.notes.filter(s).length;
}

function refLabel(board: Board, ref: string): string {
  const { id, sub } = splitRef(ref);
  const card = board.cards.find((c) => c.id === id);
  if (!card) return ref;
  const name =
    card.type === 'contract' || card.type === 'screen' || card.type === 'state' || card.type === 'function'
      ? cardLabel(card)
      : `${card.type} ${id}`;
  return sub ? `${name}.${sub}` : name;
}

function changesetText(s: ChangeSetSummary): string {
  return s.text;
}

/** All LogicBoard tools on one MCP server. One server instance serves one client session. */
export function createMcpServer(ctx: McpContext): McpServer {
  const { store } = ctx;
  const mcp = new McpServer(
    { name: 'logicboard', title: 'LogicBoard', version: VERSION },
    { instructions: SERVER_INSTRUCTIONS },
  );
  const client = () => mcp.server.getClientVersion()?.name;

  function tool<S extends Shape>(
    name: string,
    title: string,
    description: string,
    shape: S,
    run: (args: z.infer<z.ZodObject<S>>) => Promise<CallToolResult> | CallToolResult,
    annotations: { readOnlyHint?: boolean; destructiveHint?: boolean; idempotentHint?: boolean } = {},
  ) {
    mcp.registerTool(
      name,
      { title, description, inputSchema: shape, annotations: { openWorldHint: false, ...annotations } },
      (async (args: z.infer<z.ZodObject<S>>) => {
        try {
          return await run(args);
        } catch (err) {
          return failure(err);
        }
      }) as never,
    );
  }

  /** Run one board operation as the AI and describe the result. */
  async function write(
    boardId: string,
    op: BoardOpInput,
    extra: (r: OpResult) => Record<string, unknown> = () => ({}),
  ) {
    const id = resolveBoardId(store, boardId);
    const res = await store.apply(id, 'ai', [op], {
      ...(client() ? { client: client()! } : {}),
      ...(ctx.person ? { person: ctx.person } : {}),
    });
    const r = res.results[0]!;
    const structured = {
      boardId: id,
      ...(r.cardId ? { cardId: r.cardId } : {}),
      ...(r.noteId ? { noteId: r.noteId } : {}),
      ...(r.linkId ? { linkId: r.linkId } : {}),
      ...(r.created !== undefined ? { created: r.created } : {}),
      ...extra(r),
      ...(res.changesetId ? { changesetId: res.changesetId } : {}),
      rev: res.rev,
    };
    return text(`${r.message}.`, structured);
  }

  // ---- reading --------------------------------------------------------------------

  tool(
    'list_boards',
    'List boards',
    'Use first, to find the board for the feature you are working on. Returns every board with its id, title, open note count and how many items are waiting for review. Example result: "visa-auto-renew: Visa Card Auto Renew (2 open notes, 5 to review)".',
    {},
    () => {
      const boards = store
        .list()
        .filter((b) => !b.error)
        .map((b) => {
          const { board } = store.get(b.id);
          const openNotes = board.notes.filter((n) => !n.resolved && n.status !== 'removed').length;
          return {
            id: b.id,
            title: b.title,
            updatedAt: b.updatedAt,
            archived: b.archived,
            openNotes,
            unreviewed: countUnreviewed(board),
          };
        });
      const lines = boards.map(
        (b) =>
          `${b.id}: ${b.title}${b.archived ? ' [archived]' : ''} (${b.openNotes} open notes, ${b.unreviewed} to review)`,
      );
      return text(lines.length ? lines.join('\n') : 'No boards yet. Create one with create_board.', {
        boards,
      });
    },
    { readOnlyHint: true },
  );

  tool(
    'search',
    'Search all boards',
    'Use to find where something already lives before adding it: an endpoint, field, screen element, function, file, rule or note, on any board. Plain text, case-insensitive. Example: {"query": "homeSubtitle"} → "visa-auto-renew › GET /home (contract) c1: homeSubtitle: string?".',
    {
      query: z
        .string()
        .min(1)
        .max(200)
        .describe('Text to look for, e.g. "homeSubtitle", "/cards", "FL-1234".'),
      boardId: boardIdParam.optional().describe('Only this board. Omit to search every board.'),
    },
    ({ query, boardId }) => {
      const ids = boardId
        ? [resolveBoardId(store, boardId)]
        : store
            .list()
            .filter((b) => !b.error)
            .map((b) => b.id);
      const hits = searchBoards(
        ids.map((id) => ({ id, board: store.get(id).board })),
        query,
      );
      const lines = hits.map(
        (h) =>
          `${h.boardId} › ${h.kind === 'board' ? h.label : `${h.label} (${h.kind}) ${h.itemId}`}${h.match === h.label ? '' : `: ${h.match}`}`,
      );
      return text(lines.length ? lines.join('\n') : `Nothing matches "${query}".`, { hits });
    },
    { readOnlyHint: true },
  );

  tool(
    'get_board',
    'Read a board',
    'Use before changing a board, to see what is on it. format "summary" (default) is a compact text view with card ids (c1, s1, r1…) you can use in later calls. "json" returns the full board. Example summary line: "Contracts: c1 GET /home [NEW] → homeTitle:string, homeSubtitle:string?".',
    {
      boardId: boardIdParam,
      format: z
        .enum(['summary', 'json', 'png'])
        .default('summary')
        .describe(
          '"summary" (default), "json", or "png" (a picture of the board; needs the board open in a browser).',
        ),
    },
    async ({ boardId, format }) => {
      const id = resolveBoardId(store, boardId);
      const { board, rev } = store.get(id);
      if (format === 'png') {
        const r = await exportBoard(store, id, 'png', ctx.render);
        return {
          content: [
            { type: 'image', data: r.data.toString('base64'), mimeType: 'image/png' },
            { type: 'text', text: `Board ${id} as drawn in the browser (also saved to ${r.path}).` },
          ],
          structuredContent: { boardId: id, rev, path: r.path },
        };
      }
      const symbols = ctx.code ? await ctx.code.get(id) : undefined;
      if (format === 'json') return text(JSON.stringify(board, null, 2), { board, rev, code: symbols });
      const problems = symbols ? describeCodeStatus(board, symbols) : [];
      const summary = problems.length
        ? `${boardSummary(board)}\n\nCode check (fix the cards with update_card, or run sync_from_code):\n${problems.map((p) => `- ${p}`).join('\n')}`
        : boardSummary(board);
      return text(summary, {
        boardId: id,
        rev,
        cards: board.cards.length,
        notes: board.notes.length,
      });
    },
    { readOnlyHint: true },
  );

  tool(
    'get_open_notes',
    'Open notes for the AI',
    'Use at the start of a task: notes the person left for you (assignee "ai", not resolved), with the card each one is about. Answer them with answer_note. Without boardId, covers every board.',
    { boardId: boardIdParam.optional() },
    ({ boardId }) => {
      const ids = boardId
        ? [resolveBoardId(store, boardId)]
        : store
            .list()
            .filter((b) => !b.error)
            .map((b) => b.id);
      const notes = ids.flatMap((id) => {
        const { board } = store.get(id);
        return board.notes
          .filter((n) => n.assignee === 'ai' && !n.resolved && n.status !== 'removed')
          .map((n) => ({
            boardId: id,
            noteId: n.id,
            text: n.text,
            ...(n.on ? { on: n.on, onLabel: refLabel(board, n.on) } : {}),
          }));
      });
      const lines = notes.map(
        (n) => `${n.boardId} ${n.noteId}${n.onLabel ? ` on ${n.onLabel}` : ''}: "${n.text}"`,
      );
      return text(lines.length ? lines.join('\n') : 'No open notes for the AI.', { notes });
    },
    { readOnlyHint: true },
  );

  // ---- boards and change sets ----------------------------------------------------------

  tool(
    'create_board',
    'Create a board',
    'Use when no board exists for the feature yet (check list_boards first). One board per feature. If a board with the same name exists, it is returned instead of a duplicate. Example: {"title": "Visa Card Auto Renew", "refs": {"jira": "FL-1234", "branch": "feature/visa-auto-renew"}}.',
    {
      title: z.string().min(1).max(120).describe('Feature name, e.g. "Visa Card Auto Renew".'),
      template: z
        .enum(TEMPLATE_NAMES)
        .default('blank')
        .describe(
          'Starting skeleton: "blank"; "api-screen" (endpoint, screen, state, rule); "bug" (where, expected, steps); "refactor" (before, after, rule). Rename the placeholder cards and work through the open notes.',
        ),
      refs: BoardRefs.optional().describe('Optional Jira key, git branch and PR URL.'),
    },
    async ({ title, refs, template }) => {
      if (!(await store.exists())) {
        await store.init();
        await ctx.onWorkspaceCreated?.();
      }
      const slug = slugify(title);
      if (store.has(slug)) {
        return text(`Board "${slug}" already exists; using it.`, { boardId: slug, created: false });
      }
      const board = await store.create({ title, ...(refs ? { refs } : {}) });
      const ops = TEMPLATES[template].ops;
      if (ops.length) await store.apply(board.id, 'human', ops);
      const url = ctx.url?.();
      const from = ops.length
        ? ` from the "${template}" template; call get_board to see the placeholders`
        : '';
      return text(`Created board ${board.id}${from}.${url ? ` Open ${url}/b/${board.id}` : ''}`, {
        boardId: board.id,
        created: true,
        template,
      });
    },
  );

  tool(
    'begin_changeset',
    'Start a change set',
    'Use at the start of each task that changes a board, with a short title of what you are about to do. Everything you write until end_changeset is grouped, so the person can review it as one change. If one is still open on the board, it is ended first. Example: {"boardId": "visa-auto-renew", "title": "Add home subtitle"}.',
    {
      boardId: boardIdParam,
      title: z.string().min(1).max(120).describe('What this change does, e.g. "Add home subtitle".'),
    },
    ({ boardId, title }) => {
      const id = resolveBoardId(store, boardId);
      const { changeset, previous } = store.beginChangeset(id, title, client(), ctx.person);
      return text(
        `Started change set ${changeset.id}.${previous ? ` Ended the previous one first: ${changesetText(previous)}` : ''}`,
        { changesetId: changeset.id, ...(previous ? { previous } : {}) },
      );
    },
  );

  tool(
    'end_changeset',
    'End a change set',
    'Use when your task is done. Returns a short summary of what changed (counts and touched cards). Include that summary in your final reply and ask the person to review the board.',
    { changesetId: z.string().min(1).describe('Id returned by begin_changeset or by any write.') },
    ({ changesetId }) => {
      const summary = store.endChangeset(changesetId);
      // FR-15: notes the person left for the agent should not be forgotten at the end of a task.
      const open = store.has(summary.boardId)
        ? store.get(summary.boardId).board.notes.filter((n) => n.assignee === 'ai' && !n.resolved)
        : [];
      const reminder = open.length
        ? `\n\nStill open for you (answer with answer_note): ${open.map((n) => `${n.id} "${n.text}"`).join('; ')}`
        : '';
      return text(changesetText(summary) + reminder, { ...summary, openNotesForAi: open.map((n) => n.id) });
    },
  );

  // ---- cards ---------------------------------------------------------------------------

  tool(
    'upsert_contract',
    'Add or update an API contract',
    'Use for a backend endpoint and its response fields. Matches an existing card by method + endpoint, so call it again to add or change fields. Field shorthand: "name: type", trailing "?" for nullable. mode "merge" (default) keeps fields you leave out; "replace" marks them removed. Returns the field diff. Example: {"boardId": "visa-auto-renew", "method": "GET", "endpoint": "/home", "fields": ["homeTitle: string", "homeSubtitle: string?"]}.',
    { boardId: boardIdParam, ...UpsertContractInput.shape },
    ({ boardId, ...input }) =>
      write(boardId, { op: 'upsertContract', ...input }, (r) => ({ fieldDiff: r.diff })),
    { idempotentHint: true },
  );

  tool(
    'upsert_screen',
    'Add or update a screen',
    'Use for a UI screen and the elements on it that show data or react to logic. Matches by screen name. Example: {"boardId": "visa-auto-renew", "name": "Home", "elements": ["titleLabel", "subtitleLabel", "renewToggle"]}.',
    {
      boardId: boardIdParam,
      ...UpsertScreenInput.omit({ screenshot: true }).shape,
      screenshotPath: UpsertScreenInput.shape.screenshot,
    },
    ({ boardId, screenshotPath, ...input }) =>
      write(
        boardId,
        { op: 'upsertScreen', ...input, ...(screenshotPath ? { screenshot: screenshotPath } : {}) },
        (r) => ({ elementDiff: r.diff }),
      ),
    { idempotentHint: true },
  );

  tool(
    'upsert_rule',
    'Add or update a logic rule',
    'Use for a piece of business or UI logic in plain words, with the code condition and the screen elements it controls ("decides" arrows are drawn for you). Matches by id, or else by exact text. Example: {"boardId": "visa-auto-renew", "text": "Show subtitle only when auto-renew is ON", "condition": "card.autoRenew === true", "affects": ["Home.subtitleLabel"]}.',
    { boardId: boardIdParam, ...UpsertRuleInput.shape },
    ({ boardId, ...input }) =>
      write(boardId, { op: 'upsertRule', ...input }, (r) => ({ links: r.links ?? [] })),
    { idempotentHint: true },
  );

  tool(
    'upsert_function',
    'Add or update a function',
    'Use for a hook, function or component that holds the logic. Matches by file + symbol (symbol defaults to name). The person can double-click it to open the file. Example: {"boardId": "visa-auto-renew", "name": "useHomeHeader", "file": "src/features/home/useHomeHeader.ts", "line": 12}.',
    { boardId: boardIdParam, ...UpsertFunctionInput.shape },
    ({ boardId, ...input }) => write(boardId, { op: 'upsertFunction', ...input }),
    { idempotentHint: true },
  );

  tool(
    'upsert_state',
    'Add or update app state',
    'Use for a store, context or state slice and its keys. Matches by name. Example: {"boardId": "visa-auto-renew", "name": "cardStore", "keys": ["autoRenew: boolean", "expiresAt: Date"]}.',
    { boardId: boardIdParam, ...UpsertStateInput.shape },
    ({ boardId, ...input }) => write(boardId, { op: 'upsertState', ...input }, (r) => ({ keyDiff: r.diff })),
    { idempotentHint: true },
  );

  tool(
    'add_decision',
    'Record a decision',
    'Use when you or the person chose between options, so the reason is kept. Example: {"boardId": "visa-auto-renew", "text": "Hide the subtitle instead of removing it", "reason": "Keeps the header height stable"}.',
    { boardId: boardIdParam, ...AddDecisionInput.shape },
    ({ boardId, ...input }) => write(boardId, { op: 'addDecision', ...input }),
  );

  tool(
    'add_note',
    'Add a note or question',
    'Use for an open question, edge case or TODO instead of guessing. assignee "human" (default) asks the person; "ai" leaves a task for an agent. Attach it to a card or row with "on". Example: {"boardId": "visa-auto-renew", "text": "Hide the subtitle when the card is expired?", "on": "Home.subtitleLabel"}.',
    { boardId: boardIdParam, ...AddNoteInput.shape },
    ({ boardId, ...input }) => write(boardId, { op: 'addNote', ...input }),
  );

  tool(
    'sync_from_code',
    'Compare the board with the code',
    'Use after changing code, or when get_board reports code problems. Scans the files changed on this branch (or the files you pass) and proposes board updates: Function cards whose symbol moved, changed line or was renamed, new exported functions, and data-type fields that differ from a contract (HomeResponse ↔ GET /home). Read-only: apply the proposals you agree with using update_card / upsert_function / upsert_contract inside your change set.',
    {
      boardId: boardIdParam,
      files: z
        .array(z.string())
        .max(200)
        .optional()
        .describe('Repo-relative files to scan. Default: changed on this branch plus uncommitted (git).'),
    },
    async ({ boardId, files }) => {
      const id = resolveBoardId(store, boardId);
      const r = await syncFromCode(store, id, files);
      return text(syncText(r), { ...r });
    },
    { readOnlyHint: true },
  );

  tool(
    'answer_note',
    'Answer a note',
    'Use to answer a note (see get_open_notes) and, by default, mark it resolved. Example: {"boardId": "visa-auto-renew", "noteId": "n2", "answer": "Yes: hidden when expiresAt < now (rule r2)"}.',
    { boardId: boardIdParam, ...AnswerNoteInput.shape },
    ({ boardId, ...input }) => write(boardId, { op: 'answerNote', ...input }),
  );

  tool(
    'link',
    'Draw a link',
    'Use to connect cards or rows with an arrow. Types and direction: displays = contract field → screen element; calls = screen → function; uses = function → contract or state; decides = rule → screen element (upsert_rule does this for you); note-on = note → card. An identical link returns the existing id. Example: {"boardId": "visa-auto-renew", "from": "GET /home.homeSubtitle", "to": "Home.subtitleLabel", "type": "displays"}.',
    { boardId: boardIdParam, ...LinkInput.shape },
    ({ boardId, ...input }) => write(boardId, { op: 'link', ...input }),
    { idempotentHint: true },
  );

  tool(
    'unlink',
    'Remove a link',
    'Use to remove a wrong arrow, by its link id (see get_board format "json", or the id returned by link).',
    { boardId: boardIdParam, ...UnlinkInput.shape },
    ({ boardId, ...input }) => write(boardId, { op: 'unlink', ...input }),
    { destructiveHint: true },
  );

  tool(
    'update_card',
    'Change properties of a card',
    'Use to change a card\'s own properties without re-sending all of it: a Function card\'s file, symbol or line after code moved (sync_from_code proposes these), a contract\'s description, a decision\'s reason. Rows (fields, elements, keys) still go through the upsert tools. renames moves links along when a row is renamed. Example: {"boardId": "visa-auto-renew", "cardId": "f1", "patch": {"file": "src/features/home/header.ts", "line": 12}}.',
    { boardId: boardIdParam, ...UpdateCardInput.shape },
    ({ boardId, ...input }) => write(boardId, { op: 'updateCard', ...input }),
    { idempotentHint: true },
  );

  tool(
    'remove_card',
    'Remove a card',
    'Use when a card no longer applies. It stays on the board marked REMOVED until the person reviews the change; a card you created in this change set is deleted right away. Example: {"boardId": "visa-auto-renew", "cardId": "GET /legacy-home", "reason": "Replaced by GET /home"}.',
    { boardId: boardIdParam, ...RemoveCardInput.shape },
    ({ boardId, ...input }) => write(boardId, { op: 'removeCard', ...input }),
    { destructiveHint: true },
  );

  // ---- free drawing and export --------------------------------------------------------

  tool(
    'draw_raw',
    'Draw free shapes',
    'Escape hatch for sketches that no card type fits (e.g. a flow drawn with boxes and arrows). Shapes go to the free-drawing layer; prefer the typed cards. Example: {"boardId": "visa-auto-renew", "elements": [{"type": "rectangle", "x": 0, "y": 600, "text": "Retry flow"}, {"type": "arrow", "x": 160, "y": 640, "width": 120}]}.',
    { boardId: boardIdParam, elements: z.array(RawElementInput).min(1).max(200) },
    ({ boardId, elements }) => {
      const id = resolveBoardId(store, boardId);
      const created = elements.flatMap(toExcalidraw);
      const { layout } = store.get(id);
      const entry = store.setFree(id, { elements: [...layout.free, ...created] });
      const ids = created.map((e) => String(e.id));
      return text(`Drew ${ids.length} element(s) on ${id}.`, {
        boardId: id,
        elementIds: ids,
        rev: entry.rev,
      });
    },
  );

  tool(
    'export_board',
    'Export a board',
    'Use to share a board outside LogicBoard. "md" writes a Markdown spec (good for PR descriptions) and works anywhere. "prompt" returns a plain-text block describing the feature, to paste into another AI tool or chat. "png", "svg" and "excalidraw" (cards and drawings, editable in Excalidraw) are drawn by the board open in the browser, exactly as it looks. Writes to .logicboard/exports/ and returns the file path.',
    {
      boardId: boardIdParam,
      format: z.enum(EXPORT_FORMATS).describe('"md", "prompt", "png", "svg" or "excalidraw".'),
    },
    async ({ boardId, format }) => {
      const id = resolveBoardId(store, boardId);
      const r = await exportBoard(store, id, format, ctx.render);
      const body = format === 'prompt' ? `\n\n${r.data.toString('utf8')}` : '';
      return text(`Wrote ${r.path} (${r.bytes} bytes)${body}`, {
        boardId: id,
        path: r.path,
        format,
        bytes: r.bytes,
      });
    },
  );

  return mcp;
}
