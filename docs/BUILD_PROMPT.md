# LogicBoard — Build Prompt for Claude Code

> How to use: create an empty folder, put the BRD in `docs/BRD.md` (export the LogicBoard doc as Markdown), put this file in `docs/BUILD_PROMPT.md`, open Claude Code in the folder and say:
> **"Read docs/BUILD_PROMPT.md and docs/BRD.md, then start with Step 0."**

---

## 1. Your role and mission

You are a senior full-stack engineer and product designer. You will design and build **LogicBoard**: a local-first whiteboard where every feature of a software project gets its own board, and AI coding agents (Claude Code, Codex CLI, Gemini CLI, Cursor, Kimi) read and update that board through **MCP**.

The main user is a front-end/mobile developer (React, React Native/Expo) who finds long CLI text hard to review. LogicBoard must let him understand a feature — backend contract, screens, logic rules, functions, open questions — **at a glance**, and see exactly what the AI changed.

`docs/BRD.md` is the source of truth for requirements (FR-01 … FR-26). This prompt adds the design and engineering decisions. If they conflict, ask me.

## 2. Working rules (follow strictly)

1. **Plan before code.** Each phase starts with a short plan (files, schemas, risks). Wait for my "OK" before writing code for that phase.
2. **Small, working steps.** After each step the app must run. Commit after each step with a clear message (`feat(core): add board schema`).
3. **Report visually, not with walls of text.** When you finish a step, give me: (a) max 5 bullet summary, (b) how to run/see it, (c) once LogicBoard works, update the **"LogicBoard (self)"** board in this repo to show what you built. Eat our own dog food.
4. **Ask, don't guess,** when a requirement is unclear. Put open questions as a short numbered list.
5. **Tests are part of done.** Every MCP tool and the board store need tests. Run them before saying a step is finished.
6. **No over-engineering.** No auth, no database, no cloud in the MVP. Files on disk + one local server.
7. **Keep dependencies few and mainstream.** Explain any dependency not listed in section 5.

## 3. Product summary (from the BRD)

- **Workspace** = one git repo. Data lives in `<repo>/.logicboard/`.
- **Board** = one feature (e.g. "Visa Card Auto Renew").
- **Card types:** `contract`, `screen`, `rule`, `function`, `state`, `note`, `decision`, plus free Excalidraw shapes.
- **Link types:** `displays` (contract field → screen element), `calls` (screen → function), `uses` (function → contract), `decides` (rule → screen element), `note-on` (note → any card).
- **Change sets:** each AI task is wrapped in a change set; touched cards get a badge `new` / `changed` / `removed`. **Review mode** highlights them.
- **The AI never places x/y.** MCP tools speak in cards; the server does the layout.

## 4. Design direction (UI/UX)

Design first, then build. Before Phase 1 code, produce a **one-page design spec** (`docs/DESIGN.md`) with an ASCII or SVG wireframe, and wait for my OK.

### 4.1 App layout

```
┌──────────────────────────────────────────────────────────────────────┐
│ Top bar: board title · branch/Jira chip · [Review mode ◐] · Export ▾ │
├───────────┬──────────────────────────────────────────┬───────────────┤
│ Boards    │                                          │ Inspector     │
│ sidebar   │        Excalidraw canvas                 │ (selected     │
│ - search  │   lanes: Contract │ Logic/Func │ Screens │  card form,   │
│ - list    │                                          │  links,       │
│ - + new   │                                          │  notes)       │
├───────────┴──────────────────────────────────────────┴───────────────┤
│ Change-set bar (review mode): "AI · Add home fields · 3 new, 1 changed" │
└──────────────────────────────────────────────────────────────────────┘
```

- Sidebar and inspector are collapsible; the canvas is the hero.
- Keep the hand-drawn Excalidraw feel for free shapes; typed cards are clean and readable (not hand-drawn) so text stays crisp.

### 4.2 Card visuals

| Card | Shape | Accent | Content shown on canvas |
|---|---|---|---|
| Contract | Rounded rect, sticky-yellow | Yellow | `METHOD /endpoint` header + field rows `name: type?` in monospace |
| Screen | Phone frame (9:19.5) | Neutral | Screen name, list of elements, optional screenshot thumbnail |
| Rule | Rounded rect with diamond icon | Blue | Plain-language rule, condition in monospace below |
| Function | Rounded rect with file icon | Purple | `name()` + `path/to/file.ts:line` (clickable) |
| State | Cylinder-style header | Teal | Store name + keys |
| Note | Classic sticky, slight rotation | Pale yellow | Free text; assignee chip `@ai` / `@me` |
| Decision | Rounded rect with check icon | Green | Decision, reason, date |

- **Status badges** (top-right of a card or field row): `NEW` green, `CHANGED` amber, `REMOVED` red with strikethrough.
- **Review mode:** unchanged cards drop to 35% opacity; changed fields inside a contract are highlighted per row.
- **Links:** arrows with a small label (`displays`, `decides`…); link color follows the source card accent.
- Light and dark theme, system font for UI, monospace (JetBrains Mono or system mono) for code.
- Use CSS variables for all colors so themes are one file.

### 4.3 Key interactions

- Click a card → inspector shows an editable form for its type.
- Double-click a Function card → open in editor (`vscode://file/<abs path>:<line>`; configurable to Cursor).
- Drag a card → its position is saved; the auto-layout never moves a card the human pinned.
- Add a note anywhere with `N`; assign to `@ai` so the agent picks it up via `get_open_notes`.
- `Cmd/Ctrl+K` command palette: jump to board, search fields/functions/rules across boards.

## 5. Tech stack and repo structure

- **Language:** TypeScript everywhere, strict mode.
- **Monorepo:** pnpm workspaces.
- **Canvas/UI:** React 18 + Vite + `@excalidraw/excalidraw`. Typed cards rendered as Excalidraw elements (grouped shapes + text) generated from the card data; keep a mapping `cardId ↔ elementIds`.
- **Server:** Node 20 + Fastify + `ws`.
- **MCP:** `@modelcontextprotocol/sdk`, transports **stdio** and **Streamable HTTP**.
- **Validation:** Zod (shared schemas in `core`).
- **Layout:** `elkjs` (layered, left → right).
- **Tests:** Vitest; Playwright for one end-to-end smoke test.
- **Lint/format:** ESLint + Prettier.

```
logicboard/
  packages/
    core/        # Zod schemas, board store (read/write .logicboard), diff + changesets, layout
    server/      # Fastify HTTP API, WebSocket hub, MCP server, CLI entry (bin: logicboard)
    web/         # React + Excalidraw app
  skills/logicboard/SKILL.md   # agent instructions (Claude Code skill)
  AGENTS.md                    # same rules for other agents
  docs/BRD.md  docs/DESIGN.md  docs/BUILD_PROMPT.md
  examples/demo-repo/.logicboard/boards/visa-auto-renew/
```

## 6. Data model

On disk:

```
.logicboard/
  config.json
  boards/<slug>/
    board.json          # meaning: cards, links, notes, refs (source of truth)
    layout.json         # positions, pinned flags, free Excalidraw elements
    changesets/<iso-date>-<slug>.json
    assets/
```

Zod schemas in `packages/core/src/schema.ts` (refine as needed, but keep these names):

- `Board { id, title, refs?: { jira?, branch?, pr? }, cards: Card[], links: Link[], notes: Note[], updatedAt }`
- `Card` = discriminated union on `type`:
  - `contract { id, type, endpoint, method, fields: Field[], description? }`
  - `Field { name, type, nullable, description?, status? }`
  - `screen { id, type, name, elements: string[], screenshot? }`
  - `rule { id, type, text, condition?, affects: string[] }`
  - `function { id, type, name, file, symbol, line?, description? }`
  - `state { id, type, name, keys: string[] }`
  - `decision { id, type, text, reason, date, by? }`
- every card also has `status?: 'new'|'changed'|'removed'|'unchanged'`.
- `Link { id, from, to, type }` — `from`/`to` may target a sub-item: `cardId.fieldName` or `cardId.elementName`.
- `Note { id, text, on?, assignee: 'human'|'ai', resolved: boolean, answer? }`
- `ChangeSet { id, boardId, title, author: 'ai'|'human', startedAt, endedAt?, ops: Op[] }`

Rules: JSON written with stable key order and 2-space indent (small git diffs). Every write goes through Zod; invalid input returns an error message an AI can act on (which field, what was expected).

## 7. MCP tools (exact contract)

Implement in `packages/server/src/mcp/`. Every tool: Zod input schema, clear description written **for an LLM**, and a short text result plus structured JSON.

| Tool | Input | Returns |
|---|---|---|
| `list_boards` | — | `[{id,title,updatedAt,openNotes}]` |
| `create_board` | `title, template?, refs?` | `boardId` |
| `get_board` | `boardId, format: 'summary'\|'json'\|'png'` | summary (default, < 2,000 tokens for 40 cards) / full JSON / PNG |
| `begin_changeset` | `boardId, title` | `changesetId` |
| `upsert_contract` | `boardId, endpoint, method, fields[], description?` | `cardId, fieldDiff` |
| `upsert_screen` | `boardId, name, elements[], screenshotPath?` | `cardId` |
| `upsert_rule` | `boardId, text, condition?, affects[]` | `cardId` (auto-creates `decides` links) |
| `upsert_function` | `boardId, name, file, symbol, line?, description?` | `cardId` |
| `upsert_state` | `boardId, name, keys[]` | `cardId` |
| `add_decision` | `boardId, text, reason` | `cardId` |
| `add_note` | `boardId, text, on?, assignee` | `noteId` |
| `answer_note` | `noteId, answer, resolve?` | ok |
| `link` | `boardId, from, to, type` | `linkId` |
| `remove_card` | `boardId, cardId, reason` | ok (marked `removed` until change set is accepted) |
| `end_changeset` | `changesetId` | human-readable summary: counts + list of touched cards |
| `get_open_notes` | `boardId?` | notes with `assignee: 'ai'` and `resolved: false` |
| `export_board` | `boardId, format: 'png'\|'svg'\|'excalidraw'\|'md'` | file path |
| `draw_raw` | `boardId, elements[]` | element ids (escape hatch) |

`upsert_*` matches existing cards by natural key (`method+endpoint`, screen `name`, function `file+symbol`) so agents can call them repeatedly without duplicates. Calls outside a change set auto-open one named "Untitled AI change".

The `summary` format example:

```
Board: Visa Card Auto Renew  (branch feature/visa-auto-renew)
Contracts: GET /home → homeTitle:string [NEW], homeSubtitle:string? [NEW]
Screens:   Home [titleLabel, subtitleLabel, renewToggle]
Rules:     "Show subtitle only when auto-renew is ON" (card.autoRenew === true) → Home.subtitleLabel
Functions: useHomeHeader (src/features/home/useHomeHeader.ts)
Open notes for AI: 1 — "What if the card is already expired?" on rule r1
```

## 8. Live sync and layout

- Server keeps boards in memory, persists on every write (debounced 200 ms), watches `.logicboard/` for external changes (git pull) and reloads.
- WebSocket messages: `board:snapshot`, `board:patch` (JSON Patch), `changeset:started`, `changeset:ended`, `presence` (later). Web edits go back as `board:patch`; server validates, applies, broadcasts.
- Target: MCP write → visible in browser in < 300 ms.
- Layout: elkjs layered left → right with three lanes (Contract/State → Rule/Function → Screen). Notes sit next to their target. Cards with `pinned: true` keep their position; new cards are placed without overlapping them.

## 9. CLI

- `npx logicboard` → start server on `127.0.0.1:4317` for the current repo and open the browser.
- `npx logicboard mcp` → MCP over stdio (auto-starts the server if not running).
- `npx logicboard init` → create `.logicboard/`, a sample board, and print the `claude mcp add` command.
- `npx logicboard export <board> --format md|png`.

Registration line for the README: `claude mcp add logicboard -- npx logicboard mcp`

## 10. Phases and acceptance criteria

**Step 0 — Design + plan (no code).** Deliver `docs/DESIGN.md` (wireframe, card visuals, color tokens), final Zod schemas, MCP tool list, folder tree, and open questions. Wait for OK.

**Phase 1 — Boards + canvas.**
Done when: `npx logicboard` opens the app; I can create/rename/archive boards in the sidebar; free Excalidraw drawing works and is saved to `layout.json`; editing a board file on disk updates the open browser.

**Phase 2 — Typed cards + MCP.**
Done when: all card and link types render as in section 4.2; inspector edits work; all MCP tools from section 7 exist with tests; from Claude Code I can run *"Create the Visa Auto Renew board with GET /home returning homeTitle and homeSubtitle, a Home screen and the subtitle rule"* and see it appear live, laid out in lanes.

**Phase 3 — Review mode + export.** (Gate: I use it on one real feature after this.)
Done when: change sets are recorded; badges show; review mode dims unchanged cards and shows the change-set bar with a summary; field-level diff inside contracts; export PNG, SVG, `.excalidraw`, Markdown.

**Phase 4 — Code awareness (later, plan only for now).** Open-in-editor, `sync_from_code` proposals, symbol tracking with "symbol missing" warnings, AI answering notes.

**Phase 5 — Team mode (later, plan only).** Self-hosted shared server, live cursors, Jira links, templates, cross-board search.

## 11. Agent instructions to ship

Write `skills/logicboard/SKILL.md` and `AGENTS.md` with these rules for any coding agent:

1. Before working on a feature, call `list_boards` / `get_board` (summary). If no board exists, create one.
2. Call `get_open_notes` and address notes assigned to `ai`.
3. Wrap your task in `begin_changeset` / `end_changeset`.
4. Whenever you add or change an API field, screen element, rule, function or store, update the board with the `upsert_*` tools and link them.
5. Record non-obvious choices with `add_decision`; put unknowns as `add_note` assigned to `human`.
6. End your reply with the `end_changeset` summary and: "Open LogicBoard → <board> → Review mode".

## 12. Quality bar

- TypeScript strict, no `any` in core.
- Tests: board store round-trip, every MCP tool (happy path + one invalid input), layout respects pinned cards, Playwright smoke: MCP write appears on canvas.
- README with a 60-second quick start and a GIF/screenshot of the demo board.
- Seed `examples/demo-repo` with the Visa Card Auto Renew board in review mode state.

## 13. Out of scope for MVP

Accounts, cloud hosting, payments, mobile app, real-time multi-user editing, AI calls from inside LogicBoard itself (the agents bring the AI; LogicBoard is the board).

---

**Start now with Step 0.** Reply with: the design spec draft, the schemas, the folder tree, and your open questions. Do not write implementation code yet.
