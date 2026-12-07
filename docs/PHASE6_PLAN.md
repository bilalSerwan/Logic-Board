# Phase 6 plan: finish the BRD requirements

Status: **in progress** (Dec 7, 2026). You picked FR-23, FR-10, FR-20 and FR-21. FR-26 (RTL) is dropped; publishing to npm waits.

## Steps

### 6.1 `feat: export as a prompt block` (FR-23)

- New export format `prompt`: a compact text block that describes the feature (refs, contracts with fields, screens with elements, rules, functions with files, state, decisions, links as "A → B", open questions) and ends with how to keep the board up to date.
- Export menu: **Copy as prompt** (to the clipboard). MCP `export_board format=prompt` returns the text; `logicboard export <board> --format prompt` writes `.logicboard/exports/<board>.prompt.md`. Server-side like Markdown, so it works without an open tab.

### 6.2 `feat: screenshots on Screen cards` (FR-10)

- A Screen card with `screenshot` shows the picture inside the phone frame, fitted without stretching; the element rows move below it. The card grows by a fixed height, so the server's layout stays exact.
- Add one with **Add screenshot…** in the inspector, or paste an image (⌘V) while a Screen card is selected. The image goes to the board's `assets/` like other pasted images. **Remove** clears it.

### 6.3 `feat: reject AI changes` (FR-20)

- **Reject** next to Accept (inspector) and **Reject all** in the review bar. A rejected item goes back to how it was before the AI touched it: new cards, rows, links and notes disappear, changed ones get their old values back, removed ones come back.
- The earlier state comes from the change set files (`before` of each op), so it is exact, including card properties. Links left pointing at a removed card are dropped. Reject all marks the change sets reviewed, as Accept all does.
- Agents do not get a reject tool; it is the person's decision.

### 6.4 `feat: board history` (FR-21)

- **History** button: a slider over the git commits that touched the board, oldest to newest, plus "now". Moving it shows the board as it was at that commit, read-only, with NEW / CHANGED / REMOVED badges against the commit before, so you see how the feature grew.
- Server: `GET /api/boards/:id/history` (commits) and `GET /api/boards/:id/history/:sha` (board and layout at that commit), using `git log` / `git show` in the repo. No git, or no commits yet: the button explains that history comes from commits.
- Kept behind the server API on purpose: a future backend that stores boards centrally can answer the same two calls from its own storage.

### 6.5 Docs, e2e, self board, ZIP

## Defaults taken without asking

1. Reject is all-or-nothing per card (not per row); the inspector shows what will come back.
2. If a person edited a card after the AI changed it, rejecting that card also drops the person's later edit to it. The inspector says so.
3. History shows board.json and layout.json as committed; uncommitted changes appear only under "now".
