# LogicBoard

A local-first whiteboard with **one board per feature**. AI coding agents (Claude Code, Codex CLI, Gemini CLI, Cursor, Kimi) read and update the board through MCP, so you review a feature as a picture instead of long terminal output.

> Status: **Phases 1–6 done**: boards, typed cards, MCP, review mode with accept and reject, export (also as a prompt), code awareness, screenshots on screens, team mode (shared server, live cursors, templates, search, Jira links). Next: accounts, teams and invites with boards stored on the server ([`docs/PHASE7_PLAN.md`](docs/PHASE7_PLAN.md)). Known issues: [`docs/ISSUES.md`](docs/ISSUES.md).

![Review mode on the demo board](docs/design/phase3-review.png)

![Team mode: a teammate's cursor and avatar, review mode on the self board](docs/design/phase5-team-review.png)

![Phase 6: a screenshot inside a Screen card, Reject next to Accept](docs/design/phase6-screenshot-reject.png)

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

LogicBoard is an MCP server with 22 tools (`list_boards`, `search`, `get_board`, `upsert_contract`, `upsert_screen`, `upsert_rule`, `link`, `add_note`, `begin_changeset` / `end_changeset`, `sync_from_code`, …). Two ways to connect:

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

- **New board**: `+ New board`, type the feature name, and pick a template if you like: **Blank**, **API → screen** (endpoint, screen, store, rule), **Bug** (where it happens, expected, steps) or **Refactor** (before, after, "behavior stays the same"). Templates are placeholder cards plus open notes; rename them, or ask your agent to fill them in.
- **Search** (sidebar box): filters boards by name and lists matching cards and notes on every board (fields, screen elements, functions, files, rules, notes). Click one to open its board with the card centered.

- **Select a card** to edit it in the inspector on the right (`]` hides it): fields, rows, rule targets, links, notes. Edits save on Enter or when you leave the field.
- **Drag a card** to pin it there; **Re-layout** tidies the rest (shift-click unpins everything too).
- **`N`** adds a note: assign it to `@ai` for your agent (it reads them with `get_open_notes`) or `@me`.
- **Double-click a function card** to open its file in VS Code or Cursor (`editor` in `.logicboard/config.json`).
- **Draw freely** with the Excalidraw tools around the cards; drawings are saved to `layout.json`.
- **Review mode** (button or `R`) after your agent worked: unchanged cards fade, changed rows show `was → now`, removed ones are struck through. The bar at the bottom shows the change set (title, agent, `+2 new · 1 changed · 0 removed`); ‹ › jumps from change to change. **Accept** or **Reject** one card in the inspector, or **Accept all** / **Reject all**. Reject puts an item back exactly as it was before the AI changed it (new items go away, old values and removed cards come back).
- **Code check**: Function cards are checked against your code while LogicBoard runs, and re-checked when those files change. A renamed or deleted function gets a dashed red frame and "⚠ not in <file>"; a moved one is orange. The inspector's **Code** section explains it and fixes a changed line or file in one click. Your agent runs `sync_from_code` after changing code to get proposals: renames, new functions, and fields of data types that differ from a contract (`HomeResponse` ↔ `GET /home`). Languages: TypeScript / JavaScript, Dart, Kotlin, Swift, Python.
- **Screenshots**: select a Screen card and paste an image (⌘V), or use **Add screenshot…** / drop an image in the inspector. It shows inside the phone frame.
- **Export ▾**: PNG, SVG, `.excalidraw` (cards and drawings, opens in Excalidraw), Markdown, or **Copy as prompt**: a plain-text description of the feature to paste into any AI chat. Agents export with the `export_board` tool and can look at the board with `get_board format=png`; PNG and SVG are drawn by the open board tab, so keep it open. From a terminal: `logicboard export <board> --format png` (or `md`, `prompt`).

## Team mode

Run one LogicBoard for the whole team, usually on a shared machine with a clone of the repo:

```bash
logicboard --host 0.0.0.0 --token auto     # or --token <secret of 12+ chars>, or env LOGICBOARD_TOKEN
```

It prints a link such as `http://build-box:4317/?token=…`. Share it once: opening it signs that browser in (an HttpOnly cookie) and drops the token from the address. Without the token, every page, API call, WebSocket and MCP request is refused, and the server will not listen beyond this machine without a token at all.

- **Live cursors**: everyone on a board sees each other's cursor, avatar and selected card. Click your own avatar (top right) to set your name.
- **Agents on other machines** connect over HTTP with the token:

  ```bash
  claude mcp add --transport http logicboard http://build-box:4317/mcp --header "Authorization: Bearer <token>"
  ```

  On the server machine itself, `logicboard mcp` (stdio) finds the token by itself.

- **Jira links**: set `"jiraBaseUrl": "https://<your-site>.atlassian.net"` in `.logicboard/config.json` and the board's Jira key in the top bar opens the issue. Read-only: no Jira API calls, no credentials.
- Writes still go to the files in `.logicboard/`; commit them as usual. The token is sent over plain HTTP, so keep the server on a trusted network or behind a TLS proxy (see [`docs/ISSUES.md`](docs/ISSUES.md)).

## Run a team server (accounts)

For a team that wants accounts instead of one shared token: people sign up, create teams, invite each other with a link, and every board lives in one database on the server.

```bash
logicboard serve --data /srv/logicboard          # database: /srv/logicboard/logicboard.db
logicboard serve --data /srv/logicboard --no-open-signup   # only invite links can create accounts
```

- **The first account** you create becomes the server's admin. It starts with a team of its own.
- **Invite**: sidebar → **Team** → **Create invite link** (optionally for one email, as member or owner). The link is valid for 7 days and works once; send it in Slack or WhatsApp. Opening it leads to sign up or sign in, then into the team.
- **Roles**: owners invite, change roles, remove members and make **password reset links** (there is no email sending); members edit boards. A person can be in several teams: switch with the team menu in the sidebar.
- **History**: every save is a version. **History** in the top bar opens a slider; each version shows read-only, with badges for what changed since the version before.
- **Change sets are credited**: the review bar shows "Sara · via claude-code".

**Agents.** Sign your computer in once, then connect the agent with no token in its config:

```bash
npx logicboard login https://board.example.com    # shows a code; approve it in the browser
claude mcp add logicboard -- npx logicboard mcp --server https://board.example.com
```

The token is saved in `~/.config/logicboard/credentials.json` (yours only) and listed in **Account** settings, where you can revoke it; `logicboard logout <url>` does the same. For CI or other tools, create a **personal API token** in Account settings and send `Authorization: Bearer lbp_…` (MCP over HTTP at `/mcp`, or env `LOGICBOARD_API_TOKEN`). Add `--team <id>` when you are in several teams.

**Repo ↔ server.** `logicboard push --server <url>` copies the repo's boards (with images) to your team; `logicboard pull --server <url>` writes the team's boards into `.logicboard/` for a PR or a backup. Same board id: replaced. Running `logicboard` in a repo without `--server` works exactly as before, with files and no accounts.

**HTTPS and backups.** The server speaks plain HTTP on `127.0.0.1:4317` by default; put a proxy with TLS in front. With [Caddy](https://caddyserver.com):

```
board.example.com {
  reverse_proxy 127.0.0.1:4317
}
```

Cookies get `Secure` behind HTTPS. Back up while it runs with `sqlite3 /srv/logicboard/logicboard.db ".backup /backups/logicboard.db"` (or stop it and copy the folder). Node 22.5 or newer is needed (built-in SQLite).

## What is stored where

```
<your repo>/.logicboard/
  config.json
  boards/<board>/board.json    # meaning: title, refs, cards, links, notes (source of truth)
  boards/<board>/layout.json   # positions and free Excalidraw drawings
  boards/<board>/assets/       # pasted images
  boards/<board>/changesets/   # one file per AI change set (what changed, by which agent)
```

On an account server the same documents are rows of `<data>/logicboard.db` (one set per team, plus every saved version), next to users, teams, invites, sessions and API tokens. Passwords are scrypt hashes; session, invite, reset and API tokens are stored only as SHA-256 hashes.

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
