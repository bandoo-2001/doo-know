<script setup lang="ts">
import { computed, ref, onMounted, onBeforeUnmount, watch } from 'vue';
import Icon from '../components/Icon.vue';
import { api } from '../api';
import { startVisiblePoll } from '../visible-poll';
import { syncMessage } from './sync';
import type { AiThread } from '../../../shared/ai-contracts';
import type { WriteConflictList } from '../../../shared/knowledge-contracts';
import type { ToDooReminderCard, ToDooReminderFeed } from '../../../shared/to-doo-reminders';
import type { FlowItem } from '../../../shared/light-apps';
const props = defineProps<{ scope: string }>();
const emit = defineEmits<{
  thread: [id: string];
  action: [key: string, id?: string];
  reminder: [card: ToDooReminderCard];
}>();
const sources = { conflict: '冲突', task: '提醒', flow: '流程', ai: '助手' };
type Source = keyof typeof sources;
type Notice = {
  key: string;
  source: Source;
  title: string;
  route: string;
  target?: string;
  card?: ToDooReminderCard;
};
const alerts = ref<Notice[]>([]),
  seen = ref<string[]>([]),
  error = ref('');
const source = ref<Source | ''>('');
const unreadOnly = ref(false);
const expanded = ref(false);
const ready = ref(false);
const readKeys = computed(() => new Set(seen.value));
const matching = computed(() =>
  alerts.value.filter((a) => !source.value || a.source === source.value),
);
const unread = computed(() => matching.value.filter((a) => !readKeys.value.has(a.key)));
const filtered = computed(() => (unreadOnly.value ? unread.value : matching.value));
const preview = computed(() => (expanded.value ? filtered.value : filtered.value.slice(0, 4)));
watch([source, unreadOnly], () => (expanded.value = false));
const key = 'dooknow.notice.read:' + props.scope;
let stop: (() => void) | undefined;
onMounted(() => {
  try {
    const values = JSON.parse(localStorage.getItem(key) || '[]');
    if (Array.isArray(values)) seen.value = values.slice(-300);
  } catch {}
  stop = startVisiblePoll(refresh, 60000);
});
onBeforeUnmount(() => stop?.());
async function refresh() {
  const [threads, conflicts, feed, apps] = await Promise.allSettled([
    api<AiThread[]>('/api/ai/conversations?offset=0'),
    api<WriteConflictList>('/api/maintenance/conflicts'),
    api<ToDooReminderFeed>('/api/to-doo/reminders/pending'),
    api<{ events: FlowItem[] }>('/api/studio/apps?summary=1'),
  ]);
  const list: Notice[] = [];
  if (conflicts.status === 'fulfilled') {
    const c = conflicts.value;
    for (const conflict of [...c.items, ...c.syncConflicts, ...(c.organizationConflicts || [])])
      list.push({
        source: 'conflict',
        key:
          'conflict:' +
          ('operationId' in conflict
            ? conflict.operationId
            : 'id' in conflict
              ? conflict.id
              : 'unknown'),
        title:
          'relativePath' in conflict
            ? '核对写入 · ' + conflict.relativePath
            : '有待核对的写入或同步冲突',
        target: 'operationId' in conflict ? conflict.operationId : conflict.id,
        route: 'status',
      });
  }
  if (feed.status === 'fulfilled')
    for (const card of feed.value.reminders.slice(0, 10)) {
      list.push({
        source: 'task',
        key: 'task:' + card.event.id + ':' + card.event.deliveryGeneration,
        title: '到期 · ' + card.event.title,
        route: 'notifications',
        card,
      });
    }
  if (apps.status === 'fulfilled')
    for (const flow of apps.value.events.filter((f) => f.steps.length > f.done.length).slice(0, 5))
      list.push({
        source: 'flow',
        key: 'flow:' + flow.id + ':' + flow.done.length,
        title: flow.title + ' · 待处理' + flow.steps[flow.done.length],
        route: 'flow',
        target: flow.id,
      });
  if (threads.status === 'fulfilled')
    for (const thread of threads.value.slice(0, 4))
      list.push({
        source: 'ai',
        key: 'ai:' + thread.id + ':' + thread.updated,
        title: thread.title || '未命名会话',
        route: 'ai:' + thread.id,
      });
  alerts.value = list;
  ready.value = true;
  error.value = [threads, conflicts, feed, apps].some((s) => s.status === 'rejected')
    ? '部分消息暂不可用'
    : '';
}
function mark(keys: string[]) {
  seen.value = [...new Set([...seen.value, ...keys])].slice(-300);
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
  <p v-if="syncMessage">{{ syncMessage }}</p>
  <p v-if="error" role="status">{{ error }}</p>
  <div v-if="alerts.length || source || unreadOnly" class="notice-filters">
    <select v-model="source" aria-label="通知来源">
      <option value="">全部来源</option>
      <option v-for="(label, value) in sources" :key="value" :value="value">{{ label }}</option>
    </select>
    <button :aria-pressed="unreadOnly" @click="unreadOnly = !unreadOnly">
      仅未读 · {{ unread.length }}
    </button>
  </div>
  <p v-if="!ready" role="status">等待获取通知…</p>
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
  <p v-else-if="!alerts.length && !error">暂无提醒</p>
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
      >{{ sources[item.source] }}</span
    >
    <span>{{ item.title }}</span>
    <Icon name="forward" :size="14" />
  </button>
  <div v-if="filtered.length > 4 || unread.length" class="notice-controls">
    <button
      v-if="filtered.length > 4"
      class="quiet"
      :aria-expanded="expanded"
      @click="expanded = !expanded"
    >
      {{ expanded ? '收起' : '查看全部 ' + filtered.length + ' 项' }}
    </button>
    <button v-if="unread.length" class="quiet" @click="mark(unread.map((i) => i.key))">
      {{ source ? '本机标记该来源已读' : '本机标为已读' }}
    </button>
  </div>
  <div class="notice-controls">
    <button @click="emit('action', 'notifications')">全部任务提醒</button>
    <button @click="emit('action', 'status')">后台状态</button>
  </div>
</template>
<style scoped>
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
.studio .today-grid .item.notice-item {
  display: grid;
  grid-template-columns: auto minmax(0, 1fr) auto;
  align-items: center;
  gap: 8px;
  color: var(--muted);
}
.studio .today-grid .notice-item.unread {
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
