# LogicBoard — Engineering plan (Step 0 draft)

Status: **approved Dec 6, 2026** (defaults accepted for all Step 0 questions; see §0) · Companion to [`DESIGN.md`](./DESIGN.md) · Requirements: [`BRD.md`](./BRD.md), [`BUILD_PROMPT.md`](./BUILD_PROMPT.md)

## 0. Decisions from Step 0 review

1. `layout.json` stores positions and free drawings. A `.excalidraw` file is produced only on export.
2. Screen elements are `{name, description?, status?}` objects. MCP tools also accept plain strings.
3. There is no new `writes` link type: `uses` covers both function → contract and function → state.
4. PNG/SVG export goes through an open browser tab first; headless Playwright is an optional, lazily loaded fallback.
5. Cards marked `removed` are deleted on **Mark all reviewed**.
6. Human edits are saved but get no NEW/CHANGED badges. Only change sets authored by the AI get badges.
7. Contract cards cover HTTP endpoints only for now.
8. The repo stays local for now (no GitHub remote).

## 1. Key architecture decisions

1. **One writer.** Only the HTTP server process (`npx logicboard`) reads and writes `.logicboard/`. `npx logicboard mcp` is a thin **stdio ↔ Streamable HTTP bridge** to `http://127.0.0.1:<port>/mcp`, and it starts the server (detached) if none is running. Two agents and the browser therefore never write files at the same time.
2. **Server discovery.** The server writes `.logicboard/.runtime.json` `{ port, pid, startedAt }`, and this file is gitignored. It tries port 4317 first and the next free port when 4317 is taken, so two repos can run side by side. The bridge reads this file, and if the file is stale it starts a new server.
3. **Meaning vs drawing.** `board.json` holds the meaning. `layout.json` holds positions, pins and free elements. The canvas elements for cards are **generated** from both, and are never stored as card drawings.
4. **Card ↔ elements mapping.** Every generated element carries `customData.lb = { cardId, role: 'frame'|'title'|'row'|'badge'|'icon'|'link', sub? }`. The canvas reads drags and selections back through this tag, so no separate mapping table can drift.
5. **IDs** are short and readable for LLMs: a type prefix plus a per-board counter that is never reused (`c1`, `s1`, `r1`, `f1`, `st1`, `d1`, `n1`, `l1`). This matches the BRD example. **Refs** are `cardId` or `cardId.sub`, split on the *first* dot, so nested field names like `c1.user.address.city` work.
6. **Status lives in `board.json`**, as in the BRD. A diff in a PR therefore shows what changed. **Mark all reviewed** resets every status to `unchanged` and purges cards marked `removed`.
7. **Change sets** store `ops` with `before` / `after` snapshots. These drive the field-level diff (`was: string (not nullable)`) now and accept/reject per op (FR-20) later.
8. **Layout.** elkjs `layered`, direction RIGHT, with `elk.partitioning` giving the 3 lanes. Pinned cards are fixed obstacles: after the ELK pass, unpinned cards that overlap a pinned card are pushed down inside their lane. Positions are **recomputed only when the structure changes** (a card or link is added or removed), not on text edits, so nothing jumps while you read.
9. **Live sync.** The in-memory store applies a write and broadcasts `board:patch` right away. The file write is debounced by 200 ms. The watcher ignores the server's own writes (by content hash), so an external edit or a `git pull` triggers a reload and a `board:snapshot`.
10. **PNG/SVG export** (`get_board png`, `export_board`) is done **by an open browser tab** over WebSocket with Excalidraw's `exportToBlob` / `exportToSvg`. If no tab is open, the server falls back to headless Chromium (Playwright) loading the same web app. The `.excalidraw` and `.md` exports are pure Node. (See question 4.)

## 2. Zod schemas — `packages/core/src/schema.ts`

```ts
import { z } from 'zod';

export const SCHEMA_VERSION = 1 as const;

// ---- primitives -------------------------------------------------------------
export const Slug = z.string().regex(/^[a-z0-9]+(?:-[a-z0-9]+)*$/, 'lowercase-kebab-case, e.g. "visa-auto-renew"');
export const CardId = z.string().regex(/^(c|s|r|f|st|d)\d+$/, 'card id like "c1", "s2", "st1"');
export const NoteId = z.string().regex(/^n\d+$/);
export const LinkId = z.string().regex(/^l\d+$/);
/** "c1" or "c1.homeTitle" / "s1.subtitleLabel" — split on the FIRST dot. */
export const Ref = z.string().regex(/^(c|s|r|f|st|d|n)\d+(\..+)?$/, 'ref like "c1" or "c1.fieldName"');
export const SubName = z.string().min(1).max(80).regex(/^\S+$/, 'no spaces');
export const IsoDateTime = z.iso.datetime({ offset: true }); // Zod 4 syntax
export const IsoDate = z.string().regex(/^\d{4}-\d{2}-\d{2}$/);

export const Status = z.enum(['new', 'changed', 'removed', 'unchanged']);
export const Author = z.enum(['ai', 'human']);
export const HttpMethod = z.enum(['GET', 'POST', 'PUT', 'PATCH', 'DELETE', 'HEAD', 'OPTIONS']);
export const LinkType = z.enum(['displays', 'calls', 'uses', 'decides', 'note-on']);

// ---- card parts -------------------------------------------------------------
export const Field = z.object({
  name: z.string().min(1).max(120),          // may contain dots for nested paths
  type: z.string().min(1).max(120),          // free type expression: "string", "Card[]", "'ON'|'OFF'"
  nullable: z.boolean().default(false),
  description: z.string().max(500).optional(),
  status: Status.optional(),
});
export const ScreenElement = z.object({      // refinement: objects (not bare strings) so rows can carry a badge
  name: SubName,
  description: z.string().max(300).optional(),
  status: Status.optional(),
});
export const StateKey = z.object({ name: SubName, type: z.string().max(120).optional(), status: Status.optional() });

const base = { id: CardId, status: Status.optional() };

// ---- cards ------------------------------------------------------------------
export const ContractCard = z.object({ ...base, type: z.literal('contract'),
  method: HttpMethod, endpoint: z.string().regex(/^\//, 'endpoint starts with "/"'),
  fields: z.array(Field), description: z.string().max(1000).optional() });
export const ScreenCard = z.object({ ...base, type: z.literal('screen'),
  name: z.string().min(1).max(80), elements: z.array(ScreenElement),
  screenshot: z.string().optional() /* path relative to the board's assets/ */ });
export const RuleCard = z.object({ ...base, type: z.literal('rule'),
  text: z.string().min(1).max(300), condition: z.string().max(300).optional(),
  affects: z.array(Ref).default([]) });
export const FunctionCard = z.object({ ...base, type: z.literal('function'),
  name: z.string().min(1).max(120), file: z.string().min(1) /* repo-relative */,
  symbol: z.string().min(1), line: z.number().int().positive().optional(),
  description: z.string().max(500).optional() });
export const StateCard = z.object({ ...base, type: z.literal('state'),
  name: z.string().min(1).max(120), keys: z.array(StateKey) });
export const DecisionCard = z.object({ ...base, type: z.literal('decision'),
  text: z.string().min(1).max(300), reason: z.string().min(1).max(1000),
  date: IsoDate, by: z.string().max(80).optional() });

export const Card = z.discriminatedUnion('type',
  [ContractCard, ScreenCard, RuleCard, FunctionCard, StateCard, DecisionCard]);

// ---- links / notes ----------------------------------------------------------
export const Link = z.object({ id: LinkId, from: Ref, to: Ref, type: LinkType, status: Status.optional() });
export const Note = z.object({
  id: NoteId, text: z.string().min(1).max(1000), on: Ref.optional(),
  assignee: Author, resolved: z.boolean().default(false),
  answer: z.string().max(2000).optional(), status: Status.optional(),
});

// ---- board ------------------------------------------------------------------
export const BoardRefs = z.object({
  jira: z.string().optional(), branch: z.string().optional(), pr: z.string().url().optional() });
export const Board = z.object({
  schemaVersion: z.literal(SCHEMA_VERSION),
  id: Slug, title: z.string().min(1).max(120),
  archived: z.boolean().default(false),
  refs: BoardRefs.optional(),
  cards: z.array(Card), links: z.array(Link), notes: z.array(Note),
  seq: z.record(z.string(), z.number().int().nonnegative()).default({}), // last id per prefix; never reused
  updatedAt: IsoDateTime,
});

// ---- layout.json ------------------------------------------------------------
export const Position = z.object({ x: z.number(), y: z.number(),
  w: z.number().positive().optional(), h: z.number().positive().optional(), pinned: z.boolean().default(false) });
export const Layout = z.object({
  schemaVersion: z.literal(SCHEMA_VERSION),
  positions: z.record(z.string() /* CardId | NoteId */, Position),
  free: z.array(z.record(z.string(), z.unknown())), // raw Excalidraw elements; checked loosely (id + type required at runtime)
  files: z.record(z.string() /* Excalidraw fileId */, z.object({ mimeType: z.string(), path: z.string() /* assets/… */ })).default({}),
});

// ---- change sets ------------------------------------------------------------
export const OpTarget = z.enum(['card', 'link', 'note', 'board']);
export const Op = z.discriminatedUnion('op', [
  z.object({ op: z.literal('add'),    target: OpTarget, id: z.string(), after: z.unknown(), at: IsoDateTime }),
  z.object({ op: z.literal('update'), target: OpTarget, id: z.string(), before: z.unknown(), after: z.unknown(), at: IsoDateTime }),
  z.object({ op: z.literal('remove'), target: OpTarget, id: z.string(), before: z.unknown(), reason: z.string().optional(), at: IsoDateTime }),
]);
export const ChangeSet = z.object({
  id: z.string(),                 // "2026-12-06T19-04-12-add-home-fields"
  boardId: Slug, title: z.string().min(1).max(120), author: Author,
  client: z.string().optional(),  // "claude-code", "codex", … from the MCP clientInfo
  startedAt: IsoDateTime, endedAt: IsoDateTime.optional(),
  ops: z.array(Op),
});

// ---- .logicboard/config.json ------------------------------------------------
export const WorkspaceConfig = z.object({
  schemaVersion: z.literal(SCHEMA_VERSION),
  editor: z.enum(['vscode', 'cursor']).default('vscode'),
  port: z.number().int().default(4317),
  theme: z.enum(['system', 'light', 'dark']).default('system'),
});

export type Board = z.infer<typeof Board>; // …and the same for every schema above
```

**Validation rules on top of Zod** (in the store, each with an error an AI can act on):

- `link.from`/`to` must resolve to an existing card, and to a sub-item when one is given. Example error: `"s1.subtitle" not found; Home has elements: titleLabel, subtitleLabel, renewToggle`.
- Link type direction is checked: `displays` contract.field → screen.element; `calls` screen → function; `uses` function → contract|state; `decides` rule → screen|screen.element; `note-on` note → any.
- Natural keys are unique per board: `method + endpoint`, screen `name`, function `file + symbol`, state `name`.

**Stable JSON:** keys are written in schema order (not alphabetical, so `id` and `type` come first). Arrays keep their insertion order, indent is 2 spaces, and every file ends with a newline.

## 3. MCP tools — `packages/server/src/mcp/`

Every tool returns a short text line plus `structuredContent`. All the tools from BUILD_PROMPT §7 are kept. **Refinements are marked with ★.**

| Tool | Input | Returns |
|---|---|---|
| `list_boards` | — | `[{id, title, updatedAt, openNotes, unreviewed}]` |
| `create_board` | `title, template?, refs?` | `boardId` (slug from the title; an existing slug returns the existing board) |
| `get_board` | `boardId, format = 'summary'` (`summary` \| `json` \| `png`) | Summary text with ids (see below) / full JSON / PNG image content |
| `begin_changeset` | `boardId, title` | `changesetId`. ★ If one is already open on the board, it is ended first and its summary is included in the result |
| `upsert_contract` | `boardId, method, endpoint, fields[], description?, ★mode = 'merge'` | `cardId, fieldDiff {added, changed, removed}`. ★ `merge` keeps fields that are not listed; `replace` marks unlisted fields as `removed` |
| `upsert_screen` | `boardId, name, elements[] (string \| {name, description?}), screenshotPath?, ★mode` | `cardId, elementDiff` |
| `upsert_rule` | `boardId, text, condition?, affects[], ★id?` | `cardId` plus the `decides` links it created. ★ Matched by `id`, or else by exact `text` |
| `upsert_function` | `boardId, name, file, symbol?, line?, description?` | `cardId` (`symbol` defaults to `name`) |
| `upsert_state` | `boardId, name, keys[] (string \| {name, type?})` | `cardId` |
| `add_decision` | `boardId, text, reason, by?` | `cardId` (`date` = today) |
| `add_note` | `boardId, text, on?, assignee` | `noteId` |
| `answer_note` | `★boardId, noteId, answer, resolve = true` | ok |
| `link` | `boardId, from, to, type` | `linkId` (an identical link returns the existing id) |
| ★`unlink` | `boardId, linkId` | ok. Without it an agent cannot fix a wrong arrow |
| `remove_card` | `boardId, cardId, reason` | ok. The card is marked `removed` and purged on **Mark all reviewed** |
| `end_changeset` | `changesetId` | Summary: counts + touched cards + "Open LogicBoard → <board> → Review mode" |
| `get_open_notes` | `boardId?` | Notes with `assignee: 'ai'` and `resolved: false`, each with its target's label |
| `export_board` | `boardId, format` (`png` \| `svg` \| `excalidraw` \| `md`) | absolute file path under `.logicboard/exports/` (gitignored) |
| `draw_raw` | `boardId, elements[]` | element ids (go to `layout.free`) |

`affects`, `from`, `to` and `on` accept **ids** (`s1.subtitleLabel`) and also **friendly refs** (`Home.subtitleLabel`, `GET /home.homeSubtitle`). The store resolves friendly refs to ids and gives a "did you mean" hint when it can't. Writes outside a change set auto-open "Untitled AI change". A write with any invalid part is rejected **as a whole**, so the board is never half-updated.

**`get_board` summary** (ids included so the agent can reference them; aim < 2,000 tokens for 40 cards):

```
Board visa-auto-renew: Visa Card Auto Renew  (branch feature/visa-auto-renew · jira FL-1234)
Contracts:
  c1 GET /home → homeTitle:string [NEW], homeSubtitle:string? [NEW], cardStatus:string, renewDate:string? [CHANGED]
State:     st1 cardStore {autoRenew:boolean, expiresAt:Date}
Rules:     r1 "Show subtitle only when auto-renew is ON" (card.autoRenew === true) → s1.subtitleLabel [NEW]
Functions: f1 useHomeHeader() src/features/home/useHomeHeader.ts:12 [NEW]
Screens:   s1 Home [titleLabel, subtitleLabel NEW, renewToggle]
Links:     c1.homeTitle→s1.titleLabel displays · c1.homeSubtitle→s1.subtitleLabel displays · s1→f1 calls · f1→c1 uses
Decisions: d1 Keep subtitle optional — old cards have no subtitle
Open notes for AI (1): n1 on r1 — "What if the card is already expired?"
```

**WebSocket protocol** (`/ws`, JSON, each message `{type, boardId, rev, payload}`; `rev` increases by one on every board write):

| Direction | Type | Payload |
|---|---|---|
| S→C | `board:snapshot` | `{board, layout, openChangeset?}` on subscribe or reload |
| S→C / C→S | `board:patch` | RFC 6902 ops on `board`. The client sends `baseRev`; a stale one gets a fresh snapshot back |
| S→C / C→S | `layout:patch` | positions / pins / free elements (kept separate so drags never touch `board.json`) |
| S→C | `changeset:started` / `changeset:ended` | `{changeset}` / `{changeset, summary}` |
| S→C | `error` | `{message, path?}` |
| S→C / C→S | `export:request` / `export:result` | for browser-side PNG/SVG |

## 4. Folder tree

```
logicboard/
  package.json  pnpm-workspace.yaml  tsconfig.base.json  eslint.config.js  .prettierrc  vitest.workspace.ts
  packages/
    core/                              # no Node or DOM APIs except in store/fs.ts
      src/
        schema.ts                      # everything in §2
        ids.ts  refs.ts                # id generation, ref parsing and resolution ("Home.subtitleLabel" → "s1.subtitleLabel")
        store/
          board-store.ts               # in-memory boards + apply ops + validation + events
          fs.ts                        # read/write .logicboard, stable JSON, atomic writes
          natural-keys.ts
        changeset/
          recorder.ts  diff.ts  summary.ts
        layout/
          elk-layout.ts  lanes.ts  pinned.ts
        export/
          markdown.ts  excalidraw-file.ts
        summary/board-summary.ts       # get_board "summary" text
        index.ts
      test/  (store round-trip, ids, refs, diff, layout-pinned, summary token budget)
    server/
      src/
        cli.ts                         # bin "logicboard": (default) | mcp | init | export
        http/app.ts  http/routes.ts    # Fastify: /api/boards…, /assets, static web build
        ws/hub.ts                      # subscribe per board, broadcast, export round-trips
        mcp/
          server.ts                    # McpServer + Streamable HTTP at /mcp
          stdio-bridge.ts              # `logicboard mcp`: stdio ↔ HTTP, auto-start
          tools/<one file per tool>.ts
        watch.ts  runtime.ts           # fs watcher (self-write suppression), .runtime.json
        export/headless.ts             # Playwright fallback for png/svg
      test/  (every MCP tool: happy path + invalid input, via an in-memory MCP client)
    web/
      index.html  vite.config.ts
      src/
        main.tsx  App.tsx
        theme/tokens.css  theme/tokens.ts
        state/                         # ws client, board + layout stores (zustand)
        canvas/
          Canvas.tsx                   # <Excalidraw/> wrapper, onChange → layout:patch
          render/<contract|screen|rule|function|state|note|decision|link|badge>.ts  # card → elements
          sync.ts                      # merges generated + free elements; reads drags via customData.lb
        panels/Sidebar.tsx  Inspector.tsx  inspector/<one form per type>.tsx  ChangeSetBar.tsx  TopBar.tsx
        palette/CommandPalette.tsx
      e2e/smoke.spec.ts                # Playwright: MCP write → card visible on canvas
  skills/logicboard/SKILL.md
  AGENTS.md
  docs/BRD.md  BUILD_PROMPT.md  DESIGN.md  PLAN.md  design/wireframe.{svg,png}
  examples/demo-repo/.logicboard/
    config.json
    boards/visa-auto-renew/{board.json, layout.json, changesets/, assets/home.png}
  .logicboard/boards/logicboard-self/  # dogfood board ("LogicBoard (self)")
```

**Dependencies beyond BUILD_PROMPT §5**, each kept to one small job:

| Package | Why |
|---|---|
| `fast-json-patch` | RFC 6902 apply/compare for `board:patch` (tiny, standard) |
| `chokidar` | Reliable recursive watch on macOS, Linux and Windows (`fs.watch` recursive is inconsistent) |
| `zustand` | Small web state store (no Redux) |
| `open` | Opens the browser from the CLI |
| `@fastify/static`, `@fastify/websocket` | Serve the web build; WebSocket on the same port (uses `ws` underneath) |
| `playwright-core` | **Optional** headless export fallback; loaded lazily only when no browser tab is open (see question 4) |

## 5. Risks

| Risk | Mitigation |
|---|---|
| Excalidraw `onChange` fires on every frame, and generated cards can be edited like plain shapes | Diff only elements tagged `customData.lb`, throttle to `pointerup`, and lock card text elements (edits go through the inspector) |
| Arrows bound to rows break when a card is regenerated | Element ids are deterministic (`lb:c1:row:homeTitle`), so bindings survive a re-render |
| ELK has no "fixed node" in the layered layout | Pinned cards become obstacles in a post-pass (covered by the "layout respects pinned cards" test) |
| A git merge conflict in `board.json` | Stable key order + one item per line keeps conflicts small. An invalid file shows a banner and the last valid state stays on screen; we never auto-overwrite |
| < 300 ms target | Broadcast before persisting. Patch-based rendering regenerates only the touched cards. The Playwright smoke test measures the time |

## 6. Phase 1 preview (needs its own OK)

Monorepo scaffold → `core` schemas + store + fs with tests → server (Fastify, WS, watcher, CLI `logicboard` / `init`) → web shell (top bar, sidebar CRUD, Excalidraw canvas saving free drawings to `layout.json`) → external edit reloads the browser. One commit per step.
