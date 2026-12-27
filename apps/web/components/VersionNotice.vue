<script setup lang="ts">
import { ref, onMounted, onBeforeUnmount } from 'vue';
import { hasUnsavedMcpSettings } from '../mcp-settings-draft';
import { hasUnsavedGitSettings } from '../git/settings-draft';
import { hasUnsavedEditorSettings } from '../preferences';
import {
  clientBuild,
  clientVersion,
  readVersion,
  readyForReload,
  versionCheck,
} from '../web-version';
import Icon from './Icon.vue';

const props = defineProps<{ blocked: () => boolean }>();
const next = ref<Awaited<ReturnType<typeof readVersion>>>();
const busy = ref(false),
  hint = ref('');
let later = '',
  stopped = false,
  checking = false,
  last = 0;
let timer: ReturnType<typeof setInterval> | undefined;
const key = 'dooknow.update.later';
function guarded() {
  return (
    props.blocked() ||
    hasUnsavedMcpSettings() ||
    hasUnsavedGitSettings() ||
    hasUnsavedEditorSettings() ||
    Array.from(document.querySelectorAll('dialog[open],[role="dialog"]')).some(
      (n) => n.getClientRects().length,
    )
  );
}
async function check(force = false, manual = false) {
  if (manual && (!clientBuild || navigator.onLine === false)) {
    versionCheck.status = !clientBuild
      ? '开发页面没有安装版本，请在正式实例上检查。'
      : '当前离线，请联网后再试。';
    return;
  }
  if (
    !clientBuild ||
    stopped ||
    checking ||
    busy.value ||
    document.hidden ||
    navigator.onLine === false ||
    (!force && Date.now() - last < 60000)
  )
    return;
  checking = true;
  versionCheck.running = true;
  try {
    const info = await readVersion();
    if (stopped) return;
    if (!info) {
      versionCheck.status = '服务或页面资源正在切换，请稍后检查。';
      return;
    }
    last = Date.now();
    versionCheck.time = new Date(last).toLocaleTimeString('zh-CN');
    versionCheck.deferred = info.newer && later === info.build;
    versionCheck.status = info.newer
      ? '可用版本 ' + (info.release || info.build)
      : '当前页面已是最新版本。';
    if (next.value?.build !== info.build) hint.value = '';
    next.value = info.newer && later !== info.build ? info : undefined;
    if (info.newer && (manual || next.value)) {
      const ready = await readyForReload(info.shell);
      if (!stopped) versionCheck.status += ready ? ' · 启动资源已就绪' : ' · 正在下载启动资源';
    }
  } catch {
    if (!stopped) versionCheck.status = '检查未完成，请检查网络后重试。';
  } finally {
    checking = false;
    if (!stopped) versionCheck.running = false;
  }
}
function postpone() {
  if (!next.value) return;
  later = next.value.build;
  versionCheck.deferred = true;
  try {
    sessionStorage.setItem(key, later);
  } catch {
    /* This page only. */
  }
  next.value = undefined;
}
async function update() {
  if (!next.value || busy.value) return;
  const caution = '有未提交内容或打开的编辑窗口，请先保存并关闭，再刷新。';
  if (guarded()) {
    hint.value = caution;
    return;
  }
  busy.value = true;
  try {
    const latest = await readVersion();
    if (!latest) throw Error();
    if (!latest.newer) {
      next.value = undefined;
      return;
    }
    if (latest.build !== next.value.build) {
      next.value = latest;
      hint.value = '服务版本再次变化，请核对版本后刷新。';
      return;
    }
    if (!(await readyForReload(latest.shell))) {
      hint.value = '正在准备新版页面，请稍后再点刷新。';
      return;
    }
    if (stopped || guarded()) {
      hint.value = caution;
      return;
    }
    location.reload();
  } catch {
    hint.value = '未能确认新版已就绪，请联网后重试。';
  } finally {
    busy.value = false;
  }
}
const focus = () => void check();
const activate = () => void check(true);
function requested(event: Event) {
  if ((event as CustomEvent).detail?.reopen) {
    later = '';
    versionCheck.deferred = false;
    try {
      sessionStorage.removeItem(key);
    } catch {
      /* Current window only. */
    }
  }
  void check(true, true);
}
onMounted(() => {
  window.addEventListener('dooknow-check-update', requested);
  if (!clientBuild) return;
  try {
    later = sessionStorage.getItem(key) || '';
  } catch {
    /* No storage */
  }
  window.addEventListener('focus', focus);
  window.addEventListener('online', activate);
  document.addEventListener('visibilitychange', focus);
  try {
    navigator.serviceWorker?.addEventListener('controllerchange', activate);
  } catch {
    /* Cookies or workers disabled. */
  }
  timer = setInterval(focus, 300000);
  focus();
});
onBeforeUnmount(() => {
  stopped = true;
  versionCheck.running = false;
  window.removeEventListener('dooknow-check-update', requested);
  if (!clientBuild) return;
  clearInterval(timer);
  window.removeEventListener('focus', focus);
  window.removeEventListener('online', activate);
  document.removeEventListener('visibilitychange', focus);
  try {
    navigator.serviceWorker?.removeEventListener('controllerchange', activate);
  } catch {
    /* Restricted browser. */
  }
});
</script>

<template>
  <Teleport to="body">
    <aside v-if="next" class="version-notice" role="status" aria-label="版本更新">
      <strong><Icon name="refresh" :size="16" /> 有新版本可用</strong>
      <div>当前页面 {{ clientVersion }}</div>
      <div>服务版本 {{ next.server }}</div>
      <div v-if="hint">{{ hint }}</div>
      <div class="update-actions">
        <button type="button" :disabled="busy" @click="postpone">稍后刷新</button>
        <button class="update-now" type="button" :disabled="busy" @click="update">
          {{ busy ? '检查中…' : '刷新到新版本' }}
        </button>
      </div>
    </aside>
  </Teleport>
</template>
<style scoped>
.version-notice {
  position: fixed;
  right: var(--ui-gutter);
  bottom: calc(var(--ui-gutter) + env(safe-area-inset-bottom));
  z-index: 800;
  width: min(360px, calc(100vw - 2 * var(--ui-gutter)));
  max-height: 60dvh;
  overflow: auto;
  padding: var(--ui-pad);
  border: 1px solid var(--border);
  background: var(--panel);
  color: var(--muted);
  font-size: 14px;
  line-height: 1.7;
  overflow-wrap: anywhere;
  box-shadow: 0 8px 38px #0002;
  border-radius: var(--ui-panel-radius);
}
.version-notice strong,
.update-actions {
  display: flex;
  align-items: center;
  gap: 8px;
  color: var(--text);
}
.update-actions {
  justify-content: flex-end;
  margin-top: 10px;
  flex-wrap: wrap;
}
.update-actions button {
  cursor: pointer;
  border: 1px solid var(--border);
  color: var(--text);
  background: var(--surface);
  border-radius: var(--ui-radius);
  min-height: var(--ui-control);
  padding-inline: 12px;
}
.update-actions .update-now {
  background: var(--blue);
  color: var(--on-accent);
}
@media (max-width: 840px) {
  .version-notice {
    bottom: calc(76px + env(safe-area-inset-bottom));
  }
}
</style>
