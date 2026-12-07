/**
 * Phase 5: team mode. The shared link logs a browser in; without it the page explains what to
 * do. Two people on the same board see each other's cursor, avatar and selection.
 */
import { expect, test, type Page } from '@playwright/test';
import { startServer, type TestServer } from './server';

const TOKEN = 'e2e-team-token-123456';
let srv: TestServer;

test.beforeEach(async () => {
  srv = await startServer(['--token', TOKEN]);
});
test.afterEach(async () => {
  await srv.stop();
});

const BOARD = 'visa-auto-renew';

const collaborators = (page: Page) =>
  page.evaluate(() => {
    const w = window as unknown as {
      __logicboard: {
        excalidraw: {
          getAppState(): {
            collaborators: Map<string, { username?: string; pointer?: { x: number; y: number } }>;
          };
        };
      };
    };
    return [...w.__logicboard.excalidraw.getAppState().collaborators.values()].map((c) => ({
      name: c.username,
      pointer: c.pointer,
    }));
  });

test('the shared link logs in; two people see each other', async ({ browser }) => {
  // Without the token: a short explanation, no board.
  const stranger = await browser.newPage();
  const res = await stranger.goto(`${srv.url}/#/b/${BOARD}`);
  expect(res?.status()).toBe(401);
  await expect(stranger.getByText('shared with a team')).toBeVisible();

  const open = async (name: string) => {
    const ctx = await browser.newContext();
    await ctx.addInitScript((n) => localStorage.setItem('logicboard:name', n), name);
    const page = await ctx.newPage();
    await page.goto(`${srv.url}/?token=${TOKEN}#/b/${BOARD}`);
    await expect(page).not.toHaveURL(/token=/); // dropped from the address
    await page.waitForFunction(() => (window as unknown as { __logicboard?: unknown }).__logicboard);
    return page;
  };
  const sara = await open('Sara Ahmed');
  const omar = await open('Omar');

  // Omar moves over the canvas → Sara sees his cursor and avatar.
  const canvas = omar.locator('.canvas-root');
  const box = (await canvas.boundingBox())!;
  await omar.mouse.move(box.x + box.width / 2, box.y + box.height / 2);
  await omar.mouse.move(box.x + box.width / 2 + 40, box.y + box.height / 2 + 20, { steps: 4 });
  await expect.poll(async () => (await collaborators(sara)).map((c) => c.name)).toEqual(['Omar']);
  expect((await collaborators(sara))[0]!.pointer).toBeTruthy();
  await expect(sara.getByLabel('People on this board').locator('.avatar[title="Omar"]')).toHaveText('O');
  await expect(omar.getByLabel('People on this board').locator('.avatar[title="Sara Ahmed"]')).toHaveText(
    'SA',
  );

  // An agent connects over HTTP with the token, as a remote Claude Code would.
  const res2 = await fetch(`${srv.url}/api/boards`, { headers: { authorization: `Bearer ${TOKEN}` } });
  expect(res2.status).toBe(200);

  // Omar leaves → Sara sees nobody.
  await omar.context().close();
  await expect.poll(async () => (await collaborators(sara)).length).toBe(0);
  await expect(sara.getByLabel('People on this board')).toBeHidden();
});
