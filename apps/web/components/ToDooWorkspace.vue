<script setup lang="ts">
import { provideToDooConfirm, toDooWeekStart } from '../to-doo-controls';
import '../to-doo-ant.css';
import { useToDooClock } from '../to-doo-time';
import { toDooReminderSelection } from '../to-doo-reminders';
import { resolveToDooContext, toDooContextEntries } from '../to-doo-context-navigation';

import {
  computed,
  defineAsyncComponent,
  defineComponent,
  h,
  inject,
  nextTick,
  onBeforeUnmount,
  provide,
  reactive,
  ref,
  useId,
  watch,
  type AsyncComponentLoader,
  type Component,
  type Ref,
} from 'vue';
import {
  Button as AButton,
  ConfigProvider as AConfigProvider,
  Drawer as ADrawer,
  Dropdown as ADropdown,
  Menu as AMenu,
  MenuItem as AMenuItem,
  Modal as AModal,
  Popover as APopover,
} from 'ant-design-vue';
import type { TreeEntry } from '../../../shared/contracts';
import type {
  ToDooEntityKind,
  ToDooFilter,
  ToDooEntityMap,
  ToDooSnapshot,
  ToDooQuery,
  ToDooReminderSource,
} from '../../../shared/to-doo-contracts';
import { api } from '../api';
import { resolvedTheme, interfaceDensity, setInterfaceDensity } from '../preferences';
import DensitySwitch from './DensitySwitch.vue';
import { toDooAntTheme } from '../ant-design';
import { toDooUiScale, type ToDooDensity } from '../platform-theme';
import type { ToDooAppSection } from '../navigation';
import {
  createToDooWorkbench,
  shiftToDooDate,
  toDooLocalDate,
  toDooDisplayTime,
  toDooItemMatchesDateRange,
  type ToDooItem,
  type ToDooCreateSeed,
  type ToDooSelection,
} from '../to-doo-workbench';
import ToDooTaskViews from './to-doo/ToDooTaskViews.vue';
import ToDooBatchEditor from './to-doo/ToDooBatchEditor.vue';
import ToDooOutcomeNote from './to-doo/ToDooOutcomeNote.vue';
import ToDooTaskDetail from './to-doo/ToDooTaskDetail.vue';
import ToDooEntityEditor from './to-doo/ToDooEntityEditor.vue';
import ToDooIcon from './to-doo/ToDooIcon.vue';
import ToDooNotebookLink from './to-doo/ToDooNotebookLink.vue';
import ToDooNavigation from './to-doo/ToDooNavigation.vue';
import { listMoveChanges, type ListPlacement } from '../to-doo-list-move';
import ToDooDirectoryResizer from './to-doo/ToDooDirectoryResizer.vue';
import ToDooPageHeader from './to-doo/ToDooPageHeader.vue';
import ToDooDisclosure from './to-doo/ToDooDisclosure.vue';
import ToDooLoadingState from './to-doo/ToDooLoadingState.vue';
import ToDooPageLoadError from './to-doo/ToDooPageLoadError.vue';
import {
  toDooQuickFilter,
  toDooQuickViews,
  toDooTaskScopeIcon,
  toDooFilterSummary,
  toDooAdditionalFilters,
  toDooDateLabel,
  toDooCalendarRange,
  type ToDooQuickFilter,
  type ToDooTaskPlacement,
} from '../to-doo-presentation';
import '../to-doo.css';
import '../to-doo-tokens.css';
import '../to-doo-priority.css';
import '../to-doo-task-detail.css';
import '../to-doo-task-popups.css';
import '../to-doo-navigation.css';
const props = withDefaults(
  defineProps<{
    section: ToDooAppSection;
    selection?: ToDooSelection;
    initialFilter?: ToDooFilter;
    tree: TreeEntry[];
    hostedNavigation?: boolean;
  }>(),
  { selection: () => ({}), hostedNavigation: false },
);
const emit = defineEmits<{
  navigate: [section: ToDooAppSection, selection?: ToDooSelection];
  'open-note': [id: string, line?: number];
  project: [id:string];
  back: [];
  'note-created': [id: string];
  'open-mcp-settings': [];
  planner: [selection: ToDooSelection, filter: ToDooFilter];
}>();
const pageAttempts = reactive({ calendar: 0, rhythm: 0, review: 0, settings: 0 });
function asyncPage<T extends Component>(
  key: keyof typeof pageAttempts,
  loader: AsyncComponentLoader<T>,
) {
  return defineAsyncComponent<T>({
    loader,
    delay: 150,
    loadingComponent: defineComponent(
      () => () => h(ToDooLoadingState, { section: props.section, embedded: true }),
    ),
    errorComponent: defineComponent({
      props: ['error'],
      setup: () => () => h(ToDooPageLoadError, { onRetry: () => pageAttempts[key]++ }),
    }),
  });
}
const pageLoaders = {
  calendar: () => import('./to-doo/ToDooCalendar.vue'),
  rhythm: () => import('./to-doo/ToDooRhythm.vue'),
  review: () => import('./to-doo/ToDooReview.vue'),
  settings: () => import('./to-doo/ToDooSettings.vue'),
};
const ToDooCalendar = asyncPage('calendar', pageLoaders.calendar);
const ToDooRhythm = asyncPage('rhythm', pageLoaders.rhythm);
const ToDooReview = asyncPage('review', pageLoaders.review);
const ToDooSettings = asyncPage('settings', pageLoaders.settings);
function preloadSection(section: ToDooAppSection) {
  const key = ['calendar', 'timeline'].includes(section) ? 'calendar'
    : ['focus', 'habits', 'anniversaries'].includes(section) ? 'rhythm'
    : ['stats', 'notifications'].includes(section) ? 'review'
    : section === 'settings' ? 'settings' : undefined;
  // Start the selected module alongside its data request; the async view still
  // owns error display and retry, so a failed warm-up must not reject loading.
  if (key) void pageLoaders[key]().catch(() => undefined);
}
const ownerId = inject<Ref<string> | undefined>('dooknow.owner-id', undefined);
const detailOpen = ref(false);
const focusContextPending = ref(false);
const model = createToDooWorkbench(api, {
  workspace: true,
  recoveryScope: ownerId?.value,
  taskContextVisible: () => detailOpen.value || !!props.selection.task ||
    props.section === 'focus' && focusContextPending.value,
}),
  state = model.state,
  creating = ref(false),
  parentId = ref<string>(),
  creatingListId = ref<string>(),
  focusOccurrence = ref(''),
  density = computed<ToDooDensity>({ get: () => interfaceDensity.value, set: setInterfaceDensity });
let noticeTimer: ReturnType<typeof setTimeout> | undefined;
let completionTimer: ReturnType<typeof setTimeout> | undefined;
let completionDeadline = 0, completionRemaining = 6000;
let completionHovered = false, completionFocused = false;
function pauseCompletion() {
  if (!completionTimer) return;
  clearTimeout(completionTimer);
  completionTimer = undefined;
  completionRemaining = Math.max(0, completionDeadline - Date.now());
}
function resumeCompletion() {
  if (completionTimer || completionHovered || completionFocused || !state.completionFeedback) return;
  completionDeadline = Date.now() + completionRemaining;
  completionTimer = setTimeout(() => { state.completionFeedback = null; }, completionRemaining);
}
function completionInteraction(kind: 'hover' | 'focus', inside: boolean) {
  if (kind === 'hover') completionHovered = inside;
  else completionFocused = inside;
  if (inside) pauseCompletion(); else resumeCompletion();
}
function completionFocusOut(event: FocusEvent) {
  completionInteraction('focus', event.relatedTarget instanceof Node &&
    (event.currentTarget as HTMLElement).contains(event.relatedTarget));
}
watch(() => state.completionFeedback, value => {
  clearTimeout(completionTimer);
  completionTimer = undefined;
  if (!value) completionHovered = completionFocused = false;
  if (value) { completionRemaining = 6000; resumeCompletion(); }
});
watch(() => state.notice, notice => {
  clearTimeout(noticeTimer);
  if (notice && !state.pendingMutation && !state.conflict)
    noticeTimer = setTimeout(() => { if (state.notice === notice) state.notice = ''; }, 3000);
});
watch(() => props.section, () => {
  state.notice = '';
  state.completionFeedback = null;
});
onBeforeUnmount(() => { clearTimeout(noticeTimer); clearTimeout(completionTimer); });
const focusHistoryRequest = ref(0),
  habitHistoryRequest = ref(0);
const focusHistoryRange = ref<{ from: string; to: string }>();
const focusHistorySessionId = ref<string>();
let habitFocusLinkEpoch = 0;
const habitHistoryDate = ref<string>();
const reviewRange = ref<{ from: string; to: string }>();
watch(
  () => state.snapshot?.statistics,
  (statistics) => {
    if (
      props.section === 'stats' &&
      statistics?.scope === 'period' &&
      statistics.from &&
      statistics.to
    )
      reviewRange.value = { from: statistics.from, to: statistics.to };
  },
);
const reviewRef = ref<InstanceType<typeof ToDooReview>>();
const detailRef = ref<InstanceType<typeof ToDooTaskDetail>>(),
  taskViewsRef = ref<InstanceType<typeof ToDooTaskViews>>(),
  editorRef = ref<InstanceType<typeof ToDooEntityEditor>>(),
  settingsRef = ref<InstanceType<typeof ToDooSettings>>();
const editor = ref<{
  kind: ToDooEntityKind;
  entity?: Record<string, any>;
  seed?: Record<string, any>;
}>();
const outcomeNote = ref<{
  task: NonNullable<typeof state.snapshot>['tasks'][number];
  occurrence: NonNullable<typeof state.snapshot>['occurrences'][number];
  operation?: ToDooEntityMap['operation'];
}>();
const outcomeNoteOpen = ref(false);
const outcomeRef = ref<InstanceType<typeof ToDooOutcomeNote>>();
const createdNoteId = ref(''),
  createdNoteTaskId = ref('');
const bulkOpen = ref(false);
const taskDraftsOpen = ref(false);
const draftManagerOpen = ref(false);
const taskToolbarTarget = ref<HTMLElement>();
const calendarToolbarTarget = ref<HTMLElement>();
const rhythmToolbarTarget = ref<HTMLElement>();
const retainedTaskDrafts = computed(() => model.retainedNewTaskDrafts());
const retainedEdits = computed(() => model.retainedTaskDrafts());
async function continueTaskDraft(key: string) {
  const entry = retainedEdits.value.find(value => value.key === key);
  if (!entry) return;
  taskDraftsOpen.value = false;
  draftManagerOpen.value = false;
  await selectTask(entry.taskId, entry.occurrenceId || undefined);
}
async function discardTaskDraft(key: string) {
  const entry = retainedEdits.value.find(value => value.key === key);
  if (!entry || !(await confirmation.ask(`放弃「${entry.title}」的未保存修改？`, { danger: true }))) return;
  model.discardTaskDraft(key);
}
async function discardNewTaskDraft(key: string) {
  const entry = retainedTaskDrafts.value.find(value => value.key === key);
  if (!entry || !(await confirmation.ask(`放弃「${entry.draft.title || '未命名任务'}」的新建草稿？`, { danger: true }))) return;
  model.clearNewTaskDraft(entry.parentTaskId || undefined, entry.listId || '');
}
async function recoverLegacyDrafts() {
  if (!(await confirmation.ask('发现此资料库的旧版本地恢复记录。请确认这些记录属于当前账号，再恢复到当前账号的草稿中。', { title: '确认旧草稿归属' }))) return;
  await model.adoptLegacyRecovery();
}
const taskDestination = ref<{
  message: string;
  label: string;
  section: ToDooAppSection;
  selection: ToDooSelection;
}>();
watch(
  () => state.busy,
  (busy) => {
    if (busy) taskDestination.value = undefined;
  },
);
watch([() => props.section, () => props.selection.list, () => props.selection.taskFilter], () => {
  taskDestination.value = undefined;
  taskDraftsOpen.value = false;
});
provide(toDooWeekStart, computed(() => state.snapshot?.settings.weekStartsOn ?? 1));
const confirmation = provideToDooConfirm();
const confirmRequest = confirmation.current;
const navigationOpen = ref(false);
const settingsVersion = ref(0);
const { now: calendarNow } = useToDooClock();
const calendarToday = computed(() =>
  toDooLocalDate(new Date(calendarNow.value), state.snapshot?.settings.timeZone),
);
const todayLabel = computed(() => {
  const date = new Date(calendarToday.value + 'T12:00:00Z');
  return date.toLocaleDateString('zh-CN', { month: 'long', day: 'numeric', timeZone: 'UTC' }) +
    ' ' + date.toLocaleDateString('zh-CN', { weekday: 'short', timeZone: 'UTC' });
});
const calendarDate = computed(() => props.selection.date || calendarToday.value);
const pageContext = computed(() =>
  props.selection.appPage ? resolveToDooContext(props.section, props.selection.appPage) : undefined,
);
function changePageContext(value: string) {
  if (!allowDetailTransition()) return;
  if (toDooContextEntries(props.section).some((entry) => entry.id === value))
    navigate(props.section, { ...props.selection, appPage: value });
}
const workspaceRef = ref<HTMLElement>();
const detailLayer = ref<HTMLElement>();
const adjacentTasks = computed(() => {
  if (!detailOpen.value || creating.value || props.section !== 'tasks') return;
  const rows = taskViewsRef.value?.orderedListTasks;
  if (!rows || rows.length < 2) return;
  const index = rows.findIndex(item => item.task.id === state.selectedTaskId &&
    (item.occurrence?.id || '') === state.selectedOccurrenceId);
  if (index < 0) return;
  return { previous: rows[index - 1], next: rows[index + 1] };
});
const viewportWidth = ref(window.innerWidth);
const activeToDooTheme = computed(() =>
  toDooAntTheme(resolvedTheme.value, density.value, undefined, viewportWidth.value <= 600),
);
const detailOverlay = computed(() => viewportWidth.value < 960);
const hasTaskDirectory = computed(() => ['tasks', 'board', 'matrix', 'timeline'].includes(props.section));
const directoryId = 'todo-directory-' + useId();
const directoryWidth = ref<number>();
const compactNavigationQuery =
  '(max-width: 1000px), (max-width: 1100px) and (orientation: portrait), (max-width: 1366px) and (orientation: portrait) and (pointer: coarse)';
const isCompactNavigation = () => window.matchMedia?.(compactNavigationQuery)?.matches ?? window.innerWidth <= 1000;
const compactNavigation = ref(isCompactNavigation());
const directoryCollapsed = ref(false);
const automaticCondensedNavigation = computed(() => detailOpen.value && !detailOverlay.value &&
  viewportWidth.value < toDooUiScale.collapsedNavWidth + toDooUiScale.navWidth +
    toDooUiScale.detailMinWidth + toDooUiScale.listMinWidth + 3 * toDooUiScale.pagePadding);
const condensedNavigation = computed(() => hasTaskDirectory.value &&
  (directoryCollapsed.value || automaticCondensedNavigation.value));
watch(
  [() => props.section, () => props.selection.list, () => props.selection.taskFilter, () => props.selection.appPage],
  () => {
    const main = workspaceRef.value?.querySelector?.<HTMLElement>('.todo-main');
    if (main) main.scrollTop = 0;
  },
  { flush: 'post' },
);
let detailOpener: HTMLElement | undefined;
let lastSidebarControl: HTMLElement | undefined;
function rememberSidebarFocus(event: FocusEvent) {
  lastSidebarControl = event.target instanceof HTMLElement ? event.target : undefined;
}
function forgetVisibleSidebarFocus(event: FocusEvent) {
  if (event.relatedTarget || lastSidebarControl?.getClientRects().length) lastSidebarControl = undefined;
}
function resizeDetail() {
  viewportWidth.value = window.innerWidth;
  compactNavigation.value = isCompactNavigation();
  const prior = lastSidebarControl;
  if (prior) void nextTick(() => {
    if (prior.getClientRects().length || (document.activeElement !== document.body && document.activeElement !== prior)) return;
    const selector = compactNavigation.value
      ? '.todo-topbar .todo-navigation-trigger, .todo-bottom-menu'
      : '.todo-sidebar button[aria-label="展开清单导航"]';
    const opener = [...(workspaceRef.value?.querySelectorAll<HTMLElement>(selector) ?? [])]
      .find(control => control.getClientRects().length);
    lastSidebarControl = undefined;
    if (opener?.getClientRects().length) opener.focus({ preventScroll: true });
  });
  if (!compactNavigation.value && !automaticCondensedNavigation.value && navigationOpen.value) {
    const restoreNavigationFocus = navigationDialog.value?.contains(document.activeElement);
    navigationCycleActive = false;
    navigationOpen.value = false;
    if (restoreNavigationFocus)
      void nextTick(() => {
        const sidebar = workspaceRef.value?.querySelector('.todo-sidebar');
        const current = sidebar?.querySelector<HTMLElement>('.todo-task-directory [aria-current="page"]');
        const fallback = sidebar?.querySelector<HTMLElement>('nav [aria-current="page"], nav button');
        (current?.getClientRects().length ? current : fallback)?.focus({ preventScroll: true });
      });
  }
}
window.addEventListener('resize', resizeDetail);
onBeforeUnmount(() => window.removeEventListener('resize', resizeDetail));
watch([detailOpen, detailOverlay, creating], ([open, overlay, isNew], previous) => {
  if (typeof document === 'undefined') return;
  if (open && !previous?.[0]) detailOpener = document.activeElement as HTMLElement;
  if (open && (overlay || isNew)) {
    void nextTick(() => {
      const layer = detailLayer.value;
      if (!layer || (previous?.[0] && previous[2] === isNew && layer.contains(document.activeElement))) return;
      const touchReader = !isNew && window.matchMedia?.('(pointer: coarse)')?.matches;
      const selector = touchReader ? '.todo-document-detail' :
        '.todo-title-input input, .todo-title-input textarea, .todo-create-fields input';
      layer.querySelector<HTMLElement>(selector)?.focus({ preventScroll: true });
    });
  } else if (
    !open &&
    previous?.[0] &&
    detailOpener?.isConnected &&
    detailLayer.value?.contains(document.activeElement)
  ) {
    const opener = detailOpener;
    void nextTick(() => opener.isConnected && opener.focus({ preventScroll: true }));
  }
});
function detailKeydown(event: KeyboardEvent) {
  if (event.defaultPrevented || event.isComposing || event.keyCode === 229) return;
  if (event.key === 'Escape') {
    // Let the active picker, selection popup or confirmation consume Escape first.
    if (
      [
        ...document.querySelectorAll<HTMLElement>(
          '.ant-select-dropdown, .ant-picker-dropdown, .ant-dropdown, .ant-popover, .ant-modal-wrap, .ant-drawer-open',
        ),
      ].some((element) => element.getClientRects().length > 0)
    )
      return;
    event.preventDefault();
    event.stopPropagation();
    closeDetail();
  } else if (event.key === 'Tab' && detailOverlay.value) {
    const controls = [
      ...(detailLayer.value?.querySelectorAll<HTMLElement>(
        '.todo-detail button:not([disabled]), .todo-detail input:not([disabled]), .todo-detail textarea:not([disabled]), .todo-detail a[href], .todo-detail [tabindex]:not([tabindex="-1"])',
      ) || []),
    ].filter(
      (element) =>
        element.getClientRects().length && !element.closest('[hidden], [aria-hidden="true"]'),
    );
    const first = controls[0],
      last = controls.at(-1);
    if (
      first &&
      last &&
      (!controls.includes(document.activeElement as HTMLElement) ||
        (event.shiftKey && document.activeElement === first) ||
        (!event.shiftKey && document.activeElement === last))
    ) {
      event.preventDefault();
      (event.shiftKey ? last : first).focus();
    }
  }
}
function closeFromTaskRow(event: KeyboardEvent) {
  if (detailOpen.value && !detailOverlay.value && event.target instanceof Element &&
      event.target.matches('.todo-task-body')) detailKeydown(event);
}
const navigationDialog = ref<HTMLElement>();
let navigationOpener: HTMLElement | undefined;
let navigationCycleActive = false;
function openNavigation(event: MouseEvent) {
  navigationOpener = event.currentTarget as HTMLElement;
  navigationCycleActive = true;
  navigationOpen.value = true;
}
function toggleDirectory(event: MouseEvent) {
  if (automaticCondensedNavigation.value) {
    openNavigation(event);
    return;
  }
  directoryCollapsed.value = !directoryCollapsed.value;
  const label = directoryCollapsed.value ? '展开清单导航' : '折叠清单导航';
  void nextTick(() => workspaceRef.value?.querySelector<HTMLElement>(`button[aria-label="${label}"]`)
    ?.focus({ preventScroll: true }));
}
function focusNavigationStart() {
  const dialog = navigationDialog.value;
  if (dialog && !dialog.contains(document.activeElement))
    dialog.querySelector<HTMLElement>('button:not([disabled])')?.focus({ preventScroll: true });
}
let detailSelectionIntent = 0;
async function selectLinkedTask(id: string, occurrenceId?: string) {
  const intent = ++detailSelectionIntent;
  const current = () => intent === detailSelectionIntent && props.selection.task === id &&
    props.selection.occurrence === occurrenceId;
  const execution = occurrenceId || (state.selectedTaskId === id ? state.selectedOccurrenceId : undefined);
  if (!await model.ensureTaskContext(id, execution, current, true) || !current()) return false;
  model.selectTask(
    id,
    execution,
  );
  detailOpen.value = true;
  return true;
}
watch(
  navigationOpen,
  (open) => {
    if (open) void nextTick(focusNavigationStart);
  },
  { flush: 'post' },
);
function navigationFocusChanged(open: boolean) {
  if (open) {
    focusNavigationStart();
    return;
  }
  const restore = navigationCycleActive;
  navigationCycleActive = false;
  if (!restore || !navigationOpener?.isConnected) return;
  const antModals = [
    ...document.querySelectorAll<HTMLElement>(
      '.todo-ant-modal[role="dialog"], .todo-ant-modal [role="dialog"]',
    ),
  ].filter((element) => element.getClientRects().length);
  const antModal =
    antModals.find((element) => element.closest('.todo-action-confirm')) ||
    antModals.find((element) => element.closest('.todo-leave-modal')) ||
    antModals.at(-1);
  if (antModal) {
    if (!antModal.contains(document.activeElement))
      antModal.querySelector<HTMLElement>('button:not([disabled])')?.focus({ preventScroll: true });
    return;
  }
  // A navigation choice may open a task, editor or unsaved-changes prompt.
  // Keep focus in that surface instead of returning to the page underneath it.
  const surfaces = [
    ...(workspaceRef.value?.querySelectorAll<HTMLElement>(
      '.todo-modal[role="dialog"], .todo-detail-layer [aria-label="任务详情"]',
    ) || []),
  ].filter((element) => element.getClientRects().length);
  const modal =
    surfaces.find((element) => element.getAttribute('aria-label') === '尚有未保存内容') ||
    surfaces.find((element) => element.getAttribute('role') === 'dialog') ||
    surfaces[0];
  if (modal) {
    if (!modal.contains(document.activeElement))
      modal
        .querySelector<HTMLElement>(
          'button:not([disabled]), input:not([disabled]), select:not([disabled]), textarea:not([disabled])',
        )
        ?.focus({ preventScroll: true });
  } else if (navigationOpener?.isConnected) {
    navigationOpener.focus({ preventScroll: true });
  }
}
function trapNavigationFocus(event: KeyboardEvent) {
  if (!navigationOpen.value || event.key !== 'Tab') return;
  const drawer = event.currentTarget as HTMLElement;
  const controls = [
    ...drawer.querySelectorAll<HTMLElement>(
      'button:not([disabled]), a[href], input:not([disabled]), select:not([disabled]), textarea:not([disabled]), [tabindex]:not([tabindex="-1"])',
    ),
  ].filter(
    (element) =>
      element.getClientRects().length && !element.closest('[hidden], [aria-hidden="true"]'),
  );
  const first = controls[0],
    last = controls.at(-1);
  if (!first || !last) return;
  if (
    event.shiftKey &&
    (document.activeElement === first || !controls.includes(document.activeElement as HTMLElement))
  ) {
    event.preventDefault();
    last.focus();
  } else if (
    !event.shiftKey &&
    (document.activeElement === last || !controls.includes(document.activeElement as HTMLElement))
  ) {
    event.preventDefault();
    first.focus();
  }
}
const quickView = computed<ToDooQuickFilter>(() => props.selection.taskFilter || 'all');
const listLoading = ref(false);
const directoryLists = computed(() => model.taskLists());
// The server already computes lifetime leaf execution counts before pagination.
// A scoped page can only update its own lists. Retain the full catalogue for the rest.
const listCounts = computed(() => {
  const counts: Record<string, number> = Object.create(null);
  const current = state.snapshot?.statistics.byList ?? {};
  const scoped = state.query.listIds ?? state.query.filter?.listIds;
  for (const list of directoryLists.value) {
    const byList = scoped?.length && !scoped.includes(list.id) ? state.listProgress : current;
    const item = byList?.[list.id];
    if (item && item.total > item.completed) counts[list.id] = item.total - item.completed;
  }
  return counts;
});
watch(() => state.snapshot?.version, () => {
  if (hasTaskDirectory.value && (state.query.listIds?.length || state.query.filter?.listIds?.length))
    void model.ensureListCatalog();
}, { flush: 'post' });
const lists = computed(() => directoryLists.value.filter(list => !list.archivedAt));
const listMoveDisabled = computed(() => !state.snapshot || state.busy || state.loading || !!state.pendingMutation);
async function moveDirectoryList(id: string, move: ListPlacement) {
  if (listMoveDisabled.value || listLoading.value || state.catalogError) return;
  const entities = listMoveChanges(directoryLists.value, id, move);
  if (!entities.length) return;
  const moved = await model.execute({ action: 'import_entities', payload: { entities } }, '清单位置已保存');
  if (moved) await loadLists();
  else if (state.error) navigationOpen.value = false;
}
async function loadLists() {
  listLoading.value = true;
  try {
    await model.ensureListCatalog();
  } finally {
    listLoading.value = false;
  }
}
const leaving = ref(false);
let leaveResolver: ((answer: boolean) => void) | undefined;
const nav: [ToDooAppSection, string, string][] = [
  ['overview', '目标总览', '◎'],
  ['tasks', '所有任务', '☷'],
  ['board', '看板', '▥'],
  ['calendar', '日历', '▦'],
  ['timeline', '时间线', '≡'],
  ['matrix', '四象限', '⊞'],
  ['focus', '专注', '◷'],
  ['habits', '习惯', '↻'],
  ['anniversaries', '纪念日', '◇'],
  ['stats', '统计与复盘', '⌁'],
  ['notifications', '通知中心', '♧'],
  ['settings', '设置', '⚙'],
];
const optionalModules = ['focus','habits','anniversaries'] as const;
const hiddenModules = ref<string[]>([]);
const moduleKey = computed(()=>state.snapshot?.datasetId ? 'to-doo.modules.v1:'+state.snapshot.datasetId : '');
watch(moduleKey, key=>{
  hiddenModules.value=[];
  if(!key)return;
  try {
    const stored=JSON.parse(localStorage.getItem(key)||'[]');
    if(Array.isArray(stored))hiddenModules.value=optionalModules.filter(id=>stored.includes(id));
  } catch { /* Session defaults remain available. */ }
},{immediate:true});
function toggleModule(id:string){
  hiddenModules.value=hiddenModules.value.includes(id)?hiddenModules.value.filter(key=>key!==id):[...hiddenModules.value,id];
  try { if(moduleKey.value)localStorage.setItem(moduleKey.value,JSON.stringify(hiddenModules.value)); }
  catch {state.notice='当前设备未能保存，修改仅本次有效';}
}
const visibleNavigation=computed(()=>nav.filter(([id])=>!hiddenModules.value.includes(id)));
const relatedProjects=ref<{title:string;destination:{project:string}}[]>([]);
const relatedTask = computed(() => state.selectedTaskId || props.selection.task);
const relatedList = computed(() => {
  if (!relatedTask.value) return props.selection.list;
  const task = state.snapshot?.tasks.find((item) => item.id === relatedTask.value);
  return task ? task.listId : props.selection.list;
});
watch([relatedList, relatedTask, () => state.snapshot?.datasetId, () => props.section], async ([list, task, dataset, section], _, cleanup) => {
  relatedProjects.value=[];
  if(!dataset || !['tasks','board','timeline','matrix','calendar'].includes(section) || (!list&&!task)) return;
  const query=new URLSearchParams();
  if(list)query.set('list',list);
  if(task)query.set('task',task);
  const request=new AbortController();
  cleanup(()=>request.abort());
  try {
    const result=await api<import('../../../shared/studio-targets').StudioCatalog>('/api/studio/catalog?'+query,'GET',undefined,{signal:request.signal});
    if(!request.signal.aborted)relatedProjects.value=result.items;
  } catch { /* A project lookup never blocks the task editor. */ }
},{immediate:true});
const selectedList = computed(() => lists.value.find(list => list.id === props.selection.list));
const title = computed(() =>
  props.selection.list &&
  ['tasks', 'board', 'matrix', 'calendar', 'timeline'].includes(props.section)
    ? selectedList.value?.name || '当前清单'
    : props.section === 'tasks'
      ? toDooQuickViews.find((v) => v.id === quickView.value)?.name ||
        '所有任务'
      : nav.find((n) => n[0] === props.section)?.[1] || '目标总览',
);
async function chooseQuickView(value: ToDooQuickFilter) {
  if (!allowDetailTransition()) return;
  navigationOpen.value = false;
  state.filter = toDooQuickFilter({}, value, calendarToday.value);
  if (props.section === 'tasks' && !props.selection.list && props.selection.taskFilter === value)
    await model.load({
      ...state.query,
      view: 'tasks',
      listIds: value === 'inbox' ? ['inbox'] : undefined,
      filter: { ...state.filter },
      cursor: undefined,
    });
  else navigate('tasks', { taskFilter: value });
}
function chooseList(id: string) {
  if (!allowDetailTransition()) return;
  navigationOpen.value = false;
  state.filter = { listIds: [id] };
  navigate('tasks', { list: id, taskFilter: 'all' });
}
function changeTaskView(section: ToDooAppSection) {
  navigate(section, { ...props.selection });
}
function chooseDestination(section: ToDooAppSection) {
  if (!allowDetailTransition()) return;
  if (section === 'focus' && focusHistorySessionId.value) {
    focusHistorySessionId.value = undefined;
    focusHistoryRange.value = undefined;
    focusHistoryRequest.value++;
  }
  state.filter = {};
  navigate(section);
}
function openListHabits(id: string) {
  if (!allowDetailTransition()) return;
  state.filter = {};
  navigate('habits', { list: id });
}
function openActivityHistory(section: 'focus' | 'habits', range: { from: string; to: string }) {
  if (!allowDetailTransition()) return;
  if (section === 'focus') {
    focusOccurrence.value = '';
    focusHistorySessionId.value = undefined;
    focusHistoryRange.value = range;
    focusHistoryRequest.value++;
  } else {
    habitHistoryDate.value = range.to;
    habitHistoryRequest.value++;
  }
  chooseDestination(section);
}
async function openHabitFocusSession(id: string) {
  if (!allowDetailTransition() || state.busy || props.section !== 'habits') return;
  state.error = '';
  const token = ++habitFocusLinkEpoch;
  const datasetId = state.snapshot?.datasetId;
  const selection = JSON.stringify(props.selection);
  const current = () => token === habitFocusLinkEpoch && props.section === 'habits' &&
    state.snapshot?.datasetId === datasetId && JSON.stringify(props.selection) === selection;
  try {
    const snapshot = await model.request('/api/to-doo/state?kind=focusSession&ids=' + encodeURIComponent(id));
    if (!current()) return;
    const session = snapshot.focusSessions.find((entry: ToDooEntityMap['focusSession']) => entry.id === id && !entry.deletedAt);
    if (!session) {
      state.error = '这条来源专注记录暂不可用。';
      return;
    }
    if (!allowDetailTransition() || state.busy) return;
    focusOccurrence.value = '';
    focusHistoryRange.value = undefined;
    focusHistorySessionId.value = session.id;
    focusHistoryRequest.value++;
    state.filter = {};
    navigate('focus', { appPage: 'history' });
  } catch (cause) {
    if (current()) state.error = cause instanceof Error ? cause.message : String(cause);
  }
}
async function searchAllTasks() {
  if (!allowDetailTransition()) return;
  const query = state.filter.query?.trim();
  state.filter = query ? { query } : {};
  if (props.section === 'tasks' && !props.selection.list && quickView.value === 'all')
    await model.load({
      ...state.query,
      view: 'tasks',
      listIds: undefined,
      filter: { ...state.filter },
      cursor: undefined,
    });
  else navigate('tasks', { taskFilter: 'all' });
}
function taskSaved(value: ToDooTaskPlacement) {
  if (props.section === 'stats') {
    taskDestination.value = {
      message: `已保存「${value.title}」`,
      label: '查看任务',
      section: 'tasks',
      selection: {
        taskFilter: 'all',
        task: value.taskId,
        ...(value.listId ? { list: value.listId } : {}),
      },
    };
    return;
  }
  if (!showTaskScope.value && props.section !== 'calendar') return;
  const remainsVisible = model
    .items()
    .some(
      (item) =>
        item.task.id === value.taskId &&
        (quickView.value !== 'inbox' || item.task.listId === null) &&
        (props.section !== 'calendar' ||
          toDooItemMatchesDateRange(
            item,
            state.query.from || calendarDate.value,
            state.query.to || calendarDate.value,
            state.snapshot?.settings.timeZone,
          )),
    );
  if (remainsVisible) return;
  if (
    (props.selection.list || quickView.value === 'inbox') &&
    value.listId !== (props.selection.list || null)
  ) {
    const name = value.listId
      ? lists.value.find((list) => list.id === value.listId)?.name || '新清单'
      : '收集箱';
    taskDestination.value = {
      message: `已将「${value.title}」移到「${name}」`,
      label: value.listId ? '查看清单' : '查看收集箱',
      section: 'tasks',
      selection: value.listId ? { list: value.listId, taskFilter: 'all' } : { taskFilter: 'inbox' },
    };
  } else if (
    value.planDates.length &&
    !scopeFilters.value.length &&
    (props.section === 'calendar' || ['today', 'upcoming'].includes(quickView.value))
  ) {
    const date = [...value.planDates].sort()[0];
    taskDestination.value = {
      message: `「${value.title}」已安排到${toDooDateLabel(date, calendarToday.value)}`,
      label: '查看安排',
      section: 'calendar',
      selection: { date, calendarView: 'month' },
    };
  } else {
    taskDestination.value = {
      message: `「${value.title}」已保存，当前范围不包含这项任务`,
      label: '查看任务',
      section: 'tasks',
      selection: { taskFilter: 'all', task: value.taskId },
    };
  }
}
function openTaskDestination() {
  if (!allowDetailTransition()) return;
  const target = taskDestination.value;
  if (!target) return;
  state.filter = {};
  detailOpen.value = false;
  navigate(target.section, target.selection);
}
const unread = computed(
  () =>
    state.snapshot?.reminderUnreadCount ??
    state.snapshot?.reminderEvents.filter(
      (event) =>
        !event.deletedAt &&
        event.userState === 'unread' &&
        (event.firstRaisedAt || event.scheduledAt <= new Date().toISOString()),
    ).length ??
    0,
);
async function markEveryReminder() {
  const review = reviewRef.value;
  if (!review || !unread.value) return;
  if (review.limitedScope && !await confirmation.ask(
    '这会将通知中心的全部 ' + unread.value + ' 条未读提醒标为已读，包括当前筛选之外的提醒。',
    { title: '全部标为已读？' },
  )) return;
  if (props.section === 'notifications' && review === reviewRef.value) await review.markAll();
}
const taskSections = ['overview', 'tasks', 'board', 'matrix'];
const modulePage = computed(() =>
  ['habits', 'focus', 'overview', 'stats', 'anniversaries', 'notifications'].includes(props.section),
);
let quickDate = calendarToday.value;
watch([calendarToday, () => state.busy, () => state.loading], ([date, busy, loading]) => {
  if (busy || loading || date === quickDate) return;
  const previous = quickDate;
  quickDate = date;
  const view = quickView.value;
  if (props.section === 'overview' && state.query.view === 'overview') {
    void model.load();
    return;
  }
  if (!taskSections.includes(props.section) || state.query.view !== props.section ||
      (view !== 'today' && view !== 'upcoming')) return;
  const baseline = toDooQuickFilter({}, view, previous);
  const updated = toDooQuickFilter({}, view, date);
  const filter = { ...state.filter };
  if (filter.from !== baseline.from || filter.to !== baseline.to) return;
  filter.from = updated.from;
  filter.to = updated.to;
  state.filter = filter;
  void model.load({ ...state.query, filter, cursor: undefined });
});
const showTaskScope = computed(() =>
  ['tasks', 'board', 'matrix', 'timeline'].includes(props.section),
);
const viewTitle = computed(() => ({board:'看板',matrix:'四象限',timeline:'时间线'} as Partial<Record<ToDooAppSection,string>>)[props.section]);
function chooseViewScope(view:ToDooQuickFilter,list?:string) {
  if (!allowDetailTransition()) return;
  if (props.selection.list===list && quickView.value===view) return;
  navigate(props.section,{date:props.selection.date,calendarView:props.selection.calendarView,list,taskFilter:view});
}
function openPlanner(){
  const selection={...props.selection};
  if(props.section==='calendar'||props.section==='timeline'){
    selection.date=calendarDate.value;
    selection.calendarView=props.selection.calendarView||'month';
  }
  emit('planner',selection, JSON.parse(JSON.stringify(state.filter)));
}
const scopeTitle = computed(() =>
  props.selection.list
    ? title.value
    : toDooQuickViews.find((view) => view.id === quickView.value)?.name ||
      {
        overdue: '逾期',
        unscheduled: '未安排',
        blocked: '受阻',
        done: '已完成',
        archived: '已归档',
        trash: '回收站',
      }[quickView.value as 'overdue' | 'unscheduled' | 'blocked' | 'done' | 'archived' | 'trash'] ||
      '所有任务',
);
const extraFilters = computed(() =>
  toDooAdditionalFilters(state.filter, quickView.value, calendarToday.value, props.selection.list),
);
const filterCatalog = computed(() => ({ lists: lists.value, tags: state.snapshot?.tags }));
const scopeFilters = computed(() => toDooFilterSummary(extraFilters.value, filterCatalog.value));
const filterChips = computed(() => {
  const keys = ['query', 'overdue', 'priorities', 'statuses', 'tagIds'] as const;
  return keys.flatMap(key => {
    const value = extraFilters.value[key];
    if (!value) return [];
    const [label] = toDooFilterSummary({ [key]: value }, filterCatalog.value);
    return label ? [{ key, label: key === 'overdue' ? '已逾期' : label }] : [];
  });
});
async function changeScopeFilter(patch: ToDooFilter) {
  if (!allowDetailTransition() || state.busy || state.pendingMutation) return;
  const filter = { ...state.filter, ...patch };
  state.filter = filter;
  await model.load({ ...state.query, filter, cursor: undefined });
}
async function removeScopeFilter(key: keyof ToDooFilter) {
  const preset = toDooQuickFilter({}, quickView.value, calendarToday.value);
  const trigger = document.activeElement;
  await changeScopeFilter({ [key]: preset[key] });
  if (trigger && !trigger.isConnected && document.activeElement === document.body)
    workspaceRef.value?.querySelector<HTMLElement>('.todo-active-filter, .todo-filter-toggle')?.focus();
}
async function clearScopeFilters() {
  if (!allowDetailTransition()) return;
  if (props.selection.list && quickView.value !== 'all') {
    state.filter = { listIds: [props.selection.list] };
    navigate(props.section, { ...props.selection, taskFilter: 'all' });
    return;
  }
  state.filter = toDooQuickFilter(
    props.selection.list ? { listIds: [props.selection.list] } : {},
    quickView.value,
    calendarToday.value,
  );
  await model.load({
    ...state.query,
    filter: { ...state.filter },
    cursor: undefined,
  });
}
const collectionLabels: Partial<Record<ToDooEntityKind, string>> = {
  task: '任务',
  occurrence: '执行实例',
  timeBlock: '时间安排',
  habit: '习惯',
  habitEntry: '习惯记录',
  anniversary: '纪念日',
  focusTopic: '专注项目',
  focusSession: '专注记录',
  reminderEvent: '通知',
  outcome: '成果',
  record: '推进记录',
  activity: '历史',
  review: '复盘',
  list: '目标与清单',
  section: '分组',
  tag: '标签',
  view: '保存视图',
  template: '模板',
  calendarEvent: '日历事件',
  calendarSource: '日历来源',
};
const sectionKinds: Record<ToDooAppSection, ToDooEntityKind[]> = {
  overview: ['task', 'occurrence', 'list', 'outcome'],
  tasks: ['task', 'occurrence', 'section', 'tag', 'view'],
  board: ['task', 'occurrence', 'section', 'tag'],
  matrix: ['task', 'occurrence'],
  calendar: [
    'task',
    'occurrence',
    'timeBlock',
    'calendarEvent',
    'habit',
    'habitEntry',
    'anniversary',
  ],
  timeline: ['task', 'occurrence', 'timeBlock'],
  focus: ['task', 'occurrence'],
  habits: ['habit'],
  anniversaries: ['anniversary'],
  stats: ['outcome', 'record', 'review', 'focusSession', 'habitEntry'],
  notifications: ['reminderEvent'],
  settings: ['list', 'tag', 'view', 'template', 'calendarSource'],
};
const moreCollections = computed(() =>
  sectionKinds[props.section].filter((kind) => state.snapshot?.collectionPages?.[kind]?.nextCursor),
);
function navigate(section: ToDooAppSection, selection: ToDooSelection = {}) {
  if (!allowDetailTransition()) return;
  navigationOpen.value = false;
  if (props.section === 'settings' && section !== 'settings') {
    void requestSectionLeave(section).then((allowed) => {
      if (allowed) emit('navigate', section, selection);
    });
  } else emit('navigate', section, selection);
}
function createPageTask(seed?: ToDooCreateSeed) {
  create(
    undefined,
    undefined,
    ['calendar', 'timeline'].includes(props.section)
      ? { planDate: calendarDate.value, ...seed }
      : seed,
  );
}
function create(parent?: string, sectionId?: string | null, seed?: ToDooCreateSeed) {
  if (!allowDetailTransition()) return;
  const context: ToDooCreateSeed = {
    initialStatus: 'todo',
    priority: 'none',
    tagIds: [],
    planDate: '',
    ...(['today', 'upcoming'].includes(quickView.value)
      ? { planDate: toDooLocalDate(new Date(), state.snapshot?.settings.timeZone) }
      : {}),
    ...(state.filter.tagIds?.length ? { tagIds: [...state.filter.tagIds] } : {}),
    ...(state.filter.priorities?.length === 1 ? { priority: state.filter.priorities[0] } : {}),
    ...seed,
    ...(sectionId !== undefined ? { sectionId } : {}),
  };
  const list = seed?.listId !== undefined ? seed.listId || undefined : props.selection.list;
  model.newTaskDraft(parent, list, context);
  taskDraftsOpen.value = false;
  creating.value = true;
  parentId.value = parent;
  creatingListId.value = list;
  detailOpen.value = true;
}
function open(item: ToDooItem) {
  if (!allowDetailTransition()) return false;
  if (detailOpen.value && document.activeElement &&
      !detailLayer.value?.contains(document.activeElement) &&
      workspaceRef.value?.contains?.(document.activeElement)) detailOpener = document.activeElement as HTMLElement;
  model.selectTask(item.task.id, item.occurrence?.id);
  detailOpen.value = true;
  creating.value = false;
  navigate(props.section, {
    ...props.selection,
    task: item.task.id,
    occurrence: item.occurrence?.id,
  });
  return true;
}
async function stepDetail(direction: 'previous' | 'next') {
  const target = adjacentTasks.value?.[direction];
  if (!target || state.busy || state.pendingMutation || !open(target)) return;
  await nextTick();
  if (!detailOpen.value || state.selectedTaskId !== target.task.id ||
      state.selectedOccurrenceId !== (target.occurrence?.id || '')) return;
  const button = await taskViewsRef.value?.revealTask(target.key);
  if (button) {
    detailOpener = button;
    button.scrollIntoView({ block: 'nearest', inline: 'nearest' });
  }
  const header = detailLayer.value?.querySelector('header');
  const control = header?.querySelector<HTMLElement>('[data-step="' + direction + '"]:not(:disabled)') ||
    header?.querySelector<HTMLElement>('[data-step]:not(:disabled)');
  control?.focus({ preventScroll: true });
}
async function selectTask(id: string, occurrence?: string) {
  if ((id !== state.selectedTaskId || occurrence !== state.selectedOccurrenceId) && !allowDetailTransition()) return;
  const intent = ++detailSelectionIntent, section = props.section;
  const routeTask = props.selection.task, routeOccurrence = props.selection.occurrence;
  const current = () => intent === detailSelectionIntent && props.section === section &&
    props.selection.task === routeTask && props.selection.occurrence === routeOccurrence;
  if (!await model.ensureTaskContext(id, occurrence, current) || !current() || !allowDetailTransition()) return;
  model.selectTask(id, occurrence);
  creating.value = false;
  detailOpen.value = true;
  navigate(props.section, {
    ...props.selection,
    task: id,
    occurrence: model.state.selectedOccurrenceId || undefined,
  });
}
function continueNewDraft(key: string) {
  if (!allowDetailTransition()) {
    taskDraftsOpen.value = false;
    draftManagerOpen.value = false;
    return;
  }
  const retained = retainedTaskDrafts.value.find((entry) => entry.key === key);
  if (!retained) return;
  taskDraftsOpen.value = false;
  creating.value = true;
  parentId.value = retained.parentTaskId || undefined;
  // Empty string explicitly identifies the original inbox draft, even if the
  // current route or the parent task now belongs to another list.
  creatingListId.value = retained.listId || '';
  detailOpen.value = true;
}
function allowDetailTransition() {
  if (!detailOpen.value || !detailRef.value?.hasInvalidInput?.()) return true;
  navigationOpen.value = false;
  taskDraftsOpen.value = false;
  draftManagerOpen.value = false;
  detailRef.value.validate?.();
  return false;
}
function closeDetail() {
  if (!allowDetailTransition()) return;
  creating.value = false;
  detailOpen.value = false;
  navigate(props.section, { ...props.selection, task: undefined, occurrence: undefined });
}
function startTaskFocus(occurrenceId?: string) {
  if (!allowDetailTransition()) return;
  focusOccurrence.value = occurrenceId || '';
  focusContextPending.value = !!occurrenceId;
  detailOpen.value = false;
  chooseDestination('focus');
}
function consumeFocusTaskContext() {
  focusOccurrence.value = '';
  if (!state.loading) focusContextPending.value = false;
}
function openReminderSource(source: ToDooReminderSource) {
  navigate(source.section, toDooReminderSelection(source));
}
let reviewViewBeforeEditor: ToDooSnapshot | undefined;
function editDirectoryList(list: ToDooEntityMap['list']) {
  navigationOpen.value = false;
  void edit('list', list);
}
async function deleteDirectoryList(list: ToDooEntityMap['list']) {
  if (state.busy || !allowDetailTransition()) return;
  navigationOpen.value = false;
  const confirmed = await confirmation.ask(
    '将「' + list.name + '」和其中的任务移入回收站？如需保留任务，请先移到其他清单。',
    { title: '删除清单', danger: true },
  );
  if (confirmed && await model.removeEntity('list', list, false, true))
    await finishListRemoval(list.id);
}
async function finishListRemoval(id: string) {
  if (editor.value?.kind === 'list' && editor.value.entity?.id === id) await closeEditor();
  else await loadLists();
  if (props.selection.list === id) await chooseQuickView('all');
}
function createDirectoryChildList(parentId: string) {
  navigationOpen.value = false;
  void edit('list', undefined, { kind: 'list', parentId });
}
async function edit(kind: ToDooEntityKind, entity?: Record<string, any>, seed?: Record<string, any>) {
  const linkedOccurrence = kind === 'timeBlock' ? entity?.occurrenceId || seed?.occurrenceId : undefined;
  if (linkedOccurrence) {
    const occurrence = state.snapshot?.occurrences.find(value => value.id === linkedOccurrence);
    if (occurrence) {
      await model.ensureTask(occurrence.taskId);
      await selectTask(occurrence.taskId, occurrence.id);
      await nextTick();
      detailRef.value?.openProperty('plan');
      return;
    }
  }
  reviewViewBeforeEditor =
    props.section === 'stats' && state.snapshot?.statistics.scope === 'period'
      ? JSON.parse(JSON.stringify(state.snapshot))
      : undefined;
  editor.value = { kind, entity, seed };
  state.error = '';
}
async function closeEditor() {
  const closed = editor.value;
  const section = props.section;
  const taskId = state.selectedTaskId,
    occurrenceId = state.selectedOccurrenceId;
  const linkedOccurrence =
    closed?.kind === 'timeBlock'
      ? closed.entity?.occurrenceId || closed.seed?.occurrenceId
      : undefined;
  const calendarQuery = ['calendar', 'timeline'].includes(section)
    ? { ...state.query, ...currentDateRange(), cursor: undefined }
    : undefined;
  const refreshLists = editor.value?.kind === 'list';
  editor.value = undefined;
  if (refreshLists) void loadLists();
  if (
    reviewViewBeforeEditor &&
    props.section === 'stats' &&
    state.snapshot?.statistics.scope !== 'period'
  ) {
    model.acceptSnapshot(reviewViewBeforeEditor);
    void model.load({ ...state.query, cursor: undefined });
  }
  reviewViewBeforeEditor = undefined;
  // Mutation replies use a general working set. Restore the actual displayed calendar interval.
  if (
    calendarQuery &&
    closed &&
    ['timeBlock', 'calendarEvent', 'habit', 'anniversary'].includes(closed.kind)
  )
    await model.load(calendarQuery);
  if (
    linkedOccurrence &&
    linkedOccurrence === occurrenceId &&
    taskId &&
    detailOpen.value &&
    !creating.value
  ) {
    await model.ensureTask(taskId);
    if (
      props.section !== section ||
      state.selectedTaskId !== taskId ||
      state.selectedOccurrenceId !== occurrenceId
    )
      return;
    const value = model.draft();
    if (value && !model.dirty())
      taskSaved({
        taskId,
        title: value.task.title,
        listId: value.task.listId,
        planDates: value.blocks
          .filter((block) => !block.deletedAt)
          .map(
            (block) =>
              toDooDisplayTime(block.start, state.snapshot?.settings.timeZone || 'UTC').date,
          ),
      });
  }
}
async function retryOriginal() {
  const pending = state.pendingMutation;
  const action = pending?.action;
  const affectsList = pending?.action === 'import_entities'
    ? pending.payload.entities.some(entry => entry.kind === 'list')
    : !!pending && 'kind' in pending.payload && pending.payload.kind === 'list';
  const fromDetail = creating.value && detailOpen.value;
  const result = await model.retryPending();
  if (result && pending?.action === 'delete_entity' && pending.payload.kind === 'list' && !pending.payload.restore)
    await finishListRemoval(pending.payload.id);
  else if (result && affectsList) void loadLists();
  if (result && action === 'create_task' && state.selectedTaskId && fromDetail)
    created(state.selectedTaskId);
}
function created(id: string) {
  creating.value = false;
  detailOpen.value = true;
  const value = model.draft();
  if (value?.task.id === id)
    taskSaved({
      taskId: id,
      title: value.task.title,
      listId: value.task.listId,
      planDates: value.blocks
        .filter((block) => !block.deletedAt)
        .map(
          (block) => toDooDisplayTime(block.start, state.snapshot?.settings.timeZone || 'UTC').date,
        ),
    });
  if (props.section === 'stats' && taskDestination.value)
    taskDestination.value.message = `已创建「${value?.task.title || '下一步任务'}」`;
  navigate(props.section, {
    ...props.selection,
    task: id,
    occurrence: model.state.selectedOccurrenceId || undefined,
  });
}
function hasUnsavedChanges() {
  return (
    state.busy || state.toggles.size > 0 ||
    !!outcomeRef.value?.hasUnsavedChanges() ||
    bulkOpen.value ||
    model.hasUnsavedChanges() ||
    !!detailRef.value?.hasUnsavedChanges() ||
    !!detailRef.value?.hasInvalidInput?.() ||
    !!editorRef.value?.hasUnsavedChanges() ||
    !!settingsRef.value?.hasUnsavedChanges?.()
  );
}
async function requestLeave(): Promise<boolean> {
  if (state.busy || state.toggles.size) {
    state.notice = '正在保存，请等待完成后离开';
    return false;
  }
  if (!hasUnsavedChanges()) return true;
  if (leaving.value) return false;
  leaving.value = true;
  void nextTick(() =>
    document.querySelector<HTMLElement>('.todo-leave-modal button')?.focus({ preventScroll: true }),
  );
  return new Promise((resolve) => (leaveResolver = resolve));
}
async function requestSectionLeave(nextSection: ToDooAppSection): Promise<boolean> {
  if (!allowDetailTransition()) return false;
  if (props.section !== 'settings' || nextSection === 'settings') return true;
  if (!state.busy && !settingsRef.value?.hasUnsavedChanges?.()) return true;
  return requestLeave();
}
function finishLeave(answer: boolean) {
  leaving.value = false;
  if (answer) {
    if (props.section === 'settings') settingsVersion.value++;
    Object.keys(state.drafts).forEach(key => model.discardTaskDraft(key));
    for (const entry of retainedTaskDrafts.value)
      model.clearNewTaskDraft(entry.parentTaskId || undefined, entry.listId || '');
    editor.value = undefined;
    bulkOpen.value = false;
    outcomeNote.value = undefined;
    outcomeNoteOpen.value = false;
    creating.value = false;
    detailOpen.value = false;
  }
  leaveResolver?.(answer);
  leaveResolver = undefined;
}
function hasNonRecoverableChanges() {
  return !!outcomeRef.value?.hasUnsavedChanges() || bulkOpen.value ||
    !!editorRef.value?.hasUnsavedChanges() || !!settingsRef.value?.hasUnsavedChanges?.() ||
    !!detailRef.value?.hasInvalidInput?.();
}
function keepDraftsAndLeave() {
  if (hasNonRecoverableChanges() || !model.flushRecovery()) return;
  leaving.value = false;
  leaveResolver?.(true);
  leaveResolver = undefined;
}
function openOutcomeNote() {
  if (model.dirty()) {
    state.error = '请先保存任务内容，再创建成果笔记';
    return;
  }
  const draft = model.draft();
  if (!draft?.occurrence) return;
  const retained = outcomeNote.value;
  const differentOccurrence = retained && retained.occurrence.id !== draft.occurrence.id;
  if (differentOccurrence && outcomeRef.value?.hasUnsavedChanges()) {
    const date = retained.occurrence.scheduledDate || retained.occurrence.due?.date;
    state.notice = `已保留「${retained.task.title}」${date ? '（' + date + '）' : ''}的成果草稿，请先继续处理。保存后仍关联这次行动。`;
    outcomeNoteOpen.value = true;
    return;
  }
  if (!retained || differentOccurrence)
    outcomeNote.value = {
      task: JSON.parse(JSON.stringify(draft.task)),
      occurrence: JSON.parse(JSON.stringify(draft.occurrence)),
    };
  outcomeNoteOpen.value = true;
}
async function resumeOutcome(operation: ToDooEntityMap['operation']) {
  if (
    outcomeNote.value &&
    outcomeRef.value?.hasUnsavedChanges() &&
    outcomeNote.value.operation?.id !== operation.id
  ) {
    state.notice = '请先继续处理已保留的成果表单';
    outcomeNoteOpen.value = true;
    return;
  }
  try {
    let occurrence = state.snapshot?.occurrences.find((o) => o.id === operation.occurrenceId);
    if (!occurrence) {
      const data = await model.request(
        '/api/to-doo/state?kind=occurrence&ids=' +
          encodeURIComponent(operation.occurrenceId) +
          '&limit=1',
      );
      model.acceptSnapshot(data, true);
      occurrence = data.occurrences[0];
    }
    if (!occurrence) {
      state.error = '原行动的执行记录暂不可用，已保存成果仍保留';
      return;
    }
    await model.ensureTask(occurrence.taskId);
    const task = state.snapshot?.tasks.find((t) => t.id === occurrence!.taskId);
    if (!task) {
      state.error = '原任务暂不可用，请先核对回收站或同步状态';
      return;
    }
    outcomeNote.value = {
      task: JSON.parse(JSON.stringify(task)),
      occurrence: JSON.parse(JSON.stringify(occurrence)),
      operation: JSON.parse(JSON.stringify(operation)),
    };
    outcomeNoteOpen.value = true;
  } catch (e) {
    state.error = e instanceof Error ? e.message : String(e);
  }
}
async function back() {
  // The workspace host guards the return, including its note navigation context.
  if (props.hostedNavigation || (await requestLeave())) emit('back');
}
function beforeUnload(event: BeforeUnloadEvent) {
  const retained = model.flushRecovery();
  if (state.toggles.size || (hasUnsavedChanges() && (hasNonRecoverableChanges() || !retained))) {
    event.preventDefault();
    event.returnValue = '';
  }
}
window.addEventListener('beforeunload', beforeUnload);
function reminderChanged(event?: Event) {
  if ((event as CustomEvent | undefined)?.detail?.workspaceAlreadyLoaded === true) return;
  if (!state.busy) void model.load();
}
window.addEventListener('dooknow-to-doo-changed', reminderChanged);
onBeforeUnmount(() => {
  model.cancelView();
  window.removeEventListener('beforeunload', beforeUnload);
  window.removeEventListener('dooknow-to-doo-changed', reminderChanged);
  leaveResolver?.(false);
});
function currentDateRange(): Pick<ToDooQuery, 'from' | 'to'> {
  const today = toDooLocalDate(new Date(), state.snapshot?.settings.timeZone ?? 'UTC');
  const anchor = props.selection.date || today;
  if (props.section === 'calendar' || props.section === 'timeline')
    return toDooCalendarRange(
      anchor,
      props.section === 'timeline' ? 'timeline' : props.selection.calendarView || 'month',
      state.snapshot?.settings.weekStartsOn ?? 1,
    );
  return props.section === 'stats'
    ? reviewRange.value || { from: shiftToDooDate(today, -6), to: today }
    : {};
}
watch(
  [
    () => props.section,
    () => props.selection.date,
    () => props.selection.list,
    () => props.selection.calendarView,
    () => props.selection.taskFilter,
  ] as const,
  async (_current, previous, onCleanup) => {
    let live = true;
    onCleanup(() => {
      live = false;
    });
    const initialRange = currentDateRange();
    if (props.section !== 'focus') focusContextPending.value = false;
    preloadSection(props.section);
    // Restore the in-memory snapshot only on return from planning. It must not
    // be serialized as a route or override later changes made by the user.
    const restoring = !previous.length && !!props.initialFilter;
    if (restoring) state.filter = JSON.parse(JSON.stringify(props.initialFilter));
    else if (!previous.length || previous[4] !== props.selection.taskFilter)
      state.filter = toDooQuickFilter(
        state.filter,
        quickView.value,
        toDooLocalDate(new Date(), state.snapshot?.settings.timeZone),
      );
    if (!restoring && (!previous.length || previous[2] !== props.selection.list))
      state.filter.listIds = props.selection.list ? [props.selection.list] : [];
    await model.load({
      view: props.section,
      listIds: quickView.value === 'inbox' ? ['inbox'] : undefined,
      ...initialRange,
      ...(props.section === 'notifications' ? { sort: 'recent' as const, raisedOnly: true } : {}),
      limit: 200,
      filter: props.section === 'calendar'
        ? { ...state.filter, ...initialRange }
        : [...taskSections, 'timeline'].includes(props.section) ? state.filter : undefined,
    });
    if (!live) return;
    if (props.section === 'focus') focusContextPending.value = false;
    const resolvedRange = currentDateRange();
    if (
      state.query.view === props.section &&
      state.query.from === initialRange.from &&
      state.query.to === initialRange.to &&
      (resolvedRange.from !== initialRange.from || resolvedRange.to !== initialRange.to)
    ) {
      await model.load({ ...state.query, ...resolvedRange, cursor: undefined,
        ...(props.section === 'calendar' ? { filter: { ...state.filter, ...resolvedRange } } : {}),
      });
      if (!live) return;
    }
    if (hasTaskDirectory.value) void loadLists();
    // A deep link can load before the dataset's timezone is known.
    if (state.snapshot && ['today', 'upcoming', 'overdue'].includes(quickView.value)) {
      const corrected = toDooQuickFilter(
        state.filter,
        quickView.value,
        toDooLocalDate(new Date(), state.snapshot.settings.timeZone),
      );
      if (
        corrected.from !== state.filter.from ||
        corrected.to !== state.filter.to ||
        corrected.dueBefore !== state.filter.dueBefore
      ) {
        state.filter = corrected;
        await model.load({ ...state.query, filter: corrected, cursor: undefined });
      }
    }
    if (props.selection.task) {
      await selectLinkedTask(props.selection.task, props.selection.occurrence);
    }
  },
  { immediate: true },
);
watch(
  () => [props.selection.task, props.selection.occurrence] as const,
  async ([id, occurrenceId]) => {
    if (id) {
      await selectLinkedTask(id, occurrenceId);
      creating.value = false;
    } else if (!creating.value) detailOpen.value = false;
  },
);
defineExpose({ hasUnsavedChanges, requestLeave, requestSectionLeave });
</script>
<template>
  <AConfigProvider :theme="activeToDooTheme">
  <section
    ref="workspaceRef"
    class="to-doo-workspace todo-two-level-navigation"
    :style="directoryWidth ? { '--todo-resized-directory-width': directoryWidth + 'px' } : undefined"
    :class="{
      'todo-compact': density === 'compact',
      'todo-has-detail': detailOpen,
      'todo-detail-docked': detailOpen && !detailOverlay,
      'todo-navigation-condensed': condensedNavigation,
      'todo-task-navigation': hasTaskDirectory,
      'todo-hosted-navigation': hostedNavigation,
      'todo-task-page': section === 'tasks' || section === 'overview',
      'todo-task-overview-page': section === 'overview',
      'todo-page-calendar': section === 'calendar',
      'todo-page-timeline': section === 'timeline',
    }"
    aria-label="To Doo 行动工作空间"
  >
    <div class="todo-topbar">
      <ToDooNotebookLink @back="back" />
      <div class="todo-topbar-brand" aria-label="To Doo">
        <span class="todo-app-mark"><ToDooIcon name="check" :size="16" /></span><span>To Doo</span>
      </div>
      <AButton
        type="text"
        class="todo-navigation-trigger"
        aria-label="功能导航"
        aria-haspopup="dialog"
        :aria-expanded="navigationOpen"
        @click="openNavigation"
        ><ToDooIcon name="menu" :size="18" /><span>菜单</span
        ><small v-if="unread">{{ unread }}</small></AButton
      >
      <button
        v-if="section === 'tasks' && !selection.list && quickView === 'today'"
        class="todo-today-date"
        type="button"
        title="查看今日日历"
        aria-label="查看今日日历"
        @click="chooseDestination('calendar')"
      >
        <ToDooIcon name="calendar" :size="16" />
        <time :datetime="calendarToday">{{ todayLabel }}</time>
      </button>
      <span class="todo-spacer"></span>
      <AButton v-if="['calendar','timeline','stats'].includes(section)" type="text" size="small" @click="openPlanner">排期与统计</AButton>
      <APopover trigger="click" :placement="viewportWidth >= 860 ? 'left' : 'bottomRight'" overlay-class-name="todo-interface-options-popup">
        <template #content
          ><div class="todo-workspace-menu">
            <DensitySwitch />
            <div v-if="relatedProjects.length" class="project-return" role="group" aria-label="关联项目">
              <AButton v-for="item in relatedProjects" :key="item.destination.project" type="text" @click="emit('project',item.destination.project)">打开项目 · {{item.title}}</AButton>
            </div>
            <details class="optional-modules">
              <summary>模块显示</summary>
              <label v-for="id in optionalModules" :key="id">
                <input type="checkbox" :checked="!hiddenModules.includes(id)" @change="toggleModule(id)" />
                {{nav.find(row=>row[0]===id)?.[1]}}
              </label>
              <small>只影响本机导航，记录和提醒保留。</small>
            </details>
            <AButton v-if="!['calendar','timeline','stats'].includes(section)" type="text" @click="openPlanner">排期与统计</AButton>
            <AButton type="text" :disabled="state.loading || state.busy" @click="model.load()"
              >刷新内容</AButton
            >
          </div></template
        >
        <AButton type="text" size="small" aria-label="显示选项"><ToDooIcon name="more" /></AButton>
      </APopover>
    </div>
    <aside :id="directoryId" class="todo-sidebar" aria-label="To Doo 侧栏" @focusin="rememberSidebarFocus" @focusout="forgetVisibleSidebarFocus">
      <ToDooNavigation
        layout="split"
        :directory-collapsed="condensedNavigation"
        :hosted-navigation="hostedNavigation"
        :date="calendarDate"
        :today="calendarToday"
        :calendar-view="selection.calendarView"
        :section="section"
        :quick-view="quickView"
        :list-id="selection.list"
        :lists="directoryLists"
        :pending-counts="listCounts"
        :list-move-disabled="listMoveDisabled"
        @move-list="moveDirectoryList"
        :items="visibleNavigation"
        :list-loading="listLoading"
        :list-error="state.catalogError"
        :has-more-lists="false"
        :unread="unread"
        @navigate="chooseDestination"
        @quick="chooseQuickView"
        @list="chooseList"
        @edit-list="editDirectoryList"
        @delete-list="deleteDirectoryList"
        @new-child-list="createDirectoryChildList"
        @new-list="
          navigationOpen = false;
          edit('list', undefined, { kind: 'list' });
        "
        @load-lists="loadLists"
        @toggle-directory="toggleDirectory"
        @back="
          navigationOpen = false;
          back();
        "
      />
    </aside>
    <ToDooDirectoryResizer
      :active="hasTaskDirectory && !condensedNavigation && !compactNavigation"
      :controls="directoryId"
      :viewport-width="viewportWidth"
      :docked="detailOpen && !detailOverlay"
      @resize="directoryWidth = $event"
      @focusin="rememberSidebarFocus"
      @focusout="forgetVisibleSidebarFocus"
    />
    <ADrawer
      v-model:open="navigationOpen"
      placement="left"
      :width="288"
      :get-container="false"
      :root-style="{ position: 'fixed', inset: '0', zIndex: 1400 }"
      :z-index="1400"
      class="todo-navigation-drawer"
      :destroy-on-close="true"
      :closable="false"
      :autofocus="false"
      @after-open-change="navigationFocusChanged"
    >
      <div
        ref="navigationDialog"
        class="todo-sidebar todo-drawer-sidebar"
        role="dialog"
        aria-modal="true"
        aria-label="功能导航"
        tabindex="-1"
        @keydown.capture="trapNavigationFocus"
      >
        <div class="todo-drawer-heading">
          <h2>功能导航</h2>
          <AButton type="text" aria-label="关闭功能导航" @click="navigationOpen = false">×</AButton>
        </div>
        <ToDooNavigation
          :hosted-navigation="hostedNavigation"
          :date="calendarDate"
          :today="calendarToday"
          :calendar-view="selection.calendarView"
          :section="section"
          :quick-view="quickView"
          :list-id="selection.list"
          :lists="directoryLists"
          :pending-counts="listCounts"
          :list-move-disabled="listMoveDisabled"
          @move-list="moveDirectoryList"
          :items="visibleNavigation"
          :list-loading="listLoading"
          :list-error="state.catalogError"
          :has-more-lists="false"
          :unread="unread"
          @navigate="chooseDestination"
          @quick="chooseQuickView"
          @list="chooseList"
          @edit-list="editDirectoryList"
          @delete-list="deleteDirectoryList"
          @new-child-list="createDirectoryChildList"
          @new-list="
            navigationOpen = false;
            edit('list', undefined, { kind: 'list' });
          "
          @load-lists="loadLists"
          @back="
            navigationOpen = false;
            back();
          "
        />
      </div>
    </ADrawer>
    <main class="todo-main" :aria-busy="state.loading || state.waitingForWrite" @keydown.esc="closeFromTaskRow">
      <div
        v-if="(state.loading || state.waitingForWrite) && state.snapshot"
        class="todo-refresh-progress"
        role="status"
        aria-label="正在刷新 To Doo…"
        aria-live="polite"
      >
        <span class="todo-loading-sr-only">正在载入…</span>
      </div>
      <div class="todo-page" :class="{
        'todo-module-page': modulePage,
        'todo-page-matrix': section === 'matrix',
        'todo-page-tasks': section === 'tasks',
        'todo-page-focus': section === 'focus',
        'todo-page-habits': section === 'habits',
      }">
        <ToDooPageHeader :title="viewTitle || (showTaskScope ? scopeTitle : title)">
          <template v-if="viewTitle" #scope>
            <ADropdown :trigger="['click']" placement="bottomLeft" @open-change="open => { if(open) void loadLists() }">
              <button class="todo-view-scope" type="button" :aria-label="'任务范围 · '+scopeTitle" :title="scopeTitle">
                <span>{{scopeTitle}}</span>
                <small v-if="scopeFilters.length">{{scopeFilters.length}} 项筛选</small>
                <ToDooIcon name="chevron" :size="13"/>
              </button>
              <template #overlay>
                <AMenu class="todo-view-scope-menu" :selected-keys="[selection.list?'list:'+selection.list:quickView]">
                  <AMenuItem v-for="quick in toDooQuickViews" :key="quick.id" @click="chooseViewScope(quick.id)">{{quick.name}}</AMenuItem>
                  <AMenuItem v-for="item in lists.filter(l=>l.id!=='inbox')" :key="'list:'+item.id" @click="chooseViewScope('all',item.id)">{{item.name}}</AMenuItem>
                </AMenu>
              </template>
            </ADropdown>
          </template>
          <template #toolbar>
            <div v-if="section === 'calendar'" ref="calendarToolbarTarget" class="todo-calendar-toolbar-host" />
            <div v-else-if="viewportWidth <= 600 && (section === 'habits' || section === 'focus')"
              :key="section" ref="rhythmToolbarTarget" class="todo-rhythm-toolbar-host" />
          </template>
          <template v-if="section === 'tasks'" #title>
            <span class="todo-task-heading">
              <span class="todo-task-scope-icon" :style="{ '--scope-color': selectedList?.color || undefined }">
                <ToDooIcon :name="toDooTaskScopeIcon(quickView, selection.list)" :size="18" />
              </span>
              <span class="todo-task-heading-name">{{ scopeTitle }}</span>
            </span>
          </template>
          <template v-else-if="modulePage" #title>
            <span class="todo-module-heading">
              <span class="todo-task-scope-icon"><ToDooIcon :name="section" :size="18" /></span>
              {{ title }}
            </span>
          </template>
          <template
            v-if="
              taskSections.includes(section) ||
              [
                'calendar',
                'timeline',
                'focus',
                'habits',
                'anniversaries',
                'stats',
                'notifications',
                'settings',
              ].includes(section)
            "
            #actions
          >
            <AButton v-if="section === 'settings' && settingsRef?.activeTab === 'preferences' && settingsRef.dirty"
              html-type="button" size="small" :disabled="state.busy || state.loading" @click="settingsRef.discardPreferences()">
              撤销更改
            </AButton>
            <AButton
              v-if="section === 'settings' && settingsRef?.activeTab === 'preferences'"
              type="primary"
              class="todo-button todo-primary"
              :disabled="state.loading || state.busy || !settingsRef?.dirty"
              :loading="state.busy"
              @click="settingsRef?.submitPreferences()"
              >保存偏好</AButton
            >
            <AButton
              v-if="section === 'overview'"
              type="primary"
              class="todo-button todo-primary"
              aria-label="新建目标"
              @click="edit('list', undefined, { kind: 'goal' })"
              ><ToDooIcon name="plus" :size="16" />新建目标</AButton
            >
            <div
              v-if="
                ['tasks', 'board', 'matrix', 'calendar', 'timeline'].includes(section) &&
                !['done', 'archived', 'trash'].includes(quickView)
              "
              class="todo-task-create-actions"
              role="group"
              aria-label="新建任务与草稿"
              :class="{
                'todo-has-drafts': showTaskScope && (retainedTaskDrafts.length || retainedEdits.length || state.legacyRecoveryAvailable) && !creating,
                'todo-task-list-create': section === 'tasks',
              }"
            >
              <AButton
                :type="section === 'tasks' ? 'default' : 'primary'"
                class="todo-button todo-task-create-primary"
                :class="{ 'todo-primary': section !== 'tasks' }"
                aria-label="新建任务"
                @click="createPageTask()"
                title="新建任务"
                ><span>＋<span class="todo-create-task-label"> 新建<span class="todo-create-task-suffix">任务</span></span></span></AButton
              >
              <ADropdown
                v-if="showTaskScope && (retainedTaskDrafts.length || retainedEdits.length || state.legacyRecoveryAvailable) && !creating"
                v-model:open="taskDraftsOpen"
                :trigger="['click']"
                placement="bottomRight"
                overlay-class-name="todo-ant-popup todo-task-drafts-popup"
              >
                <AButton
                  :type="section === 'tasks' ? 'default' : 'primary'"
                  class="todo-button todo-task-drafts-trigger"
                  :class="{ 'todo-primary': section !== 'tasks' }"
                  aria-label="任务草稿"
                  title="任务草稿"
                  aria-haspopup="menu"
                  :aria-expanded="taskDraftsOpen"
                  ><ToDooIcon name="chevron" :size="14"
                /></AButton>
                <template #overlay>
                  <AMenu :selectable="false" aria-label="任务草稿">
                    <AMenuItem v-for="entry in retainedEdits" :key="'edit:' + entry.key" @click="continueTaskDraft(entry.key)">
                      <span class="todo-task-draft-title">{{ entry.title || '未命名任务' }}</span>
                      <span class="todo-task-draft-context">{{ entry.recovered ? '恢复的修改' : '未保存修改' }}</span>
                    </AMenuItem>
                    <AMenuItem
                      v-for="entry in retainedTaskDrafts"
                      :key="entry.key"
                      @click="continueNewDraft(entry.key)"
                    >
                      <span
                        class="todo-task-draft-title"
                        :title="entry.draft.title.trim() || '未命名任务'"
                        >{{ entry.draft.title.trim() || '未命名任务' }}</span
                      >
                      <span class="todo-task-draft-context"
                        >{{ entry.parentTaskId ? '子任务 · ' : ''
                        }}{{
                          entry.draft.listId
                            ? lists.find((list) => list.id === entry.draft.listId)?.name ||
                              '任务清单'
                            : '收集箱'
                        }}</span
                      >
                    </AMenuItem>
                    <AMenuItem key="manage-drafts" @click="taskDraftsOpen = false; draftManagerOpen = true">管理任务草稿…</AMenuItem>
                  </AMenu>
                </template>
              </ADropdown>
            </div>
            <div v-if="showTaskScope && section !== 'overview'" ref="taskToolbarTarget" class="todo-header-task-toolbar" />
            <AButton
              v-if="section === 'habits'"
              aria-label="＋ 新建习惯"
              type="primary"
              class="todo-button todo-primary"
              @click="edit('habit', undefined, { listId: selection.list || null })"
              ><ToDooIcon name="plus" :size="16" />新建习惯</AButton
            >
            <AButton
              v-if="section === 'anniversaries'"
              aria-label="＋ 新建纪念日"
              type="primary"
              class="todo-button todo-primary"
              @click="edit('anniversary')"
              ><ToDooIcon name="plus" :size="16" />新建纪念日</AButton
            >
            <AButton
              v-if="section === 'stats'"
              aria-label="＋ 写一篇复盘"
              type="primary"
              class="todo-button todo-primary"
              :disabled="
                state.loading ||
                state.busy ||
                state.snapshot?.statistics.scope !== 'period' ||
                !reviewRef?.createReview
              "
              @click="reviewRef?.createReview?.()"
              ><ToDooIcon name="plus" :size="16" />写一篇复盘</AButton
            >
            <AButton
              v-if="section === 'notifications'"
              type="text"
              class="todo-mark-all"
              :disabled="
                !unread ||
                state.loading ||
                state.busy ||
                !state.snapshot ||
                !!reviewRef?.actingReminder ||
                !reviewRef?.markAll
              "
              :loading="reviewRef?.markingAll"
              @click="markEveryReminder"
              ><ToDooIcon v-if="!reviewRef?.markingAll" name="check" :size="16" />全部标为已读{{ reviewRef?.limitedScope && unread ? ' (' + unread + ')' : '' }}</AButton
            >
          </template>
        </ToDooPageHeader>
        <div v-if="showTaskScope && scopeFilters.length" class="todo-task-scope">
          <button
            v-for="chip in filterChips"
            :key="chip.key"
            class="todo-active-filter"
            type="button"
            :disabled="state.busy || !!state.pendingMutation"
            :aria-label="'移除筛选 ' + chip.label"
            :title="chip.label"
            @click="removeScopeFilter(chip.key)"
          >
            <span>{{ chip.label }}</span><ToDooIcon name="close" :size="14" />
          </button>
          <details class="todo-scope-filters">
            <summary>筛选 {{ scopeFilters.length }} 项</summary>
            <ul>
              <li v-for="part in scopeFilters" :key="part">{{ part }}</li>
            </ul>
            <AButton type="link" @click="clearScopeFilters">清除筛选</AButton>
          </details>
        </div>

        <div v-if="state.error && !state.conflict && !detailOpen" class="todo-error todo-alert" role="alert">
          {{ state.error
          }}<AButton html-type="button" class="todo-link" @click="state.error = ''" type="link"
            >关闭提示</AButton
          >
        </div>
        <div v-if="state.conflict && !detailOpen" class="todo-error todo-alert" role="alert">
          <span>这份任务有更新需要比较，本地修改仍保留。</span>
          <AButton type="link" @click="detailOpen = true">打开任务核对</AButton>
        </div>
        <div v-if="taskDestination" class="todo-action-feedback" role="status">
          <span>{{ taskDestination.message }}</span
          ><AButton type="link" @click="openTaskDestination">{{ taskDestination.label }}</AButton>
        </div>
        <AButton
          v-if="createdNoteId && !detailOpen"
          class="todo-link todo-open-output"
          html-type="button"
          aria-label="打开成果笔记"
          @click="emit('open-note', createdNoteId)"
          type="link"
        >
          打开成果笔记 ↗
        </AButton>
        <p v-if="state.localWarning" class="todo-warning" role="alert">{{ state.localWarning }}</p>
        <p v-if="state.recoveryStatus === 'unavailable'" class="todo-warning" role="alert">此浏览器暂时无法保存恢复记录，请保存任务后再离开。</p>
        <div
          v-if="state.pendingMutation && !state.busy"
          class="todo-panel todo-pad todo-pending-request"
        >
          <h3>有一次提交的结果待核对</h3>
          <p>重试会继续原操作，不会重新创建一份。核对前先保留其他修改。</p>
          <span v-if="'title' in state.pendingMutation.payload" class="todo-muted">{{
            state.pendingMutation.payload.title
          }}</span
          ><AButton
            html-type="button"
            class="todo-button"
            :disabled="state.busy"
            @click="retryOriginal"
            type="default"
          >
            重试原操作
          </AButton>
        </div>
        <ToDooLoadingState v-if="state.loading && !state.snapshot" :section="section" embedded />
        <div v-if="!state.snapshot && !state.loading" class="todo-empty todo-panel">
          <p>暂时无法载入工作空间。</p>
          <AButton html-type="button" class="todo-button" @click="model.load()" type="default"
            >重新载入</AButton
          >
        </div>
        <div
          v-if="state.snapshot"
          class="todo-content"
          :class="{ 'todo-readable-list-content': section === 'tasks' }"
        >
          <KeepAlive
            ><ToDooTaskViews
              ref="taskViewsRef"
              :toolbar-target="taskToolbarTarget"
              v-if="taskSections.includes(section)"
              :model="model"
              :tree="tree"
              :section="section"
              :quick-view="quickView"
              :now="calendarNow"
              :scope-list-id="selection.list"
              @day-filter="changeScopeFilter"
              @focus-task="startTaskFocus"
              :creating="creating"
              v-model:density="density"
              @quick-filter="chooseQuickView"
              @clear-filters="clearScopeFilters"
              @search-all="searchAllTasks"
              @task-created="taskSaved"
              @habits="openListHabits"
              @bulk="bulkOpen = true"
              @open="open"
              @create="create"
              @list="chooseList"
              @edit="edit"
              @navigate="changeTaskView" /><ToDooCalendar
              v-else-if="section === 'calendar' || section === 'timeline'"
              :key="'calendar:' + pageAttempts.calendar"
              :model="model"
              :date="selection.date"
              :view="selection.calendarView || 'month'"
              :timeline="section === 'timeline'"
              :toolbar-target="section === 'calendar' ? calendarToolbarTarget : undefined"
              @open="open"
              @navigate="navigate(section, { ...selection, ...$event })"
              @task-view="changeTaskView"
              @create-task="createPageTask"
              @habits="chooseDestination('habits')"
              @edit="edit" /><ToDooRhythm
              v-else-if="section === 'focus' || section === 'habits' || section === 'anniversaries'"
              :key="'rhythm:' + pageAttempts.rhythm"
              :model="model"
              :section="section"
              :occurrence-id="focusOccurrence"
              :list-id="selection.list"
              :habit-id="selection.habit"
              :anniversary-id="selection.anniversary"
              :reminder-date="selection.date"
              :pane-target="rhythmToolbarTarget"
              :history-request="section === 'focus' ? focusHistoryRequest : habitHistoryRequest"
              :history-date="habitHistoryDate"
              :history-range="focusHistoryRange"
              :history-session-id="focusHistorySessionId"
              :context="pageContext"
              @context-change="changePageContext"
              @edit="edit"
              @list="chooseList"
              @open-note="emit('open-note', $event)"
              @focus-session="openHabitFocusSession"
              @all-habits="chooseDestination('habits')"
              @task-context-consumed="consumeFocusTaskContext"
              @task="selectTask" /><ToDooReview
              v-else-if="section === 'stats' || section === 'notifications'"
              :key="'review:' + pageAttempts.review"
              ref="reviewRef"
              :model="model"
              :section="section"
              :context="pageContext"
              @context-change="changePageContext"
              @open-note="id=>emit('open-note',id)"
              @note-created="id=>emit('note-created',id)"
              @edit="edit"
              @task="selectTask"
              @source="openReminderSource"
              @completed="chooseQuickView('done')"
              @history="openActivityHistory"
              @list="chooseList"
              @create-task="createPageTask"
              @navigate="chooseDestination" /><ToDooSettings
              v-else-if="section === 'settings'"
              :key="'settings-' + settingsVersion + ':' + pageAttempts.settings"
              ref="settingsRef"
              :model="model"
              :context="pageContext || 'preferences'"
              :has-page="!!pageContext"
              @back-to-categories="navigate('settings', { ...selection, appPage: undefined })"
              @context-change="changePageContext"
              @resume-outcome="resumeOutcome"
              @delete-list="deleteDirectoryList"
              @task-scope="chooseQuickView"
              @open-mcp-settings="emit('open-mcp-settings')"
              @open-note="emit('open-note', $event)"
              @edit="edit"
          /></KeepAlive>
          <div v-if="moreCollections.length" class="todo-load-more">
            <span>当前工作集分批载入，历史记录按需读取</span>
            <AButton
              v-for="kind in moreCollections"
              :key="kind"
              html-type="button"
              class="todo-button"
              :disabled="state.loading || state.collectionLoading || state.busy || state.toggles.size > 0"
              @click="model.nextCollectionPage(kind)"
              type="default"
            >
              继续载入{{ collectionLabels[kind] || kind }}
            </AButton>
          </div>
          <ToDooDisclosure v-if="state.snapshot.warnings.length" class="todo-warnings">
            <template #header>{{ state.snapshot.warnings.length }} 项内容需要核对</template>
            <p v-for="(w, i) in state.snapshot.warnings" :key="i">{{ w.message }}</p>
          </ToDooDisclosure>
        </div>
      </div>
    </main>
    <div v-if="!taskDestination && state.completionFeedback" class="todo-action-feedback todo-transient-feedback" role="status"
      @mouseenter="completionInteraction('hover', true)" @mouseleave="completionInteraction('hover', false)"
      @focusin="completionInteraction('focus', true)" @focusout="completionFocusOut">
      <span>已完成「{{ state.completionFeedback.title }}」</span>
      <AButton v-if="state.completionFeedback.undoable" type="link" :disabled="state.busy" @click="model.undoCompletion()">撤销</AButton>
      <AButton v-if="section !== 'tasks' || quickView !== 'done'" type="link" @click="chooseQuickView('done')">查看已完成</AButton>
    </div>
    <p v-else-if="!taskDestination && state.notice" class="todo-notice todo-transient-notice" role="status">{{ state.notice }}</p>
    <nav class="todo-bottom-navigation" aria-label="To Doo 快捷导航">
      <AButton
        type="text"
        :aria-current="
          section === 'tasks' && !selection.list && quickView === 'today' ? 'page' : undefined
        "
        @click="chooseQuickView('today')"
      >
        <ToDooIcon name="today" :size="21" /><span>今天</span>
      </AButton>
      <AButton
        type="text"
        :aria-current="
          section === 'tasks' && !selection.list && quickView === 'inbox' ? 'page' : undefined
        "
        @click="chooseQuickView('inbox')"
      >
        <ToDooIcon name="inbox" :size="21" /><span>收集箱</span>
      </AButton>
      <AButton
        type="text"
        :aria-current="section === 'calendar' ? 'page' : undefined"
        @click="chooseDestination('calendar')"
      >
        <ToDooIcon name="calendar" :size="21" /><span>日历</span>
      </AButton>
      <AButton
        type="text"
        class="todo-bottom-menu"
        aria-label="功能导航"
        aria-haspopup="dialog"
        :aria-expanded="navigationOpen"
        :aria-describedby="unread ? 'todo-bottom-unread' : undefined"
        @click="openNavigation"
      >
        <ToDooIcon name="menu" :size="21" /><span>菜单</span>
        <small v-if="unread" id="todo-bottom-unread" class="todo-bottom-unread" :aria-label="`${unread} 条未读`">{{ unread > 99 ? '99+' : unread }}</small>
      </AButton>
    </nav>
    <div
      v-if="detailOpen"
      ref="detailLayer"
      class="todo-detail-layer"
      :role="detailOverlay ? 'dialog' : undefined"
      :aria-modal="detailOverlay ? true : undefined"
      :aria-label="detailOverlay ? '任务编辑' : undefined"
      @keydown="detailKeydown"
    >
      <AButton
        html-type="button"
        class="todo-detail-scrim"
        aria-label="收起任务详情"
        @click="closeDetail"
        type="text"
      ></AButton
      ><ToDooTaskDetail
        :key="
          creating
            ? 'new-' + parentId + '@' + creatingListId
            : 'detail-' + state.selectedTaskId + '@' + state.selectedOccurrenceId
        "
        ref="detailRef"
        :model="model"
        :tree="tree"
        :creating="creating"
        :adjacent-tasks="adjacentTasks"
        :parent-task-id="parentId"
        :list-id="creating ? creatingListId : selection.list"
        :created-note-id="state.selectedTaskId === createdNoteTaskId ? createdNoteId : undefined"
        @close="closeDetail"
        @step="stepDetail"
        @created="created"
        @list-created="loadLists()"
        @saved="taskSaved"
        @retry="retryOriginal"
        @select="selectTask"
        @edit="edit"
        @open-note="(id, line) => emit('open-note', id, line)"
        @child="create"
        @outcome-note="openOutcomeNote"
        @focus="startTaskFocus"
      />
    </div>
    <ToDooOutcomeNote
      v-if="outcomeNote"
      :open="outcomeNoteOpen"
      ref="outcomeRef"
      :model="model"
      :task="outcomeNote.task"
      :occurrence="outcomeNote.occurrence"
      :operation="outcomeNote.operation"
      :key="outcomeNote.operation?.id || outcomeNote.occurrence.id"
      :tree="tree"
      @close="outcomeNoteOpen = false"
      @saved="
        createdNoteId = $event;
        createdNoteTaskId = outcomeNote?.task.id || '';
        emit('note-created', $event);
        outcomeNote = undefined;
        outcomeNoteOpen = false;
      "
      @open-note="emit('open-note', $event)"
    />
    <ToDooBatchEditor
      v-if="bulkOpen"
      :model="model"
      :tree="tree"
      @close="bulkOpen = false"
      @open-note="emit('open-note', $event)"
    /><ToDooEntityEditor
      v-if="editor"
      :key="editor.kind + ':' + (editor.entity?.id || 'new')"
      ref="editorRef"
      :model="model"
      :kind="editor.kind"
      :entity="editor.entity"
      :seed="editor.seed"
      :tree="tree"
      @delete-list="deleteDirectoryList"
      @close="closeEditor"
      @open-note="emit('open-note', $event)"
    />
    <AModal :open="draftManagerOpen" title="任务草稿" :footer="null" wrap-class-name="todo-ant-modal" @cancel="draftManagerOpen = false">
      <p class="todo-muted">草稿保留在此浏览器，点击保存任务后才会提交到服务器。</p>
      <div v-if="state.legacyRecoveryAvailable" class="todo-alert todo-warning" role="status">
        <span>发现旧版本地恢复记录，需确认账号归属后恢复。</span><AButton type="link" :disabled="state.busy" @click="recoverLegacyDrafts">检查并恢复</AButton>
      </div>
      <div v-for="entry in retainedEdits" :key="entry.key" class="todo-draft-manager-row">
        <span>{{ entry.title || '未命名任务' }}<small>{{ entry.recovered ? '恢复的修改' : '未保存修改' }}</small><small v-if="state.unavailableDrafts[entry.key]">{{ state.unavailableDrafts[entry.key] }}</small></span>
        <AButton @click="continueTaskDraft(entry.key)">继续编辑</AButton><AButton danger type="text" :disabled="state.busy || !!state.pendingMutation" @click="discardTaskDraft(entry.key)">放弃</AButton>
      </div>
      <div v-for="entry in retainedTaskDrafts" :key="entry.key" class="todo-draft-manager-row">
        <span>{{ entry.draft.title || '未命名任务' }}<small>新建草稿</small></span>
        <AButton @click="draftManagerOpen = false; continueNewDraft(entry.key)">继续编辑</AButton>
        <AButton danger type="text" :disabled="state.busy || !!state.pendingMutation" @click="discardNewTaskDraft(entry.key)">放弃</AButton>
      </div>
      <p v-if="!retainedEdits.length && !retainedTaskDrafts.length" class="todo-muted">没有未保存的任务草稿</p>
    </AModal>
    <AModal
      :open="leaving"
      title="尚有未保存内容"
      :footer="null"
      :closable="false"
      :mask-closable="false"
      :z-index="1800"
      wrap-class-name="todo-ant-modal todo-leave-modal"
      @cancel="finishLeave(false)"
    >
      <p>尚有内容没有保存到服务器。</p>
      <div class="todo-ant-modal-actions">
        <AButton type="primary" @click="finishLeave(false)">继续编辑</AButton>
        <AButton v-if="!hasNonRecoverableChanges()" @click="keepDraftsAndLeave">保留草稿并离开</AButton>
        <AButton danger @click="finishLeave(true)">放弃更改并离开</AButton>
      </div>
    </AModal>
    <AModal
      :open="!!confirmRequest"
      :title="confirmRequest?.title"
      :mask-closable="false"
      :z-index="1840"
      :ok-button-props="{ danger: confirmRequest?.danger }"
      ok-text="确认"
      cancel-text="取消"
      wrap-class-name="todo-ant-modal todo-action-confirm"
      @ok="confirmation.finish(true)"
      @cancel="confirmation.finish(false)"
    >
      <p>{{ confirmRequest?.content }}</p>
    </AModal>
  </section>
  </AConfigProvider>
</template>
<style src="../to-doo-planning-layout.css"></style>
<style scoped>
.todo-transient-notice, .todo-transient-feedback {
  grid-row: 2;
  grid-column: var(--todo-main-grid-column, 2);
  place-self: end;
  margin: 0 var(--todo-space-16) var(--todo-space-16);
  position: relative;
  z-index: 20;
  max-width: min(440px, calc(100% - 32px));
  padding: 10px 16px;
  color: var(--todo-ink);
  background: var(--todo-paper);
  border: 1px solid var(--todo-line);
  border-radius: var(--todo-radius);
  box-shadow: var(--todo-shadow);
}
.todo-transient-notice { pointer-events: none; }
.todo-draft-manager-row { display: flex; align-items: center; gap: 8px; padding: 12px 0; border-bottom: 1px solid var(--todo-line); }
.todo-draft-manager-row > span { flex: 1; min-width: 0; overflow-wrap: anywhere; }
.todo-draft-manager-row small { display: block; color: var(--todo-muted); }
</style>

<style>
.todo-interface-options-popup .optional-modules {padding:8px 12px;font-size:14px;max-width:230px}
.todo-interface-options-popup .optional-modules :is(label,summary){display:flex;align-items:center;gap:8px;min-height:34px;cursor:pointer}
.todo-interface-options-popup .optional-modules small{color:var(--muted)}
.todo-interface-options-popup .project-return {display:grid;max-width:230px}
.todo-interface-options-popup .project-return button{overflow:hidden;text-overflow:ellipsis}
</style>
