import { Suspense, lazy, useEffect, useState } from 'react';
import { attempt, initWorkspace, useApp } from './state/store';
import { EmptyState } from './panels/EmptyState';
import { Sidebar } from './panels/Sidebar';
import { TopBar } from './panels/TopBar';
import { useEffectiveTheme } from './theme/useTheme';

const Canvas = lazy(() => import('./canvas/Canvas'));

export function App() {
  const theme = useEffectiveTheme();
  const sidebarOpen = useApp((s) => s.sidebarOpen);
  const connected = useApp((s) => s.connected);
  const toast = useApp((s) => s.toast);

  useEffect(() => {
    const onKey = (e: KeyboardEvent) => {
      const target = e.target as HTMLElement;
      if (target.closest('input, textarea, [contenteditable="true"], .excalidraw-textEditorContainer'))
        return;
      if (e.key === '[' && !e.metaKey && !e.ctrlKey)
        useApp.setState((s) => ({ sidebarOpen: !s.sidebarOpen }));
    };
    window.addEventListener('keydown', onKey);
    return () => window.removeEventListener('keydown', onKey);
  }, []);

  return (
    <div className="app">
      <TopBar theme={theme} />
      <div className={`app-body${sidebarOpen ? '' : ' sidebar-closed'}`}>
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
      <div className="canvas-wrap">
        {snapshotForCanvas && snapshotForCanvas.boardId === currentId && (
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
      </div>
    </>
  );
}
