# Phase 3 plan: review mode and export

Status: **done Dec 7, 2026** (3.3 and 3.4 landed as one commit, `feat(web): review mode and export`). You asked me to continue through the MVP without stopping, so this plan was not sent for an OK first. Covers FR-08 (review mode), FR-09 (field diff) and FR-10 (export).

## Done when (from BUILD_PROMPT §10)

Change sets are recorded; badges show; review mode dims unchanged cards and shows the change-set bar with a summary; field-level diff inside contracts; export PNG, SVG, `.excalidraw` and Markdown.

Change sets and badges already work (Phase 2). What remains:

## Steps

### 3.1 `feat(core): field diffs and accepting changes`

- Rows (fields, elements, state keys) get an optional `was`: the row as it was at the last review, kept from the first AI change until the change is accepted, e.g. `homeTitle: string → number`.
- New inspector-only op `acceptChanges {ids?}`: clears `status` and `was` on the given cards, notes and links (all when `ids` is left out). Items marked `removed` are deleted, and so are their links.
- `ChangeSet.reviewedAt`. Accepting everything marks every ended change set as reviewed. The store gets `listChangesets(boardId)` and `acceptChanges(boardId, ids?)`.

### 3.2 `feat(server): change sets to the browser`

- WebSocket `changesets:list {boardId, changesets}`, unreviewed first with summaries. It is sent on subscribe and whenever a change set starts, ends or is accepted.
- `board:accept {boardId, ids?}`.
- Exports are rendered by the open browser, so they look exactly like the board. The server sends `export:request` to a connected tab and waits for `export:result`. This serves MCP `export_board` (png, svg, excalidraw), MCP `get_board format=png` (returned as an image the agent can see) and `logicboard export`. Markdown is rendered on the server and needs no browser.
- REST `GET /api/boards/:id/export.md`.

### 3.3 `feat(web): review mode`

- The Review mode button (or `R`) dims unchanged cards and links to 25%. Changed rows show `was → now`, and removed rows and cards are struck through with REMOVED.
- A change-set bar at the bottom of the canvas shows the change-set title, agent, time, `+2 new · 1 changed · 0 removed`, ‹ › to step through the touched cards (select and center each), and **Accept all**.
- The inspector shows what changed on the selected card, with **Accept** for that card.

### 3.4 `feat(web): export`

- The Export menu offers PNG, SVG, `.excalidraw` (cards and drawings) and Markdown. PNG and SVG use Excalidraw's own exporters, so the file matches the canvas.
- The tab answers server `export:request` messages.

### 3.5 `docs: Phase 3, Phase 4 and 5 plans, MVP report`

- E2e: review mode dims and accepts; the Markdown export downloads; MCP `export_board png` writes a PNG while a tab is open.
- README, self board, `docs/PHASE4_PLAN.md` and `docs/PHASE5_PLAN.md` (plans only), `docs/ISSUES.md`.

## Decisions taken without asking (listed again in the final report)

- **PNG and SVG come from an open browser tab.** Excalidraw renders only in a browser. Server-side rendering would need a second renderer, or Playwright as a dependency. Without a tab, MCP and the CLI give a clear error telling you to open the board. Markdown works everywhere.
- **Accept all also ends the open change set**, so the agent's next write is measured against what you just accepted. `end_changeset` on an already-ended set returns its summary instead of an error.
- **`R` toggles review mode** (replaces Excalidraw's rectangle shortcut; `2` still draws rectangles).
- **No "reject" yet.** Review mode accepts changes. To reject one, the person edits the card or asks the agent to change it. Reverting a whole change set is logged in ISSUES.md as a follow-up.
