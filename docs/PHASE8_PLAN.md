# Phase 8 plan: run it for the team, safely, next to your PRs

Status: **planned** (Dec 8, 2026), after Phase 7. You picked the recommendation: the three Phase 7 follow-ups, a Docker deploy, a viewer role with read-only share links, and a PR comment with the board.

## What changes for people

- **One command to run the server** on the Fastlink server: `docker compose up -d` gives LogicBoard with HTTPS (Caddy) and a daily backup.
- **Viewers**: invite QA, product or managers as **viewer**. They see boards live, review mode and history, and export, but cannot change anything.
- **Share a board read-only** with a link, no account needed (for example in a Jira ticket). The owner can turn the link off at any time.
- **PR comment**: when a PR is opened or updated, a comment shows the board for that branch as a diagram, the AI change sets on it, open questions, and a link to open the board.
- **Admin page** for the server's admin: every user and team, disable an account, make another admin, reset any password.
- **A removed member** sees "You were removed from <team>" instead of an endless "Reconnecting…".
- **Old versions are cleaned up** after a while, so the database does not grow forever.

## Steps

### 8.1 Version clean-up

- `logicboard serve --keep-versions <days>` (default **90**). Versions older than that are deleted once a day and at start, but the newest version of every board is always kept, so history never becomes empty.
- History shows "Older versions are deleted after 90 days" at the oldest end of the slider.

### 8.2 Admin page

- Migration 3: `users.disabled_at`. A disabled person cannot sign in; their sessions and API tokens stop working at once. The last admin cannot be disabled or lose admin.
- Settings gets an **Admin** tab, for admins only. **Users**: name, email, teams, created, admin flag, with Disable / Enable, Make admin, Reset link. **Teams**: name, owners, number of members and boards.
- API under `/api/admin/*`, refused with 403 for everyone else.

### 8.3 Removed from a team

- When an owner removes someone, their open tabs for that team get a "removed" message and stop reconnecting. The page says "You were removed from <team>" and offers their other teams (or "ask for a new invite" if none).
- The same happens when an account is disabled or signed out elsewhere: the tab goes to the sign-in page.

### 8.4 Viewer role

- A third role, **viewer**, next to owner and member (migration: memberships allow `viewer`; invites can be for viewers).
- Viewers can read everything in the team: boards, review mode, history, export, search. Every write is refused on the server: board API, WebSocket edits (cards, drawings, accept / reject, layout) and MCP write tools. MCP read tools still work, so a viewer's agent can read boards.
- In the browser: the canvas is read-only, the inspector shows values without inputs, no Accept / Reject buttons, and a "View only" chip in the top bar.

### 8.5 Read-only share links

- Owners and members: board menu → **Share read-only link** (optionally expiring after 7 / 30 days, or never). Shows the link and a list of the board's links with **Turn off**.
- The link (`/#/s/<token>`) opens that one board, read-only and live, for anyone who has it, with no sign-in. It shows only that board: no sidebar list, no other boards, no team or member names.
- Tokens are stored hashed (table `share_links`), like invites. The server answers a share-link request with that single board only, on the API, WebSocket and assets.

### 8.6 Docker deploy and backups

- `Dockerfile` (Node 22 slim, multi-stage build), running `logicboard serve --data /data --host 0.0.0.0`. Health check on `/api/health`.
- `deploy/docker-compose.yml` with LogicBoard and Caddy (automatic HTTPS for your domain), and `deploy/Caddyfile`. The data folder is a volume.
- Built-in backups: `logicboard serve --backups <dir>` makes a consistent copy of the database every day (SQLite `VACUUM INTO`, safe while it runs) and keeps the last **14**. `logicboard backup --data <dir> <file>` makes one on demand. No `sqlite3` tool needed.
- `docs/DEPLOY.md`: step by step for a Linux server: DNS, `docker compose up -d`, first account, backups, update to a new version, restore.

### 8.7 PR comment (GitHub)

- New export format **`mermaid`**: the board's cards and links as a Mermaid flowchart (lanes as subgraphs, status in the label). GitHub draws Mermaid in comments, so no picture rendering or browser is needed in CI. Also available as `export_board format=mermaid` and in the Export menu.
- `logicboard pr-comment`: for a PR, finds the boards whose `refs.branch` is the PR's branch or whose `refs.pr` is the PR's address, and writes one comment per PR: board title, Mermaid diagram, unreviewed change sets with their summary, open questions for people, and **Open board** (a read-only share link when the board is on an account server). It updates its own comment on every push instead of adding new ones.
- Works in both modes: boards from the repo checkout (`.logicboard/`), or from the team on an account server (`--server`, token in a CI secret).
- `docs/github-action.yml`: a ready workflow (on `pull_request`) that runs it with GitHub's own `GITHUB_TOKEN`. No GitHub App to install.

### 8.8 Wrap-up

- E2e: viewer cannot edit; share link opens one board read-only and stops when turned off; admin disables a user; removed member sees the message. Unit tests for clean-up, backup, Mermaid and the PR comment text (GitHub API mocked).
- README, DEPLOY.md, ISSUES, self board (Phase 8 change set), phase8 ZIP.

## Defaults I will take unless you say otherwise

1. **GitHub** for the PR comment. The comment text is plain Markdown + Mermaid, so GitLab can come later with a small adapter. Tell me if Fastlink uses GitLab or Bitbucket.
2. **Keep versions 90 days**, keep backups 14 days.
3. **Viewers cannot add notes or comments**: fully read-only. Letting viewers leave notes is a small change if you want it.
4. **Share links can be created by owners and members**, not viewers. They never show who is in the team.
5. **The Docker image is built from this repo** (`docker compose build`); publishing it to a registry waits, like npm.
