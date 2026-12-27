<script setup lang="ts">
import { projectPeriod, type ProjectFocus, type AiLaunch } from '../../../shared/ai-contracts';
import { ref, computed, watch, onMounted } from 'vue';
import type { Studio } from '../../../shared/studio';
import type { TreeEntry } from '../../../shared/contracts';
import type { ToDooSnapshot } from '../../../shared/to-doo-contracts';
import { uuid, download } from './mini';
import { calendarLinks, projectAgenda } from './project-agenda';
const props = defineProps<{
  data: Studio;
  entries: TreeEntry[];
  todo?: ToDooSnapshot;
  selected?: string;
  dayPending?: boolean;
  today?: string;
}>();
const emit = defineEmits<{
  ask: [input: AiLaunch];
  save: [];
  open: [id: string];
  task: [id: string];
  list: [id: string];
  calendar: [date: string];
  date: [date: string];
  select: [id: string, replace?: boolean];
  file: [id: string];
}>();
const templates = [
  {
    label: '项目问答',
    job: 'ask',
    period: 'all',
    text: '请汇总当前进展、风险和下一步行动，逐条注明来源。',
  },
  {
    label: '工作日报',
    job: 'ask',
    period: 'day',
    text: '按指定自然日生成日报，区分完成事项、阻塞、下一步。每项列出资料编号。',
  },
  {
    label: '工作周报',
    job: 'ask',
    period: 'week',
    text: '按指定自然周生成周报，整理本周完成事项、进度和下周安排。每项列出资料编号。',
  },
  {
    label: '工作月报',
    job: 'ask',
    period: 'month',
    text: '按指定自然月生成月报，列出本月成果、未完成事项和下月计划。每项列出资料编号。',
  },
  {
    label: '知识审查',
    job: 'review',
    period: 'all',
    text: '找出重复、矛盾和过期的内容，给出带出处的合并与更新建议。',
  },
  {
    label: '整理标题与标签',
    job: 'organize',
    period: 'all',
    text: '逐篇提供可核对的标题、标签、归档目录及相关资料建议。',
  },
  {
    label: '会议纪要与决策',
    job: 'tasks',
    period: 'all',
    text: '依据所选会议记录整理要点、决策、明确待办及截止日期。',
  },
] as const;
const templateIndex = ref(0),
  template = computed(() => templates[templateIndex.value]);
const question = ref<string>(templates[0].text),
  chosen = ref<string[]>([]),
  includeTasks = ref(true),
  includeJournal = ref(false),
  sourceFilter = ref('');
const zone = computed(
  () => props.todo?.settings.timeZone || Intl.DateTimeFormat().resolvedOptions().timeZone || 'UTC',
);
const formatter = computed(() => new Intl.DateTimeFormat('sv-SE', { timeZone: zone.value }));
const day = (at: string) => {
  const value = new Date(at);
  return Number.isFinite(value.valueOf()) ? formatter.value.format(value) : '';
};
const date = ref(formatter.value.format(new Date()));
const focus = computed<ProjectFocus>(() => ({
  id: project.value.id,
  date: date.value,
  period: template.value.period,
  journal: includeJournal.value,
  timeZone: zone.value,
}));
const range = computed(() => projectPeriod(focus.value));
const inRange = (at: string) => !range.value || (at >= range.value.first && at <= range.value.last);
const current = ref(props.selected || ''),
  text = ref(''),
  search = ref('');
const project = computed(
  () => props.data.projects.find((p) => p.id === current.value) || props.data.projects[0],
);
const unavailable = computed(() => !!current.value && current.value !== project.value?.id);
const appointmentDay = ref('');
const requestLeave = () => !text.value.trim() || confirm('放弃尚未添加到项目的日志？');
defineExpose({ hasUnsavedChanges: () => !!text.value.trim(), requestLeave });
function selectProject(e: Event) {
  const input = e.target as HTMLSelectElement;
  if (requestLeave()) current.value = input.value;
  else input.value = project.value.id;
}
const schedule = computed(() => calendarLinks(props.todo));
const agenda = computed(() => projectAgenda(project.value, props.todo, schedule.value));
const selectedCalendar = computed({
  get: () => project.value?.calendar || [],
  set: (value: string[]) => {
    if (project.value) project.value.calendar = value;
  },
});
const calendarByKey = computed(() => new Map(schedule.value.map((e) => [e.key, e])));
function calendarLabel(key: string) {
  const item = calendarByKey.value.get(key);
  return item ? item.date + ' ' + item.time + ' · ' + item.title : '日程暂不可用';
}
function unassign(key: string) {
  selectedCalendar.value = selectedCalendar.value.filter((v) => v !== key);
  emit('save');
}
onMounted(() => {
  if (!props.selected && project.value) emit('select', project.value.id, true);
});
watch(
  () => props.selected,
  (id) => {
    current.value = id || '';
  },
);
watch(current, (id) => {
  if (id && id !== props.selected) emit('select', id);
});
const notes = computed(() => props.entries.filter((e) => e.type === 'note' && e.id));
const files = computed(() => props.entries.filter((e) => e.type === 'office' || e.type === 'file'));
const projectNotes = computed(() =>
  notes.value.filter((n) => project.value?.notes.includes(n.id!)),
);
const projectFiles = computed(() =>
  files.value.filter((f) => project.value?.files.includes(f.path)),
);
const candidates = computed(() =>
  [
    ...projectNotes.value.filter((n) => !n.documentType || n.documentType === 'markdown'),
    ...projectFiles.value.filter(
      (f) => template.value.job !== 'organize' && f.type === 'office' && f.id?.startsWith('file-'),
    ),
  ].sort((a, b) => (b.updatedAt || '').localeCompare(a.updatedAt || '')),
);
const canAsk = computed(
  () =>
    !!question.value.trim() &&
    !!date.value &&
    chosen.value.length <= 8 &&
    (chosen.value.length ||
      (((includeTasks.value && project.value.tasks.length) ||
        (includeJournal.value && project.value.journal.length)) &&
        template.value.job === 'ask')),
);
watch(
  () => (unavailable.value ? undefined : project.value?.id),
  () => {
    text.value = '';
    search.value = '';
    sourceFilter.value = '';
    includeJournal.value = false;
    includeTasks.value = true;
    templateIndex.value = 0;
    question.value = templates[0].text;
    chosen.value = candidates.value.slice(0, 8).map((e) => e.id!);
  },
  { immediate: true },
);
watch(templateIndex, () => {
  question.value = template.value.text;
  includeTasks.value = template.value.job === 'ask';
  includeJournal.value = false;
});
watch(candidates, (next, old) => {
  const ids = new Set(next.map((n) => n.id!));
  chosen.value = chosen.value.filter((id) => ids.has(id));
  const previous = new Set(old.map((n) => n.id));
  for (const e of next)
    if (!previous.has(e.id) && chosen.value.length < 8 && !chosen.value.includes(e.id!))
      chosen.value.push(e.id!);
});
function launch() {
  if (!canAsk.value) return;
  emit('ask', {
    job: template.value.job,
    question: question.value.trim(),
    project: { ...focus.value },
    noteIds: chosen.value.slice(),
    includeTasks: includeTasks.value,
    meeting: template.value.job === 'tasks',
  });
}
function openFile(file: TreeEntry) {
  if (file.type === 'office' && file.id) {
    emit('file', file.id);
    return;
  }
  const a = document.createElement('a');
  a.download = file.name;
  a.href = '/api/library-files/download?' + new URLSearchParams({ path: file.path });
  a.click();
}
const tasks = computed(
  () => props.todo?.tasks.filter((t) => project.value.tasks.includes(t.id)) || [],
);
const taskLists = computed(() => {
  const ids = new Set(
    tasks.value.filter((t) => !t.deletedAt && !t.archivedAt).map((t) => t.listId),
  );
  return (
    props.todo?.lists.filter((list) => ids.has(list.id) && !list.deletedAt && !list.archivedAt) ||
    []
  );
});
const periods = computed(
  () =>
    props.todo?.occurrences.filter(
      (o) =>
        !o.deletedAt &&
        !['cancelled', 'skipped'].includes(o.status) &&
        project.value.tasks.includes(o.taskId),
    ) || [],
);
const done = computed(() => periods.value.filter((o) => o.status === 'done'));
const showSelected = ref(false);
const progress = computed(() =>
  periods.value.length ? Math.round((100 * done.value.length) / periods.value.length) : 0,
);
const upcoming = computed(() =>
  agenda.value.appointments.filter((e) => e.date >= (props.today ?? day(new Date().toISOString()))),
);
const nextAction = computed(() => {
  const open = agenda.value.rows.filter((row) => !row.done);
  const scheduled = upcoming.value.find(
    (entry) => entry.occurrence && open.some((row) => row.id === entry.occurrence),
  );
  return (
    open.find((row) => row.id === scheduled?.occurrence) ||
    open
      .filter((row) => row.date !== '无计划日期')
      .sort((a, b) => a.date.localeCompare(b.date))[0] ||
    open[0]
  );
});
function matches(title: string, selected: boolean) {
  return (
    (!showSelected.value || selected) &&
    title.toLocaleLowerCase().includes(search.value.trim().toLocaleLowerCase())
  );
}
const logs = computed(() => {
  const lines = project.value.journal.slice();
  for (const note of notes.value)
    if (project.value.notes.includes(note.id!) && note.updatedAt)
      lines.push({ at: note.updatedAt, text: '更新 · ' + note.name });
  for (const o of done.value)
    if (o.completedAt)
      lines.push({
        at: o.completedAt,
        text: '完成 · ' + tasks.value.find((t) => t.id === o.taskId)?.title + ' ' + o.resultSummary,
      });
  for (const f of props.todo?.focusSessions || [])
    if (f.status === 'finished' && periods.value.some((o) => o.id === f.occurrenceId))
      lines.push({ at: f.updatedAt, text: '专注 · ' + (f.taskTitle || f.topicName || '') });
  return lines.sort((a, b) => b.at.localeCompare(a.at));
});
function add() {
  if (!requestLeave()) return;
  const name = prompt('项目名称')?.trim();
  if (!name) return;
  if (name.length > 120 || props.data.projects.length >= 100) {
    alert('项目名称最多 120 字，每个工作台最多 100 个项目');
    return;
  }
  const p = { id: uuid(), name, notes: [], tasks: [], files: [], journal: [] };
  props.data.projects.unshift(p);
  current.value = p.id;
  emit('save');
}
function log() {
  if (!text.value.trim()) return;
  if (project.value.journal.length >= 500) {
    alert('本项目日志已达 500 条上限');
    return;
  }
  project.value.journal.unshift({ at: new Date().toISOString(), text: text.value.trim() });
  text.value = '';
  emit('save');
}
const rangeLogs = computed(() => logs.value.filter((l) => inRange(day(l.at))));
const dateTitle = computed(() =>
  range.value ? range.value.first + ' 至 ' + range.value.last : '全部日期',
);
function exportPeriod() {
  const p = project.value;
  const lines = [
    '# ' + p.name + ' · ' + template.value.label,
    dateTitle.value + ' · ' + zone.value,
    '',
    '## 本期记录',
    ...rangeLogs.value.map((log) => '- ' + day(log.at) + ' · ' + log.text),
    '',
    '## 本期计划与待办',
  ];
  for (const o of periods.value) {
    if (o.completedAt || ![o.due?.date, o.scheduledDate].some((d) => d && inRange(d))) continue;
    lines.push(
      '- [ ] ' +
        (o.titleOverride || tasks.value.find((t) => t.id === o.taskId)?.title || o.taskId) +
        ' · ' +
        [o.scheduledDate, o.due?.date].filter(Boolean).join(' / '),
    );
  }
  lines.push(
    '',
    '## 本期日程',
    ...agenda.value.appointments
      .filter((e) => inRange(e.date))
      .map((e) => '- ' + calendarLabel(e.key)),
    '',
    '## 参考资料',
    ...candidates.value.filter((e) => chosen.value.includes(e.id!)).map((e) => '- ' + e.path),
  );
  if (props.todo?.page.truncated) lines.push('', '任务、专注仅统计当前已载入的记录。');
  download(
    new Blob([lines.join('\n')], { type: 'text/markdown' }),
    p.name + '-' + date.value + '-' + template.value.label + '.md',
  );
}
function review() {
  const p = project.value;
  const lines = [
    '# ' + p.name + ' · 项目复盘',
    '',
    '## 任务进度',
    done.value.length + ' / ' + periods.value.length + ' 期已完成',
    ...periods.value.map(
      (o) =>
        '- [' +
        (o.status === 'done' ? 'x' : ' ') +
        '] ' +
        (tasks.value.find((t) => t.id === o.taskId)?.title || o.taskId) +
        ' ' +
        o.blockedReason,
    ),
    '',
    '## 项目日程',
    ...agenda.value.appointments.map((e) => '- ' + calendarLabel(e.key)),
    '',
    '## 资料',
    ...notes.value.filter((n) => p.notes.includes(n.id!)).map((n) => '- ' + n.path),
    ...p.files.map((s) => '- ' + s),
    '',
    '## 工作记录',
    ...logs.value.map((l) => '- ' + l.at.slice(0, 10) + ' ' + l.text),
  ];
  download(new Blob([lines.join('\n')], { type: 'text/markdown' }), p.name + '-复盘.md');
}
</script>
<template>
  <div class="project-view">
    <div class="line project-picker">
      <button class="accent" @click="add">新建项目</button>
      <select
        v-if="project"
        aria-label="项目"
        :value="unavailable ? '' : project.id"
        @change="selectProject"
      >
        <option v-if="unavailable" value="" disabled>重新选择项目</option>
        <option v-for="p in data.projects" :key="p.id" :value="p.id">{{ p.name }}</option>
      </select>
      <button v-if="project && !unavailable" @click="review">导出项目复盘</button>
    </div>
    <div v-if="unavailable" class="ui-panel" role="status">
      <h3>项目已不存在或无权访问</h3>
      <p>请核对当前资料库，或重新选择项目。</p>
    </div>
    <div v-else-if="!project" class="ui-panel">
      <h3>创建第一个项目</h3>
      <p>把笔记、任务和日程关联到同一项目，在这里跟进进度和记录工作日志。</p>
    </div>
    <template v-else>
      <section class="project-summary ui-panel" aria-label="项目概览">
        <div>
          <h3>{{ project.name }}</h3>
          <div class="ui-section-heading">
            <span>已完成 {{ done.length }} / {{ periods.length }} 期</span>
            <strong v-if="periods.length">{{ progress }}%</strong>
          </div>
          <progress
            v-if="periods.length"
            :value="done.length"
            :max="periods.length"
            aria-label="项目进度"
          />
        </div>
        <div>
          <span class="hint">下一步</span>
          <button v-if="nextAction" class="project-link" @click="emit('task', nextAction.task)">
            {{ nextAction.title }}
          </button>
          <p v-else>{{ periods.length ? '已载入的执行期均已完成' : '关联任务后查看下一步' }}</p>
        </div>
        <div>
          <span class="hint">今天及后续日程</span>
          <button
            v-if="upcoming.length"
            class="project-link"
            @click="emit('calendar', upcoming[0].date)"
          >
            {{ calendarLabel(upcoming[0].key) }}
          </button>
          <p v-else>暂无后续安排</p>
        </div>
      </section>
      <div class="project-tools">
        <details>
          <summary>嵌入笔记</summary>
          <p>将以下标记单独放在一行</p>
          <code v-text="'{{项目:' + project.id + '}}'"></code>
        </details>
        <details class="project-links">
          <summary>关联资料和任务</summary>
          <div class="line">
            <input
              type="search"
              v-model="search"
              aria-label="查找项目关联"
              placeholder="按名称查找"
            />
            <label><input v-model="showSelected" type="checkbox" /> 仅看已选</label>
          </div>
          <div class="grid">
            <section>
              <h3>笔记与白板</h3>
              <label
                v-for="e in notes
                  .filter((e) => matches(e.path, project.notes.includes(e.id!)))
                  .slice(0, showSelected ? undefined : 100)"
                :key="e.id"
                ><input
                  type="checkbox"
                  v-model="project.notes"
                  :value="e.id"
                  @change="emit('save')"
                />{{ e.path }}</label
              >
            </section>
            <section>
              <h3>文件</h3>
              <label
                v-for="e in files
                  .filter((e) => matches(e.path, project.files.includes(e.path)))
                  .slice(0, showSelected ? undefined : 100)"
                :key="e.path"
                ><input
                  type="checkbox"
                  v-model="project.files"
                  :value="e.path"
                  @change="emit('save')"
                />{{ e.path }}</label
              >
            </section>
            <section>
              <h3>任务</h3>
              <label
                v-for="t in todo?.tasks
                  .filter((t) => matches(t.title, project.tasks.includes(t.id)))
                  .slice(0, showSelected ? undefined : 100)"
                :key="t.id"
                ><input
                  type="checkbox"
                  v-model="project.tasks"
                  :value="t.id"
                  @change="emit('save')"
                />{{ t.title }}</label
              >
            </section>
            <section>
              <h3>日程与时间块</h3>
              <p v-if="todo?.page">
                默认载入 {{ todo.page.from }} 至 {{ todo.page.to }} 的日程。可指定日期补充查找。
              </p>
              <div class="line">
                <input type="date" v-model="appointmentDay" aria-label="查找日程日期" />
                <button
                  :disabled="!appointmentDay || dayPending"
                  @click="emit('date', appointmentDay)"
                >
                  {{ dayPending ? '载入中…' : '查找当日日程' }}
                </button>
              </div>
              <p>已关联任务的时间块会随任务显示，也可单独选择其他日程。</p>
              <label
                v-for="item in schedule
                  .filter(
                    (e) =>
                      (!appointmentDay || e.date === appointmentDay) &&
                      matches(calendarLabel(e.key), selectedCalendar.includes(e.key)),
                  )
                  .slice(0, showSelected ? undefined : 100)"
                :key="item.key"
              >
                <input
                  type="checkbox"
                  v-model="selectedCalendar"
                  :value="item.key"
                  :disabled="
                    !selectedCalendar.includes(item.key) && selectedCalendar.length >= 1000
                  "
                  @change="emit('save')"
                />{{ calendarLabel(item.key) }}
              </label>
            </section>
          </div>
        </details>
      </div>
      <div class="grid project-lanes">
        <section class="tile">
          <h3>资料</h3>
          <p v-if="!project.notes.length && !project.files.length">尚未关联笔记或文件</p>
          <button
            class="item"
            v-for="n in notes.filter((n) => project.notes.includes(n.id!))"
            :key="n.id"
            @click="emit('open', n.id!)"
          >
            {{ n.path }}
          </button>
          <button class="item" v-for="f in projectFiles" :key="f.path" @click="openFile(f)">
            {{ f.path }}
          </button>
          <p
            v-if="
              project.notes.length > projectNotes.length ||
              project.files.length > projectFiles.length
            "
            role="status"
          >
            部分项目资料已移动或暂不可访问，请核对关联。
          </p>
        </section>
        <section class="tile">
          <h3>任务</h3>
          <p v-if="!tasks.length">暂无关联任务</p>
          <div
            v-if="taskLists.length"
            class="line project-task-lists"
            role="group"
            aria-label="关联任务所属的 To Doo 清单"
          >
            <button v-for="list in taskLists" :key="list.id" @click="emit('list', list.id)">
              打开清单 · {{ list.name }}
            </button>
          </div>
          <button class="item" v-for="t in tasks" :key="t.id" @click="emit('task', t.id)">
            {{ t.title }}
            <small>{{
              agenda.rows
                .filter((r) => r.task === t.id)
                .map((r) => r.date)
                .join('、') || '暂无执行记录'
            }}</small>
          </button>
        </section>
        <section class="tile">
          <h3>项目日程</h3>
          <button
            class="item"
            v-for="item in agenda.appointments"
            :key="item.key"
            @click="emit('calendar', item.date)"
          >
            {{ calendarLabel(item.key) }}
          </button>
          <p v-if="!agenda.appointments.length">未载入关联日程</p>
          <p v-for="id in agenda.unavailable" :key="id">
            日程暂不可用 · {{ id }} <button @click="unassign(id)">解除关联</button>
          </p>
        </section>
      </div>
      <div class="project-bottom">
        <section class="tile">
          <h3>项目知识助手</h3>
          <p>仅检索本项目勾选的资料，发送前会核对来源。切换项目时不沿用上一个项目的问答。</p>
          <div class="line">
            <select aria-label="分析模板" v-model="templateIndex">
              <option v-for="(item, i) in templates" :key="item.label" :value="i">
                {{ item.label }}
              </option>
            </select>
            <template v-if="template.period !== 'all'">
              <input type="date" v-model="date" aria-label="汇报日期" />
              <span>{{ dateTitle }} · {{ zone }}</span>
              <button :disabled="!range" @click="exportPeriod">下载本期工作记录</button>
            </template>
          </div>
          <details>
            <summary>参考资料 · 已选 {{ chosen.length }} / {{ candidates.length }}</summary>
            <p>最多 8 份普通笔记、PDF、Word、Excel 或演示文稿。整理标题与标签仅支持普通笔记。</p>
            <input v-model="sourceFilter" type="search" placeholder="筛选已关联资料" />
            <button @click="chosen = []">取消全选</button>
            <label
              v-for="e in candidates.filter((n) => n.path.includes(sourceFilter)).slice(0, 100)"
              :key="e.id"
            >
              <input
                type="checkbox"
                v-model="chosen"
                :value="e.id"
                :disabled="chosen.length >= 8 && !chosen.includes(e.id!)"
              />{{ e.path }}
            </label>
          </details>
          <div v-if="template.job === 'ask'" class="line">
            <label><input type="checkbox" v-model="includeTasks" />项目任务与时间块</label>
            <label><input type="checkbox" v-model="includeJournal" />手写工作日志</label>
          </div>
          <textarea
            v-model="question"
            aria-label="项目问题"
            rows="3"
            style="width: 100%"
            maxlength="4000"
          />
          <div class="line">
            <button class="accent" :disabled="!canAsk" @click="launch">预览项目问答</button>
            <span v-if="!canAsk">请关联并选择可用资料，或勾选有记录的项目任务和日志。</span>
          </div>
        </section>
        <section class="tile">
          <h3>工作日志</h3>
          <form class="line" @submit.prevent="log">
            <input
              v-model="text"
              maxlength="16384"
              placeholder="记录进展、问题或经验"
              required
            /><button>添加日志</button>
          </form>
          <p v-for="(l, i) in logs" :key="i">
            <time>{{ day(l.at) }}</time> {{ l.text }}
          </p>
          <p v-if="!logs.length">暂无工作记录</p>
        </section>
      </div>
    </template>
  </div>
</template>
<style scoped>
.project-view .project-picker {
  margin-top: 0;
}
.project-picker select {
  flex: 1;
  max-width: 400px;
}
.project-summary,
.project-tools,
.project-bottom {
  display: grid;
  gap: var(--ui-gap);
  align-items: start;
}
.project-view .project-summary {
  grid-template-columns: repeat(3, minmax(0, 1fr));
  padding: clamp(16px, 2vw, 24px);
  background: linear-gradient(110deg, var(--blue-soft), var(--panel));
  border-color: color-mix(in srgb, var(--blue) 18%, var(--border));
}
.project-summary h3 {
  margin-bottom: 5px;
}
.project-summary progress {
  width: 100%;
  height: 10px;
  accent-color: var(--blue);
}
.project-summary .project-link {
  display: block;
  text-align: left;
  border: 0;
  background: none;
  padding: 4px 0;
  color: var(--blue);
  overflow-wrap: anywhere;
}
.project-summary .project-link:hover {
  text-decoration: underline;
}
.project-summary .hint {
  font-size: 13px;
}
.project-tools {
  grid-template-columns: repeat(2, minmax(0, 1fr));
  margin-top: var(--ui-gap);
}
.project-tools > details {
  margin: 0;
  padding: 10px var(--ui-pad);
}
.project-tools > details[open] {
  grid-column: 1/-1;
}
.project-links .grid {
  grid-template-columns: repeat(2, minmax(0, 1fr));
}
.project-links .grid section {
  max-height: 260px;
  overflow: auto;
}
.project-links .grid label {
  padding-block: 5px;
  cursor: pointer;
  overflow-wrap: anywhere;
}
.project-links label:has(:checked) {
  color: var(--blue);
}
.project-lanes {
  align-items: start;
}
.project-lanes .tile {
  max-height: 320px;
  overflow: auto;
}
.project-task-lists button {
  color: var(--blue);
  text-align: start;
  overflow-wrap: anywhere;
  white-space: normal;
}
.project-lanes .item {
  white-space: normal;
  overflow-wrap: anywhere;
  padding-inline: 0;
}
.project-lanes small {
  display: block;
  color: var(--muted);
  font-size: var(--ui-caption);
}
.project-bottom {
  grid-template-columns: 1.1fr 1fr;
}
.project-bottom .tile {
  margin: 0;
  max-height: 610px;
  overflow: auto;
}
.project-bottom input:not([type='checkbox']) {
  flex: 1;
}
.project-bottom time {
  font-size: var(--ui-caption);
  color: var(--blue);
  margin-right: 6px;
}
@media (max-width: 970px) {
  .project-view .project-summary {
    grid-template-columns: repeat(2, minmax(0, 1fr));
  }
  .project-summary > div:first-child {
    grid-column: 1/-1;
  }
  .project-bottom {
    grid-template-columns: minmax(0, 1fr);
  }
}
@media (max-width: 640px) {
  .project-tools,
  .project-links .grid,
  .project-view .project-summary {
    grid-template-columns: minmax(0, 1fr);
  }
  .project-picker select {
    flex-basis: 100%;
    order: -1;
    max-width: 100%;
  }
  .project-summary .project-link {
    min-height: 30px;
  }
  .project-bottom .tile {
    max-height: none;
  }
}
</style>
