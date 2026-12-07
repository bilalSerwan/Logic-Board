# Phase 5 plan: team mode (plan only)

Status: **not started**. Plan only, as the BUILD_PROMPT asks. BRD Phase 5: self-hosted team server, live cursors, Jira links, templates, cross-board search (FR-24, FR-25; NFR security and collaboration).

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

## Open questions for you

1. Where does the team server run, and who keeps its clone current (CI job, or people pushing)?
2. Is one token per team enough, or do you need read-only tokens for viewers?
3. Arabic and Kurdish RTL (FR-26): Phase 5 or later?
