import { expect, it } from 'vitest';
import {
  mobileFavorite,
  orderDesktopRail,
  saveDesktopRail,
  setMobileFavorite,
  workspaceApps,
  appCommands,
  initializeAppShortcuts,
  setAppPinned,
  pinnedApps,
} from '../apps/web/app-shortcuts';
import { readWorkspaceRoute } from '../apps/web/navigation';

function memory() {
  const values = new Map<string, string>();
  return {
    getItem: (key: string) => values.get(key) ?? null,
    setItem: (key: string, value: string) => {
      values.set(key, value);
    },
  };
}

it('retains pin order after reload and isolates each account', () => {
  const storage = memory();
  initializeAppShortcuts('first', storage);
  expect(pinnedApps.value).toEqual([]);
  expect(setAppPinned('to-doo', true)).toBe(true);
  setAppPinned('blog', true);
  setAppPinned('to-doo', true);
  initializeAppShortcuts('second', storage);
  expect(pinnedApps.value).toEqual([]);
  setAppPinned('blog', true);
  initializeAppShortcuts('first', storage);
  expect(pinnedApps.value).toEqual(['to-doo', 'blog']);
  setAppPinned('to-doo', false);
  initializeAppShortcuts('first', storage);
  expect(pinnedApps.value).toEqual(['blog']);
});

it('filters unknown and duplicate app IDs and ignores malformed stored values', () => {
  initializeAppShortcuts('owner', {
    ...memory(),
    getItem: () => '["blog","database","unknown","blog","library",null,"light-apps","to-doo"]',
  });
  expect(pinnedApps.value).toEqual(['blog', 'to-doo']);
  for (const value of ['{broken', '{}', 'null', '"blog"']) {
    initializeAppShortcuts('owner', { ...memory(), getItem: () => value });
    expect(pinnedApps.value).toEqual([]);
  }
});

it('allows session-only pins and reports when the browser cannot store preferences', () => {
  initializeAppShortcuts('owner', {
    getItem: () => {
      throw Error('blocked');
    },
    setItem: () => {
      throw Error('quota');
    },
  });
  expect(setAppPinned('blog', true)).toBe(false);
  expect(pinnedApps.value).toEqual(['blog']);
  initializeAppShortcuts('other', memory());
  expect(pinnedApps.value).toEqual([]);
});

it('isolates the compact tab from sidebar ordering and from other accounts', () => {
  const storage = memory();
  initializeAppShortcuts('a', storage);
  setAppPinned('reading', true);
  setAppPinned('graph', true);
  expect(saveDesktopRail(['app:graph', 'app:reading'])).toBe(true);
  setMobileFavorite('reading');
  initializeAppShortcuts('b', storage);
  expect(mobileFavorite.value).toBeUndefined();
  initializeAppShortcuts('a', storage);
  expect(pinnedApps.value).toEqual(['graph', 'reading']);
  expect(mobileFavorite.value).toBe('reading');
  setMobileFavorite();
  initializeAppShortcuts('a', storage);
  expect(mobileFavorite.value).toBeUndefined();
  expect(pinnedApps.value).toEqual(['graph', 'reading']);
});

it('resolves all six apps and their commands without interpreting cross-app parameters', () => {
  const read = (query: string) => readWorkspaceRoute('https://workspace.test/?view=apps&' + query);
  expect(new Set(workspaceApps.map((x) => x.id)).size).toBe(6);
  for (const { id } of workspaceApps) {
    expect(read('app=' + id).app).toBe(id);
    expect(appCommands.find((command) => command.id === 'app:' + id)?.destination.app).toBe(id);
  }
  expect(read('app=database&table=t&project=p&tool=public')).toEqual({ view: 'apps' });
  expect(read('app=light-apps&run=r&event=e&form=f')).toEqual({ view: 'apps' });
  expect(appCommands.map((item) => item.label)).not.toContain('Mini 数据库');
  expect(appCommands.map((item) => item.label)).not.toContain('轻应用');
  expect(read('app=projects&project=p&task=other&tool=planner')).toEqual({
    view: 'apps',
    app: 'projects',
    project: 'p',
  });
  expect(read('app=blog&tool=sites&site=s1&form=f1')).toEqual({
    view: 'apps',
    app: 'blog',
    tool: 'sites',
    site: 's1',
  });
  expect(read('app=blog&appSection=articles')).toEqual({
    view: 'apps',
    app: 'blog',
    appSection: 'articles',
  });
  expect(read('tool=today&site=s1')).toEqual({});
  expect(read('tool=inbox')).toEqual({ view: 'apps', tool: 'inbox' });
  expect(read('app=library&tool=ocr')).toEqual({ view: 'apps', tool: 'ocr' });
  for (const [query, libraryTab] of [
    ['', 'audit'],
    ['&tool=transfer', 'files'],
    ['&tool=storage', 'storage'],
  ]) {
    expect(read('app=library' + query)).toEqual({
      view: 'settings',
      section: 'library',
      libraryTab,
    });
  }
  expect(appCommands.map((item) => item.label)).not.toContain('资料中心');
  expect(appCommands.map((item) => item.label)).not.toContain('今日工作台');
  expect(read('app=unknown&tool=sync')).toEqual({ view: 'apps' });
});

it('keeps the primary rail, optional pins and account preferences in sync', () => {
  const storage = memory();
  const primary = ['notes', 'app:reading', 'app:projects', 'app:to-doo'];
  const rail = () =>
    orderDesktopRail(
      [...primary, ...pinnedApps.value.map((id) => 'app:' + id), 'more', 'divider'].map((id) => ({
        id,
      })),
    ).map(({ id }) => id);
  initializeAppShortcuts('first', storage);
  setAppPinned('assistant', true);
  setAppPinned('graph', true);
  setMobileFavorite('to-doo');
  const sorted = ['app:graph', 'more', 'divider', ...primary, 'app:assistant'];
  expect(saveDesktopRail(sorted)).toBe(true);
  expect(pinnedApps.value).toEqual(['graph', 'assistant']);
  initializeAppShortcuts('other', storage);
  expect(rail()).toEqual([...primary, 'more', 'divider']);
  initializeAppShortcuts('first', storage);
  expect(rail()).toEqual(sorted);
  expect(mobileFavorite.value).toBe('to-doo');
  const reordered = ['app:assistant', 'more', 'divider', ...primary, 'app:graph'];
  expect(saveDesktopRail(reordered)).toBe(true);
  expect(rail()).toEqual(reordered);
  setAppPinned('graph', false);
  expect(rail()).toEqual(reordered.slice(0, -1));
  setAppPinned('blog', true);
  expect(rail().filter((id) => id.startsWith('app:'))).toEqual([
    'app:assistant',
    'app:blog',
    ...primary.slice(1),
  ]);
  expect(rail().filter((id) => !id.startsWith('app:'))).toEqual(['more', 'divider', 'notes']);
});

it('never overwrites membership when an older tab reorders across a divider', () => {
  const storage = memory();
  initializeAppShortcuts('shared', storage);
  const key = 'dooknow.app-shortcuts.v1:shared';
  storage.setItem(key, JSON.stringify(['graph']));
  saveDesktopRail(['notes', 'divider', 'apps']);
  expect(pinnedApps.value).toEqual(['graph']);
  expect(storage.getItem(key)).toBe('["graph"]');
  storage.setItem(key, '["to-doo"]');
  setAppPinned('blog', true);
  expect(pinnedApps.value).toEqual(['to-doo', 'blog']);
});
