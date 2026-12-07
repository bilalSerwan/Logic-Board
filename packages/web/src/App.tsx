import { Suspense, lazy, useEffect, useState } from 'react';
import { attempt, initWorkspace, select, setReviewMode, useApp } from './state/store';
import { EmptyState } from './panels/EmptyState';
import { Inspector, composeNote } from './panels/Inspector';
import { HistoryBar } from './panels/HistoryBar';
import { ReviewBar } from './panels/ReviewBar';
import { useHistory } from './state/history';
import { Sidebar } from './panels/Sidebar';
import { TopBar } from './panels/TopBar';
import { startScreenshotPaste } from './state/screenshots';
import { useEffectiveTheme } from './theme/useTheme';

const Canvas = lazy(() => import('./canvas/Canvas'));

export function App() {
  const theme = useEffectiveTheme();
  const sidebarOpen = useApp((s) => s.sidebarOpen);
  const inspectorOpen = useApp((s) => s.inspectorOpen);
  const connected = useApp((s) => s.connected);
  const toast = useApp((s) => s.toast);

  useEffect(() => startScreenshotPaste(), []);
  useEffect(() => {
    const onKey = (e: KeyboardEvent) => {
      const target = e.target as HTMLElement;
      if (target.closest('input, textarea, [contenteditable="true"], .excalidraw-textEditorContainer'))
        return;
      if (e.metaKey || e.ctrlKey || e.altKey) return;
      if (e.key === '[') useApp.setState((s) => ({ sidebarOpen: !s.sidebarOpen }));
      if (e.key === ']') useApp.setState((s) => ({ inspectorOpen: !s.inspectorOpen }));
      if ((e.key === 'n' || e.key === 'N') && useApp.getState().current) {
        e.preventDefault();
        e.stopPropagation(); // Excalidraw has no N shortcut, but keep it ours
        composeNote();
      }
      if ((e.key === 'r' || e.key === 'R') && !e.shiftKey && useApp.getState().current) {
        e.preventDefault();
        e.stopPropagation(); // Excalidraw's R is the rectangle tool; review mode matters more here
        setReviewMode(!useApp.getState().reviewMode);
      }
      if (e.key === 'Escape' && !target.closest('.excalidraw')) select(undefined);
    };
    // Capture, so it runs before Excalidraw's own key handling.
    window.addEventListener('keydown', onKey, true);
    return () => window.removeEventListener('keydown', onKey, true);
  }, []);

  return (
    <div className="app">
      <TopBar theme={theme} />
      <div
        className={`app-body${sidebarOpen ? '' : ' sidebar-closed'}${inspectorOpen ? '' : ' inspector-closed'}`}
      >
        <Sidebar />
        <main className="main">
          {!connected && (
            <div className="banner warn" role="status">
              Reconnecting to the LogicBoard server… The canvas is read-only until it is back.
            </div>
          )}
          <BoardArea theme={theme} />
          {toast && (
            <div className="toast" role="alert">
              {toast}
            </div>
          )}
        </main>
        <Inspector />
      </div>
    </div>
  );
}

function BoardArea({ theme }: { theme: 'light' | 'dark' }) {
  const workspace = useApp((s) => s.workspace);
  const boards = useApp((s) => s.boards);
  const currentId = useApp((s) => s.currentId);
  const current = useApp((s) => s.current);
  const boardError = useApp((s) => s.boardError);
  const connected = useApp((s) => s.connected);
  const reviewMode = useApp((s) => s.reviewMode);
  const history = useHistory();
  const inHistory = !!history.boardId && history.boardId === currentId;
  const [snapshotForCanvas, setSnapshotForCanvas] = useState(current);

  // The canvas is seeded once per board; later snapshots are merged inside it.
  useEffect(() => {
    if (current && current.boardId !== snapshotForCanvas?.boardId) setSnapshotForCanvas(current);
    if (!current && snapshotForCanvas && snapshotForCanvas.boardId !== currentId)
      setSnapshotForCanvas(undefined);
  }, [current, currentId, snapshotForCanvas]);

  if (!workspace) return null;

  if (!workspace.exists) {
    return (
      <EmptyState title="No LogicBoard workspace here yet">
        <p>
          Create <code>.logicboard/</code> in <code>{workspace.root}</code>, or run{' '}
          <code>npx logicboard init</code>.
        </p>
        <button className="btn primary" onClick={() => void attempt(initWorkspace)}>
          Create workspace
        </button>
      </EmptyState>
    );
  }

  if (boards.filter((b) => !b.archived).length === 0 && !currentId) {
    return (
      <EmptyState title="One board per feature">
        <p>Create a board for the feature you are working on, e.g. “Visa Card Auto Renew”.</p>
        <button
          className="btn primary"
          onClick={() => useApp.setState({ creatingBoard: true, sidebarOpen: true })}
        >
          + New board
        </button>
      </EmptyState>
    );
  }

  const listItem = boards.find((b) => b.id === currentId);
  if (listItem?.error && !current) {
    return (
      <EmptyState title="This board's file has a problem">
        <p className="mono" style={{ whiteSpace: 'pre-wrap', textAlign: 'left', fontSize: 12 }}>
          {listItem.error}
        </p>
        <p>Fix the file in your editor; the board reloads by itself.</p>
      </EmptyState>
    );
  }

  return (
    <>
      {boardError && (
        <div className="banner error" role="alert">
          {`The file on disk is invalid, showing the last valid version:\n${boardError}`}
        </div>
      )}
      {inHistory && (
        <div className="banner history" role="status">
          Viewing a saved version, read-only. Changes since the version before are badged.
        </div>
      )}
      <div className="canvas-wrap">
        {inHistory && history.view && (
          <Suspense fallback={null}>
            <Canvas
              key={`history-${history.view.rev}`}
              boardId={currentId!}
              snapshot={{ board: history.view.board, layout: history.view.layout, rev: 0 }}
              theme={theme}
              readOnly
              frozen
            />
          </Suspense>
        )}
        {!inHistory && snapshotForCanvas && snapshotForCanvas.boardId === currentId && (
          <Suspense fallback={null}>
            <Canvas
              key={snapshotForCanvas.boardId}
              boardId={snapshotForCanvas.boardId}
              snapshot={snapshotForCanvas}
              theme={theme}
              readOnly={!connected}
            />
          </Suspense>
        )}
        {reviewMode && current && !inHistory && <ReviewBar />}
        {inHistory && <HistoryBar />}
      </div>
    </>
  );
}
