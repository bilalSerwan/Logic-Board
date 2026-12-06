import { CaptureUpdateAction, Excalidraw } from '@excalidraw/excalidraw';
import '@excalidraw/excalidraw/index.css';
import type { ExcalidrawElement, FileId } from '@excalidraw/excalidraw/element/types';
import type { AppState, BinaryFiles, DataURL, ExcalidrawImperativeAPI } from '@excalidraw/excalidraw/types';
import type { AssetFile, Board, BoardSnapshot, Layout } from '@logicboard/core/browser';
import { useCallback, useEffect, useMemo, useRef, useState } from 'react';
import { api } from '../state/api';
import { connection, onBoardMessage, showToast } from '../state/store';
import { buildCardElements, countCards, isLb } from './cardScene';
import { FreeSync } from './sync';

interface Props {
  boardId: string;
  /** The board as it was when the canvas opened. Later changes arrive through onBoardMessage. */
  snapshot: BoardSnapshot;
  theme: 'light' | 'dark';
  readOnly: boolean;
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

const blobToDataUrl = (blob: Blob) =>
  new Promise<DataURL>((resolve, reject) => {
    const reader = new FileReader();
    reader.onload = () => resolve(reader.result as DataURL);
    reader.onerror = () => reject(reader.error ?? new Error('could not read image'));
    reader.readAsDataURL(blob);
  });

export default function Canvas({ boardId, snapshot, theme, readOnly }: Props) {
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
    cards.current = buildCardElements(board, layout, theme);
    setCardCount(countCards(board, layout));
    applyCards();
  }, [theme, applyCards]);

  const rebuildRef = useRef(rebuildCards);
  rebuildRef.current = rebuildCards;

  const initialData = useMemo(() => {
    const viewport = loadViewport(boardId);
    cards.current = buildCardElements(snapshot.board, snapshot.layout, theme);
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
        send: (msg) => connection.send(msg),
      });
      void loadFiles(snapshot.layout.files);
    },
    // eslint-disable-next-line react-hooks/exhaustive-deps
    [boardId],
  );

  // Changes from the server: other tabs, files edited on disk, acks for our own sends.
  useEffect(
    () =>
      onBoardMessage((msg) => {
        const sync = syncRef.current;
        if (!sync) return;
        if (msg.type === 'board:snapshot') {
          latest.current = { board: msg.board, layout: msg.layout };
          rebuildCards();
          sync.onRemote({ rev: msg.rev, elements: msg.layout.free as unknown as ExcalidrawElement[] });
          void loadFiles(msg.layout.files);
          setCount(freeElements().filter((el) => !el.isDeleted).length);
        } else if (msg.type === 'layout:ack') {
          sync.onAck(msg.rev);
        } else if (msg.type === 'error' && msg.code === 'CONFLICT') {
          sync.onConflict();
        }
      }),
    [loadFiles, rebuildCards],
  );

  // Cards are drawn with the theme's own colors (not Excalidraw's invert), so rebuild on theme change.
  const firstTheme = useRef(theme);
  useEffect(() => {
    if (theme === firstTheme.current) return;
    firstTheme.current = theme;
    rebuildCards();
  }, [theme, rebuildCards]);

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

  return (
    <div className="canvas-root" data-element-count={count} data-card-count={cardCount}>
      <Excalidraw
        initialData={initialData}
        excalidrawAPI={onApi}
        onChange={onChange}
        onPointerUpdate={({ button }) => {
          const down = button === 'down';
          syncRef.current?.setPointerDown(down);
          if (pointerDown.current && !down) {
            pointerDown.current = false;
            if (cardsPending.current) applyCards();
          }
          pointerDown.current = down;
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
