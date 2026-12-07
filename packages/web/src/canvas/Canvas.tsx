import { CaptureUpdateAction, Excalidraw } from '@excalidraw/excalidraw';
import '@excalidraw/excalidraw/index.css';
import type { ExcalidrawElement, FileId } from '@excalidraw/excalidraw/element/types';
import type { AppState, BinaryFiles, DataURL, ExcalidrawImperativeAPI } from '@excalidraw/excalidraw/types';
import type { AssetFile, Board, BoardSnapshot, Layout } from '@logicboard/core/browser';
import { useCallback, useEffect, useMemo, useRef, useState } from 'react';
import { api } from '../state/api';
import { editorUrl } from '../inspector/model';
import {
  connection,
  onBoardMessage,
  select,
  sendPresence,
  setPosition,
  showToast,
  takePendingFocus,
  useApp,
} from '../state/store';
import { buildCardElements, countCards, isLb } from './cardScene';
import { screenshotFileId, type Screenshot } from './render/types';
import { FreeSync } from './sync';

interface Props {
  boardId: string;
  /** The board as it was when the canvas opened. Later changes arrive through onBoardMessage. */
  snapshot: BoardSnapshot;
  theme: 'light' | 'dark';
  readOnly: boolean;
  /** A saved version (history): never merges live changes and never sends any. */
  frozen?: boolean;
}

type Viewport = Pick<AppState, 'scrollX' | 'scrollY'> & { zoom: number };
const viewportKey = (boardId: string) => `logicboard:viewport:${boardId}`;

function loadViewport(boardId: string): Viewport | undefined {
  try {
    const raw = localStorage.getItem(viewportKey(boardId));
    return raw ? (JSON.parse(raw) as Viewport) : undefined;
  } catch {
    return undefined;
  }
}

/** Natural size of an image. */
const imageSize = (src: string) =>
  new Promise<{ width: number; height: number }>((resolve, reject) => {
    const img = new Image();
    img.onload = () => resolve({ width: img.naturalWidth, height: img.naturalHeight });
    img.onerror = () => reject(new Error('not an image'));
    img.src = src;
  });

const blobToDataUrl = (blob: Blob) =>
  new Promise<DataURL>((resolve, reject) => {
    const reader = new FileReader();
    reader.onload = () => resolve(reader.result as DataURL);
    reader.onerror = () => reject(reader.error ?? new Error('could not read image'));
    reader.readAsDataURL(blob);
  });

export default function Canvas({ boardId, snapshot, theme, readOnly, frozen = false }: Props) {
  const apiRef = useRef<ExcalidrawImperativeAPI | null>(null);
  const syncRef = useRef<FreeSync<ExcalidrawElement> | null>(null);
  /** Excalidraw fileId → where the image lives in the board's assets/. */
  const assets = useRef(new Map<string, AssetFile>(Object.entries(snapshot.layout.files)));
  const uploading = useRef(new Set<string>());
  const viewportTimer = useRef<ReturnType<typeof setTimeout>>(undefined);
  const [count, setCount] = useState(snapshot.layout.free.length);
  const [cardCount, setCardCount] = useState(countCards(snapshot.board, snapshot.layout));
  /** The latest board and layout from the server, to rebuild cards (e.g. when the theme changes). */
  const latest = useRef<{ board: Board; layout: Layout }>({ board: snapshot.board, layout: snapshot.layout });
  /** Generated card elements currently on the canvas. */
  const cards = useRef<ExcalidrawElement[]>([]);
  /** Where each card frame was drawn. Excalidraw moves the elements themselves while dragging. */
  const builtAt = useRef(new Map<string, { x: number; y: number }>());
  const setCards = (els: ExcalidrawElement[]) => {
    cards.current = els;
    builtAt.current = new Map(els.map((el) => [el.id, { x: el.x, y: el.y }]));
  };
  const reviewMode = useApp((s) => s.reviewMode);
  /** Review mode dims what did not change; read when cards are built. */
  const reviewRef = useRef(reviewMode);
  reviewRef.current = reviewMode;
  const code = useApp((s) => s.code);
  const codeRef = useRef(code);
  codeRef.current = code;
  /** Screen card screenshots loaded so far, by asset path (FR-10). */
  const shotsRef = useRef<Record<string, Screenshot>>({});
  const shotsLoading = useRef(new Set<string>());
  const pointerDown = useRef(false);
  const cardsPending = useRef(false);

  const freeElements = () =>
    (apiRef.current?.getSceneElementsIncludingDeleted() ?? []).filter((el) => !isLb(el));

  /** Put the current card elements on the canvas, next to the free drawings. */
  const applyCards = useCallback(() => {
    const excalidraw = apiRef.current;
    if (!excalidraw) return;
    if (pointerDown.current) {
      cardsPending.current = true; // never pull a card out from under the pointer
      return;
    }
    cardsPending.current = false;
    excalidraw.updateScene({
      elements: [...cards.current, ...freeElements()],
      captureUpdate: CaptureUpdateAction.NEVER,
    });
  }, []);

  const rebuildCards = useCallback(() => {
    const { board, layout } = latest.current;
    setCards(
      buildCardElements(board, layout, theme, {
        review: reviewRef.current,
        code: codeRef.current,
        screenshots: shotsRef.current,
      }),
    );
    setCardCount(countCards(board, layout));
    applyCards();
  }, [theme, applyCards]);

  const rebuildRef = useRef(rebuildCards);
  rebuildRef.current = rebuildCards;

  /** Load the screenshots of Screen cards the canvas does not have yet, then draw them. */
  const loadScreenshots = useCallback(async () => {
    const excalidraw = apiRef.current;
    if (!excalidraw) return;
    const paths = latest.current.board.cards.flatMap((c) =>
      c.type === 'screen' && c.screenshot ? [c.screenshot] : [],
    );
    const missing = paths.filter((p) => !shotsRef.current[p] && !shotsLoading.current.has(p));
    if (!missing.length) return;
    const loaded = await Promise.all(
      missing.map(async (path) => {
        shotsLoading.current.add(path);
        try {
          const res = await fetch(api.assetUrl(boardId, path));
          if (!res.ok) return undefined;
          const blob = await res.blob();
          const dataURL = await blobToDataUrl(blob);
          const size = await imageSize(dataURL);
          const fileId = screenshotFileId(path);
          assets.current.set(fileId, { mimeType: blob.type || 'image/png', path }); // never re-uploaded
          excalidraw.addFiles([
            {
              id: fileId as FileId,
              mimeType: (blob.type || 'image/png') as never,
              dataURL,
              created: Date.now(),
            },
          ]);
          return [path, { fileId, ...size }] as const;
        } catch {
          return undefined;
        } finally {
          shotsLoading.current.delete(path);
        }
      }),
    );
    const ok = loaded.filter((x) => x !== undefined);
    if (!ok.length) return;
    shotsRef.current = { ...shotsRef.current, ...Object.fromEntries(ok) };
    rebuildRef.current();
  }, [boardId]);

  /** Card or note id an element belongs to, if it is one of ours (not a link or lane). */
  const itemOf = (el: ExcalidrawElement): string | undefined => {
    const lb = (el.customData as { lb?: { cardId: string; role: string } } | undefined)?.lb;
    if (!lb || lb.role === 'link' || lb.role === 'lane') return undefined;
    const { board } = latest.current;
    return board.cards.some((c) => c.id === lb.cardId) || board.notes.some((n) => n.id === lb.cardId)
      ? lb.cardId
      : undefined;
  };

  /** Ids selected on the canvas, so changes from the inspector are told apart from ours. */
  const canvasSelection = useRef<string | undefined>(undefined);
  const lastSelectionKey = useRef('');
  const selected = useApp((s) => s.selection);

  const selectOnCanvas = useCallback((id: string | undefined) => {
    const excalidraw = apiRef.current;
    if (!excalidraw || canvasSelection.current === id) return;
    canvasSelection.current = id;
    const ids = id ? cards.current.filter((el) => el.groupIds.includes(`lb:${id}`)).map((el) => el.id) : [];
    excalidraw.updateScene({
      appState: {
        selectedElementIds: Object.fromEntries(ids.map((i) => [i, true])),
        selectedGroupIds: id ? { [`lb:${id}`]: true } : {},
      } as never,
      captureUpdate: CaptureUpdateAction.NEVER,
    });
  }, []);

  // Inspector → canvas.
  useEffect(
    () =>
      useApp.subscribe((s, prev) => {
        if (s.selection !== prev.selection) selectOnCanvas(s.selection);
      }),
    [selectOnCanvas],
  );

  /**
   * After a drag: cards and notes whose frame moved are saved where they were dropped, pinned.
   * The cards are rebuilt at once (links follow) instead of waiting for the server.
   */
  const commitDrags = useCallback(() => {
    const excalidraw = apiRef.current;
    if (!excalidraw) return;
    const scene = new Map(excalidraw.getSceneElementsIncludingDeleted().map((el) => [el.id, el]));
    const { board, layout } = latest.current;
    let moved = false;
    const positions = { ...layout.positions };
    for (const built of cards.current) {
      const lb = (built.customData as { lb: { role: string; cardId: string } }).lb;
      if (lb.role !== 'frame') continue;
      const now = scene.get(built.id);
      const was = builtAt.current.get(built.id);
      const pos = positions[lb.cardId];
      if (!now || !was || !pos || now.isDeleted) continue;
      const dx = now.x - was.x;
      const dy = now.y - was.y;
      if (Math.abs(dx) < 1 && Math.abs(dy) < 1) continue;
      const x = Math.round(pos.x + dx);
      const y = Math.round(pos.y + dy);
      positions[lb.cardId] = { ...pos, x, y, pinned: true };
      setPosition(lb.cardId, x, y, true);
      moved = true;
    }
    if (moved) {
      latest.current = { board, layout: { ...layout, positions } };
      setCards(
        buildCardElements(board, latest.current.layout, theme, {
          review: reviewRef.current,
          code: codeRef.current,
          screenshots: shotsRef.current,
        }),
      );
    }
    return moved;
  }, [theme]);

  const initialData = useMemo(() => {
    const viewport = frozen ? undefined : loadViewport(boardId);
    setCards(
      buildCardElements(snapshot.board, snapshot.layout, theme, {
        review: reviewRef.current,
        code: codeRef.current,
        screenshots: shotsRef.current,
      }),
    );
    return {
      elements: [...cards.current, ...(snapshot.layout.free as unknown as ExcalidrawElement[])],
      appState: viewport
        ? { scrollX: viewport.scrollX, scrollY: viewport.scrollY, zoom: { value: viewport.zoom as never } }
        : {},
      scrollToContent: !viewport,
    };
    // Only the first snapshot seeds the canvas.
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [boardId]);

  /** Files referenced by live image elements, for layout.json. */
  const referencedFiles = useCallback((): Record<string, AssetFile> => {
    const out: Record<string, AssetFile> = {};
    for (const el of apiRef.current?.getSceneElements() ?? []) {
      if (el.type === 'image' && el.fileId) {
        const asset = assets.current.get(el.fileId);
        if (asset) out[el.fileId] = asset;
      }
    }
    return out;
  }, []);

  /** Load images the canvas does not have yet from the server. */
  const loadFiles = useCallback(
    async (files: Record<string, AssetFile>) => {
      const excalidraw = apiRef.current;
      if (!excalidraw) return;
      const have = excalidraw.getFiles();
      const missing = Object.entries(files).filter(([id]) => !have[id]);
      const loaded = await Promise.all(
        missing.map(async ([id, asset]) => {
          assets.current.set(id, asset);
          try {
            const res = await fetch(api.assetUrl(boardId, asset.path));
            if (!res.ok) return undefined;
            return {
              id: id as FileId,
              mimeType: asset.mimeType as never,
              dataURL: await blobToDataUrl(await res.blob()),
              created: Date.now(),
            };
          } catch {
            return undefined;
          }
        }),
      );
      const ok = loaded.filter((f) => f !== undefined);
      if (ok.length) excalidraw.addFiles(ok);
    },
    [boardId],
  );

  const onApi = useCallback(
    (excalidraw: ExcalidrawImperativeAPI) => {
      apiRef.current = excalidraw;
      // For e2e tests and debugging in the browser console.
      (window as unknown as { __logicboard?: unknown }).__logicboard = { excalidraw };
      // A search result on another board: focus its card once this board is on screen.
      setTimeout(takePendingFocus, 0);
      syncRef.current = new FreeSync<ExcalidrawElement>({
        boardId,
        rev: snapshot.rev,
        elements: snapshot.layout.free as unknown as ExcalidrawElement[],
        getElements: () => excalidraw.getSceneElementsIncludingDeleted().filter((el) => !isLb(el)),
        setElements: (elements) =>
          excalidraw.updateScene({
            elements: [...cards.current, ...elements],
            captureUpdate: CaptureUpdateAction.NEVER,
          }),
        getFiles: referencedFiles,
        send: (msg) => !frozen && connection.send(msg),
      });
      void loadFiles(snapshot.layout.files);
      void loadScreenshots();
      // First visit to a board: fit the whole board in view, but never zoom in past 100%.
      // A saved version always opens with the whole board in view.
      if (frozen || !loadViewport(boardId)) {
        setTimeout(() => {
          excalidraw.scrollToContent(undefined, { fitToViewport: true, viewportZoomFactor: 0.9 });
          if (excalidraw.getAppState().zoom.value > 1) {
            excalidraw.updateScene({
              appState: { zoom: { value: 1 as never } },
              captureUpdate: CaptureUpdateAction.NEVER,
            });
            excalidraw.scrollToContent();
          }
        });
      }
    },
    // eslint-disable-next-line react-hooks/exhaustive-deps
    [boardId],
  );

  // Changes from the server: other tabs, files edited on disk, acks for our own sends.
  useEffect(
    () =>
      onBoardMessage((msg) => {
        if (frozen) return;
        const sync = syncRef.current;
        if (!sync) return;
        if (msg.type === 'board:snapshot') {
          latest.current = { board: msg.board, layout: msg.layout };
          rebuildCards();
          sync.onRemote({ rev: msg.rev, elements: msg.layout.free as unknown as ExcalidrawElement[] });
          void loadFiles(msg.layout.files);
          void loadScreenshots();
          setCount(freeElements().filter((el) => !el.isDeleted).length);
        } else if (msg.type === 'layout:ack') {
          sync.onAck(msg.rev);
        } else if (msg.type === 'error' && msg.code === 'CONFLICT') {
          sync.onConflict();
        }
      }),
    [loadFiles, loadScreenshots, rebuildCards, frozen],
  );

  // Cards are drawn with the theme's own colors (not Excalidraw's invert), so rebuild on theme change.
  const firstTheme = useRef(theme);
  useEffect(() => {
    if (theme === firstTheme.current) return;
    firstTheme.current = theme;
    rebuildCards();
  }, [theme, rebuildCards]);

  // Review mode and code warnings change how cards are drawn.
  const drawn = useRef({ reviewMode, code });
  useEffect(() => {
    if (drawn.current.reviewMode === reviewMode && drawn.current.code === code) return;
    drawn.current = { reviewMode, code };
    rebuildCards();
  }, [reviewMode, code, rebuildCards]);

  // Other people's cursors and selections (team mode, or your other tabs).
  const peers = useApp((s) => s.peers);
  useEffect(() => {
    const excalidraw = apiRef.current;
    if (!excalidraw) return;
    const collaborators = new Map(
      peers.map((p) => [
        p.id,
        {
          id: p.id,
          username: p.name,
          color: { background: p.color, stroke: p.color },
          ...(p.pointer ? { pointer: { x: p.pointer.x, y: p.pointer.y, tool: 'pointer' as const } } : {}),
          selectedElementIds: Object.fromEntries(
            p.selection
              ? cards.current
                  .filter((el) => el.groupIds.includes(`lb:${p.selection}`))
                  .map((el) => [el.id, true])
              : [],
          ),
        },
      ]),
    );
    excalidraw.updateScene({
      collaborators: collaborators as never,
      captureUpdate: CaptureUpdateAction.NEVER,
    });
  }, [peers]);

  // ‹ › in the change-set bar: center the selected card.
  const focusRequest = useApp((s) => s.focusRequest);
  useEffect(() => {
    const excalidraw = apiRef.current;
    const id = useApp.getState().selection;
    if (!focusRequest || !excalidraw || !id) return;
    const els = cards.current.filter((el) => el.groupIds.includes(`lb:${id}`));
    if (!els.length) return;
    const st = excalidraw.getAppState();
    if (st.zoom.value >= 0.7) {
      excalidraw.scrollToContent(els, { animate: true, duration: 300 });
      return;
    }
    // Zoomed out over a big board: come in to 80% around the card, zoom and scroll in one update
    // (scrollToContent would put the old zoom back).
    const x1 = Math.min(...els.map((e) => e.x));
    const y1 = Math.min(...els.map((e) => e.y));
    const x2 = Math.max(...els.map((e) => e.x + e.width));
    const y2 = Math.max(...els.map((e) => e.y + e.height));
    const z = 0.8;
    excalidraw.updateScene({
      appState: {
        zoom: { value: z as never },
        scrollX: st.width / (2 * z) - (x1 + x2) / 2,
        scrollY: st.height / (2 * z) - (y1 + y2) / 2,
      },
      captureUpdate: CaptureUpdateAction.NEVER,
    });
  }, [focusRequest]);

  // Card text is measured when the elements are built. Excalidraw loads its fonts lazily, so
  // rebuild whenever a font finishes loading, or text measured with a fallback font gets clipped.
  useEffect(() => {
    const onFonts = () => rebuildRef.current();
    document.fonts.addEventListener('loadingdone', onFonts);
    return () => document.fonts.removeEventListener('loadingdone', onFonts);
  }, []);

  useEffect(() => () => syncRef.current?.dispose(), []);

  const uploadNewFiles = (files: BinaryFiles) => {
    for (const [id, file] of Object.entries(files)) {
      if (assets.current.has(id) || uploading.current.has(id)) continue;
      uploading.current.add(id);
      void (async () => {
        try {
          const blob = await (await fetch(file.dataURL)).blob();
          const asset = await api.uploadAsset(boardId, id, blob);
          assets.current.set(id, asset);
          syncRef.current?.markDirty();
        } catch (err) {
          showToast(`Image not saved: ${err instanceof Error ? err.message : String(err)}`);
        } finally {
          uploading.current.delete(id);
        }
      })();
    }
  };

  const onChange = (elements: readonly ExcalidrawElement[], appState: AppState, files: BinaryFiles) => {
    const free = elements.filter((el) => !isLb(el));
    syncRef.current?.onLocalChange(free);

    // Canvas → inspector: the one card or note selected (a group selects all its elements).
    const picked = new Set<string>();
    for (const el of elements)
      if (appState.selectedElementIds[el.id]) {
        const id = itemOf(el);
        if (id) picked.add(id);
      }
    const sel = picked.size === 1 ? [...picked][0] : undefined;
    const key = Object.keys(appState.selectedElementIds).join(',');
    if (key !== lastSelectionKey.current) {
      lastSelectionKey.current = key;
      canvasSelection.current = sel;
      if (sel || picked.size > 1 || !key) select(sel);
    }

    // Cards are changed through the inspector or agents, never deleted on the canvas.
    if (!pointerDown.current && elements.some((el) => isLb(el) && el.isDeleted)) {
      showToast('Remove cards from the inspector, so their links go too.');
      setTimeout(applyCards);
    }
    if (frozen) return; // a saved version: nothing to upload or remember
    uploadNewFiles(files);
    setCount(free.filter((el) => !el.isDeleted).length);
    clearTimeout(viewportTimer.current);
    viewportTimer.current = setTimeout(() => {
      const viewport: Viewport = {
        scrollX: appState.scrollX,
        scrollY: appState.scrollY,
        zoom: appState.zoom.value,
      };
      localStorage.setItem(viewportKey(boardId), JSON.stringify(viewport));
    }, 500);
  };

  /** The pointer was released: save drags, then put back cards held while it was down. */
  const onRelease = () => {
    if (!pointerDown.current) return;
    pointerDown.current = false;
    syncRef.current?.setPointerDown(false);
    const moved = !readOnly && commitDrags();
    if (cardsPending.current || moved) applyCards();
  };
  const releaseRef = useRef(onRelease);
  releaseRef.current = onRelease;
  // Excalidraw reports pointer moves, not the release itself: listen for it, after Excalidraw's own handler.
  useEffect(() => {
    const up = () => setTimeout(() => releaseRef.current());
    window.addEventListener('pointerup', up);
    return () => window.removeEventListener('pointerup', up);
  }, []);

  /**
   * Double-click on a card: a Function card opens its file in the editor; other cards focus the
   * inspector. Excalidraw would otherwise start a text label inside the card's frame.
   */
  const onDoubleClick = (e: React.MouseEvent) => {
    const excalidraw = apiRef.current;
    if (!excalidraw) return;
    const st = excalidraw.getAppState();
    const sx = (e.clientX - st.offsetLeft) / st.zoom.value - st.scrollX;
    const sy = (e.clientY - st.offsetTop) / st.zoom.value - st.scrollY;
    const hit = cards.current.find((el) => {
      const lb = (el.customData as { lb: { role: string } }).lb;
      return (
        lb.role === 'frame' && sx >= el.x && sx <= el.x + el.width && sy >= el.y && sy <= el.y + el.height
      );
    });
    const id = hit && itemOf(hit);
    if (!id) return;
    e.stopPropagation();
    e.preventDefault();
    select(id);
    const card = latest.current.board.cards.find((c) => c.id === id);
    const { editor, workspace } = useApp.getState();
    if (card?.type === 'function' && workspace) {
      window.location.href = editorUrl(editor, workspace.root, card.file, card.line);
      return;
    }
    useApp.setState({ inspectorOpen: true });
    setTimeout(() => document.querySelector<HTMLElement>('.inspector .insp-input')?.focus());
  };

  return (
    <div
      className="canvas-root"
      data-element-count={count}
      data-card-count={cardCount}
      data-item-selected={selected ? '' : undefined}
      data-review={reviewMode ? '' : undefined}
      onDoubleClickCapture={onDoubleClick}
    >
      <Excalidraw
        initialData={initialData}
        excalidrawAPI={onApi}
        onChange={onChange}
        onPointerUpdate={({ button, pointer }) => {
          sendPresence({ x: Math.round(pointer.x), y: Math.round(pointer.y) });
          if (button === 'down' && !pointerDown.current) {
            pointerDown.current = true;
            syncRef.current?.setPointerDown(true);
          } else if (button === 'up' && pointerDown.current) onRelease();
        }}
        theme={theme}
        viewModeEnabled={readOnly}
        UIOptions={{
          canvasActions: { loadScene: false, saveToActiveFile: false, toggleTheme: false, export: false },
        }}
      />
      {count === 0 && cardCount === 0 && !readOnly && (
        <div className="canvas-hint">
          Ask your AI agent to map this feature here, or sketch anything.
          <br />
          Drawings are saved to <span className="mono">layout.json</span>.
        </div>
      )}
    </div>
  );
}
