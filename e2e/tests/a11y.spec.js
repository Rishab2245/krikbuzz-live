import { test, expect } from '@playwright/test';
import AxeBuilder from '@axe-core/playwright';
import { openAsFan, openMatch, openTab } from './helpers.js';

// Without animations: a feed row that is still fading in would fail the contrast check.
test.use({ contextOptions: { reducedMotion: 'reduce' } });

async function check(page, where) {
  const { violations } = await new AxeBuilder({ page }).analyze();
  const bad = violations
    .filter((v) => ['serious', 'critical'].includes(v.impact))
    .flatMap((v) => v.nodes.map((node) => `${v.id}: ${node.target.join(' ')} | ${node.any[0]?.message ?? v.help}`));
  expect.soft(bad, `serious or critical axe violations on ${where}`).toEqual([]);
}

for (const colorScheme of ['light', 'dark']) {
  test.describe(`axe, ${colorScheme} theme`, () => {
    test.use({ colorScheme });

    test('match tabs', async ({ page }) => {
      await openMatch(page);
      await expect(page.locator('html')).toHaveAttribute('data-theme', colorScheme);
      // wait for a wicket and a boundary, so their colours are on the page too
      await expect(page.locator('.feed .chip-w').first()).toBeVisible({ timeout: 25_000 });
      await expect(page.locator('.feed .chip-b').first()).toBeVisible({ timeout: 25_000 });
      await check(page, 'Live');
      for (const tab of ['Scorecard', 'Charts']) {
        await openTab(page, tab);
        await check(page, tab);
      }
    });

    test('chat and ask', async ({ page }) => {
      await openAsFan(page);
      await openTab(page, 'Chat');
      await page.getByLabel('Message', { exact: true }).fill('Come on Kites!');
      await page.getByRole('button', { name: 'Send' }).click();
      await expect(page.locator('.chat-list li.mine')).toBeVisible();
      await page.getByLabel('Message', { exact: true }).fill('you are an idiot');
      await page.getByRole('button', { name: 'Send' }).click();
      await expect(page.locator('.chat').getByRole('alert')).toBeVisible();
      await check(page, 'Chat');

      await openTab(page, 'Ask');
      await page.getByRole('button', { name: 'Who is the top scorer?' }).click();
      await expect(page.locator('.answers li')).toHaveCount(1);
      await check(page, 'Ask');
    });

    test('predictions and leaderboard', async ({ page }) => {
      await openAsFan(page);
      await openTab(page, 'Predict');
      await expect(page.locator('.lock-hint')).toHaveText(/Locks in [456] balls/, { timeout: 20_000 });
      await page.getByRole('radio', { name: /11\+/ }).check();
      await check(page, 'Predict, choosing');
      await expect(page.locator('.lock-hint')).toHaveText(/Locks in [456] balls/, { timeout: 20_000 });
      await page.getByRole('radio', { name: /11\+/ }).check();
      await page.getByRole('button', { name: 'Lock prediction' }).click();
      // an axe run can outlast an over at this speed, so scan as soon as the over is live
      await expect(page.locator('.live-pick')).toBeVisible();
      await check(page, 'Predict, live');
      await expect(page.locator('.pill-scored')).toBeVisible();
      await check(page, 'Predict, scored');
      await openTab(page, 'Leaders');
      await check(page, 'Leaders');
    });

    test('login dialog', async ({ page }) => {
      await openMatch(page);
      await page.getByRole('button', { name: 'Log in', exact: true }).click();
      await expect(page.getByRole('dialog')).toBeVisible();
      await check(page, 'login dialog');
      await page.getByRole('button', { name: 'Create an account' }).click();
      await check(page, 'signup dialog');
    });

    test('phone layout', async ({ page }) => {
      await page.setViewportSize({ width: 375, height: 812 });
      await openMatch(page);
      await check(page, 'phone');
    });
  });
}
