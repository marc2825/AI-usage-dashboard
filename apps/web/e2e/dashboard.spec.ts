import { expect, test, type APIRequestContext, type Page } from '@playwright/test';
import { demoAccounts, historyPayloads, syncPayload } from './demo-data';

const EMAIL = 'owner@example.com';
const PASSWORD = 'e2e-password-123';

async function ensureOwner(page: Page) {
  await page.goto('/');
  if (page.url().includes('/setup')) {
    await page.getByLabel('メールアドレス').fill(EMAIL);
    await page.getByLabel(/^パスワード/).fill(PASSWORD);
    await page.getByRole('button', { name: 'アカウントを作成' }).click();
  } else if (page.url().includes('/login')) {
    await page.getByLabel('メールアドレス').fill(EMAIL);
    await page.getByLabel(/^パスワード/).fill(PASSWORD);
    await page.getByRole('button', { name: 'ログイン' }).click();
  }
  await expect(page.getByRole('heading', { name: 'AI Usage ダッシュボード' })).toBeAttached();
}

async function seed(page: Page, request: APIRequestContext) {
  await page.goto('/');
  if (!(await page.getByText('まだ使用量データがありません').isVisible())) return; // already seeded (other project)
  await page.goto('/devices');
  await page.getByRole('button', { name: 'ペアリングコードを作成' }).click();
  const code = (await page.getByLabel('ペアリングコード').textContent())!.trim();
  const pair = await request.post('/api/v1/devices/pair', { data: { code, deviceName: 'Desktop-PC', platform: 'win32' } });
  expect(pair.status()).toBe(201);
  const { deviceToken } = await pair.json();
  for (const p of historyPayloads()) {
    expect((await request.post('/api/v1/sync', { data: p, headers: { authorization: `Bearer ${deviceToken}` } })).status()).toBe(200);
  }
  const r = await request.post('/api/v1/sync', { data: syncPayload(demoAccounts()), headers: { authorization: `Bearer ${deviceToken}` } });
  expect(r.status()).toBe(200);
}

const row = (page: Page, name: string) => page.getByRole('button', { name, exact: true });
const noHorizontalScroll = async (page: Page) => {
  const wide = await page.evaluate(() => {
    const w = document.documentElement.clientWidth;
    return Array.from(document.querySelectorAll('body *'))
      .filter((e) => e.getBoundingClientRect().right > w + 0.5)
      .slice(0, 5)
      .map((e) => `${e.tagName.toLowerCase()}.${(e.getAttribute('class') ?? '').replace(/ /g, '.')} ${Math.round(e.getBoundingClientRect().right)}`);
  });
  expect(wide).toEqual([]);
};

test.describe.configure({ mode: 'serial' });

test('setup, pair a device, sync and see accounts grouped by what can be used now', async ({ page, request }, info) => {
  await ensureOwner(page);
  await seed(page, request);
  await page.goto('/');
  const desktop = info.project.name === 'desktop';
  await expect(page.getByRole('button', { name: /^3\s*使える$/ })).toBeVisible();
  await expect(page.getByRole('button', { name: /^2\s*回復待ち$/ })).toBeVisible();
  await expect(page.getByRole('button', { name: /^1\s*取得できない$/ })).toBeVisible();
  for (const g of ['使える — 残りが多い順', '回復待ち — 回復が近い順', '取得できない']) await expect(page.getByRole('heading', { name: g })).toBeVisible();

  // Available: the lead value is the tighter of the 5-hour and weekly windows.
  const a = row(page, 'OpenAI A（Codex）');
  await expect(a.locator('.lead')).toHaveText('42%');
  await expect(a.getByRole('meter', { name: '週間枠 残り' }).first()).toHaveAttribute('aria-valuenow', '42');
  // Waiting: the lead value is the recovery time; the 5-hour window binds.
  const b = row(page, 'Anthropic B（Claude）');
  await expect(b.locator('.lead')).toHaveText(/^\d{1,2}:\d{2}$/);
  if (desktop) {
    await expect(b.locator('.nx')).toContainText(/あと\d+分/);
    // Nested model limit is capped by its parent (effective remaining).
    await expect(b.locator('.ex')).toContainText(/Fable\s*19%/);
    await expect(b.locator('.ex')).toContainText('週間枠が上限');
    await expect(page.locator('.sync-line')).toContainText('Desktop-PC');
  }
  await expect(row(page, 'xAI A（Grok Build）')).toContainText('非対応');
  // Group order: available (most usable first), then waiting (soonest first), then unavailable.
  await expect(page.locator('.arow .who b')).toHaveText(['Anthropic A', 'Google A', 'OpenAI A', 'Anthropic B', 'OpenAI B', 'xAI A'].map((n) => new RegExp(`^★?${n}$`)));
  await noHorizontalScroll(page);
  await page.screenshot({ path: `test-results/dashboard-${info.project.name}.png`, fullPage: true });
});

test('filter tabs, search, keyboard, inline detail and the clock view', async ({ page }, info) => {
  await ensureOwner(page);
  await page.goto('/');
  await page.getByRole('button', { name: /回復待ち$/ }).click();
  await expect(page.locator('.arow')).toHaveCount(2);
  await page.getByRole('button', { name: /回復待ち$/ }).click();
  await expect(page.locator('.arow')).toHaveCount(6);

  await page.keyboard.press('/');
  await expect(page.getByLabel('アカウントを検索')).toBeFocused();
  await page.keyboard.type('google');
  await expect(page.locator('.arow')).toHaveCount(1);
  await page.keyboard.press('Escape');
  await expect(page.locator('.arow')).toHaveCount(6);

  await page.keyboard.press('ArrowDown');
  await expect(row(page, 'Anthropic A（Claude）')).toBeFocused();
  await page.keyboard.press('ArrowDown');
  await page.keyboard.press('Enter');
  const g = row(page, 'Google A（Antigravity）');
  await expect(g).toHaveAttribute('aria-expanded', 'true');
  await expect(page.locator('.detail').getByText('詳細と履歴 →')).toBeVisible();
  await page.screenshot({ path: `test-results/detail-inline-${info.project.name}.png`, fullPage: true });

  await page.getByRole('button', { name: '時計', exact: true }).click();
  await expect(page.getByRole('img', { name: /^5時間枠の回復時刻の文字盤/ })).toBeVisible();
  await expect(page.locator('.upcoming li').first()).toContainText('Anthropic B');
  await expect(page.getByRole('img', { name: /^週間枠の回復予定/ })).toBeVisible();
  await noHorizontalScroll(page);
  await page.screenshot({ path: `test-results/clock-${info.project.name}.png`, fullPage: true });
  // The choice is remembered.
  await page.reload();
  await expect(page.getByRole('img', { name: /^5時間枠の回復時刻の文字盤/ })).toBeVisible();
  await page.getByRole('button', { name: '一覧', exact: true }).click();
  await expect(page.locator('.arow')).toHaveCount(6);
});

test('favorite an account and open its detail page with history', async ({ page }, info) => {
  await ensureOwner(page);
  await page.goto('/');
  const b = row(page, 'OpenAI B（Codex）');
  await b.click();
  const fav = page.locator('.detail').getByRole('button', { name: /お気に入り/ });
  if ((await fav.getAttribute('aria-pressed')) !== 'true') await fav.click();
  await expect(page.locator('.detail').getByRole('button', { name: '★ お気に入り' })).toBeVisible();
  await expect(b.locator('.star-mark')).toBeVisible();
  await b.click();
  await row(page, 'OpenAI A（Codex）').click();
  await page.locator('.detail').getByRole('link', { name: '詳細と履歴 →' }).click();
  await expect(page.getByRole('heading', { name: 'OpenAI A' })).toBeVisible();
  await expect(page.locator('.chart svg path.series[d*="L"]').first()).toBeVisible();
  await page.getByRole('button', { name: '表' }).first().click();
  await expect(page.locator('figure table tbody tr').first()).toBeVisible();
  await page.screenshot({ path: `test-results/account-${info.project.name}.png`, fullPage: true });
  await noHorizontalScroll(page);
});

test('widget token: read-only access to the widget API', async ({ page, request }) => {
  await ensureOwner(page);
  await page.goto('/settings');
  await page.getByRole('button', { name: 'トークンを作成' }).click();
  const token = (await page.locator('.alert pre.code').textContent())!.trim();
  expect(token).toMatch(/^aiu_wid_/);
  const w = await request.get('/api/v1/widget?limit=3', { headers: { authorization: `Bearer ${token}` } });
  expect(w.status()).toBe(200);
  const body = await w.json();
  expect(body.accounts.length).toBe(3);
  expect(body.accounts[0].label).toBe('OpenAI B'); // favorite first
  const board = await (await request.get('/api/v1/widget?sort=board', { headers: { authorization: `Bearer ${token}` } })).json();
  expect(board.summary).toMatchObject({ available: 3, waiting: 2, unavailable: 1 });
  expect(board.accounts[0].category).toBe('available');
  const write = await request.patch('/api/v1/settings', { data: { staleAfterMinutes: 5 }, headers: { authorization: `Bearer ${token}` } });
  expect(write.status()).toBe(403);
});

test('theme and log out from settings', async ({ page }, info) => {
  await ensureOwner(page);
  await page.goto('/settings');
  await expect(page.locator('html')).not.toHaveAttribute('data-theme');
  const theme = page.getByRole('group', { name: 'テーマ' });
  await theme.getByRole('button', { name: 'ライト' }).click();
  await expect(page.locator('html')).toHaveAttribute('data-theme', 'light');
  await page.goto('/');
  await expect(page.locator('html')).toHaveAttribute('data-theme', 'light');
  await page.screenshot({ path: `test-results/dashboard-light-${info.project.name}.png`, fullPage: true });
  if (info.project.name === 'desktop') {
    // The top bar toggle cycles dark → light → auto.
    await page.getByRole('button', { name: /^テーマ:/ }).click();
    await expect(page.locator('html')).toHaveAttribute('data-theme', 'system');
    await page.getByRole('button', { name: /^テーマ:/ }).click();
    await expect(page.locator('html')).not.toHaveAttribute('data-theme');
  }
  await page.goto('/settings');
  await page.getByRole('group', { name: 'テーマ' }).getByRole('button', { name: 'ダーク' }).click();
  await expect(page.locator('html')).not.toHaveAttribute('data-theme');
  await noHorizontalScroll(page);
  await page.locator('main').getByRole('button', { name: 'ログアウト' }).click();
  await expect(page).toHaveURL(/\/login/);
  const res = await page.request.get('/api/v1/usage/latest');
  expect(res.status()).toBe(401);
});
