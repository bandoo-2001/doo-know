import { test, expect } from '@playwright/test';
import { testPassword } from '../support/credentials.js';

test.beforeEach(async ({ request, page }) => {
  expect((await request.post('/__test/setup/reset')).ok()).toBe(true);
  await page.goto('/');
  await page.getByLabel('用户名', { exact: true }).fill('owner');
  await page.getByLabel('密码', { exact: true }).fill(testPassword);
  await page.getByRole('button', { name: '登录', exact: true }).click();
});

test('Git credential help follows platform and authentication choices without submitting secrets', async ({
  page,
}) => {
  await expect(page.getByText('第一次使用可直接选择', { exact: false })).toBeVisible();
  await page.getByRole('button', { name: '从 GitHub／Gitee 导入', exact: true }).click();
  const guideBox=page.locator('details[aria-label="云端仓库入门"]');
  await guideBox.locator('summary').click();
  await expect(guideBox).toContainText('公开仓库只读取');
  await page.getByRole('button', { name: '添加凭据', exact: true }).click();
  const dialog = page.getByRole('dialog', { name: '添加凭据', exact: true });
  const guide = dialog.getByRole('complementary', { name: '访问令牌申请指南', exact: true });
  await expect(dialog.getByText('不是邮箱', { exact: false })).toBeVisible();
  const link = guide.getByRole('link', {
    name: '前往 GitHub 创建令牌（已预填仓库读写权限）',
    exact: true,
  });
  const address = new URL((await link.getAttribute('href'))!);
  expect(address.origin).toBe('https://github.com');
  expect(address.searchParams.get('contents')).toBe('write');
  await expect(link).toHaveAttribute('target', '_blank');
  await guide.getByText('按步骤选择仓库和权限', { exact: true }).click();
  await expect(guide).toContainText('Only select repositories');
  await expect(guide).toContainText('Read and write');
  const token = dialog.getByLabel('访问令牌', { exact: true });
  await expect(token).toHaveAttribute('type', 'password');
  await expect(token).toHaveValue('');
  await expect(token).toHaveAttribute('aria-describedby', (await guide.getAttribute('id'))!);
  await dialog.getByLabel('凭据服务平台', { exact: true }).selectOption('gitee.com');
  await expect(
    guide.getByRole('link', { name: '前往 Gitee 创建私人令牌', exact: true }),
  ).toHaveAttribute('href', 'https://gitee.com/profile/personal_access_tokens');
  await expect(link).toHaveCount(0);
  await dialog.getByLabel('认证方式', { exact: true }).selectOption('ssh');
  await expect(guide).toHaveCount(0);
  await expect(dialog.getByLabel('SSH 私钥', { exact: true })).toBeVisible();
});

test('feature prerequisites and guides are available before enabling built-in features or downloading search', async ({
  page,
}) => {
  await page.getByRole('button', { name: '确认并继续', exact: true }).click();
  await expect(page.getByRole('heading', { name: '选择需要的功能', exact: true })).toBeVisible();
  const changes: string[] = [];
  page.on('request', (r) => {
    if (r.method() !== 'GET' && /enabled|search-runtime\/prepare/.test(r.url()))
      changes.push(r.url());
  });
  await page.getByRole('button', { name: '设置 MCP 连接', exact: true }).click();
  await page.getByRole('button',{name:'OAuth 接入',exact:true}).click();
  await expect(page.getByText('OAuth 需要客户端和授权浏览器可达的 HTTPS 站点。', { exact: true })).toBeVisible();
  await page.getByRole('button', { name: '设置版本记录', exact: true }).click();
  await expect(page.getByLabel('提交作者', { exact: true })).toBeVisible();
  const searchGuide = page
    .locator('details')
    .filter({ has: page.locator('summary', { hasText: '如何开始搜索' }) });
  await searchGuide.locator('summary').click();
  await expect(searchGuide).toContainText('下载');
  await expect(page.getByRole('button', { name: '暂时跳过', exact: true })).toBeEnabled();
  expect(changes).toEqual([]);
  expect(await page.evaluate(() => document.documentElement.scrollWidth <= innerWidth)).toBe(true);
});
