# Phase 2 acceptance run: real Claude Code

Date: 2026-12-07. Claude Code 2.1.337, headless (`claude -p`), in a fresh git repo with only `logicboard init` run in it.

## Setup

```bash
logicboard init
claude mcp add logicboard -- node /path/to/logicboard/packages/server/bin/logicboard.js mcp
```

No skill or AGENTS.md was installed. Claude worked from the MCP server's own instructions and tool descriptions only. A Chromium tab stayed open on the board while Claude ran.

## Run 1: the Phase 2 prompt (29.8 s)

> Create the Visa Auto Renew board with GET /home returning homeTitle and homeSubtitle, a Home screen and the subtitle rule

Claude's reply (verbatim):

> I created the **Visa Auto Renew** board and added 4 new cards in one change set:
>
> - **c1 GET /home** returns `homeTitle: string` and `homeSubtitle: string?`, which can be null.
> - **s1 Home** has two elements: `titleLabel` and `subtitleLabel`. Arrows show `homeTitle` feeding `titleLabel` and `homeSubtitle` feeding `subtitleLabel`.
> - **r1 Subtitle rule:** I guessed this one, because you didn't say what the rule should be. It shows the subtitle only when `homeSubtitle` has text, and hides the label otherwise (`home.homeSubtitle != null && home.homeSubtitle.trim() !== ''`). An arrow links it to `Home.subtitleLabel`.
> - **n1 Open question** on the rule: should the subtitle also depend on whether auto-renew is on? If so, `GET /home` needs a field for that, and it doesn't have one yet.
>
> Open LogicBoard → Visa Auto Renew → Review mode to check it. If you meant a different subtitle rule, answer the note and I'll change it.

It followed the workflow without being told: it created the board, grouped the work in a change set, linked the fields to the labels, put the unclear rule in a note for the person instead of guessing silently, and ended with the Review mode line.

## Run 2: follow-up, with the board open (40.7 s)

> Answer the open notes on the Visa Auto Renew board: yes, the subtitle shows only when the card's auto renew is ON. Add the cardStore with autoRenew, a renewToggle on Home, and the useHomeHeader hook that reads GET /home and cardStore.

Claude answered and resolved note n1, updated rule r1, and added `cardStore`, `renewToggle` and `useHomeHeader` with `uses` and `calls` links: 2 new cards and 3 changed. The open tab updated live, without a reload, and showed the cards in lanes:

![After run 2](design/phase2-acceptance.png)

Every card shows NEW: none of the change sets has been reviewed yet, and reviewing them is Phase 3.

## Timing

The board update itself is measured in the e2e test `packages/web/e2e/cards.spec.ts`: an MCP `upsert_state` call shows on the open canvas in under 300 ms. The 30 to 40 s above is Claude's own thinking and tool calls.
