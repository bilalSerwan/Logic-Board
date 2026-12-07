/**
 * Phase 3: review mode and export. The agent changes a reviewed board; the person turns on review
 * mode, sees what changed (dimmed rest, was → now), steps to the card and accepts. Exports come
 * from the open tab (PNG over MCP) or the server (Markdown).
 */
import { readFile } from 'node:fs/promises';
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

const BOARD = 'visa-subtitle';

async function seed() {
  const mcp = await mcpClient(srv.url, 'claude-code');
  await mcp.call('create_board', { title: 'Visa subtitle' });
  await mcp.call('upsert_contract', {
    boardId: BOARD,
    method: 'GET',
    endpoint: '/home',
    fields: ['homeTitle: string'],
  });
  await mcp.call('upsert_screen', { boardId: BOARD, name: 'Home', elements: ['titleLabel'] });
  await mcp.call('link', { boardId: BOARD, from: 'c1.homeTitle', to: 's1.titleLabel', type: 'displays' });
  return mcp;
}

async function open(page: Page) {
  page.on('pageerror', (err) => pageErrors.push(err.message));
  await page.goto(`${srv.url}/#/b/${BOARD}`);
  await expect(page.locator('.canvas-root')).toHaveAttribute('data-card-count', /[1-9]/);
  await page.waitForFunction(() => (window as unknown as { __logicboard?: unknown }).__logicboard);
}

/** A scene element's props, read from the live Excalidraw scene. */
const element = (page: Page, id: string) =>
  page.evaluate((elId) => {
    const w = window as unknown as {
      __logicboard: { excalidraw: { getSceneElements(): Array<Record<string, unknown>> } };
    };
    const el = w.__logicboard.excalidraw.getSceneElements().find((e) => e.id === elId);
    return el ? { opacity: el.opacity as number, text: el.text as string | undefined } : undefined;
  }, id);

const statuses = async () => JSON.stringify(await srv.readJson(srv.boardFile(BOARD, 'board.json')));

test('review mode: dim what did not change, step to the change, accept', async ({ page }) => {
  const mcp = await seed();
  await open(page);

  // Everything is new: review, accept all → a clean, reviewed board.
  const reviewBtn = page.getByRole('button', { name: /Review mode/ });
  await expect(reviewBtn).toContainText(/\d/);
  await reviewBtn.click();
  const bar = page.getByRole('region', { name: 'Change set' });
  await expect(bar).toContainText('+2 new');
  await bar.getByRole('button', { name: 'Accept all' }).click();
  await expect(bar).toContainText('Everything is reviewed');
  await expect.poll(statuses).not.toMatch(/"status"/);

  // The agent changes one field.
  await mcp.call('upsert_contract', {
    boardId: BOARD,
    method: 'GET',
    endpoint: '/home',
    fields: ['homeTitle: number'],
  });
  await expect(bar).toContainText('1 changed');
  await expect.poll(async () => (await element(page, 'lb:s1:frame'))?.opacity).toBe(25);
  expect((await element(page, 'lb:c1:frame'))?.opacity).toBe(100);
  expect((await element(page, 'lb:c1:row:homeTitle:text'))?.text).toMatch(/→ number$/);

  // › selects the changed card; the inspector shows the diff; Accept clears it.
  await bar.getByRole('button', { name: 'Next change' }).click();
  await expect(page.getByLabel('Inspector')).toHaveAttribute('data-selection', 'c1');
  const changes = page.locator('.insp-changes');
  await expect(changes).toContainText('homeTitle');
  await expect(changes.locator('s')).toHaveText('string');
  await page
    .locator('.insp-section', { hasText: 'What changed' })
    .getByRole('button', { name: 'Accept' })
    .click();
  await expect.poll(statuses).not.toMatch(/"status"|"was"/);
  await expect(bar).toContainText('Everything is reviewed');
  await expect.poll(async () => (await element(page, 'lb:s1:frame'))?.opacity).toBe(25);

  // R leaves review mode; nothing is dimmed.
  await page.locator('.canvas-root').click({ position: { x: 20, y: 300 } });
  await page.keyboard.press('r');
  await expect(bar).toBeHidden();
  await expect.poll(async () => (await element(page, 'lb:s1:frame'))?.opacity).toBe(100);
  expect(pageErrors).toEqual([]);
});

test('Phase 6: Reject puts a card back as it was before the AI changed it', async ({ page }) => {
  const mcp = await seed();
  await open(page);
  const reviewBtn = page.getByRole('button', { name: /Review mode/ });
  await reviewBtn.click();
  const bar = page.getByRole('region', { name: 'Change set' });
  await bar.getByRole('button', { name: 'Accept all' }).click();
  await expect(bar).toContainText('Everything is reviewed');

  // The agent changes a field type and adds a field and a rule.
  await mcp.call('upsert_contract', {
    boardId: BOARD,
    method: 'GET',
    endpoint: '/home',
    fields: ['homeTitle: number', 'promo: string?'],
  });
  await mcp.call('upsert_rule', { boardId: BOARD, text: 'Show promo on weekends' });
  await expect(bar).toContainText('1 new');

  // Reject on the contract: its old field type is back and the new field is gone.
  await bar.getByRole('button', { name: 'Next change' }).click();
  await expect(page.getByLabel('Inspector')).toHaveAttribute('data-selection', 'c1');
  await page
    .locator('.insp-section', { hasText: 'What changed' })
    .getByRole('button', { name: 'Reject' })
    .click();
  const contract = async () =>
    JSON.stringify(
      (
        (await srv.readJson(srv.boardFile(BOARD, 'board.json'))) as { cards: Array<{ id: string }> }
      ).cards.find((c) => c.id === 'c1'),
    );
  await expect.poll(contract).not.toMatch(/promo|"status"|"was"/);
  expect(await contract()).toMatch(/"name":"homeTitle","type":"string","nullable":false/);

  // Reject all removes the new rule.
  page.once('dialog', (d) => void d.accept());
  await bar.getByRole('button', { name: 'Reject all' }).click();
  await expect(bar).toContainText('Everything is reviewed');
  await expect.poll(statuses).not.toMatch(/"status"/);
  expect(await statuses()).not.toMatch(/weekends/);
  expect(pageErrors).toEqual([]);
});

test('export: PNG over MCP from the open tab; Markdown and SVG from the menu', async ({ page }) => {
  const mcp = await seed();

  // No tab yet: a clear error, not a hang.
  await expect(mcp.call('export_board', { boardId: BOARD, format: 'png' })).rejects.toThrow(/tab/);

  await open(page);
  const r = await mcp.call('export_board', { boardId: BOARD, format: 'png' });
  const path = /Wrote (\S+)/.exec(r.content[0]!.text)![1]!;
  const png = await readFile(path);
  expect(png.subarray(1, 4).toString()).toBe('PNG');
  expect(png.length).toBeGreaterThan(5000);

  const svg = await mcp.call('export_board', { boardId: BOARD, format: 'svg' });
  expect(await readFile(/Wrote (\S+)/.exec(svg.content[0]!.text)![1]!, 'utf8')).toMatch(/^<svg[\s\S]*GET/);

  // The Export menu downloads Markdown from the server and an .excalidraw file from the tab.
  await page.getByRole('button', { name: 'Export ▾' }).click();
  const [md] = await Promise.all([
    page.waitForEvent('download'),
    page.getByRole('menuitem', { name: /Markdown/ }).click(),
  ]);
  expect(md.suggestedFilename()).toBe(`${BOARD}.md`);
  expect(await readFile((await md.path())!, 'utf8')).toContain('GET /home');

  await page.getByRole('button', { name: 'Export ▾' }).click();
  const [ex] = await Promise.all([
    page.waitForEvent('download'),
    page.getByRole('menuitem', { name: /\.excalidraw/ }).click(),
  ]);
  const scene = JSON.parse(await readFile((await ex.path())!, 'utf8')) as {
    type: string;
    elements: unknown[];
  };
  expect(scene.type).toBe('excalidraw');
  expect(scene.elements.length).toBeGreaterThan(10);
  expect(pageErrors).toEqual([]);
});
