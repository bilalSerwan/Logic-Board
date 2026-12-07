import { cardLabel } from '../refs.js';
import type { Board, Card, Status } from '../schema.js';

const badge = (s?: Status) => (s && s !== 'unchanged' ? ` [${s.toUpperCase()}]` : '');
const cut = (text: string, n: number) => (text.length > n ? `${text.slice(0, n - 1)}…` : text);

function line(card: Card): string {
  switch (card.type) {
    case 'contract': {
      const fields = card.fields
        .map(
          (f) =>
            `${f.name}:${f.type}${f.nullable ? '?' : ''}${f.was !== undefined ? ` (was ${f.was})` : ''}${badge(f.status)}`,
        )
        .join(', ');
      return `${card.id} ${card.method} ${card.endpoint}${badge(card.status)} → ${fields || '(no fields)'}`;
    }
    case 'screen':
      return `${card.id} ${card.name}${badge(card.status)} [${card.elements.map((e) => `${e.name}${badge(e.status)}`).join(', ')}]`;
    case 'rule':
      return `${card.id} "${cut(card.text, 120)}"${card.condition ? ` (${cut(card.condition, 80)})` : ''}${card.affects.length ? ` → ${card.affects.join(', ')}` : ''}${badge(card.status)}`;
    case 'function':
      return `${card.id} ${card.name}() ${card.file}${card.line ? `:${card.line}` : ''}${badge(card.status)}`;
    case 'state':
      return `${card.id} ${card.name} {${card.keys.map((k) => `${k.name}${k.type ? `:${k.type}` : ''}${badge(k.status)}`).join(', ')}}${badge(card.status)}`;
    case 'decision':
      return `${card.id} ${cut(card.text, 100)}: ${cut(card.reason, 120)}${badge(card.status)}`;
  }
}

const SECTIONS: Array<[Card['type'], string]> = [
  ['contract', 'Contracts'],
  ['state', 'State'],
  ['rule', 'Rules'],
  ['function', 'Functions'],
  ['screen', 'Screens'],
  ['decision', 'Decisions'],
];

/**
 * Compact text view of a board for agents (`get_board` format "summary"). Ids are included so the
 * agent can refer to cards in later calls. Target: under 2,000 tokens for a 40-card board.
 */
export function boardSummary(board: Board): string {
  const refs = board.refs
    ? [
        board.refs.branch && `branch ${board.refs.branch}`,
        board.refs.jira && `jira ${board.refs.jira}`,
        board.refs.pr && `pr ${board.refs.pr}`,
      ]
        .filter(Boolean)
        .join(' · ')
    : '';
  const out = [
    `Board ${board.id}: ${board.title}${refs ? `  (${refs})` : ''}${board.archived ? '  [ARCHIVED]' : ''}`,
  ];
  if (!board.cards.length && !board.notes.length) {
    out.push(
      'Empty board. Add cards with upsert_contract, upsert_screen, upsert_rule, upsert_function, upsert_state.',
    );
    return out.join('\n');
  }
  for (const [type, title] of SECTIONS) {
    const cards = board.cards.filter((c) => c.type === type);
    if (!cards.length) continue;
    if (cards.length === 1) out.push(`${title}: ${line(cards[0]!)}`);
    else out.push(`${title}:`, ...cards.map((c) => `  ${line(c)}`));
  }
  const links = board.links.filter((l) => l.type !== 'decides');
  if (links.length)
    out.push(`Links: ${links.map((l) => `${l.from}→${l.to} ${l.type}${badge(l.status)}`).join(' · ')}`);
  const open = board.notes.filter((n) => !n.resolved && n.status !== 'removed');
  const forAi = open.filter((n) => n.assignee === 'ai');
  const forHuman = open.filter((n) => n.assignee === 'human');
  const note = (n: (typeof open)[number]) => `${n.id}${n.on ? ` on ${n.on}` : ''}: "${cut(n.text, 140)}"`;
  if (forAi.length) out.push(`Open notes for AI (${forAi.length}):`, ...forAi.map((n) => `  ${note(n)}`));
  if (forHuman.length)
    out.push(`Open questions for the human (${forHuman.length}):`, ...forHuman.map((n) => `  ${note(n)}`));
  return out.join('\n');
}

export { cardLabel };
