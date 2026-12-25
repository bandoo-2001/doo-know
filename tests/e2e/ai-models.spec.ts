import { readFile } from 'node:fs/promises';
import { createServer } from 'node:http';
import { test, expect } from '../support/browser-test';
import { aiVendors } from '../../shared/ai-contracts';

test('entering a key selects a usable model and refresh preserves edits, credentials and defaults', async ({
  page,
  context,
}, info) => {
  const requests: string[] = [];
  let refresh = false,
    denied = false;
  const server = createServer(async (req, res) => {
    requests.push(req.url ?? '');
    if (denied || req.headers.authorization !== 'Bearer synthetic-model-list') {
      res.writeHead(401);
      res.end('unauthorized');
      return;
    }
    if (req.url === '/v1/models') {
      res.writeHead(200, { 'content-type': 'application/json' });
      res.end(
        JSON.stringify({
          data: [
            {
              id: 'gpt-5-mini',
              pricing: { unit: 'per_million_tokens', currency: 'USD', input: 0.25, output: 2 },
            },
            { id: 'gpt-4o-mini' },
            { id: 'vector-embedding' },
            { id: 'vision-model', input_modalities: ['text', 'image'] },
            { id: 'extra-model' },
            ...(refresh ? [{ id: 'new-model' }] : []),
          ],
        }),
      );
      return;
    }
    res.writeHead(404);
    res.end();
  });
  await new Promise<void>((ok) => server.listen(0, '127.0.0.1', ok));
  try {
    const url = 'http://127.0.0.1:' + (server.address() as { port: number }).port + '/v1';
    await context.addCookies(JSON.parse(await readFile('.local/e2e-cookies.json', 'utf8')));
    await page.goto('/?view=settings&section=ai');
    const settings = page.locator('.ai-prefs');
    await settings.getByRole('button', { name: '添加连接' }).click();
    await settings.getByLabel('服务商').selectOption('responses');
    await expect(settings.getByLabel('基础地址')).toHaveValue('https://api.openai.com/v1');
    await settings.getByLabel('基础地址').fill(url);
    await settings.getByLabel('API Key', { exact: true }).fill('synthetic-model-list');
    await expect(settings.getByText(/已获取 4 个模型/)).toBeVisible();
    await expect(settings.getByLabel('选取 gpt-5-mini')).toBeChecked();
    const current = await (await page.request.get('/api/ai/settings')).json();
    await expect(settings.getByLabel('默认问答模型')).toHaveValue(
      current.preferences.roles.chat ? '' : 'gpt-5-mini',
    );
    await page.screenshot({ path: info.outputPath('recommended.png'), scale: 'css' });
    await expect(settings.getByText('vector-embedding')).toHaveCount(0);
    await settings.getByLabel('筛选能力').selectOption('vision');
    await expect(settings.getByLabel('选取 extra-model')).toHaveCount(0);
    await settings.getByLabel('筛选能力').selectOption('');
    await settings.getByLabel('搜索模型').fill('gpt-');
    await settings.getByRole('button', { name: '批量添加 1 个' }).click();
    await settings.getByLabel('默认问答模型').selectOption('gpt-4o-mini');
    await settings.getByLabel('美元折算系数').fill('7.2');
    await settings.getByRole('button', { name: '编辑名称和单价' }).click();
    await expect(settings.getByLabel('输入单价').first()).toHaveValue('1.8');
    await settings.getByLabel('输入单价').first().fill('6.5');
    await settings.getByLabel('显示名称').first().fill('我的模型');
    expect(await settings.evaluate((el) => el.scrollWidth - el.clientWidth)).toBeLessThan(2);
    await settings.getByRole('button', { name: '保存并启用' }).click();
    await expect(settings).toContainText('已保存连接');
    expect(requests).toEqual(['/v1/models']);
    const state = await (await page.request.get('/api/ai/settings')).json();
    expect(JSON.stringify(state)).not.toContain('synthetic-model-list');
    const saved = state.connections.find((c: { baseUrl: string }) => c.baseUrl === url);
    expect(saved.remoteAllowed).toBe(true);
    expect(saved.models).toHaveLength(2);
    expect(saved.keySet).toBe(true);
    expect(state.preferences.roles.chat).toBe(saved.id + '/gpt-4o-mini');
    await page.goto('/');
    await page.getByRole('button', { name: '打开助手提问' }).click();
    await expect(page.getByLabel('回答模型', { exact: true })).toHaveValue(
      saved.id + '/gpt-4o-mini',
    );
    await page.goto('/?view=settings&section=ai');
    refresh = true;
    const connection = settings.locator('.connection').filter({ hasText: url });
    await connection.getByRole('button', { name: '刷新模型' }).click();
    await expect(settings.getByText(/已获取 5 个模型/)).toBeVisible();
    await expect(settings.getByLabel('API Key', { exact: true })).toHaveValue('');
    await expect(settings.locator('em').filter({ hasText: '新增' })).toHaveCount(1);
    await settings.getByRole('button', { name: '编辑名称和单价' }).click();
    await expect(settings.getByLabel('显示名称').first()).toHaveValue('我的模型');
    await expect(settings.getByLabel('输入单价').first()).toHaveValue('6.5');
    await expect(settings.getByLabel('默认问答模型')).toHaveValue('gpt-4o-mini');
    await page.screenshot({ path: info.outputPath('catalog.png'), fullPage: true, scale: 'css' });
    denied = true;
    await settings.getByRole('button', { name: '刷新模型' }).click();
    await expect(settings.getByRole('alert')).toContainText('拒绝');
    await expect(settings.getByText(/已获取 \d+ 个模型/)).toHaveCount(0);
    await expect(settings.getByLabel('输入单价').first()).toHaveValue('6.5');
    await settings.getByRole('button', { name: '取消', exact: true }).click();
    await settings.getByRole('button', { name: '添加连接' }).click();
    await settings.getByLabel('服务商').selectOption('compatible');
    await settings.getByLabel('基础地址').fill(url);
    await settings.getByLabel('API Key', { exact: true }).fill('synthetic-model-list');
    await expect(settings.getByRole('alert')).toContainText('拒绝');
    await settings.getByRole('button', { name: '添加模型' }).click();
    await settings.getByLabel('模型 ID', { exact: true }).fill('manual-model');
    await settings.getByRole('button', { name: '仅保存，不启用' }).click();
    await expect(settings).toContainText('已保存连接');
    const after = await (await page.request.get('/api/ai/settings')).json();
    expect(after.connections.at(-1).models[0].name).toBe('manual-model');
    expect(after.preferences.roles.chat).toBe(saved.id + '/gpt-4o-mini');
  } finally {
    server.closeAllConnections();
    await new Promise<void>((ok) => server.close(() => ok()));
  }
});

test('cloud presets need only a key and do not reuse it after a provider change', async ({
  page,
  context,
}) => {
  await context.addCookies(JSON.parse(await readFile('.local/e2e-cookies.json', 'utf8')));
  const reads: { provider: string; baseUrl: string; apiKey: string }[] = [];
  let missing = false;
  await page.route('**/api/ai/models', (route) => {
    const request = route.request().postDataJSON();
    reads.push(request);
    const name = request.provider + '-text';
    return route.fulfill({
      json: {
        items: missing ? [] : [{ name, label: name, capabilities: ['text'] }],
        filtered: 0,
        partial: false,
        recommended: missing ? undefined : name,
      },
    });
  });
  await page.goto('/?view=settings&section=ai');
  const settings = page.locator('.ai-prefs');
  await settings.getByRole('button', { name: '添加连接' }).click();
  const key = settings.getByLabel('API Key', { exact: true });
  const vendor = settings.getByRole('combobox', { name: '服务商', exact: true });
  const presets = Object.entries(aiVendors).filter(([, [, url]]) => url.startsWith('https:'));
  for (const [provider, [, baseUrl]] of presets) {
    await vendor.selectOption(provider);
    await expect(key).toHaveValue('');
    await expect(settings.getByLabel('基础地址')).toHaveValue(baseUrl);
    const apiKey = 'fixture-' + provider;
    await key.fill(apiKey);
    await expect(settings.getByLabel('选取 ' + provider + '-text')).toBeChecked();
    await expect(settings.getByRole('button', { name: '保存并启用' })).toBeEnabled();
    expect(reads.at(-1)).toMatchObject({ provider, baseUrl, apiKey });
  }
  expect(reads).toHaveLength(presets.length);
  missing = true;
  await vendor.selectOption('qwen');
  await key.fill('fixture-unsupported');
  await expect(settings.getByText(/访问权限尚未验证/)).toBeVisible();
  await settings.getByRole('button', { name: 'qwen-plus' }).click();
  await expect(settings.getByLabel('模型 ID', { exact: true })).toHaveValue('qwen-plus');
  await expect(settings.getByLabel('输入单价')).toHaveValue('0.8');
  await settings.getByRole('button', { name: '取消', exact: true }).click();
});
