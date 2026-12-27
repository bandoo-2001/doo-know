<script setup lang="ts">
import { computed, onBeforeUnmount, onMounted, ref, watch } from 'vue';
import type { Studio } from '../../../shared/studio';
import type { TreeEntry } from '../../../shared/contracts';
import type { ToDooSnapshot } from '../../../shared/to-doo-contracts';
import { projectPortfolio } from './project-portfolio';

const props = defineProps<{
  projects: Studio['projects'];
  entries: TreeEntry[];
  todo?: ToDooSnapshot;
}>();
const emit = defineEmits<{
  inspect: [id: string, pane: '概览' | '日志' | '行动', day?: string];
  task: [id: string, occurrence: string];
}>();
const clock = ref(Date.now());
let interval: ReturnType<typeof setInterval>;
onMounted(() => {
  interval = setInterval(() => (clock.value = Date.now()), 60000);
});
onBeforeUnmount(() => clearInterval(interval));
const all = computed(() =>
  projectPortfolio(props.projects, props.entries, props.todo, new Date(clock.value)),
);
const filter = ref('日常');
const query = ref('');
const action = ref('全部行动');
const overdueOnly = ref(false);
const idle = ref<number | ''>('');
const recent = ref('');
function reset() {
  filter.value = '日常';
  query.value = recent.value = idle.value = '';
  action.value = '全部行动';
  overdueOnly.value = false;
}
const cards = computed(() => {
  const keyword = query.value.trim().toLocaleLowerCase();
  return all.value
    .filter((row) => {
      if (
        filter.value === '日常'
          ? row.status === '已归档'
          : filter.value !== '所有项目' && row.status !== filter.value
      )
        return false;
      if (
        keyword &&
        ![row.name, row.next?.title, row.progress?.text].some((s) =>
          s?.toLocaleLowerCase().includes(keyword),
        )
      )
        return false;
      if (action.value === '有下一步' && !row.next) return false;
      if (action.value === '缺少下一步' && (row.next || row.missing)) return false;
      if (overdueOnly.value && !row.overdue.length) return false;
      if (
        idle.value !== '' &&
        (row.idleDays === undefined || row.idleDays < Math.max(0, idle.value))
      )
        return false;
      if (recent.value === 'none') return !row.progress;
      return !recent.value || (row.idleDays !== undefined && row.idleDays < Number(recent.value));
    })
    .sort(
      (a, b) =>
        b.overdue.length - a.overdue.length ||
        (idle.value !== ''
          ? (b.idleDays || 0) - (a.idleDays || 0)
          : (b.progress?.at || '').localeCompare(a.progress?.at || '')) ||
        a.name.localeCompare(b.name, 'zh-CN'),
    );
});
const limit = ref(18);
watch([filter, query, action, overdueOnly, idle, recent], () => (limit.value = 18));
</script>
<template>
  <section class="portfolio" aria-label="跨项目总览">
    <div class="portfolio-options ui-panel">
      <input
        type="search"
        v-model="query"
        placeholder="项目、下一步或最近进展"
        aria-label="搜索项目总览"
      />
      <select v-model="filter" aria-label="总览项目状态">
        <option>日常</option>
        <option>进行中</option>
        <option>已完成</option>
        <option>已归档</option>
        <option>所有项目</option>
      </select>
      <select v-model="action" aria-label="下一步筛选">
        <option>全部行动</option>
        <option>有下一步</option>
        <option>缺少下一步</option>
      </select>
      <select v-model="recent" aria-label="最近进展筛选">
        <option value="">全部进展</option>
        <option value="1">今天有进展</option>
        <option value="7">近 7 天有进展</option>
        <option value="30">近 30 天有进展</option>
        <option value="none">暂无进展</option>
      </select>
      <label
        >停滞至少<input
          type="number"
          min="0"
          max="36500"
          step="1"
          placeholder="天数"
          aria-label="最少停滞天数"
          v-model.number="idle"
        />天</label
      >
      <label><input type="checkbox" v-model="overdueOnly" />仅逾期</label>
    </div>
    <div class="ui-section-heading">
      <span role="status">{{ cards.length }} / {{ all.length }} 个项目</span>
      <button class="quiet" @click="reset">重置筛选</button>
    </div>
    <p class="hint">
      进展包括手写日志、关联笔记更新、任务完成与专注记录。按所用时区的自然日计算停滞天数，无记录时单独列为“暂无进展”。
    </p>
    <p role="status" v-if="!todo || todo.page.truncated">
      任务数据尚未完全载入，下一步和逾期统计可能不完整。
    </p>
    <p v-if="!cards.length">当前条件没有匹配项目。</p>
    <div class="portfolio-cards">
      <article class="ui-panel" v-for="row in cards.slice(0, limit)" :key="row.id">
        <div class="portfolio-title">
          <button @click="emit('inspect', row.id, '概览')">{{ row.name }}</button>
          <small>{{ row.status }}</small>
        </div>
        <small>下一步 · {{ row.open }} 项未完成</small>
        <button
          v-if="row.next"
          class="quiet portfolio-next"
          @click="emit('task', row.next.task, row.next.occurrence)"
        >
          {{ row.next.blocked ? '受阻 · ' : '' }}{{ row.next.title }}
          <small v-if="row.next.due || row.next.planned">{{
            row.next.due ? '截止 ' + row.next.due : '计划 ' + row.next.planned
          }}</small>
        </button>
        <button v-else class="quiet portfolio-next" @click="emit('inspect', row.id, '行动')">
          {{ row.missing ? '核对未载入任务' : '查看行动与关联任务' }}
        </button>
        <details v-if="row.overdue.length">
          <summary>逾期 {{ row.overdue.length }} 项</summary>
          <button
            v-for="item in row.overdue"
            class="quiet"
            :key="item.occurrence"
            @click="emit('task', item.task, item.occurrence)"
          >
            {{ item.title }} · {{ item.due }}
          </button>
        </details>
        <div class="portfolio-recent">
          <small>{{
            row.lastDay
              ? row.lastDay + ' · ' + (row.idleDays ? '停滞 ' + row.idleDays + ' 天' : '今天有进展')
              : '暂无进展'
          }}</small>
          <p v-if="row.progress">{{ row.progress.text }}</p>
          <button
            class="quiet"
            :aria-label="'查看日志 ' + row.name"
            @click="emit('inspect', row.id, '日志', row.lastDay)"
          >
            查看日志
          </button>
        </div>
      </article>
    </div>
    <button v-if="cards.length > limit" @click="limit += 18">显示更多项目</button>
  </section>
</template>
<style scoped>
.portfolio {
  container: portfolio / inline-size;
}
.portfolio-options,
.portfolio-cards {
  display: grid;
  gap: var(--ui-gap);
  margin-block: var(--ui-gap);
  grid-template-columns: repeat(auto-fit, minmax(min(100%, 295px), 1fr));
}
.portfolio-options {
  grid-template-columns: repeat(auto-fit, minmax(min(100%, 146px), 1fr));
  align-items: center;
}
.portfolio-options label {
  display: flex;
  gap: 6px;
  align-items: center;
  min-height: var(--ui-control);
  font-size: 14px;
}
.portfolio-options input[type='number'] {
  width: 5.25em;
  padding-inline: 6px;
}
.portfolio-cards article {
  display: flex;
  flex-direction: column;
  gap: 6px;
  min-width: 0;
}
.portfolio article button {
  border: none;
  padding: 4px 0;
  background: none;
  text-align: left;
  white-space: normal;
  overflow-wrap: anywhere;
}
.portfolio-title {
  display: flex;
  gap: 8px;
  align-items: center;
  justify-content: space-between;
}
.portfolio-title button {
  font-size: var(--ui-section);
  font-weight: 650;
}
.portfolio-title small {
  white-space: nowrap;
}
.portfolio article small {
  font-size: var(--ui-caption);
  color: var(--muted);
}
.portfolio .portfolio-next small {
  display: block;
}
.portfolio article details {
  margin: 0 0 6px;
  padding: 6px 10px;
  color: var(--ui-danger-text);
  font-size: 14px;
}
.portfolio article summary {
  padding-block: 3px;
}
.portfolio article details button {
  display: block;
}
.portfolio-recent {
  margin-top: auto;
  border-top: 1px solid var(--border);
  padding-top: 8px;
}
.portfolio-recent > small,
.portfolio-recent > button {
  display: block;
}
@container (min-width: 1000px) {
  .portfolio-options {
    grid-template-columns: minmax(200px, 1.6fr) repeat(3, minmax(130px, 1fr)) auto auto;
  }
}
.portfolio-recent p {
  display: -webkit-box;
  -webkit-box-orient: vertical;
  -webkit-line-clamp: 3;
  overflow: hidden;
  color: var(--text);
  white-space: pre-wrap;
}
@container portfolio (max-width:610px) {
  .portfolio-options {
    grid-template-columns: repeat(2, minmax(0, 1fr));
    gap: 8px;
    padding: 10px;
  }
  .portfolio-options input[type='search'],
  .portfolio-options label:has(input[type='number']) {
    grid-column: 1 / -1;
  }
  .portfolio-options select {
    width: 100%;
    padding-inline: 5px;
  }
  .portfolio-options label:has(input[type='checkbox']) {
    grid-row: 3;
    grid-column: 2;
  }
  .portfolio article summary {
    min-height: 32px;
  }
}
</style>
