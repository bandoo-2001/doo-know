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
