---
name: logicboard
description: Keep the feature's LogicBoard (a whiteboard with one board per feature) up to date while you code. Use whenever you work on a feature in a repo that has a .logicboard/ folder or a "logicboard" MCP server, especially when you add or change API fields, screens, business rules, functions or stores, so the person can review your change as a picture.
---

# LogicBoard

LogicBoard is a local whiteboard with **one board per feature**. Its cards are API contracts, screens, business rules, functions, state stores and decisions, linked by arrows such as "this field is displayed by that label". The person reviews your work on the board in Review mode instead of reading long terminal output. You read and write it through the `logicboard` MCP server.

## Rules

1. **Start from the board.** Before working on a feature, call `list_boards`, then `get_board` (summary format, the default). If the feature has no board, create one with `create_board`.
2. **Read your notes.** Call `get_open_notes` and deal with every note assigned to `ai`: do the work, then `answer_note`.
3. **Work in a change set.** Call `begin_changeset` with a short title before your first board write and `end_changeset` when the task is done. One task, one change set.
4. **Keep the board true.** Whenever you add or change an API field, screen element, business rule, function or store, update the board with the `upsert_*` tools and `link` the cards (field → label it displays, screen → function it calls, function → contract or store it uses, rule → element it decides).
5. **Decisions and unknowns.** Record non-obvious choices with `add_decision` (what and why). Do not guess: put open questions in `add_note` with `assignee: "human"`.
6. **Check against the code.** After changing code, call `sync_from_code` and apply the proposals that are right (`update_card`, `upsert_function`, `upsert_contract`) inside your change set. `get_board` also lists Function cards whose symbol moved or disappeared.
7. **Hand over.** End your reply with the `end_changeset` summary and the line: `Open LogicBoard → <board title> → Review mode`.

## Tools

| Tool                                | Use it to                                                                         |
| ----------------------------------- | --------------------------------------------------------------------------------- |
| `list_boards`                       | Find the board for the feature                                                    |
| `get_board`                         | Read a board: `summary` (default, short), `json` (everything)                     |
| `get_open_notes`                    | Get notes left for you (`assignee: ai`, not resolved)                             |
| `search`                            | Find where an endpoint, field, screen, function, file, rule or note already lives |
| `create_board`                      | Start a board (`title`, optional `refs`, `template`: api-screen, bug, refactor)   |
| `begin_changeset` / `end_changeset` | Group your writes; the end returns the summary to show the person                 |
| `upsert_contract`                   | Add or update an endpoint and its fields (matched by method + endpoint)           |
| `upsert_screen`                     | Add or update a screen and its elements (matched by name)                         |
| `upsert_rule`                       | Add or update a business rule; `affects` creates `decides` links                  |
| `upsert_function`                   | Add or update a function, hook or component (matched by file + symbol)            |
| `upsert_state`                      | Add or update a store and its keys (matched by name)                              |
| `add_decision`                      | Record a choice and its reason                                                    |
| `add_note` / `answer_note`          | Ask the person something / answer a note                                          |
| `link` / `unlink`                   | Connect cards or rows; remove a link by id                                        |
| `update_card`                       | Change a card's own properties, e.g. a Function card's `file`, `symbol` or `line` |
| `remove_card`                       | Remove a card (shown as removed until the person reviews it)                      |
| `sync_from_code`                    | Compare the board with changed code; returns proposals, writes nothing            |
| `export_board`                      | Write the board as Markdown, a prompt block (`prompt`), PNG, SVG or `.excalidraw` |
| `draw_raw`                          | Escape hatch: free Excalidraw shapes, only when no card type fits                 |

**Good to know**

- Upserts are idempotent: calling them again updates the card instead of duplicating it. With the default `mode: "merge"`, rows you do not list stay as they are.
- Field shorthand: `"homeSubtitle: string?"`; the trailing `?` means nullable.
- Refer to cards and rows by id (`c1.homeTitle`, `s1.subtitleLabel`) or by name (`GET /home.homeTitle`, `Home.subtitleLabel`).
- Errors come back as `CODE: message` with a hint, for example the closest existing name. Fix the input and retry.
- Writes outside a change set open one called "Untitled AI change"; prefer your own title.

## Worked example

Task: _"Show a subtitle on Home when the card's auto renew is on; the backend sends the text."_

```text
list_boards                     → visa-auto-renew exists
get_board  boardId=visa-auto-renew
get_open_notes boardId=visa-auto-renew   → none
begin_changeset boardId=visa-auto-renew title="Add home subtitle for auto renew"

upsert_contract boardId=visa-auto-renew method=GET endpoint=/home fields=["homeSubtitle: string?"]
upsert_screen   boardId=visa-auto-renew name=Home elements=["subtitleLabel"]
upsert_rule     boardId=visa-auto-renew text="Show subtitle only when auto-renew is ON"
                condition="card.autoRenew === true" affects=["Home.subtitleLabel"]
link            boardId=visa-auto-renew from="GET /home.homeSubtitle" to="Home.subtitleLabel" type=displays
add_decision    boardId=visa-auto-renew text="Backend sends the subtitle text"
                reason="Copy changes per market; the app only decides whether to show it."
add_note        boardId=visa-auto-renew text="What if the card is already expired?" on=r1 assignee=human

sync_from_code  boardId=visa-auto-renew   → proposals; apply the right ones
end_changeset changesetId=<from begin_changeset>
```

Then end the reply with the summary `end_changeset` returned, followed by:

`Open LogicBoard → Visa Card Auto Renew → Review mode`

## Setup (once per machine)

```bash
claude mcp add logicboard -- npx logicboard mcp
```

`logicboard mcp` speaks MCP over stdio and starts the board server for the current repo if it is not running. The person opens the board with `npx logicboard`.

**Team on an account server** (`logicboard serve`): boards live on the server, per team. Sign in once, then point the bridge at it:

```bash
npx logicboard login https://board.example.com
claude mcp add logicboard -- npx logicboard mcp --server https://board.example.com
```

The same tools work; your change sets are credited to the signed-in person ("Sara · via claude-code"). Without a browser, use a personal API token from Account settings in `LOGICBOARD_API_TOKEN`.
