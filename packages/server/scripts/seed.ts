// Regenerates the seeded boards: examples/demo-repo (Visa demo) and this repo's own "LogicBoard (self)".
// Run with `pnpm seed`. Output is deterministic, so re-running only changes files when the sketches change.
import { rm } from 'node:fs/promises';
import { join } from 'node:path';
import { BoardStore, boardPaths, slugify, type BoardRefs, type FreeElement } from '@logicboard/core';
import { selfBoardSketch, visaDemoSketch } from '../src/sketch.js';

const now = () => new Date('2026-12-06T12:00:00.000Z');
const repo = join(import.meta.dirname, '..', '..', '..');

/** `slugTitle` fixes the folder name; `title` is what people see. */
async function seed(
  root: string,
  slugTitle: string,
  title: string,
  refs: BoardRefs | undefined,
  elements: FreeElement[],
) {
  await rm(boardPaths(root, slugify(slugTitle)).dir, { recursive: true, force: true });
  const store = await BoardStore.open(root, { init: true, now });
  const board = await store.create({ title: slugTitle, ...(refs ? { refs } : {}) });
  store.updateMeta(board.id, { title });
  store.setFree(board.id, { elements });
  await store.close();
  console.log(`seeded ${boardPaths(root, board.id).dir}`);
}

await seed(
  join(repo, 'examples', 'demo-repo'),
  'Visa Auto Renew',
  'Visa Card Auto Renew',
  { jira: 'FL-1234', branch: 'feature/visa-auto-renew' },
  visaDemoSketch(),
);
await seed(repo, 'LogicBoard self', 'LogicBoard (self)', undefined, selfBoardSketch());
