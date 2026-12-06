# Phase 1 plan — Boards + canvas

Status: **done** (Dec 6, 2026). See "Outcome" at the end · Covers FR-01, FR-02, FR-04 and FR-08 · Builds on [`PLAN.md`](./PLAN.md)

**Done when** (from BUILD_PROMPT §10):

1. `npx logicboard` opens the app.
2. I can create, rename and archive boards in the sidebar.
3. Free Excalidraw drawing works and is saved to `layout.json`.
4. Editing a board file on disk updates the open browser.

**Not in Phase 1:** typed cards, links, lanes, auto-layout, MCP tools, review mode. The `logicboard mcp` command exists but only prints "available in Phase 2".

## Versions and three small deviations

Checked against npm today:

| Item | Spec said | Plan | Why |
|---|---|---|---|
| Node | 20 | **≥ 22 LTS** | Node 20 reached end of life in April 2026, and `chokidar` 6 needs Node ≥ 22.22 |
| TypeScript | — | **6.0.x, pinned** | TypeScript 7 is out, but `typescript-eslint` supports only `< 6.1` |
| Zod | — | **4.x** | Current major; small syntax changes (`z.iso.datetime()`), already applied in PLAN §2 |

Everything else follows the spec: React **18**, Vite 8, `@excalidraw/excalidraw` 0.18, Fastify 5, Vitest 5 and Playwright (pre-installed).

## Steps (one commit each; the app runs after every step)

### Step 1.1 — `chore: scaffold pnpm monorepo`

- Root files:
  - `package.json` with the scripts `dev`, `build`, `test`, `lint`, `typecheck` and `check`, where `check` runs the other three.
  - `pnpm-workspace.yaml`
  - `tsconfig.base.json`: `strict`, `noUncheckedIndexedAccess`, `exactOptionalPropertyTypes`
  - `eslint.config.js` (flat config, `typescript-eslint`, with `no-explicit-any: error` in core)
  - `.prettierrc`, `.editorconfig`, `.gitignore`, and `vitest.workspace.ts`
- Empty packages, each with one passing test:
  - `@logicboard/core`
  - `@logicboard/web`
  - `logicboard` (the server; this name becomes the `npx` package, and it is still free on npm)
- **Check:** `pnpm i && pnpm check` passes.

### Step 1.2 — `feat(core): schemas, stable JSON and board store`

- `schema.ts`: the full schema from PLAN §2. Adding card types now costs almost nothing; Phase 2 only uses them.
- `ids.ts`: slug from the title, with a suffix on collision (`login-2`).
- `stable-json.ts`: keys in schema order, 2-space indent, trailing newline.
- `store/fs.ts`:
  - Atomic writes: write a temp file, then rename it.
  - Reads `.logicboard/`, and creates `config.json` and `boards/` on `init`.
- `store/board-store.ts`:
  - Board operations: `list`, `get`, `create`, `rename`, `archive`, `unarchive`, `setFree(boardId, elements, files)` and `reloadFromDisk(boardId)`.
  - It emits `changed {boardId, rev}`.
  - Every write is validated with Zod. Errors are formatted as `board.json › cards[2].method: expected one of GET|POST|…`.
  - **Rename changes only `title`.** The slug and folder stay the same, so links, Jira refs and git history don't break.
  - **Archive** sets `archived: true` and leaves the folder in place. Unarchive is in the sidebar's Archived section.
- **Tests:**
  - Round-trip (write → read gives the same data, and writing twice gives byte-identical files).
  - Slug collision.
  - Rename keeps the slug.
  - Archive and unarchive.
  - An invalid `board.json` produces a readable error and the last valid copy is kept.
  - Atomic write leaves no partial file.

### Step 1.3 — `feat(server): HTTP API, WebSocket hub, file watcher`

- **Fastify app:**
  - `GET /api/boards`
  - `POST /api/boards {title}`
  - `PATCH /api/boards/:id {title?, archived?}`
  - `GET /api/boards/:id` → `{board, layout, rev}`
  - `POST /api/boards/:id/assets` (image upload for Excalidraw image elements → `assets/`)
  - `GET /assets/:board/:file`
  - `GET /api/health`
- **WebSocket `/ws`:**
  - Client → server: `subscribe {boardId}` and `layout:set-free {boardId, baseRev, elements, files}`.
  - Server → client: `board:snapshot`, `boards:list` (sidebar refresh for every tab) and `error`.
  - A stale `baseRev` gets a fresh snapshot back, never a silent overwrite.
- **Watcher** (`chokidar` on `.logicboard/boards/**`):
  - Ignores the server's own writes (by content hash), so an external edit or `git pull` triggers `reloadFromDisk` and a broadcast.
  - Invalid external edits send `error` with the file and Zod path, and the last valid state stays on screen.
- **Runtime:**
  - Binds to `127.0.0.1` only.
  - Uses port 4317, or the next free port if that one is taken.
  - Writes `.logicboard/.runtime.json`, which is gitignored and deleted on exit.
- **Tests:**
  - REST, through `fastify.inject`.
  - WebSocket flow with a real client: subscribe, receive the snapshot, set free elements, check that a second client receives them.
  - Watcher: edit `board.json` on disk → a snapshot arrives within 300 ms.
  - Port fallback.

### Step 1.4 — `feat(web): app shell, sidebar and Excalidraw canvas`

- **App setup:** Vite + React 18, `tokens.css` from DESIGN §3 (light and dark), and a zustand store fed by one reconnecting WebSocket client.
- **Top bar:** board title with inline rename, a placeholder `+ link` chip, a theme toggle, and disabled placeholders for Review and Export (Phase 3).
- **Sidebar:**
  - Search filter, board list, `+ New board` (inline title input).
  - Double-click to rename; a `⋯` menu with Rename and Archive.
  - Archived (n) ▸ section with Unarchive.
  - `[` collapses the sidebar.
- **Canvas** (Excalidraw with all free tools: rectangle, ellipse, diamond, arrow, line, free draw, text, image):
  - `onChange` is debounced by 400 ms and sends `layout:set-free` only when an element's `version` changed, so no echo loop.
  - Remote snapshots are applied with `updateScene`, merging by element id with the higher `version` winning, and are deferred while the pointer is down.
  - Pasted images go to `assets/` through the upload endpoint, and `layout.files` stores only the path. No data URLs end up in git.
  - Deleted elements are dropped before saving, so `layout.json` stays small.
  - The viewport (scroll, zoom) is kept in `localStorage`, not in git.
- **Local-first:** Excalidraw's fonts are served by our server (`EXCALIDRAW_ASSET_PATH`), not by a CDN, so the app works offline.
- **States:** empty workspace, empty board, and an amber "Reconnecting…" banner (read-only while disconnected).

### Step 1.5 — `feat(cli): logicboard, init and the demo repo`

- `bin/logicboard`:
  - `logicboard` (default): finds the repo root (the nearest folder with `.git`, else the current folder), starts the server, and opens the browser with `open`.
  - `logicboard init`: creates `.logicboard/` and a sample board, adds `.logicboard/.runtime.json` and `.logicboard/exports/` to `.gitignore`, and prints the `claude mcp add` line.
  - `logicboard mcp`: placeholder until Phase 2.
- **Build:**
  - `tsc` for core and server; no bundler needed.
  - `vite build` for web; its output is copied into `logicboard/dist/web`, so the one npm package serves the UI.
  - Until it is published, run it with `pnpm lb` from the repo, or with `npx /abs/path/to/packages/server` in any other repo.
- **Seeds:**
  - `examples/demo-repo/.logicboard/` with the "Visa Card Auto Renew" board (title, refs and a hand-drawn sketch for now; typed cards arrive in Phase 2).
  - The **"LogicBoard (self)"** dogfood board at the repo root, showing Phase 1 as a free drawing.

### Step 1.6 — `test(e2e): Phase 1 smoke test`

One Playwright test, which runs the acceptance criteria:

1. Start `logicboard` on a temp copy of the demo repo.
2. Create, rename and archive a board in the UI.
3. Draw a rectangle → `layout.json` contains it.
4. Edit `board.json`'s `title` on disk → the top bar updates in under 1 s.

## Risks for this phase

| Risk | Plan |
|---|---|
| Excalidraw `onChange` fires constantly, and applying remote scenes can echo back | Compare element `version`s, skip changes that came from the server, and wait for the pointer to come up |
| Two tabs editing free drawings | Merge per element by `version`. True multi-user editing is out of scope |
| Self-write detection on a slow disk | Hash of the last written content per file, not timestamps |
| Windows paths / atomic rename | Use `path` everywhere, and retry `rename` on `EPERM` (CI on Windows can come later) |
| Excalidraw bundle size and its ESM/CSS setup in Vite 8 | Load the canvas lazily and spike it in Step 1.4 first. If it breaks, fall back to Vite 7 |

## New dependencies in this phase

`@fastify/websocket` and `@fastify/static` (WebSocket and static files on the same port), `chokidar`, `zustand`, `open`, plus dev-only `tsx` (runs TypeScript directly in `pnpm dev`, no build step). All of them were listed in PLAN §4, except `tsx`.

## How you'll check it at the end

```bash
pnpm i && pnpm check && pnpm test:e2e
```

```bash
pnpm lb --cwd examples/demo-repo
```

Then: create, rename and archive a board, draw something, run `git diff` on `layout.json`, and edit `board.json` in your editor to watch the browser update.

## Outcome

All four acceptance criteria are covered by `pnpm test:e2e` (2 Playwright tests) plus 68 unit and integration tests.

Found and fixed along the way:

- **Lost drawings on board switch.** Closing a canvas flushed it while Excalidraw already reported an empty scene, which was saved as "delete everything". The canvas now sends only a pending edit, using the scene from its last change. Regression tests are in `packages/web/test/sync.test.ts`.
- **Board created twice by the watcher.** A new board's folder appears before its `board.json`, and the watcher briefly treated that as a removal. The store now ignores folder events for boards it already knows.
- **Missing static files got `index.html`.** The single-page fallback now applies only to paths without a file extension, so a missing font returns a real 404.
- **Board ⋯ menu hidden from keyboard and screen readers.** It used `visibility: hidden`; it now fades in with opacity and shows on focus.

Known limits, for Phase 2:

- The static file list is read at server start, so rebuilding the web app needs a server restart. This only affects development.
- `npx logicboard` needs the package published. Until then, use `pnpm lb` or `node packages/server/bin/logicboard.js`.
