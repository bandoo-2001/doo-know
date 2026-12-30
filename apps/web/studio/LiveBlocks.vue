<script setup lang="ts">
import { computed, ref, watch, onMounted, onBeforeUnmount } from 'vue';
import { calendarLinks, projectAgenda, loadAgendaLinks } from './project-agenda';
import type { StudioSnapshot } from '../../../shared/studio';
import type { ToDooSnapshot } from '../../../shared/to-doo-contracts';
import { api } from '../api';

function liveMarkers(content: string) {
  const markers = new Map<string, { key: string; id: string }>();
  let fence = '';
  for (const line of content.split(/\r?\n/)) {
    if (fence) {
      const close = /^ {0,3}(`{3,}|~{3,})[ \t]*$/.exec(line)?.[1];
      if (close?.startsWith(fence)) fence = '';
      continue;
    }
    fence = /^ {0,3}(`{3,}|~{3,})/.exec(line)?.[1] || '';
    if (fence) continue;
    const token = /^ {0,3}\{\{项目:([a-f0-9-]{36})\}\}[ \t]*$/.exec(line);
    if (!token) continue;
    const key = line.trim();
    markers.set(key, { key, id: token[1] });
  }
  return Array.from(markers.values());
}

const props = defineProps<{ content: string }>();
const studio = ref<StudioSnapshot>(),
  tasks = ref<ToDooSnapshot>(),
  error = ref(''),
  loading = ref(false),
  group = ref(0);
const markers = computed(() => liveMarkers(props.content));
const visible = computed(() => markers.value.slice(group.value * 8, (group.value + 1) * 8));
const targets = computed(() =>
  visible.value.map((marker) => ({
    marker,
    project: studio.value?.data.projects.find((project) => project.id === marker.id),
  })),
);
const calendar = computed(() => calendarLinks(tasks.value));
const blocks = computed(() =>
  targets.value.map(({ marker, project }) => ({
    marker,
    project,
    agenda:
      project && tasks.value ? projectAgenda(project, tasks.value, calendar.value) : undefined,
  })),
);
let epoch = 0;
function refreshTasks() {
  if (visible.value.length) void load();
}
onMounted(() => {
  window.addEventListener('dooknow-to-doo-changed', refreshTasks);
  window.addEventListener('focus', refreshTasks);
});
onBeforeUnmount(() => {
  epoch++;
  window.removeEventListener('dooknow-to-doo-changed', refreshTasks);
  window.removeEventListener('focus', refreshTasks);
});
async function load() {
  const pass = ++epoch;
  studio.value = undefined;
  tasks.value = undefined;
  error.value = '';
  loading.value = !!visible.value.length;
  if (!loading.value) return;
  try {
    const state = await api<StudioSnapshot>('/api/studio');
    if (epoch !== pass) return;
    studio.value = state;
    if (targets.value.some(({ project }) => project)) {
      const data = await api<ToDooSnapshot>(
        '/api/to-doo/state?kinds=task,occurrence,timeBlock,calendarEvent&limit=1000',
      );
      if (epoch !== pass) return;
      const restored = await loadAgendaLinks(
        data,
        targets.value.flatMap((item) => (item.project ? [item.project] : [])),
        (url) => api<ToDooSnapshot>(url),
      );
      if (epoch === pass) tasks.value = restored;
    }
  } catch (e) {
    if (pass === epoch) error.value = String(e);
  } finally {
    if (pass === epoch) loading.value = false;
  }
}
watch(
  () => markers.value.map((m) => m.key).join(),
  () => {
    group.value = 0;
  },
);
watch(() => visible.value.map((m) => m.key).join(), load, { immediate: true });
</script>
<template>
  <details v-if="markers.length" class="live">
    <summary>私人动态内容 · {{ markers.length }} 项</summary>
    <p>仅自己可见，分享与导出只包含标记。<button @click="load">刷新数据</button></p>
    <nav v-if="markers.length > 8" aria-label="动态内容分页">
      <button :disabled="!group" @click="group--">上一组</button>
      {{ group + 1 }} / {{ Math.ceil(markers.length / 8) }}
      <button :disabled="(group + 1) * 8 >= markers.length" @click="group++">下一组</button>
    </nav>
    <p v-if="error" role="alert">{{ error }}</p>
    <p v-if="loading">正在载入动态内容…</p>
    <p v-if="tasks?.page?.truncated">任务关联仅包含已载入的任务。</p>
    <template v-if="studio && !loading">
      <section v-for="{ marker, project, agenda } in blocks" :key="marker.key">
        <template v-if="project">
          <strong>{{ project.name }}</strong>
          <template v-if="agenda">
            <p>已完成 {{ agenda.done }} / {{ agenda.rows.length }} 期</p>
            <p v-for="o in agenda.rows" :key="o.id">
              {{ o.done ? '✓' : '○' }} {{ o.title }} · {{ o.date }}
            </p>
            <strong v-if="agenda.appointments.length">项目日程</strong>
            <p v-for="event in agenda.appointments" :key="event.key">
              {{ event.date }} {{ event.time }} · {{ event.title }}
            </p>
            <p v-if="agenda.unavailable.length">{{ agenda.unavailable.length }} 项日程暂不可用。</p>
          </template>
        </template>
        <p v-else role="status">原项目已不可用。</p>
      </section>
    </template>
  </details>
</template>
<style scoped>
.live {
  max-height: 35dvh;
  overflow: auto;
  padding: 8px 16px;
  flex: none;
  background: var(--surface);
  border-bottom: 1px solid #8884;
}
.live summary {
  cursor: pointer;
}
.live section {
  margin-block: 12px;
}
.live nav {
  display: flex;
  gap: 12px;
  align-items: center;
}
</style>
