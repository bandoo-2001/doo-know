import { ref, shallowRef, type Ref } from 'vue';
import { api, ApiError } from '../api';
import type { StudioSnapshot, Studio } from '../../../shared/studio';
import { makePending, restorePending } from './studio-draft';
import {
  rebaseStudio,
  studioChanges,
  type StudioConflict,
  type StudioResolution,
} from '../../../shared/studio-changes';
import { fillDeferred } from '../../../shared/studio-lazy';
import { pageMemory } from './page-memory';
import { studioLimit, studioUsage } from '../../../shared/studio-integrity';

const key = (scope: string) => 'dooknow.studio.pending.v1:' + scope;
const copy = (value: Studio): Studio => JSON.parse(JSON.stringify(value));
const changed = (a: Studio, b: Studio) => JSON.stringify(a) !== JSON.stringify(b);

export async function readStudio(tables = 'none') {
  const snapshot = await api<StudioSnapshot>('/api/studio', 'GET', undefined, {
    studioTables: tables,
    studioWindow: true,
  });
  if (!snapshot.deferred) return snapshot;
  let pending = false;
  try {
    pending = !!sessionStorage.getItem(key(snapshot.scope));
  } catch {
    /* online only */
  }
  if (!pending) return snapshot;
  // A draft from another view may include rows this view did not request.
  const full = await api<StudioSnapshot>('/api/studio');
  if (full.scope !== snapshot.scope || full.deferred) throw Error('工作台已变化，请重新载入草稿');
  return full;
}

export function useStudioSave(model: Ref<StudioSnapshot | undefined>) {
  const saving = ref(false),
    dirty = ref(false),
    problem = ref(''),
    cached = ref(false);
  const conflicts = shallowRef<StudioConflict[]>([]);
  const unreadableDraft = ref('');
  let baseline: Studio;
  let competing: StudioSnapshot | undefined;
  async function hydrate(table?: string) {
    const target = model.value;
    if (!target?.deferred || (table && !target.deferred[table])) return;
    if (dirty.value || saving.value) throw Error('请等待保存完成后再载入');
    const version = target.version;
    const loaded = await api<StudioSnapshot>('/api/studio', 'GET', undefined, {
      studioTables: table,
    });
    if (
      model.value !== target ||
      target.version !== version ||
      loaded.version !== version ||
      dirty.value ||
      saving.value ||
      (table ? loaded.deferred?.[table] : loaded.deferred)
    )
      throw Error('资料已更新，请先刷新再核对');
    fillDeferred(baseline, target, loaded);
  }
  function pendingCopy() {
    const snapshot = model.value;
    if (!snapshot) return '';
    return JSON.stringify(makePending(snapshot.scope, snapshot.version, baseline, snapshot.data));
  }
  function remember() {
    const snapshot = model.value;
    if (!snapshot) return;
    cached.value = false;
    try {
      const id = key(snapshot.scope);
      if (unreadableDraft.value) return;
      if (!dirty.value && !saving.value) {
        sessionStorage.removeItem(id);
        pageMemory(snapshot.scope, 'manual-merge').write();
        return;
      }
      sessionStorage.setItem(id, pendingCopy());
      cached.value = true;
    } catch {
      /* A blocked session store must never block an online save. */
    }
  }
  function reconcile(server: StudioSnapshot, prefer?: StudioResolution) {
    const snapshot = model.value!;
    if (snapshot.scope !== server.scope) throw Error('知识库已切换，请回到原知识库核对修改。');
    if (snapshot.deferred) {
      if (server.deferred) throw Error('请完整载入服务器数据后核对。');
      fillDeferred(baseline, snapshot, server);
    }
    const result = rebaseStudio(baseline, copy(snapshot.data), server.data, prefer);
    if (prefer && JSON.stringify(result.conflicts) !== JSON.stringify(conflicts.value)) {
      conflicts.value = result.conflicts;
      problem.value = '本页内容已变化，请重新核对。';
      return false;
    }
    if (result.conflicts.length && !prefer) {
      competing = server;
      conflicts.value = result.conflicts;
      problem.value = '双方修改了相同内容，请核对冲突后再提交。';
      dirty.value = true;
      return false;
    }
    competing = undefined;
    conflicts.value = [];
    baseline = copy(server.data);
    snapshot.data = result.data;
    snapshot.version = server.version;
    dirty.value = changed(result.data, baseline);
    return true;
  }
  function initialize(snapshot: StudioSnapshot) {
    const discard = dirty.value;
    const fresh = copy(snapshot.data);
    baseline = copy(fresh);
    model.value = snapshot;
    competing = undefined;
    conflicts.value = [];
    problem.value = '';
    dirty.value = false;
    cached.value = false;
    unreadableDraft.value = '';
    if (discard) {
      remember();
      return;
    }
    let raw: string | null;
    try {
      raw = sessionStorage.getItem(key(snapshot.scope));
    } catch {
      return;
    }
    if (!raw) return;
    try {
      const { original, draft, version, deferred } = restorePending(snapshot.scope, fresh, raw);
      baseline = original;
      model.value = {
        scope: snapshot.scope,
        version,
        data: draft,
        deferred,
      };
      if (reconcile(snapshot) && dirty.value)
        problem.value = '已恢复当前标签页未提交的编辑，请核对后保存。';
      remember();
    } catch {
      baseline = copy(fresh);
      model.value = snapshot;
      unreadableDraft.value = raw;
      problem.value = '上次修改的目标已发生变化，无法直接恢复。请先下载待核对内容。';
    }
  }
  function discardUnreadable() {
    if (
      !model.value ||
      !unreadableDraft.value ||
      !confirm('确认已核对上次修改并丢弃本标签页的暂存记录？服务器内容会保留。')
    )
      return;
    try {
      sessionStorage.removeItem(key(model.value.scope));
      pageMemory(model.value.scope, 'manual-merge').write();
      unreadableDraft.value = '';
      problem.value = '';
    } catch {
      problem.value = '无法清除暂存，请检查浏览器存储权限。';
    }
  }
  async function save() {
    dirty.value = true;
    if (!model.value || saving.value) return;
    // Edits can continue while a conflict is being reviewed. A reload must
    // also recover edits made after the first failed save.
    if (conflicts.value.length) {
      if (competing) {
        const result = rebaseStudio(baseline, copy(model.value.data), competing.data);
        if (!result.conflicts.length) reconcile(competing);
        else conflicts.value = result.conflicts;
      }
      remember();
      if (conflicts.value.length) return;
      if (!dirty.value) {
        problem.value = '';
        return;
      }
    }
    saving.value = true;
    problem.value = '';
    let attempts = 0;
    const current = model.value;
    try {
      while (dirty.value) {
        const sent = copy(current.data);
        const changes = studioChanges(baseline, sent);
        dirty.value = false;
        if (!changes.length) break;
        remember();
        if (studioUsage(sent, current.deferred).total > studioLimit)
          throw Error('超过 ' + studioLimit / 1_000_000 + ' MB 工作台容量，请精简本次修改后重试。');
        try {
          const payload = current.deferred
            ? { changes, deferred: Object.keys(current.deferred) }
            : changes.length > 1000 || JSON.stringify(changes).length > JSON.stringify(sent).length
              ? { data: sent }
              : { changes };
          const response = await api<{ version: number; scope: string }>('/api/studio', 'PUT', {
            scope: current.scope,
            version: current.version,
            ...payload,
          });
          baseline = sent;
          current.version = response.version;
          dirty.value = changed(sent, current.data);
        } catch (e) {
          if (!(e instanceof ApiError) || e.status !== 409 || attempts++ >= 3) throw e;
          const latest = await api<StudioSnapshot>('/api/studio');
          if (latest.scope !== current.scope || latest.version === current.version) throw e;
          if (!reconcile(latest)) break;
        }
      }
    } catch (e) {
      dirty.value = true;
      problem.value = e instanceof Error ? e.message : '保存未完成，请重试';
    } finally {
      saving.value = false;
      remember();
    }
  }
  async function resolve(side: StudioResolution) {
    if (!competing || saving.value) return;
    if (
      !confirm(
        Array.isArray(side)
          ? '按每一项选定的结果提交？双方没有冲突的修改会保留。'
          : side === 'local'
            ? '冲突处采用本页内容并提交？其他页面的非冲突修改仍会保留。'
            : '冲突处采用服务器内容？本页非冲突修改仍将提交。',
      )
    )
      return;
    try {
      if (reconcile(competing, side)) {
        problem.value = '';
        if (dirty.value) await save();
        else remember();
      }
    } catch (e) {
      problem.value = e instanceof Error ? e.message : '请核对合并内容';
    }
  }
  return {
    initialize,
    hydrate,
    saving,
    dirty,
    problem,
    cached,
    conflicts,
    resolve,
    save,
    pendingCopy,
    unreadableDraft,
    discardUnreadable,
  };
}
