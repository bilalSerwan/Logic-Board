import {
  Board,
  BoardOp,
  SCHEMA_VERSION,
  applyOp,
  validateBoard,
  type Author,
  type BoardOpInput,
  type OpResult,
} from '../src/index.js';

export const NOW = new Date('2026-12-06T19:00:00.000Z');

export function emptyBoard(title = 'Visa Card Auto Renew'): Board {
  return Board.parse({ schemaVersion: SCHEMA_VERSION, id: 'visa', title, updatedAt: NOW.toISOString() });
}

/** Apply ops in place (like the store, minus the transaction) and check the board stays valid. */
export function run(board: Board, ops: BoardOpInput | BoardOpInput[], author: Author = 'ai'): OpResult[] {
  const list = Array.isArray(ops) ? ops : [ops];
  const results = list.map((op) => applyOp(board, BoardOp.parse(op), { author, now: NOW }));
  Board.parse(board);
  const problems = validateBoard(board);
  if (problems.length) throw new Error(problems.join('\n'));
  return results;
}

/** The acceptance example: GET /home, Home screen and the subtitle rule. */
export function visaBoard(author: Author = 'ai'): Board {
  const b = emptyBoard();
  run(
    b,
    [
      {
        op: 'upsertContract',
        method: 'GET',
        endpoint: '/home',
        fields: ['homeTitle: string', 'homeSubtitle: string?'],
      },
      { op: 'upsertScreen', name: 'Home', elements: ['titleLabel', 'subtitleLabel', 'renewToggle'] },
      {
        op: 'upsertRule',
        text: 'Show subtitle only when auto-renew is ON',
        condition: 'card.autoRenew === true',
        affects: ['Home.subtitleLabel'],
      },
      { op: 'link', from: 'GET /home.homeTitle', to: 'Home.titleLabel', type: 'displays' },
      { op: 'link', from: 'c1.homeSubtitle', to: 's1.subtitleLabel', type: 'displays' },
    ],
    author,
  );
  return b;
}
