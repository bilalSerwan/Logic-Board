import { mkdir, mkdtemp, rm, writeFile } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { afterEach, beforeEach, expect, test } from 'vitest';
import {
  checkBoardCode,
  checkSymbol,
  describeCodeStatus,
  insideRoot,
  referencedFiles,
} from '../src/index.js';
import { emptyBoard, run } from './fixtures.js';

let root: string;
beforeEach(async () => {
  root = await mkdtemp(join(tmpdir(), 'lb-code-'));
  await mkdir(join(root, 'src', 'home'), { recursive: true });
  await writeFile(
    join(root, 'src', 'home', 'useHomeHeader.ts'),
    'import x from "y";\n\nexport function useHomeHeader() {\n  return 1;\n}\n',
  );
  await writeFile(join(root, 'src', 'home', 'renew.ts'), 'export const toggleAutoRenew = async () => {};\n');
  await writeFile(join(root, 'src', 'other.ts'), 'export function farAway() {}\n');
});
afterEach(async () => {
  await rm(root, { recursive: true, force: true });
});

test('ok, line drift, moved to a sibling, missing, missing file', async () => {
  const f = 'src/home/useHomeHeader.ts';
  expect(await checkSymbol(root, { file: f, symbol: 'useHomeHeader' })).toEqual({ state: 'ok', line: 3 });
  expect(await checkSymbol(root, { file: f, symbol: 'useHomeHeader', line: 3 })).toEqual({
    state: 'ok',
    line: 3,
  });
  expect(await checkSymbol(root, { file: f, symbol: 'useHomeHeader', line: 9 })).toEqual({
    state: 'line',
    line: 3,
  });
  expect(await checkSymbol(root, { file: f, symbol: 'toggleAutoRenew' })).toEqual({
    state: 'moved',
    file: 'src/home/renew.ts',
    line: 1,
  });
  expect(await checkSymbol(root, { file: f, symbol: 'farAway' })).toEqual({ state: 'missing' });
  expect(await checkSymbol(root, { file: f, symbol: 'farAway' }, ['src/other.ts'])).toMatchObject({
    state: 'moved',
    file: 'src/other.ts',
  });
  expect(await checkSymbol(root, { file: 'src/gone.ts', symbol: 'x' })).toEqual({ state: 'missing-file' });
});

test('paths outside the repo are never read', async () => {
  expect(insideRoot(root, '../etc/passwd')).toBeUndefined();
  expect(insideRoot(root, '/etc/passwd')).toBeUndefined();
  expect(await checkSymbol(root, { file: '../../etc/passwd', symbol: 'root' })).toEqual({
    state: 'missing-file',
  });
});

test('a whole board, described for agents', async () => {
  const b = emptyBoard();
  run(
    b,
    [
      { op: 'upsertFunction', name: 'useHomeHeader', file: 'src/home/useHomeHeader.ts' },
      { op: 'upsertFunction', name: 'loadCards', file: 'src/home/useHomeHeader.ts' },
      { op: 'upsertRule', text: 'A rule' },
    ],
    'human',
  );
  expect(referencedFiles(b)).toEqual(['src/home/useHomeHeader.ts']);
  const status = await checkBoardCode(root, b);
  expect(status).toEqual({ f1: { state: 'ok', line: 3 }, f2: { state: 'missing' } });
  expect(describeCodeStatus(b, status)).toEqual([
    'loadCards (f2): loadCards is no longer declared in src/home/useHomeHeader.ts (renamed or deleted?).',
  ]);
});
