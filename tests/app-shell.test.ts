import { execFile } from 'node:child_process';
import { mkdtemp, readFile, rm, writeFile } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { promisify } from 'node:util';
import { chromium, type Page } from '@playwright/test';
import { afterAll, beforeAll, expect, it } from 'vitest';
import { createFixture, loginFixtureOwner, type Fixture } from './support/fixture.js';

// Exercise the actual transformed HTML, compressed assets, Fastify and browser SW.
// A temporary build also lets the upgrade test change releases without touching dist.
let web: string, fixture: Fixture, origin: string;
beforeAll(async () => {
  web = await mkdtemp(join(tmpdir(), 'dooknow-shell-'));
  await promisify(execFile)(
    process.execPath,
    ['node_modules/vite/bin/vite.js', 'build', '--outDir', web, '--logLevel', 'error'],
    { env: { ...process.env, NODE_ENV: 'production' } },
  );
  fixture = await createFixture({ staticRoot: web });
  origin = await fixture.app.listen({ host: '127.0.0.1', port: 0 });
}, 120000);
afterAll(async () => {
  await fixture?.close();
  if (web) await rm(web, { force: true, recursive: true });
});

it('paints before external CSS or JS, handles a long wait and hands off to the real login page', async () => {
  const browser = await chromium.launch();
  let release!: () => void;
  const held = new Promise<void>((resolve) => {
    release = resolve;
  });
  try {
    const page = await browser.newPage({
      viewport: { width: 390, height: 844 },
      colorScheme: 'dark',
      reducedMotion: 'reduce',
    });
    page.setDefaultTimeout(6000);
    await page.route(/\/assets\/.*\.(js|css)$/, async (route) => {
      await held;
      await route.continue();
    });
    await page.goto(origin, { waitUntil: 'commit' });
    const launch = page.locator('#dk-launch');
    await launch.waitFor();
    await page.waitForFunction(
      () => performance.getEntriesByName('first-contentful-paint').length > 0,
    );
    expect(
      await launch
        .locator('i')
        .first()
        .evaluate((el) => getComputedStyle(el).animationName),
    ).toBe('none');
    await launch.getByText('网络较慢', { exact: false }).waitFor();
    await launch.getByRole('button', { name: '重新连接' }).waitFor({ timeout: 15000 });
    release();
    await page.locator('.login-card').waitFor();
    await launch.waitFor({ state: 'detached' });
  } finally {
    release();
    await browser.close();
  }
});

it('offers an immediate retry if the initial module cannot download', async () => {
  const browser = await chromium.launch();
  try {
    const page = await browser.newPage();
    await page.route(/\/assets\/app-.*\.js$/, (route) => route.abort(), { times: 1 });
    await page.goto(origin);
    const retry = page.locator('#dk-launch button');
    await retry.waitFor({ timeout: 2500 });
    await retry.click();
    await page.locator('.login-card').waitFor();
    await page.locator('#dk-launch').waitFor({ state: 'detached' });
  } finally {
    await browser.close();
  }
});

async function openShell(page: Page) {
  await page.goto(origin);
  await page.locator('.login-card').waitFor();
  await page.waitForFunction(() => !!navigator.serviceWorker.controller);
}

it('does not serve the cached standalone page for embedded navigation', async () => {
  const browser = await chromium.launch();
  try {
    const page = await browser.newPage();
    await openShell(page);
    const ordinary = await page.goto(origin + '/?view=apps&app=to-doo');
    expect(ordinary?.fromServiceWorker()).toBe(true);
    for (const path of ['/?workspace=1', '/index.html?workspace=1', '/workspace?workspace=1']) {
      const response = await page.goto(origin + path);
      expect(response?.fromServiceWorker()).toBe(false);
      if (path.startsWith('/workspace')) {
        // This fixture has not opted into the dedicated HTTPS entry.
        expect(response?.status()).toBe(404);
      }
    }
  } finally {
    await browser.close();
  }
});

it('passes Chromium install checks and reopens offline without caching any account or share URL', async () => {
  const context = await chromium.launchPersistentContext('', { channel: 'chromium' });
  try {
    const page = await context.newPage();
    await openShell(page);
    const cdp = await context.newCDPSession(page);
    // Chromium can return no installability errors even for a page without a manifest.
    const manifest = await cdp.send('Page.getAppManifest');
    expect(manifest.url).toBe(origin + '/manifest.webmanifest');
    expect(manifest.errors).toEqual([]);
    const app = JSON.parse(manifest.data!);
    expect(app).toMatchObject({
      id: '/',
      start_url: '/',
      scope: '/',
      display: 'standalone',
      short_name: 'DooKnow',
    });
    for (const size of [192, 512]) {
      const icon = app.icons.find(
        (i: { sizes: string; purpose?: string }) =>
          i.sizes === size + 'x' + size && (!i.purpose || i.purpose === 'any'),
      );
      expect(icon?.type).toBe('image/png');
      const image = await context.request.get(origin + icon.src);
      expect(image.headers()['content-type']).toContain('image/png');
      const bytes = await image.body();
      expect([bytes.readUInt32BE(16), bytes.readUInt32BE(20)]).toEqual([size, size]);
    }
    expect((await cdp.send('Page.getInstallabilityErrors')).installabilityErrors).toEqual([]);
    const headers = await loginFixtureOwner(fixture);
    await context.addCookies(
      headers.cookie.split('; ').map((pair) => {
        const split = pair.indexOf('=');
        return { name: pair.slice(0, split), value: pair.slice(split + 1), url: origin };
      }),
    );
    await cdp.send('Network.clearBrowserCache');
    await context.setOffline(true);
    const response = await page.goto(origin + '/?view=apps&app=to-doo');
    expect(response?.fromServiceWorker()).toBe(true);
    await page.getByRole('heading', { name: '暂时无法确认登录状态' }).waitFor();
    expect(await page.locator('.share-error').innerText()).toContain('离线');
    expect(await page.locator('.workspace').count()).toBe(0);
    await context.setOffline(false);
    await page.getByRole('button', { name: '重试连接' }).click();
    await page.locator('.workspace').waitFor();
    const workspaceChunk = page.waitForResponse(/\/assets\/Workspace-[^/]+\.js$/);
    await page.goto(origin + '/?note=private-example');
    expect((await workspaceChunk).fromServiceWorker()).toBe(true);
    await page.locator('.workspace').waitFor();
    await page.locator('#dk-launch').waitFor({ state: 'detached' });
    const share = await page.goto(origin + '/s/revoked-example');
    expect(share?.fromServiceWorker()).toBe(false);
    expect(await page.locator('#dk-launch').count()).toBe(0);
    const urls = await page.evaluate(async () => {
      const [key] = await caches.keys();
      return (await (await caches.open(key)).keys()).map((request) => request.url);
    });
    expect(urls).toContain(origin + '/index.html');
    expect(urls).toContain(origin + '/manifest.webmanifest');
    expect(urls).toContain(origin + '/icons/dooknow-maskable.png');
    expect(urls.some((url) => url.endsWith('.css'))).toBe(true);
    for (const url of urls) {
      expect(new URL(url).search).toBe('');
      expect(new URL(url).pathname).toMatch(
        /^\/(index\.html|manifest\.webmanifest|icons\/[^/]+\.png|assets\/[^/]+\.(js|css))$/,
      );
    }
  } finally {
    await context.close();
  }
});

async function updateWorker(page: Page) {
  return page.evaluate(async () => {
    const registration = await navigator.serviceWorker.ready;
    const result = new Promise<string>((resolve) => {
      registration.onupdatefound = () => {
        const worker = registration.installing!;
        worker.onstatechange = () => {
          if (worker.state === 'activated' || worker.state === 'redundant') resolve(worker.state);
        };
      };
    });
    await registration.update();
    return result;
  });
}

it('keeps the previous shell on a broken release, then upgrades without reloading open pages', async () => {
  const browser = await chromium.launch();
  const worker = join(web, 'to-doo-sw.js');
  const source = await readFile(worker, 'utf8');
  try {
    const page = await browser.newPage();
    await openShell(page);
    const oldCache = await page.evaluate(async () => (await caches.keys())[0]);
    await page.locator('#username').fill('untouched');
    const candidate = source.replace(/"version":"[^"]+"/, '"version":"next"');
    await writeFile(worker, candidate.replace('/index.html', '/missing-shell.html'));
    expect(await updateWorker(page)).toBe('redundant');
    expect(
      await page.evaluate(
        async (key) => !!(await caches.match('/index.html', { cacheName: key })),
        oldCache,
      ),
    ).toBe(true);
    await writeFile(worker, candidate);
    expect(await updateWorker(page)).toBe('activated');
    expect(await page.evaluate(() => caches.keys())).toEqual(['dooknow-shell-next']);
    expect(await page.locator('#username').inputValue()).toBe('untouched');
  } finally {
    await writeFile(worker, source);
    await browser.close();
  }
});

it('opens an explicitly encrypted copy offline and preserves both versions on reconnect', async () => {
  const isolated = await createFixture({ staticRoot: web });
  const browser = await chromium.launch();
  try {
    const root = await isolated.app.listen({ host: '127.0.0.1', port: 0 });
    const headers = await loginFixtureOwner(isolated);
    const create = await isolated.app.inject({
      url: '/api/notes',
      method: 'POST',
      headers,
      payload: {
        folderPath: '00-Inbox',
        fileName: '本机记录.md',
        content: '服务器已有文字',
        requestId: crypto.randomUUID(),
      },
    });
    expect(create.statusCode).toBe(201);
    const note = create.json();
    const page = await browser.newPage(),
      context = page.context();
    page.setDefaultTimeout(12000);
    await context.addCookies(
      headers.cookie.split('; ').map((pair) => {
        const i = pair.indexOf('=');
        return { name: pair.slice(0, i), value: pair.slice(i + 1), url: root };
      }),
    );
    const unlock = async (label: string) => {
      await page.getByPlaceholder(/独立离线口令/).fill('offline-test-example');
      await page.getByRole('button', { name: label, exact: true }).click();
    };
    const open = async () => {
      await page.goto(root + '/?view=apps&tool=offline');
      await page.getByRole('button', { name: '离线笔记', exact: true }).waitFor();
    };
    await open();
    await page.waitForFunction(() => !!navigator.serviceWorker.controller);
    await unlock('创建离线笔记区');
    await page.getByLabel('选取离线笔记').selectOption({ value: note.id });
    await page.getByRole('button', { name: '下载所选笔记' }).click();
    await page.getByText('已加密保存到本机', { exact: true }).waitFor();
    await context.setOffline(true);
    const response = await page.goto(root);
    expect(response?.fromServiceWorker()).toBe(true);
    await unlock('解锁离线笔记');
    const pane = page.locator('.offline-notes');
    await pane.locator('summary').first().click();
    const editor = pane.getByRole('textbox');
    expect(await editor.inputValue()).toBe('服务器已有文字');
    await editor.fill('新写的离线文字');
    await pane.getByRole('button', { name: '本机保存' }).click();
    await pane.getByText('已加密保存到本机', { exact: true }).waitFor();
    expect(await page.evaluate(() => localStorage.getItem('dooknow.offline.v1'))).not.toContain(
      '新写的离线文字',
    );
    const update = await isolated.app.inject({
      url: '/api/notes/' + note.id,
      method: 'PUT',
      headers,
      payload: {
        content: '异地更新',
        requestId: crypto.randomUUID(),
        expectedModifiedAt: note.modifiedAt,
      },
    });
    expect(update.statusCode).toBe(200);
    await context.setOffline(false);
    await open();
    await unlock('解锁离线笔记');
    await pane.locator('summary').first().click();
    page.once('dialog', (d) => d.accept());
    const changed = page.waitForResponse(
      (r) => r.request().method() === 'PUT' && r.url().endsWith('/api/notes/' + note.id),
    );
    await pane.getByRole('button', { name: '核对并同步' }).click();
    expect((await changed).status()).toBe(409);
    expect(await editor.inputValue()).toBe('新写的离线文字');
    const latest = await isolated.app.inject({ url: '/api/notes/' + note.id, headers });
    expect(latest.json().content).toBe('异地更新');
  } finally {
    await browser.close();
    await isolated.close();
  }
}, 60000);

it('receives the installed share target through a real form navigation and cancels without writing', async () => {
  const isolated = await createFixture({ staticRoot: web });
  const browser = await chromium.launch();
  try {
    const origin = await isolated.app.listen({ host: '127.0.0.1', port: 0 });
    const headers = await loginFixtureOwner(isolated);
    const page = await browser.newPage();
    page.setDefaultTimeout(12000);
    await page.context().addCookies(
      headers.cookie.split('; ').map((pair) => {
        const i = pair.indexOf('=');
        return { name: pair.slice(0, i), value: pair.slice(i + 1), url: origin };
      }),
    );
    let writes = 0;
    page.on('request', (request) => {
      if (request.url().endsWith('/api/web-capture/save')) writes++;
    });
    await page.goto(origin);
    await page.waitForFunction(() => !!navigator.serviceWorker.controller);
    await page.evaluate(async () => {
      const link = document.querySelector<HTMLLinkElement>('link[rel="manifest"]')!;
      const { share_target: target } = await (await fetch(link.href)).json();
      const form = document.createElement('form');
      form.action = target.action;
      form.method = target.method;
      form.enctype = target.enctype;
      for (const [name, value] of Object.entries({
        title: '来自系统的分享',
        text: '分享内容待确认',
        url: 'https://example.org/articles/1',
      })) {
        const input = document.createElement('input');
        input.name = target.params[name];
        input.value = value;
        form.append(input);
      }
      document.body.append(form);
      form.submit();
    });
    const modal = page.getByRole('dialog', { name: '保存网页' });
    await modal.getByText('分享内容待确认').waitFor();
    expect(new URL(page.url()).hash).toBe('');
    await modal.getByRole('button', { name: '取消', exact: true }).click();
    await modal.waitFor({ state: 'hidden' });
    await page.reload();
    await page.getByRole('button', { name: '统一搜索与快捷操作' }).waitFor({ state: 'attached' });
    expect(await modal.count()).toBe(0);
    expect(writes).toBe(0);
    expect(
      await page.evaluate(async () => {
        for (const cache of await caches.keys())
          if (
            (await (await caches.open(cache)).keys()).some(
              (r) => r.url.includes('receive-share') || r.url.includes('clip?'),
            )
          )
            return true;
        return false;
      }),
    ).toBe(false);
  } finally {
    await browser.close();
    await isolated.close();
  }
});
