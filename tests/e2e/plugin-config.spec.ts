import { openFeatureSettings, openLegacyMcpSettings } from '../support/settings-navigation';
import { readFile } from 'node:fs/promises';
import type { Page } from '@playwright/test';
import type { FeatureView } from '../../shared/feature-contracts';
import { test, expect } from '../support/browser-test';

test.beforeEach(async ({ context }) => {
  await context.addCookies(JSON.parse(await readFile('.local/e2e-cookies.json', 'utf8')));
});

async function mcp(page: Page): Promise<FeatureView> {
  const registry = await (await page.request.get('/api/platform/features')).json();
  return registry.mcp;
}

async function openMcp(page: Page) {
  await page.goto('/?view=settings&section=mcp');
  await expect(page.getByRole('switch', { name: '启用 MCP 服务', exact: true })).toBeEnabled();
  await openLegacyMcpSettings(page);
}

async function saveRemote(page: Page, values: Record<string, unknown>, configVersion: number) {
  return page.evaluate(
    async (input) => {
      const csrf = await (await fetch('/api/security/csrf')).json();
      const response = await fetch('/api/platform/mcp/config', {
        method: 'PUT',
        headers: { 'content-type': 'application/json', 'x-csrf-token': csrf.token },
        body: JSON.stringify(input),
      });
      if (!response.ok) throw Error('Fixture configuration update failed: ' + response.status);
      return (await response.json()) as FeatureView;
    },
    { values, configVersion },
  );
}

test('shows authentication switches and retains separate feature drafts', async ({
  page,
}, info) => {
  await openMcp(page);
  const saved = await mcp(page);
  const oauth = page.getByRole('switch', { name: '启用 OAuth 连接', exact: true });
  const apiKey = page.getByRole('switch', { name: '启用 API Key 连接', exact: true });
  await expect(oauth).toBeVisible();
  await expect(apiKey).toBeVisible();
  const prefixes = page.getByLabel('允许访问的目录', { exact: true });
  await expect(prefixes).toHaveValue((saved.config.allowedPrefixes as string[]).join('\n'));
  await prefixes.fill('00-Inbox\n我的草稿目录');
  const initialApiKey = await apiKey.getAttribute('aria-checked');
  await apiKey.click();
  const form = page.locator('.mcp-config-form'),
    addressRow = page.getByLabel('外部网页地址', { exact: true }).locator('..');
  expect((await addressRow.boundingBox())!.width).toBeGreaterThan(
    (await form.boundingBox())!.width * 0.9,
  );
  await page.screenshot({ path: info.outputPath('mcp-config-form.png'), animations: 'disabled' });
  await openFeatureSettings(page, 'Git 版本管理');
  await page.getByLabel('提交作者', { exact: true }).fill('尚未保存的作者');
  await openFeatureSettings(page, 'MCP 服务');
  await expect(prefixes).toHaveValue('00-Inbox\n我的草稿目录');
  await expect(apiKey).toHaveAttribute('aria-checked', initialApiKey === 'true' ? 'false' : 'true');
  await openFeatureSettings(page, 'Git 版本管理');
  await expect(page.getByLabel('提交作者', { exact: true })).toHaveValue('尚未保存的作者');
  expect(await page.evaluate(() => document.documentElement.scrollWidth <= innerWidth)).toBe(true);
});

test('preserves input on remote changes, requires explicit reload and saves against the new baseline', async ({
  page,
}) => {
  await openMcp(page);
  const initial = await mcp(page);
  try {
    const prefixes = page.getByLabel('允许访问的目录', { exact: true });
    await prefixes.fill('00-Inbox\n未保存的目录');
    const remote = await saveRemote(
      page,
      { readOnly: !initial.config.readOnly },
      initial.configVersion,
    );
    await expect(page.getByText('MCP 配置已在其他位置更新。', { exact: true })).toBeVisible();
    await expect(prefixes).toHaveValue('00-Inbox\n未保存的目录');
    await expect(page.getByRole('button', { name: '保存 MCP 配置', exact: true })).toBeDisabled();
    await page.getByRole('button', { name: '重新载入已保存配置', exact: true }).click();
    await page.getByRole('button', { name: '继续编辑', exact: true }).click();
    await expect(prefixes).toHaveValue('00-Inbox\n未保存的目录');
    await page.getByRole('button', { name: '重新载入已保存配置', exact: true }).click();
    await page.getByRole('button', { name: '重新载入', exact: true }).click();
    await expect(prefixes).toHaveValue((remote.config.allowedPrefixes as string[]).join('\n'));
    await expect(page.getByText('MCP 配置已在其他位置更新。', { exact: true })).toHaveCount(0);
    await prefixes.fill('00-Inbox\nREADME.md');
    const request = page.waitForRequest(
      (r) => r.url().endsWith('/api/platform/mcp/config') && r.method() === 'PUT',
    );
    await page.getByRole('button', { name: '保存 MCP 配置', exact: true }).click();
    const payload = (await request).postDataJSON();
    expect(payload.values.allowedPrefixes).toEqual(['00-Inbox', 'README.md']);
    expect(payload.configVersion).toBe(remote.configVersion);
    await expect(page.locator('.mcp-config-footer [role="status"]')).toContainText('MCP 配置已保存。');
    await expect(page.getByText('MCP 配置已在其他位置更新。', { exact: true })).toHaveCount(0);
    expect((await mcp(page)).config.allowedPrefixes).toEqual(['00-Inbox', 'README.md']);
  } finally {
    const current = await mcp(page);
    await saveRemote(page, initial.config, current.configVersion);
  }
});

test('confirms a saved MCP configuration after the response is interrupted', async ({ page }) => {
  await openMcp(page);
  const before = await mcp(page);
  const address = 'https://mcp-recovery.example.invalid';
  const endpoint = '**/api/platform/mcp/config';
  await page.getByLabel('外部网页地址', { exact: true }).fill(address);
  try {
    await page.route(endpoint, async (route) => {
      const response = await route.fetch();
      expect(response.ok()).toBe(true);
      await route.abort('timedout');
    }, { times: 1 });
    await page.getByRole('button', { name: '保存 MCP 配置', exact: true }).click();
    await expect(page.locator('.mcp-config-footer [role="status"]')).toHaveText('MCP 配置已保存。');
    const saved = await mcp(page);
    expect(saved.config.externalWebOrigin).toBe(address);
    expect(saved.configVersion).toBe(before.configVersion + 1);

    const draftAddress = 'https://mcp-pending.example.invalid';
    const input = page.getByLabel('外部网页地址', { exact: true });
    await input.fill(draftAddress);
    await page.route(endpoint, (route) => route.abort('timedout'), { times: 1 });
    await page.getByRole('button', { name: '保存 MCP 配置', exact: true }).click();
    await expect(page.getByRole('alert').filter({ hasText: '暂时无法确认配置是否保存' })).toBeVisible();
    await expect(input).toHaveValue(draftAddress);
    expect((await mcp(page)).configVersion).toBe(saved.configVersion);
  } finally {
    await page.unroute(endpoint);
    const current = await mcp(page);
    await saveRemote(page, before.config, current.configVersion);
  }
});

test('selects full-library autonomous organization while archive, index and public disclosure stay independent',async({page})=>{
  await openMcp(page);
  const saved=await mcp(page);
  const knowledge=page.locator('.domain-card[aria-label="知识库权限"]');
  const blog=page.locator('.domain-card[aria-label="博客权限"]');
  await expect(knowledge).toBeVisible();
  await knowledge.locator('summary').click();
  const archive=knowledge.getByRole('checkbox',{name:'归档',exact:true});
  const index=knowledge.getByRole('checkbox',{name:'维护索引',exact:true});
  const archived=await archive.isChecked(),indexed=await index.isChecked();
  const published=await blog.getByRole('switch',{name:'启用博客权限',exact:true}).getAttribute('aria-checked');
  await page.getByRole('combobox',{name:'知识库能力预设',exact:true}).press('ArrowDown');
  await page.locator('.ant-select-item-option').filter({hasText:/^自主整理$/}).click();
  await page.getByRole('combobox',{name:'知识库资源范围',exact:true}).press('ArrowDown');
  await page.locator('.ant-select-item-option').filter({hasText:/^整个知识库$/}).click();
  await expect(knowledge.getByRole('checkbox',{name:'读取',exact:true})).toBeChecked();
  await expect(knowledge.getByRole('checkbox',{name:'内容编辑',exact:true})).toBeChecked();
  await expect(knowledge.getByRole('checkbox',{name:'自主整理',exact:true})).toBeChecked();
  expect(await archive.isChecked()).toBe(archived);
  expect(await index.isChecked()).toBe(indexed);
  await expect(blog.getByRole('switch',{name:'启用博客权限',exact:true})).toHaveAttribute('aria-checked',published!);
  expect((await mcp(page)).config).toEqual(saved.config);
  await expect(page.locator('.mcp-config-footer')).toContainText('未保存');
});

test('upgrades an existing domain policy with a disabled To Doo card and saves only explicit task access', async ({ page }) => {
  await openMcp(page);
  const initial = await mcp(page);
  const inventory = await (await page.request.get('/api/platform/mcp/permissions')).json();
  const oldPolicy = structuredClone(inventory.policy);
  delete oldPolicy.domains['to-doo'];
  try {
    await saveRemote(page, { ...initial.config, permissionPolicy: oldPolicy }, initial.configVersion);
    await openMcp(page);
    const card = page.locator('.domain-card[aria-label="To Doo权限"]');
    await expect(card).toBeVisible();
    const enabled = card.getByRole('switch', { name: '启用To Doo权限', exact: true });
    await expect(enabled).toHaveAttribute('aria-checked', 'false');
    expect((await mcp(page)).config.permissionPolicy).toEqual(oldPolicy);
    await enabled.click();
    await card.locator('summary').filter({ hasText: /^任务能力$/ }).click();
    await card.getByText('读取', { exact: true }).click();
    await expect(card.getByRole('checkbox', { name: '读取', exact: true })).toBeChecked();
    const saved = page.waitForResponse(response =>
      new URL(response.url()).pathname === '/api/platform/mcp/config' &&
      response.request().method() === 'PUT');
    await page.getByRole('button', { name: '保存 MCP 配置', exact: true }).click();
    expect((await saved).ok()).toBe(true);
    const policy = (await mcp(page)).config.permissionPolicy as typeof oldPolicy;
    expect(policy.domains['to-doo']).toMatchObject({ enabled: true, actions: ['read'] });
    expect(policy.domains.knowledge).toEqual(oldPolicy.domains.knowledge);
    expect(policy.domains.blog).toEqual(oldPolicy.domains.blog);
  } finally {
    const current = await mcp(page);
    await saveRemote(page, initial.config, current.configVersion);
  }
});

test('keeps new share and management grants opt-in and saves independent draft access', async ({ page }) => {
  await openMcp(page);
  const initial = await mcp(page);
  const inventory = await (await page.request.get('/api/platform/mcp/permissions')).json();
  const policy = structuredClone(inventory.policy);
  policy.domains.knowledge.enabled = true;
  policy.domains.knowledge.actions = ['read'];
  policy.domains.blog.enabled = true;
  policy.domains.blog.actions = ['read', 'publish'];
  policy.domains['to-doo'].enabled = true;
  policy.domains['to-doo'].actions = ['read', 'write'];
  try {
    await saveRemote(page, { ...initial.config, permissionPolicy: policy }, initial.configVersion);
    await openMcp(page);
    const knowledge = page.locator('.domain-card[aria-label="知识库权限"]');
    const blog = page.locator('.domain-card[aria-label="博客权限"]');
    const tasks = page.locator('.domain-card[aria-label="To Doo权限"]');
    await knowledge.locator('summary').click();
    await tasks.locator('summary').click();
    for (const [card, label] of [[knowledge, '分享管理'], [knowledge, '资料维护'], [blog, '编辑草稿'], [blog, '站点与文章管理'], [tasks, '导出与分享'], [tasks, '外部连接与设备']] as const)
      await expect(card.getByRole('checkbox', { name: label, exact: true })).not.toBeChecked();
    expect((await mcp(page)).config.permissionPolicy).toEqual(policy);
    await blog.getByText('编辑草稿', { exact: true }).click();
    await blog.getByText('公开发布', { exact: true }).click();
    await knowledge.getByText('分享管理', { exact: true }).click();
    await tasks.getByText('导出与分享', { exact: true }).click();
    const saved = page.waitForResponse(response => new URL(response.url()).pathname === '/api/platform/mcp/config' && response.request().method() === 'PUT');
    await page.getByRole('button', { name: '保存 MCP 配置', exact: true }).click();
    expect((await saved).ok()).toBe(true);
    const actual = (await mcp(page)).config.permissionPolicy as typeof policy;
    expect(actual.domains.blog.actions.sort()).toEqual(['read', 'write']);
    expect(actual.domains.knowledge.actions.sort()).toEqual(['read', 'share']);
    expect(actual.domains['to-doo'].actions.sort()).toEqual(['read', 'share', 'write']);
  } finally {
    const current = await mcp(page);
    await saveRemote(page, initial.config, current.configVersion);
  }
});
