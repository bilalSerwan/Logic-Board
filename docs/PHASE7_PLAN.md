# Phase 7 plan: accounts, teams and invites, boards on the server

Status: **done** (Dec 7, 2026). Planned after Phase 6. Your choices: boards in a database on the server; invite links; email + password; agents use personal API tokens or a "log in like Claude does" flow.

## What changes for people

- **Sign up** with email, name and password. The first account on a new server becomes its admin.
- **Teams** (workspaces): create one, invite people with a link, see members, remove them. Roles: **owner** (manage members and invites) and **member** (edit boards). A person can be in several teams.
- **Invite link**: an owner creates it (valid 7 days, one use, optionally for one email address) and sends it in Slack or WhatsApp. Opening it while signed out leads to sign up or sign in, then joins the team.
- **Boards belong to a team** and are stored on the server. Everything else works as today: cards, MCP, review, export, live cursors, now with real names.
- **Change sets are credited to a person**: "Sara via Claude Code", not just "ai".
- **History (FR-21)**: every saved change becomes a version; a slider shows the board at any version with badges against the one before.

## What changes for agents

- **`logicboard login https://board.example.com`**: opens the browser, you approve, and the CLI stores a personal token in `~/.config/logicboard/credentials.json`. Like Claude Code's login.
- **`logicboard mcp --server https://board.example.com`**: the stdio bridge uses that token, so `claude mcp add logicboard -- npx logicboard mcp --server …` works with no token in the config.
- **Personal API tokens** in Settings for anything else (CI, HTTP MCP with `Authorization: Bearer lbp_…`). Shown once, stored hashed, can be revoked, show "last used".

## Local mode stays

`logicboard` in a repo, with no server, keeps working exactly as now: files in `.logicboard/`, no accounts. `logicboard push` uploads a repo's boards to a team on the server; `logicboard pull` writes them back to files (for PRs and backups).

## Steps

### 7.1 Storage interface

- Split `BoardStore` into the board logic (ops, change sets, layout, events) and a small storage interface: read / write board, layout, change sets and assets. Today's files become `FileStorage`; all current tests keep passing on it.

### 7.2 Database

- `node:sqlite` (built into Node 22, no new dependency), one file in `--data <dir>`. Tables: users, teams, memberships, invites, sessions, api_tokens, boards, board_versions, changesets, assets. Schema migrations by version number.
- `SqliteStorage` implements the storage interface per team. Postgres can come later behind the same interface.

### 7.3 Accounts and sessions

- Sign up, sign in, sign out, change password. Passwords hashed with `scrypt` (node:crypto). Session cookie (HttpOnly, SameSite=Lax, 30 days), sessions stored hashed. Rate limit on sign-in.
- Every API, WebSocket and MCP request resolves to a user and a team; members only see their teams' boards.

### 7.4 Teams and invites

- Create team, members list, remove member, leave team, roles. Invite links: create, list, revoke; token stored hashed.
- Web: sign-up / sign-in pages, team switcher in the sidebar, Team settings (members, invites), Account settings (name, password, API tokens).

### 7.5 Agent tokens and CLI login

- Personal API tokens (`lbp_…`). `logicboard login <server>`: device-style flow (the CLI shows a code, the browser page asks you to approve it, the CLI receives a token). `logicboard logout`. The MCP bridge and `logicboard export` use the stored token.
- Change sets record the person and the agent.

### 7.6 History (FR-21)

- A version per saved change (debounced, like file writes today), kept in board_versions. History slider in the top bar, read-only view, badges against the previous version. `GET /api/boards/:id/history`, `GET /api/boards/:id/history/:rev`.

### 7.7 Push / pull, docs, e2e, ZIP

- `logicboard push` / `pull` between a repo and a team. README "Run a team server" (data folder, backups, HTTPS with a proxy), e2e for sign-up → invite → second user joins → both edit a board.

## What was built (differences from the plan)

- **Tables:** boards, versions, change sets and assets are generic `documents` / `document_versions` rows (path + content per team), the same paths as `.logicboard/` in a repo. One `SqliteBackend` covers them all. Migration 2 added `password_resets`.
- **Device login** codes live in the server's memory for 10 minutes; a restart cancels pending logins (run `logicboard login` again).
- **History** lives on the account server only. In a repo, history is git.
- **Push / pull** copy boards and their images, not change sets.
- Commits: 22aa55f (7.1), 6b9a42e (7.2), b759228 (7.3), eb11ec6 + 42f5e90 (7.4), cf770e7 (7.5), 55456bb (7.6), e7cb1bb and the docs commit (7.7).

## Defaults taken

1. **The server's admin** is the first account; after that, anyone with an invite link can join that team, and sign-up without an invite can be turned off (`--no-open-signup`).
2. **No email sending** (you chose links), so no "forgot password" email: an owner or the admin can reset a member's password and share a one-time link.
3. **HTTPS** is done by a proxy in front (Caddy or nginx); the README will show a Caddy example. Session cookies get `Secure` when served over HTTPS.
4. Team mode's shared token from Phase 5 stays for the local "team on my network" setup; the account server replaces it when you use accounts.
