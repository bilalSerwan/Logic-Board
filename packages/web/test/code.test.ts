import type { Card } from '@logicboard/core/browser';
import { expect, test } from 'vitest';
import { codeView } from '../src/inspector/code';

const card = {
  id: 'f1',
  type: 'function',
  name: 'useHomeHeader',
  file: 'src/home.ts',
  symbol: 'useHomeHeader',
  line: 4,
} as Extract<Card, { type: 'function' }>;

test('code view: ok, line drift and moved offer a fix; missing explains', () => {
  expect(codeView(card, undefined)).toBeUndefined();
  expect(codeView(card, { state: 'ok', line: 4 })).toMatchObject({ tone: 'ok' });
  expect(codeView(card, { state: 'line', line: 9 })?.fix?.op).toEqual({
    op: 'updateCard',
    cardId: 'f1',
    patch: { line: 9 },
  });
  expect(codeView(card, { state: 'moved', file: 'src/b.ts', line: 2 })?.fix?.op).toEqual({
    op: 'updateCard',
    cardId: 'f1',
    patch: { file: 'src/b.ts', line: 2 },
  });
  const missing = codeView(card, { state: 'missing' });
  expect(missing).toMatchObject({ tone: 'error' });
  expect(missing?.fix).toBeUndefined();
  expect(missing?.text).toMatch(/sync_from_code/);
});
