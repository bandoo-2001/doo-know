<script setup lang="ts">
import { projectPeriod, type ProjectFocus, type AiLaunch } from '../../../shared/ai-contracts';
import { ref, computed, watch } from 'vue';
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
}>();
const emit = defineEmits<{
  ask: [input: AiLaunch];
  save: [];
  open: [id: string];
  task: [id: string];
  calendar: [date: string];
  date: [date: string];
  select: [id: string];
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
watch(current, (id) => emit('select', id));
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
  () => project.value?.id,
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
  <div class="line">
    <button class="accent" @click="add">新建项目</button>
    <select v-if="project" aria-label="项目" :value="project.id" @change="selectProject">
      <option v-for="p in data.projects" :key="p.id" :value="p.id">{{ p.name }}</option>
    </select>
    <button v-if="project" @click="review">导出项目复盘</button>
  </div>
  <template v-if="project">
    <details>
      <summary>嵌入笔记</summary>
      <p>将以下标记单独放在一行</p>
      <code v-text="'{{项目:' + project.id + '}}'"></code>
    </details>
    <details>
      <summary>关联资料和任务</summary>
      <input v-model="search" placeholder="按名称查找" />
      <div class="grid">
        <section>
          <h3>笔记与白板</h3>
          <label v-for="e in notes.filter((e) => e.path.includes(search)).slice(0, 100)" :key="e.id"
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
            v-for="e in files.filter((e) => e.path.includes(search)).slice(0, 100)"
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
            v-for="t in todo?.tasks.filter((t) => t.title.includes(search)).slice(0, 100)"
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
            <button :disabled="!appointmentDay || dayPending" @click="emit('date', appointmentDay)">
              {{ dayPending ? '载入中…' : '查找当日日程' }}
            </button>
          </div>
          <p>已关联任务的时间块会随任务显示，也可单独选择其他日程。</p>
          <label
            v-for="item in schedule
              .filter(
                (e) =>
                  (!appointmentDay || e.date === appointmentDay) &&
                  calendarLabel(e.key).includes(search),
              )
              .slice(0, 100)"
            :key="item.key"
          >
            <input
              type="checkbox"
              v-model="selectedCalendar"
              :value="item.key"
              :disabled="!selectedCalendar.includes(item.key) && selectedCalendar.length >= 1000"
              @change="emit('save')"
            />{{ calendarLabel(item.key) }}
          </label>
        </section>
      </div>
    </details>
    <div class="grid">
      <section class="tile">
        <h3>资料</h3>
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
            project.notes.length > projectNotes.length || project.files.length > projectFiles.length
          "
          role="status"
        >
          部分项目资料已移动或暂不可访问，请核对关联。
        </p>
      </section>
      <section class="tile">
        <h3>进度 · {{ done.length }} / {{ periods.length }} 期</h3>
        <button class="item" v-for="t in tasks" :key="t.id" @click="emit('task', t.id)">
          {{ t.title }} ·
          {{
            agenda.rows
              .filter((r) => r.task === t.id)
              .map((r) => r.date)
              .join('、') || '暂无执行记录'
          }}
        </button>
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
      <p v-for="(l, i) in logs" :key="i">{{ day(l.at) }} · {{ l.text }}</p>
    </section>
  </template>
</template>
