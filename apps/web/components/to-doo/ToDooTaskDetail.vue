<script setup lang="ts">
import ToDooDisclosure from './ToDooDisclosure.vue';
import ToDooTaskDescription from './ToDooTaskDescription.vue';
import { useToDooConfirm } from '../../to-doo-controls';
import { useToDooMenu } from '../../to-doo-menu';
import ToDooDateField from './ToDooDateField.vue';
import ToDooSelect from './ToDooSelect.vue';
import ToDooListTreeSelect from './ToDooListTreeSelect.vue';
import ToDooTaskValueSelect from './ToDooTaskValueSelect.vue';
import ToDooTaskValueLabel from './ToDooTaskValueLabel.vue';
import ToDooTimeBlockFields from './ToDooTimeBlockFields.vue';
import ToDooTimeModeFields from './ToDooTimeModeFields.vue';
import { guardToDooTaskAction } from '../../to-doo-action-guard';
import { validateToDooTaskDraft, type ToDooDraftIssue } from '../../to-doo-draft-validation';

import { computed, nextTick, onBeforeUnmount, ref, useId, watch } from 'vue';
import {
  Button as AButton,
  Checkbox as ACheckbox,
  Input as AInput,
  InputNumber as AInputNumber,
  Modal as AModal,
  Dropdown as ADropdown,
  Menu as AMenu,
  MenuItem as AMenuItem,
  Textarea as ATextarea,
} from 'ant-design-vue';
import type { TreeEntry } from '../../../../shared/contracts';
import type { ToDooDateTime, ToDooEntityKind, ToDooRecurrence, ToDooOccurrence } from '../../../../shared/to-doo-contracts';
import {
  toDooLocalDate,
  toDooDisplayTime,
  parseToDooQuickEntry,
  toDooStatusLabels,
  toDooDependencies,
  toDooDeadlineOverdue,
  type ToDooWorkbench,
  type ToDooItem,
} from '../../to-doo-workbench';
import ToDooNotes from './ToDooNotes.vue';
import ToDooReminders from './ToDooReminders.vue';
import ToDooDateExceptions from './ToDooDateExceptions.vue';
import ToDooIcon from './ToDooIcon.vue';
import ToDooListIcon from './ToDooListIcon.vue';
import ToDooTaskMenu from './ToDooTaskMenu.vue';
import {
  isToDooTimeZone,
  toDooDateLabel,
  toDooDraftPayload,
  toDooDraftRepeatClock,
  type ToDooTaskPlacement,
} from '../../to-doo-presentation';
const confirmAction = useToDooConfirm();
const props = defineProps<{
  model: ToDooWorkbench;
  tree: TreeEntry[];
  creating?: boolean;
  parentTaskId?: string;
  listId?: string;
  createdNoteId?: string;
  adjacentTasks?: { previous?: ToDooItem; next?: ToDooItem };
}>();
const emit = defineEmits<{
  close: [];
  step: [direction: 'previous' | 'next'];
  created: [id: string];
  select: [id: string, occurrence?: string];
  edit: [kind: ToDooEntityKind, entity?: Record<string, any>, seed?: Record<string, any>];
  'open-note': [id: string, line?: number];
  focus: [occurrenceId?: string];
  child: [id: string];
  'outcome-note': [];
  'list-created': [id: string];
  saved: [value: ToDooTaskPlacement];
  retry: [];
}>();
const state = props.model.state,
  form = computed(() => props.model.draft());
void props.model.ensureListCatalog();
const detailElement = ref<HTMLElement>();
const deadlineSummaryId = 'todo-deadline-summary-' + useId();
const deadlineFields = ref<HTMLElement>();
const editingDue = ref(false);
const createFormId = 'todo-create-task-' + useId();
const savingTask = ref(false);
const inlineListOpen = ref(false);
const propertyFields = ref<HTMLElement>();
type DetailPanel = 'due' | 'priority' | 'list' | 'plan' | 'repeat' | 'reminders' | 'resources' | 'classification' | 'attachments' | 'results' | 'properties' | 'records' | 'history';
const detailPanel = ref<DetailPanel>();
const propertyOpen = ref(false);
const { open: moreOpen, trigger: moreTrigger } = useToDooMenu();
let propertyTrigger: HTMLElement | null = null;
watch(propertyOpen, open => {
  if (!open || typeof document === 'undefined') return;
  const active = document.activeElement as HTMLElement | null;
  propertyTrigger = active?.closest?.('.todo-ant-popup')
    ? moreTrigger.value?.$el ?? null
    : active;
}, { flush: 'sync' });
function restorePropertyFocus() {
  if (propertyOpen.value) return;
  // Clearing the last value removes its summary and returns that entry to the menu.
  const trigger = propertyTrigger?.isConnected ? propertyTrigger : moreTrigger.value?.$el;
  propertyTrigger = null;
  const active = document.activeElement;
  if (trigger?.isConnected && trigger.getClientRects().length &&
    (active === document.body || active?.closest('.todo-property-modal'))) {
    trigger.focus({ preventScroll: true });
  }
}
const panelLabels: Record<DetailPanel, string> = {
  due: '截止日期', priority: '优先级', list: '所属清单', plan: '时间安排', repeat: '重复规则', reminders: '任务提醒', resources: '关联资料', classification: '四象限归类',
  attachments: '任务附件', results: '完成标准与成果', properties: '其他属性', records: '推进记录', history: '操作历史',
};
const panelIcons: Record<DetailPanel, string> = {
  due: 'calendar', priority: 'flag', list: 'list', plan: 'calendar', repeat: 'repeat',
  reminders: 'notifications', resources: 'link', classification: 'matrix', attachments: 'attachment',
  results: 'completed', properties: 'settings', records: 'tasks', history: 'refresh',
};
const panelDescriptions: Record<DetailPanel, string> = {
  due: '设定一个清晰的截止时间。', priority: '决定这件事在执行时的先后顺序。',
  list: '把任务放到合适的清单中。', plan: '为这件事留出一段专心处理的时间。',
  repeat: '把固定要做的事安排成规律。', reminders: '在需要的时候，提醒自己回来处理。',
  resources: '把笔记和参考资料放在任务旁边。', classification: '从重要和紧急两个角度安排事情。',
  attachments: '把任务需要的文件放在这里。', results: '写下完成标准，留下成果与证据。',
  properties: '补充标签、分组和任务之间的关系。', records: '记录进展，保留下一个行动的线索。',
  history: '回看这件事的修改与推进记录。',
};
const descriptionOpen = ref(false);
const descriptionEditor = ref<InstanceType<typeof ToDooTaskDescription>>();
async function editDescription() {
  descriptionOpen.value = true;
  await nextTick();
  descriptionEditor.value?.focus();
}
const showChildren = ref(false);
let propertyBaseline: { key: string; task: Record<string, any>; occurrence: Record<string, any>; blocks?: any[]; scope: 'all' | 'future' } | undefined;
const propertyTaskFields: Partial<Record<DetailPanel, string[]>> = {
  priority: ['priority'], list: ['listId', 'sectionId'], repeat: ['recurrence', 'inheritRecurrence'],
  reminders: ['reminders'], resources: ['noteRefs'], classification: ['importance', 'urgentOverride'],
  results: ['criteria'], properties: ['sectionId', 'estimateMinutes', 'tagIds', 'dependencies', 'source'],
};
const propertyOccurrenceFields: Partial<Record<DetailPanel, string[]>> = { due: ['due'], properties: ['blockedReason', 'titleOverride'] };
const cloneProperty = (value: any) => value === undefined ? undefined : JSON.parse(JSON.stringify(value));
function captureProperty(section: DetailPanel) {
  const draft = form.value;
  if (!draft) return;
  const pick = (value: any, fields: string[]) => Object.fromEntries(fields.map(field => [field, cloneProperty(value?.[field])]));
  propertyBaseline = { key: state.selectedTaskId + '@' + state.selectedOccurrenceId,
    task: pick(draft.task, propertyTaskFields[section] || []),
    occurrence: pick(draft.occurrence, propertyOccurrenceFields[section] || []),
    ...(section === 'plan' ? { blocks: cloneProperty(draft.blocks) } : {}), scope: scope.value };
}
function cancelProperty() {
  if (inlineListOpen.value && (state.busy || state.pendingMutation)) return;
  const draft = form.value, baseline = propertyBaseline;
  if (draft && baseline?.key === state.selectedTaskId + '@' + state.selectedOccurrenceId) {
    Object.assign(draft.task, cloneProperty(baseline.task));
    if (draft.occurrence) Object.assign(draft.occurrence, cloneProperty(baseline.occurrence));
    if (baseline.blocks) draft.blocks = cloneProperty(baseline.blocks);
    scope.value = baseline.scope;
  }
  detailPanel.value = undefined;
  propertyOpen.value = false;
  propertyBaseline = undefined;
  validationError.value = '';
}
function completeProperty() {
  if (state.busy || inlineListOpen.value) return;
  if (!validateDetail(true)) return;
  propertyOpen.value = false;
  propertyBaseline = undefined;
}
function closeProperty() {
  if (inlineListOpen.value && (state.busy || state.pendingMutation)) return;
  propertyOpen.value = false;
}
function addPlan() {
  const draft = form.value;
  if (!draft?.occurrence || state.busy) return;
  const now = new Date().toISOString();
  draft.blocks.push({ id: 'plan-' + crypto.randomUUID(), revision: '', createdAt: now, updatedAt: now,
    deletedAt: null, occurrenceId: draft.occurrence.id, title: '',
    start: { date: today.value, time: null, timeZone: zone.value },
    durationMinutes: state.snapshot?.settings.defaultDurationMinutes || 30, allDay: false, dateEndExclusive: null });
}
function removePlan(id: string) {
  const draft = form.value, block = draft?.blocks.find(value => value.id === id);
  if (!block || state.busy) return;
  if (block.revision) {
    const baseline = propertyBaseline?.key === state.selectedTaskId + '@' + state.selectedOccurrenceId
      ? propertyBaseline.blocks?.find(value => value.id === id) : undefined;
    const saved = [baseline, state.snapshot?.timeBlocks.find(value => value.id === id)].find(value =>
      value && !validateToDooTaskDraft({ task: draft!.task, occurrence: draft!.occurrence, blocks: [value] }, { panel: 'plan' }).length,
    );
    // A removed plan still needs a valid tombstone for saving and recovery.
    if (saved) Object.assign(block, cloneProperty(saved));
    block.deletedAt = new Date().toISOString();
  }
  else draft!.blocks = draft!.blocks.filter(value => value.id !== id);
}
const currentConflicts = computed(() => state.draftConflicts.filter(entry => entry.draftKey === state.selectedTaskId + '@' + state.selectedOccurrenceId));
function conflictValue(value: unknown) {
  if (value == null || value === '') return '（空）';
  if (typeof value === 'string') return value;
  return JSON.stringify(value, null, 2);
}
const repeatDetails = ref<InstanceType<typeof ToDooDisclosure>>();
const advancedRepeatDetails = ref<InstanceType<typeof ToDooDisclosure>>();
const moreOptions = ref<InstanceType<typeof ToDooDisclosure>>();
const linkedResources = ref<InstanceType<typeof ToDooDisclosure>>();
const repeatFields = ref<HTMLElement>();
const reminderFields = ref<HTMLElement>();
const resourceFields = ref<HTMLElement>();
const menuItem = computed<ToDooItem | null>(() =>
  form.value
    ? {
        key: form.value.task.id + '@' + (form.value.occurrence?.id ?? ''),
        task: form.value.task,
        occurrence: form.value.occurrence,
        blocks: form.value.blocks,
        title: form.value.task.title,
        status: form.value.occurrence?.status ?? 'unavailable',
        list: state.snapshot?.lists.find((list) => list.id === form.value?.task.listId),
        date: form.value.occurrence?.due?.date ?? '',
        depth: 0,
      }
    : null,
);
const repeatSummary = computed(() =>
  form.value?.task.parentTaskId && form.value.task.inheritRecurrence
    ? '跟随父任务'
    : form.value?.task.recurrence
      ? {
          daily: '每天',
          weekly: '每周',
          monthly: '每月',
          yearly: '每年',
          after_completion: '完成后重复',
        }[form.value.task.recurrence.frequency]
      : '不重复',
);
async function revealDetail(section: DetailPanel) {
  const taskId = state.selectedTaskId,
    occurrenceId = state.selectedOccurrenceId;
  if (detailPanel.value && detailPanel.value !== section && (
    propertyFields.value?.querySelector('input:invalid, textarea:invalid, [aria-invalid="true"]') ||
    validateToDooTaskDraft(form.value, { panel: detailPanel.value as any, allowEmptyTitle: true }).length
  )) {
    propertyOpen.value = true;
    validateDetail(true);
    return;
  }
  if (detailPanel.value !== section || !propertyBaseline) captureProperty(section);
  detailPanel.value = section;
  propertyOpen.value = true;
  if (section === 'due') editingDue.value = true;
  await nextTick();
  if (!currentDetail(taskId, occurrenceId)) return;
  const firstInput = propertyFields.value?.querySelector<HTMLElement>('input:not([disabled]), select:not([disabled]), textarea:not([disabled])');
  (firstInput || propertyFields.value?.querySelector<HTMLElement>('button:not([disabled]), [tabindex="0"]'))?.focus?.({ preventScroll: true });
}
const validationError = ref('');
const releaseDraftValidation = props.creating ? () => {} : props.model.registerTaskDraftValidator(
  state.selectedTaskId + '@' + state.selectedOccurrenceId, () => validateDetail(),
);
onBeforeUnmount(releaseDraftValidation);
function validateDetail(propertyOnly = false) {
  const invalid = (!propertyOnly && detailElement.value?.querySelector<HTMLInputElement>(
    'input:invalid, textarea:invalid, [aria-invalid="true"]',
  )) || propertyFields.value?.querySelector<HTMLInputElement>('input:invalid, textarea:invalid, [aria-invalid="true"]');
  if (invalid) {
    if (propertyFields.value?.contains(invalid)) propertyOpen.value = true;
    validationError.value = '请检查日期、时间或其他输入后再保存';
    if (deadlineFields.value?.contains(invalid)) editingDue.value = true;
    void nextTick(async () => {
      if (detailPanel.value === 'repeat' && propertyFields.value?.contains(invalid)) {
        advancedRepeatDetails.value?.expand({ immediate: true });
        await nextTick();
      }
      if (!detailAlive || !invalid.isConnected) return;
      invalid.focus();
      invalid.reportValidity?.();
    });
    return false;
  }
  const issue = props.creating ? undefined : validateToDooTaskDraft(form.value, {
    ...(propertyOnly ? { panel: detailPanel.value as any } : {}),
  })[0];
  if (issue) {
    validationError.value = issue.message;
    if (issue.panel !== 'title' && issue.panel !== 'description') {
      // Reopening validation must preserve the baseline captured when the user began this panel.
      if (detailPanel.value !== issue.panel) {
        captureProperty(issue.panel);
        detailPanel.value = issue.panel;
      }
      propertyOpen.value = true;
    } else if (issue.panel === 'description') descriptionOpen.value = true;
    void nextTick(async () => {
      if (!detailAlive) return;
      if (issue.panel === 'repeat') {
        advancedRepeatDetails.value?.expand({ immediate: true });
        await nextTick();
      }
      focusDraftIssue(issue);
    });
    return false;
  }
  validationError.value = '';
  return true;
}
function focusDraftIssue(issue: ToDooDraftIssue) {
  if (issue.panel === 'description') return descriptionEditor.value?.focus();
  let root = issue.panel === 'title' ? detailElement.value : propertyFields.value;
  if (issue.kind === 'timeBlock') {
    const index = form.value?.blocks.filter(block => !block.deletedAt).findIndex(block => block.id === issue.entityId) ?? -1;
    if (index >= 0) root = root?.querySelectorAll<HTMLElement>('.todo-plan-editor')[index] || root;
  }
  const candidates = Array.from(root?.querySelectorAll<HTMLInputElement>('input:not([disabled]), textarea:not([disabled]), select:not([disabled])') || []);
  const matches = (input: HTMLInputElement) => (input.getAttribute('aria-label') || '').includes(issue.label) || (input.closest('label')?.textContent || '').includes(issue.label);
  const input = candidates.find(matches) || candidates[0];
  input?.focus?.({ preventScroll: true });
  input?.reportValidity?.();
}
async function save() {
  if (state.busy || savingTask.value || inlineListOpen.value || !validateDetail()) return;
  if (!form.value?.task.title.trim()) {
    validationError.value = '请填写任务标题';
    return;
  }
  const taskId = state.selectedTaskId,
    occurrenceId = state.selectedOccurrenceId;
  savingTask.value = true;
  try {
    const result = await props.model.saveTask(scope.value);
    if (result && currentDetail(taskId, occurrenceId) && !props.model.dirty()) {
      editingDue.value = false;
      const saved = form.value!;
      emit('saved', {
        taskId,
        title: saved.task.title,
        listId: saved.task.listId,
        planDates: saved.blocks
          .filter((block) => !block.deletedAt)
          .map((block) => toDooDisplayTime(block.start, zone.value).date),
      });
    }
    return result;
  } finally {
    savingTask.value = false;
  }
}
async function editDeadline() {
  editingDue.value = !editingDue.value;
  if (editingDue.value) {
    await nextTick();
    if (detailAlive) deadlineFields.value?.querySelector<HTMLInputElement>('input')?.focus();
  }
}
function shortcut(event: KeyboardEvent) {
  if (event.key !== 'Enter' || !(event.ctrlKey || event.metaKey) || event.isComposing) return;
  event.preventDefault();
  event.stopPropagation();
  if (propertyOpen.value) completeProperty();
  else void (props.creating ? create() : save());
}
let pickerEscape: KeyboardEvent | undefined;
function capturePickerEscape(event: KeyboardEvent) {
  if (event.target instanceof Element && event.target.closest('.ant-picker')) {
    const popups = document.querySelectorAll<HTMLElement>(
      '.ant-picker-dropdown:not(.ant-picker-dropdown-hidden):not([class*="-leave"])',
    );
    // Ant starts its exit animation in the input handler, before this key bubbles back.
    if (Array.from(popups).some(popup => popup.getClientRects().length)) pickerEscape = event;
  }
}
function propertyKeydown(event: KeyboardEvent) {
  if (event === pickerEscape) {
    pickerEscape = undefined;
    event.stopPropagation();
    return;
  }
  shortcut(event);
}
function changeList(listId: string | null) {
  if (!form.value) return;
  form.value.task.listId = listId;
  form.value.task.sectionId = null;
}
function useCreatedList(id: string) {
  if (props.creating) {
    local.listId = id;
    local.sectionId = null;
  } else changeList(id);
  emit('list-created', id);
}
let detailAlive = true;
onBeforeUnmount(() => {
  detailAlive = false;
});
function currentDetail(taskId: string, occurrenceId: string) {
  return (
    detailAlive && state.selectedTaskId === taskId && state.selectedOccurrenceId === occurrenceId
  );
}
const local = props.model.newTaskDraft(props.parentTaskId, props.listId);
function updateNewTitle(title: string) {
  local.title = title;
  local.literalTitle = false;
}
const repeatClock = computed(() => toDooDraftRepeatClock(local));
const quick = computed(() =>
  parseToDooQuickEntry(
    local.title,
    toDooLocalDate(new Date(), state.snapshot?.settings.timeZone),
    state.snapshot?.tags.filter((t) => !t.deletedAt) || [],
  ),
);
function adoptQuick() {
  const value = quick.value;
  local.title = value.title;
  if (value.date) {
    if (value.due) {
      local.dueDate = value.date;
      local.dueTime = value.time || '';
    } else {
      local.planDate = value.date;
      local.planTime = value.time || '';
    }
  } else if (value.time) {
    local.planDate = toDooLocalDate(new Date(), zone.value);
    local.planTime = value.time;
  }
  local.tagIds = [...new Set([...local.tagIds, ...value.tagIds])];
  if (value.frequency) {
    local.frequency = value.frequency;
    local.weekdays = value.weekdays;
  }
  local.literalTitle = true;
}
const scope = computed<'all' | 'future'>({
    get: () => props.model.getDraftRecurrenceScope(),
    set: value => props.model.setDraftRecurrenceScope(value),
  }),
  previewAsset = ref('');
watch(
  () => [state.selectedTaskId, state.selectedOccurrenceId],
  () => {
    previewAsset.value = '';
    validationError.value = '';
    editingDue.value = false;
    detailPanel.value = undefined;
    propertyOpen.value = false;
    descriptionOpen.value = false;
    showChildren.value = false;
  },
);
const zone = computed(() => state.snapshot?.settings.timeZone || 'UTC');
const today = computed(() => toDooLocalDate(new Date(), zone.value));
function displaySchedule(value: ToDooDateTime) {
  const shown = isToDooTimeZone(value.timeZone) ? toDooDisplayTime(value, zone.value) : value;
  return toDooDateLabel(shown.date, today.value) + (shown.time ? ' ' + shown.time : '');
}
const scheduledBlocks = computed(() => form.value?.blocks.filter(value => !value.deletedAt) || []);
const planSummary = computed(() => {
  const blocks = scheduledBlocks.value;
  if (!blocks.length) return '添加计划';
  return displaySchedule(blocks[0].start) + (blocks.length > 1 ? ' 等' + blocks.length + '段' : '');
});
const deadlineSummary = computed(() =>
  form.value?.occurrence?.due ? displaySchedule(form.value.occurrence.due) : '设置截止日期',
);
const deadlineOverdue = computed(() => {
  const deadline = form.value?.occurrence?.due;
  return !!deadline && isToDooTimeZone(deadline.timeZone) && toDooDeadlineOverdue(
    deadline, form.value?.occurrence?.status || 'unavailable', today.value, undefined, zone.value,
  );
});
const currentList = computed(() => state.snapshot?.lists.find((list) => list.id === form.value?.task.listId));
const currentListName = computed(() =>
  form.value?.task.listId
    ? state.snapshot?.lists.find((list) => list.id === form.value?.task.listId)?.name || '所属清单'
    : '收集箱',
);
const details = computed(() => props.model.taskDetail());
const occurrences = computed(
  () =>
    details.value?.occurrences.filter((o) => !o.deletedAt && o.taskId === state.selectedTaskId) ||
    [],
);
const showOccurrencePicker = computed(() => !!form.value?.task.recurrence || occurrences.value.length > 1);
const readerStatus = computed(() => {
  const occurrence = form.value?.occurrence;
  if (props.creating || !occurrence || ['todo', 'done'].includes(occurrence.status)) return;
  // The selected record already shows its status beside the date.
  if (showOccurrencePicker.value && occurrences.value.some(row => row.id === occurrence.id)) return;
  return occurrence.status;
});
const children = computed(() => {
  const parent = form.value?.occurrence;
  const data = details.value;
  if (!data) return [];
  const linked = new Map<string, ToDooOccurrence>();
  if (parent) {
    for (const row of data.occurrences) {
      if (!row.deletedAt && row.parentOccurrenceId === parent.id && row.cycleKey === parent.cycleKey)
        linked.set(row.taskId, row);
    }
  }
  return data.tasks
    .filter(t => !t.deletedAt && t.parentTaskId === state.selectedTaskId)
    .sort((a,b) => a.orderKey.localeCompare(b.orderKey) || a.id.localeCompare(b.id))
    .map(t => ({ task: t, row: linked.get(t.id) }));
});
const childProgress = computed(() => {
  const required = children.value.filter(({row}) =>
    row && row.status !== 'skipped' && row.status !== 'cancelled');
  if (!required.length || children.value.some(c => !c.row)) return '';
  return required.filter(c => c.row?.status === 'done').length + '/' + required.length;
});
async function toggleChild(row: ToDooOccurrence) {
  const taskId = state.selectedTaskId, occurrenceId = state.selectedOccurrenceId;
  const current = () => currentDetail(taskId, occurrenceId) &&
    children.value.some(c => c.row?.id === row.id && c.row.revision === row.revision);
  if (!(await guardToDooTaskAction(props.model, [taskId], confirmAction, { current, save }))) return;
  // Today may show only the parent. Hydrate its tree before dispatching the normal
  // occurrence command, retaining the original revision and descendant guard.
  if (!state.snapshot?.occurrences.some(o => o.id === row.id)) {
    if (!await props.model.ensureTask(taskId, undefined, current)) return;
  }
  if (!current()) return;
  const done = row.status !== 'done';
  await props.model.queueToggle(row, done, async () => {
    if (!current()) return;
    const count = done ? await props.model.statusChildCount(row.taskId) : 0;
    if (count === null || !current()) return;
    if (count && !(await confirmAction('此子任务还有下级，是否一并完成？'))) return;
    if (current()) await props.model.setStatus(row.id, done ? 'done' : 'todo', count > 0);
  });
}
const outcomes = computed(
  () =>
    details.value?.outcomes.filter(
      (o) => !o.deletedAt && o.occurrenceId === form.value?.occurrence?.id,
    ) || [],
);
// Schedule and shortcut fields already have dedicated controls in the reader.
// Supplemental panels move out of the menu once their editable summary is present.
const extraPanels = ['classification', 'attachments', 'results', 'properties', 'records', 'history'] as const satisfies readonly DetailPanel[];
const summaryByPanel = computed(() => {
  const task = form.value?.task;
  const summary: Partial<Record<DetailPanel, string>> = {};
  if (!task) return summary;
  if (task.attachments.length) summary.attachments = '附件 ' + task.attachments.length + ' 份';
  const results: string[] = [];
  if (task.criteria) results.push('完成标准：' + task.criteria);
  if (outcomes.value.length) results.push('成果 ' + outcomes.value.length + ' 份 · ' + outcomes.value[0].summary);
  if (results.length) summary.results = results.join(' · ');
  const properties: string[] = [];
  if (task.tagIds.length) {
    const tags = task.tagIds.map(id => state.snapshot?.tags.find(tag => tag.id === id)?.name || '标签');
    properties.push('标签：' + tags.join('、'));
  }
  if (task.dependencies.length) {
    const tasks = props.model.taskDefinitions();
    const titles = task.dependencies.map(entry => tasks.find(t => t.id === entry.taskId)?.title || '关联任务');
    properties.push('前置任务：' + titles.join('、'));
  }
  if (properties.length) summary.properties = properties.join(' · ');
  return summary;
});
const summaryPanels = computed(() => extraPanels.filter(key => summaryByPanel.value[key]));
const menuPanels = computed(() => extraPanels.filter(key => !summaryByPanel.value[key]));
const records = computed(
  () =>
    details.value?.records.filter((o) => !o.deletedAt && o.taskId === state.selectedTaskId) || [],
);
const history = computed(
  () =>
    details.value?.activities
      .filter(
        (a) => a.entityId === state.selectedTaskId || a.occurrenceId === form.value?.occurrence?.id,
      )
      .sort((a, b) => b.at.localeCompare(a.at)) || [],
);
const detailCollectionLabels: Record<string, string> = {
  task: '子任务',
  occurrence: '重复任务记录',
  timeBlock: '时间安排',
  activity: '操作历史',
  record: '推进记录',
  outcome: '成果',
  exception: '例外',
  focusSession: '专注记录',
};
const dependencies = computed({
  get: () => form.value?.task.dependencies.map((d) => d.taskId) || [],
  set: (ids: string[]) => {
    if (form.value)
      form.value.task.dependencies = toDooDependencies(form.value.task.dependencies, ids);
  },
});
function due(value: string, field: 'date' | 'time') {
  if (!form.value?.occurrence) return;
  if (!value && field === 'date') {
    form.value.occurrence.due = null;
    return;
  }
  const current = form.value.occurrence.due || {
    date: toDooLocalDate(new Date(), zone.value),
    time: null,
    timeZone: zone.value,
  };
  const updated = { ...current, [field]: value || null };
  if (!updated.time) {
    delete updated.timeMode;
    if (!isToDooTimeZone(updated.timeZone)) updated.timeZone = zone.value;
  }
  form.value.occurrence.due = updated;
}
function repeat(frequency: ToDooRecurrence['frequency'] | '') {
  if (!form.value) return;
  const current = form.value.task.recurrence;
  if (current?.frequency === frequency) return;
  form.value.task.recurrence = frequency
    ? {
        id: crypto.randomUUID(),
        frequency,
        interval: 1,
        anchorDate: form.value.occurrence?.scheduledDate || toDooLocalDate(new Date(), zone.value),
        time: current?.time || null,
        timeZone: current?.timeZone || zone.value,
        ...(current?.time && current.timeMode ? { timeMode: current.timeMode } : {}),
        weekdays: [],
        until: null,
        count: null,
        shortMonth: 'last_day',
        excludedDates: [],
        additionalDates: [],
        endedAt: null,
        completionUnit: 'day',
      }
    : null;
}
function repeatTime(value: string | null) {
  const rule = form.value?.task.recurrence;
  if (!rule) return;
  rule.time = value || null;
  if (!rule.time) {
    delete rule.timeMode;
    if (!isToDooTimeZone(rule.timeZone)) rule.timeZone = zone.value;
  }
}
function monthly(mode: string) {
  const rule = form.value?.task.recurrence;
  if (!rule) return;
  if (mode === 'weekday') {
    delete rule.monthDay;
    rule.weekOrdinal = 1;
    rule.weekdays = [1];
  } else {
    delete rule.weekOrdinal;
    rule.monthDay = Number(rule.anchorDate.slice(8));
  }
}
function addReminder() {
  form.value?.task.reminders.push({
    id: crypto.randomUUID(),
    anchor: 'due',
    offsetMinutes: -30,
    allDayTime: '09:00',
  });
}
async function create() {
  if (state.busy || inlineListOpen.value || !validateDetail()) return;
  if (!local.title.trim()) {
    validationError.value = '请填写任务标题';
    return;
  }
  const result = await props.model.createTask(toDooDraftPayload(local, zone.value));
  if (result) emit('created', state.selectedTaskId);
}
const pendingStatus = computed(() => state.toggles.get(form.value?.occurrence?.id ?? ''));
const toggling = computed(() => pendingStatus.value !== undefined);
const checked = computed(() => pendingStatus.value ?? (form.value?.occurrence?.status === 'done'));
function toggleStatus() {
  const occurrence = form.value?.occurrence;
  if (!occurrence) return;
  const done = occurrence.status !== 'done';
  return props.model.queueToggle(occurrence, done, async () => {
    if (form.value?.occurrence?.id === occurrence.id) await status(done ? 'done' : 'todo');
    else state.localWarning = '任务详情已切换，请重新核对勾选状态。';
  });
}
async function status(value: string) {
  if (!form.value?.occurrence) return;
  const taskId = state.selectedTaskId,
    occurrenceId = state.selectedOccurrenceId;
  const targetOccurrence = form.value.occurrence.id;
  if (!(await guardToDooTaskAction(props.model, [taskId], confirmAction, {
    current: () => currentDetail(taskId, occurrenceId), save,
  }))) return;
  const descendants = value === 'done' ? await props.model.statusChildCount(taskId) : 0;
  if (descendants === null || !currentDetail(taskId, occurrenceId)) return;
  let cascade = false;
  if (value === 'done' && descendants) {
    if (
      !(await confirmAction(`这个任务有 ${descendants} 个子任务。是否同时完成其未完成的子任务？`))
    )
      return;
    cascade = true;
  }
  if (!currentDetail(taskId, occurrenceId)) return;
  await props.model.setStatus(targetOccurrence, value as any, cascade);
  if (currentDetail(taskId, occurrenceId) && !props.model.dirty())
    props.model.selectTask(taskId, occurrenceId);
}
async function materializeToday() {
  if (!form.value || state.busy || state.pendingMutation) return;
  const taskId = state.selectedTaskId, occurrenceId = state.selectedOccurrenceId;
  if (!(await guardToDooTaskAction(props.model, [taskId], confirmAction, {
    current: () => currentDetail(taskId, occurrenceId), save,
  }))) return;
  const today = toDooLocalDate(new Date(), zone.value);
  const result = await props.model.execute({
    action: 'materialize_occurrences', payload: { taskId, from: today, to: today },
  });
  if (result && currentDetail(taskId, occurrenceId)) props.model.selectTask(taskId);
}
async function makeOutcome() {
  const taskId = state.selectedTaskId, occurrenceId = state.selectedOccurrenceId;
  if (!(await guardToDooTaskAction(props.model, [taskId], confirmAction, {
    current: () => currentDetail(taskId, occurrenceId), save,
  }))) return;
  emit('edit', 'outcome', undefined, {
    occurrenceId: form.value?.occurrence?.id || null,
    listId: form.value?.task.listId || null,
    criteriaResults: (form.value?.task.criteria || '')
      .split('\n')
      .map((s) => s.replace(/^[-*\s\[\]x]+/, '').trim())
      .filter(Boolean)
      .map((label) => ({ label, passed: false })),
  });
}
function assetUrl(hash: string, preview = false) {
  return (
    '/api/to-doo/tasks/' +
    encodeURIComponent(state.selectedTaskId) +
    '/assets/' +
    encodeURIComponent(hash) +
    (preview ? '?preview=true' : '')
  );
}
async function uploadAsset(event: Event) {
  const input = event.target as HTMLInputElement,
    file = input.files?.[0];
  if (!file || !form.value) return;
  if (props.model.dirty()) {
    state.error = '请先保存任务内容，再上传附件';
    input.value = '';
    return;
  }
  if (file.size > 10 * 1024 * 1024) {
    state.error = '单个附件不能超过 10 MB';
    input.value = '';
    return;
  }
  const taskId = form.value.task.id, occurrenceId = state.selectedOccurrenceId,
    datasetId = state.snapshot?.datasetId;
  const receiptContext = props.model.captureCommandResultContext();
  const data = new FormData();
  data.set('file', file);
  data.set('requestId', crypto.randomUUID());
  data.set('expectedRevision', form.value.task.revision);
  state.busy = true;
  state.error = '';
  state.notice = '';
  try {
    const result = await props.model.request(
      '/api/to-doo/tasks/' + encodeURIComponent(taskId) + '/assets',
      'POST',
      data,
    );
    if (!(await props.model.acceptCommandResult(result, receiptContext))) return;
    if (currentDetail(taskId, occurrenceId)) state.notice = '附件已上传';
  } catch (e) {
    if (state.snapshot?.datasetId === datasetId) state.error = e instanceof Error ? e.message : String(e);
  } finally {
    if (state.snapshot?.datasetId === datasetId) state.busy = false;
    input.value = '';
  }
}
async function removeAsset(hash: string) {
  if (!form.value || props.model.dirty()) {
    state.error = '请先保存任务内容，再调整附件关联';
    return;
  }
  const taskId = form.value.task.id, occurrenceId = state.selectedOccurrenceId,
    datasetId = state.snapshot?.datasetId;
  const receiptContext = props.model.captureCommandResultContext();
  state.busy = true;
  state.error = '';
  state.notice = '';
  try {
    const result = await props.model.request(assetUrl(hash), 'DELETE', {
      requestId: crypto.randomUUID(),
      expectedRevision: form.value.task.revision,
    });
    if (!(await props.model.acceptCommandResult(result, receiptContext))) return;
    if (currentDetail(taskId, occurrenceId)) {
      if (previewAsset.value === hash) previewAsset.value = '';
      state.notice = '附件关联已移除';
    }
  } catch (e) {
    if (state.snapshot?.datasetId === datasetId) state.error = e instanceof Error ? e.message : String(e);
  } finally {
    if (state.snapshot?.datasetId === datasetId) state.busy = false;
  }
}
async function discardNew() {
  const parent = props.parentTaskId,
    list = props.listId;
  const hasContent = !!(local.title.trim() || local.description.trim() || local.criteria.trim());
  if (hasContent && !(await confirmAction('取消创建并清除已填写的内容？'))) return;
  if (!detailAlive || !props.creating || props.parentTaskId !== parent || props.listId !== list)
    return;
  props.model.clearNewTaskDraft(parent, list);
  emit('close');
}
function close() {
  if (inlineListOpen.value && (state.busy || state.pendingMutation)) return;
  emit('close');
}
async function discardConflict() {
  const taskId = state.selectedTaskId,
    occurrenceId = state.selectedOccurrenceId;
  if (!(await confirmAction('放弃这份本地输入，改用服务端当前内容？'))) return;
  if (!currentDetail(taskId, occurrenceId)) return;
  if (!(await props.model.ensureTask(taskId))) return;
  if (!currentDetail(taskId, occurrenceId)) return;
  props.model.discardDraft();
  state.conflict = false;
  state.error = '';
}
async function remove() {
  if (!form.value) return;
  const taskId = state.selectedTaskId,
    occurrenceId = state.selectedOccurrenceId;
  if (!(await guardToDooTaskAction(props.model, [taskId], confirmAction, {
    current: () => currentDetail(taskId, occurrenceId), save,
  }))) return;
  const target = { ...form.value!.task };
  if (!(await confirmAction('将任务及其子任务移入回收站？', { danger: true }))) return;
  if (!currentDetail(taskId, occurrenceId)) return;
  const r = await props.model.removeEntity('task', target, false, true);
  if (r && detailAlive && (!state.selectedTaskId || state.selectedTaskId === taskId)) emit('close');
}
defineExpose({
  validate: validateDetail,
  openProperty: revealDetail,
  hasInvalidInput: () => !!(detailElement.value?.querySelector('input:invalid:not([data-todo-required-title]), textarea:invalid, [aria-invalid="true"]') || propertyFields.value?.querySelector('input:invalid, textarea:invalid, [aria-invalid="true"]') || (!props.creating && validateToDooTaskDraft(form.value, { allowEmptyTitle: true }).length)),
  hasUnsavedChanges: () =>
    (props.creating ? !!local.title || !!local.description : props.model.dirty()) ||
    !!detailElement.value?.querySelector('[aria-invalid="true"]'),
});
</script>
<template>
  <aside
    ref="detailElement"
    class="todo-detail"
    :class="{ 'todo-document-detail': !creating }"
    tabindex="-1"
    aria-label="任务详情"
    @keydown="shortcut"
  >
    <header class="todo-between todo-reader-header">
      <AButton html-type="button" class="todo-icon-button" aria-label="关闭任务详情"
        title="关闭任务详情 (Esc)" type="text" @click="close"><ToDooIcon name="close" :size="16" /></AButton>
      <span class="todo-reader-heading">
        <span class="todo-reader-title">{{ creating ? '新建任务' : '任务详情' }}</span>
        <ToDooTaskValueLabel v-if="readerStatus" class="todo-reader-status" kind="status" :value="readerStatus" />
      </span>
      <span
        v-if="!creating"
        class="todo-small todo-reader-save-state"
        :class="model.dirty() ? 'todo-warning' : 'todo-muted'"
      >
        <ToDooIcon v-if="!savingTask && !model.dirty()" name="check" :size="14" />
        {{ savingTask ? '保存中…' : model.dirty() ? '未保存的更改' : '已保存' }}
      </span>
      <div v-if="adjacentTasks" class="todo-reader-navigation" role="group" aria-label="按列表顺序浏览">
        <AButton type="text" class="todo-icon-button" data-step="previous" aria-label="上一个任务"
          :title="adjacentTasks.previous ? '上一个：' + adjacentTasks.previous.title : '已是第一项'"
          :disabled="state.busy || !!state.pendingMutation || !adjacentTasks.previous" @click="emit('step', 'previous')">
          <ToDooIcon name="back" :size="16" />
        </AButton>
        <AButton type="text" class="todo-icon-button" data-step="next" aria-label="下一个任务"
          :title="adjacentTasks.next ? '下一个：' + adjacentTasks.next.title : '已是最后一项'"
          :disabled="state.busy || !!state.pendingMutation || !adjacentTasks.next" @click="emit('step', 'next')">
          <ToDooIcon name="chevron" :size="16" />
        </AButton>
      </div>
    </header>
    <p v-if="validationError" class="todo-detail-validation todo-danger" role="alert">
      {{ validationError }}
    </p>
    <p v-if="state.error && !state.conflict" class="todo-detail-validation todo-danger" role="alert">{{ state.error }}</p>
    <div v-if="state.pendingMutation" class="todo-detail-validation todo-warning" role="alert">
      <span>上次提交的结果待核对，修改仍保留。</span><AButton type="link" :disabled="state.busy" @click="emit('retry')">核对原操作</AButton>
    </div>
    <section v-if="!creating && state.conflict" class="todo-conflict-panel todo-alert" role="alert" aria-label="比较任务更新">
      <strong>这份任务有更新，本地输入仍保留</strong>
      <p>{{ state.error || '先载入最新版本，比较后再保存。' }}</p>
      <div class="todo-actions">
        <AButton :disabled="state.busy || !!state.pendingMutation" @click="model.rebaseDraft()">载入最新并比较</AButton>
        <AButton type="text" danger :disabled="state.busy" @click="discardConflict">放弃本地修改</AButton>
      </div>
      <div v-for="entry in currentConflicts" :key="entry.id" class="todo-conflict-field">
        <strong>{{ entry.label }}</strong>
        <div class="todo-conflict-values">
          <section><span>我的输入</span><pre>{{ conflictValue(entry.local) }}</pre><AButton @click="model.resolveDraftConflict(entry.id, 'local')">保留我的输入</AButton></section>
          <section><span>最新内容</span><pre>{{ conflictValue(entry.remote) }}</pre><AButton @click="model.resolveDraftConflict(entry.id, 'remote')">使用最新内容</AButton></section>
        </div>
      </div>
    </section>
    <form
      v-if="creating"
      :id="createFormId"
      class="todo-form todo-detail-body"
      @submit.prevent="create"
    >
      <fieldset class="todo-create-fields" :disabled="state.busy">
        <label
          >任务标题<AInput
            :value="local.title"
            data-todo-required-title
            @update:value="updateNewTitle"
            required
            :maxlength="256"
            autofocus
            placeholder="要做什么？"
        /></label>
        <div v-if="quick.recognized && !local.literalTitle" class="todo-quick-preview">
          <p>
            识别到 {{ quick.date || '' }} {{ quick.time || '' }}
            {{
              quick.frequency === 'daily'
                ? '每天重复'
                : quick.frequency === 'weekly'
                  ? '每周重复'
                  : ''
            }}{{ quick.tagIds.length ? ' · ' + quick.tagIds.length + ' 个标签' : '' }}
          </p>
          <AButton html-type="button" class="todo-link" @click="adoptQuick" type="link"
            >采用识别结果</AButton
          >
        </div>
        <ToDooTaskDescription v-model="local.description" creating :disabled="state.busy" />
        <label
          >清单<ToDooListTreeSelect
            aria-label="目标或清单"
            :model="model"
            v-model="local.listId"
            :disabled="!!parentTaskId"
            @change="local.sectionId = null"
            @created="useCreatedList"
            @creation-open-change="inlineListOpen = $event"
          /></label
        >
        <div class="todo-form-grid todo-paired-fields todo-date-time-fields">
          <label>计划日期<ToDooDateField v-model="local.planDate" type="date" /></label>
          <label
            >优先级<ToDooTaskValueSelect kind="priority" v-model="local.priority" aria-label="优先级" /></label
          >
        </div>
        <ToDooDisclosure class="todo-disclosure" :open="!!local.dueDate || !!local.criteria">
          <template #header><span>更多选项</span></template>
          <div class="todo-disclosure-content todo-form">
            <label
              >初始状态<ToDooTaskValueSelect kind="status" v-model="local.initialStatus" aria-label="初始状态" /></label
            >
            <label
              v-if="
                local.listId &&
                state.snapshot?.sections.some(
                  (section) => !section.deletedAt && section.listId === local.listId,
                )
              "
              >分组<ToDooSelect v-model="local.sectionId" aria-label="分组"
                ><option :value="null">{{ parentTaskId ? '跟随父任务分组' : '未分组' }}</option>
                <option
                  v-for="section in state.snapshot?.sections.filter(
                    (section) => !section.deletedAt && section.listId === local.listId,
                  )"
                  :key="section.id"
                  :value="section.id"
                >
                  {{ section.name }}
                </option></ToDooSelect
              ></label
            >
            <div class="todo-form-grid">
              <label>计划时间<ToDooDateField v-model="local.planTime" type="time" /></label>
              <label>截止日期<ToDooDateField v-model="local.dueDate" type="date" /></label>
              <label>截止时间<ToDooDateField v-model="local.dueTime" type="time" /></label>
              <label
                >预计分钟<AInputNumber
                  aria-label="预计分钟"
                  v-model:value="local.estimate"
                  :min="0"
              /></label>
            </div>
            <ToDooTimeModeFields v-if="local.planTime" v-model:time-mode="local.planTimeMode"
              v-model:time-zone="local.planTimeZone" :workspace-zone="zone" :disabled="state.busy" label="计划" />
            <ToDooTimeModeFields v-if="local.dueTime" v-model:time-mode="local.dueTimeMode"
              v-model:time-zone="local.dueTimeZone" :workspace-zone="zone" :disabled="state.busy" label="截止" />
            <label
              >重复<ToDooSelect v-model="local.frequency" aria-label="重复"
                ><option :value="null">不重复</option>
                <option value="daily">每天</option>
                <option value="weekly">每周</option></ToDooSelect
              ></label
            >
            <div v-if="local.frequency === 'weekly'" class="todo-create-weekdays" role="group" aria-label="重复星期">
              <ACheckbox
                  v-for="(day, index) in ['日', '一', '二', '三', '四', '五', '六']" :key="index"
                  class="todo-checkbox"
                  :checked="local.weekdays.includes(index)"
                  @change="
                    local.weekdays = local.weekdays.includes(index)
                      ? local.weekdays.filter((value) => value !== index)
                      : [...local.weekdays, index]
                  "
                >周{{ day }}</ACheckbox>
            </div>
            <template v-if="local.frequency && repeatClock.time">
              <small class="todo-form-help">
                重复时间 {{ repeatClock.time }}，取自{{ repeatClock.source === 'plan' ? '计划' : '截止' }}时间。
              </small>
              <ToDooTimeModeFields :time-mode="repeatClock.timeMode" v-model:time-zone="local.recurrenceTimeZone"
                :default-zone="repeatClock.timeZone" :workspace-zone="zone" :disabled="state.busy"
                label="重复" @update:time-mode="local.recurrenceTimeMode = $event" />
            </template>
            <ToDooReminders v-model="local.reminders" :date-based="false" />
            <label>完成标准<ATextarea v-model:value="local.criteria" :rows="3"></ATextarea></label>
          </div>
        </ToDooDisclosure>
      </fieldset>
    </form>
    <div v-else-if="form" class="todo-detail-body todo-form">
      <fieldset class="todo-create-fields todo-document-fields" :disabled="state.busy">
        <div class="todo-document-intro">
          <div class="todo-document-title-row">
            <AButton
              html-type="button"
              type="text"
              class="todo-detail-complete"
              :class="['todo-priority-' + form.task.priority, { 'is-complete': checked }]"
              :aria-label="form.occurrence?.status === 'done' ? '重新打开' : '标记完成'"
              :aria-pressed="checked"
              :aria-busy="toggling || undefined"
              :disabled="!form.occurrence || toggling || (state.busy && !state.toggles.size)"
              @click="toggleStatus"
            >
              <span aria-hidden="true" class="todo-check-indicator">{{ checked ? '✓' : '' }}</span>
              <span class="todo-accessible-label">{{ form.occurrence?.status === 'done' ? '重新打开' : '标记完成' }}</span>
            </AButton>
            <label class="todo-title-input">
              <span class="todo-accessible-label">任务标题</span>
              <ATextarea
                aria-label="任务标题"
                v-model:value="form.task.title"
                :maxlength="256"
                :auto-size="{ minRows: 1 }"
                :rows="1"
                @keydown.enter="
                  !$event.isComposing && !$event.ctrlKey && !$event.metaKey && $event.preventDefault()
                "
              />
            </label>
          </div>
        </div>
        <label v-if="showOccurrencePicker"
          >重复任务记录<ToDooSelect
            aria-label="重复任务记录"
            :value="state.selectedOccurrenceId"
            @change="emit('select', form.task.id, $event)"
            ><option v-for="o in occurrences" :key="o.id" :value="o.id">
              {{ o.scheduledDate || o.due?.date || '普通任务' }} · {{ toDooStatusLabels[o.status] }}
            </option></ToDooSelect
          ></label
        >
        <AButton
          v-if="!form.occurrence"
          html-type="button"
          class="todo-button"
          :disabled="state.busy || !!state.pendingMutation"
          @click="materializeToday"
          type="default"
          >添加本次任务记录</AButton
        >
        <div class="todo-detail-property-chips" role="group" aria-label="任务安排">
          <div class="todo-detail-context">
            <AButton type="text" :disabled="state.busy" :title="currentListName" @click="revealDetail('list')">
              <ToDooListIcon v-if="currentList" :list="currentList" :size="16" />
              <ToDooIcon v-else :name="form.task.listId ? 'list' : 'inbox'" :size="16" />
              <span class="todo-detail-property-value">{{ currentListName }}</span>
              <ToDooIcon name="chevron" class="todo-list-chevron" :size="12" />
            </AButton>
          </div>
          <AButton type="text" aria-label="编辑优先级" :class="'todo-priority-' + form.task.priority"
            :disabled="state.busy" @click="revealDetail('priority')">
            <ToDooTaskValueLabel kind="priority" :value="form.task.priority" />
          </AButton>
          <AButton type="text" class="todo-detail-schedule" aria-label="编辑计划日期" :title="planSummary"
            :class="{ 'is-empty': !scheduledBlocks.length }"
            :disabled="state.busy || !form.occurrence" @click="revealDetail('plan')">
            <ToDooIcon name="calendar" :size="16" />
            <span class="todo-detail-property-value"><template v-if="scheduledBlocks.length">计划 </template>{{ planSummary }}</span>
          </AButton>
          <AButton type="text" class="todo-detail-schedule" aria-label="编辑截止日期" :aria-describedby="deadlineSummaryId"
            :title="deadlineSummary" :class="{ 'is-empty': !form.occurrence?.due, 'is-overdue': deadlineOverdue }"
            :disabled="state.busy || !form.occurrence" @click="revealDetail('due')">
            <ToDooIcon name="calendar" :size="16" />
            <span class="todo-detail-property-value"><template v-if="form.occurrence?.due">截止 </template>{{ deadlineSummary }}</span>
          </AButton>
          <span :id="deadlineSummaryId" class="todo-accessible-label">{{ deadlineSummary }}</span>
        </div>
        <AButton v-if="!form.task.description && !descriptionOpen" type="text" class="todo-add-property" @click="editDescription">＋ 添加说明</AButton>
        <ToDooTaskDescription v-else :key="form.task.id" ref="descriptionEditor"
          v-model="form.task.description" :disabled="state.busy" @focusin="descriptionOpen = true" />
        <AButton v-if="!children.length && !showChildren" type="text" class="todo-add-property" @click="emit('child', form.task.id)">＋ 添加子任务</AButton>
        <ToDooDisclosure v-else class="todo-disclosure todo-primary-children" :open="!!children.length">
          <template #header
            ><span>子任务</span
            ><small v-if="children.length" class="todo-muted">{{
              childProgress || children.length
            }}</small></template
          >
          <div class="todo-disclosure-content">
            <div v-for="{ task, row } in children" :key="task.id" class="todo-child-progress">
              <ACheckbox v-if="row && !task.archivedAt && !['skipped', 'cancelled'].includes(row.status)"
                :checked="state.toggles.get(row.id) ?? (row.status === 'done')"
                :disabled="state.busy || state.toggles.has(row.id)"
                :aria-label="'切换子任务 ' + task.title"
                @change="toggleChild(row)" />
              <small v-else-if="row">{{ task.archivedAt ? '归档' : row.status === 'skipped' ? '跳过' : '取消' }}</small>
              <AButton html-type="button" type="text" class="todo-saved-row todo-text-button"
                @click="emit('select', task.id)"><span>{{ row?.titleOverride || task.title }}</span><ToDooIcon name="external" :size="14" /></AButton>
            </div>
            <AButton
              html-type="button"
              class="todo-link"
              @click="emit('child', form.task.id)"
              type="link"
            >
              ＋ 添加子任务
            </AButton>
          </div>
        </ToDooDisclosure>
        <section
          v-if="form.task.noteRefs.length"
          class="todo-primary-resources"
          aria-label="任务资料"
        >
          <h3>资料</h3>
          <blockquote v-if="form.task.source?.quote" class="todo-note-excerpt">
            <small>{{form.task.source.draft ? '创建时的草稿摘录' : '创建时的原文摘录'}}</small>
            <div>{{form.task.source.quote.slice(0,300)}}{{form.task.source.quote.length>300?'…':''}}</div>
          </blockquote>
          <AButton
            v-for="note in form.task.noteRefs"
            :key="note.noteId + ':' + note.role"
            type="link"
            class="todo-link"
            @click="emit('open-note', note.noteId, note.noteId===form.task.source?.noteId ? form.task.source.startLineHint : undefined)"
            ><ToDooIcon name="link" :size="16" /><span>{{ note.title || '关联资料' }}</span><ToDooIcon name="external" :size="14" /></AButton
          >
        </section>
        <section v-if="summaryPanels.length" class="todo-detail-value-summary" aria-label="任务补充信息">
          <AButton v-for="key in summaryPanels" :key="key" type="text" :data-task-panel="key"
            :aria-label="'编辑' + panelLabels[key]" :aria-description="summaryByPanel[key]"
            :title="panelLabels[key]" @click="revealDetail(key)">
            <ToDooIcon :name="panelIcons[key]" :size="16" />
            <span>{{ summaryByPanel[key] }}</span>
            <ToDooIcon name="chevron" :size="14" />
          </AButton>
        </section>
        <div class="todo-detail-shortcuts" role="group" aria-label="任务快捷设置">
          <AButton
            html-type="button"
            type="text"
            aria-label="编辑重复规则"
            :title="repeatSummary"
            @click="revealDetail('repeat')"
            ><ToDooIcon name="repeat" :size="16" /><span>{{ repeatSummary }}</span></AButton
          >
          <AButton
            html-type="button"
            type="text"
            aria-label="编辑任务提醒"
            @click="revealDetail('reminders')"
            ><ToDooIcon name="notifications" :size="16" /><span>提醒</span
            ><small v-if="form.task.reminders.length"
              >{{ form.task.reminders.length }} 条</small
            ></AButton
          >
          <AButton
            html-type="button"
            type="text"
            aria-label="编辑关联资料"
            @click="revealDetail('resources')"
            ><ToDooIcon name="link" :size="16" /><span>关联资料</span
            ><small v-if="form.task.noteRefs.length"
              >{{ form.task.noteRefs.length }} 份</small
            ></AButton
          >
          <ADropdown v-model:open="moreOpen" :trigger="['click']" placement="bottomRight"
            overlay-class-name="todo-ant-popup todo-task-properties-menu">
            <AButton ref="moreTrigger" type="text" aria-label="更多任务属性" title="更多属性"
              aria-haspopup="menu" :aria-expanded="moreOpen">
              <ToDooIcon name="settings" :size="16" /><span>更多属性</span>
            </AButton>
            <template #overlay>
              <AMenu :selectable="false" aria-label="更多任务属性" @click="moreOpen = false">
                <AMenuItem v-for="key in menuPanels" :key="key" @click="revealDetail(key)">
                  <ToDooIcon :name="panelIcons[key]" :size="16" /><span>{{ panelLabels[key] }}</span>
                </AMenuItem>
              </AMenu>
            </template>
          </ADropdown>
        </div>
        <AModal :open="propertyOpen" :width="560"
          wrap-class-name="todo-ant-modal todo-property-modal" :after-close="restorePropertyFocus" @cancel="closeProperty">
          <template #title>
            <div v-if="detailPanel" class="todo-property-heading">
              <span class="todo-property-heading-icon" aria-hidden="true"><ToDooIcon :name="panelIcons[detailPanel]" :size="21" /></span>
              <span>{{ panelLabels[detailPanel] }}</span>
            </div>
          </template>
          <p v-if="detailPanel" class="todo-property-intro">{{ panelDescriptions[detailPanel] }}</p>
          <fieldset ref="propertyFields" class="todo-form todo-create-fields todo-detail-options" :disabled="state.busy"
            @keydown.esc.capture="capturePickerEscape" @keydown="propertyKeydown">
            <p v-if="validationError" class="todo-danger" role="alert">{{ validationError }}</p>
            <section v-if="detailPanel === 'list' && propertyOpen" class="todo-form">
        <div class="todo-document-meta">
          <label
            ><span class="todo-document-field-label">清单</span
            ><ToDooListTreeSelect
              aria-label="所属目标或清单"
              :model="model"
              :value="form.task.listId"
              @change="changeList"
              :disabled="!!form.task.parentTaskId"
              @created="useCreatedList"
              @creation-open-change="inlineListOpen = $event"
            /></label
          >
        </div>

            </section>
            <section v-if="detailPanel === 'due'" ref="deadlineFields" class="todo-form">
              <div class="todo-form-grid todo-paired-fields todo-date-time-fields">
                <label>截止日期<ToDooDateField type="date" aria-label="截止日期" :value="form.occurrence?.due?.date || ''" @input="due($event, 'date')" /></label>
                <label>截止时间<ToDooDateField type="time" aria-label="截止时间" :value="form.occurrence?.due?.time || ''" @input="due($event, 'time')" /></label>
              </div>
              <ToDooTimeModeFields v-if="form.occurrence?.due?.time"
                v-model:time-mode="form.occurrence.due.timeMode"
                v-model:time-zone="form.occurrence.due.timeZone"
                :workspace-zone="zone" :disabled="state.busy" label="截止" required />
              <AButton :disabled="state.busy || !form.occurrence?.due" @click="due('', 'date')">清除截止日期</AButton>
            </section>
            <section v-if="detailPanel === 'priority'" class="todo-form">
              <label>优先级<ToDooTaskValueSelect kind="priority" v-model="form.task.priority" aria-label="优先级" :disabled="state.busy" /></label>
            </section>
            <section v-if="detailPanel === 'plan'" class="todo-form">
              <div v-for="block in form.blocks.filter(value => !value.deletedAt)" :key="block.id" class="todo-form todo-plan-editor">
                <ToDooTimeBlockFields :block="block" :workspace-zone="zone" :disabled="state.busy" />
                <AButton type="text" danger :disabled="state.busy" @click="removePlan(block.id)">移除这段安排</AButton>
              </div>
              <p v-if="!form.blocks.some(value => !value.deletedAt)" class="todo-muted">还没有安排时间，可添加一段或多段安排。</p>
              <AButton :disabled="state.busy || !form.occurrence" @click="addPlan">＋ 添加一段时间</AButton>
            </section>
            <ToDooDisclosure v-if="detailPanel === 'classification'" :open="detailPanel === 'classification'" class="todo-disclosure todo-classification">
              <template #header
                ><span>四象限归类</span
                ><small class="todo-muted"
                  >{{ form.task.importance === 'important' ? '重要' : '普通' }} ·
                  {{
                    form.task.urgentOverride === null
                      ? '自动判断紧急程度'
                      : form.task.urgentOverride
                        ? '紧急'
                        : '不紧急'
                  }}</small
                ></template
              >
              <div class="todo-disclosure-content">
                <div class="todo-form-grid todo-importance-fields">
                  <label
                    >重要程度<ToDooSelect v-model="form.task.importance" aria-label="重要程度">
                      <option value="normal">普通</option>
                      <option value="important">重要</option>
                    </ToDooSelect></label
                  >
                  <label
                    >紧急程度<ToDooSelect v-model="form.task.urgentOverride" aria-label="紧急程度">
                      <option :value="null">根据截止时间判断</option>
                      <option :value="true">设为紧急</option>
                      <option :value="false">设为不紧急</option>
                    </ToDooSelect></label
                  >
                </div>
                <small class="todo-muted">重要和紧急程度决定象限，优先级决定执行顺序。</small>
              </div>
            </ToDooDisclosure>
            <ToDooDisclosure ref="repeatDetails" v-if="detailPanel === 'repeat'" :open="detailPanel === 'repeat'" class="todo-disclosure">
              <template #header
                ><span>重复规则</span
                ><small class="todo-muted">{{ repeatSummary }}</small></template
              >
              <div ref="repeatFields" class="todo-disclosure-content todo-form">
                <label v-if="form.task.parentTaskId" class="todo-checkbox"
                  ><ACheckbox
                    v-model:checked="form.task.inheritRecurrence"
                  />跟随父任务的重复周期</label
                >
                <label
                  >重复<ToDooSelect
                    :value="form.task.recurrence?.frequency || ''"
                    @change="repeat($event)"
                  >
                    <option value="">不重复</option>
                    <option value="daily">每天</option>
                    <option value="weekly">每周</option>
                    <option value="monthly">每月</option>
                    <option value="yearly">每年</option>
                    <option value="after_completion">完成后重复</option>
                  </ToDooSelect></label
                ><template v-if="form.task.recurrence">
                  <label v-if="form.task.recurrence.frequency === 'weekly'"
                    >每周日期<ToDooSelect v-model="form.task.recurrence.weekdays" multiple>
                      <option
                        v-for="(day, i) in ['日', '一', '二', '三', '四', '五', '六']"
                        :key="i"
                        :value="i"
                      >
                        星期{{ day }}
                      </option>
                    </ToDooSelect></label
                  >
                  <ToDooDisclosure ref="advancedRepeatDetails" class="todo-repeat-advanced">
                    <template #header><span>高级重复规则</span></template>
                    <div class="todo-form todo-repeat-advanced-fields">
                      <div class="todo-form-grid">
                    <label
                      >间隔<AInputNumber
                        aria-label="间隔"
                        v-model:value="form.task.recurrence.interval"
                        :min="1" :max="1000" :step="1" :precision="0" required /></label
                    ><label
                      >开始日期<ToDooDateField
                        v-model="form.task.recurrence.anchorDate" required :allow-clear="false"
                        type="date" /></label
                    ><label
                      >重复时间<ToDooDateField
                        :model-value="form.task.recurrence.time" @update:model-value="repeatTime"
                        type="time" /></label
                    ><label
                      >结束日期<ToDooDateField
                        :model-value="form.task.recurrence.until" @update:model-value="form.task.recurrence.until = $event || null"
                        type="date" /></label
                    ><label
                      >最多次数<AInputNumber
                        aria-label="最多次数"
                        :value="form.task.recurrence.count ?? undefined"
                        @update:value="
                          form.task.recurrence.count = $event == null ? null : Number($event)
                        "
                        :min="1" :max="100000" :precision="0"
                    /></label>
                  </div>
                  <ToDooTimeModeFields v-if="form.task.recurrence.time"
                    v-model:time-mode="form.task.recurrence.timeMode"
                    v-model:time-zone="form.task.recurrence.timeZone"
                    :workspace-zone="zone" :disabled="state.busy" label="重复" required />

                  <div v-if="form.task.recurrence.frequency === 'monthly'" class="todo-form">
                    <label
                      >每月方式<ToDooSelect
                        :value="form.task.recurrence.weekOrdinal ? 'weekday' : 'date'"
                        @change="monthly($event)"
                      >
                        <option value="date">固定日期</option>
                        <option value="weekday">第几个星期</option>
                      </ToDooSelect></label
                    ><label v-if="!form.task.recurrence.weekOrdinal"
                      >每月日期<AInputNumber
                        aria-label="每月日期"
                        v-model:value="form.task.recurrence.monthDay"
                        :min="1"
                        :max="31"
                    /></label>
                    <div v-else class="todo-form-grid">
                      <label
                        >第几个<ToDooSelect v-model.number="form.task.recurrence.weekOrdinal">
                          <option v-for="n in [1, 2, 3, 4, 5, -1]" :key="n" :value="n">
                            {{ n === -1 ? '最后一个' : '第 ' + n + ' 个' }}
                          </option>
                        </ToDooSelect></label
                      ><label
                        >星期<ToDooSelect
                          :value="form.task.recurrence.weekdays[0] ?? 1"
                          @change="form.task.recurrence.weekdays = [Number($event)]"
                        >
                          <option
                            v-for="(d, i) in ['日', '一', '二', '三', '四', '五', '六']"
                            :key="i"
                            :value="i"
                          >
                            星期{{ d }}
                          </option>
                        </ToDooSelect></label
                      >
                    </div>
                  </div>
                  <label v-if="form.task.recurrence.frequency === 'after_completion'"
                    >完成后间隔单位<ToDooSelect v-model="form.task.recurrence.completionUnit">
                      <option value="day">天</option>
                      <option value="week">周</option>
                      <option value="month">月</option>
                    </ToDooSelect></label
                  ><label
                    >短月处理<ToDooSelect v-model="form.task.recurrence.shortMonth">
                      <option value="last_day">使用月末</option>
                      <option value="skip">跳过当月</option>
                    </ToDooSelect></label
                  ><ToDooDateExceptions
                    v-model="form.task.recurrence.excludedDates"
                    label="排除这些日期"
                  /><ToDooDateExceptions
                    v-model="form.task.recurrence.additionalDates"
                    label="额外安排这些日期"
                  />
                    </div>
                  </ToDooDisclosure>
                </template>
                <label v-if="form.task.recurrence || propertyBaseline?.task.recurrence || occurrences.length > 1"
                  >修改范围<ToDooSelect v-model="scope">
                    <option value="all">整个系列（保留完成历史）</option>
                    <option value="future">本次及以后</option>
                  </ToDooSelect></label>
              </div>
            </ToDooDisclosure>
            <ToDooDisclosure ref="linkedResources" v-if="detailPanel === 'resources'" :open="detailPanel === 'resources'" class="todo-disclosure">
              <template #header
                ><span>关联资料</span
                ><small v-if="form.task.noteRefs.length" class="todo-muted">{{
                  form.task.noteRefs.length
                }}</small></template
              >
              <div ref="resourceFields" class="todo-disclosure-content">
                <ToDooNotes
                  v-model="form.task.noteRefs"
                  :tree="tree"
                  @open-note="emit('open-note', $event)"
                />
              </div>
            </ToDooDisclosure>
            <ToDooDisclosure v-if="detailPanel === 'attachments'" :open="detailPanel === 'attachments'" class="todo-disclosure">
              <template #header
                ><span>任务附件</span
                ><small v-if="form.task.attachments.length" class="todo-muted">{{
                  form.task.attachments.length
                }}</small></template
              >
              <div class="todo-disclosure-content todo-form">
                <p class="todo-muted todo-small">支持图片、PDF 和纯文本，每个文件最多 10 MB。</p>
                <input
                  type="file"
                  accept="image/png,image/jpeg,image/gif,image/webp,application/pdf,text/plain,text/markdown,text/csv,.md,.txt,.csv"
                  aria-label="上传任务附件"
                  :disabled="state.busy || model.dirty()"
                  @change="uploadAsset"
                />
                <p v-if="model.dirty()" class="todo-muted todo-small">
                  先保存当前更改，再上传或移除附件。
                </p>
                <div
                  v-for="asset in form.task.attachments"
                  :key="asset.hash"
                  class="todo-attachment"
                >
                  <div class="todo-between">
                    <span
                      >{{ asset.name
                      }}<small class="todo-muted"
                        >{{ (asset.size / 1024).toFixed(1) }} KB</small
                      ></span
                    >
                    <div class="todo-actions">
                      <a class="todo-link" :href="assetUrl(asset.hash)" :download="asset.name"
                        >下载</a
                      ><AButton
                        v-if="
                          ['image/png', 'image/jpeg', 'image/gif', 'image/webp'].includes(
                            asset.mime,
                          )
                        "
                        html-type="button"
                        class="todo-link"
                        @click="previewAsset = previewAsset === asset.hash ? '' : asset.hash"
                        type="link"
                      >
                        {{ previewAsset === asset.hash ? '收起预览' : '预览' }}</AButton
                      ><AButton
                        html-type="button"
                        class="todo-link todo-danger"
                        :disabled="state.busy || model.dirty()"
                        @click="removeAsset(asset.hash)"
                        type="link"
                        danger
                      >
                        移除关联
                      </AButton>
                    </div>
                  </div>
                  <img
                    v-if="previewAsset === asset.hash"
                    :src="assetUrl(asset.hash, true)"
                    :alt="asset.name + '，任务附件预览'"
                    loading="lazy"
                  />
                </div>
                <p v-if="!form.task.attachments.length" class="todo-muted todo-small">
                  还没有上传附件
                </p>
              </div>
            </ToDooDisclosure>
            <ToDooDisclosure v-if="detailPanel === 'results'" :open="detailPanel === 'results'" class="todo-disclosure">
              <template #header
                ><span>完成标准与成果</span
                ><small v-if="outcomes.length" class="todo-muted">{{
                  outcomes.length
                }}</small></template
              >
              <div class="todo-disclosure-content todo-form">
                <label
                  >完成标准<ATextarea
                    v-model:value="form.task.criteria"
                    :rows="4"
                    placeholder="每行一条，普通任务也可以留空"
                  ></ATextarea>
                </label>
                <div v-for="o in outcomes" :key="o.id" class="todo-saved-row">
                  <span
                    >{{ o.summary
                    }}<small>{{
                      {
                        self_assessed: '自评',
                        practice: '练习验证',
                        reviewed: '经过评审',
                        delivered: '已交付',
                      }[o.verification]
                    }}</small></span
                  ><AButton
                    html-type="button"
                    class="todo-link"
                    @click="emit('edit', 'outcome', o)"
                    type="link"
                  >
                    编辑
                  </AButton>
                </div>
                <AButton class="todo-link" html-type="button" @click="makeOutcome" type="link"
                  >＋ 记录成果与证据</AButton
                >
                <AButton
                  html-type="button"
                  class="todo-button"
                  :disabled="state.busy || model.dirty() || !form.occurrence"
                  @click="emit('outcome-note')"
                  type="default"
                >
                  创建成果笔记并关联
                </AButton>
                <AButton
                  v-if="createdNoteId"
                  html-type="button"
                  class="todo-link"
                  aria-label="打开成果笔记"
                  @click="emit('open-note', createdNoteId)"
                  type="link"
                >
                  打开成果笔记 ↗
                </AButton>
              </div>
            </ToDooDisclosure>
            <ToDooDisclosure ref="moreOptions" v-if="detailPanel === 'properties' || detailPanel === 'reminders'" :open="detailPanel === 'properties' || detailPanel === 'reminders'" class="todo-disclosure">
              <template #header><span>{{ detailPanel === 'reminders' ? '任务提醒' : '其他属性' }}</span></template>
              <div class="todo-disclosure-content todo-form">
                <template v-if="detailPanel !== 'reminders'">
                <div class="todo-form-grid">
                  <label
                    >分组<ToDooSelect v-model="form.task.sectionId">
                      <option :value="null">
                        {{ form.task.parentTaskId ? '跟随父任务分组' : '未分组' }}
                      </option>
                      <option
                        v-for="s in state.snapshot?.sections.filter(
                          (s) => !s.deletedAt && s.listId === form!.task.listId,
                        )"
                        :key="s.id"
                        :value="s.id"
                      >
                        {{ s.name }}
                      </option>
                    </ToDooSelect></label
                  >
                  <label
                    >预计分钟<AInputNumber
                      aria-label="预计分钟"
                      :value="form.task.estimateMinutes ?? undefined"
                      @update:value="
                        form.task.estimateMinutes = $event == null ? null : Number($event)
                      "
                      :min="0"
                  /></label>
                </div>
                <label
                  >标签<ToDooSelect v-model="form.task.tagIds" multiple>
                    <option
                      v-for="tag in state.snapshot?.tags.filter((t) => !t.deletedAt)"
                      :key="tag.id"
                      :value="tag.id"
                    >
                      {{ tag.name }}
                    </option>
                  </ToDooSelect></label
                ><AButton
                  class="todo-link"
                  html-type="button"
                  @click="emit('edit', 'tag')"
                  type="link"
                >
                  ＋ 新建标签
                </AButton>
                <label
                  >前置任务<ToDooSelect v-model="dependencies" multiple>
                    <option
                      v-for="t in state.snapshot?.tasks.filter(
                        (t) => !t.deletedAt && t.id !== form!.task.id,
                      )"
                      :key="t.id"
                      :value="t.id"
                    >
                      {{ t.title }}
                    </option>
                  </ToDooSelect></label
                ><label v-for="dependency in form.task.dependencies" :key="dependency.taskId"
                  >{{
                    state.snapshot?.tasks.find((t) => t.id === dependency.taskId)?.title ||
                    dependency.taskId
                  }}
                  完成后等待（分钟）<AInputNumber
                    :aria-label="
                      String(
                        state.snapshot?.tasks.find((t) => t.id === dependency.taskId)?.title ||
                          dependency.taskId,
                      ) + ' 完成后等待（分钟）'
                    "
                    v-model:value="dependency.lagMinutes" required :precision="0"
                    :min="0"
                    :max="525600"
                    :step="1" /></label
                ><label v-if="form.occurrence"
                  >受阻原因<ATextarea
                    v-model:value="form.occurrence.blockedReason"
                    :rows="2"
                  ></ATextarea
                ></label>
                </template>
                <div ref="reminderFields" v-if="detailPanel === 'reminders'">
                  <p v-if="detailPanel === 'reminders' && !form.task.reminders.length" class="todo-property-empty">还没有提醒，添加一个合适的时间吧。</p>
                  <ToDooReminders v-model="form.task.reminders" :date-based="false" />
                </div>
                <template v-if="detailPanel !== 'reminders'">
                <label
                  >来源资料<ToDooSelect
                    :value="form.task.source?.noteId || ''"
                    @change="
                      form.task.source = $event
                        ? {
                            noteId: $event,
                            quote: form.task.source?.quote || '',
                            contentHash: null,
                            draft: false,
                          }
                        : null
                    "
                  >
                    <option value="">不关联来源</option>
                    <option v-for="n in form.task.noteRefs" :key="n.noteId" :value="n.noteId">
                      {{ n.title || n.noteId }}
                    </option>
                  </ToDooSelect></label
                ><label
                  >来源引用<ATextarea
                    :value="form.task.source?.quote || ''"
                    :rows="2"
                    :disabled="!form.task.source"
                    placeholder="先关联一份来源资料，可在这里保存原文引用"
                    @input="
                      form.task.source &&
                      (form.task.source = {
                        noteId: form.task.source.noteId,
                        quote: ($event.target as HTMLTextAreaElement).value,
                        contentHash: null,
                        draft: false,
                      })
                    "
                  ></ATextarea></label
                ><label v-if="form.occurrence && form.task.recurrence"
                  >仅本次标题<AInput
                    :value="form.occurrence.titleOverride || ''"
                    @update:value="form.occurrence.titleOverride = $event"
                    placeholder="留空使用系列标题"
                /></label>
                </template>
              </div>
            </ToDooDisclosure>
            <ToDooDisclosure v-if="detailPanel === 'records'" :open="detailPanel === 'records'" class="todo-disclosure">
              <template #header
                ><span>推进记录</span
                ><small v-if="records.length" class="todo-muted">{{
                  records.length
                }}</small></template
              >
              <div class="todo-disclosure-content todo-form">
                <div v-for="r in records" :key="r.id" class="todo-saved-row">
                  <span
                    >{{ r.content
                    }}<small
                      >{{ new Date(r.occurredAt).toLocaleString()
                      }}{{ r.minutes !== null ? ' · ' + r.minutes + ' 分钟' : '' }}</small
                    ></span
                  ><AButton
                    class="todo-link"
                    html-type="button"
                    @click="emit('edit', 'record', r)"
                    type="link"
                  >
                    编辑
                  </AButton>
                </div>
                <AButton
                  class="todo-link"
                  html-type="button"
                  @click="
                    emit('edit', 'record', undefined, {
                      taskId: form.task.id,
                      occurrenceId: form.occurrence?.id || null,
                      listId: form.task.listId,
                    })
                  "
                  type="link"
                >
                  ＋ 记录进展
                </AButton>
              </div>
            </ToDooDisclosure>
            <ToDooDisclosure v-if="detailPanel === 'history'" :open="detailPanel === 'history'" class="todo-disclosure">
              <template #header><span>操作历史</span></template>
              <div class="todo-disclosure-content todo-form">
                <template
                  v-for="(page, kind) in state.detailCollectionPages[state.selectedTaskId]"
                  :key="kind"
                  ><AButton
                    v-if="page?.nextCursor"
                    class="todo-button"
                    html-type="button"
                    :disabled="state.collectionLoading"
                    @click="model.nextTaskCollectionPage(state.selectedTaskId, kind)"
                    type="default"
                  >
                    继续载入此任务的{{ detailCollectionLabels[kind] || '关联记录' }}
                  </AButton></template
                >
                <div v-for="h in history" :key="h.id" class="todo-history">
                  <time>{{ new Date(h.at).toLocaleString() }}</time
                  ><span>{{ h.summary || h.action }}</span>
                </div>
                <p v-if="!history.length" class="todo-muted todo-small">当前范围没有历史记录</p>
              </div>
            </ToDooDisclosure>
          </fieldset>
          <template #footer>
            <div class="todo-property-footer" @keydown="shortcut">
              <span class="todo-muted">设置完成后，请在任务详情中保存。</span>
              <AButton :disabled="state.busy" @click="cancelProperty">取消本次设置</AButton>
              <AButton type="primary" :disabled="state.busy || inlineListOpen" @click="completeProperty">完成设置</AButton>
            </div>
          </template>
        </AModal>
      </fieldset>
    </div>
    <p v-else class="todo-empty">任务暂不可用，可能尚未载入或已被移除。</p>
    <footer v-if="creating" class="todo-detail-footer todo-create-footer">
      <AButton html-type="button" class="todo-button" :disabled="state.busy" @click="discardNew"
        >取消</AButton
      >
      <AButton
        :form="createFormId"
        class="todo-button todo-primary"
        html-type="submit"
        :disabled="state.busy || inlineListOpen || !local.title.trim()"
        :loading="state.busy"
        type="primary"
        >创建任务</AButton
      >
    </footer>
    <footer v-else-if="form" class="todo-detail-footer">
      <AButton
        html-type="button"
        type="text"
        class="todo-detail-focus"
        :disabled="state.busy || !form.occurrence"
        @click="emit('focus', form.occurrence?.id)"
        ><ToDooIcon name="focus" :size="16" />专注</AButton
      >
      <ToDooTaskMenu
        v-if="menuItem"
        :model="model"
        :item="menuItem"
        label="更多操作"
        in-detail
        :remove-task="remove"
      />
      <AButton
        html-type="button"
        class="todo-button todo-primary todo-detail-save"
        :disabled="state.busy || inlineListOpen || !model.dirty() || !form.task.title.trim()"
        :loading="savingTask"
        @click="save"
        type="primary"
        >保存任务</AButton
      >
    </footer>
  </aside>
</template>

<style scoped>
.todo-child-progress { display:flex; align-items:center; gap:8px; min-width:0; }
.todo-child-progress .todo-saved-row { flex:1; min-width:0; width:auto; text-align:left; }
.todo-child-progress .todo-saved-row span { white-space:normal; overflow-wrap:anywhere; }
</style>
