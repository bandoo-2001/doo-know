<script setup lang="ts">
import { ref, onMounted, onBeforeUnmount } from 'vue';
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
const alerts = ref<
    { key: string; title: string; route: string; target?: string; card?: ToDooReminderCard }[]
  >([]),
  seen = ref<string[]>([]),
  error = ref('');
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
  const list = [];
  if (conflicts.status === 'fulfilled') {
    const c = conflicts.value;
    for (const conflict of [...c.items, ...c.syncConflicts, ...(c.organizationConflicts || [])])
      list.push({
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
        key: 'task:' + card.event.id + ':' + card.event.deliveryGeneration,
        title: '到期 · ' + card.event.title,
        route: 'notifications',
        card,
      });
    }
  if (apps.status === 'fulfilled')
    for (const flow of apps.value.events.filter((f) => f.steps.length > f.done.length).slice(0, 5))
      list.push({
        key: 'flow:' + flow.id + ':' + flow.done.length,
        title: flow.title + ' · 待处理' + flow.steps[flow.done.length],
        route: 'flow',
        target: flow.id,
      });
  if (threads.status === 'fulfilled')
    for (const thread of threads.value.slice(0, 4))
      list.push({
        key: 'ai:' + thread.id + ':' + thread.updated,
        title: 'AI · ' + thread.title,
        route: 'ai:' + thread.id,
      });
  alerts.value = list;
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
  <p v-if="error">{{ error }}</p>
  <p v-if="!alerts.length">暂无提醒</p>
  <button class="item" v-for="item in alerts" :key="item.key" @click="open(item)">
    {{ seen.includes(item.key) ? '' : '● ' }}{{ item.title }}
  </button>
  <div class="line">
    <button
      v-if="alerts.some((i) => !seen.includes(i.key))"
      @click="mark(alerts.map((i) => i.key))"
    >
      本机标为已读</button
    ><button @click="emit('action', 'notifications')">全部任务提醒</button>
    <button @click="emit('action', 'status')">后台状态</button>
  </div>
</template>
