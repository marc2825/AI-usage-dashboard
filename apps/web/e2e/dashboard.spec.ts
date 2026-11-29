import { expect, test, type APIRequestContext, type Page } from '@playwright/test';
import { demoAccounts, historyPayloads, syncPayload } from './demo-data';

const EMAIL = 'owner@example.com';
const PASSWORD = 'e2e-password-123';

async function ensureOwner(page: Page) {
  await page.goto('/');
  if (page.url().includes('/setup')) {
    await page.getByLabel('Email').fill(EMAIL);
    await page.getByLabel(/^Password/).fill(PASSWORD);
    await page.getByRole('button', { name: 'Create account' }).click();
  } else if (page.url().includes('/login')) {
    await page.getByLabel('Email').fill(EMAIL);
    await page.getByLabel(/^Password/).fill(PASSWORD);
    await page.getByRole('button', { name: 'Sign in' }).click();
  }
  await expect(page.getByRole('heading', { name: 'AI Usage Dashboard' })).toBeVisible();
}

async function seed(page: Page, request: APIRequestContext) {
  await page.goto('/');
  if (!(await page.getByText('No usage data yet.').isVisible())) return; // already seeded (other project)
  await page.goto('/devices');
  await page.getByRole('button', { name: 'Create pairing code' }).click();
  const code = (await page.getByLabel('Pairing code').textContent())!.trim();
  const pair = await request.post('/api/v1/devices/pair', { data: { code, deviceName: 'Desktop-PC', platform: 'win32' } });
  expect(pair.status()).toBe(201);
  const { deviceToken } = await pair.json();
  for (const p of historyPayloads()) {
    expect((await request.post('/api/v1/sync', { data: p, headers: { authorization: `Bearer ${deviceToken}` } })).status()).toBe(200);
  }
  const r = await request.post('/api/v1/sync', { data: syncPayload(demoAccounts()), headers: { authorization: `Bearer ${deviceToken}` } });
  expect(r.status()).toBe(200);
}

test.describe.configure({ mode: 'serial' });

test('setup, pair a device, sync and see all accounts grouped by service', async ({ page, request }, info) => {
  await ensureOwner(page);
  await seed(page, request);
  await page.goto('/');
  for (const h of ['OpenAI', 'Anthropic', 'Google', 'xAI']) await expect(page.getByRole('heading', { name: h, exact: true })).toBeVisible();
  const a = page.getByRole('article', { name: 'OpenAI A (OpenAI)' });
  await expect(a.getByText('82% left')).toBeVisible();
  await expect(a.getByText('42% left')).toBeVisible();
  await expect(a.getByText(/Reset in 2h/)).toBeVisible();
  await expect(page.getByRole('article', { name: 'Anthropic B (Anthropic)' }).getByText('6% left')).toBeVisible();
  await expect(page.getByRole('article', { name: 'xAI A (xAI)' }).getByText(/Usage: unavailable/)).toBeVisible();
  await expect(page.getByText(/Last synced/)).toBeVisible();
  await expect(page.locator('.dev').first()).toContainText('Desktop-PC');
  // state is not conveyed by color alone
  await expect(page.getByRole('article', { name: 'Anthropic B (Anthropic)' }).getByText('Low').first()).toBeVisible();
  // no horizontal scrolling at any width
  const overflow = await page.evaluate(() => document.documentElement.scrollWidth - document.documentElement.clientWidth);
  expect(overflow).toBeLessThanOrEqual(0);
  await page.screenshot({ path: `test-results/dashboard-${info.project.name}.png`, fullPage: true });
});

test('compact and quota views, sorting by remaining', async ({ page }, info) => {
  await ensureOwner(page);
  await page.goto('/');
  await page.getByRole('button', { name: 'Compact' }).click();
  await expect(page.locator('.compact-row').first()).toBeVisible();
  await page.screenshot({ path: `test-results/compact-${info.project.name}.png`, fullPage: true });
  await page.getByRole('button', { name: 'Quotas' }).click();
  await page.getByLabel('Sort').selectOption('remaining');
  const firstRow = page.locator('table.table tbody tr').first();
  await expect(firstRow).toContainText('Session (5h)');
  await expect(firstRow).toContainText('Anthropic B');
  await page.getByRole('button', { name: 'Accounts' }).click();
  await page.getByLabel('Sort').selectOption('priority');
});

test('favorite an account and open its detail page with history', async ({ page }, info) => {
  await ensureOwner(page);
  await page.goto('/');
  const card = page.getByRole('article', { name: 'OpenAI B (OpenAI)' });
  const add = card.getByRole('button', { name: 'Add to favorites' });
  if (await add.isVisible()) await add.click();
  await expect(card.getByRole('button', { name: 'Remove from favorites' })).toBeVisible();
  await page.getByRole('article', { name: 'OpenAI A (OpenAI)' }).getByRole('link', { name: 'OpenAI A' }).click();
  await expect(page.getByRole('heading', { name: 'OpenAI A' })).toBeVisible();
  await expect(page.locator('.chart svg path.series[d*="L"]').first()).toBeVisible();
  await page.getByRole('button', { name: 'Table' }).first().click();
  await expect(page.locator('figure table tbody tr').first()).toBeVisible();
  await page.screenshot({ path: `test-results/account-${info.project.name}.png`, fullPage: true });
  const overflow = await page.evaluate(() => document.documentElement.scrollWidth - document.documentElement.clientWidth);
  expect(overflow).toBeLessThanOrEqual(0);
});

test('widget token: read-only access to the widget API', async ({ page, request }) => {
  await ensureOwner(page);
  await page.goto('/settings');
  await page.getByRole('button', { name: 'Create token' }).click();
  const token = (await page.locator('.alert pre.code').textContent())!.trim();
  expect(token).toMatch(/^aiu_wid_/);
  const w = await request.get('/api/v1/widget?limit=3', { headers: { authorization: `Bearer ${token}` } });
  expect(w.status()).toBe(200);
  const body = await w.json();
  expect(body.accounts.length).toBe(3);
  expect(body.accounts[0].label).toBe('OpenAI B'); // favorite first
  const write = await request.patch('/api/v1/settings', { data: { staleAfterMinutes: 5 }, headers: { authorization: `Bearer ${token}` } });
  expect(write.status()).toBe(403);
});

test('dark mode toggle and sign out', async ({ page }, info) => {
  await ensureOwner(page);
  await page.goto('/');
  await page.getByRole('button', { name: /^Theme:/ }).click();
  await expect(page.locator('html')).toHaveAttribute('data-theme', 'dark');
  await page.screenshot({ path: `test-results/dashboard-dark-${info.project.name}.png`, fullPage: true });
  await page.getByRole('button', { name: /^Theme:/ }).click();
  await page.getByRole('button', { name: /^Theme:/ }).click();
  await page.getByRole('button', { name: 'Sign out' }).click();
  await expect(page).toHaveURL(/\/login/);
  const res = await page.request.get('/api/v1/usage/latest');
  expect(res.status()).toBe(401);
});
