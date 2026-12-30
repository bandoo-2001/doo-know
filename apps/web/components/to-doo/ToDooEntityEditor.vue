<script setup lang="ts">
import type { ToDooEntityMap } from '../../../../shared/to-doo-contracts';
import {
  Button as AButton,
  Checkbox as ACheckbox,
  Input as AInput,
  InputNumber as AInputNumber,
  Modal as AModal,
  Segmented as ASegmented,
  Textarea as ATextarea,
} from 'ant-design-vue';
import ToDooSelect from './ToDooSelect.vue';
import ToDooListTreeSelect from './ToDooListTreeSelect.vue';
import ToDooIcon from './ToDooIcon.vue';
import ToDooDateField from './ToDooDateField.vue';
import { computed, nextTick, onBeforeUnmount, reactive, ref } from 'vue';
import lunar from 'lunar-javascript';
import type { TreeEntry } from '../../../../shared/contracts';
import type { ToDooAnniversaryImage, ToDooEntityKind } from '../../../../shared/to-doo-contracts';
import { shiftToDooDate, toDooLocalDate, type ToDooWorkbench } from '../../to-doo-workbench';
import ToDooNotes from './ToDooNotes.vue';
import { useToDooConfirm } from '../../to-doo-controls';
import ToDooReminders from './ToDooReminders.vue';
import ToDooFilterGroup from './ToDooFilterGroup.vue';
import ToDooDisclosure from './ToDooDisclosure.vue';
import ToDooFormLayout from './ToDooFormLayout.vue';
import ToDooHabitFields from './ToDooHabitFields.vue';
import ToDooTimeBlockFields from './ToDooTimeBlockFields.vue';
import ToDooAnniversaryAppearance from './ToDooAnniversaryAppearance.vue';
import ToDooListAppearance from './ToDooListAppearance.vue';
import '../../to-doo-list-editor.css';
import { saveTaskSection } from '../../to-doo-task-groups';
import { guardToDooTaskAction } from '../../to-doo-action-guard';
const props = defineProps<{
  model: ToDooWorkbench;
  kind: ToDooEntityKind;
  entity?: Record<string, any>;
  seed?: Record<string, any>;
  tree: TreeEntry[];
}>();
const emit = defineEmits<{ close: []; 'open-note': [id: string]; 'delete-list': [list: ToDooEntityMap['list']] }>();
const confirm = useToDooConfirm();
const today = toDooLocalDate(new Date(), props.model.state.snapshot?.settings.timeZone);
const defaults: Record<string, any> = {
  list: {
    name: '',
    kind: 'goal',
    description: '',
    goalDate: null,
    criteria: '',
    noteRefs: [],
    color: '#647be8',
    parentId: null,
    icon: null,
  },
  focusTopic: { name: '', description: '', color: '#4566c6', listId: null, archivedAt: null },
  tag: { name: '', color: '#647be8' },
  section: { name: '', listId: '' },
  habit: {
    name: '',
    description: '',
    startDate: today,
    effectiveFrom: today,
    weekStartsOn: 1,
    skipPolicy: 'break',
    timeZone: props.model.state.snapshot?.settings.timeZone || 'UTC',
    frequency: 'daily',
    goalMode: 'checkin',
    weekdays: [],
    target: 1,
    unit: '次',
    listId: null,
    noteRefs: [],
    reminders: [],
  },
  anniversary: {
    name: '',
    date: today,
    calendar: 'gregorian',
    repeatYearly: true,
    countMode: 'exclude_today',
    leapPolicy: 'previous_day',
    description: '',
    category: '',
    appearance: { style: 'bloom', palette: 'rose' },
    noteRefs: [],
    reminders: [],
  },
  review: {
    name: '周复盘',
    from: shiftToDooDate(today, -6),
    to: today,
    content: '',
    capturedAt: new Date().toISOString(),
    listId: null,
    noteRefs: [],
  },
  record: {
    content: '',
    occurredAt: new Date().toISOString(),
    minutes: null,
    listId: null,
    noteRefs: [],
  },
  outcome: { summary: '', verification: 'self_assessed', criteriaResults: [], evidenceRefs: [] },
  view: { name: '', mode: 'tasks', filter: {}, sort: 'manual', groupBy: 'none' },
  template: { name: '', description: '', tasks: [] },
  timeBlock: {
    title: '',
    start: {
      date: today,
      time: '09:00',
      timeZone: props.model.state.snapshot?.settings.timeZone || 'UTC',
    },
    durationMinutes: props.model.state.snapshot?.settings.defaultDurationMinutes || 30,
    allDay: false,
    occurrenceId: null,
  },
  calendarSource: { name: '', type: 'ics', enabled: true },
  calendarEvent: {
    title: '',
    uid: crypto.randomUUID(),
    description: '',
    start: {
      date: today,
      time: '09:00',
      timeZone: props.model.state.snapshot?.settings.timeZone || 'UTC',
    },
    end: null,
    allDay: false,
    readOnly: false,
  },
};
const { sectionPlacement, ...entitySeed } = props.seed || {};
const form = reactive<any>(
  JSON.parse(JSON.stringify(props.entity || { ...(defaults[props.kind] || {}), ...entitySeed })),
);
if (props.kind === 'habit' && props.entity)
  form.effectiveFrom = toDooLocalDate(
    new Date(),
    form.timeZone || props.model.state.snapshot?.settings.timeZone,
  );
const lunarParts = computed(() =>
  String(form.date || '')
    .split('-')
    .map(Number),
);
function setLunarPart(index: number, value: number | string | null) {
  const parts = String(form.date || '').split('-');
  parts[index] =
    value === null || value === '' ? '' : String(Number(value)).padStart(index === 0 ? 4 : 2, '0');
  form.date = [0, 1, 2].map((i) => parts[i] || '').join('-');
}
const completeOutcome = ref(false);
const savingOutcome = ref(false);
const appearanceBusy = ref(false);
const appearanceEditing = ref(false);
let editorAlive = true;
onBeforeUnmount(() => { editorAlive = false; });
const outcomeOccurrenceBaseline = {
  id: form.occurrenceId || null,
  revision: props.model.state.snapshot?.occurrences.find(
    occurrence => occurrence.id === form.occurrenceId && !occurrence.deletedAt,
  )?.revision,
};
const extraFields = ref<InstanceType<typeof ToDooDisclosure>>();
const formLayout = ref<InstanceType<typeof ToDooFormLayout>>();
const validationError = ref('');
let revealingInvalid = false;
function revealInvalid(event: Event) {
  event.preventDefault();
  // Native validation can dispatch invalid for several controls in the same submit.
  if (revealingInvalid) return;
  revealingInvalid = true;
  const input = event.target as HTMLInputElement;
  validationError.value =
    '请检查' +
    (input.getAttribute('aria-label') || input.closest('label')?.textContent?.trim() || '必填项');
  if (input.closest('.todo-form-extras')) extraFields.value?.expand();
  void nextTick(() => {
    revealingInvalid = false;
    if (input.isConnected) input.focus({ preventScroll: false });
  });
}
const baseline = JSON.stringify(form),
  templateLines = ref<string>((form.tasks || []).map((t: any) => t.title).join('\n'));
const initialTemplateLines = templateLines.value;
const hasUnsavedInput = () =>
  JSON.stringify(form) !== baseline ||
  appearanceEditing.value ||
  completeOutcome.value ||
  templateLines.value !== initialTemplateLines ||
  !!formLayout.value?.hasInvalidInput();
const label: Record<string, string> = {
  list: '目标与清单',
  focusTopic: '专注项目',
  tag: '标签',
  section: '分组',
  habit: '习惯',
  anniversary: '纪念日',
  review: '复盘',
  record: '推进记录',
  outcome: '成果',
  view: '保存视图',
  template: '任务模板',
  timeBlock: '时间安排',
  calendarSource: '日历来源',
  calendarEvent: '日历事件',
};
const hasName = computed(
  () => !['record', 'outcome', 'timeBlock', 'calendarEvent'].includes(props.kind),
);
const reviewMetrics = computed(() =>
  [
    { key: 'completed', label: '已完成', unit: '项' },
    { key: 'focusMinutes', label: '专注', unit: '分钟' },
    { key: 'outcomes', label: '成果', unit: '项' },
  ]
    .filter(
      ({ key }) => typeof form.metrics?.[key] === 'number' && Number.isFinite(form.metrics[key]),
    )
    .map((metric) => ({ ...metric, value: form.metrics[metric.key] })),
);
const reviewCapturedTime = computed(() =>
  form.capturedAt
    ? new Date(form.capturedAt).toLocaleString('zh-CN', {
        timeZone: props.model.state.snapshot?.settings.timeZone || 'UTC',
        hour12: false,
      })
    : '',
);
const habitRuleChanged = computed(
  () =>
    props.kind === 'habit' &&
    !!props.entity &&
    [
      'frequency',
      'goalMode',
      'intervalDays',
      'weekdays',
      'target',
      'unit',
      'startDate',
      'endDate',
      'weekStartsOn',
      'skipPolicy',
      'timeZone',
    ].some((key) => JSON.stringify(form[key]) !== JSON.stringify(props.entity?.[key])),
);
const linkedAction = computed(() => {
  const occurrence = props.model.state.snapshot?.occurrences.find(
    (o) => o.id === form.occurrenceId,
  );
  return props.model.state.snapshot?.tasks?.find((t) => t.id === occurrence?.taskId)?.title || '';
});
const extraSummary = computed(
  () =>
    [
      form.description ? '有说明' : '',
      form.criteria ? '有标准' : '',
      form.noteRefs?.length ? `${form.noteRefs.length} 份资料` : '',
      props.kind !== 'habit' && form.reminders?.length ? `${form.reminders.length} 条提醒` : '',
      form.endDate ? `截至 ${form.endDate}` : '',
    ]
      .filter(Boolean)
      .join(' · ') || '选填',
);
async function close() {
  if (appearanceBusy.value) return;
  if (hasUnsavedInput() && !(await confirm('表单尚未保存，确定关闭并放弃这些输入？'))) return;
  emit('close');
}
async function uploadAnniversaryImage(file: File) {
  const body = new FormData();
  body.append('file', file);
  return props.model.request(
    '/api/to-doo/anniversary-images', 'POST', body,
  ) as Promise<Pick<ToDooAnniversaryImage, 'hash' | 'name' | 'mime' | 'size'>>;
}
async function saveNewOutcome() {
  if (savingOutcome.value) return;
  const datasetId = props.model.state.snapshot?.datasetId;
  const occurrenceId = form.occurrenceId || null;
  const taskId = props.model.state.snapshot?.occurrences.find(
    occurrence => occurrence.id === occurrenceId && !occurrence.deletedAt,
  )?.taskId;
  if (!datasetId || occurrenceId && !taskId || !occurrenceId && completeOutcome.value) {
    props.model.state.error = '本次执行已不可用，请重新打开任务后记录成果；当前输入仍保留。';
    return;
  }
  const outcomeInput = () => JSON.stringify({ entity: form, complete: completeOutcome.value });
  const submittedInput = outcomeInput();
  const { complete, entity } = JSON.parse(submittedInput);
  const outcome = { summary: entity.summary, verification: entity.verification,
    criteriaResults: entity.criteriaResults, evidenceRefs: entity.evidenceRefs };
  const current = () => editorAlive && props.kind === 'outcome' && !props.entity &&
    props.model.state.snapshot?.datasetId === datasetId && (form.occurrenceId || null) === occurrenceId &&
    outcomeInput() === submittedInput;
  let savedOccurrenceRevision: string | undefined;
  savingOutcome.value = true;
  try {
    if (!(await guardToDooTaskAction(props.model, taskId ? [taskId] : [], confirm, {
      includeDescendants: true, current,
      save: async () => {
        const result = await props.model.saveTask();
        if (result && current() && !props.model.dirty())
          savedOccurrenceRevision = props.model.state.snapshot?.occurrences.find(
            entry => entry.id === occurrenceId && entry.taskId === taskId && !entry.deletedAt,
          )?.revision;
        return result;
      },
    })) || !current()) return;
    if (!occurrenceId) {
      // An unattached outcome has no affected task, but still respects the pending-command guard.
      const result = await props.model.saveEntity('outcome', entity);
      if (result && current()) emit('close');
      return;
    }
    // Only our confirmed draft save may advance the revision captured when this editor opened.
    // An unrelated refresh must still produce a server conflict rather than adopt remote edits.
    const occurrence = props.model.state.snapshot?.occurrences.find(
      entry => entry.id === occurrenceId && entry.taskId === taskId && !entry.deletedAt,
    );
    const expectedRevision = savedOccurrenceRevision ||
      (outcomeOccurrenceBaseline.id === occurrenceId ? outcomeOccurrenceBaseline.revision : undefined);
    if (!occurrence || !expectedRevision) {
      props.model.state.error = '本次执行已变化，请重新打开任务后记录成果；当前输入仍保留。';
      return;
    }
    const result = await props.model.execute({
      action: 'save_outcome',
      payload: { occurrenceId, expectedRevision, outcome, complete },
    });
    if (result && current()) emit('close');
  } finally {
    savingOutcome.value = false;
  }
}
async function save() {
  if (appearanceBusy.value || appearanceEditing.value) return;
  if (props.kind === 'anniversary' && form.appearance?.style === 'photo' && !form.appearance.image) {
    validationError.value = '请选择图片并确认取景，或切换其他卡片主题。';
    return;
  }
  if (props.kind === 'anniversary' && form.calendar === 'lunar') {
    try {
      if (!/^\d{4}-(0[1-9]|1[0-2])-(0[1-9]|[12]\d|30)$/.test(form.date)) throw Error();
      const [year, month, day] = String(form.date).split('-').map(Number);
      lunar.Lunar.fromYmd(year!, form.lunarLeapMonth ? -month! : month!, day!);
    } catch {
      props.model.state.error = '请检查农历日期与闰月：该年该月不存在此日期。';
      validationError.value = props.model.state.error;
      return;
    }
  }
  if (
    props.kind === 'section' &&
    !props.model.taskLists().some((list) => list.id === form.listId && !list.deletedAt)
  ) {
    props.model.state.error = '请先选择关联目标或清单';
    return;
  }
  if (props.kind === 'template')
    form.tasks = templateLines.value
      .split('\n')
      .map((t) => t.trim())
      .filter(Boolean)
      .map((title, i) => ({
        key: 'item' + i,
        title,
        parentKey: null,
        description: '',
        criteria: '',
        estimateMinutes: null,
        noteRefs: [],
      }));
  for (const key of ['listId', 'parentId', 'goalDate', 'endDate']) if (form[key] === '') form[key] = null;
  if (props.kind === 'record' && form.occurredAt.length === 16)
    form.occurredAt = new Date(form.occurredAt).toISOString();
  if (props.kind === 'habit' && form.target) form.target = Number(form.target);
  if (form.start) form.start.time ||= null;
  if (form.end) form.end.time ||= null;
  if (props.kind === 'outcome' && !props.entity) {
    await saveNewOutcome();
    return;
  }
  const entity = JSON.parse(JSON.stringify(form));
  if (props.kind === 'section' && !props.entity && sectionPlacement) {
    try {
      const result = await saveTaskSection(props.model, entity, sectionPlacement);
      if (result) emit('close');
    } catch (cause) {
      props.model.state.error = cause instanceof Error ? cause.message : String(cause);
    }
    return;
  }
  if (props.kind === 'habit' && !props.entity) entity.effectiveFrom = entity.startDate;
  if (['timeBlock', 'calendarEvent'].includes(props.kind) && entity.allDay) {
    entity.start.time = null;
    if (entity.end) entity.end.time = null;
  }
  const result =
    props.kind === 'review'
      ? await props.model.execute(
          {
            action: 'save_entity',
            payload: {
              kind: 'review',
              entity,
              captureMetrics: true,
              ...(props.entity?.revision ? { expectedRevision: props.entity.revision } : {}),
            },
          },
          '已保存',
        )
      : await props.model.saveEntity(props.kind, entity, props.entity?.revision);
  if (result) emit('close');
}
async function remove() {
  if (appearanceBusy.value) return;
  if (props.kind === 'list' && props.entity) {
    emit('delete-list', props.entity as ToDooEntityMap['list']);
    return;
  }
  if (
    !props.entity ||
    !(await confirm('将这条记录移入回收站？相关内容会保留以供恢复。', { danger: true }))
  )
    return;
  const result = await props.model.removeEntity(props.kind, props.entity as any);
  if (result) emit('close');
}
defineExpose({
  hasUnsavedChanges: hasUnsavedInput,
});
</script>
<template>
  <AModal
    :open="true"
    :footer="null"
    :mask-closable="false"
    :closable="false"
    :width="kind === 'anniversary' ? 960 : 600"
    :wrap-class-name="'todo-ant-modal todo-entity-modal' + (kind === 'list' ? ' todo-list-modal' : kind === 'anniversary' ? ' todo-anniversary-modal' : '')"
    @cancel="close"
  >
    <template #title>
      <div v-if="kind === 'list'" class="todo-list-modal-heading">
        <strong>{{ entity ? '编辑' : '新建' }}{{ form.kind === 'goal' ? '目标' : '清单' }}</strong>
        <span aria-hidden="true">归拢相关的事，按自己的方式安排。</span>
      </div>
      <span v-else>{{ (entity ? '编辑' : '新建') + (label[kind] || '记录') }}</span>
    </template>
    <AButton
      class="ant-modal-close"
      type="text"
      html-type="button"
      aria-label="关闭编辑"
      :disabled="appearanceBusy"
      @click="close"
      ><ToDooIcon name="close" :size="16" /></AButton
    >

    <ToDooFormLayout
      ref="formLayout"
      class="todo-entity-form"
      :class="{ 'todo-habit-form': kind === 'habit' }"
      :busy="model.state.busy || appearanceBusy"
      @submit="save"
      @invalid="revealInvalid"
      @input="validationError = ''"
    >
      <label v-if="hasName && kind !== 'habit'" :class="{ 'todo-list-name-field': kind === 'list' }"
        >名称<AInput
          v-model:value="form.name"
          required
          :maxlength="256"
          autofocus
          :aria-label="kind === 'list' ? '清单名称' : undefined"
          :placeholder="kind === 'anniversary' ? '例如：家人的生日' : '起个简短的名字'"
      /></label>
      <div v-if="kind === 'list'" class="todo-form-grid todo-list-structure">
        <div class="todo-form-field">
          <span>类型</span
          ><ASegmented
            aria-label="类型"
            v-model:value="form.kind"
            :options="[
              { label: '清单', value: 'list' },
              { label: '目标', value: 'goal' },
            ]"
          />
        </div>
        <label>上级清单<ToDooListTreeSelect v-model="form.parentId" aria-label="上级清单"
          :model="model" parent-mode :exclude-id="form.id" :allow-create="false"
        /></label>
        <label v-if="form.kind === 'goal'"
          >目标日期<ToDooDateField v-model="form.goalDate" type="date"
        /></label>
      </div>
      <ToDooListAppearance v-if="kind === 'list'" v-model:icon="form.icon" v-model:color="form.color"
        :name="form.name" :kind="form.kind" />
      <label v-if="['tag', 'focusTopic'].includes(kind)"
        >颜色
        <span class="todo-entity-color-control">
          <input
            type="color"
            aria-label="颜色"
            :value="form.color || defaults[kind].color"
            @input="form.color = ($event.target as HTMLInputElement).value"
          />
          <span class="todo-muted">{{ form.color || defaults[kind].color }}</span>
        </span>
      </label>
      <label v-if="kind === 'section'"
        >关联目标或清单<ToDooListTreeSelect :model-value="form.listId || null"
          @update:model-value="form.listId = $event" :model="model" :allow-create="false"
          :include-inbox="false" placeholder="请选择目标或清单" aria-required="true" aria-label="关联目标或清单"
        /></label
      >
      <ToDooHabitFields
        v-if="kind === 'habit'"
        :form="form"
        :model="model"
        :rule-changed="habitRuleChanged"
        :lists="model.taskLists()"
      />
      <template v-if="kind === 'anniversary'">
        <div class="todo-form-grid" :class="{ 'todo-paired-fields todo-date-time-fields': form.calendar !== 'lunar' }">
          <div
            v-if="form.calendar === 'lunar'"
            class="todo-lunar-fields"
            role="group"
            aria-label="农历原日期"
          >
            <label
              >年<AInputNumber
                :value="lunarParts[0]"
                :min="1"
                :max="9999"
                :precision="0"
                required
                aria-label="农历年"
                @update:value="setLunarPart(0, $event)"
            /></label>
            <label
              >月<ToDooSelect
                :value="String(lunarParts[1])"
                aria-label="农历月"
                :show-search="false"
                :virtual="false"
                @change="setLunarPart(1, $event)"
                ><option v-for="month in 12" :key="month" :value="String(month)">
                  {{
                    [
                      '正月',
                      '二月',
                      '三月',
                      '四月',
                      '五月',
                      '六月',
                      '七月',
                      '八月',
                      '九月',
                      '十月',
                      '冬月',
                      '腊月',
                    ][month - 1]
                  }}
                </option></ToDooSelect
              ></label
            >
            <label
              >日<AInputNumber
                :value="lunarParts[2]"
                :min="1"
                :max="30"
                :precision="0"
                required
                aria-label="农历日"
                @update:value="setLunarPart(2, $event)"
            /></label>
            <small class="todo-muted">按农历选择年、月、日；闰月需勾选下方选项。</small>
          </div>
          <label v-else>日期<ToDooDateField v-model="form.date" type="date" required /></label>
          <label
            >历法<ToDooSelect v-model="form.calendar"
              ><option value="gregorian">公历</option>
              <option value="lunar">农历</option></ToDooSelect
            ></label
          >
        </div>
        <div class="todo-actions">
          <ACheckbox class="todo-checkbox" v-model:checked="form.repeatYearly">每年重复</ACheckbox
          ><ACheckbox
            v-if="form.calendar === 'lunar'"
            class="todo-checkbox"
            v-model:checked="form.lunarLeapMonth"
            >农历闰月</ACheckbox
          >
        </div>
        <details class="todo-anniversary-options" :open="appearanceEditing || undefined">
          <summary>自定义纪念日卡片</summary>
        <ToDooAnniversaryAppearance v-model="form.appearance" :entity="form" :today="today"
          :upload="uploadAnniversaryImage" @busy-change="appearanceBusy = $event"
          @editing-change="appearanceEditing = $event" />
        </details>
      </template>
      <template v-if="kind === 'review'">
        <div class="todo-form-grid todo-review-dates">
          <label>开始日期<ToDooDateField v-model="form.from" type="date" required /></label
          ><label>结束日期<ToDooDateField v-model="form.to" type="date" required /></label>
        </div>
        <section class="todo-review-snapshot" role="region" aria-label="统计快照">
          <h3>统计快照</h3>
          <dl v-if="reviewMetrics.length" class="todo-review-snapshot-metrics">
            <div v-for="metric in reviewMetrics" :key="metric.key">
              <dt>{{ metric.label }}</dt>
              <dd>
                {{ metric.value }}<span>{{ metric.unit }}</span>
              </dd>
            </div>
          </dl>
          <p v-if="form.capturedAt" class="todo-form-help">
            快照时间：<time :datetime="form.capturedAt">{{ reviewCapturedTime }}</time> （{{
              model.state.snapshot?.settings.timeZone || 'UTC'
            }}）
          </p>
          <p class="todo-form-help">
            保存时将按所选日期在服务端重新统计，并与本次复盘一并保存。之后的归档操作不会改写已保存的统计快照。
          </p>
        </section>
        <label
          >复盘内容<ATextarea
            v-model:value="form.content"
            :auto-size="{ minRows: 5, maxRows: 12 }"
            placeholder="留下收获，写下下一步。"
        /></label>
      </template>
      <label v-if="kind === 'record'"
        >推进记录<ATextarea
          v-model:value="form.content"
          :auto-size="{ minRows: 3, maxRows: 8 }"
          required
          placeholder="记录这次推进了什么…"
      /></label>
      <template v-if="kind === 'outcome'">
        <label
          >成果说明<ATextarea
            v-model:value="form.summary"
            :auto-size="{ minRows: 3, maxRows: 8 }"
            required
            placeholder="这次完成了什么？"
        /></label>
        <ACheckbox
          v-for="(c, i) in form.criteriaResults"
          :key="i"
          class="todo-checkbox"
          v-model:checked="c.passed"
          >{{ c.label }}</ACheckbox
        >
        <ACheckbox
          v-if="!entity && form.occurrenceId"
          class="todo-checkbox"
          v-model:checked="completeOutcome"
          >同时完成关联行动</ACheckbox
        >
      </template>
      <template v-if="kind === 'view'"
        ><label
          >展示方式<ToDooSelect v-model="form.mode">
            <option
              v-for="(n, k) in {
                tasks: '任务列表',
                board: '看板',
                calendar: '日历',
                timeline: '时间线',
                matrix: '四象限',
                overview: '目标总览',
              }"
              :key="k"
              :value="k"
            >
              {{ n }}
            </option>
          </ToDooSelect></label
        ><label>搜索条件<AInput v-model:value="form.filter.query" /></label
        ><label
          >排序<ToDooSelect v-model="form.sort">
            <option
              v-for="(n, k) in {
                manual: '手动顺序',
                due: '截止日期',
                priority: '优先级',
                created: '创建时间',
                title: '标题',
              }"
              :key="k"
              :value="k"
            >
              {{ n }}
            </option>
          </ToDooSelect></label
        >

        <ToDooFilterGroup v-if="form.filter.group" v-model="form.filter.group" :model="model"
      /></template>
      <label v-if="kind === 'template'"
        >任务标题（每行一项）<ATextarea
          v-model:value="templateLines"
          :rows="8"
          required
        ></ATextarea>
      </label>
      <template v-if="kind === 'calendarEvent'">
        <label
          >事件标题<AInput v-model:value="form.title" required placeholder="准备做什么？"
        /></label>
        <ACheckbox class="todo-checkbox" v-model:checked="form.allDay">全天事件</ACheckbox>
        <div class="todo-form-grid">
          <label>开始日期<ToDooDateField v-model="form.start.date" type="date" required /></label>
          <label v-if="!form.allDay"
            >开始时间<ToDooDateField v-model="form.start.time" type="time"
          /></label>
        </div>
        <AButton
          v-if="!form.end"
          class="todo-link"
          html-type="button"
          @click="
            form.end = { ...form.start, date: shiftToDooDate(form.start.date, form.allDay ? 1 : 0) }
          "
          type="link"
          >＋ 设置结束时间</AButton
        >
        <div v-if="form.end" class="todo-form-grid">
          <label
            >{{ form.allDay ? '结束日期（全天不含当日）' : '结束日期'
            }}<ToDooDateField v-model="form.end.date" type="date" required
          /></label>
          <label v-if="!form.allDay"
            >结束时间<ToDooDateField v-model="form.end.time" type="time"
          /></label>
        </div>
      </template>
      <template v-if="kind === 'timeBlock'">
        <p v-if="linkedAction" class="todo-form-context">关联行动：{{ linkedAction }}</p>
        <ToDooTimeBlockFields :block="form as any"
          :workspace-zone="model.state.snapshot?.settings.timeZone || 'UTC'" :disabled="model.state.busy" />
      </template>
      <ToDooDisclosure
        ref="extraFields"
        v-if="
          [
            'list',
            'habit',
            'focusTopic',
            'anniversary',
            'review',
            'record',
            'outcome',
            'template',
            'timeBlock',
            'calendarEvent',
          ].includes(kind)
        "
        class="todo-form-extras"
      >
        <template #header
          ><span>补充信息</span><small class="todo-muted">{{ extraSummary }}</small></template
        >
        <div class="todo-disclosure-content todo-form">
          <label
            v-if="
              ['list', 'habit', 'focusTopic', 'anniversary', 'template', 'calendarEvent'].includes(
                kind,
              )
            "
            >{{ kind === 'calendarEvent' ? '事件说明' : '说明'
            }}<ATextarea
              v-model:value="form.description"
              :auto-size="{ minRows: 2, maxRows: 6 }"
              placeholder="选填"
          /></label>
          <template v-if="kind === 'list'">
            <label v-if="form.kind === 'list' && form.goalDate"
              >目标日期<ToDooDateField v-model="form.goalDate" type="date"
            /></label>
            <label v-if="form.kind === 'goal' || form.criteria"
              >成功标准<ATextarea
                v-model:value="form.criteria"
                :auto-size="{ minRows: 2, maxRows: 6 }"
                placeholder="怎样才算达成目标？"
            /></label>
            <ACheckbox class="todo-checkbox" v-model:checked="form.autoCompleteParents"
              >子项全完成后，自动完成父项</ACheckbox
            >
          </template>
          <label v-if="['focusTopic', 'record', 'review'].includes(kind)"
            >关联目标或清单<ToDooListTreeSelect v-model="form.listId" :model="model"
              :allow-create="false" null-label="不关联" aria-label="关联目标或清单"
            /></label
          >
          <template v-if="kind === 'habit'">
            <div class="todo-form-grid">
              <label>结束日期<ToDooDateField v-model="form.endDate" type="date" /></label>
            </div>
            <div class="todo-form-grid">
              <label v-if="form.frequency === 'weekly'"
                >每周从<ToDooSelect v-model="form.weekStartsOn"
                  ><option :value="1">星期一</option>
                  <option :value="0">星期日</option></ToDooSelect
                ></label
              >
              <label
                >跳过的计算方式<ToDooSelect v-model="form.skipPolicy"
                  ><option value="break">中断连续达标</option>
                  <option value="exempt">免除本期，不中断</option></ToDooSelect
                ></label
              >
            </div>
            <label
              >时区<AInput v-model:value="form.timeZone" required placeholder="Asia/Shanghai"
            /></label>
          </template>
          <template v-if="kind === 'anniversary'">
            <div class="todo-form-grid">
              <label
                >计数方式<ToDooSelect v-model="form.countMode"
                  ><option value="exclude_today">不含今天</option>
                  <option value="include_today">包含今天</option></ToDooSelect
                ></label
              >
              <label v-if="form.repeatYearly && form.calendar === 'gregorian'"
                >闰日处理<ToDooSelect v-model="form.leapPolicy"
                  ><option value="previous_day">前一天</option>
                  <option value="next_day">后一天</option>
                  <option value="skip">跳过</option></ToDooSelect
                ></label
              >
              <label v-if="form.repeatYearly && form.calendar === 'lunar' && form.lunarLeapMonth"
                >闰月缺失时<ToDooSelect
                  :value="form.leapPolicy === 'skip' ? 'skip' : 'previous_day'"
                  @change="form.leapPolicy = $event"
                  ><option value="previous_day">使用非闰同月</option>
                  <option value="skip">跳过该年</option></ToDooSelect
                ></label
              >
            </div>
            <label>分类<AInput v-model:value="form.category" placeholder="选填" /></label>
          </template>
          <template v-if="kind === 'record'">
            <label
              >投入分钟<AInputNumber
                aria-label="投入分钟"
                :value="form.minutes"
                @update:value="form.minutes = $event == null ? null : Number($event)"
                :min="0"
            /></label>
            <label>记录时间<AInput v-model:value="form.occurredAt" required /></label>
          </template>
          <template v-if="kind === 'outcome'">
            <label
              >验证方式<ToDooSelect v-model="form.verification"
                ><option value="self_assessed">自评</option>
                <option value="practice">练习验证</option>
                <option value="reviewed">经过评审</option>
                <option value="delivered">已交付</option></ToDooSelect
              ></label
            >
            <ToDooNotes
              v-model="form.evidenceRefs"
              :tree="tree"
              role="output"
              label="成果证据"
              @open-note="emit('open-note', $event)"
            />
          </template>
          <label v-if="kind === 'timeBlock'"
            >关联行动<ToDooSelect v-model="form.occurrenceId"
              ><option :value="null">独立时间安排</option>
              <option
                v-for="o in model.state.snapshot?.occurrences.filter((o) => !o.deletedAt)"
                :key="o.id"
                :value="o.id"
              >
                {{ model.state.snapshot?.tasks.find((t) => t.id === o.taskId)?.title }} ·
                {{ o.scheduledDate || o.due?.date || '普通任务' }}
              </option></ToDooSelect
            ></label
          >
          <label v-if="kind === 'calendarEvent'"
            >时区<AInput v-model:value="form.start.timeZone" required
          /></label>
          <ToDooReminders v-if="kind === 'anniversary'" v-model="form.reminders" />
          <ToDooNotes
            v-if="Array.isArray(form.noteRefs)"
            v-model="form.noteRefs"
            :tree="tree"
            @open-note="emit('open-note', $event)"
          />
        </div>
      </ToDooDisclosure>
      <template #actions>
        <p v-if="validationError || model.state.error" class="todo-error todo-entity-error" role="alert">
          {{ validationError || model.state.error }}
        </p>
        <AButton
          v-if="entity"
          html-type="button"
          class="todo-button todo-danger"
          :disabled="model.state.busy || appearanceBusy"
          @click="remove"
          danger
        >
          移入回收站</AButton
        ><span class="todo-spacer"></span
        ><AButton html-type="button" class="todo-button" :disabled="appearanceBusy" @click="close">取消</AButton
        ><AButton
          html-type="submit"
          class="todo-button todo-primary"
          :disabled="model.state.busy || savingOutcome || appearanceBusy || appearanceEditing"
          type="primary"
        >
          {{ appearanceBusy ? '正在处理图片…' : model.state.busy || savingOutcome ? '保存中…' : '保存' }}
        </AButton>
      </template>
    </ToDooFormLayout>
  </AModal>
</template>

<style scoped>
.todo-entity-error {
  flex: 1 0 100%;
  min-width: 0;
  margin: 0;
  font-size: var(--todo-caption-size);
  line-height: var(--todo-caption-line-height);
  max-height: min(3.5rem, 20dvh);
  overflow: auto;
  overflow-wrap: anywhere;
}
.todo-entity-color-control {
  display: flex;
  align-items: center;
  gap: 10px;
}
.todo-entity-color-control > input[type='color'] {
  flex: 0 0 44px;
  width: 44px;
  height: 36px;
  padding: 3px;
  border: 1px solid var(--todo-line);
  border-radius: 8px;
  background: var(--todo-paper);
  cursor: pointer;
}
.todo-review-snapshot {
  display: flex;
  flex-direction: column;
  gap: 10px;
  min-width: 0;
  padding: 14px;
  border: 1px solid var(--todo-line);
  border-radius: 10px;
  background: var(--todo-paper);
}
.todo-review-snapshot h3 {
  margin: 0;
  font-size: 13px;
}
.todo-review-snapshot-metrics {
  display: grid;
  grid-template-columns: repeat(3, minmax(0, 1fr));
  gap: 12px;
  margin: 0;
}
.todo-review-snapshot-metrics dt {
  color: var(--todo-muted);
  font-size: 12px;
}
.todo-review-snapshot-metrics dd {
  display: flex;
  flex-wrap: wrap;
  align-items: baseline;
  gap: 4px;
  margin: 4px 0 0;
  font-size: 22px;
  font-weight: 600;
}
.todo-review-snapshot-metrics dd span {
  font-size: 12px;
  font-weight: 400;
}
.todo-lunar-fields {
  grid-column: 1 / -1;
  display: grid;
  grid-template-columns: minmax(90px, 1.2fr) minmax(80px, 1fr) minmax(70px, 1fr);
  gap: 10px;
}
.todo-lunar-fields .ant-input-number {
  width: 100%;
}
.todo-lunar-fields > small {
  grid-column: 1 / -1;
}
</style>
