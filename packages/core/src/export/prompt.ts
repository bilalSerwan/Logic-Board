import { cardLabel } from '../refs.js';
import type { Board, Card, Link } from '../schema.js';

/**
 * The board as a prompt block (FR-23): what an AI tool needs to know about the feature, in plain
 * text, to paste into any chat. Unlike the Markdown spec it has no tables or review badges, leaves
 * out removed items and answered notes, and states links as sentences.
 */
export function boardToPrompt(board: Board): string {
  const live = <T extends { status?: string | undefined }>(xs: T[]) =>
    xs.filter((x) => x.status !== 'removed');
  const cards = live(board.cards);
  const of = <T extends Card['type']>(type: T) =>
    cards.filter((c): c is Extract<Card, { type: T }> => c.type === type);
  const label = (ref: string) => {
    const [id, ...rest] = ref.split('.');
    const card = board.cards.find((c) => c.id === id);
    return card ? `${cardLabel(card)}${rest.length ? `.${rest.join('.')}` : ''}` : ref;
  };

  const out: string[] = [`<feature-board title="${board.title.replace(/"/g, "'")}">`];
  out.push(`Feature: ${board.title}`);
  const refs = board.refs;
  const refLine = [
    refs?.jira && `Jira ${refs.jira}`,
    refs?.branch && `branch ${refs.branch}`,
    refs?.pr && `PR ${refs.pr}`,
  ].filter(Boolean);
  if (refLine.length) out.push(refLine.join(', '));

  const section = (title: string, lines: string[]) => {
    if (lines.length) out.push('', `${title}:`, ...lines);
  };

  section(
    'API contracts',
    of('contract').flatMap((c) => [
      `- ${c.method} ${c.endpoint}${c.description ? ` — ${c.description}` : ''}`,
      ...live(c.fields).map(
        (f) =>
          `    ${f.name}: ${f.type}${f.nullable ? ' (nullable)' : ''}${f.description ? ` — ${f.description}` : ''}`,
      ),
    ]),
  );
  section(
    'Screens',
    of('screen').flatMap((s) => [
      `- ${s.name}`,
      ...live(s.elements).map((e) => `    ${e.name}${e.description ? ` — ${e.description}` : ''}`),
    ]),
  );
  section(
    'Business rules',
    of('rule').map(
      (r) =>
        `- ${r.text}${r.condition ? ` (when ${r.condition})` : ''}${r.affects.length ? `; affects ${r.affects.map(label).join(', ')}` : ''}`,
    ),
  );
  section(
    'Code',
    of('function').map(
      (f) =>
        `- ${f.name}() in ${f.file}${f.line ? `:${f.line}` : ''}${f.description ? ` — ${f.description}` : ''}`,
    ),
  );
  section(
    'State',
    of('state').map(
      (s) =>
        `- ${s.name}: ${live(s.keys)
          .map((k) => (k.type ? `${k.name}: ${k.type}` : k.name))
          .join(', ')}`,
    ),
  );
  section(
    'Decisions',
    of('decision').map((d) => `- ${d.text}, because ${d.reason}`),
  );
  const verb: Record<Link['type'], string> = {
    displays: 'is shown by',
    calls: 'calls',
    uses: 'uses',
    decides: 'decides',
    'note-on': 'is a note on',
  };
  section(
    'How it connects',
    live(board.links).map((l) => `- ${label(l.from)} ${verb[l.type] ?? l.type} ${label(l.to)}`),
  );
  section(
    'Open questions',
    live(board.notes)
      .filter((n) => !n.resolved)
      .map(
        (n) =>
          `- ${n.text}${n.on ? ` (about ${label(n.on)})` : ''} [for ${n.assignee === 'ai' ? 'the AI' : 'the team'}]`,
      ),
  );
  out.push(
    '',
    'Keep these contracts, names and rules consistent when you change this feature. Ask about the open questions instead of guessing.',
    '</feature-board>',
  );
  return `${out.join('\n')}\n`;
}
