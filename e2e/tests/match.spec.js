import { test, expect } from '@playwright/test';
import { newFan, openAsFan, openMatch, openTab } from './helpers.js';

test('the scoreboard is live and the feed keeps updating', async ({ page }) => {
  await openMatch(page);
  await expect(page.locator('.sb-score')).toContainText(/\d+\/\d+/);

  // ball labels repeat across innings, so follow the score and the newest ball together
  const newest = async () => `${await page.locator('.sb-score').innerText()} ${await page.locator('.feed-label').first().innerText()}`;
  const seen = new Set();
  await expect.poll(async () => seen.add(await newest()).size, { intervals: [150] }).toBeGreaterThanOrEqual(4);
  await expect(page.locator('.feed-comm:not(.pending)').first()).not.toBeEmpty();
});

test('a fan can sign up through the dialog and log out', async ({ page }) => {
  const fan = newFan();
  await openMatch(page);
  await page.getByRole('button', { name: 'Log in', exact: true }).click();

  const dialog = page.getByRole('dialog');
  await dialog.getByRole('button', { name: 'Create an account' }).click();
  await expect(dialog.getByRole('heading', { name: 'Create your fan account' })).toBeVisible();
  await dialog.getByLabel('Display name').fill(fan.name);
  await dialog.getByLabel('Email').fill(fan.email);
  await dialog.getByLabel('Password').fill(fan.password);
  await dialog.getByRole('button', { name: 'Sign up' }).click();

  await expect(dialog).toBeHidden();
  await expect(page.locator('.user-name')).toHaveText(fan.name);

  await page.getByRole('button', { name: 'Log out' }).click();
  await expect(page.getByRole('button', { name: 'Log in', exact: true })).toBeVisible();
});

test('a prediction for the next over is locked in, then followed live', async ({ page }) => {
  test.setTimeout(60_000);
  await openAsFan(page);
  await openTab(page, 'Predict');

  // Start early in an over, so the next one doesn't begin while we're choosing.
  // The hint is missing during the last over of an innings; wait that out.
  await expect(page.locator('.lock-hint')).toHaveText(/Locks in [456] balls/, { timeout: 20_000 });
  const option = page.locator('.predict select').locator('option:checked');
  await expect(option).toContainText('next');
  const [, innings, over] = (await option.innerText()).match(/Innings (\d), over (\d+)/);
  await page.getByRole('radio', { name: /6 – 10/ }).check();
  await page.getByRole('button', { name: 'Lock prediction' }).click();

  const mine = page.locator('.my-preds li').filter({ hasText: `Inn ${innings} · Ov ${over} ` });
  await expect(mine).toContainText('6-10');
  await expect(page.getByText('You picked 6-10 for this over. One prediction per over.')).toBeVisible();

  const live = page.locator('.live-pick');
  await expect(live).toContainText('Your over is live');
  await expect(live).toContainText(`Inn ${innings} · over ${over} `);
  await expect(live).toContainText(/You picked 6-10: \d+ runs? off \d\/6 balls/);

  await expect(mine).toContainText(/\d+ pts · \d+ runs/);
});

test('chat shows a posted message and explains a blocked one', async ({ page }) => {
  const fan = await openAsFan(page);
  await openTab(page, 'Chat');
  const input = page.getByLabel('Message', { exact: true });
  const send = page.getByRole('button', { name: 'Send' });

  const text = `What an over from ${fan.name}'s favourite bowler!`;
  await input.fill(text);
  await send.click();
  const mine = page.locator('.chat-list li.mine');
  await expect(mine).toHaveCount(1);
  await expect(mine).toContainText(text);
  await expect(input).toHaveValue('');

  await input.fill('you are an idiot');
  await send.click();
  await expect(page.locator('.chat').getByRole('alert')).toContainText(/^Not posted: .+ Keep it about the cricket\.$/);
  await expect(mine).toHaveCount(1);
});

test('Ask answers from the match and refuses what it cannot know', async ({ page }) => {
  await openMatch(page);
  await openTab(page, 'Ask');
  const input = page.getByLabel('Your question');

  await input.fill('what is the score?');
  await input.press('Enter');
  const newest = page.locator('.answers li').first();
  await expect(newest.locator('.q')).toHaveText('what is the score?');
  await expect(newest.locator('.a')).toContainText(/\d+\/\d+/);
  await expect(newest.locator('.source-tag')).toContainText('From match data');

  await input.fill('who will win the election?');
  await input.press('Enter');
  await expect(newest.locator('.q')).toHaveText('who will win the election?');
  await expect(newest).toHaveClass(/refused/);
  await expect(newest.locator('.source-tag')).toHaveText('Outside the match data');
});

test('the Charts tab draws all three charts', async ({ page }) => {
  await openMatch(page);
  await openTab(page, 'Charts');
  await expect(page.locator('.chart')).toHaveCount(3);
  for (const name of ['Win probability chart', 'Worm chart', 'Manhattan chart']) {
    const chart = page.getByRole('img', { name });
    await expect(chart).toBeVisible();
    await expect(chart.locator('polyline, rect[fill]').first()).toBeAttached();
  }
});

test('the theme button switches to dark and the choice survives a reload', async ({ page }) => {
  await openMatch(page);
  const html = page.locator('html');
  const background = () => page.evaluate(() => getComputedStyle(document.documentElement).backgroundColor);
  await expect(html).toHaveAttribute('data-theme', 'light');
  const light = await background();

  await page.getByRole('button', { name: 'Switch to dark theme' }).click();
  await expect(html).toHaveAttribute('data-theme', 'dark');
  expect(await background()).not.toBe(light);

  await page.reload();
  await expect(html).toHaveAttribute('data-theme', 'dark');
  await page.getByRole('button', { name: 'Switch to light theme' }).click();
  await expect(html).toHaveAttribute('data-theme', 'light');
});

test.describe('on a 375px phone', () => {
  test.use({ viewport: { width: 375, height: 812 }, hasTouch: true });

  test('no tab makes the page scroll sideways', async ({ page }) => {
    // logged in with a long name, which is when the top bar is at its fullest
    await openAsFan(page, { name: 'Venkataraghavan Subramaniam Iyer' });
    for (const name of ['Live', 'Scorecard', 'Charts', 'Predict', 'Leaders', 'Chat', 'Ask']) {
      await openTab(page, name);
      const width = await page.evaluate(() => document.documentElement.scrollWidth);
      expect(width, `${name} tab`).toBeLessThanOrEqual(375);
    }
  });
});
