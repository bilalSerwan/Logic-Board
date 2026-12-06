# LogicBoard — Design spec (Step 0 draft)

Status: **draft, waiting for OK** · Dec 6, 2026 · Companion: [`PLAN.md`](./PLAN.md) (schemas, MCP tools, folder tree, risks)

![Wireframe: Visa Card Auto Renew board in review mode](./design/wireframe.png)

Source: [`design/wireframe.svg`](./design/wireframe.svg). It shows the demo board in **review mode** after the AI change set "Add home fields", with the `GET /home` contract card selected.

## 1. Layout

| Region | Size | Contents | Collapse |
|---|---|---|---|
| Top bar | 52 px | Board title (inline rename), ref chips (branch, Jira, PR, `+ link`), **Review mode** toggle, Export ▾, theme toggle, `⌘K` | — |
| Boards sidebar | 240 px | Search, board list (per board: an amber count of unreviewed changes and an `@ai` chip when it has open AI notes), `+ New board`, Archived ▸, workspace path and server status at the bottom | `[` or `«` |
| Canvas | flex | Excalidraw. Three lane headers (`CONTRACT · STATE`, `LOGIC · FUNCTIONS`, `SCREENS`) with faint dashed dividers. Excalidraw toolbar plus a `+ Card ▾` menu. Zoom and **Re-layout** at bottom-left | — |
| Inspector | 280 px | Form for the selected card's type, its links, notes on it, Pin toggle. With nothing selected: board overview (counts, open notes) | `]` or `»` |
| Change-set bar | 48 px | Only in review mode. Dark bar: author chip (`AI`/`You`), change-set title, time and client, counts `● new ● changed ● removed`, open-note count, `‹ change set n of m ›`, **Mark all reviewed** | — |

The canvas is the hero: at 1280 px wide with both panels open it still gets about 760 px. Below 1100 px the inspector turns into an overlay drawer.

## 2. Card visuals

Typed cards are **generated Excalidraw elements** with `roughness: 0` and `strokeStyle: solid`, so they look crisp. Free shapes keep the hand-drawn look. Each card is one Excalidraw group. Every element carries `customData.lb = { cardId, role, sub? }`, so the canvas knows which card (and which field or element row) any shape belongs to.

| Card | Shape | Accent (stroke / fill) | On canvas |
|---|---|---|---|
| **Contract** | Rounded rect 260 w | `#E0B100` / `#FFF4C2` | Black method pill + `/endpoint` (mono, bold). Then **one row per field**, `name: type` plus `?` when nullable. Each row is its own rectangle so arrows bind to the field and each row can carry a badge |
| **Screen** | Phone frame 200 × 434 (9:19.5), r = 28, notch | `#475569` / `#FFFFFF` | Name + element count. **One row per element** (arrow targets). Optional screenshot thumbnail fills the rest of the frame |
| **Rule** | Rounded rect 260 w | `#3B82F6` / `#E3EEFF` | Blue diamond icon, rule text (bold, at most 3 lines), condition in a white mono box |
| **Function** | Rounded rect r = 12 | `#8B5CF6` / `#F0EAFF` | File icon, `name()` in mono, path shortened in the middle (`src/…/home/useHomeHeader.ts:12`) and underlined. Double-click opens the editor |
| **State** | Cylinder (elliptic top) | `#14B8A6` / `#DDF6F2` | Store name, then `key: type` rows |
| **Note** | Square sticky, rotated −2° (±1° jitter by id), folded corner | `#E6D670` / `#FFF7AE` | Free text, `@ai` / `@me` chip, `open` / `answered` state. Placed next to its target and joined by a dashed `note-on` arrow |
| **Decision** | Rounded rect | `#22C55E` / `#E3F8EA` | Check icon, decision (bold), reason, `date · by` |

**Status badges:** pill, 9 px bold caps, white text, sitting on the card's top-right corner or at the right end of a row. `NEW` `#16A34A`, `CHANGED` `#D97706`, `REMOVED` `#DC2626`; a removed card or row also gets a strikethrough and 60% opacity. A row's tint follows its status (`#DDF5E4` new, `#FDEBCF` changed, `#FDE2E2` removed).

**Review mode:** cards and rows that are `unchanged` drop to **35% opacity**; badges show. With review mode off, badges are hidden and everything is shown at full opacity.

**Links:** Excalidraw arrows bound at both ends to the card or row, with a centred label pill. Color follows the source card's accent; `note-on` is dashed. ELK computes the route, and the arrow is drawn as an Excalidraw elbow or curved arrow.

**Canvas fonts:** Excalidraw can only draw with its own bundled fonts, so on the canvas the UI text uses Excalidraw's sans font (Nunito) and code uses its built-in code font. JetBrains Mono, or the system mono font, is used in the sidebar, inspector and exports.

## 3. Color tokens

All UI colors are CSS variables in `packages/web/src/theme/tokens.css`. The card renderer reads the **same values** from `packages/web/src/theme/tokens.ts`, generated from one source, because Excalidraw elements need literal hex values.

```css
:root {                     /* light */
  --lb-bg: #FAFAF7;  --lb-surface: #FFFFFF;  --lb-surface-2: #F6F5F0;
  --lb-border: #E4E4E0;  --lb-text: #1D1D1B;  --lb-text-muted: #6B6B66;
  --lb-focus: #2563EB;

  --lb-contract: #E0B100;  --lb-contract-bg: #FFF4C2;
  --lb-screen:   #475569;  --lb-screen-bg:   #FFFFFF;
  --lb-rule:     #3B82F6;  --lb-rule-bg:     #E3EEFF;
  --lb-function: #8B5CF6;  --lb-function-bg: #F0EAFF;
  --lb-state:    #14B8A6;  --lb-state-bg:    #DDF6F2;
  --lb-note:     #E6D670;  --lb-note-bg:     #FFF7AE;
  --lb-decision: #22C55E;  --lb-decision-bg: #E3F8EA;

  --lb-new: #16A34A;      --lb-new-bg: #DDF5E4;
  --lb-changed: #D97706;  --lb-changed-bg: #FDEBCF;
  --lb-removed: #DC2626;  --lb-removed-bg: #FDE2E2;
  --lb-ai: #6D28D9;       --lb-ai-bg: #EDE7FE;

  --lb-font-ui: system-ui, -apple-system, "Segoe UI", Roboto, sans-serif;
  --lb-font-mono: "JetBrains Mono", ui-monospace, SFMono-Regular, Menlo, monospace;
  --lb-dim-opacity: 0.35;
}
[data-theme="dark"] {
  --lb-bg: #121212;  --lb-surface: #1C1C1A;  --lb-surface-2: #252522;
  --lb-border: #34342F;  --lb-text: #EDEDE8;  --lb-text-muted: #A3A39B;
  /* Accents stay the same; *-bg values become dark tints, e.g. */
  --lb-contract-bg: #3A3212;  --lb-rule-bg: #16233D;  --lb-function-bg: #261C3D;
  --lb-state-bg: #0F2E2A;     --lb-note-bg: #3B3714;  --lb-decision-bg: #12301D;
  --lb-new-bg: #12301D;  --lb-changed-bg: #3A2A10;  --lb-removed-bg: #3A1515;
}
```

Dark canvas: Excalidraw's own dark mode inverts the colors of the whole canvas, which would turn the yellow cards olive. Instead, the renderer **rebuilds the card elements with the dark token values** when the theme changes. Free drawings still use Excalidraw's invert.

## 4. Key interactions

| Action | Result |
|---|---|
| Click a card / row | Selects the card. The inspector shows its form with the row focused. Its links are highlighted and the other links fade to 30% |
| Edit in the inspector | Sent as `board:patch` on blur or Enter. The canvas re-renders the card |
| Drag a card | The position is saved to `layout.json` and the card becomes `pinned`. The inspector shows `📌 Pinned · Unpin` |
| **Re-layout** button | Lays out the unpinned cards again. Shift-click also unpins every card first, after a confirm |
| Double-click a Function card | Opens `vscode://file/<abs>:<line>`, or `cursor://…` per `config.json` |
| `N` | Adds a note at the cursor, or attached to the selected card. Its assignee picker defaults to `@ai` |
| `⌘K` / `Ctrl+K` | Palette: boards, cards, fields, functions and rules across all boards, plus commands (toggle review, export, new board) |
| `R` | Toggles review mode |
| `[` / `]` | Collapses the sidebar / inspector |
| Tab / Shift-Tab on canvas | Moves card focus in lane order. Enter opens it in the inspector (accessibility) |
| Change-set bar `‹ ›` | Steps through change sets. Badges and dimming then show that change set only |
| **Mark all reviewed** | Sets every status to `unchanged` and deletes cards marked `removed`. This is recorded as a `human` change set |

## 5. Empty, loading and error states

- **No `.logicboard/` folder:** a centered card says "Run `npx logicboard init`, or click **Create workspace**".
- **Empty board:** the lane headers are shown with a hint: "Ask your agent: *'Draw the <feature> feature on LogicBoard'*" plus a copy button.
- **Server disconnected:** a slim amber banner says "Reconnecting…". The canvas turns read-only until the connection is back.
- **Invalid file on disk** (for example a bad merge): a red banner names the file and the Zod path. The last valid version stays on screen.
