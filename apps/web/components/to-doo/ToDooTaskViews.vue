<script setup lang="ts">
import { taskDescriptionExcerpt } from '../../to-doo-description-text';
import { toDooAdditionalFilters, toDooFilterSummary, toDooTaskScopeIcon } from '../../to-doo-presentation';
import ToDooDisclosure from './ToDooDisclosure.vue';
import ToDooTaskOverviewSummary from './ToDooTaskOverviewSummary.vue';
import { useToDooConfirm } from '../../to-doo-controls';
import { guardToDooTaskAction } from '../../to-doo-action-guard';
import { readToDooDisplayFields, writeToDooDisplayFields, type ToDooDisplayFields } from '../../to-doo-display-preferences';
import ToDooDateField from './ToDooDateField.vue';
import ToDooSelect from './ToDooSelect.vue';
import ToDooTaskValueSelect from './ToDooTaskValueSelect.vue';
import ToDooTaskValueLabel from './ToDooTaskValueLabel.vue';
import ToDooListTreeSelect from './ToDooListTreeSelect.vue';
import ToDooListIcon from './ToDooListIcon.vue';
import { toDooListRows } from '../../to-doo-list-tree';
import ToDooPageToolbar from './ToDooPageToolbar.vue';

import { computed, nextTick, onActivated, onBeforeUnmount, onDeactivated, onMounted, ref, watch } from 'vue';
import {
  Button as AButton,
  Card as ACard,
  Empty as AEmpty,
  Progress as AProgress,
  Checkbox as ACheckbox,
  Menu as AMenu,
  MenuItem as AMenuItem,
  SubMenu as ASubMenu,
  Popover as APopover,
  Modal as AModal,
  Alert as AAlert,
  Input as AInput,
  Tag as ATag,
} from 'ant-design-vue';
import type { TreeEntry } from '../../../../shared/contracts';
import ToDooFilterGroup from './ToDooFilterGroup.vue';
import type { ToDooAppSection } from '../../navigation';
import type { ToDooEntityKind, ToDooFilter } from '../../../../shared/to-doo-contracts';
import {
  toDooLocalDate,
  toDooDateTimeMillis,
  shiftToDooDate,
  toDooStatusLabels,
  toDooPriorityLabels,
  toDooItemMatchesDateRange,
  toDooPending,
  type ToDooCreateSeed,
  type ToDooItem,
  type ToDooWorkbench,
} from '../../to-doo-workbench';
import ToDooTodayFilters from './ToDooTodayFilters.vue';
import ToDooTaskRow from './ToDooTaskRow.vue';
import ToDooQuickAdd from './ToDooQuickAdd.vue';
import ToDooIcon from './ToDooIcon.vue';
import ToDooTaskMenu from './ToDooTaskMenu.vue';
import ToDooTaskGroupMenu from './ToDooTaskGroupMenu.vue';
import { groupTaskItems, taskSectionIds, boardTaskCards, useTaskWindow, useBlockWindow } from '../../to-doo-task-groups';
import type { ToDooQuickFilter, ToDooTaskPlacement } from '../../to-doo-presentation';
const confirmAction = useToDooConfirm();
const props = withDefaults(
  defineProps<{
    model: ToDooWorkbench;
    section: ToDooAppSection;
    tree: TreeEntry[];
    quickView?: ToDooQuickFilter;
    now?: number;
    scopeListId?: string;
    creating?: boolean;
    density?: 'comfortable' | 'compact';
    toolbarTarget?: HTMLElement;
  }>(),
  { quickView: 'all', density: 'comfortable' },
);
const emit = defineEmits<{
  open: [item: ToDooItem];
  create: [parentTaskId?: string, sectionId?: string | null, seed?: ToDooCreateSeed];
  list: [id: string];
  edit: [kind: ToDooEntityKind, entity?: Record<string, any>, seed?: Record<string, any>];
  navigate: [section: ToDooAppSection];
  bulk: [];
  'quick-filter': [value: ToDooQuickFilter];
  'clear-filters': [];
  'day-filter': [value: ToDooFilter];
  focusTask: [occurrenceId: string];
  'search-all': [];
  'task-created': [value: ToDooTaskPlacement];
  habits: [listId: string];
  'update:density': [value: 'comfortable' | 'compact'];
}>();
const viewOptions = [
  { value: 'tasks', label: '列表' },
  { value: 'board', label: '看板' },
  { value: 'matrix', label: '四象限' },
  { value: 'timeline', label: '时间线' },
];
function chooseView(value: string | number) {
  if (value === 'tasks' || value === 'board' || value === 'matrix' || value === 'timeline') {
    displayOpen.value = false;
    emit('navigate', value);
  }
}
const quadrants = [
  { name: '重要且紧急', action: '立即行动', tone: 'do', empty: '优先处理影响大、时间紧的任务。' },
  { name: '重要不紧急', action: '安排计划', tone: 'plan', empty: '给重要的长期任务安排一段时间。' },
  {
    name: '紧急不重要',
    action: '协调处理',
    tone: 'delegate',
    empty: '及时协调、委派或简化紧急事务。',
  },
  {
    name: '不紧急不重要',
    action: '留待以后',
    tone: 'later',
    empty: '暂时不急的想法可以留在这里，定期回顾。',
  },
];
const advancedFilters = ref(false);
const toolsOpen = ref(false);
const displayOpen = ref(false);
const templatesOpen = ref(false);
const toolbarActive = ref(true);
onActivated(() => { toolbarActive.value = true; });
onDeactivated(() => {
  // KeepAlive stores the view body, while Teleport would leave its controls in
  // the shared header. Only the active page owns that header and its popups.
  toolbarActive.value = false;
  toolsOpen.value = false;
  filterOpen.value = false;
  displayOpen.value = false;
  advancedFilters.value = false;
  templatesOpen.value = false;
});
const displayFields = ref(readToDooDisplayFields());
const displayFieldOptions = [
  { key: 'list', label: '清单' }, { key: 'priority', label: '优先级' },
  { key: 'recurrence', label: '重复' }, { key: 'resources', label: '关联资料' },
] as const;
function setDisplayField(field: keyof ToDooDisplayFields, checked: boolean) {
  displayFields.value = { ...displayFields.value, [field]: checked };
  writeToDooDisplayFields(displayFields.value);
}
const advancedDraft = ref<NonNullable<ToDooFilter['group']>>({ operator: 'and', conditions: [] });
const searchTrigger = ref<any>(), filterTrigger = ref<any>(), displayTrigger = ref<any>();
const searchForm = ref<HTMLFormElement>();
const quickAdd = ref<InstanceType<typeof ToDooQuickAdd>>();
watch([toolsOpen, searchForm], ([open, form], _, cleanup) => {
  if (!open || !form || typeof ResizeObserver === 'undefined') return;
  const field = form.querySelector<HTMLInputElement>('input');
  if (!field) return;
  const observer = new ResizeObserver(() => {
    if (!field.getClientRects().length) return;
    field.focus();
    if (document.activeElement === field) observer.disconnect();
  });
  observer.observe(field);
  cleanup(() => observer.disconnect());
}, { flush: 'post' });

function hasOpenPopup() {
  const surfaces = document.querySelectorAll<HTMLElement>(
    '[role="dialog"], [aria-modal="true"], .ant-dropdown, .ant-popover, .ant-select-dropdown, .ant-picker-dropdown, .ant-menu-submenu-popup',
  );
  return Array.from(surfaces).some((element) =>
    element.getClientRects().length > 0 && !element.closest('[aria-hidden="true"]') &&
    !element.matches('[class*="-leave-active"]') &&
    getComputedStyle(element).visibility === 'visible',
  );
}
function plainKey(event: KeyboardEvent) {
  return !event.defaultPrevented && !event.isComposing && event.keyCode !== 229 &&
    !event.altKey && !event.ctrlKey && !event.metaKey && !event.shiftKey;
}
function taskShortcut(event: KeyboardEvent) {
  const key = event.key.toLowerCase();
  if ((key !== 'q' && key !== '/') || !plainKey(event) || !toolbarActive.value || event.repeat) return;
  if (toolsOpen.value || filterOpen.value || displayOpen.value || advancedFilters.value || templatesOpen.value) return;
  const searchButton = searchTrigger.value?.$el as HTMLButtonElement | undefined;
  const workspace = searchButton?.closest('.to-doo-workspace');
  if (!workspace || !searchButton?.getClientRects().length || workspace.classList.contains('todo-has-detail')) return;
  const target = event.target;
  if (target instanceof Element && target !== document.body && (
    !workspace.contains(target) || target.closest('form, input, textarea, select, [contenteditable], [role="textbox"], [role="combobox"], [role="menu"]')
  )) return;
  if (hasOpenPopup()) return;
  if (key === 'q') {
    if (quickAdd.value?.focusInput()) event.preventDefault();
  } else {
    event.preventDefault();
    toolsOpen.value = true;
  }
}
onMounted(() => { if (typeof window !== 'undefined') window.addEventListener('keydown', taskShortcut); });
onBeforeUnmount(() => { if (typeof window !== 'undefined') window.removeEventListener('keydown', taskShortcut); });

async function moveRowFocus(event: KeyboardEvent) {
  if (!plainKey(event) || !['ArrowUp', 'ArrowDown', 'Home', 'End'].includes(event.key)) return;
  const current = event.target;
  if (!(current instanceof HTMLButtonElement) || !current.matches('.todo-task-body') || hasOpenPopup()) return;
  const overview = props.section === 'overview';
  const items = overview ? todayItems.value.slice(0, 12) : orderedListTasks.value;
  const index = items.findIndex(item => item.key === current.dataset.taskKey);
  if (index < 0) return;
  let next = index;
  if (event.key === 'ArrowUp') next = Math.max(0, index - 1);
  if (event.key === 'ArrowDown') next = Math.min(items.length - 1, index + 1);
  if (event.key === 'Home') next = 0;
  if (event.key === 'End') next = items.length - 1;
  event.preventDefault();
  const button = overview
    ? (event.currentTarget as HTMLElement).querySelectorAll<HTMLButtonElement>('button.todo-task-body')[next]
    : await revealTask(items[next].key);
  button?.focus();
}
function reorderByKey(event: KeyboardEvent, item: ToDooItem) {
  if (!event.altKey || event.shiftKey || event.ctrlKey || event.metaKey || event.defaultPrevented ||
      event.isComposing || event.keyCode === 229 || !['ArrowUp', 'ArrowDown'].includes(event.key)) return;
  if (event.target instanceof Element && event.target.closest('input, textarea, select, [contenteditable]')) return;
  if (hasOpenPopup()) return;
  event.preventDefault();
  void reorderStep(item, event.key === 'ArrowUp' ? -1 : 1);
}
function closePopup(kind: 'search' | 'filter' | 'display') {
  if (kind === 'search') toolsOpen.value = false;
  if (kind === 'filter') filterOpen.value = false;
  if (kind === 'display') displayOpen.value = false;
  nextTick(() => ({ search: searchTrigger, filter: filterTrigger, display: displayTrigger })[kind].value?.$el?.focus?.());
}
function openAdvancedFilters() {
  advancedDraft.value = JSON.parse(JSON.stringify(state.filter.group || { operator: 'and', conditions: [] }));
  filterOpen.value = false;
  advancedFilters.value = true;
}
async function applyAdvancedFilters() {
  state.filter.group = JSON.parse(JSON.stringify(advancedDraft.value));
  await filterChanged();
  advancedFilters.value = false;
}
async function applyTemplate(templateId: string) {
  const result = await props.model.execute({ action: 'apply_template', payload: {
    templateId, listId: state.filter.listIds?.[0] || null, titlePrefix: '',
  } });
  if (result) templatesOpen.value = false;
}
const filterOpen = ref(false),
  showCompleted = ref(false);
const builtin = computed({
  get: () => props.quickView,
  set: (value: ToDooQuickFilter) => emit('quick-filter', value),
});
const state = props.model.state,
  selecting = ref(false),
  collapsed = ref<string[]>([]),
  boardBy = ref('status'),
  bulkList = ref<string | null>(null),
  bulkDate = ref(''),
  bulkPriority = ref<'none' | 'low' | 'normal' | 'high'>('normal');
const today = computed(() => toDooLocalDate(new Date(props.now ?? Date.now()), state.snapshot?.settings.timeZone));
const partialDay = computed(() => !!(state.snapshot?.collectionPages?.task?.nextCursor ||
  state.snapshot?.collectionPages?.occurrence?.nextCursor));
const items = computed(() =>
  props.model
    .items()
    .filter(
      (row) =>
        (builtin.value !== 'inbox' || row.task.listId === null) &&
        (builtin.value !== 'trash' || !!row.task.deletedAt) &&
        (builtin.value !== 'archived' || !!row.task.archivedAt),
    ),
);
const taskIndex = computed(() => {
  // Opening details can load completed or separately dated children outside Today.
  const tasks = builtin.value === 'today'
    ? items.value.map(item => item.task)
    : state.snapshot?.tasks ?? [];
  const parents = new Set(tasks.filter(task => !task.deletedAt).map(task => task.parentTaskId));
  const byId = new Map(tasks.map(task => [task.id, task]));
  return { parents, byId };
});
const visibleItems = computed(() =>
  items.value.filter((item) => {
    let parent = item.task.parentTaskId;
    const seen = new Set<string>();
    while (parent && !seen.has(parent)) {
      if (collapsed.value.includes(parent)) return false;
      seen.add(parent);
      parent = taskIndex.value.byId.get(parent)?.parentTaskId || null;
    }
    return true;
  }),
);
const outlineItems = computed(() =>
  visibleItems.value.filter(
    (i) =>
      i.status !== 'done' ||
      showCompleted.value ||
      ['done', 'trash', 'archived'].includes(builtin.value) ||
      !!state.filter.query,
  ),
);
const filterCount = computed(
  () =>
    toDooFilterSummary(
      toDooAdditionalFilters(state.filter, builtin.value, today.value, props.scopeListId),
    ).length,
);
const canSearchAll = computed(
  () =>
    !!state.filter.query?.trim() &&
    (builtin.value !== 'all' || !!props.scopeListId || filterCount.value > 1),
);
const searchPlaceholder = computed(() =>
  props.scopeListId
    ? '搜索当前清单'
    : builtin.value === 'all'
      ? '搜索所有任务'
      : builtin.value === 'today'
        ? '搜索今天的任务'
        : builtin.value === 'done'
          ? '搜索已完成任务'
          : '搜索当前范围',
);
const taskListTitle = computed(() =>
  state.filter.query
    ? '搜索结果'
    : builtin.value === 'done'
      ? '已完成任务'
      : builtin.value === 'trash'
        ? '回收站'
        : builtin.value === 'archived'
          ? '已归档任务'
          : '任务',
);
const emptyTitle = computed(() => {
  if (filterCount.value) return '没有符合条件的任务';
  return (
    (
      {
        today: '今天暂无待办',
        inbox: '收集箱为空',
        upcoming: '近七天暂无安排',
        done: '暂无已完成任务',
        trash: '回收站为空',
        archived: '暂无已归档任务',
      } as Record<string, string>
    )[builtin.value] || '暂无任务'
  );
});
const lists = computed(
  () => props.model.taskLists().filter((l) => !l.deletedAt && !l.archivedAt),
);
watch(() => props.section, section => { if (section === 'overview') void props.model.ensureListCatalog(); }, { immediate: true });
const listById = computed(() => new Map(lists.value.map(list => [list.id, list])));
const goals = computed(() => lists.value.filter((list) => list.kind === 'goal'));
const nextGoalTask = computed(() => {
  if (goals.value.length !== 1) return;
  const goalId = goals.value[0]!.id;
  return items.value.find(item => item.task.listId === goalId && toDooPending(item.status));
});
const ordinaryLists = computed(() => lists.value.filter((list) => list.kind !== 'goal'));
const ordinaryListRows = computed(() => toDooListRows(lists.value).filter(row => row.list.kind !== 'goal'));
const recentOutcomes = computed(
  () => state.snapshot?.outcomes.filter((outcome) => !outcome.deletedAt).slice(0, 3) ?? [],
);
const matrixIncludesCompleted = computed(
  () =>
    builtin.value === 'done' ||
    !!state.filter.statuses?.includes('done') ||
    !!state.filter.query ||
    !!state.filter.group,
);
const matrixItems = computed(() =>
  items.value.filter(
    (item) => item.status !== 'done' || showCompleted.value || matrixIncludesCompleted.value,
  ),
);
const activeListId = computed(() =>
  state.filter.listIds?.length === 1 ? state.filter.listIds[0] : undefined,
);
const sections = computed(
  () =>
    state.snapshot?.sections
      .filter(
        (section) =>
          !section.deletedAt && (!activeListId.value || section.listId === activeListId.value),
      )
      .sort((a, b) => a.orderKey.localeCompare(b.orderKey) || a.id.localeCompare(b.id)) ?? [],
);
const outlineGroups = computed(() =>
  groupTaskItems(
    outlineItems.value,
    props.model.taskDefinitions(),
    sections.value,
    activeListId.value,
  ),
);
const expandedBoardCards = ref<string[]>([]);
const effectiveSections = computed(() => taskSectionIds(props.model.taskDefinitions()));
const sectionIds = computed(() => new Set(sections.value.map((section) => section.id)));
const groupCollapsed = (id: string) => state.collapsedTaskGroups.includes(id);
const orderedListTasks = computed(() => props.section === 'tasks'
  ? outlineGroups.value.filter(group => !groupCollapsed(group.id)).flatMap(group => group.items)
  : []);
const taskListPanel = ref<HTMLElement>();
const { windowed, revealTask, vTaskBlock } = useTaskWindow(outlineGroups, taskListPanel);
let outlineResize: ResizeObserver | undefined;
function alignOutlineControls() {
  const panel = taskListPanel.value;
  if (!panel?.querySelectorAll) return;
  for (const button of panel.querySelectorAll<HTMLElement>('.todo-collapse')) {
    const row = button.closest<HTMLElement>('.todo-tree-row');
    const completion = row?.querySelector<HTMLElement>('.todo-check, .ant-checkbox-wrapper');
    if (!row || !completion) continue;
    const bounds = row.getBoundingClientRect(), control = completion.getBoundingClientRect();
    if (!control.height) continue;
    const center = `${control.top - bounds.top + control.height / 2}px`;
    if (button.style.getPropertyValue('--todo-collapse-center') !== center)
      button.style.setProperty('--todo-collapse-center', center);
  }
}
function observeOutlineControls() {
  outlineResize?.disconnect();
  if (!toolbarActive.value) return;
  const panel = taskListPanel.value;
  if (typeof ResizeObserver === 'undefined' || !panel?.querySelectorAll) return;
  outlineResize ??= new ResizeObserver(alignOutlineControls);
  for (const row of panel.querySelectorAll<HTMLElement>('.todo-tree-row:has(.todo-collapse)'))
    outlineResize.observe(row);
  alignOutlineControls();
}
watch([taskListPanel, windowed, selecting, () => props.density], observeOutlineControls, { flush: 'post' });
onActivated(() => { void nextTick(observeOutlineControls); });
onDeactivated(() => outlineResize?.disconnect());
onBeforeUnmount(() => outlineResize?.disconnect());
defineExpose({ orderedListTasks, revealTask });
function toggleGroup(id: string) {
  state.collapsedTaskGroups = groupCollapsed(id)
    ? state.collapsedTaskGroups.filter((value) => value !== id)
    : [...state.collapsedTaskGroups, id];
}
const columnSection = (id: string) => sections.value.find((section) => section.id === id);
function newSection() {
  const listId = activeListId.value || lists.value[0]?.id || '';
  emit('edit', 'section', undefined, { listId, sectionPlacement: {} });
}
const todayItems = computed(() =>
  items.value.filter(
    (i) =>
      toDooItemMatchesDateRange(i, today.value, today.value, state.snapshot?.settings.timeZone) &&
      toDooPending(i.status),
  ),
);
const overviewParentTitles = computed(() =>
  new Map(props.model.taskDefinitions().map(task => [task.id, task.title])),
);
function overviewParentTitle(item: ToDooItem) {
  const parentId = item.task.parentTaskId;
  return parentId ? overviewParentTitles.value.get(parentId) || '未载入的父任务' : undefined;
}
const materials = computed(() => {
  const refs = new Map<string, { title: string; task: ToDooItem }>();
  todayItems.value.forEach((i) =>
    i.task.noteRefs.forEach((r) => refs.set(r.noteId, { title: r.title || '关联资料', task: i })),
  );
  return [...refs.values()].slice(0, 5);
});
const columns = computed(() =>
  boardBy.value === 'list'
    ? [{ id: '', name: '收集箱' }, ...lists.value.map((l) => ({ id: l.id, name: l.name }))]
    : boardBy.value === 'priority'
      ? Object.entries(toDooPriorityLabels).map(([id, name]) => ({ id, name }))
      : boardBy.value === 'section'
        ? [
            { id: '', name: '未分组' },
            ...(sections.value.map((s) => ({ id: s.id, name: s.name })) || []),
          ]
        : boardBy.value === 'tag'
          ? [
              { id: '', name: '无标签' },
              ...(state.snapshot?.tags
                .filter((t) => !t.deletedAt)
                .map((t) => ({ id: t.id, name: t.name })) || []),
            ]
          : Object.entries(toDooStatusLabels)
              .filter(
                ([id]) =>
                  !['cancelled', 'skipped'].includes(id) ||
                  items.value.some((i) => i.status === id),
              )
              .map(([id, name]) => ({ id, name })),
);
function inColumn(item: ToDooItem, id: string) {
  return boardBy.value === 'list'
    ? (item.task.listId || '') === id
    : boardBy.value === 'priority'
      ? item.task.priority === id
      : boardBy.value === 'section'
        ? (sectionIds.value.has(effectiveSections.value.get(item.task.id) ?? '')
            ? effectiveSections.value.get(item.task.id)
            : '') === id
        : boardBy.value === 'tag'
          ? id
            ? item.task.tagIds.includes(id)
            : !item.task.tagIds.length
          : item.status === id;
}
// Compute grouping once per data change, not again for every scroll, header and badge.
const boardGroups = computed(() => columns.value.map(column => {
  const rows = items.value.filter(item => inColumn(item, column.id));
  return { ...column, count: rows.length, items: boardTaskCards(rows) };
}));
const { windowed: boardWindows, vTaskBlock: vBoardBlock } = useBlockWindow(boardGroups, 92, 6);
const boardRoot = ref<HTMLElement>();
const boardNavigation = ref<HTMLElement>();
const currentColumn = ref(0);
const singleColumn = ref(false);
function setColumn(index: number) {
  const root = boardRoot.value;
  if (!root) return;
  const target = root.children[index];
  if (!target) return;
  if (singleColumn.value) currentColumn.value = index;
  root.scrollLeft += target.getBoundingClientRect().left - root.getBoundingClientRect().left;
}
function trackColumn() {
  const root = boardRoot.value;
  if (!singleColumn.value || !root || root.children.length < 2) return;
  const step = root.children[1].getBoundingClientRect().left - root.children[0].getBoundingClientRect().left;
  if (step <= 0) return;
  const index = Math.min(root.children.length - 1, Math.max(0, Math.round(root.scrollLeft / step)));
  currentColumn.value = index;
  const nav = boardNavigation.value;
  const active = nav?.children[index];
  if (!nav || !active) return;
  const box = active.getBoundingClientRect();
  const limits = nav.getBoundingClientRect();
  if (box.left < limits.left) nav.scrollLeft += box.left - limits.left;
  if (box.right > limits.right) nav.scrollLeft += box.right - limits.right;
}
function firstBoardColumn() {
  if (!singleColumn.value) return;
  const activeIndex = boardGroups.value.findIndex(group => group.items.some(card => active(card.item)));
  setColumn(activeIndex >= 0 ? activeIndex : Math.max(0, boardGroups.value.findIndex(group => group.count)));
}
watch(boardRoot, (root, _, cleanup) => {
  if (!root) return;
  let width = 0;
  const measure = () => {
    if (!root.clientWidth || width === root.clientWidth) return;
    width = root.clientWidth;
    singleColumn.value = width < 610;
    void nextTick(firstBoardColumn);
  };
  measure();
  if (typeof ResizeObserver === 'undefined') return;
  const observer = new ResizeObserver(measure);
  observer.observe(root);
  cleanup(() => observer.disconnect());
});
watch([boardBy, () => state.loading, () => props.scopeListId], () => nextTick(firstBoardColumn));
const boardChildren = computed(() => boardGroups.value.flatMap(column =>
  column.items.filter(card => card.children.length).map(card => ({
    id: JSON.stringify([column.id, card.item.key]),
    items: expandedBoardCards.value.includes(card.item.key) ? card.children : card.children.slice(0, 3),
  })),
));
const { windowed: childWindows, vTaskBlock: vChildBlock } = useBlockWindow(boardChildren, 48, 8);
const childBlocks = computed(() => new Map(childWindows.value.map(group => [group.id, group.blocks])));
const matrixGroups = computed(() => {
  const groups = quadrants.map(zone => ({ ...zone, id: zone.tone, items: [] as ToDooItem[] }));
  for (const item of matrixItems.value) {
    const index = (item.task.importance === 'important' ? 0 : 2) + (urgent(item) ? 0 : 1);
    groups[index].items.push(item);
  }
  return groups;
});
const { windowed: matrixWindows, vTaskBlock: vMatrixBlock } = useBlockWindow(matrixGroups, 56, 6);
const matrixRoot = ref<HTMLElement>();
const matrixCompact = ref(false);
const chosenQuadrant = ref<string>();
const visibleQuadrant = computed(() =>
  chosenQuadrant.value ?? matrixGroups.value.find(zone => zone.items.length)?.tone ?? quadrants[0]!.tone,
);
watch(matrixRoot, (root, _, cleanup) => {
  if (!root) return;
  const measure = () => { matrixCompact.value = root.clientWidth > 0 && root.clientWidth < 610; };
  measure();
  if (typeof ResizeObserver === 'undefined') return;
  const observer = new ResizeObserver(measure);
  observer.observe(root);
  cleanup(() => observer.disconnect());
});
function selectQuadrantKey(event: KeyboardEvent, index: number) {
  const targets: Record<string, number> = {
    ArrowLeft: (index + 3) % 4,
    ArrowRight: (index + 1) % 4,
    ArrowDown: (index + 2) % 4,
    ArrowUp: (index + 2) % 4,
    Home: 0,
    End: 3,
  };
  const next = targets[event.key];
  if (next === undefined || event.altKey || event.metaKey || event.ctrlKey) return;
  event.preventDefault();
  chosenQuadrant.value = quadrants[next]!.tone;
  (event.currentTarget as HTMLElement).parentElement?.querySelectorAll<HTMLButtonElement>('[role=tab]')[next]?.focus();
}
function followClassifiedTask(item: ToDooItem) {
  const target = matrixGroups.value.find(zone => zone.items.some(row => row.key === item.key));
  if (target) chosenQuadrant.value = target.tone;
}
function select(id: string) {
  state.selectedIds = state.selectedIds.includes(id)
    ? state.selectedIds.filter((v) => v !== id)
    : [...state.selectedIds, id];
}
function active(item: ToDooItem) {
  return (
    state.selectedTaskId === item.task.id &&
    (item.occurrence?.id || '') === state.selectedOccurrenceId
  );
}
async function changeStatus(
  item: ToDooItem,
  status: NonNullable<ToDooItem['occurrence']>['status'],
) {
  if (!item.occurrence) return;
  return props.model.queueToggle(item.occurrence, status === 'done', async () => {
    if (!(await guardToDooTaskAction(props.model, [item.task.id], confirmAction))) return;
    item = items.value.find((entry) => entry.task.id === item.task.id && entry.occurrence?.id === item.occurrence?.id) || item;
    const children = status === 'done' ? await props.model.statusChildCount(item.task.id) : 0;
    if (children === null) return;
    if (
      status === 'done' &&
      children &&
      !(await confirmAction(`这个任务有 ${children} 个子任务，是否一并完成？`))
    )
      return;
    if (item.occurrence) await props.model.setStatus(item.occurrence.id, status, status === 'done' && children > 0);
  });
}
function complete(item: ToDooItem) {
  return changeStatus(item, item.status === 'done' ? 'todo' : 'done');
}
const createContext = computed<ToDooCreateSeed>(() => ({
  initialStatus: 'todo',
  priority: 'none',
  tagIds: [],
  planDate: '',
  ...(activeListId.value ? { listId: activeListId.value } : {}),
  ...(['today', 'upcoming'].includes(builtin.value) ? { planDate: today.value } : {}),
  ...(state.filter.tagIds?.length ? { tagIds: [...state.filter.tagIds] } : {}),
  ...(state.filter.priorities?.length === 1 ? { priority: state.filter.priorities[0] } : {}),
}));
function createInColumn(id: string) {
  const seed: ToDooCreateSeed = { ...createContext.value };
  if (boardBy.value === 'status')
    seed.initialStatus = id as NonNullable<ToDooItem['occurrence']>['status'];
  if (boardBy.value === 'list') seed.listId = id || null;
  if (boardBy.value === 'priority') seed.priority = id as ToDooItem['task']['priority'];
  if (boardBy.value === 'tag') seed.tagIds = id ? [...new Set([...(seed.tagIds || []), id])] : [];
  emit(
    'create',
    undefined,
    boardBy.value === 'section' && activeListId.value ? id || null : undefined,
    seed,
  );
}
async function filterChanged() {
  await props.model.load({ ...state.query, cursor: undefined, filter: { ...state.filter } });
}
function toggleTree(id: string) {
  collapsed.value = collapsed.value.includes(id)
    ? collapsed.value.filter((v) => v !== id)
    : [...collapsed.value, id];
}
function drag(event: DragEvent, item: ToDooItem) {
  event.dataTransfer?.setData('application/x-to-doo-item', item.key);
}
async function drop(event: DragEvent, column: string) {
  event.preventDefault();
  const item = items.value.find(
    (i) => i.key === event.dataTransfer?.getData('application/x-to-doo-item'),
  );
  if (item) await moveToColumn(item, column);
}
async function moveToColumn(item: ToDooItem, column: string) {
  if (state.busy || state.pendingMutation || inColumn(item, column)) return;
  const mode = boardBy.value;
  if (boardBy.value === 'status') {
    if (!item.occurrence) return;
    await changeStatus(item, column as typeof item.occurrence.status);
  } else {
    if (!(await guardToDooTaskAction(props.model, [item.task.id], confirmAction))) return;
    if (mode !== boardBy.value || !columns.value.some(c => c.id === column)) return;
    const current = items.value.find((entry) => entry.key === item.key);
    if (!current) return;
    item = current;
    const patch =
      boardBy.value === 'priority'
        ? { priority: column as typeof item.task.priority }
        : boardBy.value === 'section'
          ? { sectionId: column || null }
          : boardBy.value === 'tag'
            ? { tagIds: column ? [...new Set([...item.task.tagIds, column])] : [] }
            : undefined;
    await props.model.execute({
      action: 'batch_tasks',
      payload: {
        ids: [item.task.id],
        expectedRevisions: { [item.task.id]: item.task.revision },
        operation: boardBy.value === 'list' ? 'move' : 'patch',
        ...(patch ? { patch } : {}),
        ...(boardBy.value === 'list' ? { listId: column || null } : {}),
        includeDescendants: true,
      },
    });
  }
  const destination = boardGroups.value.findIndex(group => group.id === column &&
    group.items.some(card => card.item.key === item.key));
  if (mode === boardBy.value && singleColumn.value && destination >= 0)
    void nextTick(() => setColumn(destination));
}
function urgent(item: ToDooItem) {
  if (item.task.urgentOverride !== null) return item.task.urgentOverride;
  if (!item.occurrence?.due) return false;
  const due = item.occurrence.due;
  const deadline = toDooDateTimeMillis(
    { ...due, time: due.time || '23:59' },
    state.snapshot?.settings.timeZone,
  );
  return (
    deadline <= Date.now() + (state.snapshot?.settings.urgentHours || 48) * 3600000
  );
}
async function dropQuadrant(event: DragEvent, index: number) {
  event.preventDefault();
  const item = items.value.find(
    (i) => i.key === event.dataTransfer?.getData('application/x-to-doo-item'),
  );
  if (item) await setQuadrant(item, index);
}
async function setQuadrant(item: ToDooItem, index: number) {
  if (!(await guardToDooTaskAction(props.model, [item.task.id], confirmAction, { includeDescendants: false }))) return;
  const task = state.snapshot?.tasks.find((entry) => entry.id === item.task.id);
  if (!task) return;
  const saved = await props.model.execute({
    action: 'update_task',
    payload: {
      id: item.task.id,
      expectedRevision: task.revision,
      patch: { importance: index < 2 ? 'important' : 'normal', urgentOverride: index % 2 === 0 },
    },
  });
  if (saved) followClassifiedTask(item);
}
async function resetQuadrant(item: ToDooItem) {
  if (!(await guardToDooTaskAction(props.model, [item.task.id], confirmAction, { includeDescendants: false }))) return;
  const task = state.snapshot?.tasks.find((entry) => entry.id === item.task.id);
  if (task && await props.model.execute({ action: 'update_task', payload: { id: task.id, expectedRevision: task.revision, patch: { urgentOverride: null } } }))
    followClassifiedTask(item);
}
async function bulk(
  operation:
    | 'complete'
    | 'cancel'
    | 'copy'
    | 'delete'
    | 'restore'
    | 'move'
    | 'archive'
    | 'priority',
) {
  const selection = [...state.selectedIds].sort().join('\n');
  if (!(await guardToDooTaskAction(props.model, [...state.selectedIds], confirmAction, {
    current: () => [...state.selectedIds].sort().join('\n') === selection,
  }))) return;
  if (
    operation === 'delete' &&
    !(await confirmAction(`将选中的 ${state.selectedIds.length} 项及其子任务移入回收站？`))
  )
    return;
  if (operation === 'delete' && [...state.selectedIds].sort().join('\n') !== selection) return;
  await props.model.batch(
    operation === 'archive' || operation === 'priority' ? 'patch' : operation,
    operation === 'move'
      ? { listId: bulkList.value || null }
      : operation === 'archive'
        ? { patch: { archivedAt: new Date().toISOString() } }
        : operation === 'priority'
          ? { patch: { priority: bulkPriority.value } }
          : {},
  );
}
async function bulkDue() {
  const selection = [...state.selectedIds].sort().join('\n');
  if (!(await guardToDooTaskAction(props.model, [...state.selectedIds], confirmAction, {
    includeDescendants: false,
    current: () => [...state.selectedIds].sort().join('\n') === selection,
  }))) return;
  const occurrences =
    state.snapshot?.occurrences.filter(
      (o) => state.selectedIds.includes(o.taskId) && !o.deletedAt,
    ) || [];
  if (!occurrences.length) return;
  await props.model.execute(
    {
      action: 'import_entities',
      payload: {
        entities: occurrences.map((o) => ({
          kind: 'occurrence' as const,
          entity: {
            ...o,
            due: bulkDate.value
              ? o.due
                ? { ...o.due, date: bulkDate.value }
                : { date: bulkDate.value, time: null, timeZone: state.snapshot!.settings.timeZone }
              : null,
          },
          expectedRevision: o.revision,
        })),
      },
    },
    '截止日期已批量保存',
  );
}
async function indent(outdent = false) {
  const selection = [...state.selectedIds].sort().join('\n');
  if (!(await guardToDooTaskAction(props.model, [...state.selectedIds], confirmAction, {
    current: () => [...state.selectedIds].sort().join('\n') === selection,
  }))) return;
  const id = state.selectedIds[0],
    task = state.snapshot?.tasks.find((t) => t.id === id);
  if (!task) return;
  const parent = state.snapshot?.tasks.find((t) => t.id === task.parentTaskId);
  const previous = visibleItems.value[visibleItems.value.findIndex((i) => i.task.id === id) - 1];
  await props.model.batch('move', {
    parentTaskId: outdent ? parent?.parentTaskId || null : previous?.task.id || null,
  });
}
async function reorderBefore(event: DragEvent, target: ToDooItem) {
  event.preventDefault();
  const moved = items.value.find(
    (i) => i.key === event.dataTransfer?.getData('application/x-to-doo-item'),
  );
  if (!moved || moved.task.id === target.task.id) return;
  await reorder(moved, target);
}
async function reorder(moved: ToDooItem, target: ToDooItem) {
  const affected = items.value.filter((item) => item.task.parentTaskId === target.task.parentTaskId && item.task.listId === target.task.listId).map((item) => item.task.id);
  if (!(await guardToDooTaskAction(props.model, affected, confirmAction, { includeDescendants: false }))) return;
  moved = items.value.find((item) => item.task.id === moved.task.id) || moved;
  target = items.value.find((item) => item.task.id === target.task.id) || target;
  if (
    moved.task.parentTaskId !== target.task.parentTaskId ||
    moved.task.listId !== target.task.listId
  ) {
    state.error = '请先将任务移动到同一父项与清单后排序';
    return;
  }
  const siblings = [
    ...new Map(
      items.value
        .filter(
          (i) =>
            i.task.parentTaskId === target.task.parentTaskId &&
            i.task.listId === target.task.listId,
        )
        .map((i) => [i.task.id, i.task]),
    ).values(),
  ].filter((t) => t.id !== moved.task.id);
  siblings.splice(
    Math.max(
      0,
      siblings.findIndex((t) => t.id === target.task.id),
    ),
    0,
    moved.task,
  );
  await props.model.execute(
    {
      action: 'import_entities',
      payload: {
        entities: siblings.map((t, index) => ({
          kind: 'task' as const,
          entity: { ...t, orderKey: 'a' + String(index).padStart(8, '0') },
          expectedRevision: t.revision,
        })),
      },
    },
    '任务顺序已保存',
  );
}
async function reorderStep(item: ToDooItem | undefined, delta: number) {
  if (!item) return;
  const siblings = [
    ...new Map(
      items.value
        .filter(
          (i) =>
            i.task.parentTaskId === item.task.parentTaskId && i.task.listId === item.task.listId,
        )
        .map((i) => [i.task.id, i]),
    ).values(),
  ];
  const index = siblings.findIndex((i) => i.task.id === item.task.id),
    target = siblings[index + delta];
  if (!target) return;
  if (delta < 0) await reorder(item, target);
  else await reorder(target, item);
}
async function applyView(view: NonNullable<typeof state.snapshot>['views'][number]) {
  state.filter = JSON.parse(JSON.stringify(view.filter));
  state.sort = view.sort;
  await props.model.load({
    ...state.query,
    view: view.mode,
    filter: state.filter,
    cursor: undefined,
  });
  emit('navigate', view.mode);
}
function saveView() {
  emit('edit', 'view', undefined, {
    filter: JSON.parse(JSON.stringify(state.filter)),
    mode: props.section,
    sort: state.sort,
  });
}
</script>
<template>
  <div v-if="section === 'overview'" class="todo-goal-overview">
    <ToDooTaskOverviewSummary :model="model" />
    <div
      v-if="
        state.filter.query ||
        state.filter.group ||
        state.filter.statuses?.length ||
        state.filter.tagIds?.length
      "
      class="todo-panel-footer todo-top-gap"
    >
      <span>当前行动按已选条件显示</span>
      <AButton
        type="link"
        @click="
          state.filter = {};
          model.load({ ...state.query, filter: {}, cursor: undefined });
        "
        >清除筛选</AButton
      >
    </div>
    <section class="todo-panel todo-overview-today" aria-label="今日行动">
      <div class="todo-panel-header">
        <h2>
          今天的行动 <small>· {{ todayItems.length }} 项待办</small>
        </h2>
        <AButton
          class="todo-icon-button"
          html-type="button"
          aria-label="新建今日行动"
          @click="emit('create', undefined, undefined, { ...createContext, planDate: today })"
          type="text"
          ><ToDooIcon name="plus" :size="18"
        /></AButton>
      </div>
      <div class="todo-overview-action-list" @keydown="moveRowFocus">
        <ToDooTaskRow :toggles="state.toggles"
          row-context-actions
          list-navigation
          :display-fields="displayFields"
          v-for="item in todayItems.slice(0, 12)"
          :key="item.key"
          :item="item"
          :parent-title="overviewParentTitle(item)"
          :active="active(item)"
          :today="today"
          :time-zone="state.snapshot?.settings.timeZone"
          :style="{ '--depth': 0, '--task-list-color': item.list?.color || 'var(--todo-accent)' }"
          @open="emit('open', $event)"
          @complete="complete"
          @child="emit('create', $event)"
          ><template #actions
            ><ToDooTaskMenu
              @focus-task="emit('focusTask', $event)"
              :model="model"
              :item="item"
              @open="emit('open', $event)"
              @child="emit('create', $event)"
              @edit="(kind, entity, seed) => emit('edit', kind, entity, seed)" /></template
        ></ToDooTaskRow>
      </div>
      <AEmpty v-if="!todayItems.length" class="todo-empty todo-overview-empty">
        <template #image
          ><span class="todo-overview-empty-icon"><ToDooIcon name="today" :size="28" /></span
        ></template>
        <template #description><p>今天还没有安排，留一点时间给重要的事。</p></template>
        <AButton
          type="default"
          @click="emit('create', undefined, undefined, { ...createContext, planDate: today })"
          >添加一个行动</AButton
        >
      </AEmpty>
      <div v-if="todayItems.length > 12" class="todo-panel-footer">
        <AButton type="link" @click="emit('quick-filter', 'today')"
          >查看全部 {{ todayItems.length }} 项今日行动 →</AButton
        >
      </div>
    </section>
    <section class="todo-overview-goals" aria-label="我的目标">
      <div class="todo-section-title todo-goals-heading">
        <h2>我的目标</h2>
      </div>
      <div class="todo-goals" :class="{ 'has-single-goal': goals.length === 1 }">
        <ACard v-for="goal in goals" :key="goal.id" class="todo-goal" role="article">
          <header class="todo-goal-header">
            <span class="todo-goal-icon"><ToDooListIcon :list="goal" :size="24" /></span>
            <div class="todo-goal-copy">
              <AButton
                class="todo-goal-name"
                html-type="button"
                type="text"
                @click="emit('list', goal.id)"
                >{{ goal.name }}</AButton
              >
              <p v-if="goal.description || goal.criteria">
                {{ goal.description || goal.criteria }}
              </p>
            </div>
            <ATag
              :bordered="false"
              class="todo-goal-state"
              :class="{
                'is-complete':
                  !!state.snapshot?.statistics.byList[goal.id]?.total &&
                  state.snapshot.statistics.byList[goal.id].completed >=
                    state.snapshot.statistics.byList[goal.id].total,
              }"
            >
              {{
                !state.snapshot?.statistics.byList[goal.id]?.total
                  ? '未开始'
                  : state.snapshot.statistics.byList[goal.id].completed >=
                      state.snapshot.statistics.byList[goal.id].total
                    ? '已完成'
                    : '进行中'
              }}
            </ATag>
            <AButton
              class="todo-icon-button todo-goal-edit"
              html-type="button"
              :aria-label="'编辑 ' + goal.name"
              type="text"
              @click="emit('edit', 'list', goal)"
              ><ToDooIcon name="more" :size="16"
            /></AButton>
          </header>
          <div v-if="state.snapshot?.statistics.byList[goal.id]?.total" class="todo-goal-progress">
            <span class="todo-goal-fraction"
              >{{ state.snapshot.statistics.byList[goal.id].completed }} /
              {{ state.snapshot.statistics.byList[goal.id].total }}</span
            >
            <AProgress
              :aria-label="goal.name + '完成进度'"
              :aria-valuenow="
                Math.round(
                  (state.snapshot.statistics.byList[goal.id].completed /
                    state.snapshot.statistics.byList[goal.id].total) *
                    100,
                )
              "
              :aria-valuemin="0"
              :aria-valuemax="100"
              :percent="
                Math.round(
                  (state.snapshot.statistics.byList[goal.id].completed /
                    state.snapshot.statistics.byList[goal.id].total) *
                    100,
                )
              "
              :show-info="false"
              :stroke-width="8"
              stroke-color="var(--todo-accent)"
              trail-color="var(--todo-soft)"
              status="normal"
            />
            <span class="todo-goal-percentage"
              >{{
                Math.round(
                  (state.snapshot.statistics.byList[goal.id].completed /
                    state.snapshot.statistics.byList[goal.id].total) *
                    100,
                )
              }}%</span
            >
          </div>
          <div v-else class="todo-goal-start">
            <span>还没有行动，先为目标迈出一步。</span>
            <AButton type="link" @click="emit('create', undefined, undefined, { listId: goal.id })"
              >＋ 添加行动</AButton
            >
          </div>
          <div v-if="goals.length === 1 && state.snapshot?.statistics.byList[goal.id]?.total" class="todo-goal-next">
            <span>下一步</span>
            <AButton
              v-if="nextGoalTask"
              type="link"
              :aria-label="'打开下一步行动 ' + nextGoalTask.title"
              @click="nextGoalTask && emit('open', nextGoalTask)"
            >{{ nextGoalTask.title }}</AButton>
            <AButton
              v-else-if="state.snapshot.statistics.byList[goal.id].completed < state.snapshot.statistics.byList[goal.id].total"
              type="link"
              @click="emit('list', goal.id)"
            >查看目标中的待办</AButton>
            <AButton
              v-else
              type="link"
              @click="emit('create', undefined, undefined, { listId: goal.id })"
            >＋ 添加行动</AButton>
          </div>
          <footer class="todo-goal-details">
            <span v-if="goal.goalDate"
              ><ToDooIcon name="calendar" :size="17" />目标日期：<time :datetime="goal.goalDate">{{
                goal.goalDate
              }}</time></span
            >
            <span v-else class="todo-muted"
              ><ToDooIcon name="calendar" :size="17" />未设置目标日期</span
            >
            <span v-if="goal.noteRefs.length">{{ goal.noteRefs.length }} 份资料</span>
          </footer>
        </ACard>
      </div>
      <AEmpty v-if="!goals.length" class="todo-panel todo-empty todo-overview-empty">
        <template #image
          ><span class="todo-overview-empty-icon"><ToDooIcon name="overview" :size="32" /></span
        ></template>
        <template #description
          ><h3>从一个想实现的目标开始</h3>
          <p>把目标拆成具体行动，让每一次完成都看得见。</p></template
        >
        <AButton
          class="todo-button todo-primary"
          type="primary"
          @click="emit('edit', 'list', undefined, { kind: 'goal' })"
          >创建第一个目标</AButton
        >
      </AEmpty>
    </section>
    <details
      v-if="ordinaryLists.length || materials.length || recentOutcomes.length"
      class="todo-overview-resources"
    >
      <summary>清单、资料与成果 <ToDooIcon name="chevron" :size="15" /></summary>
      <div class="todo-overview-context">
        <section class="todo-panel todo-overview-lists">
          <div class="todo-panel-header">
            <h2>清单</h2>
            <AButton
              html-type="button"
              type="text"
              class="todo-icon-button"
              aria-label="新建清单"
              @click="emit('edit', 'list', undefined, { kind: 'list' })"
              >＋</AButton
            >
          </div>
          <div v-for="{ list, depth } in ordinaryListRows" :key="list.id" class="todo-overview-list"
            :data-list-id="list.id" :style="{ '--todo-overview-list-depth': depth }">
            <AButton
              html-type="button"
              type="text"
              class="todo-saved-row todo-text-button"
              @click="emit('list', list.id)"
            >
              <ToDooListIcon :list="list" :size="18" /><span
                >{{ list.name
                }}<small v-if="list.description || list.criteria">{{
                  list.description || list.criteria
                }}</small
                ><small v-if="list.goalDate || list.noteRefs.length"
                  ><span v-if="list.goalDate">{{ list.goalDate }}</span
                  ><span v-if="list.goalDate && list.noteRefs.length"> · </span
                  ><span v-if="list.noteRefs.length">{{ list.noteRefs.length }} 份资料</span></small
                ></span
              >
              <small v-if="state.snapshot?.statistics.byList[list.id]?.total"
                >{{ state.snapshot?.statistics.byList[list.id]?.total }} 项任务</small
              >
            </AButton>
            <AButton
              html-type="button"
              type="text"
              class="todo-icon-button"
              :aria-label="'编辑 ' + list.name"
              @click="emit('edit', 'list', list)"
              >⋯</AButton
            >
          </div>
          <div v-if="!lists.length" class="todo-empty">
            <p>为工作、学习和生活创建清单，把资料与行动放在一起。</p>
            <AButton
              html-type="button"
              type="link"
              @click="emit('edit', 'list', undefined, { kind: 'goal' })"
              >创建第一个目标</AButton
            >
          </div>
        </section>
        <section v-if="materials.length" class="todo-panel">
          <div class="todo-panel-header">
            <h2>正在使用的资料</h2>
            <span>▤</span>
          </div>
          <AButton
            v-for="m in materials"
            :key="m.title"
            html-type="button"
            class="todo-saved-row todo-text-button"
            @click="emit('open', m.task)"
            type="text"
          >
            <span
              >{{ m.title }}<small>{{ m.task.title }}</small></span
            ><span>↗</span>
          </AButton>
        </section>
        <section v-if="recentOutcomes.length" class="todo-panel">
          <div class="todo-panel-header"><h2>最近的成果</h2></div>
          <AButton
            v-for="o in recentOutcomes"
            :key="o.id"
            html-type="button"
            class="todo-saved-row todo-text-button"
            @click="emit('edit', 'outcome', o)"
            type="text"
          >
            {{ o.summary }}
          </AButton>
        </section>
      </div>
    </details>
  </div>
  <template v-else>
    <Teleport v-if="toolbarActive" :to="toolbarTarget || 'body'" :disabled="!toolbarTarget" defer>
    <ToDooPageToolbar
      class="todo-task-toolbar"
      :class="{ 'todo-task-list-toolbar': section === 'tasks' }"
      aria-label="任务视图与筛选"
    >

      <APopover v-model:open="toolsOpen" trigger="click" placement="bottomRight" overlay-class-name="todo-ant-popup todo-task-search-popup">
        <AButton ref="searchTrigger" type="text" @keydown.esc.stop.prevent="closePopup('search')" class="todo-task-tools-toggle todo-toolbar-tool" aria-label="搜索任务" title="搜索任务 (/)" aria-keyshortcuts="/" :aria-expanded="toolsOpen" :class="{ 'is-active': toolsOpen || state.filter.query }"><ToDooIcon name="search" :size="17" /><span class="todo-tool-label">搜索</span></AButton>
        <template #content><form ref="searchForm" class="todo-task-search-form" role="search" @submit.prevent="filterChanged" @keydown.esc.stop.prevent="closePopup('search')">
          <label>搜索任务<AInput v-model:value="state.filter.query" :placeholder="searchPlaceholder" aria-label="搜索任务" allow-clear /></label>
          <div class="todo-actions"><AButton html-type="submit" type="primary" aria-label="执行搜索">搜索</AButton><AButton v-if="canSearchAll" type="link" @click="emit('search-all'); closePopup('search')">在所有任务中搜索</AButton><AButton v-if="state.filter.query" type="text" @click="state.filter.query = ''; filterChanged()">清除搜索</AButton><AButton type="text" @click="closePopup('search')">关闭</AButton></div>
        </form></template>
      </APopover>
      <APopover v-model:open="filterOpen" trigger="click" placement="bottomRight" overlay-class-name="todo-ant-popup todo-task-filter-popup">
        <AButton ref="filterTrigger" html-type="button" @keydown.esc.stop.prevent="closePopup('filter')" class="todo-filter-toggle todo-toolbar-tool" :class="{ 'is-active': filterOpen || filterCount }" :aria-label="filterCount ? '筛选 (' + filterCount + ')' : '筛选'" title="筛选" :aria-expanded="filterOpen" type="text"><ToDooIcon name="filter" :size="17" /><span class="todo-tool-label">筛选</span><small v-if="filterCount">{{ filterCount }}</small></AButton>
        <template #content><form class="todo-task-filter-form" @submit.prevent="filterChanged" @keydown.esc.stop.prevent="closePopup('filter')">
          <label>优先级<ToDooTaskValueSelect kind="priority" :value="state.filter.priorities?.length === 1 ? state.filter.priorities[0] : ''" empty-label="全部优先级" aria-label="筛选优先级" @change="state.filter.priorities = $event ? [$event as 'none' | 'low' | 'normal' | 'high'] : []; filterChanged()" /></label>
          <label>标签<ToDooSelect :value="state.filter.tagIds?.[0] || ''" aria-label="筛选标签" @change="state.filter.tagIds = $event ? [$event] : []; filterChanged()"><option value="">全部标签</option><option v-for="tag in state.snapshot?.tags.filter((t) => !t.deletedAt)" :key="tag.id" :value="tag.id">{{ tag.name }}</option></ToDooSelect></label>
          <div class="todo-actions"><AButton @click="openAdvancedFilters">更多筛选条件</AButton><AButton type="link" @click="emit('clear-filters')">清除筛选</AButton><AButton type="text" @click="closePopup('filter')">关闭</AButton></div>
        </form></template>
      </APopover>
      <APopover v-model:open="displayOpen" trigger="click" placement="bottomRight" overlay-class-name="todo-ant-popup todo-task-display-popup">
        <AButton ref="displayTrigger" type="text" @keydown.esc.stop.prevent="closePopup('display')" class="todo-toolbar-tool todo-display-tool" :class="{ 'is-active': displayOpen }" aria-label="任务显示与管理" title="任务显示与管理" :aria-expanded="displayOpen"><ToDooIcon name="more" :size="19" /><span class="todo-tool-label">更多</span></AButton>
        <template #content><div class="todo-task-display-form" @keydown.esc.stop.prevent="closePopup('display')">
          <div class="todo-task-display-heading"><ToDooIcon name="settings" :size="19" /><div><strong>显示与管理</strong><span>调整当前任务视图</span></div></div>
          <div class="todo-task-display-options"><label>展示方式      <ToDooSelect
        class="todo-view-picker"
        aria-label="任务展示方式"
        :value="section"
        :show-search="false"
        :options="viewOptions"
        @change="chooseView"
      /></label>
          <label>排序<ToDooSelect v-model="state.sort" aria-label="任务排序"><option value="manual">手动顺序</option><option value="due">截止日期</option><option value="priority">优先级</option><option value="created">最近创建</option><option value="title">标题</option></ToDooSelect></label>
          <label v-if="section === 'board'">分组<ToDooSelect v-model="boardBy" aria-label="看板分组"><option value="status">按状态</option><option value="list">按清单</option><option value="priority">按优先级</option><option value="section">按分组</option><option value="tag">按标签</option></ToDooSelect></label>
          <label>密度<ToDooSelect :value="density" aria-label="任务密度" @change="emit('update:density', $event as 'comfortable' | 'compact')"><option value="comfortable">舒适</option><option value="compact">紧凑</option></ToDooSelect></label>
          <ACheckbox v-model:checked="showCompleted" class="todo-display-completed">显示已完成任务</ACheckbox>
          <fieldset class="todo-task-display-fields" aria-label="任务行显示字段">
            <legend>显示字段</legend>
            <ACheckbox v-for="field in displayFieldOptions" :key="field.key" :checked="displayFields[field.key]" @change="setDisplayField(field.key, $event.target.checked)">{{ field.label }}</ACheckbox>
          </fieldset>
          <div v-if="state.snapshot?.views.some((v) => !v.deletedAt)" class="todo-saved-views"><span>保存的视图</span><div v-for="v in state.snapshot.views.filter((v) => !v.deletedAt)" :key="v.id" class="todo-actions"><AButton type="link" @click="applyView(v); closePopup('display')">{{ v.name }}</AButton><AButton type="text" :aria-label="'编辑视图 ' + v.name" @click="emit('edit', 'view', v)">⋯</AButton></div></div>
          <div class="todo-task-management-options"><h3 class="todo-task-display-section-label">任务管理</h3><AMenu :selectable="false" trigger-sub-menu-action="click" aria-label="任务管理" @click="displayOpen = false">
        <AMenuItem key="select" @click="selecting = !selecting; state.selectedIds = []">{{ selecting ? '结束多选' : '选择任务' }}</AMenuItem>
        <ASubMenu key="organize" title="组织清单"><AMenuItem v-if="scopeListId" key="edit-list" @click="emit('edit', 'list', lists.find((l) => l.id === scopeListId))">编辑当前清单</AMenuItem><AMenuItem v-if="scopeListId" key="list-habits" @click="emit('habits', scopeListId)">清单习惯</AMenuItem><AMenuItem key="section" @click="newSection">新建分组</AMenuItem><AMenuItem key="tag" @click="emit('edit', 'tag')">新建标签</AMenuItem></ASubMenu>
        <ASubMenu key="templates" title="模板"><AMenuItem v-if="state.snapshot?.templates.some((t) => !t.deletedAt)" key="apply-template" @click="templatesOpen = true">从模板新建</AMenuItem><AMenuItem key="new-template" @click="emit('edit', 'template')">新建模板</AMenuItem></ASubMenu>
      </AMenu></div>
          </div>
          <div class="todo-actions todo-task-display-footer"><AButton @click="saveView(); displayOpen = false">保存当前视图</AButton><AButton type="text" @click="closePopup('display')">关闭</AButton></div>
        </div></template>
      </APopover>

    </ToDooPageToolbar>
    </Teleport>
    <AModal v-model:open="templatesOpen" title="从模板新建" :footer="null" wrap-class-name="todo-ant-modal todo-template-picker-modal">
      <AAlert v-if="state.error" type="error" :message="state.error" show-icon />
      <div class="todo-template-picker">
        <div
          v-for="t in state.snapshot?.templates.filter((t) => !t.deletedAt)"
          :key="t.id"
          class="todo-template-option"
        >
          <AButton
            class="todo-link todo-template-option-name"
            html-type="button"
            :disabled="state.busy || !!state.pendingMutation"
            @click="applyTemplate(t.id)"
            type="link"
          >
            {{ t.name }}</AButton
          ><AButton
            class="todo-icon-button"
            html-type="button"
            :aria-label="'编辑模板 ' + t.name"
            @click="emit('edit', 'template', t)"
            type="text"
          >
            <ToDooIcon name="more" :size="18" />
          </AButton>
        </div>
      </div>
    </AModal>
    <AModal v-model:open="advancedFilters" title="高级筛选" :width="640" :destroy-on-close="true" wrap-class-name="todo-ant-modal todo-advanced-filter-modal">
      <ToDooFilterGroup v-model="advancedDraft" :model="model" />
      <template #footer><div class="todo-actions todo-filter-dialog-actions"><AButton type="primary" @click="applyAdvancedFilters">应用条件组</AButton><AButton @click="advancedFilters = false">取消</AButton><AButton type="link" @click="delete state.filter.group; advancedFilters = false; filterChanged()">清除条件组</AButton></div></template>
    </AModal>
    <div v-if="selecting" class="todo-batch">
      <label class="todo-checkbox"
        ><ACheckbox
          :checked="
            !!items.length && state.selectedIds.length === new Set(items.map((i) => i.task.id)).size
          "
          @change="
            state.selectedIds = ($event.target as HTMLInputElement).checked
              ? [...new Set(items.map((i) => i.task.id))]
              : []
          "
        />选择当前结果</label
      ><span>{{ state.selectedIds.length }} 项</span
      ><template v-if="state.selectedIds.length"
        ><AButton
          class="todo-button todo-primary"
          html-type="button"
          @click="emit('bulk')"
          type="primary"
        >
          批量编辑字段</AButton
        ><AButton
          class="todo-button"
          html-type="button"
          :disabled="state.busy"
          @click="bulk('complete')"
          type="default"
        >
          完成整棵子树
        </AButton>
        <ToDooDisclosure class="todo-batch-more">
          <template #header><span>更多批量操作</span></template>
          <div class="todo-batch-more-content">
            <AButton
              class="todo-button"
              html-type="button"
              :disabled="state.busy"
              @click="bulk('copy')"
              type="default"
            >
              复制</AButton
            ><AButton
              class="todo-button"
              html-type="button"
              :disabled="state.busy"
              @click="bulk('cancel')"
              type="default"
            >
              取消</AButton
            ><AButton
              class="todo-button"
              html-type="button"
              :disabled="state.busy"
              @click="bulk('archive')"
              type="default"
            >
              归档</AButton
            ><AButton
              class="todo-button todo-danger"
              html-type="button"
              :disabled="state.busy"
              @click="bulk('delete')"
              type="default"
              danger
            >
              删除</AButton
            ><AButton
              v-if="builtin === 'trash'"
              class="todo-button"
              html-type="button"
              :disabled="state.busy"
              @click="bulk('restore')"
              type="default"
            >
              恢复</AButton
            ><ToDooListTreeSelect v-model="bulkList" :model="model" :allow-create="false" aria-label="移动到清单" />
            <AButton
              class="todo-button"
              html-type="button"
              :disabled="state.busy"
              @click="bulk('move')"
              type="default"
            >
              移动到</AButton
            ><ToDooTaskValueSelect kind="priority" :value="bulkPriority" aria-label="批量优先级" @change="bulkPriority = $event as 'none' | 'low' | 'normal' | 'high'" />
            <AButton
              class="todo-button"
              html-type="button"
              @click="bulk('priority')"
              type="default"
              >设置优先级</AButton
            ><ToDooDateField v-model="bulkDate" type="date" aria-label="批量截止日期" /><AButton
              class="todo-button"
              html-type="button"
              @click="bulkDue"
              type="default"
            >
              设置截止</AButton
            ><AButton
              class="todo-button"
              html-type="button"
              @click="
                reorderStep(
                  items.find((i) => i.task.id === state.selectedIds[0]),
                  -1,
                )
              "
              type="default"
            >
              上移首项</AButton
            ><AButton
              class="todo-button"
              html-type="button"
              @click="
                reorderStep(
                  items.find((i) => i.task.id === state.selectedIds[0]),
                  1,
                )
              "
              type="default"
            >
              下移首项</AButton
            ><AButton class="todo-button" html-type="button" @click="indent()" type="default"
              >缩进</AButton
            ><AButton class="todo-button" html-type="button" @click="indent(true)" type="default"
              >提升</AButton
            >
          </div>
        </ToDooDisclosure></template
      >
    </div>
    <div
      v-if="!creating && !['done', 'archived', 'trash'].includes(builtin)"
      class="todo-task-list-capture"
    >
      <ToDooQuickAdd
        ref="quickAdd"
        :model="model"
        :current-date="today"
        :list-id="state.filter.listIds?.[0]"
        :default-date="builtin === 'today' || builtin === 'upcoming' ? today : undefined"
        :seed="createContext"
        @expand="emit('create')"
        @created="emit('task-created', $event)"
      />
    </div>
    <ToDooTodayFilters
      v-if="section === 'tasks' && builtin === 'today' && !scopeListId && !filterCount &&
        !creating && !selecting && items.length"
      :items="items"
      :today="today"
      :now="now ?? Date.now()"
      :zone="state.snapshot?.settings.timeZone ?? 'UTC'"
      :partial="partialDay"
      :disabled="state.busy || state.loading || !!state.pendingMutation"
      @filter="emit('day-filter', $event)"
    />
    <div v-if="section === 'tasks'" ref="taskListPanel" class="todo-panel todo-tree todo-task-list-panel" role="region" :aria-label="taskListTitle" @keydown="moveRowFocus">

      <section v-for="group in windowed" :key="group.id" class="todo-task-group">
        <header v-if="group.showHeader" class="todo-task-group-heading">
          <AButton
            type="text"
            class="todo-group-toggle"
            :aria-label="(groupCollapsed(group.id) ? '展开分组 ' : '折叠分组 ') + group.name"
            :aria-expanded="!groupCollapsed(group.id)"
            @click="toggleGroup(group.id)"
          >
            <ToDooIcon name="chevron" :size="14" class="todo-outline-chevron" />
            <h2>{{ group.name }}</h2>
            <small>{{ group.items.length }}</small>
          </AButton>
          <div class="todo-actions">
            <AButton
              type="text"
              class="todo-icon-button"
              :aria-label="'添加任务到分组 ' + group.name"
              @click="emit('create', undefined, group.section?.id ?? null)"
              ><ToDooIcon name="plus" :size="15"
            /></AButton>
            <ToDooTaskGroupMenu
              v-if="group.section"
              :model="model"
              :section="group.section"
              @edit="(kind, entity, seed) => emit('edit', kind, entity, seed)"
            />
          </div>
        </header>
        <div v-if="!groupCollapsed(group.id)">
          <div v-for="block in group.blocks" :key="block.key" v-task-block="block.key"
            :style="block.show ? undefined : { height: block.height + 'px' }">
            <ToDooTaskMenu
              @focus-task="emit('focusTask', $event)"
              v-for="item in block.show ? block.items : []"
              :key="item.key"
              :model="model"
              :item="item"
              context-menu
              @open="emit('open', $event)"
              @child="emit('create', $event)"
              @edit="(kind, entity, seed) => emit('edit', kind, entity, seed)"
            >
              <div
                class="todo-tree-row"
                draggable="true"
                @dragstart="drag($event, item)"
                @dragover.prevent
                @drop="reorderBefore($event, item)"
                @keydown="reorderByKey($event, item)"
              >
                <AButton
                  v-if="taskIndex.parents.has(item.task.id)"
                  html-type="button"
                  class="todo-collapse"
                  :aria-label="(collapsed.includes(item.task.id) ? '展开 ' : '折叠 ') + item.title"
                  :aria-expanded="!collapsed.includes(item.task.id)"
                  @click="toggleTree(item.task.id)"
                  type="text"
                  ><ToDooIcon name="chevron" :size="14" class="todo-outline-chevron" /></AButton
                >
                <ToDooTaskRow :toggles="state.toggles"
                  list-navigation
                  :now="now"
                  :display-fields="displayFields"
                  :item="item"
                  :hide-list="!!state.filter.listIds?.length"
                  :style="{ '--task-list-color': item.list?.color || 'var(--todo-accent)' }"
                  :today="today"
                  :time-zone="state.snapshot?.settings.timeZone"
                  :active="active(item)"
                  :selecting="selecting"
                  :read-only="builtin === 'trash' || builtin === 'archived'"
                  :selected="state.selectedIds.includes(item.task.id)"
                  @open="emit('open', $event)"
                  @complete="complete"
                  @select="select"
                  @child="emit('create', $event)"
                >
                  <template #actions
                    ><ToDooTaskMenu
                      @focus-task="emit('focusTask', $event)"
                      :model="model"
                      :item="item"
                      @open="emit('open', $event)"
                      @child="emit('create', $event)"
                      @edit="(kind, entity, seed) => emit('edit', kind, entity, seed)"
                  /></template>
                </ToDooTaskRow>
              </div>
            </ToDooTaskMenu>
          </div>
          <AButton
            v-if="!group.items.length && group.showHeader"
            type="link"
            class="todo-link todo-group-empty"
            @click="emit('create', undefined, group.section?.id ?? null)"
            >＋ 添加任务</AButton
          >
        </div>
      </section>
      <div v-if="!items.length" class="todo-empty">
        <span class="todo-empty-check" aria-hidden="true"
          ><ToDooIcon :name="filterCount ? 'search' : toDooTaskScopeIcon(builtin, scopeListId)" :size="24"
        /></span>
        <h2>{{ emptyTitle }}</h2>
        <AButton
          v-if="!filterCount && builtin === 'today' && !partialDay"
          type="link"
          @click="emit('quick-filter', 'upcoming')"
        >查看近七天<ToDooIcon name="chevron" :size="15" /></AButton>
        <AButton v-if="canSearchAll && !toolsOpen" type="default" @click="emit('search-all')"
          >在所有任务中搜索</AButton
        >
        <AButton
          v-if="filterCount"
          class="todo-button"
          html-type="button"
          @click="emit('clear-filters')"
          type="default"
        >
          清除筛选
        </AButton>
      </div>

    </div>
    <template v-else-if="section === 'board'">
      <nav ref="boardNavigation" class="todo-task-jumps todo-board-jumps" :data-grouping="boardBy" aria-label="看板列概览">
        <AButton
          v-for="(column, index) in boardWindows"
          :key="column.id"
          type="text"
          :aria-current="singleColumn && index === currentColumn ? 'true' : undefined"
          :aria-controls="'todo-board-' + boardBy + '-' + column.id"
          @click="setColumn(index)"
          @dragover.prevent
          @drop="drop($event, column.id)"
          ><ToDooTaskValueLabel v-if="boardBy === 'status' || boardBy === 'priority'" :kind="boardBy" :value="column.id" /><template v-else><ToDooListIcon v-if="boardBy === 'list' && listById.has(column.id)" :list="listById.get(column.id)!" :size="16" />{{ column.name }}</template> {{ column.count }}</AButton
        >
      </nav>
      <div ref="boardRoot" class="todo-board" :class="{ 'is-single': singleColumn }"
        role="region" aria-label="任务看板" tabindex="0" @scroll.passive="trackColumn">
        <section
          v-for="(column, index) in boardWindows"
          :key="column.id"
          class="todo-board-column"
          :id="'todo-board-' + boardBy + '-' + column.id"
          :class="[boardBy === 'priority' ? 'todo-priority-' + column.id : undefined,
            { 'board-empty': !column.count, 'board-current': index === currentColumn }]"
          @dragover.prevent
          @drop="drop($event, column.id)"
        >
          <div class="todo-board-column-heading">
            <h2><ToDooTaskValueLabel v-if="boardBy === 'status' || boardBy === 'priority'" :kind="boardBy" :value="column.id" /><ToDooListIcon v-else-if="boardBy === 'list' && listById.has(column.id)" :list="listById.get(column.id)!" :size="18" /><ToDooIcon v-else-if="boardBy === 'list'" name="inbox" :size="18" /><template v-if="boardBy !== 'status' && boardBy !== 'priority'">{{ column.name }}</template></h2>
            <small>{{ column.count }}</small>
            <ToDooTaskGroupMenu
              v-if="boardBy === 'section' && columnSection(column.id)"
              :model="model"
              :section="columnSection(column.id)!"
              @edit="(kind, entity, seed) => emit('edit', kind, entity, seed)"
            />
          </div>
          <div v-for="block in column.blocks" :key="block.key" v-board-block="block.key"
            class="todo-board-block" :style="block.show ? undefined : { height: block.height + 'px' }">
            <ToDooTaskMenu
              @focus-task="emit('focusTask', $event)"
              v-for="card in block.show ? block.items : []"
              :key="card.item.key"
              :model="model"
              :item="card.item"
              context-menu
              @open="emit('open', $event)"
              @child="emit('create', $event)"
              @edit="(kind, entity, seed) => emit('edit', kind, entity, seed)"
            >
              <article
                class="todo-board-card"
                :class="'todo-priority-' + card.item.task.priority"
                :aria-label="'任务 ' + card.item.title"
                draggable="true"
                @dragstart="drag($event, card.item)"
              >
                <ToDooTaskRow :toggles="state.toggles"
                  :display-fields="displayFields"
                  :item="card.item"
                  :active="active(card.item)"
                  :hide-list="!!activeListId || boardBy === 'list'"
                  :today="today"
                  :time-zone="state.snapshot?.settings.timeZone"
                  :selecting="selecting"
                  :selected="state.selectedIds.includes(card.item.task.id)"
                  @open="emit('open', $event)"
                  @complete="complete"
                  @select="select"
                  @child="emit('create', $event)"
                >
                  <template #actions
                    ><ToDooTaskMenu
                      @focus-task="emit('focusTask', $event)"
                      :model="model"
                      :item="card.item"
                      @open="emit('open', $event)"
                      @child="emit('create', $event)"
                      @edit="(kind, entity, seed) => emit('edit', kind, entity, seed)"
                    >
                      <template #additional>
                        <ASubMenu key="board-column" :title="boardBy === 'tag' ? '调整标签列' : '移到看板列'"
                          popup-class-name="todo-task-menu-popup todo-ant-popup"
                          :disabled="state.busy || !!state.pendingMutation || (boardBy === 'status' && !card.item.occurrence)">
                          <AMenuItem v-for="destination in columns" :key="'column-' + destination.id"
                            :disabled="inColumn(card.item,destination.id)" @click="moveToColumn(card.item,destination.id)">
                            {{ boardBy === 'tag' ? destination.id ? '添加标签 · ' : '清除全部标签 · ' : '' }}{{ destination.name }}
                          </AMenuItem>
                        </ASubMenu>
                      </template>
                    </ToDooTaskMenu>
                  </template>
                </ToDooTaskRow>
                <p v-if="card.item.task.description" class="todo-board-description">
                  {{ taskDescriptionExcerpt(card.item.task.description) }}
                </p>
                <div v-if="card.children.length" class="todo-board-children">
                  <div v-for="part in childBlocks.get(JSON.stringify([column.id, card.item.key]))"
                    :key="part.key" class="todo-child-block" v-child-block="part.key"
                    :style="part.show ? undefined : { height: part.height + 'px' }">
                    <ToDooTaskMenu
                      @focus-task="emit('focusTask', $event)"
                      v-for="child in part.show ? part.items : []"
                      :key="child.key"
                      :model="model"
                      :item="child"
                      context-menu
                      @open="emit('open', $event)"
                      @child="emit('create', $event)"
                      @edit="(kind, entity, seed) => emit('edit', kind, entity, seed)"
                      ><div
                        class="todo-board-subtask"
                        @contextmenu.stop
                        draggable="true"
                        @dragstart.stop="drag($event, child)"
                      >
                        <ToDooTaskRow :toggles="state.toggles"
                          :display-fields="displayFields"
                          :item="child"
                          :active="active(child)"
                          hide-list
                          :today="today"
                          :time-zone="state.snapshot?.settings.timeZone"
                          :selecting="selecting"
                          :selected="state.selectedIds.includes(child.task.id)"
                          @open="emit('open', $event)"
                          @complete="complete"
                          @select="select"
                          @child="emit('create', $event)"
                        >
                          <template #actions
                            ><ToDooTaskMenu
                              @focus-task="emit('focusTask', $event)"
                              :model="model"
                              :item="child"
                              @open="emit('open', $event)"
                              @child="emit('create', $event)"
                              @edit="(kind, entity, seed) => emit('edit', kind, entity, seed)"
                          /></template>
                        </ToDooTaskRow></div
                    ></ToDooTaskMenu>
                  </div>
                  <AButton
                    v-if="card.children.length > 3"
                    type="link"
                    class="todo-link"
                    @click="
                      expandedBoardCards = expandedBoardCards.includes(card.item.key)
                        ? expandedBoardCards.filter((key) => key !== card.item.key)
                        : [...expandedBoardCards, card.item.key]
                    "
                    >{{
                      expandedBoardCards.includes(card.item.key)
                        ? '收起子任务'
                        : '查看全部 ' + card.children.length + ' 个子任务'
                    }}</AButton
                  >
                </div>
              </article>
            </ToDooTaskMenu>
          </div>
          <AButton
            class="todo-link"
            html-type="button"
            @click="createInColumn(column.id)"
            type="link"
            >＋ 添加任务</AButton
          >
        </section>
      </div></template
    >
    <template v-else-if="section === 'matrix'">
      <div v-if="matrixCompact" class="todo-matrix-tabs" role="tablist" aria-label="切换象限">
        <button
          v-for="(zone, index) in matrixWindows"
          :key="zone.tone"
          type="button"
          role="tab"
          :id="'todo-matrix-tab-' + zone.tone"
          :class="'todo-matrix-tab-' + zone.tone"
          :aria-selected="visibleQuadrant === zone.tone"
          :aria-controls="'todo-quadrant-' + zone.tone"
          :tabindex="visibleQuadrant === zone.tone ? 0 : -1"
          @click="chosenQuadrant = zone.tone"
          @keydown="selectQuadrantKey($event, index)"
          @dragover.prevent
          @drop="dropQuadrant($event, index)"
        >
          <span>{{ zone.name }}</span><strong>{{ zone.items.length }}</strong>
        </button>
      </div>
      <div ref="matrixRoot" class="todo-quadrants" :class="{ 'is-compact': matrixCompact,
        'matrix-empty': !matrixGroups.find(group => group.tone === visibleQuadrant)?.items.length }">
        <section
          v-for="(zone, index) in matrixWindows"
          :key="index"
          v-show="!matrixCompact || visibleQuadrant === zone.tone"
          :role="matrixCompact ? 'tabpanel' : undefined"
          :aria-labelledby="matrixCompact ? 'todo-matrix-tab-' + zone.tone : undefined"
          class="todo-panel todo-quadrant"
          :id="'todo-quadrant-' + zone.tone"
          :class="'todo-quadrant-' + zone.tone"
          @dragover.prevent
          @drop="dropQuadrant($event, index)"
        >
          <div class="todo-panel-header">
            <div class="todo-quadrant-heading">
              <h2>{{ zone.name }}</h2>
              <span class="todo-quadrant-action">{{ zone.action }}</span>
            </div>
            <span class="todo-badge">{{
              zone.items.length
            }}</span>
          </div>
          <div class="todo-quadrant-items" :tabindex="matrixCompact ? 0 : undefined">
            <div v-for="block in zone.blocks" :key="block.key" v-matrix-block="block.key"
              :style="block.show ? undefined : { height: block.height + 'px' }">
              <div
                v-for="item in block.show ? block.items : []"
                :key="item.key"
                class="todo-quadrant-item"
                draggable="true"
                @dragstart="drag($event, item)"
              >
                <ToDooTaskRow :toggles="state.toggles"
                  row-context-actions
                  :display-fields="displayFields"
                  :item="item"
                  :active="active(item)"
                  :today="today"
                  :time-zone="state.snapshot?.settings.timeZone"
                  :selecting="selecting"
                  :selected="state.selectedIds.includes(item.task.id)"
                  @open="emit('open', $event)"
                  @complete="complete"
                  @select="select"
                  @child="emit('create', $event)"
                  ><template #actions
                    ><ToDooTaskMenu
                      @focus-task="emit('focusTask', $event)"
                      :model="model"
                      :item="item"
                      @open="emit('open', $event)"
                      @child="emit('create', $event)"
                      @edit="(kind, entity, seed) => emit('edit', kind, entity, seed)"
                      ><template #additional>
                        <ASubMenu key="quadrant" title="归类象限" :disabled="state.busy || !!state.pendingMutation">
                          <AMenuItem v-for="(target, targetIndex) in quadrants" :key="'quadrant-' + targetIndex" @click="setQuadrant(item, targetIndex)">{{ target.name }}{{ index === targetIndex ? ' ✓' : '' }}</AMenuItem>
                          <AMenuItem v-if="item.task.urgentOverride !== null" key="automatic-quadrant" :aria-label="'恢复自动紧急判断 ' + item.title" @click="resetQuadrant(item)">恢复自动判断</AMenuItem>
                        </ASubMenu>
                      </template></ToDooTaskMenu></template
                ></ToDooTaskRow>

              </div>
            </div>
            <div v-if="!zone.items.length" class="todo-empty">
              <p>{{ zone.empty }}</p>
            </div>
          </div>
        </section>
      </div>
    </template>
  </template>
</template>
<style scoped>
.todo-template-picker {
  display: flex;
  flex-direction: column;
  gap: 4px;
  min-width: 0;
}
.todo-template-option {
  display: flex;
  align-items: center;
  gap: 8px;
  min-width: 0;
}
.todo-template-option-name.ant-btn {
  display: block;
  flex: 1;
  min-width: 0;
  min-height: var(--todo-control-height);
  height: auto;
  white-space: normal;
  overflow-wrap: anywhere;
  text-align: start;
}
.todo-template-option > .todo-icon-button {
  flex: 0 0 auto;
}
.todo-filter-dialog-actions {
  justify-content: flex-end;
}
.todo-task-display-fields {
  display: grid;
  grid-template-columns: repeat(2, minmax(0, 1fr));
  min-width: 0;
  margin: 0;
  padding: var(--todo-space-8) 0;
  border: 0;
  gap: var(--todo-space-8);
}
.todo-task-display-fields legend {
  margin-bottom: var(--todo-space-4);
  color: var(--todo-muted);
  font-size: var(--todo-caption-size);
}
/* Task content uses the shared type scale while retaining its own layout. */
.todo-goal-overview {
  display: grid;
  gap: 16px;
  min-width: 0;
}
.todo-overview-today {
  padding: 4px 16px 12px;
  border-radius: var(--todo-radius);
}
.todo-overview-today > .todo-panel-header {
  padding: 10px 4px 12px;
  border: 0;
}
.todo-overview-today h2,
.todo-goals-heading h2 {
  margin: 0;
  font-size: var(--todo-section-size);
  font-weight: 600;
  line-height: 1.5;
}
.todo-overview-goals {
  margin-top: 12px;
}
.todo-overview-today h2 small {
  color: var(--todo-muted);
  font-size: 13px;
  font-weight: 400;
  letter-spacing: 0;
}
.todo-overview-action-list :deep(.todo-task-row),
.todo-task-list-panel :deep(.todo-task-row) {
  min-height: var(--todo-row-min-height);
  padding-block: var(--todo-row-padding-block, 4px);
  gap: 10px;
}

.todo-overview-action-list :deep(.todo-row-list),
.todo-task-list-panel :deep(.todo-row-list) {
  display: inline-flex;
  align-items: center;
  gap: 6px;
  font-size: inherit;
}
.todo-overview-action-list :deep(.todo-task-date),
.todo-task-list-panel :deep(.todo-task-date) {
  max-width: 160px;
}
.todo-overview-action-list :deep(.todo-task-date-kind),
.todo-task-list-panel :deep(.todo-task-date-kind) {
  font-size: 12px;
}
.todo-overview-action-list :deep(.todo-task-date-value),
.todo-task-list-panel :deep(.todo-task-date-value) {
  font-size: 13px;
}
.todo-overview-action-list :deep(.todo-task-date-value small),
.todo-task-list-panel :deep(.todo-task-date-value small) {
  font-size: 14px;
}
.todo-overview-action-list :deep(.todo-task-row.is-active),
.todo-task-list-panel :deep(.todo-task-row.is-active) {
  background: var(--todo-tint);
}
.todo-overview-action-list :deep(.todo-task-row:has(.todo-task-body:focus-visible):not(.is-active, .is-selected)),
.todo-task-list-panel :deep(.todo-task-row:has(.todo-task-body:focus-visible):not(.is-active, .is-selected)) {
  background: var(--todo-soft);
}
.todo-overview-action-list :deep(.todo-task-row.is-active)::before,
.todo-task-list-panel :deep(.todo-task-row.is-active)::before {
  top: 0;
  bottom: 0;
  width: 3px;
  border-radius: 3px 0 0 3px;
}
.todo-overview-action-list :deep(.todo-task-menu-trigger),
.todo-task-list-panel :deep(.todo-task-menu-trigger) {
  opacity: 1;
  color: var(--todo-muted);
}
.todo-goals-heading {
  justify-content: flex-start;
  flex-wrap: wrap;
  gap: 10px 16px;
  margin: 0 0 16px;
}
.todo-overview-goals .todo-goals {
  grid-template-columns: repeat(auto-fit, minmax(min(100%, 360px), 1fr));
  gap: var(--ui-gap);
}
.todo-goal-overview { width: min(100%, 1440px); margin-inline: auto; }
.todo-goal-next {
  display: flex;
  align-items: baseline;
  gap: var(--todo-space-8);
  min-width: 0;
}
.todo-goal-next > span {
  flex-shrink: 0;
  color: var(--todo-muted);
  font-size: var(--ui-caption);
}
.todo-goal-next .ant-btn {
  min-width: 0;
  min-height: var(--ui-control);
  height: auto;
  white-space: normal;
  overflow-wrap: anywhere;
  text-align: start;
  justify-content: flex-start;
  padding-inline: 0;
}
@container (min-width: 852px) {
  .has-single-goal .todo-goal:only-child :deep(.ant-card-body) {
    display: grid;
    grid-template-columns: minmax(0, 1fr) minmax(0, 1.1fr);
    grid-template-areas: "heading progress" "date next";
    align-items: center;
    min-height: 0;
    gap: var(--ui-gap) var(--todo-space-32);
    padding: var(--todo-space-24);
  }
  .has-single-goal .todo-goal-header { grid-area: heading; }
  .has-single-goal .todo-goal-progress,
  .has-single-goal .todo-goal-start { grid-area: progress; margin-top: 0; }
  .has-single-goal .todo-goal-next { grid-area: next; }
  .has-single-goal .todo-goal-details { grid-area: date; padding-top: 0; border: 0; }
  .has-single-goal .todo-goal-percentage {
    color: var(--todo-accent);
    font-size: var(--ui-title);
    font-weight: 600;
  }
}
.todo-overview-goals .todo-goal {
  min-width: 0;
  border-color: var(--todo-line);
  border-radius: var(--todo-radius);
  box-shadow: none;
  background: var(--todo-paper);
  padding: 0;
  font: inherit;
}
.todo-overview-goals .todo-goal :deep(.ant-card-body) {
  display: flex;
  flex-direction: column;
  height: 100%;
  min-height: 180px;
  gap: 16px;
  padding: 16px;
}
.todo-overview-goals .todo-goal :deep(.ant-card-body)::before,
.todo-overview-goals .todo-goal :deep(.ant-card-body)::after {
  display: none;
}
.todo-goal-header {
  display: grid;
  grid-template-columns: 40px minmax(0, 1fr) auto;
  align-items: start;
  gap: 4px 12px;
  min-width: 0;
  position: relative;
}
.todo-goal-icon {
  display: grid;
  place-items: center;
  width: 40px;
  height: 40px;
  grid-column: 1;
  grid-row: 1 / 3;
  border-radius: 8px;
  color: var(--todo-accent);
  background: var(--todo-tint);
}
.todo-goal-copy {
  display: contents;
}
.todo-overview-goals .todo-goal-name {
  display: block;
  width: 100%;
  height: auto;
  padding: 0;
  white-space: normal;
  text-align: left;
  font-size: 18px !important;
  font-weight: 600;
  line-height: 26px;
  grid-column: 2;
  grid-row: 1;
  color: var(--todo-ink);
  overflow-wrap: anywhere;
}
.todo-goal-copy p {
  margin: 0;
  grid-column: 2 / -1;
  grid-row: 2;
  color: var(--todo-muted);
  font-size: 14px;
  line-height: 22px;
  overflow-wrap: anywhere;
}
.todo-goal-state {
  grid-column: 3;
  grid-row: 1;
  margin: 0;
  font-size: 12px;
  line-height: 24px;
  color: var(--todo-accent);
  background: var(--todo-tint);
  border-radius: 6px;
  padding: 0 8px;
}
.todo-goal-state.is-complete {
  color: var(--todo-green);
  background: color-mix(in srgb, var(--todo-green) 12%, var(--todo-paper));
}
.todo-goal-edit {
  position: absolute;
  right: -8px;
  top: 26px;
}
.todo-goal-progress {
  display: flex;
  align-items: center;
  gap: 10px;
  margin-top: auto;
  font-size: 14px;
}
.todo-goal-progress :deep(.ant-progress) {
  flex: 1;
  width: 100%;
  min-width: 30px;
  margin: 0;
  line-height: 1;
}
.todo-goal-fraction,
.todo-goal-percentage {
  flex-shrink: 0;
  font-variant-numeric: tabular-nums;
}
.todo-goal-details {
  display: flex;
  justify-content: space-between;
  flex-wrap: wrap;
  gap: 8px;
  padding-top: 12px;
  border-top: 1px solid var(--todo-line);
  color: var(--todo-muted);
  font-size: 13px;
}
.todo-goal-details > span {
  display: inline-flex;
  align-items: center;
  flex-wrap: wrap;
  gap: 6px;
}
.todo-goal-start {
  display: flex;
  align-items: center;
  justify-content: space-between;
  flex-wrap: wrap;
  gap: 8px;
  color: var(--todo-muted);
  font-size: 12px;
  margin-top: auto;
}
.todo-overview-empty {
  display: flex;
  flex-direction: column;
  align-items: center;
  gap: 12px;
  min-height: 0;
  margin: 0;
  padding: 28px 16px;
  border-radius: var(--todo-radius);
}
.todo-overview-empty :deep(.ant-empty-image) {
  height: auto;
  margin: 0;
}
.todo-overview-empty :deep(.ant-empty-description),
.todo-overview-empty :deep(.ant-empty-footer) {
  margin: 0;
}
.todo-overview-empty :deep(.ant-empty-description) {
  color: var(--todo-muted);
  line-height: 24px;
}
.todo-overview-empty p,
.todo-overview-empty h3 {
  margin: 0;
}
.todo-overview-empty-icon {
  display: grid;
  place-items: center;
  width: 52px;
  height: 52px;
  background: var(--todo-tint);
  color: var(--todo-accent);
  border-radius: var(--todo-radius);
}
.todo-overview-resources {
  border-top: 1px solid var(--todo-line);
  padding-top: 16px;
  color: var(--todo-muted);
  font-size: 12px;
}
.todo-overview-resources > summary {
  display: flex;
  align-items: center;
  gap: 8px;
  width: fit-content;
  cursor: pointer;
  list-style: none;
}
.todo-overview-resources[open] > summary svg {
  transform: rotate(90deg);
}
.todo-overview-context {
  display: grid;
  grid-template-columns: repeat(auto-fit, minmax(min(100%, 280px), 1fr));
  gap: 16px;
  margin-top: 16px;
  min-width: 0;
}
.todo-overview-list {
  display: flex;
  align-items: center;
  padding-inline-start: calc(var(--todo-overview-list-depth, 0) * 16px);
  padding-right: 9px;
  border-bottom: 1px solid var(--todo-line);
}
.todo-overview-list:last-child {
  border-bottom: 0;
}
.todo-overview-list > .todo-saved-row {
  display: flex;
  align-items: center;
  gap: 10px;
  flex: 1;
  min-width: 0;
  border: 0;
}
.todo-overview-list > .todo-saved-row > span:not(.todo-list-icon) {
  flex: 1;
  min-width: 0;
  overflow-wrap: anywhere;
}
.todo-overview-list > .todo-saved-row > small { flex: 0 0 auto; }
.todo-board-block { display: flow-root; }
.todo-child-block { display: grid; gap: 10px; }
.todo-board-column-heading h2 { display: flex; align-items: center; gap: 8px; }
.todo-board-card {
  --todo-board-row-gap: var(--todo-space-8);
  --todo-board-text-inset: calc(var(--todo-icon-button-size) + var(--todo-board-row-gap));
}
.todo-board-card :deep(.todo-task-row) {
  grid-template-columns: var(--todo-icon-button-size) minmax(0, 1fr) var(--todo-icon-button-size);
  gap: var(--todo-board-row-gap);
  padding: 0;
}
.todo-board-card :deep(.todo-check) { margin-top: 0; }
.todo-board-card :deep(.todo-task-row)::after { display: none; }
.todo-board-card > .todo-board-description {
  margin-inline-start: var(--todo-board-text-inset) !important;
}
.todo-task-list-toolbar {
  margin-bottom: 0;
}
.todo-task-list-capture :deep(.todo-quick-add) {
  background: color-mix(in srgb, var(--todo-soft) 72%, var(--todo-paper));
  border-radius: var(--todo-control-radius);
  margin: var(--todo-space-8) 0 var(--todo-space-8);
}
.todo-task-list-capture :deep(.todo-quick-add:focus-within) {
  background: var(--todo-paper);
}
.todo-task-list-panel > .todo-task-list-heading {
  padding: 0 10px;
  min-height: 34px;
  border: 0;
  border-radius: 6px;
  background: var(--todo-soft);
}
@container (min-width: 1280px) {
  .todo-task-list-panel :deep(.todo-task-row:has(> .todo-task-dates)) {
    display: grid;
    grid-template-columns: var(--todo-icon-button-size) minmax(0, 2fr) minmax(0, 1fr) var(--todo-icon-button-size);
  }
  .todo-task-list-panel :deep(.todo-task-row > .todo-task-dates) {
    justify-content: flex-end;
    max-width: 100%;
  }
}
.todo-task-list-panel > .todo-task-list-heading h2 {
  color: var(--todo-ink);
  font-weight: 550;
}
.todo-task-list-panel .todo-task-group-heading {
  background: var(--todo-soft);
  border-radius: 6px;
  margin-top: 8px;
  border-bottom: 0;
}
@container (max-width: 850px) {
  .todo-overview-goals .todo-goals {
    grid-template-columns: 1fr;
  }
}
@container (max-width: 520px) {
  .todo-overview-goals {
    margin-top: 0;
  }
  .todo-goal-overview {
    gap: 16px;
  }
  .todo-overview-today {
    padding: 2px 8px 8px;
  }
  .todo-overview-today h2,
  .todo-goals-heading h2 {
    font-size: var(--todo-section-size);
  }
  .todo-overview-today h2 small {
    font-size: 12px;
  }
  .todo-overview-goals .todo-goal {
    padding: 0;
  }
  .todo-overview-goals .todo-goal :deep(.ant-card-body) {
    padding: 16px;
    min-height: 180px;
    gap: 16px;
  }
  .todo-goal-header {
    grid-template-columns: 40px minmax(0, 1fr) auto;
    gap: 4px 10px;
  }
  .todo-goal-icon {
    width: 40px;
    height: 40px;
    flex-basis: 40px;
  }
  .todo-overview-goals .todo-goal-name {
    font-size: 18px !important;
    line-height: 26px;
  }
  .todo-goal-state {
    font-size: 12px;
    padding: 0 6px;
  }
  .todo-goal-copy p {
    font-size: 14px;
    line-height: 22px;
  }
  .todo-goal-progress {
    font-size: 14px;
    gap: 10px;
  }
  .todo-goal-details {
    font-size: 12px;
  }
  .todo-overview-action-list :deep(.todo-task-row),
  .todo-task-list-panel :deep(.todo-task-row) {
    grid-template-columns: var(--todo-icon-button-size) minmax(0, 1fr) var(--todo-icon-button-size);
    gap: 1px 5px;
    padding-block: 4px;
    padding-inline-start: calc(2px + var(--depth, 0) * 12px);
    padding-inline-end: 2px;
    min-height: var(--todo-row-min-height);
  }
  .todo-task-list-panel :deep(.todo-task-row:has(.todo-task-dates) > :is(.todo-check, .ant-checkbox-wrapper, .todo-task-menu-trigger)) {
    grid-row: 1 / 3;
    align-self: center;
  }
  .todo-task-list-panel :deep(.todo-task-row:has(.todo-task-dates) .todo-task-body) {
    min-height: var(--todo-body-line-height);
  }
  .todo-task-list-panel :deep(.todo-task-row:has(.todo-task-dates) > .todo-task-dates) {
    grid-column: 2;
    padding-bottom: 0;
  }
  .todo-task-list-panel :deep(.todo-task-row::after) {
    inset-inline-start: calc(var(--todo-icon-button-size) + 7px + var(--depth, 0) * 12px);
  }
  .todo-overview-action-list :deep(.todo-task-meta),
  .todo-task-list-panel :deep(.todo-task-meta) {
    font-size: 12px;
    line-height: 18px;
  }
  .todo-overview-action-list :deep(.todo-task-date-kind),
  .todo-task-list-panel :deep(.todo-task-date-kind) {
    font-size: 12px;
  }
  .todo-overview-action-list :deep(.todo-task-date-value),
  .todo-task-list-panel :deep(.todo-task-date-value),
  .todo-overview-action-list :deep(.todo-task-date-value small),
  .todo-task-list-panel :deep(.todo-task-date-value small) {
    font-size: 12px;
  }

}
.todo-matrix-completed {
  display: flex;
  justify-content: flex-end;
  margin-top: -6px;
  margin-bottom: 4px;
}
.todo-matrix-completed .ant-btn {
  font-size: 11px;
  color: var(--todo-muted);
}
</style>
