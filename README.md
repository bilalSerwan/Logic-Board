# LogicBoard

A local-first whiteboard with **one board per feature**. AI coding agents (Claude Code, Codex CLI, Gemini CLI, Cursor, Kimi) will read and update the board through MCP, so you review a feature as a picture instead of long terminal output.

> Status: **Phase 1** (boards + canvas). Typed cards and MCP tools come in Phase 2, review mode and export in Phase 3. See [`docs/`](docs/).

![Demo board](docs/design/phase1-demo.png)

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

## What is stored where

```
<your repo>/.logicboard/
  config.json
  boards/<board>/board.json    # meaning: title, refs, cards, links, notes (source of truth)
  boards/<board>/layout.json   # positions and free Excalidraw drawings
  boards/<board>/assets/       # pasted images
```

Files are stable, sorted JSON, so they diff and review well in PRs. Edit them by hand or `git pull`: the open browser updates by itself. `.logicboard/.runtime.json` and `.logicboard/exports/` are local only (gitignored).

## Development

```bash
pnpm check                  # typecheck + lint + unit tests
pnpm test:e2e               # Playwright smoke test (builds first)
pnpm --filter @logicboard/web dev   # Vite dev server on :5173, proxies to a running `pnpm lb` on :4317
pnpm seed                   # regenerate the demo and "LogicBoard (self)" boards
```

| Package           | What                                                            |
| ----------------- | --------------------------------------------------------------- |
| `packages/core`   | Zod schemas, board store (files on disk), stable JSON           |
| `packages/server` | `logicboard` CLI, Fastify HTTP API, WebSocket hub, file watcher |
| `packages/web`    | React + Excalidraw app                                          |
