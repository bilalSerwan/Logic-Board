# Known issues and follow-ups (end of MVP, Dec 7, 2026)

You asked me to log issues for the end instead of stopping. None of these block the MVP. In rough order of importance:

## Behaviour

1. **No "reject" or revert of a change set** (FR-20 is a Could). Review mode only accepts. To undo an AI change, edit the card or ask the agent. Follow-up: a "Revert change set" action that applies the inverse of the ops stored in `changesets/<id>.json`.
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

11. **The BRD's Phase 3 gate is still open:** "use it for one real Fastlink feature before going further." That needs you and a real feature.
12. **The repository has no remote**, so nothing is pushed. Commits are local on `main`.
