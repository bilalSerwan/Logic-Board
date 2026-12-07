/**
 * Phase 7: the account server. The first person signs up (admin), creates a board and an invite
 * link; a second person opens the link, signs up into the same team, and both edit the board.
 */
import { spawn } from 'node:child_process';
import { mkdtemp, readFile, rm } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { expect, test, type Page } from '@playwright/test';
import { mcpClient, repoRoot, startAccountServer } from './server';

let srv: Awaited<ReturnType<typeof startAccountServer>>;

test.beforeEach(async () => {
  srv = await startAccountServer(['--no-open-signup']);
});
test.afterEach(async () => {
  await srv.stop();
});

async function signUp(page: Page, email: string, name: string) {
  await page.getByLabel('Email').fill(email);
  await page.getByLabel('Name').fill(name);
  await page.getByLabel('Password').fill('password-123');
  await page.getByRole('button', { name: 'Create account' }).click();
}

test('sign up, invite by link, the second person joins and both edit', async ({ browser }) => {
  const owner = await browser.newPage();
  await owner.goto(srv.url);
  await expect(owner.getByRole('heading', { name: 'Create the first account' })).toBeVisible();
  await signUp(owner, 'owner@example.com', 'Owner Person');

  // Signed in: the board app with an account bar.
  await expect(owner.getByRole('combobox', { name: 'Team' })).toHaveValue(/t_/);
  await expect(owner.getByRole('combobox', { name: 'Team' }).locator('option:checked')).toHaveText(
    "Owner's team",
  );
  await owner.getByRole('button', { name: 'New board', exact: true }).first().click();
  await owner.getByPlaceholder(/Feature name/).fill('Checkout flow');
  await owner.keyboard.press('Enter');
  await expect(owner.locator('.board-item.active')).toContainText('Checkout flow');

  // Invite link from Team settings.
  await owner.getByRole('button', { name: 'Team', exact: true }).click();
  await owner.getByRole('button', { name: 'Create invite link' }).click();
  const link = await owner.getByLabel('Link').inputValue();
  expect(link).toMatch(/#\/invite\/lbi_/);
  await owner.getByRole('button', { name: 'Close settings' }).click();

  // A stranger without a link cannot sign up (sign-up is invite-only).
  const stranger = await browser.newPage();
  await stranger.goto(srv.url);
  await expect(stranger.getByRole('heading', { name: 'Sign in' })).toBeVisible();
  await expect(stranger.getByText('Ask a team owner for an invite link')).toBeVisible();

  // The invited person opens the link and signs up into the team.
  const sara = await (await browser.newContext()).newPage();
  await sara.goto(link);
  await expect(sara.getByRole('heading', { name: "Join Owner's team" })).toBeVisible();
  await expect(sara.getByText('Owner Person invited you')).toBeVisible();
  await signUp(sara, 'sara@example.com', 'Sara');
  await expect(sara.locator('.board-item')).toContainText('Checkout flow');

  // Sara renames the board; the owner sees it live.
  await sara.locator('.board-item', { hasText: 'Checkout flow' }).dblclick();
  await sara.getByLabel('Board title').first().fill('Checkout v2');
  await sara.keyboard.press('Enter');
  await expect(owner.locator('.board-item')).toContainText('Checkout v2');

  // The owner sees Sara in the members list.
  await owner.getByRole('button', { name: 'Team', exact: true }).click();
  await expect(owner.getByRole('list', { name: 'Members' })).toContainText('Sara');
  await expect(owner.getByRole('list', { name: 'Members' })).toContainText('sara@example.com');
});

test('logicboard login: the CLI shows a code, the browser approves it', async ({ page }) => {
  await page.goto(srv.url);
  await signUp(page, 'dev@example.com', 'Dev');
  await expect(page.getByRole('combobox', { name: 'Team' })).toBeVisible();

  const configDir = await mkdtemp(join(tmpdir(), 'lb-e2e-config-'));
  const cli = spawn(
    process.execPath,
    [join(repoRoot, 'packages', 'server', 'bin', 'logicboard.js'), 'login', srv.url, '--no-open'],
    { env: { ...process.env, LOGICBOARD_CONFIG_DIR: configDir }, stdio: ['ignore', 'pipe', 'inherit'] },
  );
  let out = '';
  cli.stdout!.on('data', (c: Buffer) => (out += c.toString()));
  const exited = new Promise<number | null>((r) => cli.once('exit', r));
  await expect.poll(() => /(http\S+#\/device\/\S+)/.exec(out)?.[1]).toBeTruthy();
  const url = /(http\S+#\/device\/\S+)/.exec(out)![1]!;
  const code = /approve code (\S+):/.exec(out)![1]!;

  await page.goto(url);
  await expect(page.getByRole('heading', { name: 'Approve a login' })).toBeVisible();
  await expect(page.locator('.device-code')).toHaveText(code);
  await page.getByRole('button', { name: 'Approve' }).click();
  await expect(page.getByRole('heading', { name: 'Signed in' })).toBeVisible();

  expect(await exited).toBe(0);
  expect(out).toContain('Signed in to');
  const saved = JSON.parse(await readFile(join(configDir, 'credentials.json'), 'utf8')) as {
    servers: Record<string, { token: string }>;
  };
  expect(saved.servers[srv.url]?.token).toMatch(/^lbp_/);

  // The token shows in Account settings.
  await page.goto(srv.url);
  await page.getByRole('button', { name: 'Dev' }).click();
  await expect(page.getByRole('list', { name: 'API tokens' })).toContainText('logicboard CLI on');
  await rm(configDir, { recursive: true, force: true });
});

test('history: an agent with an API token makes changes; the slider shows each version', async ({ page }) => {
  await page.goto(srv.url);
  await signUp(page, 'sara@example.com', 'Sara');
  await expect(page.getByRole('combobox', { name: 'Team' })).toBeVisible();
  const made = await page.request.post(`${srv.url}/api/auth/tokens`, { data: { name: 'Agent' } });
  const { token } = (await made.json()) as { token: string };

  const agent = await mcpClient(srv.url, 'claude-code', { authorization: `Bearer ${token}` });
  await agent.call('create_board', { title: 'Payments' });
  await agent.call('begin_changeset', { boardId: 'payments', title: 'Refund rules' });
  await agent.call('upsert_rule', { boardId: 'payments', text: 'Refund within 30 days' });
  await page.waitForTimeout(400); // separate saves
  await agent.call('upsert_rule', { boardId: 'payments', text: 'Refund to the original card' });

  await page.locator('.board-item', { hasText: 'Payments' }).click();
  // The change set is credited to the person and the agent.
  await page.getByRole('button', { name: /Review mode/ }).click();
  await expect(page.getByRole('region', { name: 'Change set' })).toContainText('Sara');
  await expect(page.getByRole('region', { name: 'Change set' })).toContainText('via claude-code');
  await page.getByRole('button', { name: /Review mode/ }).click();

  await page.getByRole('button', { name: 'History' }).click();
  const bar = page.getByRole('region', { name: 'Board history' });
  await expect(bar).toContainText('Latest version');
  await expect(bar).toContainText('1 new');
  await expect(page.getByText('Viewing a saved version, read-only')).toBeVisible();
  const slider = bar.getByRole('slider', { name: 'Version' });
  const max = Number(await slider.getAttribute('max'));
  expect(max).toBeGreaterThanOrEqual(2);
  await bar.getByRole('button', { name: 'Older version' }).click();
  await expect(bar).toContainText(`Version ${max} of ${max + 1}`);
  await slider.fill('0');
  await expect(bar).toContainText('First saved version');
  await bar.getByRole('button', { name: 'Back to live' }).click();
  await expect(bar).toBeHidden();
});
