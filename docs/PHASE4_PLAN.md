# Phase 4 plan: code awareness

Status: **done Dec 7, 2026**. You tried the MVP on a real feature and asked to go ahead. BRD: FR-09, FR-15, FR-16, FR-17.

## What changed from the plan

- **New `update_card` tool.** Agents had no way to repoint a Function card at a new file or line (the upserts match by file + symbol, so changing the file would create a second card). This brings the server to 21 tools.
- **"Moved" is looked for** in the same folder and in the files changed on the branch, not across the whole repository.
- **Data classes are not proposed as Function cards.** `sync_from_code` treats them as contract fields instead.

## Decisions taken without asking

- **Languages:** TS/JS, Dart, Kotlin, Swift and Python, all of them, because a line pattern per language is cheap.
- **When `sync_from_code` runs:** only on request (the agent instructions tell agents to run it after changing code). No git hook yet.
- **What counts as changed:** files changed since `main` / `master` / `develop` (or `origin/…`), plus uncommitted and untracked files. On the base branch itself it uses the last 10 commits.

## Already done in Phases 2 and 3

- **FR-09 Open in editor:** double-click a Function card, or use "Open in VS Code / Cursor" in the inspector (`editor` in `.logicboard/config.json`).
- **FR-15 AI answers notes:** `get_open_notes` and `answer_note` exist, and the agent instructions (`AGENTS.md`, `skills/logicboard/SKILL.md`) tell agents to use them. Phase 4 only adds a check: an agent that ends a change set while notes assigned to `ai` are still open gets a reminder in the summary.

## Steps

### 4.1 `feat(core): symbol index`

- A small, dependency-free scanner finds where each Function card's `symbol` is declared (`function x`, `const x =`, `export class x`, `def x`, `func x`) in its `file`, using regexes for TS/JS, Dart, Kotlin, Swift and Python.
- Results: `found {line}`, `moved {file, line}` (found in another file the watcher saw change), or `missing`.
- It runs on server start and whenever the watcher sees a referenced file change. It never parses whole projects; it only reads the files cards point to.

### 4.2 `feat(web): symbol warnings` (FR-17)

- Function cards get a small warning when the symbol is missing ("useHomeHeader not found in src/…/useHomeHeader.ts"), and a "line moved" fix button when it moved.
- `get_board` reports missing symbols in its summary so agents fix them.
- No automatic edits: the person or the agent updates the card.

### 4.3 `feat(server): sync_from_code` (FR-16)

- New MCP tool `sync_from_code {boardId, files?}`. With no `files`, it uses `git diff --name-only` against the board's branch base, or else the last 20 commits.
- It returns **proposals**, not writes: new or renamed exported symbols in files that cards already reference, and new fields in TypeScript types or interfaces whose name matches a contract (`HomeResponse` ↔ `GET /home`).
- The agent decides and applies them with the normal `upsert_*` tools inside its change set, so review mode shows them like any other change.
- Why proposals only: guessing meaning from code is the agent's job; LogicBoard stays a simple, predictable store.

### 4.4 `docs: Phase 4`

- E2e: rename a function in the demo repo → warning on the card → `sync_from_code` proposes the rename → applied → review mode shows CHANGED.

## Open questions for you

1. Languages to support first: TS/JS and Dart (Flutter)? Kotlin and Swift too?
2. Should `sync_from_code` also run from a git hook (`logicboard sync --check` in pre-push), or only on request?
