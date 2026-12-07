# Known issues and follow-ups (updated after Phase 6, Dec 7, 2026)

You asked me to log issues for the end instead of stopping. None of these block the MVP. In rough order of importance:

## Behaviour

1. ~~No reject~~: done in Phase 6 (Reject / Reject all). Reject works per card (with its links and notes), not per row, and a person's later edit to a rejected card is dropped with it.
2. **PNG / SVG / .excalidraw exports need an open board tab** (decided in PHASE3_PLAN). Without a tab, MCP `export_board`, `get_board format=png` and `logicboard export` return a clear 503 or error telling you to open the board; Markdown works everywhere. Follow-up if this hurts: optional headless rendering with the pre-installed Chromium.
3. **Badges pile up until accepted.** Every AI write since the last review stays NEW / CHANGED. Accept all in review mode clears them. Intended, but large boards with many old changes get noisy.
4. **A board an agent creates does not open in the browser by itself.** It shows up in the sidebar live; click it. A follow-up could focus a new board when nothing else is open.
5. **`R` toggles review mode** and so replaces Excalidraw's `R` shortcut for rectangles (`2` still works). Change it if you use `R` for rectangles.
6. **Accept all ends the open change set.** If the agent is still working, its next write starts a new "Untitled AI change". Its `end_changeset` call still succeeds and returns the summary.

## Layout and drawing

7. **A "calls" arrow from a whole Screen card** starts at the middle of the screen frame and can cross other arrows when the screen is tall. Follow-up: anchor it to the frame edge nearest the target.
8. **ELK is kept only to give the first order**, because the BUILD_PROMPT names elkjs; our own lane pass does the rest. If you are happy to drop elkjs, the install shrinks by about 8 MB (elkjs on disk) with no visible change.
9. **Long row labels are cut** with "…" on cards. In review mode the new value is kept and the old value is shortened first ("homeTit… → number"). The full text is in the inspector.
10. **The change-set bar shows the newest unreviewed change set** and "+N earlier". There is no picker for older change sets yet.

## Process

11. ~~The BRD's Phase 3 gate~~: done. You tried it on a real feature before Phase 4.
12. **The repository has no remote**, so nothing is pushed. Commits are local on `main`.

## Code awareness (Phase 4)

13. **The scanner reads lines, not syntax.** A declaration split over unusual lines, or one built by a macro or decorator, can be missed and reported as "not in <file>". The fix is to correct the card, or tell me the pattern so I can add it.
14. **Function cards cannot link to other Function cards.** The board model allows `uses` only from a function to a contract or a store, so "this function calls that function" cannot be drawn. That is a BRD-level choice; adding a function → function link type is easy if you want it.
15. **"Moved" is looked for nearby only:** the same folder and the files changed on the branch. A function moved to a far folder in an old commit is reported missing, and `sync_from_code` then lists the new exports to pick from.
16. **Contract ↔ type matching is a heuristic:** by name (`HomeResponse` ↔ `GET /home`) or by at least two shared fields. Unusual names may not match; the agent can still update the contract itself.
17. **In auto mode, Claude Code checks each MCP call** with a service that sometimes does not answer. Allowing `mcp__logicboard` in `.claude/settings.json` avoids it (now in the README).

## Team mode (Phase 5)

18. **The token travels over plain HTTP.** On a shared network anyone who can sniff traffic can read it. Keep the server on a trusted network or VPN, or put a TLS reverse proxy (Caddy, nginx) in front. LogicBoard does not do TLS itself.
19. **One shared token, no accounts or read-only access.** Changing the token means restarting the server; people then open the new link. Names on cursors are self-chosen, not verified. Change sets made in the browser are recorded as "human", not per person.
20. **Free drawings are last-write-wins** when two people draw at the same moment on the same board (cards are safe: they merge per op). Yjs was not added; tell me if you see lost strokes.
21. **No auto-commit** of board files on the team server. Someone has to commit `.logicboard/` changes.
22. **Templates are a fixed list** (blank, api-screen, bug, refactor). Custom templates from a repo folder would be a small follow-up.
23. **Search is substring only** (no fuzzy match, no ranking beyond "card name first"), and it searches archived boards too.
24. **RTL (Arabic, Kurdish)** is not done yet (FR-26), as decided.

## Phase 6

25. **Screenshots are stored per board** in `assets/`. Replacing one leaves the old file there (harmless; delete old `shot-*` files by hand if the folder grows). Dropping an image straight onto a card on the canvas still makes a free image; use paste with the card selected, or the inspector.
26. **"Copy as prompt" needs clipboard permission**, which browsers only give on `http://localhost` / `127.0.0.1` or HTTPS. On a team server over plain HTTP, use `logicboard export <board> --format prompt` or MCP `export_board format=prompt` instead.
27. **History (FR-21) moved to Phase 7**, because boards move to the server's database there.

## Phase 7 (accounts, teams, history)

28. **Needs Node 22.5 or newer for `logicboard serve`** (built-in SQLite). Node prints no warning: LogicBoard hides only the "SQLite is experimental" one. Local mode still runs on any Node 22.
29. **Every save keeps a version, with no clean-up yet.** A busy board grows the database by its size per save (layout too). Fine for months of normal use; a "keep the last N days" setting is a small follow-up.
30. **No email.** Forgot-password works through a reset link from an owner or the admin. The admin has no screen of their own yet (no user list across teams); they act as owner in their teams.
31. **A removed member's open tab closes and then keeps trying to reconnect** (shown as "Reconnecting…") until they reload and see they are out of that team.
32. **Free drawings in history**: a version shows the drawings saved at that time. Images removed later still show, because asset files are not versioned.
33. **Device login codes are in memory**: a server restart during `logicboard login` means running it again.
34. **Exports on the account server** (`export_board`, `/api/boards/:id/export`) are written under `<data>/teams/<team>/.logicboard/exports/` on the server. Agents should use the returned content (`format=prompt` / `md`) or the browser's Export menu.
35. **Sign-in rate limit is per server process** (10 failures per email or address per 15 minutes); it resets when the server restarts.

