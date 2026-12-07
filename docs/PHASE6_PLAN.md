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

### 6.4 Board history → moved to Phase 7

You chose to store boards in a database on the server (Phase 7). History then comes from the versions the server saves on every change, not from git, so FR-21 is built there: [`PHASE7_PLAN.md`](PHASE7_PLAN.md), step 7.6.

### 6.5 Docs, e2e, self board, ZIP

## Defaults taken without asking

1. Reject is all-or-nothing per card (not per row); the inspector shows what will come back.
2. If a person edited a card after the AI changed it, rejecting that card also drops the person's later edit to it. The inspector says so.
