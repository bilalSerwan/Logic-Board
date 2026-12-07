import { cardLabel } from '../refs.js';
import type { Board, Card, Status } from '../schema.js';

const st = (s?: Status) => (s && s !== 'unchanged' ? ` \`${s.toUpperCase()}\`` : '');
const esc = (t: string) => t.replace(/\|/g, '\\|').replace(/\n/g, ' ');

/** The board as a Markdown spec, for PRs, docs or pasting into any AI tool. */
export function boardToMarkdown(board: Board): string {
  const out: string[] = [`# ${board.title}`, ''];
  const refs = board.refs;
  if (refs && (refs.branch || refs.jira || refs.pr)) {
    out.push(
      [
        refs.branch && `Branch: \`${refs.branch}\``,
        refs.jira && `Jira: ${refs.jira}`,
        refs.pr && `PR: ${refs.pr}`,
      ]
        .filter(Boolean)
        .join(' · '),
      '',
    );
  }
  const of = <T extends Card['type']>(type: T) =>
    board.cards.filter((c): c is Extract<Card, { type: T }> => c.type === type);

  const contracts = of('contract');
  if (contracts.length) {
    out.push('## Backend contracts', '');
    for (const c of contracts) {
      out.push(`### \`${c.method} ${c.endpoint}\`${st(c.status)}`, '');
      if (c.description) out.push(c.description, '');
      if (c.fields.length) {
        out.push('| Field | Type | Nullable | Notes |', '| --- | --- | --- | --- |');
        for (const f of c.fields)
          out.push(
            `| \`${esc(f.name)}\`${st(f.status)} | \`${esc(f.type)}\`${f.was !== undefined ? ` (was \`${esc(f.was)}\`)` : ''} | ${f.nullable ? 'yes' : 'no'} | ${esc(f.description ?? '')} |`,
          );
        out.push('');
      }
    }
  }
  const screens = of('screen');
  if (screens.length) {
    out.push('## Screens', '');
    for (const s of screens) {
      out.push(`### ${s.name}${st(s.status)}`, '');
      for (const e of s.elements)
        out.push(`- \`${e.name}\`${st(e.status)}${e.description ? `: ${e.description}` : ''}`);
      out.push('');
    }
  }
  const rules = of('rule');
  if (rules.length) {
    out.push('## Logic rules', '');
    for (const r of rules) {
      out.push(
        `- **${r.text}**${st(r.status)}${r.condition ? `: \`${r.condition}\`` : ''}${r.affects.length ? ` → ${r.affects.map((a) => `\`${a}\``).join(', ')}` : ''}`,
      );
    }
    out.push('');
  }
  const fns = of('function');
  if (fns.length) {
    out.push('## Functions', '');
    for (const f of fns)
      out.push(
        `- \`${f.name}()\`${st(f.status)} in \`${f.file}${f.line ? `:${f.line}` : ''}\`${f.description ? `: ${f.description}` : ''}`,
      );
    out.push('');
  }
  const states = of('state');
  if (states.length) {
    out.push('## State', '');
    for (const s of states)
      out.push(
        `- **${s.name}**${st(s.status)}: ${s.keys.map((k) => `\`${k.name}${k.type ? `: ${k.type}` : ''}\``).join(', ')}`,
      );
    out.push('');
  }
  const decisions = of('decision');
  if (decisions.length) {
    out.push('## Decisions', '');
    for (const d of decisions)
      out.push(`- **${d.text}**${st(d.status)}: ${d.reason} _(${d.date}${d.by ? `, ${d.by}` : ''})_`);
    out.push('');
  }
  const label = (ref: string) => {
    const [id, ...rest] = ref.split('.');
    const card = board.cards.find((c) => c.id === id);
    return card ? `${cardLabel(card)}${rest.length ? `.${rest.join('.')}` : ''}` : ref;
  };
  if (board.links.length) {
    out.push('## Links', '', '| From | Link | To |', '| --- | --- | --- |');
    for (const l of board.links)
      out.push(`| ${esc(label(l.from))} | ${l.type}${st(l.status)} | ${esc(label(l.to))} |`);
    out.push('');
  }
  const notes = board.notes.filter((n) => n.status !== 'removed');
  if (notes.length) {
    out.push('## Notes', '');
    for (const n of notes) {
      out.push(
        `- [${n.resolved ? 'x' : ' '}] ${n.text} _(for ${n.assignee === 'ai' ? 'AI' : 'human'}${n.on ? `, on ${label(n.on)}` : ''})_${n.answer ? `\n  - Answer: ${n.answer}` : ''}`,
      );
    }
    out.push('');
  }
  return `${out.join('\n').trimEnd()}\n`;
}
