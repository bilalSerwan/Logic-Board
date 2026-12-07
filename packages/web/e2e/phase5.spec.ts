/** Phase 5: board templates and search across boards. */
import { expect, test } from '@playwright/test';
import { startServer, type TestServer } from './server';

let srv: TestServer;
test.beforeEach(async () => {
  srv = await startServer();
});
test.afterEach(async () => {
  await srv.stop();
});

test('a new board from the "Bug" template opens with its placeholder cards', async ({ page }) => {
  await page.goto(srv.url);
  await expect(page.locator('.topbar .board-title')).toHaveText('Visa Card Auto Renew');
  await page.getByRole('button', { name: '+ New board' }).click();
  await page.getByLabel('New board title').fill('Crash on login');
  await page.getByRole('radio', { name: 'Bug' }).click();
  await expect(page.getByRole('radio', { name: 'Bug' })).toHaveAttribute('aria-checked', 'true');
  await expect(page.getByLabel('New board title')).toBeFocused(); // still typing, not created yet
  await page.getByLabel('New board title').press('Enter');
  await expect(page.locator('.board-item.active')).toHaveText(/Crash on login/);
  type Saved = { cards: { type: string }[]; notes: unknown[] };
  const saved = async () => (await srv.readJson(srv.boardFile('crash-on-login', 'board.json'))) as Saved;
  await expect.poll(async () => (await saved()).cards.map((c) => c.type)).toEqual(['screen', 'rule']);
  expect((await saved()).notes).toHaveLength(3);
});
