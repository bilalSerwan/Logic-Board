/**
 * Phase 2: typed cards. An agent writes over MCP and the board appears; the person edits in the
 * inspector, drags to pin and adds notes, and every change lands in board.json / layout.json.
 */
import { expect, test, type Page } from '@playwright/test';
import { mcpClient, startServer, type TestServer } from './server';

let srv: TestServer;
const pageErrors: string[] = [];

test.beforeEach(async () => {
  srv = await startServer();
});
test.afterEach(async () => {
  await srv.stop();
});

const BOARD = 'visa-subtitle';

async function seed() {
  const mcp = await mcpClient(srv.url);
  await mcp.call('create_board', { title: 'Visa subtitle' });
  await mcp.call('upsert_contract', {
    boardId: BOARD,
    method: 'GET',
    endpoint: '/home',
    fields: ['homeTitle: string', 'homeSubtitle: string?'],
  });
  await mcp.call('upsert_screen', {
    boardId: BOARD,
    name: 'Home',
    elements: ['titleLabel', 'subtitleLabel'],
  });
  await mcp.call('link', { boardId: BOARD, from: 'c1.homeTitle', to: 's1.titleLabel', type: 'displays' });
  return mcp;
}

async function open(page: Page) {
  page.on('pageerror', (err) => pageErrors.push(err.message));
  await page.goto(`${srv.url}/#/b/${BOARD}`);
  await expect(page.locator('.topbar .board-title')).toHaveText('Visa subtitle');
  await expect(page.locator('.canvas-root')).toHaveAttribute('data-card-count', /[1-9]/);
  await page.waitForFunction(() => (window as unknown as { __logicboard?: unknown }).__logicboard);
}

/** Where an element is on screen, from the scene and Excalidraw's viewport. */
async function onScreen(page: Page, elementId: string) {
  return page.evaluate((id) => {
    const { excalidraw } = (window as unknown as { __logicboard: { excalidraw: any } }).__logicboard; // eslint-disable-line @typescript-eslint/no-explicit-any -- test-only window handle
    const el = excalidraw.getSceneElements().find((e: { id: string }) => e.id === id);
    if (!el) return undefined;
    const s = excalidraw.getAppState();
    const z = s.zoom.value;
    return {
      x: (el.x + s.scrollX) * z + s.offsetLeft,
      y: (el.y + s.scrollY) * z + s.offsetTop,
      w: el.width * z,
      h: el.height * z,
    };
  }, elementId);
}

test('an MCP write appears on the open canvas in under 300 ms', async ({ page }) => {
  const mcp = await seed();
  await open(page);
  await expect(page.locator('.canvas-root')).toHaveAttribute('data-card-count', '2');
  const t0 = Date.now();
  await mcp.call('upsert_state', { boardId: BOARD, name: 'cardStore', keys: ['autoRenew: boolean'] });
  await expect(page.locator('.canvas-root')).toHaveAttribute('data-card-count', '3', { timeout: 2000 });
  expect(Date.now() - t0).toBeLessThan(300);
  expect(pageErrors).toEqual([]);
});

test('inspector: select a card, edit a field, unlink, add a note', async ({ page }) => {
  await seed();
  await open(page);
  await expect(page.getByLabel('Inspector')).toContainText('On this board');

  // Click the contract card → the inspector shows it.
  const card = (await onScreen(page, 'lb:c1:frame'))!;
  await page.mouse.click(card.x + card.w / 2, card.y + 14);
  await expect(page.getByLabel('Inspector')).toHaveAttribute('data-selection', 'c1');
  await expect(page.getByLabel('Endpoint')).toHaveValue('/home');

  // Edit the endpoint → saved as the person (no NEW badge) in board.json.
  await page.getByLabel('Endpoint').fill('/home/v2');
  await page.getByLabel('Endpoint').press('Enter');
  await expect
    .poll(async () => {
      const b = await srv.readJson(srv.boardFile(BOARD, 'board.json'));
      return (b.cards as Array<{ id: string; endpoint?: string }>).find((c) => c.id === 'c1')?.endpoint;
    })
    .toBe('/home/v2');

  // A server-side error shows under the field and nothing is saved.
  await page.getByLabel('Endpoint').fill('');
  await page.getByLabel('Endpoint').press('Enter');
  await expect(page.locator('.insp-error')).toHaveText(/cannot be empty/);
  await page.getByLabel('Endpoint').press('Escape');

  // Rename a field: the link follows.
  await page.getByLabel('Fields 1 name').fill('title');
  await page.getByLabel('Fields 1 name').press('Enter');
  await expect
    .poll(async () => {
      const b = await srv.readJson(srv.boardFile(BOARD, 'board.json'));
      return (b.links as Array<{ from: string }>).map((l) => l.from);
    })
    .toEqual(['c1.title']);

  // Unlink.
  await page.getByRole('button', { name: 'Unlink l1' }).click();
  await expect
    .poll(async () => ((await srv.readJson(srv.boardFile(BOARD, 'board.json'))).links as unknown[]).length)
    .toBe(0);

  // N adds a note on the selected card, for the agent.
  await page.keyboard.press('n');
  await page.getByLabel('New note').fill('Should v2 keep homeSubtitle?');
  await page.getByLabel('New note').press('Enter');
  await expect
    .poll(async () => (await srv.readJson(srv.boardFile(BOARD, 'board.json'))).notes)
    .toEqual([
      expect.objectContaining({
        text: 'Should v2 keep homeSubtitle?',
        on: 'c1',
        assignee: 'ai',
        resolved: false,
      }),
    ]);
  await expect.poll(() => onScreen(page, 'lb:n1:frame')).toBeDefined();

  // Double-click a card: no text label is started inside it; the inspector takes focus.
  const again = (await onScreen(page, 'lb:c1:frame'))!;
  await page.mouse.dblclick(again.x + again.w / 2, again.y + 14);
  await expect(page.locator('.inspector .insp-input').first()).toBeFocused();
  await expect(page.locator('.excalidraw-textEditorContainer textarea')).toHaveCount(0);
  await expect(page.locator('.canvas-root')).toHaveAttribute('data-element-count', '0');
  expect(pageErrors).toEqual([]);
});

test('dragging a card pins it where it was dropped', async ({ page }) => {
  await seed();
  await open(page);
  const before = (await srv.readJson(srv.boardFile(BOARD, 'layout.json'))).positions as Record<
    string,
    { x: number; y: number; pinned?: boolean }
  >;
  await page.evaluate(() =>
    (
      window as unknown as { __logicboard: { excalidraw: { scrollToContent: (...a: unknown[]) => void } } }
    ).__logicboard.excalidraw.scrollToContent(undefined, { fitToViewport: true, viewportZoomFactor: 0.8 }),
  );
  const card = (await onScreen(page, 'lb:s1:frame'))!;
  const zoom = card.w / 200; // screens are 200 wide
  await page.mouse.move(card.x + card.w / 2, card.y + 20);
  await page.mouse.down();
  await page.mouse.move(card.x + card.w / 2 + 60, card.y + 120, { steps: 10 });
  await page.mouse.up();

  await expect
    .poll(
      async () => ((await srv.readJson(srv.boardFile(BOARD, 'layout.json'))).positions as typeof before).s1,
    )
    .toMatchObject({ pinned: true });
  const after = ((await srv.readJson(srv.boardFile(BOARD, 'layout.json'))).positions as typeof before).s1!;
  expect(after.x - before.s1!.x).toBeCloseTo(60 / zoom, -1);
  expect(after.y - before.s1!.y).toBeCloseTo(100 / zoom, -1);
  // The inspector shows it pinned.
  await expect(page.getByRole('button', { name: '📌' })).toHaveAttribute('aria-pressed', 'true');
  // The card is still there (not deleted or duplicated) and the link moved with it.
  await expect(page.locator('.canvas-root')).toHaveAttribute('data-card-count', '2');
  expect(pageErrors).toEqual([]);
});
