<script setup lang="ts">
import { computed, ref, onBeforeUnmount } from 'vue';
import type { AiTurn } from '../../../../shared/ai-contracts';
import { referenceIssueMessage, type OrganizationOperation } from '../../../../shared/organization-contracts';
import { api, ApiError } from '../../api';
import { createDraftStore, type DraftScope } from '../../drafts';
import { prepareOperationPreviews, withOperationPreviews } from '../../diagrams/operation-previews';

const props = defineProps<{
  turn: AiTurn;
  scope: DraftScope;
  active?: string;
  ticket: string;
  locked: boolean;
}>();
const emit = defineEmits<{ refresh: [];busy:[value:boolean];activity:[label:string,id:string,state:string] }>();
type Move = { action: { noteId: string }; from: string; to: string };
type Preview = { selection?: string; moves: Move[]; skipped: string[] };
type Change = { id: string; from: string; to: string; delta: string };
type Review = { requestId: string; changes: Change[]; expires: number };
type Pending = { requestId: string; undoOf?: string };
type Reply = { operation: OrganizationOperation | null };
const request = computed(
  () =>
    props.turn.proposals?.flatMap((p) => {
      const s = props.turn.sources.find((v) => v.index === p.source && v.kind === 'note');
      if (
        !s?.noteId ||
        !s.path ||
        !s.hash ||
        !p.folder ||
        s.path.split('/').slice(0, -1).join('/') === p.folder
      )
        return [];
      return [{ id: s.noteId, path: s.path, hash: s.hash, folder: p.folder }];
    }) || [],
);
const available = ref<(Move & { checked: boolean })[]>([]),
  errors = ref<string[]>([]),
  busy = ref(false),
  notice = ref(''),
  selection = ref(''),
  review = ref<Review>(),
  operation = ref(''),
  undoId = ref(''),
  awaiting = ref<OrganizationOperation>(),
  pending = ref<Pending>();
let alive = true;
onBeforeUnmount(() => {
  alive = false;
});
async function run(fn: () => Promise<void>) {
  if (busy.value || props.locked) return;
  busy.value = true;
  emit('busy', true);
  notice.value = '';
  errors.value = [];
  try {
    await fn();
  } catch (e) {
    errors.value.push(e instanceof Error ? e.message : '目录整理未完成');
  } finally {
    busy.value = false;
    emit('busy', false);
  }
}
async function checkDrafts(changes: Array<Pick<Change, 'id' | 'from' | 'to'>>) {
  const store = createDraftStore({ scope: props.scope });
  const drafts = await Promise.all(changes.map((c) => store.load(c.id)));
  const conflict = changes.find((c, i) => props.active === c.id || drafts[i]);
  if (conflict)
    throw Error(
      '当前编辑页或本地草稿涉及「' +
        (operation.value ? conflict.to : conflict.from) +
        '」，请先核对',
    );
  if (!alive) throw Error('会话已关闭');
}
async function preview() {
  await run(async () => {
    review.value = undefined;
    available.value = [];
    const result = await api<Preview>('/api/ai/move-preview', 'POST', {
      items: request.value,
      ticket: props.ticket || undefined,
    });
    selection.value = result.selection || '';
    errors.value = result.skipped;
    for (const move of result.moves) {
      if (!alive) return;
      try {
        await checkDrafts([{ id: move.action.noteId, from: move.from, to: move.to }]);
        available.value.push({ ...move, checked: false });
      } catch (e) {
        errors.value.push(move.from + ' · ' + String(e));
      }
    }
    if (!available.value.length && !errors.value.length) notice.value = '没有待移动的笔记。';
  });
}
async function inspect() {
  await run(async () => {
    const ids = available.value.filter((m) => m.checked).map((m) => m.action.noteId);
    if (!ids.length || !selection.value) return;
    const result = await withOperationPreviews(() =>
      api<Review>(
        '/api/ai/move-review',
        'POST',
        { selection: selection.value, ids },
        { timeoutMs: 60000 },
      ),
    );
    await checkDrafts(result.changes);
    review.value = result;
  });
}
const failure: Record<string, string> = {
  AI_PUBLISHED: '关联笔记或目录已公开，已停止操作',
  AI_STALE: '笔记、路径或引用已变化，请重新预览',
  AI_EXPIRED: '审批已过期或资料库已变更，请重新预览',
  UNDO_CONFLICT: '移动后的文件或引用已变化，无法自动撤销',
  VERSION_CONFLICT: '笔记版本已变化，请重新预览',
  STRUCTURE_VERSION_CONFLICT: '资料库目录已变化，请重新预览',
};
async function follow(current: OrganizationOperation, intent: Pending) {
  awaiting.value = undefined;
  for (let attempt = 0; alive && attempt < 240; attempt++) {
    if (current.status === 'succeeded') {
      pending.value = undefined;
      undoId.value = '';
      available.value = [];
      selection.value = '';
      if (intent.undoOf) {
        operation.value = '';
        review.value = undefined;
        notice.value = '已撤销目录调整。';
      } else {
        operation.value = current.result?.undoAvailable ? current.operationId : '';
        if (!operation.value) review.value = undefined;
        notice.value = '已移动选中的笔记。需要取消时请先撤销移动，再处理标题和标签。';
      }
      emit('activity',notice.value,intent.requestId,'done');
      emit('refresh');
      return;
    }
    if (current.status === 'cancelled' || current.status === 'failed') {
      pending.value = undefined;
      undoId.value = '';
      if (!intent.undoOf) review.value = undefined;
      emit('activity','移动操作未完成',intent.requestId,'failed');
      const code = current.error?.code;
      if (code === 'UNSUPPORTED_REFERENCE') throw Error(referenceIssueMessage(current.error?.reference));
      throw Error((code && failure[code]) || code || '操作未完成，请重新核对');
    }
    if (current.status === 'needs_reconciliation')
      throw Error('目录操作待恢复，请到整理记录中核对进度。');
    if (current.status === 'awaiting_preview') {
      awaiting.value = current;
      notice.value = '涉及图形引用，需要补充图形预览后继续原操作。';
      return;
    }
    await new Promise((resolve) => setTimeout(resolve, 500));
    if (!alive) return;
    current = await api<OrganizationOperation>(
      '/api/organization/operations/' + current.operationId,
    );
  }
  throw Error('操作仍在处理中，请稍后核对结果');
}
async function resume() {
  await run(async () => {
    const intent = pending.value,
      plan = review.value,
      current = awaiting.value;
    if (!intent || !plan || !current) return;
    await checkDrafts(plan.changes);
    if (!(await prepareOperationPreviews(current))) throw Error('操作计划缺少图形准备信息');
    await checkDrafts(plan.changes);
    awaiting.value = undefined;
    const result = await api<Reply>(
      '/api/organization/operations/' + current.operationId + '/resume',
      'POST',
      {},
    );
    if (!result.operation) throw Error('未收到操作回执，请核对结果');
    await follow(result.operation, intent);
  });
}
async function submit(undo = false) {
  const plan = review.value;
  if (!plan || pending.value || undo !== !!operation.value) return;
  await run(async () => {
    if (!undo && Date.now() >= plan.expires) {
      review.value = undefined;
      throw Error(failure.AI_EXPIRED);
    }
    const message = undo
      ? '撤销刚才的目录调整并恢复关联路径？'
      : '确认按预览移动并更新引用？共涉及 ' + plan.changes.length + ' 篇笔记。';
    if (!confirm(message)) return;
    await checkDrafts(plan.changes);
    if (undo) undoId.value ||= crypto.randomUUID();
    const intent = undo
      ? { requestId: undoId.value, undoOf: operation.value }
      : { requestId: plan.requestId };
    pending.value = intent;
    let result: Reply;
    try {
      result = await api<Reply>('/api/ai/move-apply', 'POST', intent);
    } catch (e) {
      if (e instanceof ApiError && e.status >= 400 && e.status < 500 && !e.data?.retryable) {
        pending.value = undefined;
        if (!undo) review.value = undefined;
      }
      throw e;
    }
    if (!result.operation) throw Error('未收到操作回执，请核对结果');
    await follow(result.operation, intent);
  });
}
async function verifyReceipt() {
  await run(async () => {
    const intent = pending.value,
      plan = review.value;
    if (!intent || !plan) return;
    const { operation: result } = await api<Reply>('/api/ai/move-status', 'POST', intent);
    if (!result) {
      pending.value = undefined;
      awaiting.value = undefined;
      notice.value = '尚未查到回执，未自动重试。请核对后再次确认。';
      return;
    }
    await follow(result, intent);
  });
}
</script>
<template>
  <section class="ai-moves" v-if="request.length">
    <button v-if="!pending && !operation" :disabled="busy || locked" @click="preview">
      预览批量移动目录
    </button>
    <p v-if="notice" role="status">{{ notice }}</p>
    <p v-for="(message, i) in errors" :key="i" role="alert">{{ message }}</p>
    <label v-for="m in available" :key="m.action.noteId">
      <input
        type="checkbox"
        v-model="m.checked"
        :disabled="busy || locked || !!pending"
        @change="review = undefined"
      />
      {{ m.from }} → {{ m.to }}
    </label>
    <button
      v-if="available.length && !review"
      :disabled="busy || locked || !available.some((m) => m.checked)"
      @click="inspect"
    >
      核对目录与引用差异
    </button>
    <template v-if="review && !operation">
      <p>共涉及 {{ review.changes.length }} 篇笔记。确认前请核对以下路径和改动。</p>
      <div v-for="change in review.changes" :key="change.id">
        <strong>{{ change.from }}</strong>
        <span v-if="change.from !== change.to"> → {{ change.to }}</span>
        <span v-else> · 更新引用</span>
        <pre v-if="change.delta">{{ change.delta }}</pre>
      </div>
      <button v-if="!pending" :disabled="busy || locked" @click="submit()">确认选中移动</button>
    </template>
    <button v-if="pending" :disabled="busy || locked" @click="verifyReceipt">
      {{ pending.undoOf ? '核对撤销结果' : '按原请求核对移动' }}
    </button>
    <button v-else-if="operation" :disabled="busy || locked" @click="submit(true)">
      撤销目录调整
    </button>
    <button v-if="awaiting" :disabled="busy || locked" @click="resume">准备图形预览并继续</button>
  </section>
</template>
<style scoped>
.ai-moves {
  padding-block: 8px;
  overflow-wrap: anywhere;
}
.ai-moves pre {
  max-height: 180px;
  overflow: auto;
  white-space: pre-wrap;
}
.ai-moves label {
  display: block;
  margin-block: 8px;
}
.ai-moves button {
  cursor: pointer;
  color: inherit;
  background: var(--surface);
  border: 1px solid #8885;
  border-radius: 7px;
  padding: 7px;
}
</style>
