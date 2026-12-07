import {
  cardLabel,
  type Board,
  type BoardOpInput,
  type Card,
  type Layout,
  type Note,
} from '@logicboard/core/browser';
import { useEffect, useRef, useState, type ReactNode } from 'react';
import {
  SCALARS,
  editorUrl,
  linksOf,
  notesOn,
  overview,
  refName,
  rowKey,
  rowsOp,
  ruleAffectsOp,
  scalarOp,
  scalarValue,
  screenElementRefs,
  toDrafts,
  type RowDraft,
} from '../inspector/model';
import {
  acceptChanges,
  applyOps,
  rejectChanges,
  select,
  setPosition,
  showToast,
  useApp,
} from '../state/store';
import { acceptIdsFor, cardTouched, rowChanges } from '../inspector/review';
import { codeView } from '../inspector/code';
import { api } from '../state/api';
import { attachScreenshot, imageFrom, removeScreenshot } from '../state/screenshots';

const TYPE_LABEL: Record<Card['type'], string> = {
  contract: 'API contract',
  screen: 'Screen',
  rule: 'Business rule',
  function: 'Function',
  state: 'State',
  decision: 'Decision',
};

const errorText = (err: unknown) => (err instanceof Error ? err.message : String(err));

/** Run ops and return the server's error message, if any. */
async function save(ops: Array<BoardOpInput | undefined>): Promise<string | undefined> {
  const real = ops.filter((o): o is BoardOpInput => o !== undefined);
  if (!real.length) return undefined;
  try {
    await applyOps(real);
    return undefined;
  } catch (err) {
    return errorText(err);
  }
}

/** Ask the Inspector to show (and focus) its note composer, e.g. from the N key. */
export function composeNote(): void {
  useApp.setState((s) => ({ inspectorOpen: true, composeNote: s.composeNote + 1 }));
}

export function Inspector() {
  const current = useApp((s) => s.current);
  const selection = useApp((s) => s.selection);
  const open = useApp((s) => s.inspectorOpen);
  if (!open || !current) return <aside className="inspector" aria-hidden />;
  const { board, layout } = current;
  const card = board.cards.find((c) => c.id === selection);
  const note = board.notes.find((n) => n.id === selection);

  return (
    <aside className="inspector" aria-label="Inspector" data-selection={selection ?? ''}>
      {card ? (
        <CardPanel key={card.id} board={board} layout={layout} card={card} />
      ) : note ? (
        <NotePanel key={note.id} board={board} layout={layout} note={note} />
      ) : (
        <Overview board={board} />
      )}
    </aside>
  );
}

// ---- pieces -----------------------------------------------------------------------------

function Section({ title, children, action }: { title: string; children: ReactNode; action?: ReactNode }) {
  return (
    <section className="insp-section">
      <div className="section-label">
        <span>{title}</span>
        {action}
      </div>
      <div className="insp-body">{children}</div>
    </section>
  );
}

function Header({ kind, title, id, pin }: { kind: string; title: string; id: string; pin?: ReactNode }) {
  return (
    <header className="insp-header">
      <div className="insp-kind">
        <span>{kind}</span>
        <span className="mono insp-id">{id}</span>
        <span className="spacer" />
        {pin}
        <button
          className="btn icon ghost"
          title="Close (Esc)"
          aria-label="Clear selection"
          onClick={() => select(undefined)}
        >
          ×
        </button>
      </div>
      <div className="insp-title">{title}</div>
    </header>
  );
}

function PinButton({ layout, id }: { layout: Layout; id: string }) {
  const pos = layout.positions[id];
  if (!pos) return null;
  return (
    <button
      className={`btn icon ghost${pos.pinned ? ' on' : ''}`}
      aria-pressed={pos.pinned}
      title={pos.pinned ? 'Pinned: re-layout leaves it where it is. Click to unpin.' : 'Pin where it is'}
      onClick={() => setPosition(id, pos.x, pos.y, !pos.pinned)}
    >
      📌
    </button>
  );
}

/** A text input that saves on blur or Enter and shows the server's error under itself. */
function Field({
  label,
  value,
  onSave,
  multiline,
  mono,
  placeholder,
}: {
  label: string;
  value: string;
  onSave: (v: string) => Promise<string | undefined>;
  multiline?: boolean | undefined;
  mono?: boolean | undefined;
  placeholder?: string;
}) {
  const [text, setText] = useState(value);
  const [error, setError] = useState<string>();
  const focused = useRef(false);
  // Follow changes from elsewhere (agents, other tabs) unless the person is typing here.
  useEffect(() => {
    if (!focused.current) setText(value);
  }, [value]);

  const commit = async (v: string) => {
    if (v.trim() === value) return setError(undefined);
    let err: string | undefined;
    try {
      err = await onSave(v);
    } catch (e) {
      err = errorText(e);
    }
    setError(err);
  };
  const props = {
    className: `insp-input${mono ? ' mono' : ''}${error ? ' invalid' : ''}`,
    value: text,
    placeholder,
    'aria-label': label,
    'aria-invalid': !!error,
    onFocus: () => (focused.current = true),
    onChange: (e: { currentTarget: { value: string } }) => setText(e.currentTarget.value),
    onBlur: () => {
      focused.current = false;
      void commit(text);
    },
    onKeyDown: (e: React.KeyboardEvent<HTMLInputElement | HTMLTextAreaElement>) => {
      if (e.key === 'Enter' && (!multiline || e.metaKey || e.ctrlKey)) {
        e.preventDefault();
        void commit(text);
      }
      if (e.key === 'Escape') {
        setText(value);
        setError(undefined);
        e.currentTarget.blur();
      }
    },
  };
  return (
    <label className="insp-field">
      <span className="insp-label">{label}</span>
      {multiline ? <textarea rows={2} {...props} /> : <input {...props} />}
      {error && (
        <span className="insp-error" role="alert">
          {error}
        </span>
      )}
    </label>
  );
}

// ---- card -------------------------------------------------------------------------------

function CardPanel({ board, layout, card }: { board: Board; layout: Layout; card: Card }) {
  const editor = useApp((s) => s.editor);
  const root = useApp((s) => s.workspace?.root ?? '');
  const title = card.type === 'rule' ? card.text : card.type === 'decision' ? card.text : cardLabel(card);

  return (
    <>
      <Header
        kind={TYPE_LABEL[card.type]}
        title={title}
        id={card.id}
        pin={<PinButton layout={layout} id={card.id} />}
      />
      <div className="insp-scroll">
        {cardTouched(board, card) && <ChangesSection board={board} card={card} />}
        {card.type === 'function' && <CodeSection card={card} />}
        <Section title="Properties">
          {SCALARS[card.type].map((s) => (
            <Field
              key={s.key}
              label={s.label}
              value={scalarValue(card, s.key)}
              multiline={s.multiline}
              mono={s.mono}
              onSave={(v) => save([scalarOp(card, s.key, v)])}
            />
          ))}
          {card.type === 'function' && (
            <a className="btn" href={editorUrl(editor, root, card.file, card.line)}>
              Open in {editor === 'cursor' ? 'Cursor' : 'VS Code'} ↗
            </a>
          )}
        </Section>
        {card.type === 'screen' && <ScreenshotSection card={card} />}
        {rowKey(card) && <RowsEditor card={card} />}
        {card.type === 'rule' && <AffectsEditor board={board} card={card} />}
        <LinksSection board={board} id={card.id} />
        <NotesSection board={board} on={card.id} />
        <div className="insp-danger">
          <button
            className="btn danger"
            onClick={() => {
              if (confirm(`Remove ${TYPE_LABEL[card.type].toLowerCase()} "${title}" and its links?`))
                void save([{ op: 'removeCard', cardId: card.id }]).then((err) => err && showToast(err));
            }}
          >
            Remove card
          </button>
        </div>
      </div>
    </>
  );
}

/** Screen cards: the screenshot shown in the phone frame (FR-10). Upload, paste, drop or remove. */
function ScreenshotSection({ card }: { card: Extract<Card, { type: 'screen' }> }) {
  const boardId = useApp((s) => s.currentId);
  const input = useRef<HTMLInputElement>(null);
  const [over, setOver] = useState(false);
  const pick = () => input.current?.click();
  return (
    <Section
      title="Screenshot"
      action={
        card.screenshot && (
          <button className="btn small" onClick={() => void removeScreenshot(card.id)}>
            Remove
          </button>
        )
      }
    >
      <div
        className={`insp-shot${over ? ' over' : ''}`}
        onDragOver={(e) => {
          e.preventDefault();
          setOver(true);
        }}
        onDragLeave={() => setOver(false)}
        onDrop={(e) => {
          e.preventDefault();
          setOver(false);
          const image = imageFrom(e.dataTransfer);
          if (image) void attachScreenshot(card.id, image);
        }}
      >
        {card.screenshot && boardId ? (
          <img src={api.assetUrl(boardId, card.screenshot)} alt={`Screenshot of ${card.name}`} />
        ) : (
          <p className="insp-hint">Drop an image here, or select the card and paste one (⌘V).</p>
        )}
        <button className="btn small" onClick={pick}>
          {card.screenshot ? 'Replace…' : 'Add screenshot…'}
        </button>
        <input
          ref={input}
          type="file"
          accept="image/png,image/jpeg,image/gif,image/webp"
          hidden
          aria-label="Screenshot file"
          onChange={(e) => {
            const file = e.currentTarget.files?.[0];
            e.currentTarget.value = '';
            if (file) void attachScreenshot(card.id, file);
          }}
        />
      </div>
    </Section>
  );
}

/** Function cards: is the symbol still where the card says? (Phase 4, FR-17) */
function CodeSection({ card }: { card: Extract<Card, { type: 'function' }> }) {
  const status = useApp((s) => s.code[card.id]);
  const view = codeView(card, status);
  if (!view) return null;
  return (
    <Section
      title="Code"
      action={
        view.fix && (
          <button className="btn small primary" onClick={() => void save([view.fix!.op])}>
            {view.fix.label}
          </button>
        )
      }
    >
      <p className={`insp-code ${view.tone}`} role={view.tone === 'error' ? 'alert' : undefined}>
        {view.tone === 'ok' ? '✓ ' : '⚠ '}
        {view.text}
      </p>
    </Section>
  );
}

const STATUS_TEXT = { new: 'Added by AI', changed: 'Changed by AI', removed: 'Removed by AI' } as const;
const MARK = { new: '+', changed: '~', removed: '−' } as const;

/** Review mode, per card: what the AI changed since the last review, and Accept. */
function ChangesSection({ board, card }: { board: Board; card: Card }) {
  const rows = rowChanges(card);
  const links = linksOf(board, card.id).filter((l) => l.status && l.status !== 'unchanged');
  // A card is "changed" whenever a row or property changed; say so only when nothing more precise is listed.
  const status =
    card.status === 'new' || card.status === 'removed' || (card.status === 'changed' && !rows.length)
      ? card.status
      : undefined;
  return (
    <Section
      title="What changed"
      action={
        <span className="insp-actions">
          <button
            className="btn small"
            title={
              card.status === 'new'
                ? 'Remove this card: the AI added it'
                : 'Put this card back as it was before the AI changed it (a later edit of yours to it goes too)'
            }
            onClick={() => rejectChanges([card.id])}
          >
            Reject
          </button>
          <button className="btn small primary" onClick={() => acceptChanges(acceptIdsFor(board, card.id))}>
            Accept
          </button>
        </span>
      }
    >
      <ul className="insp-changes">
        {status && (
          <li className={`c-${status}`}>
            {status === 'changed' ? 'Properties changed by AI' : `${STATUS_TEXT[status]}: the whole card`}
          </li>
        )}
        {rows.map((r) => (
          <li key={r.name} className={`c-${r.kind} mono`}>
            {MARK[r.kind]} {r.name}
            {r.kind === 'changed' && r.was !== undefined ? (
              <>
                : <s>{r.was}</s> → {r.now}
              </>
            ) : r.now ? (
              `: ${r.now}`
            ) : (
              ''
            )}
          </li>
        ))}
        {links.map((l) => (
          <li key={l.id} className={`c-${l.status}`}>
            {MARK[l.status as keyof typeof MARK] ?? ''} link {l.direction === 'out' ? '→' : '←'} {l.other}
          </li>
        ))}
      </ul>
    </Section>
  );
}

const ROW_TITLE = { fields: 'Fields', elements: 'Elements', keys: 'Keys' } as const;

function RowsEditor({ card }: { card: Card }) {
  const key = rowKey(card)!;
  const [drafts, setDrafts] = useState<RowDraft[]>(() => toDrafts(card));
  const [error, setError] = useState<string>();
  const box = useRef<HTMLDivElement>(null);
  const editing = () => !!box.current?.contains(document.activeElement);
  const source = JSON.stringify(toDrafts(card));
  useEffect(() => {
    if (!editing()) setDrafts(JSON.parse(source) as RowDraft[]);
  }, [source]);

  const commit = async (next = drafts) => {
    let op: BoardOpInput | undefined;
    try {
      op = rowsOp(card, next);
    } catch (err) {
      return setError(errorText(err));
    }
    setError(await save([op]));
  };
  const patch = (i: number, p: Partial<RowDraft>) =>
    setDrafts((d) => d.map((r, j) => (j === i ? { ...r, ...p } : r)));
  const typed = key !== 'elements';

  return (
    <Section
      title={ROW_TITLE[key]}
      action={
        <button
          title="Add a row"
          aria-label="Add a row"
          onClick={() => {
            setDrafts((d) => [...d, { name: '' }]);
            setTimeout(() =>
              box.current?.querySelector<HTMLInputElement>('.insp-row:last-child input')?.focus(),
            );
          }}
        >
          +
        </button>
      }
    >
      <div
        ref={box}
        className="insp-rows"
        onBlur={(e) => {
          if (!box.current?.contains(e.relatedTarget as Node)) void commit();
        }}
      >
        {drafts.map((r, i) => (
          <div className="insp-row" key={i}>
            <input
              className="insp-input mono"
              aria-label={`${ROW_TITLE[key]} ${i + 1} name`}
              placeholder="name"
              value={r.name}
              onChange={(e) => patch(i, { name: e.currentTarget.value })}
              onKeyDown={(e) => e.key === 'Enter' && void commit()}
            />
            {typed && (
              <input
                className="insp-input mono type"
                aria-label={`${ROW_TITLE[key]} ${i + 1} type`}
                placeholder="type"
                value={r.type ?? ''}
                onChange={(e) => patch(i, { type: e.currentTarget.value })}
                onKeyDown={(e) => e.key === 'Enter' && void commit()}
              />
            )}
            {key === 'fields' && (
              <label className="insp-check" title="Can be null">
                <input
                  type="checkbox"
                  checked={!!r.nullable}
                  onChange={(e) => patch(i, { nullable: e.currentTarget.checked })}
                />
                ?
              </label>
            )}
            <button
              className="insp-x"
              aria-label={`Remove ${r.name || 'row'}`}
              onMouseDown={(e) => e.preventDefault()}
              onClick={() => {
                const next = drafts.filter((_, j) => j !== i);
                setDrafts(next);
                void commit(next);
              }}
            >
              ×
            </button>
          </div>
        ))}
        {drafts.length === 0 && <p className="insp-empty">None yet.</p>}
      </div>
      {error && (
        <span className="insp-error" role="alert">
          {error}
        </span>
      )}
    </Section>
  );
}

function AffectsEditor({ board, card }: { board: Board; card: Extract<Card, { type: 'rule' }> }) {
  const [error, setError] = useState<string>();
  const options = screenElementRefs(board);
  const chosen = new Set(card.affects);
  return (
    <Section title="Affects">
      {options.length === 0 && <p className="insp-empty">No screen elements on this board yet.</p>}
      {options.map((o) => (
        <label key={o.ref} className="insp-check row">
          <input
            type="checkbox"
            checked={chosen.has(o.ref)}
            onChange={async (e) => {
              const next = e.currentTarget.checked
                ? [...card.affects, o.ref]
                : card.affects.filter((r) => r !== o.ref);
              setError(await save([ruleAffectsOp(card, next)]));
            }}
          />
          <span className="mono">{o.label}</span>
        </label>
      ))}
      {error && <span className="insp-error">{error}</span>}
    </Section>
  );
}

function LinksSection({ board, id }: { board: Board; id: string }) {
  const links = linksOf(board, id);
  const [error, setError] = useState<string>();
  return (
    <Section title={`Links (${links.length})`}>
      {links.length === 0 && (
        <p className="insp-empty">Not linked. Ask your agent, or link from the MCP tools.</p>
      )}
      {links.map((l) => (
        <div key={l.id} className="insp-link">
          <span className="insp-link-type">{l.direction === 'out' ? `${l.type} →` : `← ${l.type}`}</span>
          <button
            className="insp-link-other mono"
            title="Select"
            onClick={() => select(pickId(board, l.direction === 'out' ? l.to : l.from))}
          >
            {l.other}
          </button>
          <button
            className="insp-x"
            aria-label={`Unlink ${l.id}`}
            title="Unlink"
            onClick={async () => setError(await save([{ op: 'unlink', linkId: l.id }]))}
          >
            ×
          </button>
        </div>
      ))}
      {error && <span className="insp-error">{error}</span>}
    </Section>
  );
}

const pickId = (board: Board, ref: string) => {
  const id = ref.split('.')[0]!;
  return board.cards.some((c) => c.id === id) || board.notes.some((n) => n.id === id) ? id : undefined;
};

// ---- notes ------------------------------------------------------------------------------

function NoteItem({ board, note }: { board: Board; note: Note }) {
  return (
    <div className={`insp-note${note.resolved ? ' resolved' : ''}`}>
      <button className="insp-note-text" onClick={() => select(note.id)}>
        {note.text}
      </button>
      {note.answer && <div className="insp-note-answer">↳ {note.answer}</div>}
      <div className="insp-note-meta">
        <span className={`chip${note.assignee === 'human' ? ' me' : ''}`}>
          {note.assignee === 'human' ? '@me' : '@ai'}
        </span>
        {!note.on ? null : <span className="mono insp-on">on {refName(board, note.on)}</span>}
        <span className="spacer" />
        <label className="insp-check">
          <input
            type="checkbox"
            checked={note.resolved}
            onChange={(e) =>
              void save([{ op: 'updateNote', noteId: note.id, resolved: e.currentTarget.checked }])
            }
          />
          done
        </label>
      </div>
    </div>
  );
}

function NoteComposer({ on }: { on?: string }) {
  const request = useApp((s) => s.composeNote);
  const [open, setOpen] = useState(false);
  const [text, setText] = useState('');
  const [assignee, setAssignee] = useState<'human' | 'ai'>('ai');
  const [error, setError] = useState<string>();
  const input = useRef<HTMLTextAreaElement>(null);
  const first = useRef(request);
  useEffect(() => {
    if (request === first.current) return;
    setOpen(true);
    setTimeout(() => input.current?.focus());
  }, [request]);

  const submit = async () => {
    if (!text.trim()) return setOpen(false);
    const err = await save([{ op: 'addNote', text: text.trim(), assignee, ...(on ? { on } : {}) }]);
    setError(err);
    if (!err) {
      setText('');
      setOpen(false);
    }
  };

  if (!open)
    return (
      <button
        className="btn insp-add-note"
        onClick={() => {
          setOpen(true);
          setTimeout(() => input.current?.focus());
        }}
      >
        + Add note <kbd>N</kbd>
      </button>
    );
  return (
    <div className="insp-composer">
      <textarea
        ref={input}
        className="insp-input"
        rows={2}
        aria-label="New note"
        placeholder="A question, edge case or TODO…"
        value={text}
        onChange={(e) => setText(e.currentTarget.value)}
        onKeyDown={(e) => {
          if (e.key === 'Enter' && !e.shiftKey) {
            e.preventDefault();
            void submit();
          }
          if (e.key === 'Escape') setOpen(false);
        }}
      />
      <div className="insp-composer-row">
        <div className="segmented" role="radiogroup" aria-label="Assign to">
          {(['ai', 'human'] as const).map((a) => (
            <button
              key={a}
              role="radio"
              aria-checked={assignee === a}
              className={assignee === a ? 'on' : ''}
              onClick={() => setAssignee(a)}
            >
              {a === 'ai' ? '@ai' : '@me'}
            </button>
          ))}
        </div>
        <span className="spacer" />
        <button className="btn primary" onClick={() => void submit()}>
          Add
        </button>
      </div>
      {error && <span className="insp-error">{error}</span>}
    </div>
  );
}

function NotesSection({ board, on }: { board: Board; on: string }) {
  const notes = notesOn(board, on);
  return (
    <Section title={`Notes (${notes.length})`}>
      {notes.map((n) => (
        <NoteItem key={n.id} board={board} note={n} />
      ))}
      <NoteComposer on={on} />
    </Section>
  );
}

function NotePanel({ board, layout, note }: { board: Board; layout: Layout; note: Note }) {
  const target = note.on ? pickId(board, note.on) : undefined;
  return (
    <>
      <Header kind="Note" title={note.text} id={note.id} pin={<PinButton layout={layout} id={note.id} />} />
      <div className="insp-scroll">
        {note.status && note.status !== 'unchanged' && (
          <Section
            title="What changed"
            action={
              <span className="insp-actions">
                <button className="btn small" onClick={() => rejectChanges([note.id])}>
                  Reject
                </button>
                <button className="btn small primary" onClick={() => acceptChanges([note.id])}>
                  Accept
                </button>
              </span>
            }
          >
            <ul className="insp-changes">
              <li className={`c-${note.status}`}>{STATUS_TEXT[note.status]}</li>
            </ul>
          </Section>
        )}
        <Section title="Note">
          <Field
            label="Text"
            value={note.text}
            multiline
            onSave={(v) => save([{ op: 'updateNote', noteId: note.id, text: v.trim() }])}
          />
          {note.answer && (
            <div className="insp-field">
              <span className="insp-label">Answer</span>
              <p className="insp-answer">{note.answer}</p>
            </div>
          )}
          <div className="insp-note-meta">
            <div className="segmented" role="radiogroup" aria-label="Assign to">
              {(['ai', 'human'] as const).map((a) => (
                <button
                  key={a}
                  role="radio"
                  aria-checked={note.assignee === a}
                  className={note.assignee === a ? 'on' : ''}
                  onClick={() => void save([{ op: 'updateNote', noteId: note.id, assignee: a }])}
                >
                  {a === 'ai' ? '@ai' : '@me'}
                </button>
              ))}
            </div>
            <span className="spacer" />
            <label className="insp-check">
              <input
                type="checkbox"
                checked={note.resolved}
                onChange={(e) =>
                  void save([{ op: 'updateNote', noteId: note.id, resolved: e.currentTarget.checked }])
                }
              />
              Resolved
            </label>
          </div>
          {note.on && (
            <p className="insp-empty">
              On{' '}
              <button className="linkish mono" onClick={() => select(target)}>
                {refName(board, note.on)}
              </button>
            </p>
          )}
        </Section>
        <div className="insp-danger">
          <button className="btn danger" onClick={() => void save([{ op: 'removeNote', noteId: note.id }])}>
            Remove note
          </button>
        </div>
      </div>
    </>
  );
}

// ---- nothing selected ---------------------------------------------------------------------

function Overview({ board }: { board: Board }) {
  const o = overview(board);
  const kinds = (Object.keys(o.counts) as Card['type'][]).filter((k) => o.counts[k] > 0);
  return (
    <>
      <header className="insp-header">
        <div className="insp-kind">Board</div>
        <div className="insp-title">{board.title}</div>
      </header>
      <div className="insp-scroll">
        <Section title="On this board">
          {kinds.length === 0 ? (
            <p className="insp-empty">No cards yet. Ask your agent to map this feature.</p>
          ) : (
            <ul className="insp-counts">
              {kinds.map((k) => (
                <li key={k}>
                  <span>{TYPE_LABEL[k]}</span>
                  <b>{o.counts[k]}</b>
                </li>
              ))}
              <li>
                <span>Links</span>
                <b>{o.links}</b>
              </li>
            </ul>
          )}
          {o.unreviewed > 0 && <p className="insp-empty">{o.unreviewed} AI changes not reviewed yet.</p>}
        </Section>
        <Section title={`Waiting for you (${o.openForMe.length})`}>
          {o.openForMe.length === 0 && (
            <p className="insp-empty">Nothing. Questions from agents show up here.</p>
          )}
          {o.openForMe.map((n) => (
            <NoteItem key={n.id} board={board} note={n} />
          ))}
        </Section>
        <Section title={`For agents (${o.openForAi.length})`}>
          {o.openForAi.map((n) => (
            <NoteItem key={n.id} board={board} note={n} />
          ))}
          <NoteComposer />
        </Section>
        <p className="insp-hint">Select a card to edit it. Drag a card to pin it.</p>
      </div>
    </>
  );
}
