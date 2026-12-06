import { describe, expect, test } from 'vitest';
import { boardSummary, boardToMarkdown, type BoardOpInput } from '../src/index.js';
import { emptyBoard, run, visaBoard } from './fixtures.js';

function bigBoard() {
  const b = emptyBoard('Big feature');
  b.refs = { branch: 'feature/big', jira: 'FL-1' };
  const ops: BoardOpInput[] = [];
  for (let i = 1; i <= 10; i++) {
    ops.push({
      op: 'upsertContract',
      method: 'GET',
      endpoint: `/resource${i}/:id`,
      fields: ['id: string', 'title: string', 'subtitle: string?', 'amount: number', 'updatedAt: Date'],
    });
    ops.push({
      op: 'upsertScreen',
      name: `Screen${i}`,
      elements: ['titleLabel', 'subtitleLabel', 'amountText', 'primaryButton'],
    });
  }
  for (let i = 1; i <= 8; i++)
    ops.push({
      op: 'upsertRule',
      text: `Show subtitle on screen ${i} only when the amount is above the limit`,
      condition: `amount > limit${i}`,
      affects: [`Screen${i}.subtitleLabel`],
    });
  for (let i = 1; i <= 6; i++)
    ops.push({
      op: 'upsertFunction',
      name: `useResource${i}`,
      file: `src/features/resource/useResource${i}.ts`,
      line: 10,
    });
  for (let i = 1; i <= 3; i++)
    ops.push({
      op: 'upsertState',
      name: `store${i}`,
      keys: ['loading: boolean', 'error: string?', 'items: Item[]'],
    });
  for (let i = 1; i <= 3; i++)
    ops.push({
      op: 'addDecision',
      text: `Decision ${i}`,
      reason: 'Keeps the screen fast and simple to test',
    });
  for (let i = 1; i <= 10; i++)
    ops.push({ op: 'link', from: `c${i}.title`, to: `s${i}.titleLabel`, type: 'displays' });
  for (let i = 1; i <= 5; i++)
    ops.push({ op: 'addNote', text: `What happens on screen ${i} when the network is down?`, on: `s${i}` });
  run(b, ops);
  return b;
}

describe('board summary', () => {
  test('visa board', () => {
    const b = visaBoard();
    run(b, { op: 'addNote', text: 'Hide when expired?', on: 'Home.subtitleLabel' });
    expect(boardSummary(b)).toMatchInlineSnapshot(`
      "Board visa: Visa Card Auto Renew
      Contracts: c1 GET /home [NEW] → homeTitle:string [NEW], homeSubtitle:string? [NEW]
      Rules: r1 "Show subtitle only when auto-renew is ON" (card.autoRenew === true) → s1.subtitleLabel [NEW]
      Screens: s1 Home [NEW] [titleLabel [NEW], subtitleLabel [NEW], renewToggle [NEW]]
      Links: c1.homeTitle→s1.titleLabel displays [NEW] · c1.homeSubtitle→s1.subtitleLabel displays [NEW]
      Open questions for the human (1):
        n1 on s1.subtitleLabel: "Hide when expired?""
    `);
  });

  test('empty board says how to start', () => {
    expect(boardSummary(emptyBoard())).toMatch(/Empty board. Add cards with upsert_contract/);
  });

  test('a 40-card board stays under 2,000 tokens (chars ÷ 4)', () => {
    const b = bigBoard();
    expect(b.cards).toHaveLength(40);
    const text = boardSummary(b);
    expect(text.length / 4).toBeLessThan(2000);
    expect(text).toContain('c3 GET /resource3/:id [NEW]');
  });
});

describe('markdown export', () => {
  test('visa board', () => {
    const b = visaBoard();
    b.refs = { jira: 'FL-1234', branch: 'feature/visa-auto-renew' };
    run(b, [
      { op: 'addDecision', text: 'Hide subtitle | not remove it', reason: 'Keeps layout stable' },
      { op: 'addNote', text: 'Hide when expired?', on: 's1' },
    ]);
    expect(boardToMarkdown(b)).toMatchInlineSnapshot(`
      "# Visa Card Auto Renew

      Branch: \`feature/visa-auto-renew\` · Jira: FL-1234

      ## Backend contracts

      ### \`GET /home\` \`NEW\`

      | Field | Type | Nullable | Notes |
      | --- | --- | --- | --- |
      | \`homeTitle\` \`NEW\` | \`string\` | no |  |
      | \`homeSubtitle\` \`NEW\` | \`string\` | yes |  |

      ## Screens

      ### Home \`NEW\`

      - \`titleLabel\` \`NEW\`
      - \`subtitleLabel\` \`NEW\`
      - \`renewToggle\` \`NEW\`

      ## Logic rules

      - **Show subtitle only when auto-renew is ON** \`NEW\`: \`card.autoRenew === true\` → \`s1.subtitleLabel\`

      ## Decisions

      - **Hide subtitle | not remove it** \`NEW\`: Keeps layout stable _(2026-12-06, ai)_

      ## Links

      | From | Link | To |
      | --- | --- | --- |
      | Show subtitle only when auto-renew is ON | decides \`NEW\` | Home.subtitleLabel |
      | GET /home.homeTitle | displays \`NEW\` | Home.titleLabel |
      | GET /home.homeSubtitle | displays \`NEW\` | Home.subtitleLabel |

      ## Notes

      - [ ] Hide when expired? _(for human, on Home)_
      "
    `);
  });
});
