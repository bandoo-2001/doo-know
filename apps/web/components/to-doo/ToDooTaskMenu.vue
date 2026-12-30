<script setup lang="ts">
import { computed, nextTick, useId, useSlots, watch } from 'vue';
import {
  Button as AButton,
  Dropdown as ADropdown,
  Menu as AMenu,
  MenuItem as AMenuItem,
  SubMenu as ASubMenu,
} from 'ant-design-vue';
import type { ToDooEntityKind } from '../../../../shared/to-doo-contracts';
import {
  toDooPending,
  toDooPriorityLabels,
  toDooStatusLabels,
  type ToDooItem,
  type ToDooWorkbench,
} from '../../to-doo-workbench';
import { useToDooConfirm } from '../../to-doo-controls';
import { useToDooMenu } from '../../to-doo-menu';
import { guardToDooTaskAction } from '../../to-doo-action-guard';
import ToDooIcon from './ToDooIcon.vue';
import ToDooTaskValueLabel from './ToDooTaskValueLabel.vue';
const props = defineProps<{
  model: ToDooWorkbench;
  item: ToDooItem;
  contextMenu?: boolean;
  label?: string;
  inDetail?: boolean;
  removeTask?: () => Promise<unknown>;
}>();
const emit = defineEmits<{
  open: [item: ToDooItem];
  child: [id: string];
  focusTask: [occurrenceId: string];
  remove: [];
  edit: [kind: ToDooEntityKind, entity?: Record<string, any>, seed?: Record<string, any>];
}>();
const slots = useSlots();
const confirm = useToDooConfirm();
const { open: menuOpen, trigger } = useToDooMenu();
const menuId = 'todo-task-actions-' + useId();
const menuItemSelector = '[role="menuitem"], [aria-haspopup][aria-controls]';
let pendingFocus: MutationObserver | undefined;
function menuItems(menu: Element) {
  return Array.from(menu.querySelectorAll<HTMLElement>(menuItemSelector))
    .filter(item => item.closest('ul') === menu && item.getAttribute('aria-disabled') !== 'true');
}
function focusMenu(id: string) {
  pendingFocus?.disconnect();
  const focus = () => {
    if (!menuOpen.value) return;
    const menu = Array.from(document.querySelectorAll<HTMLElement>('ul#' + CSS.escape(id)))
      .find(element => element.getClientRects().length && getComputedStyle(element).visibility === 'visible');
    const first = menu && menuItems(menu)[0];
    if (!first) return;
    first.focus();
    if (document.activeElement === first) pendingFocus?.disconnect();
  };
  // A portal can mount before its dropdown is displayed. Wait for the actual menu to accept focus.
  pendingFocus = new MutationObserver(focus);
  pendingFocus.observe(document.body, { subtree: true, childList: true, attributes: true, attributeFilter: ['style', 'class'] });
  void nextTick(focus);
}
function triggerClick(event: MouseEvent) {
  const source = event.detail === 0 ? document.activeElement : event.currentTarget;
  if (source instanceof HTMLElement) trigger.value = { $el: source };
  if (!menuOpen.value && event.detail === 0) focusMenu(menuId);
}
function menuKey(event: KeyboardEvent) {
  if (event.defaultPrevented || event.isComposing || event.keyCode === 229 ||
      event.altKey || event.metaKey || event.ctrlKey) return;
  const item = event.target;
  if (!(item instanceof HTMLElement) || !item.matches(menuItemSelector)) return;
  const menu = item.closest('ul');
  const root = document.getElementById(menuId);
  if (!menu || !root) return;
  // Ant renders submenus in portals; use their aria-controls relationship to find their owner.
  const parent = menu !== root && Array.from(root.querySelectorAll<HTMLElement>('[aria-controls]'))
    .find(title => title.getAttribute('aria-controls') === menu.id);
  if (menu !== root && !parent) return;
  const submenu = item.getAttribute('aria-controls');
  if (['ArrowDown', 'ArrowUp', 'Home', 'End'].includes(event.key)) {
    const items = menuItems(menu);
    const index = items.indexOf(item);
    if (index < 0) return;
    let next = event.key === 'Home' ? 0 : items.length - 1;
    if (event.key === 'ArrowDown') next = (index + 1) % items.length;
    if (event.key === 'ArrowUp') next = (index + items.length - 1) % items.length;
    items[next].focus();
  } else if (submenu && ['Enter', ' ', 'ArrowRight'].includes(event.key)) {
    if (item.getAttribute('aria-expanded') !== 'true') item.click();
    focusMenu(submenu);
  } else if (event.key === 'ArrowLeft' && parent) {
    parent.click();
    parent.focus();
  } else if (event.key === ' ' && !submenu) {
    item.click();
  } else if (event.key === 'Tab') {
    menuOpen.value = false;
    trigger.value?.$el?.focus({ preventScroll: true });
    return;
  } else return;
  event.preventDefault();
  event.stopPropagation();
}
watch(menuOpen, (open, _, cleanup) => {
  if (!open || typeof document === 'undefined') return;
  if (props.contextMenu) focusMenu(menuId);
  document.addEventListener('keydown', menuKey, true);
  cleanup(() => {
    document.removeEventListener('keydown', menuKey, true);
    pendingFocus?.disconnect();
  });
});
const blocked = computed(
  () =>
    props.model.state.busy ||
    !!props.model.state.pendingMutation,
);
const lists = computed(() => props.model.taskLists().filter((list) => !list.archivedAt));
// A child inherits its list. Moving it out of its parent is a separate operation.
const showMove = computed(() => !props.inDetail || !!props.item.task.parentTaskId);
async function run(
  operation: 'copy' | 'move' | 'archive' | 'unarchive' | 'delete' | 'restore',
  listId?: string | null,
) {
  if (blocked.value) return;
  const target = props.item;
  if (target.task.deletedAt && operation !== 'restore') return;
  if (operation === 'restore' && !target.task.deletedAt) return;
  if (operation === 'unarchive' && !target.task.archivedAt) return;
  if (!(await guardToDooTaskAction(props.model, [target.task.id], confirm, {
    current: () => props.item.task.id === target.task.id,
  }))) return;
  if (operation === 'delete') {
    if (props.inDetail) {
      return props.removeTask?.();
    }
    if (!(await confirm(`将「${target.title}」及其子任务移入回收站？`, { danger: true }))) return;
  }
  const result = operation === 'move'
    ? await props.model.moveTasks([target.task.id], listId ?? null)
    : await props.model.batchTasks(
    [target.task.id],
    operation === 'archive' || operation === 'unarchive' ? 'patch' : operation,
    operation === 'archive'
        ? { patch: { archivedAt: new Date().toISOString() } }
        : operation === 'unarchive'
          ? { patch: { archivedAt: null } }
          : {},
  );
  if (result && (operation === 'restore' || operation === 'unarchive'))
    props.model.state.notice =
      operation === 'restore' ? `已恢复「${target.title}」` : `已取消归档「${target.title}」`;
}
async function status(value: keyof typeof toDooStatusLabels) {
  if (blocked.value || !props.item.occurrence) return;
  const target = props.item;
  if (!(await guardToDooTaskAction(props.model, [target.task.id], confirm, {
    current: () => props.item.task.id === target.task.id,
  }))) return;
  const children = value === 'done' ? await props.model.statusChildCount(target.task.id) : 0;
  if (children === null) return;
  if (
    value === 'done' &&
    children &&
    !(await confirm(`这个任务有 ${children} 个子任务，是否一并完成？`))
  )
    return;
  if (props.item.task.id !== target.task.id || props.item.occurrence?.id !== target.occurrence?.id) return;
  await props.model.setStatus(target.occurrence!.id, value, value === 'done' && children > 0);
}
async function priority(value: string) {
  if (blocked.value) return;
  const taskId = props.item.task.id;
  if (!(await guardToDooTaskAction(props.model, [taskId], confirm, { includeDescendants: false }))) return;
  const task = props.model.taskDefinitions().find(value => value.id === taskId);
  if (!task) return;
  await props.model.execute(
    {
      action: 'update_task',
      payload: {
        id: taskId,
        expectedRevision: task.revision,
        patch: { priority: value as typeof props.item.task.priority },
      },
    },
    '优先级已更新',
  );
}
</script>

<template>
  <ADropdown
    v-model:open="menuOpen"
    :destroy-popup-on-hide="true"
    :disabled="model.state.busy"
    :trigger="contextMenu ? ['contextmenu'] : ['click']"
    :placement="inDetail ? 'topLeft' : 'bottomRight'"
    :overlay-class-name="'todo-task-menu-popup todo-ant-popup' + (inDetail ? ' todo-detail-actions-menu' : '')"
    @open-change="$event && showMove && !item.task.deletedAt && model.ensureListCatalog()"
  >
    <slot v-if="slots.default" />
    <AButton
      v-else
      type="text"
      class="todo-icon-button todo-task-menu-trigger"
      :aria-label="label || '任务操作 ' + item.title"
      aria-haspopup="menu"
      :aria-expanded="menuOpen"
      :aria-controls="menuOpen ? menuId : undefined"
      :disabled="model.state.busy"
      @click.stop="triggerClick"
      ><ToDooIcon name="more" :size="16" /><span v-if="inDetail">操作</span></AButton>
    <template #overlay
      ><AMenu :id="menuId" :selectable="false" trigger-sub-menu-action="click" @click="menuOpen = false">
        <AMenuItem v-if="blocked && !model.state.busy" disabled
          >先保存更改或核对待处理操作</AMenuItem
        >
        <AMenuItem v-if="item.task.deletedAt" :disabled="blocked" @click="run('restore')"
          >恢复任务</AMenuItem
        >
        <template v-else>
          <AMenuItem
            v-if="!inDetail"
            :disabled="blocked || !item.occurrence"
            @click="
              emit('edit', 'timeBlock', undefined, {
                occurrenceId: item.occurrence?.id,
                title: item.title,
              })
            "
            >安排时间</AMenuItem
          >
          <ASubMenu
            v-if="!inDetail"
            key="priority"
            title="优先级"
            popup-class-name="todo-task-menu-popup todo-ant-popup"
            :disabled="blocked"
          >
            <AMenuItem
              v-for="(name, value) in toDooPriorityLabels"
              :key="value"
              @click="priority(value)"
              ><ToDooTaskValueLabel kind="priority" :value="value" /><span v-if="item.task.priority === value" class="todo-menu-current"
                >✓</span
              ></AMenuItem
            >
          </ASubMenu>
          <AMenuItem
            v-if="!inDetail && !item.task.archivedAt && item.occurrence && toDooPending(item.status)"
            key="focus-task"
            :disabled="blocked"
            @click="emit('focusTask', item.occurrence.id)"
          ><ToDooIcon name="focus" :size="16" />转到专注</AMenuItem>
          <slot name="additional" />
          <AMenuItem v-if="!inDetail" @click="emit('open', item)">打开任务详情</AMenuItem>
          <AMenuItem v-if="!inDetail" @click="emit('child', item.task.id)">添加子任务</AMenuItem>
          <ASubMenu
            v-if="!inDetail || item.occurrence"
            key="status"
            title="状态"
            popup-class-name="todo-task-menu-popup todo-ant-popup"
            :disabled="blocked || !item.occurrence"
          >
            <AMenuItem
              v-for="(name, value) in toDooStatusLabels"
              :key="value"
              @click="status(value)"
              ><ToDooTaskValueLabel kind="status" :value="value" /><span v-if="item.status === value" class="todo-menu-current">✓</span></AMenuItem
            >
          </ASubMenu>
          <ASubMenu
            v-if="showMove"
            key="move"
            :title="inDetail ? '移出父任务' : '移动到'"
            popup-class-name="todo-task-menu-popup todo-ant-popup"
            :disabled="blocked"
          >
            <AMenuItem :disabled="!item.task.listId" @click="run('move', null)">收集箱</AMenuItem>
            <AMenuItem
              v-for="list in lists"
              :key="list.id"
              :disabled="list.id === item.task.listId"
              @click="run('move', list.id)"
              >{{ list.name }}</AMenuItem
            >
          </ASubMenu>
          <AMenuItem :disabled="blocked" @click="run('copy')">创建副本</AMenuItem>
          <AMenuItem
            :disabled="blocked"
            @click="run(item.task.archivedAt ? 'unarchive' : 'archive')"
            >{{ item.task.archivedAt ? '取消归档' : '归档任务' }}</AMenuItem
          >
          <AMenuItem :disabled="blocked" danger @click="run('delete')">{{
            inDetail ? '删除' : '删除任务'
          }}</AMenuItem>
        </template>
      </AMenu></template
    >
  </ADropdown>
</template>
