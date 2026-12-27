import { expect, it } from 'vitest';
import {
  mobileFavorite,
  moveAppPin,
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
    getItem: () => '["blog","unknown","blog",null,"to-doo"]',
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
  setAppPinned('library', true);
  setAppPinned('graph', true);
  expect(moveAppPin('graph', -1)).toBe(true);
  setMobileFavorite('reading');
  initializeAppShortcuts('b', storage);
  expect(mobileFavorite.value).toBeUndefined();
  initializeAppShortcuts('a', storage);
  expect(pinnedApps.value).toEqual(['graph', 'library']);
  expect(mobileFavorite.value).toBe('reading');
  setMobileFavorite();
  initializeAppShortcuts('a', storage);
  expect(mobileFavorite.value).toBeUndefined();
  expect(pinnedApps.value).toEqual(['graph', 'library']);
});

it('resolves all nine apps and their commands without interpreting cross-app parameters', () => {
  const read = (query: string) => readWorkspaceRoute('https://workspace.test/?view=apps&' + query);
  expect(new Set(workspaceApps.map((x) => x.id)).size).toBe(9);
  for (const { id } of workspaceApps) {
    expect(read('app=' + id).app).toBe(id);
    expect(appCommands.find((command) => command.id === 'app:' + id)?.destination.app).toBe(id);
  }
  const savedView = '1a'.repeat(32);
  expect(
    read('app=database&database=db&table=t&savedView=' + savedView + '&project=p&tool=public'),
  ).toEqual({
    view: 'apps',
    app: 'database',
    database: 'db',
    table: 't',
    savedView,
  });
  expect(read('app=database&table=t&savedView=' + savedView)).toEqual({
    view: 'apps',
    app: 'database',
  });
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
  expect(read('app=light-apps&form=f1')).toEqual({ view: 'apps', app: 'light-apps', form: 'f1' });
  expect(read('tool=today&site=s1')).toEqual({ view: 'apps', tool: 'today' });
  expect(read('app=unknown&tool=sync')).toEqual({ view: 'apps' });
});
