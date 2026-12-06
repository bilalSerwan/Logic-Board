import { useState } from 'react';
import { api } from '../state/api';
import { attempt, relayout, setTheme, useApp } from '../state/store';
import { Branch, HalfCircle, Moon, Sun } from './icons';

export function TopBar({ theme }: { theme: 'light' | 'dark' }) {
  const current = useApp((s) => s.current);
  const board = current?.board;
  const [editing, setEditing] = useState(false);

  const commit = async (value: string) => {
    setEditing(false);
    const title = value.trim();
    if (board && title && title !== board.title) await attempt(() => api.patchBoard(board.id, { title }));
  };

  return (
    <header className="topbar">
      <div className="logo" aria-hidden>
        LB
      </div>
      {board &&
        (editing ? (
          <input
            className="board-title"
            aria-label="Board title"
            autoFocus
            defaultValue={board.title}
            onBlur={(e) => void commit(e.currentTarget.value)}
            onKeyDown={(e) => {
              if (e.key === 'Enter') void commit(e.currentTarget.value);
              if (e.key === 'Escape') setEditing(false);
            }}
          />
        ) : (
          <button className="board-title" title="Rename board" onClick={() => setEditing(true)}>
            {board.title}
          </button>
        ))}
      {board?.refs?.branch && (
        <span className="chip mono">
          <Branch /> {board.refs.branch}
        </span>
      )}
      {board?.refs?.jira && <span className="chip jira">{board.refs.jira}</span>}
      {board?.refs?.pr && (
        <a className="chip" href={board.refs.pr} target="_blank" rel="noreferrer">
          PR ↗
        </a>
      )}
      <div className="spacer" />
      {board && board.cards.length > 0 && (
        <button
          className="btn"
          title="Tidy the cards into lanes. Pinned cards stay put; shift-click to move them too."
          onClick={(e) => {
            if (!e.shiftKey) return relayout();
            if (confirm('Re-layout every card, including the ones you pinned?')) relayout(true);
          }}
        >
          Re-layout
        </button>
      )}
      <button className="btn pill" disabled title="Review mode arrives in Phase 3">
        <HalfCircle /> Review mode
      </button>
      <button className="btn" disabled title="Export arrives in Phase 3">
        Export ▾
      </button>
      <button
        className="btn icon"
        title={`Switch to ${theme === 'dark' ? 'light' : 'dark'} theme`}
        aria-label="Toggle theme"
        onClick={() => setTheme(theme === 'dark' ? 'light' : 'dark')}
      >
        {theme === 'dark' ? <Sun /> : <Moon />}
      </button>
    </header>
  );
}
