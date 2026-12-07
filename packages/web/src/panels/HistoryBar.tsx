import { closeHistory, showVersion, useHistory } from '../state/history';

const when = (iso: string) =>
  new Date(iso).toLocaleString(undefined, { dateStyle: 'medium', timeStyle: 'short' });

/** The history slider: drag through saved versions; the canvas shows each one read-only. */
export function HistoryBar() {
  const { versions, index, view } = useHistory();
  const v = versions[index];
  const latest = index === versions.length - 1;
  return (
    <div className="review-bar history-bar" role="region" aria-label="Board history">
      <div className="rb-title">
        <strong>
          {latest ? 'Latest version' : `Version ${index + 1} of ${versions.length}`}
          {v ? ` · ${when(v.at)}` : ''}
        </strong>
        <span className="rb-meta">
          {view && view.rev === v?.rev ? (
            index === 0 ? (
              'First saved version'
            ) : (
              <>
                <span className="c-new">{view.counts.new} new</span>·
                <span className="c-changed">{view.counts.changed} changed</span>·
                <span className="c-removed" title={view.removed.join('\n')}>
                  {view.counts.removed} removed
                </span>
                <span>since the version before</span>
              </>
            )
          ) : (
            'Loading…'
          )}
        </span>
      </div>
      <input
        className="history-slider"
        type="range"
        min={0}
        max={versions.length - 1}
        value={index}
        aria-label="Version"
        aria-valuetext={v ? when(v.at) : undefined}
        onChange={(e) => void showVersion(Number(e.target.value))}
      />
      <button
        className="btn"
        disabled={index === 0}
        onClick={() => void showVersion(index - 1)}
        aria-label="Older version"
      >
        ‹
      </button>
      <button
        className="btn"
        disabled={latest}
        onClick={() => void showVersion(index + 1)}
        aria-label="Newer version"
      >
        ›
      </button>
      <button className="btn primary" onClick={closeHistory}>
        Back to live
      </button>
    </div>
  );
}
