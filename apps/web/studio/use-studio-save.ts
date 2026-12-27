import { ref, shallowRef, type Ref } from 'vue';
import { api, ApiError } from '../api';
import { type StudioSnapshot, type Studio, studioSchema } from '../../../shared/studio';
import {
  rebaseStudio,
  studioChanges,
  applyChanges,
  type StudioConflict,
} from '../../../shared/studio-changes';
import { studioLimit, studioUsage } from '../../../shared/studio-integrity';

const key = (scope: string) => 'dooknow.studio.pending.v1:' + scope;
const copy = (value: Studio): Studio => JSON.parse(JSON.stringify(value));
const changed = (a: Studio, b: Studio) => JSON.stringify(a) !== JSON.stringify(b);

export function useStudioSave(model: Ref<StudioSnapshot | undefined>) {
  const saving = ref(false),
    dirty = ref(false),
    problem = ref(''),
    cached = ref(false);
  const conflicts = shallowRef<StudioConflict[]>([]);
  let baseline: Studio;
  let competing: StudioSnapshot | undefined;
  function remember() {
    const snapshot = model.value;
    if (!snapshot) return;
    cached.value = false;
    try {
      const id = key(snapshot.scope);
      if (!dirty.value && !saving.value) {
        sessionStorage.removeItem(id);
        return;
      }
      const changes = studioChanges(baseline, snapshot.data);
      sessionStorage.setItem(id, JSON.stringify({ version: snapshot.version, baseline, changes }));
      cached.value = true;
    } catch {
      /* A blocked session store must never block an online save. */
    }
  }
  function reconcile(server: StudioSnapshot, prefer?: 'remote' | 'local') {
    const snapshot = model.value!;
    if (snapshot.scope !== server.scope) throw Error('知识库已切换，请回到原知识库核对修改。');
    const result = rebaseStudio(baseline, copy(snapshot.data), server.data, prefer);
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
      const saved = JSON.parse(raw);
      const original = studioSchema.parse(saved.baseline);
      const draft = applyChanges(original, saved.changes);
      baseline = original;
      model.value = { scope: snapshot.scope, version: saved.version, data: draft };
      if (reconcile(snapshot) && dirty.value)
        problem.value = '已恢复当前标签页未提交的编辑，请核对后保存。';
      remember();
    } catch {
      problem.value = '本页上次的编辑副本无法恢复。请核对资料后再继续。';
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
        if (studioUsage(sent).total > studioLimit)
          throw Error('超过 1.8 MB 工作台容量，请精简本次修改后重试。');
        try {
          const payload =
            changes.length > 1000 || JSON.stringify(changes).length > JSON.stringify(sent).length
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
  async function resolve(side: 'local' | 'remote') {
    if (!competing || saving.value) return;
    if (
      !confirm(
        side === 'local'
          ? '冲突处采用本页内容并提交？其他页面的非冲突修改仍会保留。'
          : '冲突处采用服务器内容？本页非冲突修改仍将提交。',
      )
    )
      return;
    if (reconcile(competing, side)) {
      problem.value = '';
      if (dirty.value) await save();
      else remember();
    }
  }
  return { initialize, saving, dirty, problem, cached, conflicts, resolve, save };
}
