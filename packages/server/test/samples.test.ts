import { mkdtemp, rm } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { BoardStore, boardSummary, validateBoard } from '@logicboard/core';
import { afterEach, beforeEach, expect, test } from 'vitest';
import { applySample, selfBoard, visaDemo } from '../src/samples.js';

let root: string;
let store: BoardStore;
beforeEach(async () => {
  root = await mkdtemp(join(tmpdir(), 'lb-samples-'));
  store = await BoardStore.open(root, { init: true, now: () => new Date('2026-12-06T12:00:00.000Z') });
});
afterEach(async () => {
  await store.close();
  await rm(root, { recursive: true, force: true });
});

test('the Visa demo opens in review state: base accepted, AI change badged', async () => {
  const { id } = await store.create({ title: 'Visa' });
  await applySample(store, id, visaDemo);
  const { board, layout } = store.get(id);
  expect(validateBoard(board)).toEqual([]);
  const status = Object.fromEntries(board.cards.map((c) => [c.id, c.status ?? 'unchanged']));
  expect(status).toMatchObject({ c1: 'changed', c2: 'unchanged', s1: 'changed', r1: 'new', d1: 'new' });
  expect(board.notes).toEqual([expect.objectContaining({ on: 'r1', assignee: 'human', status: 'new' })]);
  expect(Object.keys(layout.positions)).toHaveLength(board.cards.length + board.notes.length);
  expect(boardSummary(board)).toMatch(/homeSubtitle:string\? \[NEW\]/);
});

test('the self board applies cleanly with every link resolved', async () => {
  const { id } = await store.create({ title: 'LogicBoard self' });
  await applySample(store, id, selfBoard);
  const { board } = store.get(id);
  expect(validateBoard(board)).toEqual([]);
  expect(board.links.length).toBeGreaterThanOrEqual(12);
  // The Phase 7 cards arrive as an AI change set, ready for review mode; earlier phases are reviewed.
  expect(board.cards.find((c) => c.type === 'function' && c.name === 'registerAccounts')?.status).toBe('new');
  expect(board.cards.find((c) => c.type === 'function' && c.name === 'rejectPlan')?.status).toBeUndefined();
  expect(board.cards.find((c) => c.type === 'function' && c.name === 'CodeIndex')?.status).toBeUndefined();
  expect(board.cards.find((c) => c.type === 'function' && c.name === 'ReviewBar')?.status).toBeUndefined();
  expect(board.cards.find((c) => c.type === 'function' && c.name === 'Hub')?.status).toBeUndefined();
  expect(board.notes[0]).toMatchObject({ resolved: true });
});
