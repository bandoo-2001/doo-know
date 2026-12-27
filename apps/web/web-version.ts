import { reactive } from 'vue';
type Release = { build: string; shell: string; release: string };
export const versionCheck = reactive({ running: false, deferred: false, status: '', time: '' });
export function checkForUpdate(reopen = false) {
  window.dispatchEvent(new CustomEvent('dooknow-check-update', { detail: { reopen } }));
}
const meta =
  typeof document !== 'undefined'
    ? document.querySelector<HTMLMetaElement>('meta[name="dooknow-build"]')
    : null;
export const clientBuild = meta?.content || '';
export const clientVersion = meta?.dataset.release || clientBuild;

export function publishedVersion(value: unknown, service: unknown, current = clientBuild) {
  const info = value as Release | undefined;
  const health = service as { version?: string; phase?: string; maintenance?: boolean } | undefined;
  if (
    !current ||
    !info ||
    !/^[a-f0-9]{16}$/.test(info.build) ||
    !/^[a-f0-9]{20}$/.test(info.shell) ||
    typeof info.release !== 'string' ||
    health?.phase !== 'ready' ||
    health.maintenance ||
    !health.version ||
    (info.release && info.release !== health.version)
  )
    return undefined;
  return { ...info, newer: current !== info.build, server: health.version };
}

export async function readVersion() {
  const get = async (path: string) => {
    const r = await fetch(path, { cache: 'no-store', signal: AbortSignal.timeout(8000) });
    if (!r.ok) throw Error('版本信息暂不可用');
    return r.json();
  };
  const [value, health] = await Promise.all([get('/app-version.json'), get('/healthz')]);
  return publishedVersion(value, health);
}

// A navigation handled by an older worker may otherwise return its cached HTML.
export async function readyForReload(shell: string) {
  const sw = navigator.serviceWorker;
  if (!sw?.controller) return true;
  const controller = sw.controller;
  const ready = await new Promise<boolean>((resolve) => {
    const channel = new MessageChannel();
    function finish(ok: boolean) {
      clearTimeout(timer);
      channel.port1.close();
      resolve(ok);
    }
    const timer = setTimeout(() => finish(false), 1800);
    channel.port1.onmessage = (e) => finish(e.data === shell && controller === sw.controller);
    controller.postMessage({ type: 'dooknow-shell-version' }, [channel.port2]);
  });
  if (!ready) await (await sw.getRegistration())?.update();
  return ready;
}
