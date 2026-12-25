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

export const openTab = async (page, name) => {
  const tab = page.getByRole('tab', { name, exact: true });
  await tab.click();
  await expect(tab).toHaveAttribute('aria-selected', 'true');
};
