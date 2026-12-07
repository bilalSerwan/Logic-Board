import { useMemo } from 'react';
import { acceptChanges, focusItem, rejectChanges, setReviewMode, useApp } from '../state/store';
import { refName } from '../inspector/model';
import { touchedItems } from '../inspector/review';

const ago = (iso: string) => {
  const s = Math.max(0, (Date.now() - Date.parse(iso)) / 1000);
  if (s < 60) return 'just now';
  if (s < 3600) return `${Math.floor(s / 60)} min ago`;
  if (s < 86400) return `${Math.floor(s / 3600)} h ago`;
  return new Date(iso).toLocaleDateString();
};

/** Bottom of the canvas in review mode: the latest unreviewed change set, ‹ ›, Reject all and Accept all. */
export function ReviewBar() {
  const current = useApp((s) => s.current);
  const changesets = useApp((s) => s.changesets);
  const selection = useApp((s) => s.selection);
  const items = useMemo(() => (current ? touchedItems(current.board, current.layout) : []), [current]);
  if (!current) return null;

  const unreviewed = changesets.filter((c) => !c.reviewedAt);
  const latest = unreviewed[0];
  const at = selection ? items.indexOf(selection) : -1;
  const step = (d: 1 | -1) => {
    if (!items.length) return;
    const next = at < 0 ? (d === 1 ? 0 : items.length - 1) : (at + d + items.length) % items.length;
    focusItem(items[next]!);
  };

  if (!items.length) {
    return (
      <div className="review-bar" role="region" aria-label="Change set">
        <span className="rb-done">✓ Everything is reviewed.</span>
        <span className="spacer" />
        <button className="btn" onClick={() => setReviewMode(false)}>
          Leave review mode
        </button>
      </div>
    );
  }

  const counts = latest?.summary.counts;
  return (
    <div className="review-bar" role="region" aria-label="Change set">
      <div className="rb-title">
        <strong>{latest?.title ?? 'Unreviewed changes'}</strong>
        <span className="rb-meta">
          {latest?.person && <span className="chip">{latest.person}</span>}
          {latest?.client && (
            <span className="chip ai">{latest.person ? `via ${latest.client}` : latest.client}</span>
          )}
          {latest && ago(latest.endedAt ?? latest.startedAt)}
          {latest?.open && ' · in progress'}
          {unreviewed.length > 1 && ` · +${unreviewed.length - 1} earlier`}
        </span>
      </div>
      {counts && (
        <span className="rb-counts">
          <span className="c-new">+{counts.new} new</span> ·{' '}
          <span className="c-changed">{counts.changed} changed</span> ·{' '}
          <span className="c-removed">{counts.removed} removed</span>
        </span>
      )}
      <span className="spacer" />
      <button
        className="btn icon"
        aria-label="Previous change"
        title="Previous change"
        onClick={() => step(-1)}
      >
        ‹
      </button>
      <span className="rb-pos" title={at >= 0 ? refName(current.board, items[at]!) : undefined}>
        {at >= 0 ? `${at + 1} / ${items.length}` : `${items.length} to review`}
      </span>
      <button className="btn icon" aria-label="Next change" title="Next change" onClick={() => step(1)}>
        ›
      </button>
      <button
        className="btn"
        title="Undo every unreviewed AI change on this board"
        onClick={() => {
          if (confirm('Reject all AI changes not reviewed yet? Each item goes back to how it was before.'))
            rejectChanges();
        }}
      >
        Reject all
      </button>
      <button className="btn primary" onClick={() => acceptChanges()}>
        Accept all
      </button>
    </div>
  );
}
