<script setup lang="ts">
import { computed, ref, shallowRef, onBeforeUnmount } from 'vue';
import type { TreeEntry, NoteDocument } from '../../../shared/contracts';
import { api, ApiError } from '../api';
import {
  offlineKey,
  offlineGenerationKey,
  offlineRecovery,
  recoveryPersistent,
  preserveOffline,
  forgetRecovery,
  markOfflineEditing,
  offlineStored,
  unlockOffline,
  type OfflineNote,
} from '../offline-notes';
const props = defineProps<{ scope?: string; entries?: TreeEntry[]; paused?: boolean }>();
const emit = defineEmits<{ updated: [id: string] }>();
const password = ref(''),
  selected = ref(''),
  notes = ref<OfflineNote[]>([]),
  vault = shallowRef<Awaited<ReturnType<typeof unlockOffline>>>(),
  message = ref(''),
  busy = ref(false);
const stored = ref(!!offlineStored()),
  recovery = ref(!!offlineRecovery()),
  restoring = ref(false);
const unsaved = ref(false),
  protecting = ref(false),
  memoryOnly = ref(!recoveryPersistent());
const locked = computed(() => busy.value || protecting.value || props.paused);
let releaseEdit: (() => void) | undefined;
let epoch = 0;
function markDirty(dirty: boolean) {
  unsaved.value = dirty;
  if (dirty) releaseEdit ??= markOfflineEditing();
  else {
    releaseEdit?.();
    releaseEdit = undefined;
  }
}
function requestLeave() {
  if (locked.value) return false;
  if (unsaved.value && !confirm('离线修改尚未保存到本机，仍要丢弃并离开吗？')) return false;
  return true;
}
defineExpose({
  hasUnsavedChanges: () => !!locked.value || unsaved.value || memoryOnly.value,
  requestLeave,
});
function lock() {
  epoch++;
  markDirty(false);
  vault.value = undefined;
  notes.value = [];
  password.value = '';
  selected.value = '';
  message.value = '';
  stored.value = !!offlineStored();
  restoring.value = false;
}
async function interrupt() {
  const current = vault.value;
  // Clear the plaintext UI immediately, retaining only changed copies in this tab.
  const pending = unsaved.value || busy.value ? notes.value.filter((n) => n.changed) : [];
  lock();
  if (!current || !pending.length) return;
  protecting.value = true;
  try {
    const encrypted = await current.encrypt(pending);
    preserveOffline(encrypted);
    recovery.value = true;
    memoryOnly.value = !recoveryPersistent();
    message.value = memoryOnly.value
      ? '本页临时存储空间不足，请在关闭前用原口令取回离线修改。'
      : '共享副本已清除，修改已临时加密保存在此标签页。关闭标签页前请用原口令取回。';
  } catch {
    // Keep the sole remaining edit available for copying if browser encryption fails.
    vault.value = current;
    notes.value = pending;
    markDirty(true);
    message.value = '共享副本已清除，临时加密失败。请立即下载修改副本，退出前妥善保管。';
  } finally {
    protecting.value = false;
  }
}
function invalidate(e: StorageEvent) {
  if (e.key !== offlineKey && e.key !== offlineGenerationKey && e.key !== null) return;
  if (protecting.value) return;
  if (e.key === offlineKey && e.newValue) {
    if (vault.value?.isCurrent()) return;
    if (unsaved.value) {
      message.value = '其他页面已保存，请先下载修改副本或复制文字，再锁定并重新解锁。';
      return;
    }
    lock();
    return;
  }
  if (e.key === offlineGenerationKey && !vault.value && !password.value) return;
  void interrupt();
}
function protectDraft(e: BeforeUnloadEvent) {
  if (unsaved.value || protecting.value || memoryOnly.value) {
    e.preventDefault();
    e.returnValue = '';
  }
}
window.addEventListener('beforeunload', protectDraft);
window.addEventListener('storage', invalidate);
onBeforeUnmount(() => {
  epoch++;
  releaseEdit?.();
  window.removeEventListener('beforeunload', protectDraft);
  window.removeEventListener('storage', invalidate);
});
async function run(fn: () => Promise<void>) {
  if (locked.value) return;
  busy.value = true;
  message.value = '';
  const current = epoch;
  try {
    await fn();
  } catch (e) {
    if (current !== epoch) return;
    if (e instanceof DOMException && e.name === 'OperationError')
      message.value = '无法解锁，请核对口令';
    else if (e instanceof ApiError && e.status === 409)
      message.value = '服务器版本已变化。本机修改已保留，请下载修改副本后在原文中核对。';
    else message.value = e instanceof Error ? e.message : String(e);
  } finally {
    busy.value = false;
  }
}
async function unlock(temporary = false) {
  const start = epoch;
  const pending = temporary ? offlineRecovery() : offlineStored();
  if (temporary && !pending) throw Error('未找到本页临时副本');
  const text = password.value;
  password.value = '';
  const next = await unlockOffline(text, pending, temporary);
  if (start !== epoch) return;
  if (props.scope && next.notes.some((n) => n.scope !== props.scope))
    throw Error('离线资料来自其他账号或知识库');
  vault.value = next;
  notes.value = next.notes;
  restoring.value = temporary;
  if (temporary) {
    markDirty(true);
    message.value = next.isCurrent()
      ? '请核对后点本机保存，重新保存到此浏览器。'
      : '已有其他离线副本，请下载取回的修改，避免覆盖。';
  }
}
function changed(n: OfflineNote) {
  markDirty(true);
  n.changed = true;
  n.requestId = crypto.randomUUID();
  message.value = '离线修改尚未保存到本机';
}
async function persist(items: OfflineNote[]) {
  const target = vault.value;
  if (!target) throw Error('请重新解锁离线笔记');
  await target.seal(items);
  if (target !== vault.value) throw Error('离线笔记已锁定，请重新核对');
  if (restoring.value) {
    forgetRecovery();
    restoring.value = false;
    recovery.value = false;
    memoryOnly.value = false;
  }
  markDirty(false);
  stored.value = true;
}
async function save() {
  await persist(notes.value);
  message.value = '已加密保存到本机';
}
function download(n: OfflineNote) {
  const href = URL.createObjectURL(new Blob([n.content], { type: 'text/markdown;charset=utf-8' }));
  const a = document.createElement('a');
  a.href = href;
  a.download = n.title + '-离线修改.md';
  a.click();
  setTimeout(() => URL.revokeObjectURL(href), 30000);
}
function discardRecovery() {
  if (!confirm('永久清除此标签页中的临时加密修改？')) return;
  forgetRecovery();
  recovery.value = false;
  memoryOnly.value = false;
  message.value = '';
}
async function add() {
  const scope = props.scope,
    target = vault.value,
    id = selected.value;
  if (!scope || !id) return;
  if (notes.value.some((n) => n.id === id)) throw Error('已下载该笔记，请打开下方的离线副本');
  const info = await api<{ editorMode: string }>('/api/notes/' + encodeURIComponent(id) + '/meta');
  if (info.editorMode !== 'full') throw Error('该笔记需使用大文件模式，请选择普通笔记');
  const doc = await api<NoteDocument>('/api/notes/' + encodeURIComponent(id));
  if (
    !vault.value ||
    vault.value !== target ||
    props.scope !== scope ||
    typeof doc.content !== 'string' ||
    (doc.documentType && doc.documentType !== 'markdown')
  )
    throw Error('请选择普通笔记');
  notes.value.push({
    scope,
    id,
    title: doc.title,
    content: doc.content,
    modifiedAt: doc.modifiedAt,
    requestId: crypto.randomUUID(),
    changed: false,
  });
  try {
    await save();
  } catch (e) {
    notes.value = notes.value.filter((n) => n.id !== id);
    throw e;
  }
}
async function remove(n: OfflineNote) {
  if (
    !vault.value ||
    !confirm(
      n.changed
        ? '此副本有未同步修改，确认从本机删除？'
        : '仅移除此设备中的离线副本，服务器原文会保留。',
    )
  )
    return;
  const next = notes.value.filter((note) => note.id !== n.id);
  await persist(next);
  notes.value = next;
  message.value = '已移除离线副本';
}
async function sync(n: OfflineNote) {
  if (
    !vault.value ||
    props.scope !== n.scope ||
    !n.changed ||
    !confirm('按下载时的版本核对并保存到原文？')
  )
    return;
  const target = vault.value,
    request = n.requestId;
  await save();
  const current = await api<{ scope: string }>('/api/studio');
  if (
    current.scope !== n.scope ||
    props.scope !== n.scope ||
    target !== vault.value ||
    !target.isCurrent()
  )
    throw Error('知识库或本机副本已切换，未同步');
  const url = '/api/notes/' + encodeURIComponent(n.id);
  const doc = await api<NoteDocument>(url, 'PUT', {
    content: n.content,
    expectedModifiedAt: n.modifiedAt,
    requestId: request,
  });
  if (!doc.modifiedAt || doc.content !== n.content)
    throw Error('请到原文核对写入结果，离线副本已保留');
  const latest = await api<{ modifiedAt: string }>(url + '/meta');
  if (latest.modifiedAt !== doc.modifiedAt)
    throw Error('服务器已有更新版本。已保留本机修改，请打开原文核对。');
  if (
    target !== vault.value ||
    n.requestId !== request ||
    props.scope !== n.scope ||
    !target.isCurrent()
  )
    throw Error('本机副本已变化，请先核对服务器版本。');
  // Only acknowledge after both the server receipt and the encrypted local write succeed.
  const next = notes.value.map((item) =>
    item.id === n.id ? { ...item, modifiedAt: doc.modifiedAt, changed: false } : item,
  );
  try {
    await persist(next);
  } catch {
    throw Error('原文已保存，但本机回执保存失败。请保留当前修改，再次核对并同步。');
  }
  notes.value = next;
  emit('updated', n.id);
  message.value = '已同步到原文';
}
</script>
<template>
  <section
    v-if="scope || stored || recovery || protecting || vault"
    class="offline-notes"
    :class="{ 'is-locked': !vault }"
    :inert="!!paused"
  >
    <div class="ui-section-heading">
      <h3>离线笔记</h3>
      <span class="vault-state">{{
        vault
          ? '已解锁 · ' + notes.length + ' 篇'
          : stored
            ? '已锁定'
            : recovery
              ? '有临时修改'
              : '本机加密'
      }}</span>
    </div>
    <p v-if="!vault">
      {{
        stored || recovery
          ? '请输入创建离线区时的独立口令，取回本机的加密内容。'
          : '为当前浏览器设置独立口令，然后选择需要断网编辑的笔记。'
      }}
    </p>
    <p v-else>编辑后点「本机保存」。联网登录后逐篇核对并同步，退出账号前请确认已同步。</p>
    <form v-if="!vault" @submit.prevent="run(() => unlock(!stored && recovery))">
      <input
        aria-label="独立离线口令"
        type="password"
        v-model="password"
        minlength="12"
        autocomplete="off"
        placeholder="独立离线口令，至少 12 位"
        required
      /><button class="accent" :disabled="locked">
        {{ stored ? '解锁离线笔记' : recovery ? '取回临时修改' : '创建离线笔记区' }}
      </button>
      <button
        v-if="stored && recovery"
        type="button"
        :disabled="locked"
        @click="run(() => unlock(true))"
      >
        取回临时修改
      </button>
      <button v-if="recovery" type="button" :disabled="locked" @click="discardRecovery">
        丢弃临时修改
      </button>
      <p class="vault-warning">
        退出账号会清除常规离线副本。忘记口令或清除浏览器数据后，无法找回未同步的修改。
      </p>
    </form>
    <template v-else>
      <div class="ui-toolbar">
        <select v-if="entries" aria-label="选取离线笔记" v-model="selected">
          <option value="">选择普通笔记</option>
          <option
            v-for="e in entries.filter(
              (e) =>
                e.id && e.type === 'note' && (!e.documentType || e.documentType === 'markdown'),
            )"
            :key="e.id"
            :value="e.id"
          >
            {{ e.path }}
          </option>
        </select>
        <button class="accent" v-if="entries" :disabled="locked || !selected" @click="run(add)">
          下载所选笔记</button
        ><button @click="requestLeave() && lock()" :disabled="locked">锁定</button>
      </div>
      <details v-for="n in notes" :key="n.id">
        <summary>{{ n.title }} {{ n.changed ? '· 待同步' : '' }}</summary>
        <textarea v-model="n.content" :disabled="locked" @input="changed(n)" />
        <button @click="run(save)" :disabled="locked">本机保存</button
        ><button v-if="scope" :disabled="locked || !n.changed" @click="run(() => sync(n))">
          核对并同步
        </button>
        <button v-if="n.changed" :disabled="locked" @click="download(n)">下载修改副本</button>
        <button class="danger" :disabled="locked" @click="run(() => remove(n))">
          移除本机副本
        </button>
      </details>
    </template>
    <p role="status">{{ message }}</p>
  </section>
</template>
<style scoped>
.offline-notes {
  margin: var(--ui-pad, 16px) auto;
  max-width: min(100%, 820px);
  padding: clamp(14px, 3vw, 26px);
  color: var(--text);
  background: var(--panel);
  border: 1px solid var(--border);
  border-radius: var(--ui-panel-radius, 12px);
  text-align: left;
  overflow-wrap: anywhere;
}
.offline-notes.is-locked {
  max-width: min(100%, 520px);
  margin-top: clamp(18px, 6vh, 60px);
}
.offline-notes h3 {
  margin: 0;
  font-size: var(--ui-title, 20px);
}
.vault-state {
  font-size: var(--ui-caption, 12px);
  padding: 3px 9px;
  border-radius: 7px;
  color: var(--blue);
  background: var(--blue-soft);
}
.offline-notes form {
  display: grid;
  gap: 12px;
  margin-top: 20px;
}
.offline-notes p {
  color: var(--muted);
  font-size: 14px;
  line-height: 1.65;
}
.offline-notes p.vault-warning {
  font-size: 13px;
  margin: 4px 0 0;
}
.offline-notes :is(button, input, select) {
  min-width: 0;
  max-width: 100%;
  font: inherit;
  min-height: var(--ui-control, 38px);
  padding: 6px 10px;
  border: 1px solid var(--ui-field-line, var(--border));
  border-radius: var(--ui-radius, 8px);
  background: var(--surface);
  color: inherit;
}
.offline-notes select {
  flex: 1 1 200px;
}
.offline-notes textarea {
  width: 100%;
  min-height: 35dvh;
  margin: 10px 0;
}
.offline-notes button {
  cursor: pointer;
}
.offline-notes button.accent {
  background: var(--blue);
  color: var(--on-accent);
  border-color: transparent;
}
.offline-notes details button {
  margin: 4px 6px 4px 0;
}
</style>
