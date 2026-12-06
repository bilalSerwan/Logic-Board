/**
 * Phase 1 smoke test: runs the built `logicboard` CLI on a temp copy of examples/demo-repo and checks
 * the acceptance criteria: boards can be created, renamed and archived; free drawing is saved to
 * layout.json; editing board.json on disk updates the open browser.
 */
import { writeFile } from 'node:fs/promises';
import { expect, test, type Page } from '@playwright/test';
import { startServer, type TestServer } from './server';

let srv: TestServer;
const pageErrors: string[] = [];
const boardFile = (id: string, file: 'board.json' | 'layout.json') => srv.boardFile(id, file);
const readJson = (file: string) => srv.readJson(file);

// Each test gets its own server and copy of the demo repo, so they can run alone or in any order.
test.beforeEach(async () => {
  srv = await startServer();
});
test.afterEach(async () => {
  await srv.stop();
});

async function open(page: Page, hash = '') {
  page.on('pageerror', (err) => pageErrors.push(err.message));
  await page.goto(`${srv.url}/${hash}`);
}

test('Phase 1 acceptance: boards, free drawing, live reload from disk', async ({ page }) => {
  await open(page);

  // 1. The demo board opens.
  await expect(page.locator('.topbar .board-title')).toHaveText('Visa Card Auto Renew');
  await expect(page.locator('.topbar .chip.jira')).toHaveText('FL-1234');
  await expect(page.locator('.excalidraw canvas').first()).toBeVisible();

  // 2. Create a board from the sidebar.
  await page.getByRole('button', { name: '+ New board' }).click();
  await page.getByLabel('New board title').fill('Login with OTP');
  await page.getByLabel('New board title').press('Enter');
  await expect(page.locator('.board-item.active')).toHaveText(/Login with OTP/);
  await expect(page.locator('.topbar .board-title')).toHaveText('Login with OTP');
  await expect
    .poll(async () => (await readJson(boardFile('login-with-otp', 'board.json'))).title)
    .toBe('Login with OTP');

  // 3. Draw a rectangle → saved to layout.json.
  await page.locator('[data-testid="toolbar-rectangle"]').click({ force: true });
  const canvas = page.locator('.excalidraw canvas.interactive');
  const box = (await canvas.boundingBox())!;
  await page.mouse.move(box.x + 300, box.y + 250);
  await page.mouse.down();
  await page.mouse.move(box.x + 480, box.y + 360, { steps: 8 });
  await page.mouse.up();
  await expect
    .poll(
      async () =>
        ((await readJson(boardFile('login-with-otp', 'layout.json'))).free as Array<{ type: string }>).map(
          (e) => e.type,
        ),
      {
        timeout: 5000,
      },
    )
    .toEqual(['rectangle']);

  // 4. Rename from the sidebar (double-click); the slug stays.
  await page.locator('.board-item', { hasText: 'Login with OTP' }).dblclick();
  const renameInput = page.locator('.board-item input');
  await renameInput.fill('OTP sign-in');
  await renameInput.press('Enter');
  await expect(page.locator('.topbar .board-title')).toHaveText('OTP sign-in');
  await expect
    .poll(async () => (await readJson(boardFile('login-with-otp', 'board.json'))).title)
    .toBe('OTP sign-in');

  // 5. Archive from the ⋯ menu → moves to the Archived section; unarchive brings it back.
  await page.getByRole('button', { name: 'Actions for OTP sign-in' }).click();
  await page.getByRole('menuitem', { name: 'Archive' }).click();
  await expect(page.getByRole('button', { name: /Archived \(1\)/ })).toBeVisible();
  await expect
    .poll(async () => (await readJson(boardFile('login-with-otp', 'board.json'))).archived)
    .toBe(true);
  await page.getByRole('button', { name: /Archived \(1\)/ }).click();
  await page.getByRole('button', { name: 'Actions for OTP sign-in' }).click();
  await page.getByRole('menuitem', { name: 'Unarchive' }).click();
  await expect(page.getByRole('button', { name: /Archived/ })).toHaveCount(0);

  // 6. Edit board.json on disk → the open browser updates within 1 s.
  await page.locator('.board-item', { hasText: 'Visa Card Auto Renew' }).click();
  await expect(page.locator('.topbar .board-title')).toHaveText('Visa Card Auto Renew');
  const file = boardFile('visa-auto-renew', 'board.json');
  const json = await readJson(file);
  await writeFile(
    file,
    `${JSON.stringify({ ...json, title: 'Visa Auto Renew (edited in VS Code)' }, null, 2)}\n`,
  );
  await expect(page.locator('.topbar .board-title')).toHaveText('Visa Auto Renew (edited in VS Code)', {
    timeout: 1000,
  });
  await expect(page.locator('.board-item.active')).toHaveText(/edited in VS Code/);

  expect(pageErrors).toEqual([]);
});

test('a second tab sees free drawing from the first', async ({ browser }) => {
  const res = await fetch(`${srv.url}/api/boards`, {
    method: 'POST',
    headers: { 'content-type': 'application/json' },
    body: JSON.stringify({ title: 'OTP sign-in' }),
  });
  expect(res.ok).toBe(true);
  const a = await browser.newPage();
  const b = await browser.newPage();
  await open(a, '#/b/otp-sign-in');
  await open(b, '#/b/otp-sign-in');
  await expect(a.locator('.topbar .board-title')).toHaveText('OTP sign-in');
  await expect(b.locator('.topbar .board-title')).toHaveText('OTP sign-in');

  await a.locator('[data-testid="toolbar-ellipse"]').click({ force: true });
  const box = (await a.locator('.excalidraw canvas.interactive').boundingBox())!;
  await a.mouse.move(box.x + 600, box.y + 250);
  await a.mouse.down();
  await a.mouse.move(box.x + 700, box.y + 330, { steps: 6 });
  await a.mouse.up();

  await expect
    .poll(async () =>
      ((await readJson(boardFile('otp-sign-in', 'layout.json'))).free as Array<{ type: string }>).map(
        (e) => e.type,
      ),
    )
    .toEqual(['ellipse']);
  // Tab B received it live, without a reload.
  await expect(b.locator('.canvas-root')).toHaveAttribute('data-element-count', '1');
});
