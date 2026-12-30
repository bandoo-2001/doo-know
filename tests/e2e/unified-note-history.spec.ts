import { execFileSync } from 'node:child_process';
import { readFile } from 'node:fs/promises';
import { join } from 'node:path';
import type { BrowserContext, Page } from '@playwright/test';
import { openFeatureSettings, setFeatureSwitch, showSidebar } from '../support/settings-navigation';
import { expandFolderPath } from '../support/notebook-tree';
import { clickNoteAction, selectGitHistoryVersion } from '../support/note-actions';
import { test, expect } from '../support/browser-test';

test.use({ sourceEditorPreference: true, actionTimeout: 15000 });

async function setupHistory(page: Page, context: BrowserContext) {
  await context.addCookies(JSON.parse(await readFile('.local/e2e-cookies.json', 'utf8')));
  await page.goto('/');
  await openFeatureSettings(page, 'Git 版本管理');
  await page.getByLabel('提交作者', { exact: true }).fill('History Fixture');
  await page.getByLabel('作者邮箱', { exact: true }).fill('history@example.invalid');
  const saveAuthor = page.getByRole('button', { name: '保存提交署名', exact: true });
  if (await saveAuthor.isEnabled()) {
    await saveAuthor.click();
    await expect(page.getByText('提交署名已保存。', { exact: true })).toBeVisible();
  }
  await setFeatureSwitch(page, 'Git 版本管理', true);
  const csrf = await (await page.request.get('/api/security/csrf')).json();
  const headers = { origin: new URL(page.url()).origin, 'x-csrf-token': csrf.token };
  const gitCall = async (kind: 'provider' | 'command', id: string, input = {}) => {
    const response = await page.request.post('/api/platform/git/actions', {
      headers,
      data: { kind, id, input },
    });
    expect(response.status()).toBe(200);
    return response.json();
  };
  if ((await gitCall('provider', 'git.status')).repository === 'missing')
    await gitCall('command', 'git.initialize', { requestId: crypto.randomUUID() });
  const original = '# 统一历史\n最初提交的正文\n';
  const committed = '# 统一历史\n最近提交的正文\n';
  const current = '# 统一历史\n当前未提交的正文\n';
  const created = await page.request.post('/api/notes', {
    headers,
    data: {
      folderPath: '00-Inbox',
      fileName: `统一历史-${crypto.randomUUID()}.md`,
      content: original,
      requestId: crypto.randomUUID(),
    },
  });
  expect(created.status()).toBe(201);
  let note = await created.json();
  const fixture = JSON.parse(await readFile('.local/e2e-config.json', 'utf8'));
  const git = (...args: string[]) =>
    execFileSync(
      'git',
      [
        '-C',
        fixture.knowledgeRoot,
        '-c',
        'user.name=History Fixture',
        '-c',
        'user.email=history@example.invalid',
        ...args,
      ],
      { encoding: 'utf8' },
    ).trim();
  const commit = (message: string) => {
    git('add', '--', note.relativePath);
    git('commit', '-m', message, '--', note.relativePath);
    return git('rev-parse', 'HEAD');
  };
  const first = commit('最初的里程碑');
  const save = async (content: string) => {
    const response = await page.request.put(`/api/notes/${note.id}`, {
      headers,
      data: { content, expectedModifiedAt: note.modifiedAt, requestId: crypto.randomUUID() },
    });
    expect(response.status()).toBe(200);
    note = await response.json();
  };
  await save(committed);
  const latest = commit('补全每周回顾');
  await save(current);
  await page.goto('/?note=' + note.id);
  await expect(page.locator('.cm-content')).toBeVisible({ timeout: 15000 });
  return {
    note,
    original,
    committed,
    current,
    first,
    latest,
    file: join(fixture.knowledgeRoot, note.relativePath),
  };
}

// Every intercepted write owns its real response through completion, including teardown.
// Discard only a successful receipt; an actual server failure must fail this test.
async function interceptGitRestoreReplies(page: Page, beforeFirst?: () => Promise<void>) {
  const requests: unknown[] = [];
  const completed: Promise<void>[] = [];
  await page.route('**/api/platform/git/actions', (route) => {
    const data = route.request().postDataJSON();
    if (data.id !== 'git.restore') return route.continue();
    const first = requests.length === 0;
    requests.push(data.input);
    const operation = (async () => {
      if (first) await beforeFirst?.();
      const response = await route.fetch();
      expect(response.status()).toBe(200);
      if (first) await route.abort('failed');
      else await route.fulfill({ response });
    })();
    completed.push(operation);
    return operation;
  });
  return { requests, completed };
}

test('一个历史入口区分保存记录和 Git 提交，明确对比基准并恢复选中提交', async ({
  page,
  context,
}, info) => {
  const fixture = await setupHistory(page, context);
  await page.getByRole('button', { name: '更多操作', exact: true }).click();
  await expect(page.getByRole('button', { name: 'Git 版本', exact: true })).toHaveCount(0);
  await page.getByRole('button', { name: '历史版本', exact: true }).click();
  const dialog = page.locator('.note-history-dialog');
  await expect(dialog.getByRole('tab', { name: '保存记录', exact: true })).toHaveAttribute(
    'aria-selected',
    'true',
  );
  await expect(dialog.locator('.git-diff-insert')).toContainText(['当前未提交的正文']);
  await dialog.getByRole('tab', { name: 'Git 提交', exact: true }).click();
  await expect(dialog.locator('.note-history-git-version')).toHaveCount(2, { timeout: 15000 });
  await expect(dialog).toContainText('History Fixture');
  await expect(dialog).toContainText('补全每周回顾');
  await expect(dialog).toContainText('本次提交变更');
  await expect(dialog.locator('.note-history-git-commit')).toContainText(
    fixture.latest.slice(0, 12),
  );
  await expect(dialog.locator('.git-diff-insert')).toContainText(['最近提交的正文'], {
    timeout: 15000,
  });
  await expect(dialog.locator('.git-diff-view')).not.toContainText('当前未提交的正文');
  await dialog.screenshot({ path: `.local/unified-note-history-${info.project.name}.png` });
  await selectGitHistoryVersion(page, -1);
  await expect(dialog.locator('.note-history-git-commit')).toContainText(
    fixture.first.slice(0, 12),
  );
  await dialog.getByRole('button', { name: '恢复此版本', exact: true }).click();
  expect(await readFile(fixture.file, 'utf8')).toBe(fixture.current);
  await dialog.getByRole('button', { name: '确认恢复笔记', exact: true }).click();
  await expect
    .poll(() => readFile(fixture.file, 'utf8'), { timeout: 15000 })
    .toBe(fixture.original);
  await expect(dialog.getByRole('button', { name: '确认恢复笔记', exact: true })).toBeHidden();
  await dialog.getByRole('tab', { name: '保存记录', exact: true }).click();
  await expect(dialog.locator('.note-history-version')).toHaveCount(3);
  await dialog.getByRole('button', { name: '关闭', exact: true }).click();
});

test('未知 Git 恢复结果锁定来源与目标，核对复用原请求并保留未保存草稿', async ({
  page,
  context,
}) => {
  // Both the original write and its receipt check run real Git operations.
  test.setTimeout(90000);
  const fixture = await setupHistory(page, context);
  await page.locator('.cm-content').fill('# 本地草稿\n不要丢失的输入\n');
  await clickNoteAction(page, '历史版本');
  const dialog = page.locator('.note-history-dialog');
  await dialog.getByRole('tab', { name: 'Git 提交', exact: true }).click();
  await expect(dialog.locator('.note-history-git-version')).toHaveCount(2, { timeout: 15000 });
  await expect(dialog.locator('.git-diff-insert')).toContainText(['最近提交的正文'], {
    timeout: 15000,
  });
  await selectGitHistoryVersion(page, -1);
  await expect(dialog.locator('.note-history-git-commit')).toContainText(
    fixture.first.slice(0, 12),
  );
  const { requests, completed } = await interceptGitRestoreReplies(page);
  try {
    await dialog.getByRole('button', { name: '恢复此版本', exact: true }).click();
    await dialog.getByRole('button', { name: '确认恢复笔记', exact: true }).click();
    await expect.poll(() => requests.length).toBe(1);
    await completed[0];
    await expect(dialog.getByRole('button', { name: '核对恢复结果', exact: true })).toBeVisible();
    await expect(dialog.getByRole('tab', { name: '保存记录', exact: true })).toBeDisabled();
    await expect(dialog.locator('.note-history-git-version').first()).toBeDisabled();
    await dialog.getByRole('button', { name: '核对恢复结果', exact: true }).click();
    await expect
      .poll(() => readFile(fixture.file, 'utf8'), { timeout: 15000 })
      .toBe(fixture.original);
    await expect.poll(() => requests.length).toBe(2);
    await completed[1];
    expect(requests[1]).toEqual(requests[0]);
    await expect(page.locator('.cm-content')).toContainText('不要丢失的输入');
    await dialog.getByRole('tab', { name: '保存记录', exact: true }).click();
    await expect(dialog.locator('.note-history-version')).toHaveCount(3);
    await dialog.getByRole('button', { name: '关闭', exact: true }).click();
  } finally {
    await page.unrouteAll({ behavior: 'wait' });
  }
});

test('停用 Git 后保存记录仍可使用，且不会调用 Git 历史接口', async ({ page, context }) => {
  const fixture = await setupHistory(page, context);
  const csrf = await (await page.request.get('/api/security/csrf')).json();
  const disabled = await page.request.put('/api/platform/git/enabled', {
    data: { enabled: false },
    headers: { origin: new URL(page.url()).origin, 'x-csrf-token': csrf.token },
  });
  expect(disabled.status()).toBe(200);
  let gitReads = 0;
  page.on('request', (request) => {
    if (
      request.method() === 'POST' &&
      request.url().endsWith('/api/platform/git/actions') &&
      ['git.history', 'git.diff'].includes(request.postDataJSON()?.id)
    )
      gitReads++;
  });
  await page.reload();
  await expect(page.locator('.cm-content')).toBeVisible({ timeout: 15000 });
  await clickNoteAction(page, '历史版本');
  const dialog = page.locator('.note-history-dialog');
  await expect(dialog.getByRole('tab', { name: '保存记录', exact: true })).toBeVisible();
  await expect(dialog.getByRole('tab', { name: 'Git 提交', exact: true })).toHaveCount(0);
  await expect(dialog.locator('.git-diff-insert')).toContainText(['当前未提交的正文']);
  expect(gitReads).toBe(0);
  expect(await readFile(fixture.file, 'utf8')).toBe(fixture.current);
});

test('Git 恢复期间与结果待核对时阻止外层导航，核对后才允许后退', async ({ page, context }) => {
  test.setTimeout(90000);
  const fixture = await setupHistory(page, context);
  // Build a real same-document history entry whose preceding route clears note.
  await page.goto('/');
  await showSidebar(page);
  await expandFolderPath(page, '00-Inbox');
  await page
    .locator('.tree-select')
    .and(page.getByTitle(fixture.note.relativePath, { exact: true }))
    .click();
  await expect(page.locator('.cm-content')).toBeVisible();
  const originalURL = page.url();
  await clickNoteAction(page, '历史版本');
  const dialog = page.locator('.note-history-dialog');
  await dialog.getByRole('tab', { name: 'Git 提交', exact: true }).click();
  await selectGitHistoryVersion(page, -1);
  await expect(dialog.locator('.note-history-git-commit')).toContainText(
    fixture.first.slice(0, 12),
  );
  let release!: () => void;
  const gate = new Promise<void>((resolve) => {
    release = resolve;
  });
  const { requests, completed } = await interceptGitRestoreReplies(page, () => gate);
  const protectedUnload = () =>
    page.evaluate(() => {
      const event = new Event('beforeunload', { cancelable: true });
      window.dispatchEvent(event);
      return event.defaultPrevented;
    });
  try {
    await dialog.getByRole('button', { name: '恢复此版本', exact: true }).click();
    await dialog.getByRole('button', { name: '确认恢复笔记', exact: true }).click();
    await expect.poll(() => requests.length).toBe(1);
    await page.goBack();
    await expect(page).toHaveURL(originalURL);
    await expect(dialog).toBeVisible();
    expect(await protectedUnload()).toBe(true);
    release();
    await completed[0];
    await expect(dialog.getByRole('button', { name: '核对恢复结果', exact: true })).toBeVisible();
    await page.goBack();
    await expect(page).toHaveURL(originalURL);
    await expect(dialog).toBeVisible();
    expect(await protectedUnload()).toBe(true);
    const warning = page.waitForEvent('dialog');
    const reload = page.evaluate(() => location.reload());
    const unloadDialog = await warning;
    expect(unloadDialog.type()).toBe('beforeunload');
    await unloadDialog.dismiss();
    await reload;
    await expect(page).toHaveURL(originalURL);
    await expect(dialog.getByRole('button', { name: '核对恢复结果', exact: true })).toBeVisible();
    // Exercise an outer application action independently of the modal's pointer mask.
    await page
      .locator('.workspace-footer button[title="项目空间"]')
      .evaluate((button: HTMLButtonElement) => button.click());
    await expect(page).toHaveURL(originalURL);
    await expect(dialog.getByRole('button', { name: '核对恢复结果', exact: true })).toBeVisible();
    await dialog.getByRole('button', { name: '核对恢复结果', exact: true }).click();
    await expect.poll(() => requests.length).toBe(2);
    await completed[1];
    expect(requests[1]).toEqual(requests[0]);
    await expect(dialog.getByRole('button', { name: '核对恢复结果', exact: true })).toBeHidden();
    await expect(page.locator('.cm-content')).toContainText('最初提交的正文');
    expect(await protectedUnload()).toBe(false);
    await dialog.getByRole('button', { name: '关闭', exact: true }).click();
    await page.goBack();
    await expect(page).toHaveURL(new URL('/', originalURL).href);
    await expect(dialog).toBeHidden();
    await expect(page.locator('.cm-content')).toBeHidden();
    expect(await readFile(fixture.file, 'utf8')).toBe(fixture.original);
  } finally {
    release();
    await page.unrouteAll({ behavior: 'wait' });
  }
});
