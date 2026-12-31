import { afterEach, describe, expect, test, vi } from 'vitest';
import { readFileSync } from 'node:fs';
import { compileScript, parse } from '@vue/compiler-sfc';
import ts from 'typescript';
import * as Vue from 'vue';
import * as workbench from '../apps/web/to-doo-workbench';
import * as presentation from '../apps/web/to-doo-presentation';
import * as displayPreferences from '../apps/web/to-doo-display-preferences';
import * as descriptionText from '../apps/web/to-doo-description-text';
import * as controls from '../apps/web/to-doo-controls';
import * as actionGuards from '../apps/web/to-doo-action-guard';
import * as draftValidation from '../apps/web/to-doo-draft-validation';
import * as groups from '../apps/web/to-doo-task-groups';
import * as menus from '../apps/web/to-doo-menu';
import * as listTree from '../apps/web/to-doo-list-tree';
import { toDooAntStubs, toDooBoundaryStub } from './support/to-doo-ant-stubs';
import {
  TO_DOO_COLLECTIONS,
  toDooCommandSchema,
  toDooEntitySchemas,
  type ToDooCommand,
  type ToDooSnapshot,
} from '../shared/to-doo-contracts';

type Node = {
  tag: string;
  style: Record<string, string>;
  props: Record<string, any>;
  children: Node[];
  text: string;
  parent?: Node;
  querySelector: (selector: string) => null;
  querySelectorAll: (selector: string) => [];
  contains: (node: unknown) => boolean;
};
const cleanup: (() => void)[] = [];
afterEach(() => {
  cleanup.splice(0).forEach((fn) => fn());
  vi.unstubAllGlobals();
  vi.useRealTimers();
});

function component(name: string): Vue.Component {
  const { descriptor } = parse(
    readFileSync(new URL(`../apps/web/components/to-doo/${name}.vue`, import.meta.url), 'utf8'),
  );
  const compiled = compileScript(descriptor, { id: name, inlineTemplate: true });
  const source = ts.transpileModule(compiled.content, {
    compilerOptions: { module: ts.ModuleKind.CommonJS, target: ts.ScriptTarget.ES2022 },
  }).outputText;
  const output = { exports: {} as any };
  new Function('require', 'module', 'exports', source)(
    (id: string) => {
      if (id === 'vue') return { ...Vue, vModelText: {}, vModelSelect: {}, vModelCheckbox: {} };
      if (id === '../../to-doo-workbench') return workbench;
      if (id === '../../to-doo-presentation') return presentation;
      if (id === '../../to-doo-description-text') return descriptionText;
      if (id === '../../to-doo-task-groups') return groups;
      if (id === '../../to-doo-menu') return menus;
      if (id === '../../to-doo-list-tree') return listTree;
      if (id === 'ant-design-vue') return toDooAntStubs;
      if (id.endsWith('/to-doo-controls')) return controls;
      if (id.endsWith('/to-doo-action-guard')) return actionGuards;
      if (id.endsWith('/to-doo-draft-validation')) return draftValidation;
      if (id.endsWith('/to-doo-display-preferences')) return displayPreferences;
      if (id.endsWith('ToDooDisclosure.vue')) return { default: component('ToDooDisclosure') };

      if (id.endsWith('ToDooPageToolbar.vue')) return { default: component('ToDooPageToolbar') };
      const boundary = toDooBoundaryStub(id);
      if (boundary) return { default: boundary };
      if (id.endsWith('ToDooTaskRow.vue')) return { default: component('ToDooTaskRow') };
      if (id.endsWith('ToDooTaskPlan.vue')) return { default: component('ToDooTaskPlan') };
      if (id.endsWith('ToDooTimeBlockFields.vue')) return { default: component('ToDooTimeBlockFields') };
      if (id.endsWith('ToDooTaskMenu.vue')) return { default: component('ToDooTaskMenu') };
      if (id.endsWith('ToDooTaskGroupMenu.vue'))
        return { default: component('ToDooTaskGroupMenu') };
      if (id.endsWith('.vue')) return { default: Vue.defineComponent({ render: () => null }) };
      throw Error(`Unexpected task component dependency: ${id}`);
    },
    output,
    output.exports,
  );
  return output.exports.default;
}
function mount(name: string, props: Record<string, any>) {
  const node = (tag: string, text = ''): Node => ({
    tag,
    style: {},
    text,
    props: {},
    children: [],
    querySelector: () => null,
    querySelectorAll: () => [],
    contains: () => false,
  });
  const renderer = Vue.createRenderer<Node, Node>({
    querySelector: () => null,
    insertStaticContent(content, parent, anchor) {
      const child = node('#static', content);
      child.parent = parent;
      const index = anchor ? parent.children.indexOf(anchor) : -1;
      if (index < 0) parent.children.push(child);
      else parent.children.splice(index, 0, child);
      return [child, child];
    },
    createElement: (tag) => node(tag),
    createText: (text) => node('#text', text),
    createComment: () => node('#comment'),
    insert(child, parent, anchor) {
      if (child.parent) child.parent.children.splice(child.parent.children.indexOf(child), 1);
      child.parent = parent;
      const index = anchor ? parent.children.indexOf(anchor) : -1;
      if (index < 0) parent.children.push(child);
      else parent.children.splice(index, 0, child);
    },
    remove(child) {
      if (child.parent) child.parent.children.splice(child.parent.children.indexOf(child), 1);
    },
    setText: (node, text) => {
      node.text = text;
    },
    setElementText: (node, text) => {
      node.text = text;
      node.children = [];
    },
    parentNode: (node) => node.parent || null,
    nextSibling: (node) => node.parent?.children[node.parent.children.indexOf(node) + 1] || null,
    patchProp: (node, key, _before, value) => {
      node.props[key] = value;
    },
  });
  const root = node('root');
  const subject = component(name);
  const subjectRef = Vue.ref<any>();
  const shown = Vue.ref(true);
  let confirmation!: ReturnType<typeof controls.provideToDooConfirm>;
  const app = renderer.createApp({
    setup() {
      confirmation = controls.provideToDooConfirm();
      return () => (shown.value ? Vue.h(subject, { ...props, ref: subjectRef }) : null);
    },
  });
  app.mount(root);
  cleanup.push(() => app.unmount());
  const all = (parent = root): Node[] => [parent, ...parent.children.flatMap(all)];
  const text = (parent: Node): string => parent.text + parent.children.map(text).join('');
  const byClass = (name: string) =>
    all().filter((n) =>
      String(n.props.class || '')
        .split(' ')
        .includes(name),
    );
  return {
    root,
    all,
    text,
    byClass,
    confirmation,
    ref: subjectRef,
    hide: () => {
      shown.value = false;
    },
  };
}
function model() {
  const stamp = {
    id: 'task-a',
    revision: 'r1',
    createdAt: '2026-10-29T08:00:00.000Z',
    updatedAt: '2026-10-29T08:00:00.000Z',
  };
  const snapshot = {
    ...Object.fromEntries(Object.values(TO_DOO_COLLECTIONS).map((name) => [name, []])),
    datasetId: 'test',
    version: '1',
    now: stamp.createdAt,
    settings: toDooEntitySchemas.settings.parse({ ...stamp, id: 'settings' }),
    tasks: [
      toDooEntitySchemas.task.parse({
        ...stamp,
        title: '准备报告',
        priority: 'high',
        importance: 'important',
        urgentOverride: false,
      }),
    ],
    occurrences: [
      toDooEntitySchemas.occurrence.parse({
        ...stamp,
        id: 'occ-a',
        taskId: 'task-a',
        cycleKey: 'once',
        scheduleRevision: 'r1',
        due: { date: '2026-10-30', timeZone: 'UTC' },
      }),
    ],
    page: {
      kind: null,
      total: 1,
      limit: 100,
      nextCursor: null,
      truncated: false,
      counts: { tasks: 1 },
    },
    statistics: {
      completed: 0,
      pending: 1,
      overdue: 0,
      focusMinutes: 0,
      habitAmount: 0,
      outcomes: 0,
      byList: {},
    },
    warnings: [],
  } as unknown as ToDooSnapshot;
  const model = workbench.createToDooWorkbench(async () => snapshot);
  model.acceptSnapshot(snapshot);
  model.selectTask('task-a', 'occ-a');
  return model;
}

function confirmationModel() {
  const snapshot = JSON.parse(JSON.stringify(model().state.snapshot)) as ToDooSnapshot;
  const stamp = snapshot.tasks[0]!;
  snapshot.tasks.push(
    toDooEntitySchemas.task.parse({ ...stamp, id: 'task-b', title: '另一份报告' }),
    toDooEntitySchemas.task.parse({
      ...stamp,
      id: 'child-a',
      title: '报告子任务',
      parentTaskId: 'task-a',
    }),
  );
  snapshot.occurrences.push(
    toDooEntitySchemas.occurrence.parse({
      ...snapshot.occurrences[0],
      id: 'occ-b',
      taskId: 'task-b',
    }),
    toDooEntitySchemas.occurrence.parse({
      ...snapshot.occurrences[0],
      id: 'occ-child-a',
      taskId: 'child-a',
    }),
  );
  const writes: ToDooCommand[] = [];
  const value = workbench.createToDooWorkbench(async (_url, method = 'GET', body) => {
    if (method === 'GET') return structuredClone(snapshot);
    const command = toDooCommandSchema.parse(body);
    writes.push(command);
    if (command.action === 'set_occurrence_status') {
      snapshot.occurrences.find((item) => item.id === command.payload.id)!.status =
        command.payload.status;
    } else if (command.action === 'delete_entity' && command.payload.kind === 'task') {
      snapshot.tasks.find((item) => item.id === command.payload.id)!.deletedAt = snapshot.now;
    } else throw Error('Unexpected confirmation command: ' + command.action);
    return {
      requestId: command.requestId,
      snapshot: structuredClone(snapshot),
      changed: [],
      ids: [],
    };
  });
  value.acceptSnapshot(snapshot);
  value.selectTask('task-a', 'occ-a');
  return { value, writes };
}

describe('task surface controls', () => {
  test('new-task creation associates its submit with the form and retains the draft when closed', async () => {
    const value = model();
    value.newTaskDraft().title = '待续任务';
    const closed = vi.fn();
    const detail = mount('ToDooTaskDetail', {
      model: value,
      tree: [],
      creating: true,
      onClose: closed,
    });
    const footer = detail.byClass('todo-create-footer')[0]!;
    const submit = detail
      .all(footer)
      .find((node) => node.tag === 'button' && detail.text(node).trim() === '创建任务')!;
    const form = detail.all().find((node) => node.tag === 'form')!;
    expect(submit.props.type).toBe('submit');
    expect(submit.props.form).toBeTruthy();
    expect(submit.props.form).toBe(form.props.id);
    detail
      .all()
      .find((node) => node.props['aria-label'] === '关闭任务详情')!
      .props.onClick();
    await Vue.nextTick();
    expect(closed).toHaveBeenCalledOnce();
    expect(value.retainedNewTaskDraft()?.draft.title).toBe('待续任务');
  });

  test('common task settings are directly available while advanced details start folded', async () => {
    const value = model();
    const detail = mount('ToDooTaskDetail', { model: value, tree: [] });
    expect(detail.byClass('todo-detail-save')[0].props.disabled).toBe(true);
    value.draft()!.task.priority = 'none';
    value.draft()!.occurrence!.due = null;
    await Vue.nextTick();
    expect(detail.byClass('todo-detail-shortcuts')).toHaveLength(1);
    for (const label of ['编辑计划日期', '编辑截止日期', '编辑优先级', '编辑任务提醒', '编辑关联资料'])
      expect(
        detail.all().some((node) => node.tag === 'button' && node.props['aria-label'] === label),
      ).toBe(true);
    expect(detail.byClass('todo-detail-save')[0].props.disabled).toBe(false);
    expect(
      detail
        .all()
        .some((node) => node.tag === 'button' && node.props['aria-label'] === '编辑重复规则'),
    ).toBe(true);
  });

  test('each supplemental property has one entry as its summary appears and disappears', async () => {
    const value = model();
    const detail = mount('ToDooTaskDetail', { model: value, tree: [] });
    const fields = value.draft()!.task;
    const menu = () => detail.text(detail.byClass('todo-detail-shortcuts')[0]!);
    const names = ['任务附件', '完成标准与成果', '其他属性'];
    for (const name of names) expect(menu()).toContain(name);
    fields.attachments.push({ name: '示例.txt', hash: 'a'.repeat(64), mime: 'text/plain', size: 5 });
    fields.criteria = '交付报告';
    fields.tagIds = ['tag-a'];
    fields.dependencies = [{ taskId: 'task-b', lagMinutes: 0 }];
    await Vue.nextTick();
    const summaries = detail.all().filter(node => node.props['data-task-panel']);
    expect(summaries.map(node => node.props['aria-label'])).toEqual(names.map(name => '编辑' + name));
    expect(detail.text(summaries[2]!)).toMatch(/标签.*前置任务/);
    for (const name of names) expect(menu()).not.toContain(name);
    fields.attachments = [];
    fields.criteria = '';
    fields.tagIds = [];
    fields.dependencies = [];
    await Vue.nextTick();
    expect(detail.byClass('todo-detail-value-summary')).toHaveLength(0);
    for (const name of names) expect(menu()).toContain(name);
  });

  test('existing subtasks appear in primary content without expanding advanced details', () => {
    const { value } = confirmationModel();
    const detail = mount('ToDooTaskDetail', { model: value, tree: [] });
    const primary = detail.byClass('todo-primary-children')[0];
    expect(primary).toBeDefined();
    expect(detail.text(primary)).toContain('报告子任务');
    expect(detail.all().filter((node) => node.props.role === 'dialog')).toHaveLength(0);
    expect(detail.all().filter((node) => node.tag === 'select')).toHaveLength(0);
  });
  test.each([
    ['编辑重复规则', '重复规则'],
    ['编辑任务提醒', '任务提醒'],
    ['编辑关联资料', '关联资料'],
  ])('%s reveals the existing editor in one click and can reopen it', async (label, title) => {
    const value = model();
    const before = JSON.stringify(value.draft());
    const detail = mount('ToDooTaskDetail', { model: value, tree: [] });
    const shortcut = detail
      .all()
      .find((node) => node.tag === 'button' && node.props['aria-label'] === label);
    expect(shortcut).toBeDefined();
    const dialogs = () => detail.all().filter((node) => node.props.role === 'dialog');
    expect(dialogs()).toHaveLength(0);

    await shortcut!.props.onClick();
    await Vue.nextTick();
    expect(dialogs()).toHaveLength(1);
    expect(dialogs()[0].props['aria-label']).toBe(title);
    expect(JSON.stringify(value.draft())).toBe(before);
    expect(value.dirty()).toBe(false);

    dialogs()[0].props.onKeydown({ key: 'Escape' });
    await Vue.nextTick();
    expect(dialogs()).toHaveLength(0);
    await shortcut!.props.onClick();
    await Vue.nextTick();
    expect(dialogs()).toHaveLength(1);
    expect(dialogs()[0].props['aria-label']).toBe(title);
  });

  test('shortcut summaries reflect the current draft without duplicating editors', async () => {
    const value = model();
    const detail = mount('ToDooTaskDetail', { model: value, tree: [] });
    const shortcuts = () => detail.byClass('todo-detail-shortcuts')[0]!;
    expect(detail.text(shortcuts())).toContain('不重复');
    await detail.ref.value.openProperty('repeat');
    await Vue.nextTick();
    const repeat = detail
      .all()
      .filter(
        (node) =>
          node.tag === 'select' &&
          node.parent?.tag === 'label' &&
          detail.text(node.parent).startsWith('重复'),
      );
    expect(repeat).toHaveLength(1);
    repeat[0].props.onChange({ target: { value: 'weekly' } });
    value.draft()!.task.reminders.push({
      id: 'reminder-a',
      anchor: 'due',
      offsetMinutes: -30,
      allDayTime: '09:00',
    });
    value.draft()!.task.noteRefs.push({ noteId: 'note-a', role: 'material', title: '报告材料' });
    await Vue.nextTick();
    expect(detail.text(shortcuts())).toContain('每周');
    expect(detail.text(shortcuts())).toContain('1 条');
    expect(detail.text(shortcuts())).toContain('1 份');
    await detail.ref.value.openProperty('resources');
    await Vue.nextTick();
    expect(
      detail.all().filter((node) => node.tag === 'summary' && detail.text(node) === '关联资料1'),
    ).toHaveLength(1);
  });

  test('row priority remains readable alongside its separate deadline', () => {
    const value = model();
    const row = mount('ToDooTaskRow', {
      item: value.items()[0],
      today: '2026-10-29',
      timeZone: 'UTC',
    });
    expect(row.byClass('todo-priority-label').map(row.text)).toEqual(['高优先级']);
    expect(row.all().some((n) => n.props['aria-label'] === '截止 2026-10-30')).toBe(true);
  });

  test.each([false, true])(
    'a default-priority row omits empty metadata when its list is hidden: %s',
    (hideList) => {
      const item = model().items()[0]!;
      item.task.priority = 'none';
      item.list = hideList
        ? toDooEntitySchemas.list.parse({
            id: 'work',
            revision: 'r1',
            createdAt: item.task.createdAt,
            updatedAt: item.task.updatedAt,
            name: '工作',
          })
        : undefined;
      const row = mount('ToDooTaskRow', { item, hideList, today: '2026-10-29' });
      const body = row.byClass('todo-task-body')[0]!;
      expect(row.text(body)).toBe('准备报告');
      expect(body.children.filter((node) => node.tag === 'small')).toHaveLength(0);
      expect(row.byClass('todo-priority-label')).toHaveLength(0);
    },
  );

  test.each([
    ['list', '工作'],
    ['references', '1'],
    ['recurrence', ''],
    ['blocked', '受阻'],
    ['unavailable', '执行记录尚未载入'],
  ])('a default-priority row retains its %s indicator on its own', (indicator, expected) => {
    const item = model().items()[0]!;
    item.task = toDooEntitySchemas.task.parse({
      ...item.task,
      priority: 'none',
      noteRefs:
        indicator === 'references'
          ? [{ noteId: 'note-a', role: 'material', title: '报告材料' }]
          : [],
      recurrence:
        indicator === 'recurrence'
          ? { id: 'daily', frequency: 'daily', anchorDate: '2026-10-29' }
          : null,
    });
    item.list =
      indicator === 'list'
        ? toDooEntitySchemas.list.parse({
            id: 'work',
            revision: 'r1',
            createdAt: item.task.createdAt,
            updatedAt: item.task.updatedAt,
            name: '工作',
          })
        : undefined;
    if (indicator === 'blocked') item.status = 'blocked';
    if (indicator === 'unavailable') {
      item.status = 'unavailable';
      item.occurrence = null;
    }
    const row = mount('ToDooTaskRow', { item, today: '2026-10-29' });
    const body = row.byClass('todo-task-body')[0]!;
    expect(row.text(body)).toBe('准备报告' + expected);
    const metadata = row.byClass('todo-task-meta');
    expect(metadata).toHaveLength(1);
    expect(body.props['aria-describedby'].split(' ')).toContain(metadata[0]!.props.id);
    if (indicator === 'references' || indicator === 'recurrence') {
      const symbol = row.byClass('todo-row-symbol')[0]!;
      expect(symbol.props.role).toBe('img');
      expect(symbol.props['aria-label']).toBe(indicator === 'references' ? '关联资料 1 份' : '重复任务');
    }
    expect(row.byClass('todo-priority-label')).toHaveLength(0);
    if (indicator === 'unavailable')
      expect(row.byClass('todo-check')[0]!.props.disabled).toBe(true);
  });

  test('importance and urgency remain editable in their compact group, independently of priority', async () => {
    const value = model();
    const detail = mount('ToDooTaskDetail', { model: value, tree: [] });
    await detail.ref.value.openProperty('classification');
    await Vue.nextTick();
    const visibleField = (label: string) =>
      detail.all().find((n) => {
        if (n.tag !== 'label' || !detail.text(n).startsWith(label)) return false;
        return true;
      });
    const classification = detail.byClass('todo-classification')[0]!;
    expect(classification).toBeDefined();
    expect(visibleField('重要程度')).toBeDefined();
    expect(visibleField('紧急程度')).toBeDefined();
    await detail.ref.value.openProperty('priority');
    await Vue.nextTick();
    const priority = detail
      .all()
      .find((n) => n.tag === 'select' && n.props['aria-label'] === '优先级')!;
    expect(priority).toBeDefined();
    priority.props.onChange({ target: { value: 'low' } });
    await Vue.nextTick();
    expect(value.draft()?.task).toMatchObject({
      priority: 'low',
      importance: 'important',
      urgentOverride: false,
    });
    expect(value.dirty()).toBe(true);
  });

  test('matrix drag preserves classification payload and leaves priority untouched', async () => {
    const value = model(),
      execute = vi.spyOn(value, 'execute').mockResolvedValue(undefined);
    const matrix = mount('ToDooTaskViews', {
      model: value,
      section: 'matrix',
      tree: [],
      creating: true,
    });
    const zones = matrix.byClass('todo-quadrant');
    expect(zones.map(matrix.text)).toEqual([
      expect.stringContaining('立即行动'),
      expect.stringContaining('安排计划'),
      expect.stringContaining('协调处理'),
      expect.stringContaining('留待以后'),
    ]);
    expect(matrix.text(zones[1])).toContain('准备报告');
    await zones[2].props.onDrop({
      preventDefault() {},
      dataTransfer: { getData: () => value.items()[0].key },
    });
    expect(execute).toHaveBeenCalledWith({
      action: 'update_task',
      payload: {
        id: 'task-a',
        expectedRevision: 'r1',
        patch: { importance: 'normal', urgentOverride: true },
      },
    });
  });

  test.each([
    ['false', false],
    ['null', null],
  ] as const)(
    'urgency selection %s keeps its domain value and independent priority',
    async (input, expected) => {
      const value = model();
      const detail = mount('ToDooTaskDetail', { model: value, tree: [] });
      await detail.ref.value.openProperty('classification');
      await Vue.nextTick();
      const urgency = detail
        .all()
        .find((node) => node.tag === 'select' && node.props['aria-label'] === '紧急程度')!;
      urgency.props.onChange({ target: { value: input } });
      await Vue.nextTick();
      expect(value.draft()?.task.urgentOverride).toBe(expected);
      expect(value.draft()?.task.priority).toBe('high');
      expect(value.draft()?.task.importance).toBe('important');
    },
  );

  test('view selection preserves list and query state', () => {
    const value = model(),
      navigate = vi.fn();
    value.state.filter = { listIds: ['work'], query: '报告' };
    const view = mount('ToDooTaskViews', {
      model: value,
      section: 'tasks',
      tree: [],
      creating: true,
      onNavigate: navigate,
    });
    const switcher = view.all().find((n) => n.props['aria-label'] === '任务展示方式')!;
    const board = switcher.children.find((n) => n.props.value === 'board')!;
    expect(board).toBeDefined();
    switcher.props.onChange({ target: { value: 'board' } });
    expect(navigate).toHaveBeenCalledWith('board');
    expect(value.state.filter).toEqual({ listIds: ['work'], query: '报告' });
  });

  test.each(['标记完成', '删除'])(
    'pending %s confirmation does not act on a task opened later',
    async (action) => {
      const { value, writes } = confirmationModel();
      const close = vi.fn();
      const detail = mount('ToDooTaskDetail', { model: value, tree: [], onClose: close });
      const button = detail
        .all()
        .find((item) => item.tag === 'button' && detail.text(item).trim() === action)!;
      const pending = button.props.onClick();
      await vi.waitFor(() => expect(detail.confirmation.current.value).not.toBeNull());
      expect(writes).toEqual([]);

      value.selectTask('task-b', 'occ-b');
      await Vue.nextTick();
      detail.confirmation.finish(true);
      await pending;
      await Vue.nextTick();

      expect(writes).toEqual([]);
      expect(value.state.selectedTaskId).toBe('task-b');
      expect(value.draft()?.task.title).toBe('另一份报告');
      expect(value.draft()?.task.deletedAt).toBeNull();
      expect(value.draft()?.occurrence?.status).toBe('todo');
      expect(close).not.toHaveBeenCalled();
    },
  );

  test('pending delete confirmation aborts after its detail unmounts', async () => {
    const { value, writes } = confirmationModel();
    const close = vi.fn();
    const detail = mount('ToDooTaskDetail', { model: value, tree: [], onClose: close });
    const button = detail
      .all()
      .find((item) => item.tag === 'button' && detail.text(item).trim() === '删除')!;
    const pending = button.props.onClick();
    await vi.waitFor(() => expect(detail.confirmation.current.value).not.toBeNull());
    detail.hide();
    await Vue.nextTick();
    detail.confirmation.finish(true);
    await pending;

    expect(writes).toEqual([]);
    expect(value.state.snapshot?.tasks.find((item) => item.id === 'task-a')?.deletedAt).toBeNull();
    expect(close).not.toHaveBeenCalled();
  });

  test.each(['标记完成', '删除'])(
    'confirming %s still acts on the unchanged original detail',
    async (action) => {
      const { value, writes } = confirmationModel();
      const close = vi.fn();
      const detail = mount('ToDooTaskDetail', { model: value, tree: [], onClose: close });
      const button = detail
        .all()
        .find((item) => item.tag === 'button' && detail.text(item).trim() === action)!;
      const pending = button.props.onClick();
      await vi.waitFor(() => expect(detail.confirmation.current.value).not.toBeNull());
      detail.confirmation.finish(true);
      await pending;

      expect(writes).toHaveLength(1);
      expect(writes[0]).toMatchObject(
        action === '删除'
          ? { action: 'delete_entity', payload: { kind: 'task', id: 'task-a' } }
          : {
              action: 'set_occurrence_status',
              payload: { id: 'occ-a', status: 'done', cascade: true },
            },
      );
      expect(
        value.state.snapshot?.tasks.find((item) => item.id === 'task-b')?.deletedAt,
      ).toBeNull();
      expect(value.state.snapshot?.occurrences.find((item) => item.id === 'occ-b')?.status).toBe(
        'todo',
      );
      if (action === '删除') expect(close).toHaveBeenCalledOnce();
    },
  );
});

describe('task audit context regressions', () => {
  test('Today respects execution links, legacy children and independent dates on a full snapshot', async () => {
    const value = model();
    const data = value.state.snapshot!;
    const parent = data.tasks[0];
    const period = data.occurrences[0];
    const addChild = (id: string, fields: Partial<typeof period> = {}) => {
      data.tasks.push({ ...parent, id, title: id, parentTaskId: parent.id });
      data.occurrences.push({
        ...period, taskId: id, id: 'occ-' + id, parentOccurrenceId: period.id, due: null, ...fields,
      });
    };
    addChild('无日期');
    addChild('旧版子任务', { parentOccurrenceId: null });
    addChild('已完成', { status: 'done' });
    addChild('其他周期', { cycleKey: 'another-cycle' });
    addChild('另一期', { parentOccurrenceId: 'other-occurrence' });
    addChild('明天', { scheduledDate: '2026-10-31' });
    value.state.filter = presentation.toDooQuickFilter({}, 'today', '2026-10-30');
    const view = mount('ToDooTaskViews', { model: value, section: 'tasks', quickView: 'today', tree: [] });
    expect(view.byClass('todo-task-name').map(view.text)).toEqual(['准备报告', '无日期', '旧版子任务']);
    expect(view.byClass('todo-collapse')).toHaveLength(1);
    value.state.filter = { ...value.state.filter, query: '准备报告' };
    await Vue.nextTick();
    expect(view.byClass('todo-collapse')).toHaveLength(0);
  });

  test('overview today agrees with the Today range when yesterday plan has today deadline', () => {
    vi.useFakeTimers();
    vi.setSystemTime(new Date('2026-10-30T12:00:00Z'));
    try {
      const value = model();
      value.state.snapshot!.settings.timeZone = 'UTC';
      value.state.snapshot!.timeBlocks.push(
        toDooEntitySchemas.timeBlock.parse({
          id: 'old-plan',
          revision: 'r1',
          createdAt: '2026-10-29T08:00:00Z',
          updatedAt: '2026-10-29T08:00:00Z',
          occurrenceId: 'occ-a',
          start: { date: '2026-10-29', time: '10:00', timeZone: 'UTC' },
          durationMinutes: 30,
        }),
      );
      const overview = mount('ToDooTaskViews', { model: value, section: 'overview', tree: [] });
      const todayTitles = overview.byClass('todo-task-name').map(overview.text);
      value.state.filter = presentation.toDooQuickFilter({}, 'today', '2026-10-30');
      expect(value.items().map((i) => i.title)).toEqual(['准备报告']);
      expect(todayTitles).toEqual(['准备报告']);
    } finally {
      vi.useRealTimers();
    }
  });

  test('Today add explicitly carries the displayed date', () => {
    vi.useFakeTimers();
    vi.setSystemTime(new Date('2026-10-30T12:00:00Z'));
    try {
      const value = model(),
        create = vi.fn();
      value.state.snapshot!.settings.timeZone = 'UTC';
      const overview = mount('ToDooTaskViews', {
        model: value,
        section: 'overview',
        tree: [],
        onCreate: create,
      });
      overview
        .all()
        .find((n) => n.props['aria-label'] === '新建今日行动')!
        .props.onClick();
      expect(create).toHaveBeenCalledWith(
        undefined,
        undefined,
        expect.objectContaining({ planDate: '2026-10-30' }),
      );
    } finally {
      vi.useRealTimers();
    }
  });

  test('board column add carries its initial status', () => {
    const value = model(),
      create = vi.fn();
    const board = mount('ToDooTaskViews', {
      model: value,
      section: 'board',
      tree: [],
      creating: true,
      onCreate: create,
    });
    const doing = board
      .byClass('todo-board-column')
      .find((n) => board.text(n).startsWith('进行中'))!;
    const add = board
      .all(doing)
      .find((n) => n.tag === 'button' && board.text(n).trim() === '＋ 添加任务')!;
    add.props.onClick();
    expect(create).toHaveBeenCalledWith(
      undefined,
      undefined,
      expect.objectContaining({ initialStatus: 'doing' }),
    );
  });

  test('the list count matches visible tasks including cancelled and skipped states', () => {
    const value = model(),
      data = value.state.snapshot!;
    for (const status of ['cancelled', 'skipped'] as const) {
      data.tasks.push({ ...data.tasks[0], id: status, title: status });
      data.occurrences.push({
        ...data.occurrences[0],
        id: 'occ-' + status,
        taskId: status,
        status,
      });
    }
    const view = mount('ToDooTaskViews', {
      model: value,
      section: 'tasks',
      tree: [],
      creating: true,
    });
    expect(view.byClass('todo-task-list-heading')).toHaveLength(0);
    expect(view.byClass('todo-task-row')).toHaveLength(3);
    expect(view.text(view.root)).toContain('已取消');
    expect(view.text(view.root)).toContain('已跳过');
  });

  test('an earlier time today is overdue in the row and detail', () => {
    vi.useFakeTimers();
    vi.setSystemTime(new Date('2026-10-30T12:00:00Z'));
    try {
      const value = model();
      value.state.snapshot!.occurrences[0].due = {
        date: '2026-10-30',
        time: '08:00',
        timeZone: 'UTC',
      };
      value.selectTask('task-a', 'occ-a');
      const row = mount('ToDooTaskRow', {
        item: value.items()[0],
        today: '2026-10-30',
        timeZone: 'UTC',
      });
      expect(
        row.all().some((n) => n.props['aria-label'] === '截止 2026-10-30 08:00（已逾期）'),
      ).toBe(true);
      const detail = mount('ToDooTaskDetail', { model: value, tree: [] });
      expect(detail.byClass('is-overdue').length).toBeGreaterThan(0);
    } finally {
      vi.useRealTimers();
    }
  });
});

test('task menu parent completion asks and uses the version guarded cascade', async () => {
  const { value, writes } = confirmationModel();
  const menu = mount('ToDooTaskMenu', {
    model: value,
    item: value.items().find((i) => i.task.id === 'task-a'),
  });
  const done = menu.all().find((n) => n.tag === 'button' && menu.text(n).trim() === '已完成')!;
  const pending = done.props.onClick();
  await vi.waitFor(() => expect(menu.confirmation.current.value).not.toBeNull());
  expect(writes).toEqual([]);
  menu.confirmation.finish(true);
  await pending;
  expect(writes[0]).toMatchObject({
    action: 'set_occurrence_status',
    payload: {
      id: 'occ-a',
      status: 'done',
      cascade: true,
      expectedOccurrenceIds: expect.arrayContaining(['occ-a', 'occ-child-a']),
      expectedRevisions: { 'task-a': 'r1', 'child-a': 'r1', 'occ-a': 'r1', 'occ-child-a': 'r1' },
    },
  });
});

test('matrix offers keyboard menu classification and manual override reset without a per-row form', async () => {
  const value = model(),
    execute = vi.spyOn(value, 'execute').mockResolvedValue(undefined);
  const matrix = mount('ToDooTaskViews', {
    model: value,
    section: 'matrix',
    tree: [],
    creating: true,
  });
  expect(matrix.byClass('todo-matrix-classification')).toHaveLength(0);
  expect(matrix.text(matrix.root)).toContain('重要不紧急 ✓');
  const action = matrix
    .all()
    .find((n) => n.props.role === 'menuitem' && matrix.text(n) === '紧急不重要')!;
  expect(action).toBeDefined();
  await action.props.onClick();
  await Vue.nextTick();
  expect(execute).toHaveBeenCalledWith(
    expect.objectContaining({
      action: 'update_task',
      payload: {
        id: 'task-a',
        expectedRevision: 'r1',
        patch: { importance: 'normal', urgentOverride: true },
      },
    }),
  );
  const reset = matrix.all().find((n) => n.props['aria-label'] === '恢复自动紧急判断 准备报告')!;
  await reset.props.onClick();
  expect(execute).toHaveBeenLastCalledWith(
    expect.objectContaining({
      action: 'update_task',
      payload: { id: 'task-a', expectedRevision: 'r1', patch: { urgentOverride: null } },
    }),
  );
});

test('task reader exposes unsaved edits and keeps them when the detail is closed', () => {
  const value = model();
  value.draft()!.task.title = '当前页面的输入';
  const closed = vi.fn();
  const detail = mount('ToDooTaskDetail', { model: value, tree: [], onClose: closed });
  expect(detail.text(detail.root)).toContain('未保存的更改');
  const save = detail.byClass('todo-detail-save')[0];
  expect(detail.text(save)).toBe('保存任务');
  expect(save.props.disabled).toBe(false);
  detail
    .all()
    .find((n) => n.props['aria-label'] === '关闭任务详情')!
    .props.onClick();
  expect(closed).toHaveBeenCalledOnce();
  expect(value.draft()!.task.title).toBe('当前页面的输入');
  expect(value.dirty()).toBe(true);
});

test.each([
  ['list', 'client', { listId: 'client' }],
  ['priority', 'high', { priority: 'high' }],
  ['tag', 'urgent', { tagIds: ['urgent'] }],
] as const)(
  'board %s column creation passes the actual column value',
  async (grouping, column, seed) => {
    const value = model(),
      create = vi.fn(),
      data = value.state.snapshot!;
    data.lists.push(
      toDooEntitySchemas.list.parse({
        id: 'client',
        revision: 'r1',
        createdAt: data.now,
        updatedAt: data.now,
        name: '客户事项',
      }),
    );
    data.tags.push(
      toDooEntitySchemas.tag.parse({
        id: 'urgent',
        revision: 'r1',
        createdAt: data.now,
        updatedAt: data.now,
        name: '紧要',
      }),
    );
    const board = mount('ToDooTaskViews', {
      model: value,
      section: 'board',
      tree: [],
      creating: true,
      onCreate: create,
    });
    board
      .all()
      .find((n) => n.tag === 'select' && n.props['aria-label'] === '看板分组')!
      .props.onChange({ target: { value: grouping } });
    await Vue.nextTick();
    const target = board
      .byClass('todo-board-column')
      .find((n) => n.props.id === 'todo-board-' + grouping + '-' + column);
    // Locate by visible heading before stable jump targets exist so the pre-fix test
    // still reaches its missing-context assertion.
    const label = grouping === 'list' ? '客户事项' : grouping === 'priority' ? '高' : '紧要';
    const section =
      target || board.byClass('todo-board-column').find((n) => board.text(n).startsWith(label))!;
    board
      .all(section)
      .find((n) => n.tag === 'button' && board.text(n).trim() === '＋ 添加任务')!
      .props.onClick();
    expect(create).toHaveBeenCalledWith(undefined, undefined, expect.objectContaining(seed));
  },
);

test.each(['menu', 'tasks', 'board', 'detail'] as const)(
  'the %s completion entry discovers an unloaded child before confirming',
  async (entry) => {
    const { value, writes } = confirmationModel();
    const visible = structuredClone(Vue.toRaw(value.state.snapshot!));
    visible.tasks = visible.tasks.filter((task) => task.id === 'task-a');
    visible.occurrences = visible.occurrences.filter((occurrence) => occurrence.id === 'occ-a');
    value.acceptSnapshot(visible);
    value.selectTask('task-a', 'occ-a');
    const view =
      entry === 'menu'
        ? mount('ToDooTaskMenu', { model: value, item: value.items()[0] })
        : entry === 'detail'
          ? mount('ToDooTaskDetail', { model: value, tree: [] })
          : mount('ToDooTaskViews', { model: value, section: entry, tree: [], creating: true });
    const button =
      entry === 'menu'
        ? view.all().find((n) => n.tag === 'button' && view.text(n).trim() === '已完成')!
        : view
            .all()
            .find(
              (n) =>
                n.tag === 'button' &&
                n.props['aria-label'] === (entry === 'detail' ? '标记完成' : '完成 准备报告'),
            )!;
    const pending = button.props.onClick();
    await vi.waitFor(() => expect(view.confirmation.current.value).not.toBeNull());
    expect(writes).toEqual([]);
    view.confirmation.finish(false);
    await pending;
    expect(writes).toEqual([]);
    const confirmed = button.props.onClick();
    await vi.waitFor(() => expect(view.confirmation.current.value).not.toBeNull());
    view.confirmation.finish(true);
    await confirmed;
    await vi.waitFor(() =>
      expect(writes[0]).toMatchObject({
        action: 'set_occurrence_status',
        payload: {
          id: 'occ-a',
          status: 'done',
          cascade: true,
          expectedOccurrenceIds: expect.arrayContaining(['occ-a', 'occ-child-a']),
        },
      }),
    );
  },
);


describe('light task controls and recoverable capture', () => {
  function capture() {
    vi.stubGlobal('window', { addEventListener() {}, removeEventListener() {} });
    vi.stubGlobal('document', { addEventListener() {}, removeEventListener() {}, querySelectorAll: () => [] });
    const value = model();
    const create = vi.spyOn(value, 'createTask').mockResolvedValue(undefined);
    return { value, create };
  }
  function button(view: ReturnType<typeof mount>, label: string) {
    return view.all().find((node) => node.tag === 'button' && (node.props['aria-label'] === label || view.text(node) === label))!;
  }
  test('sorting, density and filters use popovers without an in-flow filter panel', async () => {
    const density = vi.fn();
    const view = mount('ToDooTaskViews', { model: model(), section: 'tasks', tree: [], creating: true, 'onUpdate:density': density });
    expect(view.byClass('todo-filter-panel')).toHaveLength(0);
    expect(view.byClass('todo-task-list-heading')).toHaveLength(0);
    expect(view.byClass('todo-task-filter-form')[0].parent?.tag).toBe('details');
    view.all().find((node) => node.tag === 'select' && node.props['aria-label'] === '任务密度')!.props.onChange({ target: { value: 'compact' } });
    expect(density).toHaveBeenCalledWith('compact');
    button(view, '更多筛选条件').props.onClick();
    await Vue.nextTick();
    expect(view.all().some((node) => node.props['aria-label'] === '高级筛选')).toBe(true);
  });
  test('recognized date and repeat can be removed independently before submission', async () => {
    const { value, create } = capture();
    value.newTaskDraft().title = '明天 每天 整理';
    const view = mount('ToDooQuickAdd', { model: value });
    button(view, '移除计划识别').props.onClick();
    await Vue.nextTick();
    expect(button(view, '纠正重复规则')).toBeDefined();
    button(view, '移除重复识别').props.onClick();
    await Vue.nextTick();
    view.all().find((node) => node.tag === 'form')!.props.onSubmit({ preventDefault() {} });
    expect(create).toHaveBeenCalledWith(expect.objectContaining({ title: '整理', plan: null, recurrence: null }), value.newTaskDraft());
    expect(value.newTaskDraft().title).toBe('整理');
  });
  test('use original preserves recognized words as literal title without assigning parsed properties', async () => {
    const { value, create } = capture();
    const title = '明天 下午3点 每天 复习';
    value.newTaskDraft().title = title;
    const view = mount('ToDooQuickAdd', { model: value });
    button(view, '按原文输入').props.onClick();
    await Vue.nextTick();
    view.all().find((node) => node.tag === 'form')!.props.onSubmit({ preventDefault() {} });
    expect(create).toHaveBeenCalledWith(expect.objectContaining({ title, plan: null, recurrence: null }), value.newTaskDraft());
  });
  test('composition blocks form submission until the input composition finishes', async () => {
    const { value, create } = capture();
    value.newTaskDraft().title = '输入中的任务';
    const view = mount('ToDooQuickAdd', { model: value });
    const input = view.all().find((node) => node.tag === 'input' && node.props['aria-label'] === '快速添加任务')!;
    const form = view.all().find((node) => node.tag === 'form')!;
    input.props.onCompositionstart();
    form.props.onSubmit({ preventDefault() {} });
    expect(create).not.toHaveBeenCalled();
    input.props.onCompositionend();
    form.props.onSubmit({ preventDefault() {} });
    expect(create).toHaveBeenCalledOnce();
  });
  test('a confirmed creation still exposes its real task identity when the detail read is unavailable', async () => {
    const { value, create } = capture();
    value.newTaskDraft().title = '已确认但详情读取暂不可用';
    create.mockResolvedValue({ transactionId: null, replayed: false, ids: ['created-task'],
      changed: [{ kind: 'task', id: 'created-task', revision: 'confirmed-revision' }],
      snapshot: { ...value.state.snapshot!, tasks: [] } });
    const created = vi.fn();
    const view = mount('ToDooQuickAdd', { model: value, onCreated: created });
    await view.all().find(node => node.tag === 'form')!.props.onSubmit({ preventDefault() {} });
    expect(created).toHaveBeenCalledWith({ taskId: 'created-task', title: '已确认但详情读取暂不可用', listId: null, planDates: [] });
    expect(value.state.snapshot!.tasks.map(task => task.id)).toEqual(['task-a']);
    expect(create).toHaveBeenCalledOnce();
  });
});


test('cancelling a property restores only that setting and preserves earlier task edits', async () => {
  const value = model();
  value.draft()!.task.title = '先前保留的标题';
  const detail = mount('ToDooTaskDetail', { model: value, tree: [] });
  await detail.ref.value.openProperty('priority');
  const priority = detail.all().find((node) => node.tag === 'select' && node.props['aria-label'] === '优先级')!;
  priority.props.onChange({ target: { value: 'low' } });
  await Vue.nextTick();
  expect(value.draft()!.task.priority).toBe('low');
  detail.all().find((node) => node.tag === 'button' && detail.text(node) === '取消本次设置')!.props.onClick();
  await Vue.nextTick();
  expect(value.draft()!.task).toMatchObject({ title: '先前保留的标题', priority: 'high' });
  expect(value.state.snapshot!.tasks[0].title).toBe('准备报告');
  expect(value.dirty()).toBe(true);
  expect(detail.all().filter((node) => node.props.role === 'dialog')).toHaveLength(0);
});

test('completing a property keeps it in the explicit task draft without saving to the server', async () => {
  const value = model();
  const save = vi.spyOn(value, 'saveTask');
  const detail = mount('ToDooTaskDetail', { model: value, tree: [] });
  await detail.ref.value.openProperty('priority');
  detail.all().find((node) => node.tag === 'select' && node.props['aria-label'] === '优先级')!.props.onChange({ target: { value: 'low' } });
  await Vue.nextTick();
  detail.all().find((node) => node.tag === 'button' && detail.text(node) === '完成设置')!.props.onClick();
  await Vue.nextTick();
  expect(value.draft()!.task.priority).toBe('low');
  expect(value.state.snapshot!.tasks[0].priority).toBe('high');
  expect(value.dirty()).toBe(true);
  expect(save).not.toHaveBeenCalled();
  expect(detail.byClass('todo-detail-save')[0].props.disabled).toBe(false);
});

test('a property can finish with an empty recoverable title while whole-task validation still requires it', async () => {
  const value = model();
  value.draft()!.task.title = '';
  const detail = mount('ToDooTaskDetail', { model: value, tree: [] });
  await detail.ref.value.openProperty('priority');
  detail.all().find(node => node.tag === 'button' && detail.text(node) === '完成设置')!.props.onClick();
  await Vue.nextTick();
  expect(detail.all().filter(node => node.props.role === 'dialog')).toHaveLength(0);
  expect(detail.ref.value.hasInvalidInput()).toBe(false);
  expect(value.validateTaskDraft()).toBe(false);
  await Vue.nextTick();
  expect(detail.all().filter(node => node.props.role === 'alert').some(node => detail.text(node).includes('任务标题'))).toBe(true);
});

test('semantic numeric errors reopen the owning panel and explicit cancel restores its original baseline', async () => {
  const value = model();
  const save = vi.spyOn(value, 'saveTask');
  value.draft()!.task.dependencies = [{ taskId: 'task-b', lagMinutes: 15 }];
  const detail = mount('ToDooTaskDetail', { model: value, tree: [] });
  await detail.ref.value.openProperty('properties');
  value.draft()!.task.dependencies[0].lagMinutes = null as any;
  detail.all().find(node => node.tag === 'button' && node.props['aria-label'] === 'Close')!.props.onClick();
  await Vue.nextTick();
  expect(detail.ref.value.hasInvalidInput()).toBe(true);
  expect(value.validateTaskDraft()).toBe(false);
  await Vue.nextTick();
  expect(detail.all().filter(node => node.props.role === 'dialog').map(node => node.props['aria-label'])).toEqual(['其他属性']);
  detail.all().find(node => node.tag === 'button' && detail.text(node) === '取消本次设置')!.props.onClick();
  await Vue.nextTick();
  expect(value.draft()!.task.dependencies[0].lagMinutes).toBe(15);
  expect(detail.ref.value.hasInvalidInput()).toBe(false);
  expect(save).not.toHaveBeenCalled();
});

test('removing an existing plan with invalid edits creates a valid recoverable deletion marker', async () => {
  const value = model();
  const task = value.draft()!.task;
  value.draft()!.blocks.push(toDooEntitySchemas.timeBlock.parse({
    id: 'existing-plan', revision: 'plan-r1', createdAt: task.createdAt, updatedAt: task.updatedAt,
    occurrenceId: 'occ-a', start: { date: '2026-11-15', time: '09:00' }, durationMinutes: 30,
  }));
  const detail = mount('ToDooTaskDetail', { model: value, tree: [] });
  await detail.ref.value.openProperty('plan');
  value.draft()!.blocks[0].durationMinutes = null as any;
  expect(detail.ref.value.hasInvalidInput()).toBe(true);
  detail.all().find(node => node.tag === 'button' && detail.text(node) === '移除这段安排')!.props.onClick();
  await Vue.nextTick();
  expect(value.draft()!.blocks[0]).toMatchObject({ durationMinutes: 30, revision: 'plan-r1', deletedAt: expect.any(String) });
  expect(detail.ref.value.hasInvalidInput()).toBe(false);
  expect(value.validateTaskDraft()).toBe(true);
  expect(toDooEntitySchemas.timeBlock.safeParse(value.draft()!.blocks[0]).success).toBe(true);
});


test('recording an outcome asks to save criteria and aborts when the selected task changes', async () => {
  const { value, writes } = confirmationModel();
  const edit = vi.fn();
  const save = vi.spyOn(value, 'saveTask');
  const detail = mount('ToDooTaskDetail', { model: value, tree: [], onEdit: edit });
  await detail.ref.value.openProperty('results');
  value.draft()!.task.criteria = '未保存的完成标准';
  const action = detail.all().find(node => node.tag === 'button' && detail.text(node).trim() === '＋ 记录成果与证据')!;
  const pending = action.props.onClick();
  await vi.waitFor(() => expect(detail.confirmation.current.value).not.toBeNull());
  expect(edit).not.toHaveBeenCalled();
  value.selectTask('task-b', 'occ-b');
  detail.confirmation.finish(true);
  await pending;
  expect(save).not.toHaveBeenCalled();
  expect(edit).not.toHaveBeenCalled();
  expect(writes).toHaveLength(0);
});

test('adding an execution record does not reopen its task after the user selects another one', async () => {
  const { value } = confirmationModel();
  value.state.snapshot!.occurrences = value.state.snapshot!.occurrences.filter(occurrence => occurrence.taskId !== 'task-a');
  value.selectTask('task-a');
  // Keep this fixture's empty execution context stable while testing the
  // command reply race; confirmationModel's GET fixture still contains occ-a.
  vi.spyOn(value, 'prepareTaskAction').mockResolvedValue([]);
  let finish!: (result: any) => void;
  const execute = vi.spyOn(value, 'execute').mockImplementation(() => new Promise(resolve => { finish = resolve; }));
  const detail = mount('ToDooTaskDetail', { model: value, tree: [] });
  const action = detail.all().find(node => node.tag === 'button' && detail.text(node).trim() === '添加本次任务记录')!;
  const pending = action.props.onClick();
  await vi.waitFor(() => expect(execute).toHaveBeenCalledOnce());
  expect(execute).toHaveBeenCalledWith(expect.objectContaining({ action: 'materialize_occurrences', payload: expect.objectContaining({ taskId: 'task-a' }) }));
  value.selectTask('task-b', 'occ-b');
  finish({ ids: ['occ-new'] });
  await pending;
  expect(value.state.selectedTaskId).toBe('task-b');
  expect(value.state.selectedOccurrenceId).toBe('occ-b');
});

test('one task More popup retains view rules, organization, templates and selection actions', async () => {
  const value = model();
  const stamp = { revision: 'r1', createdAt: '2026-10-29T08:00:00Z', updatedAt: '2026-10-29T08:00:00Z' };
  value.state.snapshot!.lists.push(toDooEntitySchemas.list.parse({ ...stamp, id: 'work', name: '工作' }));
  value.state.snapshot!.templates.push(toDooEntitySchemas.template.parse({ ...stamp, id: 'template-one', name: '检查模板', tasks: [{ key: 'first', title: '模板中的任务' }] }));
  value.state.filter.listIds = ['work'];
  const edit = vi.fn(), navigate = vi.fn();
  const execute = vi.spyOn(value, 'execute').mockResolvedValue(undefined);
  const view = mount('ToDooTaskViews', { model: value, section: 'board', tree: [], creating: true, scopeListId: 'work', onEdit: edit, onNavigate: navigate });
  const toolbar = view.byClass('todo-task-toolbar')[0];
  const triggers = view.all(toolbar).filter((node) => node.tag === 'details' && node.parent === toolbar).map((popup) => view.text(popup.children.find((node) => node.tag === 'summary')!));
  expect(triggers).toEqual(['搜索', '筛选', '更多']);
  const display = view.byClass('todo-task-display-form')[0];
  for (const label of ['任务展示方式', '任务排序', '看板分组', '任务密度']) {
    expect(view.all(display).filter((node) => node.tag === 'select' && node.props['aria-label'] === label)).toHaveLength(1);
  }
  const action = (label: string) => view.all(display).find((node) => node.tag === 'button' && view.text(node) === label)!;
  for (const label of ['选择任务', '编辑当前清单', '清单习惯', '新建分组', '新建标签', '从模板新建', '新建模板', '保存当前视图']) expect(action(label)).toBeDefined();
  action('新建标签').props.onClick();
  expect(edit).toHaveBeenLastCalledWith('tag');
  action('新建模板').props.onClick();
  expect(edit).toHaveBeenLastCalledWith('template');
  action('保存当前视图').props.onClick();
  expect(edit).toHaveBeenLastCalledWith('view', undefined, expect.objectContaining({ mode: 'board', filter: { listIds: ['work'] } }));
  action('选择任务').props.onClick();
  await Vue.nextTick();
  expect(view.byClass('todo-batch')).toHaveLength(1);
  view.all(display).find((node) => node.tag === 'select' && node.props['aria-label'] === '任务展示方式')!.props.onChange({ target: { value: 'matrix' } });
  expect(navigate).toHaveBeenLastCalledWith('matrix');
  action('从模板新建').props.onClick();
  await Vue.nextTick();
  await view.all().find((node) => node.tag === 'button' && view.text(node).trim() === '检查模板')!.props.onClick();
  expect(execute).toHaveBeenCalledWith({ action: 'apply_template', payload: { templateId: 'template-one', listId: 'work', titlePrefix: '' } });
});

test('capture keeps detailed creation available after focus without a redundant collapsed action', async () => {
  vi.stubGlobal('window', { addEventListener() {}, removeEventListener() {} });
  vi.stubGlobal('document', { addEventListener() {}, removeEventListener() {}, querySelectorAll: () => [] });
  const expand = vi.fn();
  const capture = mount('ToDooQuickAdd', { model: model(), onExpand: expand });
  const detailButtons = () => capture.all().filter((node) => node.tag === 'button' && node.props['aria-label'] === '详细添加');
  expect(detailButtons()).toHaveLength(0);
  capture.all().find((node) => node.tag === 'form')!.props.onFocusin();
  await Vue.nextTick();
  expect(detailButtons()).toHaveLength(1);
  detailButtons()[0].props.onClick();
  expect(expand).toHaveBeenCalledOnce();
});


test('optional metadata switches preserve task status, plan and overdue deadline without changing entities', () => {
  const value = model();
  const base = value.items()[0];
  const task = toDooEntitySchemas.task.parse({ ...base.task, listId: 'work', noteRefs: [{ noteId: 'note-a', role: 'material', title: '参考资料' }], recurrence: { id: 'rule-a', frequency: 'daily', anchorDate: '2026-10-29', timeZone: 'UTC' } });
  const stamp = { revision: 'r1', createdAt: '2026-10-29T08:00:00Z', updatedAt: '2026-10-29T08:00:00Z' };
  const item = { ...base, task, status: 'blocked' as const, list: toDooEntitySchemas.list.parse({ ...stamp, id: 'work', name: '工作' }),
    occurrence: { ...base.occurrence!, status: 'blocked' as const, due: { date: '2026-10-28', time: null, timeZone: 'UTC' } },
    blocks: [toDooEntitySchemas.timeBlock.parse({ ...stamp, id: 'block-a', occurrenceId: 'occ-a', start: { date: '2026-10-29', time: '10:00', timeZone: 'UTC' }, durationMinutes: 30 })],
  };
  const before = JSON.stringify(item);
  const row = mount('ToDooTaskRow', { item, today: '2026-10-30', timeZone: 'UTC', displayFields: { list: false, priority: false, recurrence: false, resources: false } });
  expect(row.byClass('todo-priority-label')).toHaveLength(0);
  expect(row.byClass('todo-row-list')).toHaveLength(0);
  expect(row.all().filter((node) => String(node.props['aria-label'] || '').startsWith('关联资料 '))).toHaveLength(0);
  expect(row.all().filter((node) => node.props['aria-label'] === '重复任务')).toHaveLength(0);
  expect(row.text(row.byClass('todo-task-meta')[0])).toContain('受阻');
  expect(row.byClass('todo-task-date')).toHaveLength(2);
  expect(row.text(row.byClass('todo-task-dates')[0])).toContain('计划');
  expect(row.text(row.byClass('todo-task-dates')[0])).toContain('截止');
  expect(row.byClass('todo-task-dates')[0].props['aria-label']).toContain('计划');
  expect(row.byClass('todo-task-dates')[0].props['aria-label']).toContain('截止');
  expect(row.byClass('todo-danger')).toHaveLength(1);
  expect(JSON.stringify(item)).toBe(before);
});


test.each([
  ['same day', '2026-10-30', '10:00', '2026-10-30', '17:30', '今天10:00–17:30'],
  ['different days', '2026-10-30', '10:00', '2026-10-31', '17:30', '计划今天10:00截止明天17:30'],
  ['untimed start', '2026-10-30', null, '2026-10-31', '17:30', '计划今天截止明天17:30'],
  ['same point', '2026-10-30', '10:00', '2026-10-30', '10:00', '计划/截止今天10:00'],
  ['deadline only', null, null, '2026-10-30', '17:30', '截止今天17:30'],
  ['plan only', '2026-10-30', '10:00', null, null, '计划今天10:00'],
])('task date presentation uses a compact range for %s without mutating dates', (_case, planDate, planTime, dueDate, dueTime, expected) => {
  vi.useFakeTimers(); vi.setSystemTime(new Date('2026-10-30T08:00:00Z'));
  const base = model().items()[0];
  const stamp = { revision: 'r1', createdAt: '2026-10-29T08:00:00Z', updatedAt: '2026-10-29T08:00:00Z' };
  const item = { ...base, status: 'todo' as const,
    task: toDooEntitySchemas.task.parse({ ...base.task, recurrence: null }),
    occurrence: { ...base.occurrence!, status: 'todo' as const, due: dueDate ? { date: dueDate, time: dueTime, timeZone: 'UTC' } : null },
    blocks: planDate ? [toDooEntitySchemas.timeBlock.parse({ ...stamp, id: 'range-block', occurrenceId: base.occurrence!.id,
      start: { date: planDate, time: planTime, timeZone: 'UTC' }, durationMinutes: 30 })] : [],
  };
  const original = JSON.stringify(item);
  const row = mount('ToDooTaskRow', { item, today: '2026-10-30', timeZone: 'UTC' });
  const dateGroup = row.byClass('todo-task-dates')[0];
  expect(row.text(dateGroup).replace(/\s/g, '')).toBe(expected);
  expect(dateGroup.props['aria-label']).toContain(planDate ? '计划' : '截止');
  if (dueDate) expect(dateGroup.props['aria-label']).toContain('截止');
  expect(JSON.stringify(item)).toBe(original);
});

test('display field choices survive remount and only hide the selected optional field', async () => {
  const saved = new Map<string, string>();
  vi.stubGlobal('localStorage', { getItem: (key: string) => saved.get(key) || null, setItem: (key: string, value: string) => saved.set(key, value), removeItem: (key: string) => saved.delete(key) });
  const firstModel = model();
  const originalTasks = JSON.stringify(firstModel.state.snapshot!.tasks);
  const execute = vi.spyOn(firstModel, 'execute');
  const first = mount('ToDooTaskViews', { model: firstModel, section: 'tasks', tree: [], creating: true });
  expect(first.byClass('todo-priority-label')).toHaveLength(1);
  const option = (view: ReturnType<typeof mount>, label: string) => view.all().find((node) => node.tag === 'input' && node.parent?.tag === 'label' && view.text(node.parent) === label)!;
  option(first, '优先级').props.onChange({ target: { checked: false } });
  await Vue.nextTick();
  expect(first.byClass('todo-priority-label')).toHaveLength(0);
  expect(option(first, '清单').props.checked).toBe(true);
  expect(option(first, '重复').props.checked).toBe(true);
  expect(JSON.stringify(firstModel.state.snapshot!.tasks)).toBe(originalTasks);
  expect(execute).not.toHaveBeenCalled();
  const restored = mount('ToDooTaskViews', { model: model(), section: 'tasks', tree: [], creating: true });
  expect(option(restored, '优先级').props.checked).toBe(false);
  expect(restored.byClass('todo-priority-label')).toHaveLength(0);
  expect(restored.byClass('todo-task-dates')).toHaveLength(1);
});
