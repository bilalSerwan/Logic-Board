import { jiraUrl, type BrowserExportFormat } from '@logicboard/core/browser';
import { useEffect, useRef, useState } from 'react';
import { unreviewedCount } from '../inspector/review';
import { useAccount } from '../state/account';
import { api } from '../state/api';
import { closeHistory, openHistory, useHistory } from '../state/history';
import { attempt, relayout, setMyName, setReviewMode, setTheme, showToast, useApp } from '../state/store';
import { Branch, HalfCircle, Moon, Sun } from './icons';

export function TopBar({ theme }: { theme: 'light' | 'dark' }) {
  const current = useApp((s) => s.current);
  const board = current?.board;
  const [editing, setEditing] = useState(false);
  const reviewMode = useApp((s) => s.reviewMode);
  const pending = board ? unreviewedCount(board) : 0;
  // History is kept on the account server (its database keeps every saved version).
  const hasHistory = useAccount((s) => s.mode === 'accounts');
  const inHistory = useHistory((s) => !!s.boardId);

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
      {board?.refs?.jira && <JiraChip jiraKey={board.refs.jira} />}
      {board?.refs?.pr && (
        <a className="chip" href={board.refs.pr} target="_blank" rel="noreferrer">
          PR ↗
        </a>
      )}
      <div className="spacer" />
      {board && <People />}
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
      {board && (
        <button
          className={`btn pill${reviewMode ? ' active' : ''}`}
          aria-pressed={reviewMode}
          title="Dim what did not change and step through the AI's changes (R)"
          onClick={() => setReviewMode(!reviewMode)}
        >
          <HalfCircle /> Review mode
          {pending > 0 && <span className="count">{pending}</span>}
        </button>
      )}
      {board && hasHistory && (
        <button
          className={`btn pill${inHistory ? ' active' : ''}`}
          aria-pressed={inHistory}
          title="See the board at any saved version"
          onClick={() => void (inHistory ? closeHistory() : openHistory())}
        >
          History
        </button>
      )}
      {board && <ExportMenu boardId={board.id} />}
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

const FORMATS: Array<{ format: BrowserExportFormat | 'md' | 'prompt'; label: string; hint: string }> = [
  { format: 'png', label: 'PNG image', hint: 'for PRs and chat' },
  { format: 'svg', label: 'SVG image', hint: 'sharp at any size' },
  { format: 'excalidraw', label: '.excalidraw', hint: 'cards and drawings, opens in Excalidraw' },
  { format: 'md', label: 'Markdown', hint: 'cards as text, for docs and agents' },
  { format: 'prompt', label: 'Copy as prompt', hint: 'to paste into any AI chat' },
];

function ExportMenu({ boardId }: { boardId: string }) {
  const [open, setOpen] = useState(false);
  const ref = useRef<HTMLDivElement>(null);
  useEffect(() => {
    if (!open) return;
    const close = (e: PointerEvent) => {
      if (!ref.current?.contains(e.target as Node)) setOpen(false);
    };
    window.addEventListener('pointerdown', close);
    return () => window.removeEventListener('pointerdown', close);
  }, [open]);

  const run = async (format: BrowserExportFormat | 'md' | 'prompt') => {
    setOpen(false);
    if (format === 'prompt') {
      try {
        const res = await fetch(api.promptUrl(boardId));
        if (!res.ok) throw new Error(`server answered ${res.status}`);
        await navigator.clipboard.writeText(await res.text());
        showToast('Copied the board as a prompt. Paste it into any AI chat.');
      } catch (err) {
        showToast(`Copy failed: ${err instanceof Error ? err.message : String(err)}`);
      }
      return;
    }
    if (format === 'md') {
      const a = document.createElement('a');
      a.href = api.markdownUrl(boardId);
      a.download = `${boardId}.md`;
      a.click();
      return;
    }
    try {
      const { downloadBoardFile } = await import('../canvas/exporter');
      await downloadBoardFile(boardId, format);
    } catch (err) {
      showToast(`Export failed: ${err instanceof Error ? err.message : String(err)}`);
    }
  };

  return (
    <div className="menu-wrap" ref={ref}>
      <button className="btn" aria-haspopup="menu" aria-expanded={open} onClick={() => setOpen(!open)}>
        Export ▾
      </button>
      {open && (
        <div className="menu" role="menu">
          {FORMATS.map((f) => (
            <button key={f.format} role="menuitem" className="menu-item" onClick={() => void run(f.format)}>
              <span>{f.label}</span>
              <span className="menu-hint">{f.hint}</span>
            </button>
          ))}
        </div>
      )}
    </div>
  );
}

const initials = (name: string) =>
  name
    .split(/\s+/)
    .map((w) => w[0] ?? '')
    .join('')
    .slice(0, 2)
    .toUpperCase();

/** Who else is on this board, and you (click to change your name). */
function People() {
  const peers = useApp((s) => s.peers);
  const myName = useApp((s) => s.myName);
  if (!peers.length) return null;
  return (
    <div className="people" aria-label="People on this board">
      {peers.slice(0, 5).map((p) => (
        <span key={p.id} className="avatar" style={{ background: p.color }} title={p.name}>
          {initials(p.name)}
        </span>
      ))}
      {peers.length > 5 && <span className="avatar more">+{peers.length - 5}</span>}
      <button
        className="avatar me"
        title={`You: ${myName} (click to change your name)`}
        onClick={() => {
          const name = prompt('Your name for the others on this board:', myName);
          if (name) setMyName(name);
        }}
      >
        {initials(myName)}
      </button>
    </div>
  );
}

/** The board's Jira key; a link to the issue when config.json names the Jira site (jiraBaseUrl). */
function JiraChip({ jiraKey }: { jiraKey: string }) {
  const href = jiraUrl(
    useApp((s) => s.workspace),
    jiraKey,
  );
  return href ? (
    <a className="chip jira" href={href} target="_blank" rel="noreferrer" title={`Open ${jiraKey} in Jira`}>
      {jiraKey}
    </a>
  ) : (
    <span className="chip jira" title="Set jiraBaseUrl in .logicboard/config.json to link this key">
      {jiraKey}
    </span>
  );
}
