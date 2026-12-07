/** Phase 5 and 6: templates, search, Jira links, Screen card screenshots. */
import { expect, test } from '@playwright/test';
import { startServer, type TestServer } from './server';

let srv: TestServer;
test.beforeEach(async () => {
  srv = await startServer([], { jiraBaseUrl: 'https://acme.atlassian.net' });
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

test('search finds a card on another board and opens it; the Jira key is a link', async ({ page }) => {
  await fetch(`${srv.url}/api/boards`, {
    method: 'POST',
    headers: { 'content-type': 'application/json' },
    body: JSON.stringify({ title: 'Crash on login', template: 'bug' }),
  });
  await page.goto(`${srv.url}/#/b/visa-auto-renew`);
  await expect(page.locator('.topbar .board-title')).toHaveText('Visa Card Auto Renew');
  await expect(page.locator('.topbar a.chip.jira')).toHaveAttribute(
    'href',
    'https://acme.atlassian.net/browse/FL-1234',
  );

  await page.getByLabel('Search boards').fill('brokenEl');
  const hit = page.getByLabel('Search results').getByRole('button');
  await expect(hit).toHaveCount(1);
  await expect(hit).toContainText('AffectedScreen');
  await expect(hit).toContainText('Crash on login');
  await hit.click();

  await expect(page.locator('.topbar .board-title')).toHaveText('Crash on login');
  await expect(page.getByLabel('Inspector')).toHaveAttribute('data-selection', 's1');
  await expect(page.locator('.inspector .insp-title').first()).toHaveText('AffectedScreen');
});

test('Phase 6: a screenshot on a Screen card, added from the inspector and by pasting', async ({ page }) => {
  await page.goto(`${srv.url}/#/b/visa-auto-renew`);
  await expect(page.locator('.topbar .board-title')).toHaveText('Visa Card Auto Renew');
  await page.waitForFunction(() => (window as unknown as { __logicboard?: unknown }).__logicboard);
  const png = await page.screenshot({ clip: { x: 0, y: 0, width: 90, height: 195 } }); // a phone-shaped image

  // Select the Home screen (through search, which focuses the card).
  await page.getByLabel('Search boards').fill('renewToggle');
  await page.getByLabel('Search results').getByRole('button').first().click();
  await page.getByLabel('Search boards').fill('');
  await expect(page.getByLabel('Inspector')).toHaveAttribute('data-selection', 's1');

  await page
    .getByLabel('Screenshot file')
    .setInputFiles({ name: 'home.png', mimeType: 'image/png', buffer: png });
  type Saved = { cards: { id: string; screenshot?: string }[] };
  const shotOf = async () =>
    ((await srv.readJson(srv.boardFile('visa-auto-renew', 'board.json'))) as Saved).cards.find(
      (c) => c.id === 's1',
    )?.screenshot;
  await expect.poll(shotOf).toMatch(/^assets\/shot-s1-[a-z0-9]+\.png$/);
  await expect(page.getByRole('img', { name: 'Screenshot of Home' })).toBeVisible();

  // The canvas draws the picture inside the card, keeping its shape.
  const image = () =>
    page.evaluate(() => {
      const { excalidraw } = (window as unknown as { __logicboard: { excalidraw: any } }).__logicboard; // eslint-disable-line @typescript-eslint/no-explicit-any -- test-only window handle
      const el = excalidraw.getSceneElements().find((e: { id: string }) => e.id === 'lb:s1:shot');
      return el && { type: el.type, ratio: el.width / el.height, loaded: !!excalidraw.getFiles()[el.fileId] };
    });
  await expect.poll(async () => (await image())?.type).toBe('image');
  const drawn = (await image())!;
  expect(drawn.loaded).toBe(true);
  expect(Math.abs(drawn.ratio - 90 / 195)).toBeLessThan(0.02);

  // Pasting another image with the card selected replaces it (not a free image on the canvas).
  const first = await shotOf();
  await page.evaluate(
    async (bytes) => {
      const file = new File([new Uint8Array(bytes)], 'paste.png', { type: 'image/png' });
      const data = new DataTransfer();
      data.items.add(file);
      document.body.dispatchEvent(new ClipboardEvent('paste', { clipboardData: data, bubbles: true }));
    },
    [...png],
  );
  await expect.poll(shotOf).not.toBe(first);
  const layout = (await srv.readJson(srv.boardFile('visa-auto-renew', 'layout.json'))) as { files: object };
  expect(Object.keys(layout.files)).toHaveLength(0);

  await page.getByRole('button', { name: 'Remove', exact: true }).click();
  await expect.poll(shotOf).toBeUndefined();
});
