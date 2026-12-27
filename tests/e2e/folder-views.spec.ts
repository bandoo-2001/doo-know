import { test, expect } from '../support/browser-test';
import { mkdir, readFile, writeFile, rm } from 'node:fs/promises';
import { join } from 'node:path';

test('structured note views preserve Markdown and publishing remains opt-in', async ({
  page,
  context,
  request,
}, info) => {
  await context.addCookies(JSON.parse(await readFile('.local/e2e-cookies.json', 'utf8')));
  const root = JSON.parse(await readFile('.local/e2e-config.json', 'utf8')).knowledgeRoot;
  const folder = '00-Inbox/views-' + crypto.randomUUID(),
    dir = join(root, folder);
  await mkdir(dir);
  try {
    const note = join(dir, '读书.md');
    await writeFile(note, '---\nstatus: 在读\nauthor: 示例甲\ntags: [文学]\n---\n# 保留正文\n');
    await writeFile(
      join(dir, 'index.html'),
      '<h1>公开首页</h1><script>document.body.textContent="unsafe"</script>',
    );
    await page.goto('/?folder=' + encodeURIComponent(folder));
    const mode = page.getByLabel('文件夹视图', { exact: true });
    await mode.selectOption('table');
    const view = page.getByLabel('结构化笔记', { exact: true });
    await expect(view.getByText('示例甲', { exact: true })).toBeVisible();
    await view.getByRole('button', { name: '编辑属性' }).click();
    const modal = page.getByRole('dialog');
    await modal.getByLabel('状态', { exact: true }).fill('已读');
    await modal.getByLabel('新属性名称').fill('评分');
    await modal.getByLabel('新属性类型').selectOption('number');
    await modal.getByRole('button', { name: '添加属性' }).click();
    await modal.getByLabel('评分', { exact: true }).fill('5');
    await modal.getByRole('button', { name: '保存属性' }).click();
    await expect(view.getByText('已读', { exact: true })).toBeVisible();
    expect(await readFile(note, 'utf8')).toContain('tags: [文学]\n"评分": 5\n---\n# 保留正文\n');
    await page.screenshot({ scale: 'css', path: info.outputPath('properties.png') });
    await mode.selectOption('calendar');
    await expect(view.locator('.month button')).toHaveText('读书.md');
    await mode.selectOption('board');
    await expect(view.getByRole('heading', { name: '已读 · 1' })).toBeVisible();
    await mode.selectOption('cards');
    await expect(view.locator('article')).toHaveCount(1);
    await page.reload();
    await expect(mode).toHaveValue('cards');
    await page.getByRole('button', { name: '发布目录资源', exact: true }).click();
    await expect(modal.getByText('index.html', { exact: true })).toBeVisible();
    await expect(modal.getByText('读书.md', { exact: true })).toHaveCount(0);
    const slug = 'demo-' + crypto.randomUUID();
    await modal.getByLabel('访问路径', { exact: true }).fill(slug);
    const publish = modal.getByRole('button', { name: '确认发布' });
    await expect(publish).toBeDisabled();
    await modal.getByRole('checkbox', { name: /同意公开/ }).check();
    await page.screenshot({ scale: 'css', path: info.outputPath('publish.png') });
    await publish.click();
    const link = modal.locator('.publication a');
    await expect(link).toBeVisible();
    const url = await link.getAttribute('href');
    expect(url).toContain(slug);
    const visitor = await context.browser()!.newPage();
    try {
      await visitor.goto(url!);
      await expect(visitor.locator('h1')).toHaveText('公开首页');
    } finally {
      await visitor.close();
    }
    await modal.getByRole('button', { name: '停止发布' }).click();
    await page.getByRole('button', { name: '确认停止发布' }).click();
    await expect(link).toHaveCount(0);
    expect((await request.get(url!)).status()).toBe(404);
    expect(await page.evaluate(() => document.documentElement.scrollWidth <= innerWidth)).toBe(
      true,
    );
  } finally {
    await rm(dir, { recursive: true, force: true });
  }
});

test('folder search reaches later pages, retains settings and splits multi-tag lanes', async ({
  page,
  context,
}) => {
  await context.addCookies(JSON.parse(await readFile('.local/e2e-cookies.json', 'utf8')));
  const root = JSON.parse(await readFile('.local/e2e-config.json', 'utf8')).knowledgeRoot;
  const folder = '00-Inbox/structured-' + crypto.randomUUID(),
    dir = join(root, folder);
  await mkdir(dir);
  try {
    for (let i = 1; i <= 201; i++) {
      await writeFile(
        join(dir, 'note-' + i + '.md'),
        i === 201
          ? '---\ntags: [阅读, 历史, 阅读]\nauthor: 最后一篇\nstatus: 在读\ndate: 2025-02-03\n---\n# 末尾'
          : '# 普通笔记',
      );
    }
    await page.goto('/?folder=' + encodeURIComponent(folder));
    const view = page.getByLabel('结构化笔记', { exact: true }),
      mode = page.getByLabel('文件夹视图');
    await mode.selectOption('table');
    await expect(view.getByRole('button', { name: '加载更多' })).toBeVisible();
    await view.getByLabel('筛选笔记属性').fill('最后一篇');
    await expect(view.getByText('note-201.md', { exact: true })).toBeVisible();
    await view.locator('summary').click();
    await view.getByRole('checkbox', { name: '标签' }).uncheck();
    await view.getByLabel('属性排序').selectOption('author');
    await view.getByRole('button', { name: '编辑属性' }).click();
    const modal = page.getByRole('dialog');
    await modal.getByLabel('状态', { exact: true }).fill('已读');
    await modal.getByRole('button', { name: '保存属性' }).click();
    await expect(view.getByText('已读', { exact: true })).toBeVisible();
    await mode.selectOption('calendar');
    await view.getByLabel('日历日期字段').selectOption('date');
    await view.getByLabel('跳转月份').fill('2025-02');
    await expect(view.locator('.month button')).toHaveText('note-201.md');
    await mode.selectOption('board');
    await view.getByLabel('按属性分组').selectOption('tags');
    await expect(view.locator('.lane h3')).toHaveText(['阅读 · 1', '历史 · 1']);
    await page.reload();
    await expect(view.getByLabel('按属性分组')).toHaveValue('tags');
    await expect(view.getByLabel('属性排序')).toHaveValue('author');
    await expect(view.getByLabel('筛选笔记属性')).toHaveValue('');
    await mode.selectOption('table');
    await expect(view.getByRole('columnheader', { name: '标签' })).toHaveCount(0);
    await mode.selectOption('calendar');
    await expect(view.getByLabel('日历日期字段')).toHaveValue('date');
  } finally {
    await rm(dir, { recursive: true, force: true });
  }
});

test('only real landing pages can be copied and file links stay searchable', async ({
  page,
  context,
  request,
}) => {
  await context.addCookies(JSON.parse(await readFile('.local/e2e-cookies.json', 'utf8')));
  const root = JSON.parse(await readFile('.local/e2e-config.json', 'utf8')).knowledgeRoot;
  const folder = '00-Inbox/assets-' + crypto.randomUUID(),
    dir = join(root, folder);
  await mkdir(dir);
  try {
    await writeFile(join(dir, '报告 #2.txt'), 'contents');
    await writeFile(join(dir, 'other.txt'), 'other');
    await page.goto('/?folder=' + encodeURIComponent(folder));
    await page.getByRole('button', { name: '发布目录资源', exact: true }).click();
    const modal = page.getByRole('dialog');
    await modal.getByLabel('访问路径', { exact: true }).fill('direct-' + crypto.randomUUID());
    await modal.getByLabel('发布有效期').selectOption({ label: '7 天' });
    await modal.getByRole('checkbox', { name: /同意公开/ }).check();
    await modal.getByRole('button', { name: '确认发布' }).click();
    await expect(modal.locator('.publication .kind')).toHaveText('仅文件直链');
    await expect(modal.locator('.publication small')).toContainText('到期');
    await expect(modal.getByRole('button', { name: '复制目录地址' })).toHaveCount(0);
    await modal.getByLabel('查找资源文件').fill('报告');
    const links = modal.locator('.files a');
    await expect(links).toHaveCount(1);
    const url = await links.first().getAttribute('href');
    expect(await (await request.get(url!)).text()).toBe('contents');
    await modal.getByRole('button', { name: '停止发布' }).click();
    await page.getByRole('button', { name: '确认停止发布' }).click();
    await expect(modal.locator('.publication')).toHaveCount(0);
    expect((await request.get(url!)).status()).toBe(404);
  } finally {
    await rm(dir, { recursive: true, force: true });
  }
});
