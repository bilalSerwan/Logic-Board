/**
 * Phase 4: code awareness. A function is renamed in the code → its card shows a warning live →
 * sync_from_code proposes the rename → the agent applies it with update_card → the warning goes.
 */
import { readFile, writeFile } from 'node:fs/promises';
import { join } from 'node:path';
import { expect, test, type Page } from '@playwright/test';
import { mcpClient, startServer, type TestServer } from './server';

let srv: TestServer;
const pageErrors: string[] = [];

test.beforeEach(async () => {
  srv = await startServer();
  pageErrors.length = 0;
});
test.afterEach(async () => {
  await srv.stop();
});

const BOARD = 'visa-auto-renew';
const FILE = 'src/features/home/useHomeHeader.ts';

const element = (page: Page, id: string) =>
  page.evaluate((elId) => {
    const w = window as unknown as {
      __logicboard: { excalidraw: { getSceneElements(): Array<Record<string, unknown>> } };
    };
    const el = w.__logicboard.excalidraw.getSceneElements().find((e) => e.id === elId);
    return el ? { text: el.text as string | undefined, strokeStyle: el.strokeStyle as string } : undefined;
  }, id);

test('a renamed function is flagged live, sync_from_code proposes the fix, update_card clears it', async ({
  page,
}) => {
  page.on('pageerror', (err) => pageErrors.push(err.message));
  await page.goto(`${srv.url}/#/b/${BOARD}`);
  await page.waitForFunction(() => (window as unknown as { __logicboard?: unknown }).__logicboard);

  // The card shows where the code really is.
  await expect.poll(async () => (await element(page, 'lb:f1:path'))?.text).toMatch(/useHomeHeader\.ts:5$/);

  // Rename the hook in the code.
  const abs = join(srv.workdir, FILE);
  await writeFile(abs, (await readFile(abs, 'utf8')).replace('useHomeHeader(', 'useHomeBanner('));
  await expect
    .poll(async () => (await element(page, 'lb:f1:path'))?.text, { timeout: 5000 })
    .toBe('⚠ not in useHomeHeader.ts');
  expect((await element(page, 'lb:f1:frame'))?.strokeStyle).toBe('dashed');

  // The agent asks what changed and applies the proposal.
  const mcp = await mcpClient(srv.url, 'claude-code');
  const board = await mcp.call('get_board', { boardId: BOARD });
  expect(board.content[0]!.text).toMatch(/Code check[\s\S]*useHomeHeader is no longer declared/);
  const sync = await mcp.call('sync_from_code', { boardId: BOARD, files: [FILE] });
  expect(sync.content[0]!.text).toMatch(/useHomeBanner \(line 5\) looks like its new name/);
  await mcp.call('update_card', {
    boardId: BOARD,
    cardId: 'f1',
    patch: { name: 'useHomeBanner', symbol: 'useHomeBanner' },
  });
  await expect.poll(async () => (await element(page, 'lb:f1:path'))?.text).toMatch(/useHomeHeader\.ts:5$/);
  expect((await element(page, 'lb:f1:title'))?.text).toBe('useHomeBanner()');
  expect(pageErrors).toEqual([]);
});
