import { expect, type Page } from '@playwright/test';

// Deliberately independent of the catalog: moving a tool to another app changes its bookmark.
const routes = {
  今日工作台: 'tool=today',
  统一收集箱: 'tool=inbox',
  排期与统计: 'app=to-doo&tool=planner',
  项目空间: 'app=projects',
  'Mini 数据库': 'app=database',
  跨目录笔记: 'tool=cross',
  阅读中心: 'app=reading',
  电子书与音视频: 'app=reading&tool=media',
  图片识别: 'app=library&tool=ocr',
  离线笔记: 'tool=offline',
  关系地图: 'app=graph&tool=relations',
  文档站: 'app=blog&tool=sites',
  轻应用: 'app=light-apps',
  资料中心: 'app=library',
  同步设置: 'tool=sync',
  公开范围: 'app=blog&tool=public',
} as const;
export type StudioRoute = keyof typeof routes;

export async function expectStudio(page: Page, name: StudioRoute, state = '已同步') {
  const expected = new URLSearchParams(routes[name]);
  await expect(page).toHaveURL(
    ({ searchParams }) =>
      searchParams.get('view') === 'apps' &&
      ['app', 'tool'].every((key) => searchParams.get(key) === expected.get(key)),
  );
  const studio = page.locator('.studio');
  await expect(studio.locator('.studio-head .status')).toHaveText(state);
  return studio;
}

export async function openStudio(page: Page, name: StudioRoute) {
  await page.goto('/?view=apps&' + routes[name]);
  return expectStudio(page, name);
}

export async function studioCommand(page: Page, name: StudioRoute) {
  // Shift also opens the picker while editing a draft.
  await page.keyboard.press('Control+Shift+k');
  const input = page.getByRole('combobox', { name: '统一搜索', exact: true });
  await input.fill(name);
  await expect(page.locator('#quick-results [role=option]').first()).toContainText('打开' + name);
  await input.press('Enter');
  await expect(input).toBeHidden();
}

export async function switchStudio(page: Page, name: StudioRoute) {
  await studioCommand(page, name);
  return expectStudio(page, name);
}
