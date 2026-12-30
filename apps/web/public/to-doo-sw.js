// One registration for push and the release shell. Development remains push-only.
const shell = self.__DOOKNOW_SHELL__;
const prefix = 'dooknow-shell-';
const cacheName = shell && prefix + shell.version;
const files = new Map(shell?.entries);
// Shared files are short lived, one-shot handles. They never enter the offline shell.
const sharedFiles = new Map();
if (shell) self.addEventListener('message', (event) => {
  const data=event.data;
  if(data?.type!=='dooknow-take-share'||!event.ports[0]||!event.source?.url)return;
  const url=new URL(event.source.url);
  if(url.origin!==self.location.origin||url.pathname!=='/')return;
  const share=sharedFiles.get(data.id);
  sharedFiles.delete(data.id);
  event.ports[0].postMessage(share && share.expires>Date.now() ? share : null);
});
if (shell) self.addEventListener('message', (event) => {
  if (event.data?.type === 'dooknow-shell-version')
    event.ports?.[0]?.postMessage(shell.version);
});
let pending;

async function prepareShell() {
  const cache = await caches.open(cacheName);
  // addAll commits the entire batch or nothing. An interrupted update must
  // never replace the active shell with a partially downloaded release.
  await cache.addAll(
    shell.entries.map(
      ([path, integrity]) =>
        new Request(path, {
          integrity,
          credentials: 'omit',
          priority: 'low',
          redirect: 'error',
        }),
    ),
  );
}

function warmShell() {
  return (pending ??= prepareShell().finally(() => {
    pending = undefined;
  }));
}

self.addEventListener('install', (event) => {
  event.waitUntil(
    (async () => {
      if (shell) {
        try {
          await warmShell();
        } catch (error) {
          // Keep a working release on failed upgrades. On first use let push
          // work even if browser storage is disabled or the connection dropped.
          if (self.registration.active) throw error;
        }
      }
      await self.skipWaiting();
    })(),
  );
});
self.addEventListener('activate', (event) => {
  event.waitUntil(
    (async () => {
      await self.clients.claim();
      if (!shell) return;
      const keys = await caches.keys().catch(() => []);
      await Promise.all(
        keys
          .filter((key) => key.startsWith(prefix) && key !== cacheName)
          .map((key) => caches.delete(key).catch(() => false)),
      );
    })(),
  );
});

if (shell)
  self.addEventListener('fetch', (event) => {
    const request = event.request;
    if (request.method === 'POST' && request.mode === 'navigate' &&
        request.url === self.location.origin + '/receive-share') {
      event.respondWith(request.formData().then(form => {
        const incoming=form.getAll('materials').filter(x=>x instanceof File && x.name);
        if(incoming.length){
          const id=crypto.randomUUID();
          const error=incoming.length>8||incoming.reduce((sum,f)=>sum+f.size,0)>48*1024*1024;
          if(sharedFiles.size>=2)sharedFiles.delete(sharedFiles.keys().next().value);
          sharedFiles.set(id,{files:error?[]:incoming,expires:Date.now()+60000,
            text:String(form.get('text')||'').slice(0,24000),
            error:error?'一次最多接收 8 份、合计 48 MiB，请减少文件后重试。':''});
          setTimeout(()=>sharedFiles.delete(id),60000);
          return Response.redirect(self.location.origin+'/?view=apps&app=assistant#share-files='+id,303);
        }
        const params = new URLSearchParams();
        for (const key of ['title', 'url', 'text']) params.set(key, String(form.get(key) || '').slice(0, 60000));
        return Response.redirect(self.location.origin + '/#clip?' + params, 303);
      }));
      return;
    }
    if (request.method !== 'GET' || request.headers.has('range')) return;
    const url = new URL(request.url);
    if (url.origin !== self.location.origin) return;
    const navigation = request.mode === 'navigate';
    if (navigation) {
      // A standalone response has a different frame-ancestors policy.
      if (url.searchParams.get('workspace') === '1') return;
      if (url.pathname !== '/' && url.pathname !== '/index.html') return;
    } else if (url.search || !files.has(url.pathname) || url.pathname === '/index.html') return;

    // Never store a real navigation URL, query string, API or share response.
    const path = navigation ? '/index.html' : url.pathname;
    const hit = caches.match(path, { cacheName }).catch(() => undefined);
    if (navigation)
      event.waitUntil(
        hit.then((cached) => {
          if (!cached) return warmShell().catch(() => {});
        }),
      );
    event.respondWith(hit.then((cached) => cached || fetch(request)));
  });

const notificationsPath = '/?view=apps&app=to-doo&appSection=notifications';
const entityId = (value) =>
  typeof value === 'string' && /^[A-Za-z0-9_-]{1,128}$/.test(value) ? value : null;
const record = (value) =>
  value && typeof value === 'object' && !Array.isArray(value) ? value : {};

function reminderPath(value) {
  if (typeof value !== 'string') return notificationsPath;
  try {
    const target = new URL(value, self.location.origin);
    if (
      target.origin !== self.location.origin ||
      target.username ||
      target.password ||
      target.pathname !== '/' ||
      target.searchParams.getAll('view').length !== 1 ||
      target.searchParams.get('view') !== 'apps' ||
      target.searchParams.getAll('app').length !== 1 ||
      target.searchParams.get('app') !== 'to-doo'
    )
      return notificationsPath;
    const safe = new URL(notificationsPath, self.location.origin);
    for (const key of ['appSection', 'task', 'list', 'date', 'calendarView', 'taskFilter']) {
      const value = entityId(target.searchParams.get(key));
      if (value) safe.searchParams.set(key, value);
    }
    return safe.pathname + safe.search;
  } catch {
    return notificationsPath;
  }
}

function isWorkspaceClient(client) {
  try {
    const target = new URL(client.url);
    return target.origin === self.location.origin && target.pathname === '/';
  } catch {
    return false;
  }
}

async function updateWorkspaces() {
  try {
    const clients = await self.clients.matchAll({ type: 'window', includeUncontrolled: true });
    for (const client of clients) {
      if (!isWorkspaceClient(client)) continue;
      try {
        client.postMessage({ type: 'dooknow-to-doo-reminder-update' });
      } catch {}
    }
  } catch {}
}

self.addEventListener('push', (event) => {
  let payload = {};
  try {
    payload = record(event.data ? event.data.json() : {});
  } catch {
    payload = {};
  }
  const title =
    typeof payload.title === 'string' ? payload.title.slice(0, 256) : 'To Doo 有一项提醒';
  const body = typeof payload.body === 'string' ? payload.body.slice(0, 2000) : '打开 To Doo 查看';
  const tag = typeof payload.tag === 'string' && payload.tag ? payload.tag.slice(0, 200) : 'to-doo';
  const eventId = entityId(payload.eventId);
  const url = eventId ? reminderPath(payload.url) : notificationsPath;
  const generation =
    Number.isSafeInteger(payload.generation) && payload.generation >= 0 ? payload.generation : null;
  event.waitUntil(
    Promise.all([
      self.registration.showNotification(title, {
        body,
        tag,
        data: { url, eventId, generation },
        renotify: generation !== null && generation > 0,
      }),
      updateWorkspaces(),
    ]),
  );
});
self.addEventListener('notificationclick', (event) => {
  event.notification.close();
  const data = record(event.notification.data);
  const eventId = entityId(data.eventId);
  const url = eventId ? reminderPath(data.url) : notificationsPath;
  event.waitUntil(
    (async () => {
      const clients = await self.clients
        .matchAll({ type: 'window', includeUncontrolled: true })
        .catch(() => []);
      for (const client of clients) {
        if (!isWorkspaceClient(client)) continue;
        try {
          // Let the workspace protect unsaved edits before changing its internal route.
          client.postMessage({ type: 'dooknow-to-doo-open-reminder', eventId, url });
          await client.focus();
          return;
        } catch {}
      }
      const target = new URL(url, self.location.origin);
      if (eventId) target.searchParams.set('reminder', eventId);
      return self.clients.openWindow(target.href);
    })(),
  );
});
