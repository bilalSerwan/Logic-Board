# LogicBoard — BRD for a visual, AI-connected feature whiteboard

Dec 6, 2026 · @Bilal Seerwan

LogicBoard is a whiteboard where each feature gets its own board, and any AI coding agent can read and update that board through MCP. The agent keeps the drawing up to date, so you review a feature as a picture instead of reading long CLI output.

## Problem and goal

When Claude Code (or Codex, Gemini CLI, Kimi) builds a feature, it explains its work as long blocks of terminal text. Logic, backend contracts, screens and functions are all mixed together, so it is hard to review, and cases get forgotten after a few days.

The team already sketches in Excalidraw, but those sketches are made by hand and go stale as soon as the code changes.

**Goal:** one board per feature that shows, at a glance:

- the **backend contract** (fields, types, endpoints)
- the **screens** that use it, and which field shows where
- the **logic rules** ("show subtitle only if X")
- the **functions** that do the work, linked to their files
- **sticky notes** for open questions, edge cases and decisions

The AI writes and updates the board as it works. A person reviews it, moves things, adds notes, and the AI reads those changes back as context.

**Example (your Visa Card Auto Renew sketch):** the backend adds `homeTitle` and `homeSubtitle`. The agent adds both fields to the *BE Contract* card, draws an arrow to the *Home* screen card, and adds a logic card: "Show `homeSubtitle` under the title only when auto-renew is ON." You understand the change in five seconds without reading the diff.

## Existing tools and the gap

Several tools already let an AI draw on a whiteboard through MCP. None of them keeps a **per-feature, structured spec board inside the repo** that stays in sync with the code. That gap is what LogicBoard fills. The closest starting point is the community Excalidraw MCP server, which can be forked.

| Tool | What it does today | What is missing for this use case |
| --- | --- | --- |
| [mcp\_excalidraw (yctimlin)](https://github.com/yctimlin/mcp_excalidraw) | Live Excalidraw canvas, 26 MCP tools, CLI and REST API; works with Claude Code, Codex, Cursor | Shapes only: no card types (contract, screen, rule), no board-per-feature, no code links |
| [Official Excalidraw MCP App](https://mcpservers.org/remote-mcp-servers/excalidraw-app-demo) | Hosted; draws diagrams inline in Claude chat | One-off drawings, not a saved project board |
| [tldraw MCP App](https://tldraw.dev/blog/tldraw-mcp-app) | Full tldraw canvas inside the chat; you edit, the agent sees your changes | Generic canvas; nothing stored per feature in your repo |
| [draw.io MCP (official)](https://github.com/jgraph/drawio-mcp) | Draws draw.io XML, CSV or Mermaid diagrams; hosted or local | Formal diagram tool; no sticky notes, no review flow |
| [Miro MCP (official)](https://developers.miro.com/docs/miro-mcp) | Board to code and code to board; reads PRDs and diagrams, writes architecture back | Closest in idea, but paid, cloud-only, and boards live outside the repo |
| FigJam via Figma MCP | Already connected in your Claude account; can generate FigJam diagrams | Same as Miro: outside the repo, not code-aware |

**What to try this week before building:** install `mcp_excalidraw` in Claude Code and ask it to draw the Visa Auto Renew feature. If plain shapes are enough, you may not need to build. If you keep wishing for typed cards, saved boards per feature and "what changed" reviews, build LogicBoard on top of it.

## Product concept and core objects

A **workspace** is one code repo. A workspace holds many **boards**, one per feature ("Visa Card Auto Renew", "Login with OTP"). A board holds **cards** connected by **links**. Every card has a type, so the AI and the reviewer both know what it means. It is not just a rectangle.

| Card type | Looks like | Holds | Example |
| --- | --- | --- | --- |
| BE Contract | Yellow sticky with a code font | Endpoint, method, fields with types, nullable, sample JSON | `GET /home` returns `homeTitle: string`, `homeSubtitle: string?` |
| Screen | Phone frame | Screen name, the UI elements on it, optional screenshot | Home: title label, subtitle label, renew toggle |
| Logic Rule | Diamond or blue card | One rule in plain words plus the condition | Show subtitle only when `autoRenew == true` |
| Function | Rounded box with a file icon | Function name, file path, line, short description | `formatRenewDate()` in `src/utils/date.ts:42` |
| State / Store | Cylinder | Store or state shape and who writes it | `cardStore.autoRenew` |
| Sticky Note | Classic sticky | Free text: questions, edge cases, TODOs | "What if the card expired already?" |
| Decision | Green card | What was decided, why, date, who | Keep subtitle optional because old cards have none |
| Free shape | Any Excalidraw shape | Sketches and arrows | Hand-drawn flow |

**Link types** carry meaning too: `displays` (contract field → screen element), `calls` (screen → function), `uses` (function → contract), `decides` (rule → screen element), `note-on` (sticky → any card).

**Each card can show a status badge:** `new`, `changed`, `removed`, `unchanged`. After the agent finishes a task, the board highlights what it touched, so the review is visual.

## Architecture

&#91;embedded content: LogicBoard architecture · agents, local server, canvas, repo\]

Any MCP client talks to one local server. The board store is the single source of truth: it saves to your repo and pushes every change to the open canvas, and your edits on the canvas flow back so the agent can read them.

## Functional requirements

The 26 requirements below are grouped by area. **Must** items are the MVP. **Should** and **Could** items come in later phases.

| ID | Area | Requirement | Priority |
| --- | --- | --- | --- |
| FR-01 | Boards | Create, rename, archive and list boards; one board = one feature | Must |
| FR-02 | Boards | Boards are saved as files inside the repo (`.logicboard/`) so they are versioned with git | Must |
| FR-03 | Boards | Link a board to a git branch, Jira ticket or PR URL | Should |
| FR-04 | Canvas | Excalidraw-based canvas: rectangles, circles, arrows, free draw, text, images | Must |
| FR-05 | Canvas | Typed cards (BE Contract, Screen, Logic Rule, Function, State, Sticky, Decision) with their own look and form fields | Must |
| FR-06 | Canvas | Typed links between cards (`displays`, `calls`, `uses`, `decides`, `note-on`) | Must |
| FR-07 | Canvas | Auto-layout: lanes from left to right (Contract → Logic → Screens) when the AI adds cards | Must |
| FR-08 | Canvas | Real-time update: when the AI writes, the open browser tab updates live | Must |
| FR-09 | Canvas | Click a Function card to open the file at that line in VS Code or Cursor | Should |
| FR-10 | Canvas | Paste or upload screenshots onto Screen cards | Should |
| FR-11 | AI / MCP | MCP server exposing board read and write tools (see MCP tool specification) | Must |
| FR-12 | AI / MCP | Works with any MCP client: Claude Code, Claude Desktop, Codex CLI, Gemini CLI, Cursor, Kimi | Must |
| FR-13 | AI / MCP | AI reads the board as structured JSON plus a short text summary, not only as pixels | Must |
| FR-14 | AI / MCP | AI can get a PNG/SVG snapshot of the board to check the layout | Should |
| FR-15 | AI / MCP | AI reads human sticky notes and comments assigned to it and answers them | Should |
| FR-16 | Sync | `sync_from_code`: AI scans changed files and proposes card updates (new fields, renamed functions) | Should |
| FR-17 | Sync | Card-to-code links track file path plus symbol name, and warn when the symbol disappears | Should |
| FR-18 | Review | Each agent session is saved as a "change set"; cards get a `new` / `changed` / `removed` badge | Must |
| FR-19 | Review | "Review mode" dims unchanged cards and shows the change-set summary on the side | Must |
| FR-20 | Review | Accept or reject each AI change from the board | Could |
| FR-21 | Review | Board history with a timeline slider (from git commits) | Could |
| FR-22 | Export | Export board as PNG, SVG, `.excalidraw` and Markdown spec | Must |
| FR-23 | Export | Export the board as a prompt block the user can paste into any AI tool | Should |
| FR-24 | Templates | Board templates: "API + Screen feature", "Bug investigation", "Refactor" | Could |
| FR-25 | Search | Search across all boards for a field, function or rule | Should |
| FR-26 | Languages | UI supports English first; Arabic and Kurdish RTL later | Could |

## MCP tool specification

The MCP server exposes high-level tools that speak in cards, not pixels. The server does the layout, so any model (Claude, GPT, Gemini, Kimi) can use it without placing x/y coordinates by hand.

| Tool | Input | Output | Notes |
| --- | --- | --- | --- |
| `list_boards` | — | Boards with id, title, last change |  |
| `create_board` | title, template?, links? | board id |  |
| `get_board` | board id, format: `json` \| `summary` \| `png` | Cards, links, notes; or a text summary; or an image | Default `summary` keeps tokens low |
| `upsert_contract` | board id, endpoint, method, fields\[\] {name, type, nullable, description} | card id, diff of fields | Adds or updates one BE Contract card |
| `upsert_screen` | board id, name, elements\[\], screenshot? | card id |  |
| `upsert_rule` | board id, text, condition?, affects\[\] | card id | Links to screen elements automatically |
| `upsert_function` | board id, name, file, line?, description | card id |  |
| `add_note` | board id, text, attach\_to?, assignee: `human` \| `ai` | note id | Questions and edge cases |
| `link` | from, to, type | link id | Link types from the concept section |
| `remove_card` | card id, reason | ok | Marked `removed` in review mode before it is deleted |
| `begin_changeset` / `end_changeset` | board id, title | change-set id, summary | Wraps one AI task so it can be reviewed |
| `get_open_notes` | board id? | Notes assigned to AI | The agent reads what the human asked |
| `export_board` | board id, format | file path | png, svg, excalidraw, md |
| `draw_raw` | board id, excalidraw elements\[\] | ids | Escape hatch for free drawing |

**Agent instructions (shipped as a Claude Code skill and an `AGENTS.md` snippet):** "Before coding a feature, call `get_board`. When you change a contract, screen, rule or function, update the board inside a change set. End every task with `end_changeset` and tell the user to open the board."

## Data model and file format

Boards live in the repo as plain JSON, so they get reviewed in PRs like code. Meaning (cards and links) is kept separate from drawing (Excalidraw elements). The AI edits the meaning, and the drawing is rebuilt from it plus any manual moves.

```
.logicboard/
  config.json                 # workspace settings
  boards/
    visa-auto-renew/
      board.json              # cards, links, notes (source of truth)
      layout.excalidraw       # positions + free drawings
      changesets/
        2026-12-06-add-home-fields.json
      assets/home.png
```

**board.json (shortened example):**

```json
{
  "id": "visa-auto-renew",
  "title": "Visa Card Auto Renew",
  "refs": { "jira": "FL-1234", "branch": "feature/visa-auto-renew" },
  "cards": [
    { "id": "c1", "type": "contract", "endpoint": "GET /home",
      "fields": [
        { "name": "homeTitle", "type": "string", "nullable": false, "status": "new" },
        { "name": "homeSubtitle", "type": "string", "nullable": true, "status": "new" } ] },
    { "id": "s1", "type": "screen", "name": "Home",
      "elements": ["titleLabel", "subtitleLabel", "renewToggle"] },
    { "id": "r1", "type": "rule", "text": "Show subtitle only when auto-renew is ON",
      "condition": "card.autoRenew === true" },
    { "id": "f1", "type": "function", "name": "useHomeHeader",
      "file": "src/features/home/useHomeHeader.ts", "symbol": "useHomeHeader" }
  ],
  "links": [
    { "from": "c1.homeTitle", "to": "s1.titleLabel", "type": "displays" },
    { "from": "c1.homeSubtitle", "to": "s1.subtitleLabel", "type": "displays" },
    { "from": "r1", "to": "s1.subtitleLabel", "type": "decides" }
  ],
  "notes": [ { "id": "n1", "text": "What if the card is already expired?", "assignee": "ai", "on": "r1" } ]
}
```

## Non-functional requirements

| Area | Requirement |
| --- | --- |
| Local-first | Runs fully on the developer's machine (`npx logicboard`); no account needed; works offline after first load |
| Speed | Canvas update visible less than 300 ms after an MCP write; `get_board summary` under 2,000 tokens for a 40-card board |
| Model-agnostic | Only standard MCP (stdio and Streamable HTTP); no Claude-only features in the core |
| Versioning | Board files are stable, sorted JSON so git diffs are small and readable |
| Security | Local server binds to 127.0.0.1 by default; optional token for remote/team mode; never sends code to any third party |
| Reliability | Every write is validated with a schema (Zod); invalid writes are rejected with a clear error the AI can fix |
| Collaboration (later) | Self-hosted team mode on the Fastlink server with live cursors (Excalidraw collab or Yjs) |
| Accessibility | Keyboard navigation for cards; readable in light and dark mode |

## MVP scope and phases

The MVP takes about 3–4 weeks of evenings with Claude Code: a local board for one repo that Claude Code can draw on and you can review. Each phase ends with a working demo on the Visa Auto Renew feature.

1. **Phase 0 — Try what exists (1–2 days).** Install `mcp_excalidraw` in Claude Code, draw the Visa feature, and write down what is missing. That list is the real backlog.
2. **Phase 1 — Board + canvas (week 1).** Monorepo, local server, Excalidraw canvas in React, `.logicboard/` file storage, live WebSocket updates. FR-01, 02, 04, 08.
3. **Phase 2 — Typed cards + MCP (week 2).** Card renderers, typed links, auto-layout in lanes, MCP tools `get_board`, `upsert_*`, `link`, `add_note`. FR-05, 06, 07, 11, 12, 13.
4. **Phase 3 — Review mode (week 3).** Change sets, status badges, review panel, export to PNG and Markdown. FR-18, 19, 22. **Gate:** use it for one real Fastlink feature before going further.
5. **Phase 4 — Code awareness (later).** Open-in-editor, `sync_from_code`, symbol tracking, AI answers sticky notes. FR-09, 15, 16, 17.
6. **Phase 5 — Team mode (later).** Self-hosted on the Fastlink server, live cursors, Jira links, templates, search.

**Suggested stack** (fits your React / React Native skills): TypeScript monorepo (pnpm), `@excalidraw/excalidraw` + React + Vite for the canvas, Node + Fastify + `ws` for the local server, `@modelcontextprotocol/sdk` for MCP, Zod for schemas, `elkjs` or `dagre` for auto-layout.

## Kickoff prompt for Claude Code

Paste this into Claude Code in an empty folder, with this document saved as `docs/BRD.md`. It asks for a plan first, so you can check it before any code is written.

```markdown
You are building "LogicBoard": a local-first whiteboard where each feature has its own board,
and AI coding agents read and update the board through MCP. Read docs/BRD.md fully first.

Goal of this session: Phase 1 + Phase 2 from the BRD (board storage, Excalidraw canvas,
typed cards, typed links, auto-layout, MCP server).

Constraints:
- TypeScript pnpm monorepo: packages/core (schemas + board store), packages/server
  (Fastify + WebSocket + MCP over stdio and Streamable HTTP), packages/web (React + Vite +
  @excalidraw/excalidraw).
- Boards are saved in <repo>/.logicboard/boards/<slug>/board.json (meaning) and
  layout.excalidraw (positions). board.json is the source of truth.
- All writes are validated with Zod. MCP tools speak in cards, never raw x/y.
- Card types: contract, screen, rule, function, state, note, decision.
  Link types: displays, calls, uses, decides, note-on.
- Auto-layout in lanes left to right: Contract -> Logic/Function -> Screen. Use elkjs.
- Live update: a write through MCP shows in the open browser in under 300 ms.
- One command to run: `npx logicboard` starts the server and opens the browser;
  `claude mcp add logicboard -- npx logicboard mcp` registers it.

Steps:
1. Propose the folder structure, the Zod schemas and the MCP tool list. Wait for my OK.
2. Build core + server + web. Write tests for the board store and for each MCP tool.
3. Seed a demo board "Visa Card Auto Renew": contract GET /home with homeTitle and
   homeSubtitle, Home screen, rule "show subtitle only when autoRenew is ON".
4. Write a SKILL.md for agents: read the board before coding, update it inside a
   change set, finish with a summary.
5. Show me how to run it, and list what is left for Phase 3 (review mode).
```

**Before running it:** ask Claude Code to add the `mcp_excalidraw` repo as reference only, so it can reuse ideas for the canvas sync without copying the whole project.
