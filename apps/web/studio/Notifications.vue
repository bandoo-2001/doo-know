<script setup lang="ts">
import { computed, ref, onMounted, onBeforeUnmount, watch } from 'vue';
import Icon from '../components/Icon.vue';
import { api } from '../api';
import { startVisiblePoll } from '../visible-poll';
import { syncMessage } from './sync';
import type { AiThread } from '../../../shared/ai-contracts';
import type { WriteConflictList } from '../../../shared/knowledge-contracts';
import type { ToDooReminderCard, ToDooReminderFeed } from '../../../shared/to-doo-reminders';
import './studio.css';
const emit = defineEmits<{
  thread: [id: string];
  action: [key: string, id?: string];
  reminder: [card: ToDooReminderCard];
}>();
const sources = { conflict: '冲突', task: '提醒', ai: '助手' };
type Source = keyof typeof sources;
type Notice = {
  key: string;
  source: Source;
  title: string;
  route: string;
  target?: string;
  card?: ToDooReminderCard;
};
const order: Source[] = ['conflict', 'task', 'ai'];
const groups = ref<Record<Source, Notice[]>>({ conflict: [], task: [], ai: [] });
const seen = ref<string[]>([]);
const source = ref<Source | ''>('');
const unreadOnly = ref(false);
const expanded = ref(false);
const limit = ref(20);
const ready = ref(false);
const failures = ref<Partial<Record<Source, boolean>>>({});
const loading = ref<Partial<Record<Source, boolean>>>({});
const next = ref<Partial<Record<Source, number>>>({});
const missed = ref(0);
const readKeys = computed(() => new Set(seen.value));
const alerts = computed(() => order.flatMap((s) => groups.value[s]));
const matching = computed(() => (source.value ? groups.value[source.value] : alerts.value));
const unread = computed(() => matching.value.filter((a) => !readKeys.value.has(a.key)));
const filtered = computed(() => (unreadOnly.value ? unread.value : matching.value));
const preview = computed(() => filtered.value.slice(0, expanded.value ? limit.value : 4));
const onScreen = computed(() => preview.value.filter((a) => !readKeys.value.has(a.key)));
const incoming = ref<
  Partial<Record<Source, { items: Notice[]; cursor?: number; missed?: number }>>
>({});
const staged = computed(() => order.filter((s) => !!incoming.value[s]));
const newCount = computed(() =>
  staged.value.reduce((count, s) => {
    const existing = new Set(groups.value[s].map((item) => item.key));
    return count + (incoming.value[s]?.items.filter((item) => !existing.has(item.key)).length ?? 0);
  }, 0),
);
function acceptIncoming() {
  for (const s of staged.value) {
    const data = incoming.value[s]!;
    groups.value[s] = data.items;
    next.value[s] = data.cursor;
    if (s === 'task') missed.value = data.missed ?? 0;
  }
  incoming.value = {};
  limit.value = 20;
}
watch(expanded, (open) => {
  if (!open) acceptIncoming();
});
const pending = computed(() =>
  order.filter((s) => (!source.value || s === source.value) && next.value[s] !== undefined),
);
const failed = computed(() => order.filter((s) => failures.value[s]));
const hasMore = computed(() => !!pending.value.length || filtered.value.length > limit.value);
watch([source, unreadOnly], () => {
  expanded.value = false;
  limit.value = 20;
});
let key = '';
const scopeError = ref(false);
let active = true;
let stop: (() => void) | undefined;
function loadRead() {
  try {
    const values: unknown = JSON.parse(localStorage.getItem(key) || '[]');
    if (Array.isArray(values))
      seen.value = values.filter((v) => typeof v === 'string').slice(-5000);
  } catch {
    /* Reading is still possible without storage. */
  }
}
function storageChanged(event: StorageEvent) {
  if (event.key === key) loadRead();
}
async function initialize() {
  scopeError.value = false;
  try {
    const { scope } = await api<{ scope: string }>('/api/studio/revision');
    if (!active) return;
    key = 'dooknow.notice.read:' + scope;
  } catch {
    scopeError.value = true;
    return;
  }
  loadRead();
  window.addEventListener('storage', storageChanged);
  window.addEventListener('focus', refresh);
  stop = startVisiblePoll(refresh, 60000);
}
onMounted(initialize);
onBeforeUnmount(() => {
  active = false;
  stop?.();
  window.removeEventListener('storage', storageChanged);
  window.removeEventListener('focus', refresh);
});

async function fetchPage(s: Source, offset = 0) {
  if (loading.value[s]) return;
  loading.value[s] = true;
  try {
    let cursor: number | undefined;
    let older: number | undefined;
    const list: Notice[] = [];
    if (s === 'conflict') {
      const c = await api<WriteConflictList>('/api/maintenance/conflicts');
      for (const conflict of [...c.items, ...c.syncConflicts, ...(c.organizationConflicts || [])]) {
        const target = 'operationId' in conflict ? conflict.operationId : conflict.id;
        list.push({
          source: s,
          key: 'conflict:' + target,
          route: 'status',
          target,
          title:
            'relativePath' in conflict
              ? '核对写入 · ' + conflict.relativePath
              : '有待核对的写入或同步冲突',
        });
      }
    } else if (s === 'task') {
      const feed = await api<ToDooReminderFeed>(
        '/api/to-doo/reminders/pending' + (offset ? '?offset=' + offset : ''),
      );
      cursor = feed.nextOffset;
      older = feed.missedCount;
      for (const card of feed.reminders)
        list.push({
          source: s,
          key: 'task:' + card.event.id + ':' + card.event.deliveryGeneration,
          title: '到期 · ' + card.event.title,
          route: 'notifications',
          card,
        });
    } else {
      if (!offset) {
        const due = await api<
          { thread: string; due: string; seq: number; revision: number; question: string }[]
        >('/api/ai/alerts').catch(() => []);
        for (const item of due)
          list.push({
            source: s,
            key: ['review', item.thread, item.seq, item.due, item.revision].join(':'),
            title: '到期复习 · ' + item.question,
            route: 'ai:' + item.thread,
          });
      }
      const result = await api<AiThread[]>('/api/ai/conversations?offset=' + offset);
      if (result.length > 30) cursor = offset + 30;
      for (const thread of result.slice(0, 30))
        list.push({
          source: s,
          key: 'ai:' + thread.id + ':' + thread.updated,
          title: thread.title || '未命名会话',
          route: 'ai:' + thread.id,
        });
    }
    delete failures.value[s];
    if (!offset && expanded.value && ready.value) {
      const prior = groups.value[s];
      if (
        list.some((item, i) => prior[i]?.key !== item.key) ||
        (cursor === undefined && prior.length !== list.length) ||
        (s === 'task' && missed.value !== older)
      ) {
        incoming.value[s] = { items: list, cursor, missed: older };
      } else delete incoming.value[s];
      return;
    }
    if (s === 'task') missed.value = older ?? 0;
    const rows = offset ? [...groups.value[s], ...list] : list;
    groups.value[s] = [...new Map(rows.map((entry) => [entry.key, entry])).values()];
    next.value[s] = cursor;
    if (!offset) delete incoming.value[s];
  } catch {
    // Preserve already-read pages and let the user retry just the failed source.
    failures.value[s] = true;
    retryOffset[s] = offset;
  } finally {
    loading.value[s] = false;
  }
}
const retryOffset: Partial<Record<Source, number>> = {};
async function refresh() {
  await Promise.all(order.map((s) => fetchPage(s)));
  ready.value = true;
}
async function more() {
  if (filtered.value.length <= limit.value)
    await Promise.all(pending.value.map((s) => fetchPage(s, next.value[s])));
  limit.value += 20;
}
function mark(keys: string[]) {
  seen.value = [...new Set([...seen.value, ...keys])].slice(-5000);
  try {
    localStorage.setItem(key, JSON.stringify(seen.value));
  } catch {}
}
function open(item: (typeof alerts.value)[number]) {
  mark([item.key]);
  if (item.card) emit('reminder', item.card);
  else if (item.route.startsWith('ai:')) emit('thread', item.route.slice(3));
  else emit('action', item.route, item.target);
}
</script>
<template>
  <div class="studio notice-center">
    <p v-if="scopeError" role="alert">
      无法读取当前知识库。<button @click="initialize">重试</button>
    </p>
    <p v-if="syncMessage">{{ syncMessage }}</p>
    <div v-if="staged.length" class="notice-banner" role="status">
      <span>{{ newCount ? '有 ' + newCount + ' 条新消息' : '通知有变化' }}</span>
      <button type="button" class="quiet" @click="acceptIncoming">显示最新</button>
    </div>
    <div v-for="s in failed" :key="s" class="notice-controls" role="status">
      <span>{{ sources[s] }}暂不可用</span>
      <button class="quiet" :disabled="loading[s]" @click="fetchPage(s, retryOffset[s])">
        重试{{ sources[s] }}
      </button>
    </div>
    <div v-if="alerts.length || source || unreadOnly" class="notice-filters">
      <select v-model="source" aria-label="通知来源">
        <option value="">全部来源</option>
        <option v-for="(label, value) in sources" :key="value" :value="value">{{ label }}</option>
      </select>
      <button :aria-pressed="unreadOnly" @click="unreadOnly = !unreadOnly">
        仅未读 · {{ unread.length }}
      </button>
    </div>
    <p v-if="source === 'ai'" class="hint">最近会话，已读状态只在本机生效。</p>
    <p v-if="(!source || source === 'task') && missed" class="hint">
      另有 {{ missed }} 条较早的提醒，可在全部任务提醒中核对。
    </p>
    <p v-if="!ready && !scopeError" role="status">等待获取通知…</p>
    <p v-else-if="!filtered.length && (source || unreadOnly)">
      当前条件下没有通知
      <button
        class="quiet"
        @click="
          source = '';
          unreadOnly = false;
        "
      >
        清除筛选
      </button>
    </p>
    <p v-else-if="ready && !alerts.length && !failed.length">暂无提醒</p>
    <button
      class="item notice-item"
      v-for="item in preview"
      :key="item.key"
      :class="{ unread: !readKeys.has(item.key) }"
      @click="open(item)"
    >
      <span
        class="notice-source"
        :aria-label="(readKeys.has(item.key) ? '已读' : '未读') + sources[item.source]"
        >{{ item.source === 'ai' ? '会话' : sources[item.source] }}</span
      >
      <span>{{ item.title }}</span>
      <Icon name="forward" :size="14" />
    </button>
    <div
      v-if="filtered.length > 4 || unread.length || pending.length || expanded"
      class="notice-controls"
    >
      <button
        v-if="filtered.length > 4 || expanded"
        class="quiet"
        :aria-expanded="expanded"
        @click="expanded = !expanded"
      >
        {{ expanded ? '收起' : hasMore ? '展开通知' : '查看全部 ' + filtered.length + ' 项' }}
      </button>
      <button
        v-if="hasMore && (expanded || filtered.length <= 4)"
        class="quiet"
        :disabled="pending.some((s) => loading[s]) || !!staged.length"
        @click="
          expanded = true;
          more();
        "
      >
        加载更多通知
      </button>
      <button
        v-if="onScreen.length && onScreen.length < unread.length"
        class="quiet"
        @click="mark(onScreen.map((i) => i.key))"
      >
        仅标记可见 {{ onScreen.length }} 项已读
      </button>
      <button v-if="unread.length" class="quiet" @click="mark(unread.map((i) => i.key))">
        {{ source ? '本机标记该来源已读' : '本机标为已读' }} · 已载入 {{ unread.length }} 项
      </button>
    </div>
    <p v-if="expanded" class="hint" role="status">
      当前显示 {{ preview.length }} 项 · 已载入 {{ filtered.length }} 项{{
        pending.length ? '，还有后续消息' : ''
      }}
    </p>
    <div class="notice-controls">
      <button @click="emit('action', 'notifications')">全部任务提醒</button>
      <button @click="emit('action', 'status')">后台状态</button>
    </div>
  </div>
</template>
<style scoped>
.notice-center {
  max-height: 66dvh;
  overflow-y: auto;
  overscroll-behavior: contain;
}
.notice-item span {
  overflow-wrap: anywhere;
}
.notice-banner {
  display: flex;
  align-items: center;
  justify-content: space-between;
  gap: 6px;
  flex-wrap: wrap;
  padding: 4px 10px;
  margin-top: 8px;
  border-radius: var(--ui-radius);
  background: var(--blue-soft);
  color: var(--blue);
}
.notice-filters,
.notice-controls {
  display: flex;
  flex-wrap: wrap;
  gap: 6px;
  margin-top: 8px;
  align-items: center;
}
.notice-filters select {
  flex: 1;
}
.notice-controls button,
.notice-filters button {
  font-size: 14px;
}
.notice-controls button {
  flex: 1 1 auto;
}
.studio button.item.notice-item {
  display: grid;
  grid-template-columns: auto minmax(0, 1fr) auto;
  align-items: center;
  gap: 8px;
  white-space: normal;
  padding-block: 12px;
  color: var(--muted);
}
.studio button.notice-item.unread {
  color: var(--text);
}
.notice-source {
  font-size: var(--ui-caption);
  color: var(--muted);
}
.unread .notice-source {
  color: var(--blue);
  font-weight: 650;
}
.unread .notice-source::before {
  content: '';
  display: inline-block;
  width: 6px;
  height: 6px;
  background: currentColor;
  border-radius: 50%;
  vertical-align: middle;
  margin-inline-end: 4px;
}
</style>
