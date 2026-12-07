# Phase 5 plan: team mode

Status: **done** (Dec 7, 2026). Commits: team server, presence and live cursors, templates, search and Jira links. BRD Phase 5: self-hosted team server, live cursors, Jira links, templates, cross-board search (FR-24, FR-25; NFR security and collaboration).

## Principles

- Local-first stays the default: the files in `.logicboard/` remain the source of truth, and team mode is optional.
- No cloud service from us: the team server runs on your own machine (the Fastlink server), with no outside calls.

## Steps

### 5.1 `feat(server): team server`

- `logicboard serve --host 0.0.0.0 --token <secret>` serves one shared workspace, usually a clone of the repo that a CI job keeps current.
- The token is checked on HTTP, `/ws` and `/mcp`. Binding to anything other than 127.0.0.1 without a token is refused.
- There are still no user accounts: the token is shared per team, and people give a display name stored in the browser.
- Writes go to files as today. A person commits them, or an opt-in auto-commit runs on a schedule.

### 5.2 `feat(web): presence and live cursors`

- WebSocket presence: who is viewing a board, their cursor, and their selection, using Excalidraw's `collaborators` API.
- The current last-write-wins merge for free drawings stays. Typed cards already go through validated ops, so concurrent edits merge per op.
- We would add Yjs only if real use shows conflicts in drawings. It is a heavy dependency, so we wait for evidence.

### 5.3 `feat: templates` (FR-24)

- `create_board {template}` and a template picker in the new-board input: "API + Screen feature", "Bug investigation", "Refactor".
- Templates are ordinary sample boards (`SampleBoard` in `packages/server/src/samples.ts`), so they reuse the seed code.

### 5.4 `feat: search across boards` (FR-25)

- Sidebar search and an MCP `search {query}` tool find a field, function, rule or note text across all boards, with a jump to the card.
- In-memory search over the loaded boards; no index files.

### 5.5 `feat(web): Jira links`

- `refs.jira` becomes a link (`jiraBaseUrl` in `config.json`). Read-only: no Jira API calls, no credentials.

## What was built, and the choices I made without asking

You said "go to phase 5", so I took these defaults instead of stopping. Each is easy to change.

1. **Where the server runs** does not change the code: any machine with Node and a clone of the repo. Keeping the clone current (CI job or people pulling) is up to you; there is **no auto-commit**, so the team commits board changes like any other file.
2. **One token per team**, no read-only tokens and no accounts. `--token auto` makes one; it is kept in `.logicboard/.runtime.json` (mode 600) so local `logicboard mcp` and `logicboard export` find it.
3. **Arabic and Kurdish RTL (FR-26): later.** Not part of this phase.
4. **Presence also shows your own other tabs** (each tab is one person on the board), also without team mode.
5. **No Yjs.** Typed cards merge per op as before; free drawings stay last-write-wins.
6. **Templates live in `packages/core/src/templates.ts`**, not in the seed samples: they must be valid for any board and have no Function cards (a placeholder file would show a code warning). Ops are applied as the person, so a new board has no NEW badges.
7. **Search** is a plain case-insensitive substring match, labels first, at most 50 hits (20 in the sidebar).
8. **Jira**: the chip links to `<jiraBaseUrl>/browse/<KEY>` only when the key looks like `ABC-123` and the URL is http(s).

Follow-ups are in [`ISSUES.md`](ISSUES.md) (items 18–24).
