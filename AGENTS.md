# Agent instructions

This repo uses **LogicBoard**: a local whiteboard with one board per feature, stored in `.logicboard/`. You update it through the `logicboard` MCP server (`npx logicboard mcp`, or `npx logicboard mcp --server <url>` for a team's account server), and the person reviews your change there as a picture.

## Rules for every coding agent

1. Before working on a feature, call `list_boards`, then `get_board` (summary). If no board exists for the feature, create one with `create_board` (a `template` such as `bug` or `api-screen` gives a skeleton to fill in). Use `search` to find whether an endpoint, field or function is already on a board before adding it.
2. Call `get_open_notes` and address the notes assigned to `ai` (finish with `answer_note`).
3. Wrap your task in `begin_changeset` / `end_changeset`.
4. Whenever you add or change an API field, screen element, rule, function or store, update the board with the `upsert_*` tools and `link` them.
5. Record non-obvious choices with `add_decision`; put unknowns in `add_note` with `assignee: "human"` instead of guessing.
6. After changing code, call `sync_from_code` and apply the proposals that are right with `update_card` / `upsert_function` / `upsert_contract`.
7. End your reply with the `end_changeset` summary and: `Open LogicBoard → <board> → Review mode`.

Tool list, input shorthand and a worked example: [`skills/logicboard/SKILL.md`](skills/logicboard/SKILL.md).

## Do not

- Edit `.logicboard/boards/*/board.json` by hand when the MCP server is available: the tools validate and record your change for review.
- Use `draw_raw` for things a card type covers (contracts, screens, rules, functions, state, decisions, notes).
