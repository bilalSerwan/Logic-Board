import {
  TEMPLATES,
  TEMPLATE_NAMES,
  type BoardListItem,
  type SearchHit,
  type TemplateName,
} from '@logicboard/core/browser';
import { useEffect, useRef, useState } from 'react';
import { useAccount } from '../state/account';
import { api } from '../state/api';
import { AccountBar } from './Settings';
import { attempt, openItem, selectBoard, useApp } from '../state/store';

export function Sidebar() {
  const boards = useApp((s) => s.boards);
  const currentId = useApp((s) => s.currentId);
  const connected = useApp((s) => s.connected);
  const workspace = useApp((s) => s.workspace);
  const accounts = useAccount((s) => s.mode === 'accounts');
  const [query, setQuery] = useState('');
  const creating = useApp((s) => s.creatingBoard);
  const setCreating = (creatingBoard: boolean) => useApp.setState({ creatingBoard, sidebarOpen: true });
  const [showArchived, setShowArchived] = useState(false);
  const [template, setTemplate] = useState<TemplateName>('blank');

  const q = query.trim().toLowerCase();
  const hits = useSearch(q);
  const match = (b: BoardListItem) => !q || b.title.toLowerCase().includes(q) || b.id.includes(q);
  const open = boards.filter((b) => !b.archived && match(b));
  const archived = boards.filter((b) => b.archived && match(b));

  const create = async (title: string) => {
    setCreating(false);
    const from = template;
    setTemplate('blank');
    if (!title.trim()) return;
    const board = await attempt(() => api.createBoard(title.trim(), from));
    if (board) selectBoard(board.id);
  };

  return (
    <nav className="sidebar" aria-label="Boards">
      <input
        className="sidebar-search"
        type="search"
        placeholder="⌕  Search boards…"
        aria-label="Search boards"
        value={query}
        onChange={(e) => setQuery(e.target.value)}
      />
      <div className="section-label">
        Boards
        <button
          title="New board"
          aria-label="New board"
          onClick={() => setCreating(true)}
          disabled={!workspace?.exists}
        >
          +
        </button>
      </div>
      <ul className="board-list">
        {open.map((b) => (
          <BoardRow key={b.id} board={b} active={b.id === currentId} />
        ))}
        {open.length === 0 && q && !hits.length && <li className="section-label">No match</li>}
      </ul>
      {hits.length > 0 && (
        <>
          <div className="section-label">In cards and notes</div>
          <ul className="search-hits" aria-label="Search results">
            {hits.map((h) => (
              <li key={`${h.boardId}/${h.itemId}`}>
                <button
                  className="search-hit"
                  title={`${h.boardTitle} › ${h.label}`}
                  onClick={() => openItem(h.boardId, h.itemId!)}
                >
                  <span className={`hit-kind ${h.kind}`}>{h.kind}</span>
                  <span className="hit-label">{h.label}</span>
                  {h.match !== h.label && <span className="hit-match">{h.match}</span>}
                  <span className="hit-board">{h.boardTitle}</span>
                </button>
              </li>
            ))}
          </ul>
        </>
      )}
      {creating ? (
        <div className="new-board-form">
          <input
            className="new-board-input"
            autoFocus
            placeholder="Feature name, e.g. Login with OTP"
            aria-label="New board title"
            onBlur={(e) => void create(e.currentTarget.value)}
            onKeyDown={(e) => {
              if (e.key === 'Enter') void create(e.currentTarget.value);
              if (e.key === 'Escape') {
                setTemplate('blank');
                setCreating(false);
              }
            }}
          />
          <div className="templates" role="radiogroup" aria-label="Template">
            {TEMPLATE_NAMES.map((name) => (
              <button
                key={name}
                role="radio"
                aria-checked={template === name}
                title={TEMPLATES[name].description}
                // Keep focus in the title input, so choosing a template does not create the board.
                onMouseDown={(e) => e.preventDefault()}
                onClick={() => setTemplate(name)}
              >
                {TEMPLATES[name].label}
              </button>
            ))}
          </div>
        </div>
      ) : (
        <button className="new-board" onClick={() => setCreating(true)} disabled={!workspace?.exists}>
          + New board
        </button>
      )}
      {archived.length > 0 && (
        <div className="archived">
          <button
            className="section-label archived-toggle"
            aria-expanded={showArchived}
            onClick={() => setShowArchived(!showArchived)}
          >
            Archived ({archived.length}) {showArchived ? '▾' : '▸'}
          </button>
          {showArchived && (
            <ul className="board-list">
              {archived.map((b) => (
                <BoardRow key={b.id} board={b} active={b.id === currentId} />
              ))}
            </ul>
          )}
        </div>
      )}
      <div className="sidebar-footer">
        <AccountBar />
        {workspace && !accounts && (
          <span className="path" title={workspace.root}>
            {workspace.root}
          </span>
        )}
        <span>
          <span className={`status-dot${connected ? '' : ' off'}`} />
          {connected ? `server ${location.host}` : 'reconnecting…'}
        </span>
      </div>
    </nav>
  );
}

/** Cards and notes on any board that match the sidebar search (board titles are filtered above). */
function useSearch(q: string): SearchHit[] {
  const [hits, setHits] = useState<SearchHit[]>([]);
  useEffect(() => {
    if (q.length < 2) {
      setHits([]);
      return;
    }
    let live = true;
    const timer = setTimeout(() => {
      void api.search(q).then(
        (all) => live && setHits(all.filter((h) => h.itemId).slice(0, 20)),
        () => live && setHits([]),
      );
    }, 150);
    return () => {
      live = false;
      clearTimeout(timer);
    };
  }, [q]);
  return hits;
}

function BoardRow({ board, active }: { board: BoardListItem; active: boolean }) {
  const [renaming, setRenaming] = useState(false);
  const [menu, setMenu] = useState(false);
  const menuRef = useRef<HTMLDivElement>(null);

  useEffect(() => {
    if (!menu) return;
    const close = (e: MouseEvent) => {
      if (!menuRef.current?.contains(e.target as Node)) setMenu(false);
    };
    document.addEventListener('mousedown', close);
    return () => document.removeEventListener('mousedown', close);
  }, [menu]);

  const rename = async (value: string) => {
    setRenaming(false);
    const title = value.trim();
    if (title && title !== board.title) await attempt(() => api.patchBoard(board.id, { title }));
  };
  const setArchived = async (archived: boolean) => {
    setMenu(false);
    await attempt(() => api.patchBoard(board.id, { archived }));
  };

  return (
    <li
      className={`board-item${active ? ' active' : ''}`}
      aria-current={active ? 'page' : undefined}
      title={board.error ?? board.title}
      onClick={() => !renaming && selectBoard(board.id)}
      onDoubleClick={() => setRenaming(true)}
    >
      {renaming ? (
        <input
          autoFocus
          defaultValue={board.title}
          aria-label="Board title"
          onClick={(e) => e.stopPropagation()}
          onBlur={(e) => void rename(e.currentTarget.value)}
          onKeyDown={(e) => {
            if (e.key === 'Enter') void rename(e.currentTarget.value);
            if (e.key === 'Escape') setRenaming(false);
          }}
        />
      ) : (
        <span className="name">{board.title}</span>
      )}
      {board.error && <span className="error-dot" aria-label="This board's file has an error" />}
      <button
        className="more"
        aria-label={`Actions for ${board.title}`}
        aria-expanded={menu}
        onClick={(e) => {
          e.stopPropagation();
          setMenu(!menu);
        }}
      >
        ⋯
      </button>
      {menu && (
        <div className="menu" ref={menuRef} role="menu" onClick={(e) => e.stopPropagation()}>
          <button
            role="menuitem"
            onClick={() => {
              setMenu(false);
              setRenaming(true);
            }}
          >
            Rename
          </button>
          <button role="menuitem" onClick={() => void setArchived(!board.archived)}>
            {board.archived ? 'Unarchive' : 'Archive'}
          </button>
        </div>
      )}
    </li>
  );
}
