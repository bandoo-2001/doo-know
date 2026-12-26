<script setup lang="ts">
import { computed, ref, watch, onMounted, onBeforeUnmount } from 'vue';
import { calendarLinks, projectAgenda, loadAgendaLinks } from './project-agenda';
import type { TreeEntry } from '../../../shared/contracts';
import type { StudioSnapshot } from '../../../shared/studio';
import type { ToDooSnapshot } from '../../../shared/to-doo-contracts';
import { api } from '../api';
import { liveMarkers, livePageSize, miniLinks, savedViewRows, viewPage } from './mini';
const props = defineProps<{ content: string; tree?: TreeEntry[] }>();
const studio = ref<StudioSnapshot>(),
  tasks = ref<ToDooSnapshot>(),
  error = ref(''),
  loading = ref(false),
  group = ref(0),
  pages = ref<Record<string, number>>({});
const markers = computed(() => liveMarkers(props.content));
const visible = computed(() => markers.value.slice(group.value * 8, (group.value + 1) * 8));
const targets = computed(() => {
  const data = studio.value?.data;
  const tables = data?.databases.flatMap((db) => db.tables) || [];
  return visible.value.map((marker) => {
    const matches = marker.kind === '数据库' ? tables.filter((t) => t.id === marker.id) : [];
    return {
      marker,
      table: matches.length === 1 ? matches[0] : undefined,
      project: marker.kind === '项目' ? data?.projects.find((p) => p.id === marker.id) : undefined,
    };
  });
});
const catalogue = computed(() => {
  const files = new Set<string>();
  const links = (tasks.value?.tasks || []).map((t) => ({
    id: 'task:' + t.id,
    title: '任务 · ' + t.title,
  }));
  function visit(tree: TreeEntry[]) {
    for (const entry of tree) {
      if (entry.type === 'folder') visit(entry.children || []);
      else {
        if (entry.type !== 'note') files.add(entry.path);
        if (entry.id)
          links.push({
            id: (entry.type === 'note' ? 'note:' : 'file:') + entry.id,
            title: entry.path,
          });
      }
    }
  }
  visit(props.tree || []);
  return { files, links: miniLinks(studio.value?.data.databases || [], links) };
});
const calendar = computed(() => calendarLinks(tasks.value));
const views = computed(() =>
  targets.value.map(({ marker, table, project }) => ({
    marker,
    table,
    project,
    agenda:
      project && tasks.value ? projectAgenda(project, tasks.value, calendar.value) : undefined,
    saved: table
      ? savedViewRows(table, marker.view, catalogue.value.links, catalogue.value.files)
      : undefined,
  })),
);
const blocks = computed(() =>
  views.value.map((item) => {
    const count = Math.ceil((item.saved?.total || 0) / livePageSize);
    const page = Math.min(pages.value[item.marker.key] || 0, Math.max(0, count - 1));
    return { ...item, page, count, groups: item.saved ? viewPage(item.saved, page) : [] };
  }),
);
let epoch = 0;
function refreshTasks() {
  if (visible.value.some((m) => m.kind === '项目') || tasks.value) void load();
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
  pages.value = {};
  loading.value = !!visible.value.length;
  if (!loading.value) return;
  try {
    const state = await api<StudioSnapshot>('/api/studio');
    if (epoch !== pass) return;
    studio.value = state;
    if (
      targets.value.some(
        ({ project, table }) =>
          project ||
          table?.fields.some(
            (field) =>
              field.kind === '关联' &&
              table.rows.some((r) => r.cells[field.id]?.startsWith('task:')),
          ),
      )
    ) {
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
      <section
        v-for="{ marker, table, saved, project, agenda, groups, page, count } in blocks"
        :key="marker.key"
      >
        <template v-if="table && saved">
          <strong
            >{{ table.name }} · {{ marker.view ? saved.view.name : '整表' }} ·
            {{ saved.view.mode }} · {{ saved.total }} 条</strong
          >
          <p v-if="!saved.total">没有匹配记录</p>
          <div v-for="bucket in groups" :key="bucket.key">
            <h4 v-if="bucket.label">{{ bucket.label }}</h4>
            <table v-if="saved.view.mode === '表格'">
              <thead>
                <tr>
                  <th v-for="f in table.fields" :key="f.id">{{ f.name }}</th>
                </tr>
              </thead>
              <tbody>
                <tr v-for="r in bucket.rows" :key="r.id">
                  <td v-for="f in table.fields" :key="f.id">{{ saved.show(r, f) }}</td>
                </tr>
              </tbody>
            </table>
            <div v-else class="live-cards">
              <article v-for="r in bucket.rows" :key="r.id">
                <p v-for="f in table.fields" :key="f.id">
                  {{ f.name }} · {{ saved.show(r, f) || '—' }}
                </p>
              </article>
            </div>
          </div>
          <nav v-if="count > 1" :aria-label="table.name + ' 分页'">
            <button :disabled="!page" @click="pages[marker.key] = page - 1">上一页</button>
            {{ page + 1 }} / {{ count }}
            <button :disabled="page + 1 >= count" @click="pages[marker.key] = page + 1">
              下一页
            </button>
          </nav>
        </template>
        <template v-else-if="project">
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
        <p v-else role="status">
          {{
            marker.view
              ? '原数据表或视图已不可用，请重新复制已保存视图的标记。'
              : '原数据表或项目已不可用。'
          }}
        </p>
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
.live :is(td, th) {
  padding: 4px 10px;
  border: 1px solid #8884;
}
.live section {
  margin-block: 12px;
}
.live nav {
  display: flex;
  gap: 12px;
  align-items: center;
}
.live-cards {
  display: grid;
  gap: 8px;
  grid-template-columns: repeat(auto-fit, minmax(min(220px, 100%), 1fr));
}
.live-cards article {
  padding: 8px;
  border: 1px solid #8884;
  border-radius: 8px;
  overflow-wrap: anywhere;
}
.live-cards p {
  margin: 4px 0;
}
</style>
