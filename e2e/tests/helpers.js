import { expect } from '@playwright/test';

let n = 0;
export const newFan = () => {
  n += 1;
  const id = `${Date.now().toString(36)}${process.pid}${n}`;
  return { name: `Fan ${id.slice(-6)}`, email: `e2e-${id}@krikbuzz.test`, password: 'e2e-pass-123' };
};

/** Opens the page and waits for the first live ball. */
export async function openMatch(page) {
  await page.goto('/');
  await expect(page.locator('.conn')).toHaveAttribute('aria-label', 'Connection: Live');
  await expect(page.locator('.sb-score')).toBeVisible();
}

/** Signs up over the API and opens the page already logged in (the UI dialog has its own test). */
export async function openAsFan(page, details = {}) {
  const fan = { ...newFan(), ...details };
  const res = await page.request.post('/api/auth/signup', { data: fan });
  expect(res.status()).toBe(201);
  const session = await res.json();
  await page.addInitScript(({ token, user }) => {
    localStorage.setItem('kb_token', token);
    localStorage.setItem('kb_user', JSON.stringify(user));
  }, session);
  await openMatch(page);
  return fan;
}

/**
 * Waits for the start of an over, so the next one can be predicted before it begins, and returns
 * that next over. Skips the end of a game: a new game clears the list of predictions.
 */
export async function waitForNextOver(page) {
  let next;
  await expect.poll(async () => page.evaluate(() => ({
    hint: document.querySelector('.lock-hint')?.textContent ?? '',
    option: document.querySelector('.predict select')?.selectedOptions[0]?.textContent ?? '',
  })).then(({ hint, option }) => {
    const m = option.match(/Innings (\d), over (\d+) .*next/);
    next = m && { innings: Number(m[1]), over: Number(m[2]) };
    return Boolean(next) && /[456] balls/.test(hint) && !(next.innings === 2 && next.over > 7);
  }), { intervals: [100], timeout: 25_000 }).toBe(true);
  return next;
}

export const openTab = async (page, name) => {
  const tab = page.getByRole('tab', { name, exact: true });
  await tab.click();
  await expect(tab).toHaveAttribute('aria-selected', 'true');
};
