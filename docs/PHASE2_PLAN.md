# Phase 2 plan — Typed cards + MCP

Status: **done Dec 7, 2026** (approved Dec 6; acceptance run in [`PHASE2_ACCEPTANCE.md`](./PHASE2_ACCEPTANCE.md)) (questions 1–2: defaults accepted) · Covers FR-05, FR-06, FR-07, FR-11, FR-12 and FR-13 · Builds on [`PLAN.md`](./PLAN.md), [`DESIGN.md`](./DESIGN.md) and Phase 1

**Done when** (from BUILD_PROMPT §10):

1. All card and link types render as in BUILD_PROMPT §4.2.
2. Inspector edits work.
3. Every MCP tool from §7 exists, with tests.
4. From Claude Code, *"Create the Visa Auto Renew board with GET /home returning homeTitle and homeSubtitle, a Home screen and the subtitle rule"* appears live, laid out in lanes.

**Not in Phase 2** (Phase 3): the Review mode toggle, dimming, the change-set bar, **Mark all reviewed**, and PNG/SVG export (see question 1). Badges (`NEW`/`CHANGED`/`REMOVED`) **do** render in Phase 2, because the agent's writes already set them.

## How it fits together

```
Claude Code ──stdio──▶ logicboard mcp (bridge) ──HTTP /mcp──┐
Codex/Cursor/… ──────────── Streamable HTTP /mcp ───────────┤
                                                            ▼
                         server: MCP tools ─┐     ┌─ browser inspector (WS board:apply)
                                            ▼     ▼
                         core: operations (one code path, Zod-validated, all-or-nothing)
                                            │
                         change sets ◀──────┼──────▶ auto-layout (elkjs, lanes, pins)
                                            ▼
                         board.json + layout.json + changesets/*.json ──▶ WS snapshot ──▶ canvas
```

**Key choice: one operations layer in core.** MCP tools and inspector edits call the same functions, for example `upsertContract`, `link`, `updateCard` and `removeCard`. Validation, natural-key matching, statuses and change-set recording therefore behave the same however a change arrives.

This replaces the RFC 6902 `board:patch` message planned in PLAN §3 with a typed `board:apply {ops}` message. That also drops the `fast-json-patch` dependency. Snapshots stay whole-board: a 40-card board is about 30 KB, well inside the 300 ms budget, which a test will measure.

## Steps (one commit each; the app runs after every step)

### Step 2.1 — `feat(core): board operations, refs and change sets`

- **`ops/`:** pure functions over a cloned board.
  - Upserts: `upsertContract`, `upsertScreen`, `upsertRule`, `upsertFunction` and `upsertState`.
  - Additions: `addDecision` and `addNote`.
  - Changes: `answerNote`, `link`, `unlink`, `removeCard`, and `updateCard` (used by the inspector).
- **Natural keys:**
  - Contracts match on `method` + `endpoint`.
  - Screens match on `name`, functions on `file` + `symbol`, and state on `name`.
  - Rules match on `id`, or else on exact `text`.
  - Calling an upsert twice never makes a duplicate.
- **Upsert modes:** `merge` (the default) keeps fields that weren't listed; `replace` marks them `removed`.
- **Diffs:** upserts return a field or element diff, e.g. `{ added: ['homeSubtitle'], changed: [{ name: 'renewDate', was: 'string' }], removed: [] }`.
- **Refs:**
  - `refs.ts` resolves ids (`s1.subtitleLabel`) and friendly refs (`Home.subtitleLabel`, `GET /home.homeSubtitle`).
  - Errors include a "did you mean" hint: `"s1.subtitle" not found; Home has: titleLabel, subtitleLabel, renewToggle`.
- **Link checks:** link direction is checked against the rules in PLAN §2. `upsert_rule` with `affects` creates `decides` links itself.
- **Statuses:**
  - AI writes set `new`, `changed` or `removed` on cards, fields, elements, links and notes.
  - Human edits don't change statuses (decision 6).
- **Change sets:**
  - `begin` / `end` change sets, with one open change set per board.
  - A write outside a change set auto-opens "Untitled AI change", which ends by itself after 5 minutes without writes.
  - Ops are recorded with `before` / `after` values and saved to `changesets/<iso>-<slug>.json`.
- **Store:** `store.apply(boardId, author, ops)` is transactional: either every op applies and validates, or nothing changes.
- **`summary/board-summary.ts`:** the `get_board` summary text from PLAN §3. A 40-card fixture must stay under 2,000 tokens, counted as characters ÷ 4.
- **`export/markdown.ts`:** the board as a Markdown spec. It is pure Node, so `export_board md` works now.
- **Tests:** every op (happy path + invalid input), natural-key idempotency, ref resolution and its hints, link direction, all-or-nothing behaviour, change-set files, summary budget, Markdown output.

### Step 2.2 — `feat(core): auto-layout in lanes`

- **Card sizes** are computed from content with fixed metrics: 260 px wide, a 42 px header, 28 px per row, and a 200 × 434 phone frame. The server can then lay out cards without measuring text. Long text is cut with an ellipsis to fit.
- **elkjs `layered`**, direction RIGHT, with `elk.partitioning` for three lanes:
  - Contract / State
  - Rule / Function / Decision
  - Screen
- **Ports per row,** so arrows from `c1.homeSubtitle` leave that row, and ELK orders rows to reduce crossings.
- **Notes** sit next to their target card, or in a column after the lanes if they have none.
- **Pinned cards** keep their position. Unpinned cards that would overlap one are pushed down within their lane (post-pass).
- **Layout runs only on structural change** (a card or link added or removed), plus the **Re-layout** button. Text edits never move cards.
- **Output:** positions are written to `layout.positions`.
- **Tests:**
  - Lane order.
  - No overlaps.
  - Pinned cards don't move.
  - Same input gives the same output.
  - Adding a card doesn't move unrelated pinned cards.

### Step 2.3 — `feat(server): MCP server, all tools, stdio bridge`

- **`@modelcontextprotocol/sdk` `McpServer`:**
  - 19 tools: the 18 from BUILD_PROMPT §7 plus `unlink`.
  - Each has a Zod input schema, a description written for an LLM ("when to use, what it returns, example"), and a short text result plus `structuredContent`.
  - Errors come back as `isError: true` with the store's fix-it message, so the model can retry.
- **Transports:**
  - **Streamable HTTP** at `/mcp` on the same Fastify server (localhost only).
  - **stdio:** `logicboard mcp` is a bridge that pipes stdio ↔ `/mcp`. It finds the server via `.runtime.json`, or starts one detached (without opening a browser).
- **`get_board`:** `summary` (default) and `json` work now. `png` returns a clear "available in Phase 3" error (question 1).
- **`export_board`:** `md` and `excalidraw` work now; `png` and `svg` follow in Phase 3 (question 1).
- **Client name:** the MCP client's `clientInfo.name` (`claude-code`, `codex`, …) is stored on the change set.
- **Tests:**
  - Every tool through an in-memory MCP client: the happy path and one invalid input each.
  - One round trip over real HTTP.
  - The stdio bridge spawned as a child process, including auto-starting the server.

### Step 2.4 — `feat(web): typed card rendering, links and lanes`

- **`canvas/render/<type>.ts`:** card → Excalidraw element skeletons, turned into elements with Excalidraw's `convertToExcalidrawElements`, which handles text sizing and arrow bindings.
  - `roughness: 0` and tokens from `tokens.ts`.
  - Deterministic ids (`lb:c1:frame`, `lb:c1:row:homeTitle`), so arrow bindings survive a re-render.
  - Every element carries `customData.lb`.
- **Visuals per DESIGN §2:**
  - Contract: field rows.
  - Screen: phone frame with element rows.
  - Rule: diamond icon and condition box.
  - Function: file icon and a path shortened in the middle.
  - State: cylinder top.
  - Note: rotated −2°.
  - Decision: check icon.
- **Badges** and row tints for statuses, plus link arrows with label pills in the source card's color (`note-on` is dashed).
- **Lane headers and dividers** are drawn as locked background elements.
- **Scene = generated card elements + free elements.**
  - `FreeSync` ignores elements tagged `lb`, so card drawings never end up in `layout.free`.
  - Only the touched cards are regenerated when a snapshot arrives.
- **Dark mode** regenerates cards with the dark token values, instead of using Excalidraw's color invert.
- **Tests:** renderer unit tests (element count, ids, bindings, status tints), and the snapshot → scene merge keeps free elements.

### Step 2.5 — `feat(web): inspector, drag-to-pin, notes`

- **Inspector (280 px, `]` collapses it):**
  - One form per card type, e.g. contract method, endpoint and a fields table with add, remove and nullable.
  - The card's links, with an unlink button.
  - Notes on the card: add, plus assign to `@ai` or `@me`.
  - A pin toggle.
  - With nothing selected: a board overview (counts, open notes).
- **Edits** go out as `board:apply` on blur or Enter. Invalid input shows the server's message under the field.
- **Dragging a card** saves its position with `pinned: true` (`layout:set-position` over WebSocket).
- **Re-layout** button (shift-click also unpins every card).
- **`N`** adds a note, attached to the selected card if there is one.
- **Double-click a Function card** to open `vscode://file/<abs>:<line>`, or `cursor://…` per `config.json`.
- **Tests:** the inspector form ↔ op mapping, unit-tested.

### Step 2.6 — `feat: agent instructions, seeded typed boards, e2e`

- **`skills/logicboard/SKILL.md` and `AGENTS.md`** with the 6 rules from BUILD_PROMPT §11, the tool list, and one worked example.
- **README:** MCP setup for Claude Code (`claude mcp add logicboard -- npx logicboard mcp`), Codex, Gemini CLI and Cursor (stdio or HTTP).
- **Re-seeded boards:**
  - `examples/demo-repo` gets the Visa board built from typed cards through the operations layer, with statuses as after an AI change set.
  - "LogicBoard (self)" gets typed cards describing LogicBoard itself (dogfooding).
- **E2e (Playwright):**
  - An MCP client calls `upsert_contract` and the card appears on the open canvas in under 300 ms, measured.
  - An inspector edit lands in `board.json`.
  - Dragging a card pins it.
- **Real acceptance run:** Claude Code is installed in this container, so I'll register the MCP server and run your exact prompt with `claude -p`, then screenshot the result. If the container has no Claude login, I'll give you the two commands to run locally instead.

## Risks

| Risk | Plan |
|---|---|
| Excalidraw groups: dragging must move the whole card, while clicking a row should select that row | Spike first in 2.4: the frame and rows share a `groupId`, and text is `locked`. If row selection fights group drag, select rows from the inspector instead |
| Users editing generated card shapes directly (recolor, delete a row) | Generated elements are rebuilt from `board.json` on every render, so local edits to them are discarded. The hint says "edit cards in the inspector" |
| elkjs adds ~1.4 MB to the server package | Only loaded on the server; acceptable for a local tool |
| An LLM sending messy input (`"homeSubtitle?"`, `"string | null"`) | Accept common shorthand (a trailing `?` means nullable) and document it in the tool descriptions. Anything else gets a precise error |
| Too many tools hurting tool choice | Descriptions start with "Use when…"; `get_board` summary is the documented starting point. A 19-tool list is normal for MCP clients |

## New dependencies

`@modelcontextprotocol/sdk` and `elkjs` (both already planned). `fast-json-patch` is **no longer needed**, because of `board:apply` (see above).

## Questions

1. **PNG/SVG snapshots** (`get_board png`, `export_board png|svg`): I'd ship these in Phase 3 together with the Export menu, since they share the "open browser tab renders it" path. In Phase 2 the tools exist and return a clear "coming in Phase 3" error. OK?
2. **Editing text directly on canvas cards:** Phase 2 edits cards only in the inspector (cleaner, one code path). Inline double-click editing on the canvas could come later. OK?
