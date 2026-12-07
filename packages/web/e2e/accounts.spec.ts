/**
 * Phase 7: the account server. The first person signs up (admin), creates a board and an invite
 * link; a second person opens the link, signs up into the same team, and both edit the board.
 */
import { expect, test, type Page } from '@playwright/test';
import { startAccountServer } from './server';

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
