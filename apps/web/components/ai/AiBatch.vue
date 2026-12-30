<script setup lang="ts">
import { ref, onBeforeUnmount } from 'vue';
import { diffLines } from 'diff';
import type { AiTurn } from '../../../../shared/ai-contracts';
import { createDraftStore, type DraftScope } from '../../drafts';
import AiMoveBatch from './AiMoveBatch.vue';
import { api, ApiError } from '../../api';
const props = defineProps<{ turn: AiTurn; scope: DraftScope; active?: string }>();
const emit = defineEmits<{
  refresh: [];
  activity: [kind: string, label: string, id: string, state: string];
}>();
type State = 'pending' | 'saved' | 'restored' | 'unknown';
type Plan = { id: string; path: string; before: string; after: string };
type Change = {
  id: string;
  path: string;
  delta: string;
  selected: boolean;
  state: State;
  message: string;
};
const items = ref<Change[]>([]),
  busy = ref(false),
  report = ref<string[]>([]);
let stopped = false;
const ticket = ref(''),
  moving = ref(false);
function release(token: string) {
  if (token) void api('/api/ai/approvals/' + token, 'DELETE').catch(() => {});
}
onBeforeUnmount(() => {
  stopped = true;
  release(ticket.value);
});
async function checkDraft(id: string) {
  if (id === props.active || (await createDraftStore({ scope: props.scope }).load(id)))
    throw Error('请先关闭笔记并处理草稿');
}
function delta(c: Plan) {
  return (
    diffLines(c.before, c.after, { maxEditLength: 256, timeout: 100 })
      ?.filter((part) => part.added || part.removed)
      .map((part) => (part.added ? '+ ' : '− ') + part.value)
      .join('\n') || ''
  );
}
async function preview() {
  if (busy.value || moving.value) return;
  busy.value = true;
  report.value = [];
  items.value = [];
  try {
    const changes = [];
    for (const p of props.turn.proposals || []) {
      const s = props.turn.sources.find(
        (source) => source.kind === 'note' && source.index === p.source,
      );
      if (!s?.noteId || !s.hash || !s.path) continue;
      try {
        await checkDraft(s.noteId);
        changes.push({ id: s.noteId, path: s.path, hash: s.hash, title: p.title, tags: p.tags });
      } catch (e) {
        report.value.push(s.title + ' · ' + String(e));
      }
    }
    if (!changes.length || stopped) return;
    const result = await api<{ ticket: string; items: Plan[]; skipped: string[] }>(
      '/api/ai/approvals',
      'POST',
      { items: changes },
    );
    if (stopped) {
      release(result.ticket);
      return;
    }
    ticket.value = result.ticket;
    report.value.push(...result.skipped);
    items.value = result.items.map((plan) => ({
      id: plan.id,
      path: plan.path,
      state: 'pending',
      message: '',
      selected: false,
      delta: delta(plan),
    }));
  } catch (e) {
    report.value.push(String(e));
  } finally {
    busy.value = false;
  }
}
async function execute(c: Change, op: 'save' | 'undo' | 'status') {
  if (op !== 'status') await checkDraft(c.id);
  if (stopped) return;
  try {
    const result = await api<{ status: State }>('/api/ai/approvals/apply', 'POST', {
      ticket: ticket.value,
      id: c.id,
      op,
    });
    c.state = result.status;
    c.selected = false;
    emit(
      'activity',
      'organize',
      c.path + ' · ' + result.status,
      crypto.randomUUID(),
      result.status === 'pending' ? 'skipped' : 'done',
    );
    c.message = c.state === 'restored' ? '已撤销' : c.state === 'saved' ? '已保存' : '尚未执行';
  } catch (e) {
    if (!(e instanceof ApiError) || e.status === 0 || e.status >= 500 || e.data?.retryable)
      c.state = 'unknown';
    emit(
      'activity',
      'organize',
      c.path + ' · ' + op,
      crypto.randomUUID(),
      c.state === 'unknown' ? 'check' : 'failed',
    );
    throw e;
  }
}
async function commit(op: 'undo' | 'save' | 'status') {
  const checked = items.value.filter((c) =>
    op === 'status'
      ? c.state === 'unknown'
      : c.selected && c.state === (op === 'save' ? 'pending' : 'saved'),
  );
  if (!checked.length || busy.value || moving.value) return;
  if (
    op !== 'status' &&
    !confirm(
      '确认' +
        (op === 'undo' ? '撤销' : '保存') +
        '选中的 ' +
        checked.length +
        ' 篇笔记？将逐项核对版本、分享范围和草稿。',
    )
  )
    return;
  busy.value = true;
  try {
    for (const c of checked) {
      if (stopped) return;
      try {
        await execute(c, op);
      } catch (e) {
        c.message = (c.state === 'unknown' ? '结果待核对 · ' : '') + String(e);
      }
    }
    emit('refresh');
  } finally {
    busy.value = false;
  }
}
</script>
<template>
  <section class="batch">
    <button v-if="!items.length" :disabled="busy || moving" @click="preview">
      预览批量标题与标签
    </button>
    <p v-for="(r, i) in report" :key="i">{{ r }}</p>
    <template v-if="items.length">
      <p>
        仅修改选中笔记的标题和标签。核对有效期 15
        分钟，关闭会话或过期后可通过笔记历史恢复。移动目录会单独预览和确认。
      </p>
      <label v-for="c in items" :key="c.id">
        <input
          type="checkbox"
          v-model="c.selected"
          :disabled="busy || moving || !c.delta || ['unknown', 'restored'].includes(c.state)"
        />{{ c.path }} · {{ c.message }}
        <pre>{{ c.delta || '差异过大，请单独核对' }}</pre>
      </label>
      <button
        :disabled="busy || moving || !items.some((c) => c.selected && c.state === 'pending')"
        @click="commit('save')"
      >
        确认选中修改
      </button>
      <button
        :disabled="busy || moving || !items.some((c) => c.selected && c.state === 'saved')"
        @click="commit('undo')"
      >
        撤销选中修改
      </button>
      <button
        v-if="items.some((c) => c.state === 'unknown')"
        :disabled="busy || moving"
        @click="commit('status')"
      >
        核对执行结果
      </button>
    </template>
    <AiMoveBatch
      :turn="turn"
      :scope="scope"
      :active="active"
      :ticket="ticket"
      :locked="busy"
      @refresh="emit('refresh')"
      @busy="moving = $event"
      @activity="(label, id, state) => emit('activity', 'move', label, id, state)"
    />
  </section>
</template>
<style scoped>
.batch {
  padding: 12px;
  border: 1px solid #8884;
  border-radius: 10px;
}
.batch pre {
  max-height: 180px;
  overflow: auto;
  white-space: pre-wrap;
}
.batch button {
  cursor: pointer;
  color: inherit;
  background: var(--surface);
  border: 1px solid #8885;
  border-radius: 7px;
  padding: 7px;
}
</style>
