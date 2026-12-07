# LogicBoard

A local-first whiteboard with **one board per feature**. AI coding agents (Claude Code, Codex CLI, Gemini CLI, Cursor, Kimi) read and update the board through MCP, so you review a feature as a picture instead of long terminal output.

> Status: **Phases 1–4 done**: boards, typed cards, MCP, review mode, export, code awareness. Phase 5 (team mode) is a plan: [`docs/PHASE5_PLAN.md`](docs/PHASE5_PLAN.md). Known issues: [`docs/ISSUES.md`](docs/ISSUES.md).

![Review mode on the demo board](docs/design/phase3-review.png)

Cards are API contracts, screens, business rules, functions, state stores, decisions and notes, laid out in three lanes (contracts and state → logic → screens) and linked by arrows: _this field is displayed by that label_, _this rule decides that element_. What the agent added or changed carries a NEW / CHANGED badge.

## Quick start (this monorepo)

Requires Node ≥ 22 and pnpm 10.

```bash
pnpm install
pnpm build                                 # core, web app, server
pnpm lb --cwd examples/demo-repo           # open the Visa demo board
```

In any other repo on your machine:

```bash
node /path/to/logicboard/packages/server/bin/logicboard.js init    # creates .logicboard/ + a sample board
node /path/to/logicboard/packages/server/bin/logicboard.js         # starts the board and opens the browser
```

(Once published, these become `npx logicboard init` and `npx logicboard`.)

## Connect your AI agent (MCP)

LogicBoard is an MCP server with 21 tools (`list_boards`, `get_board`, `upsert_contract`, `upsert_screen`, `upsert_rule`, `link`, `add_note`, `begin_changeset` / `end_changeset`, `sync_from_code`, …). Two ways to connect:

- **stdio** (recommended): `logicboard mcp` runs in your repo, finds `.logicboard/` from the working directory (or `--cwd <dir>`), and starts the board server if it is not running.
- **HTTP**: `http://127.0.0.1:4317/mcp` while `logicboard` is running (local requests only; the port may differ, it is printed at start).

Below, `npx logicboard mcp` is the published command. Until then, use `node /path/to/logicboard/packages/server/bin/logicboard.js mcp` (run `pnpm build` once).

**Claude Code**

```bash
claude mcp add logicboard -- npx logicboard mcp
```

In **auto mode**, allow the tools so each call does not wait on the auto-mode check: add `"mcp__logicboard"` to `permissions.allow` in your repo's `.claude/settings.json`.

or over HTTP: `claude mcp add --transport http logicboard http://127.0.0.1:4317/mcp`

**Codex CLI**: `~/.codex/config.toml`

```toml
[mcp_servers.logicboard]
command = "npx"
args = ["logicboard", "mcp"]
```

**Gemini CLI**: `.gemini/settings.json` (or `~/.gemini/settings.json`)

```json
{ "mcpServers": { "logicboard": { "command": "npx", "args": ["logicboard", "mcp"] } } }
```

or over HTTP: `{ "mcpServers": { "logicboard": { "httpUrl": "http://127.0.0.1:4317/mcp" } } }`

**Cursor**: `.cursor/mcp.json`

```json
{ "mcpServers": { "logicboard": { "command": "npx", "args": ["logicboard", "mcp"] } } }
```

or over HTTP: `{ "mcpServers": { "logicboard": { "url": "http://127.0.0.1:4317/mcp" } } }`

**Teach the agent the workflow.** Copy [`AGENTS.md`](AGENTS.md) into your repo (Codex, Cursor and others read it) and, for Claude Code, the skill: `cp -r skills/logicboard <your repo>/.claude/skills/`. The rules: read the board first, work in a change set, keep cards and links true, ask with notes instead of guessing, and end with "Open LogicBoard → <board> → Review mode".

Then try: _"Create the Visa Auto Renew board with GET /home returning homeTitle and homeSubtitle, a Home screen and the subtitle rule."_ The cards appear live in the open browser, laid out in lanes.

## Using the board

- **Select a card** to edit it in the inspector on the right (`]` hides it): fields, rows, rule targets, links, notes. Edits save on Enter or when you leave the field.
- **Drag a card** to pin it there; **Re-layout** tidies the rest (shift-click unpins everything too).
- **`N`** adds a note: assign it to `@ai` for your agent (it reads them with `get_open_notes`) or `@me`.
- **Double-click a function card** to open its file in VS Code or Cursor (`editor` in `.logicboard/config.json`).
- **Draw freely** with the Excalidraw tools around the cards; drawings are saved to `layout.json`.
- **Review mode** (button or `R`) after your agent worked: unchanged cards fade, changed rows show `was → now`, removed ones are struck through. The bar at the bottom shows the change set (title, agent, `+2 new · 1 changed · 0 removed`); ‹ › jumps from change to change. **Accept** one card in the inspector, or **Accept all**.
- **Code check**: Function cards are checked against your code while LogicBoard runs, and re-checked when those files change. A renamed or deleted function gets a dashed red frame and "⚠ not in <file>"; a moved one is orange. The inspector's **Code** section explains it and fixes a changed line or file in one click. Your agent runs `sync_from_code` after changing code to get proposals: renames, new functions, and fields of data types that differ from a contract (`HomeResponse` ↔ `GET /home`). Languages: TypeScript / JavaScript, Dart, Kotlin, Swift, Python.
- **Export ▾**: PNG, SVG, `.excalidraw` (cards and drawings, opens in Excalidraw) or Markdown. Agents export with the `export_board` tool and can look at the board with `get_board format=png`; PNG and SVG are drawn by the open board tab, so keep it open. From a terminal: `logicboard export <board> --format png`.

## What is stored where

```
<your repo>/.logicboard/
  config.json
  boards/<board>/board.json    # meaning: title, refs, cards, links, notes (source of truth)
  boards/<board>/layout.json   # positions and free Excalidraw drawings
  boards/<board>/assets/       # pasted images
  boards/<board>/changesets/   # one file per AI change set (what changed, by which agent)
```

Files are stable, sorted JSON, so they diff and review well in PRs. Edit them by hand or `git pull`: the open browser updates by itself. `.logicboard/.runtime.json` and `.logicboard/exports/` are local only (gitignored).

## Development

```bash
pnpm check                  # typecheck + lint + unit tests
pnpm test:e2e               # Playwright: boards, MCP → canvas timing, inspector, drag-to-pin, review, export, code check (builds first)
pnpm --filter @logicboard/web dev   # Vite dev server on :5173, proxies to a running `pnpm lb` on :4317
pnpm seed                   # regenerate the demo and "LogicBoard (self)" boards
```

| Package           | What                                                           |
| ----------------- | -------------------------------------------------------------- |
| `packages/core`   | Zod schemas, board operations, change sets, auto-layout, store |
| `packages/server` | `logicboard` CLI, HTTP API, MCP tools, WebSocket hub, watcher  |
| `packages/web`    | React + Excalidraw app: typed cards, inspector, review, export |
