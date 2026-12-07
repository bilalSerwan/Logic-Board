import { describe, expect, test } from 'vitest';
import { boardToPrompt } from '../src/index.js';
import { run, visaBoard } from './fixtures.js';

describe('boardToPrompt', () => {
  test('plain text for any AI chat: sections, links as sentences, open questions', () => {
    const b = visaBoard();
    run(b, [
      { op: 'upsertFunction', name: 'useHomeHeader', file: 'src/home/useHomeHeader.ts', line: 12 },
      { op: 'upsertState', name: 'cardStore', keys: ['autoRenew: boolean'] },
      { op: 'addDecision', text: 'Hide the subtitle', reason: 'it keeps the layout stable' },
      { op: 'addNote', text: 'Hide when expired?', on: 's1' },
    ]);
    expect(boardToPrompt(b)).toMatchInlineSnapshot(`
      "<feature-board title="Visa Card Auto Renew">
      Feature: Visa Card Auto Renew

      API contracts:
      - GET /home
          homeTitle: string
          homeSubtitle: string (nullable)

      Screens:
      - Home
          titleLabel
          subtitleLabel
          renewToggle

      Business rules:
      - Show subtitle only when auto-renew is ON (when card.autoRenew === true); affects Home.subtitleLabel

      Code:
      - useHomeHeader() in src/home/useHomeHeader.ts:12

      State:
      - cardStore: autoRenew: boolean

      Decisions:
      - Hide the subtitle, because it keeps the layout stable

      How it connects:
      - Show subtitle only when auto-renew is ON decides Home.subtitleLabel
      - GET /home.homeTitle is shown by Home.titleLabel
      - GET /home.homeSubtitle is shown by Home.subtitleLabel

      Open questions:
      - Hide when expired? (about Home) [for the team]

      Keep these contracts, names and rules consistent when you change this feature. Ask about the open questions instead of guessing.
      </feature-board>
      "
    `);
  });

  test('leaves out removed items and answered notes', () => {
    const b = visaBoard('human');
    run(b, [{ op: 'addNote', text: 'Old question', assignee: 'ai' }], 'human');
    run(b, [{ op: 'answerNote', noteId: 'n1', answer: 'done' }], 'human');
    run(b, [{ op: 'removeCard', cardId: 'r1' }]);
    const text = boardToPrompt(b);
    expect(text).not.toMatch(/Old question|Business rules/);
    expect(text).toMatch(/^<feature-board title="Visa Card Auto Renew">/);
  });
});
