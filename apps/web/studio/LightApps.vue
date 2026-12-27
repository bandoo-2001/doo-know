<script setup lang="ts">
import { ref, computed, onMounted, onBeforeUnmount, watch, nextTick } from 'vue';
import { api } from '../api';
import { studioLimit, studioUsage } from '../../../shared/studio-integrity';
import ToolBuilder from './tools/ToolBuilder.vue';
import ToolDesignHistory from './tools/ToolDesignHistory.vue';
import ToolOptions from './tools/ToolOptions.vue';
import Icon from '../components/Icon.vue';
import { defaultProfile } from '../../../shared/personal-tools';
import { themeColors } from './tools/presets';
import { uuid, newField, newTable, enumValues } from './mini';
import type { Studio, MiniField, MiniTable, DeferredTables } from '../../../shared/studio';
import {
  analysisMaxLength,
  applies,
  appearanceOnly,
  ownerColumns,
  comparisons,
  flowSteps,
  formIssue,
  formRecord,
  generatedDraft,
  sandboxProposal,
  tableSignature,
  writable,
  type LightConfig,
  type FlowItem,
  type FlowStepResult,
  type LightSpec,
} from '../../../shared/light-apps';
import type { AiLaunch } from '../../../shared/ai-contracts';
import { sha256Hex } from '../../../shared/sha256';
const builder = ref<InstanceType<typeof ToolBuilder>>();
const designing = ref(false);
const designHistory = ref<InstanceType<typeof ToolDesignHistory>>();
function designRestored(id:string) {
  return run(async()=>{
    await load();
    if(!alive)return;
    if(active.value?.id===id)select(items.value.find(item=>item.id===id),false);
    message.value='已恢复工具展示配置，现有记录、字段、流程和授权均保留。';
  },'read');
}
const props = defineProps<{
  scope: string;
  version: number;
  data: Studio;
  deferred?: DeferredTables;
  saving: boolean;
  dirty: boolean;
  selected?: string;
  eventId?: string;
}>();
const emit = defineEmits<{
  save: [];
  open: [id: string];
  settings: [];
  ask: [request: AiLaunch];
  refresh: [];
  select: [id: string];
}>();
type SavedApp = LightConfig & { changed: boolean };
const items = ref<SavedApp[]>([]),
  events = ref<FlowItem[]>([]),
  active = ref<LightConfig>(),
  baseline = ref(''),
  secret = ref(''),
  message = ref(''),
  activity = ref<'read' | 'write'>(),
  busy = computed(() => !!activity.value),
  outgoing = ref(false),
  preview = ref(''),
  drag = ref(-1),
  flowDrag = ref(-1),
  draftFields = ref<Record<string, string>>({}),
  trial = ref(''),
  pending = ref<{
    requestId: string;
    table: string;
    tableName: string;
    signature: string;
    fields: { id: string; name: string }[];
    values: Record<string, string>;
  }>(),
  analyses = ref<Record<string, string>>({}),
  frame = ref<HTMLIFrameElement>(),
  review = ref<HTMLElement>(),
  targetHost = ref('');
const templates: Record<string, MiniField[]> = {
  记账: [
    newField('用途'),
    newField('日期', '日期'),
    newField('金额', '数字'),
    newField('收支', '枚举', '收入,支出'),
  ],
  报名: [newField('姓名'), newField('参加日期', '日期'), newField('备注')],
  库存: [newField('名称'), newField('数量', '数字'), newField('单价', '数字')],
  项目: [
    newField('名称'),
    newField('计划日期', '日期'),
    newField('进度', '进度'),
    newField('说明'),
  ],
};
const tables = computed(() =>
  props.data.databases.flatMap((d) =>
    d.tables.map((t) => ({
      table: t,
      count: props.deferred?.[t.id]?.count ?? t.rows.length,
      label: d.name + ' / ' + t.name,
    })),
  ),
);
const table = computed(
  () => tables.value.find((t) => t.table.id === active.value?.spec.table)?.table,
);
const available = computed(() => table.value?.fields.filter(writable) || []);
const form = computed(
  () => active.value?.spec.fields.flatMap((id) => available.value.filter((f) => f.id === id)) || [],
);
const ownerFields = computed(() =>
  active.value
    ? ownerColumns(active.value.spec).flatMap((id) => available.value.filter((f) => f.id === id))
    : [],
);
const saved = computed(() => items.value.find((item) => active.value?.id === item.id));
const dirtyConfig = computed(
  () => !!active.value && JSON.stringify(active.value) !== baseline.value,
);
const matchesDraft = computed(() => {
  const draft = pending.value,
    current = table.value;
  return (
    !!draft &&
    !!current &&
    draft.table === current.id &&
    draft.signature === tableSignature(current) &&
    draft.fields.length === form.value.length &&
    draft.fields.every((f) => form.value.some((item) => item.id === f.id))
  );
});
const maySubmit = computed(
  () =>
    matchesDraft.value &&
    !!active.value?.version &&
    !!active.value.spec.sandboxAppend &&
    !dirtyConfig.value &&
    !props.dirty &&
    !props.saving &&
    !saved.value?.changed,
);
const promptText = ref(''),
  generated = ref(''),
  candidate = ref<ReturnType<typeof generatedDraft>>();
const hasTrial = computed(() => Object.values(draftFields.value).some(Boolean));
const orphanAnalyses = computed(() =>
  Object.keys(analyses.value).filter(
    (id) =>
      analyses.value[id] &&
      !events.value.some((e) => e.id === id && e.steps[e.done.length] === 'AI 分析'),
  ),
);
const invalid = computed(() =>
  active.value
    ? table.value
      ? formIssue(table.value, active.value.spec)
      : '原数据表不存在，请重新选择'
    : '',
);
let alive = true;
const readController = new AbortController();
function clearPreview() {
  preview.value = '';
}
function select(item?: SavedApp, navigate = true) {
  active.value = item
    ? JSON.parse(
        JSON.stringify({
          id: item.id,
          version: item.version,
          designVersion: item.designVersion ?? 0,
          spec: item.spec,
        }),
      )
    : undefined;
  baseline.value = JSON.stringify(active.value) || '';
  clearPreview();
  pending.value = undefined;
  secret.value = '';
  message.value = '';
  trial.value = '';
  draftFields.value = {};
  if (navigate && (item?.id || '') !== (props.selected || '')) emit('select', item?.id || '');
}
function restoreSelection(id?: string) {
  if ((id || '') === (active.value?.version ? active.value.id : '')) return;
  // The host already confirmed discarding drafts for a browser history change.
  if (id && designing.value) builder.value?.discard();
  const item = items.value.find((entry) => entry.id === id);
  select(item, false);
  if (id && !item) message.value = '轻应用已不存在或无权访问，请重新选择。';
}
function hasUnsavedChanges() {
  return (
    designHistory.value?.isSaving() ||
    activity.value === 'write' ||
    !!builder.value?.hasUnsavedChanges() ||
    dirtyConfig.value ||
    !!pending.value ||
    hasTrial.value ||
    !!promptText.value ||
    !!generated.value ||
    !!candidate.value ||
    Object.values(analyses.value).some(Boolean)
  );
}
function requestLeave() {
  return (
    !designHistory.value?.isSaving() &&
    activity.value !== 'write' &&
    !builder.value?.pending() &&
    (!hasUnsavedChanges() ||
      confirm('离开后会清空本页未保存的应用编辑、试填、AI 输入及入表草稿，继续吗？'))
  );
}
function requestSwitch() {
  // Design and analysis inputs stay mounted when selecting another app.
  return (
    !busy.value &&
    !builder.value?.pending() &&
    (!(dirtyConfig.value || pending.value || hasTrial.value) ||
      confirm('放弃当前应用未保存的编辑、试填及入表草稿？'))
  );
}
function clearTrial() {
  if (hasTrial.value && !confirm('清空当前试填内容？')) return;
  draftFields.value = {};
  trial.value = '';
}
function discardDraft() {
  if (pending.value && confirm('放弃这条尚未入表的记录？')) pending.value = undefined;
}
function discardAnalysis(id: string) {
  if (confirm('确认放弃未提交的分析内容？')) delete analyses.value[id];
}
defineExpose({ requestLeave, hasUnsavedChanges });
// Block duplicate actions while reading, but only mutating work may block navigation.
async function run(fn: () => Promise<void>, kind: 'read' | 'write' = 'write') {
  if (busy.value) return;
  activity.value = kind;
  message.value = '';
  try {
    await fn();
  } catch (e) {
    message.value = e instanceof Error ? e.message : String(e);
  } finally {
    activity.value = undefined;
  }
}
const inbox = ref<HTMLElement>();
const highlighted = ref('');
const eventNotice = ref('');
async function locateEvent(id?: string) {
  highlighted.value = '';
  eventNotice.value = '';
  if (!id) return;
  await nextTick();
  const selected = events.value.find((item) => item.id === id);
  if (!selected) eventNotice.value = '该流程已取消、已移除或不在当前知识库。';
  else highlighted.value = id;
  const target = document.getElementById('flow-' + id) || inbox.value;
  target?.focus({ preventScroll: true });
  target?.scrollIntoView({ block: 'center' });
}
async function cancelFlow(item: FlowItem) {
  if (
    !confirm(
      '取消「' +
        item.title +
        '」的所有剩余步骤？已完成的操作和原记录会保留，未提交的分析草稿将清空。',
    )
  )
    return;
  await run(async () => {
    await api('/api/studio/apps/cancel', 'POST', { id: item.id, done: item.done.length });
    delete analyses.value[item.id];
    if (highlighted.value === item.id) highlighted.value = '';
    await load();
    eventNotice.value = '已取消剩余步骤，原记录仍保留。';
  });
}
function refreshTools() {
  return run(async () => {
    await load();
    if (alive) emit('refresh');
  }, 'read');
}
async function load() {
  const response = await api<{
    items: SavedApp[];
    events: FlowItem[];
    outgoing: boolean;
    receiver: string;
  }>(
    '/api/studio/apps' + (props.eventId ? '?event=' + encodeURIComponent(props.eventId) : ''),
    'GET',
    undefined,
    { signal: readController.signal },
  );
  if (!alive) return;
  items.value = response.items;
  events.value = response.events;
  outgoing.value = response.outgoing;
  targetHost.value = response.receiver;
}
watch(
  () => active.value?.spec,
  () => {
    clearPreview();
    trial.value = '';
    secret.value = '';
  },
  { deep: true, flush: 'sync' },
);
watch(
  generated,
  () => {
    candidate.value = undefined;
  },
  { flush: 'sync' },
);
onMounted(() => {
  window.addEventListener('message', incoming);
  void run(async () => {
    await load();
    if (alive) {
      restoreSelection(props.selected);
      if (props.eventId) await locateEvent(props.eventId);
    }
  }, 'read');
});
watch(() => props.selected, restoreSelection);
watch(
  () => props.eventId,
  async (id) => {
    if (id && designing.value) builder.value?.discard();
    if (id && !events.value.some((e) => e.id === id)) await run(load, 'read');
    await locateEvent(id);
  },
);
onBeforeUnmount(() => {
  alive = false;
  readController.abort();
  window.removeEventListener('message', incoming);
  clearPreview();
  secret.value = '';
});
function stage(target: MiniTable, spec: LightSpec, createTable: boolean) {
  if (props.saving || !requestSwitch()) return;
  if (createTable) {
    if (props.data.databases.length >= 100) {
      message.value = '工作台最多可建 100 个数据库';
      return;
    }
    const db = { id: uuid(), name: spec.title, tables: [target] };
    if (
      studioUsage({ ...props.data, databases: [...props.data.databases, db] }, props.deferred)
        .total > studioLimit
    ) {
      message.value = '工作台容量不足，请精简数据';
      return;
    }
    props.data.databases.push(db);
    emit('save');
  }
  select();
  active.value = { id: uuid(), version: 0, spec };
}
function create(title: string, fields?: MiniField[]) {
  const target = fields
    ? newTable(
        title,
        fields.map((f) => ({ ...f, id: uuid() })),
      )
    : tables.value[0]?.table;
  if (!target) {
    message.value = '请先建立数据表或选择模板';
    return;
  }
  if (fields) target.fields[0].required = true;
  stage(
    target,
    {
      table: target.id,
      title,
      fields: fields ? target.fields.filter(writable).map((f) => f.id) : [],
      published: false,
      hook: false,
      sandboxAppend: false,
      html: '',
      rule: { field: '', operator: '包含', contains: '', steps: [] },
    },
    !!fields,
  );
}
function generate() {
  const question = [
    '请根据以下需求设计 DooKnow 轻应用，仅返回严格 JSON。不得包含密钥、权限、外部地址或 Markdown 围栏。',
    '格式示例 {"title":"名称","fields":[{"name":"事项","kind":"文本","required":true}],"rule":{"field":"事项","operator":"非空","contains":"","steps":["通知"]},"html":"自包含页面源码"}。',
    '字段类型支持文本、数字、日期、网址、评分、进度、枚举。枚举以 options 字符串保存逗号分隔的选项。rule 可省略，步骤限通知、笔记、任务、AI 分析。',
    'HTML 只使用内联 CSS 和 JS，禁止网络与持久存储。表单提交事件中阻止默认提交，仅通过 parent.postMessage({type:"dooknow-form",values:{"事项":"值"}},"*") 提交待审草稿。values 的键必须为设计的字段名，值为字符串。显示等待主人确认，不能宣称已写入。',
    '需求 ' + promptText.value.trim(),
  ].join('\n');
  emit('ask', { question, noteIds: [], job: 'chat' });
}
function reviewGenerated() {
  message.value = '';
  try {
    candidate.value = generatedDraft(generated.value, uuid);
  } catch (e) {
    message.value = e instanceof SyntaxError ? '请粘贴完整的 JSON 对象' : String(e);
  }
}
function confirmGenerated() {
  if (!candidate.value) return;
  const { table: target, spec } = candidate.value;
  stage(target, spec, true);
  if (active.value?.spec.table === target.id) {
    candidate.value = undefined;
    generated.value = '';
    promptText.value = '';
  }
}
function reorder(kind: 'field' | 'flow', to: number) {
  const current = active.value;
  if (!current) return;
  if (kind === 'field' && drag.value >= 0 && drag.value < current.spec.fields.length) {
    const list = current.spec.fields;
    list.splice(to, 0, ...list.splice(drag.value, 1));
  }
  if (kind === 'flow' && flowDrag.value >= 0 && flowDrag.value < current.spec.rule.steps.length) {
    const list = current.spec.rule.steps;
    list.splice(to, 0, ...list.splice(flowDrag.value, 1));
  }
  drag.value = flowDrag.value = -1;
}
function changeTable(event: Event) {
  const item = active.value;
  if (!item) return;
  const select = event.target as HTMLSelectElement;
  if (pending.value || (hasTrial.value && !confirm('切换目标表会清空试填内容，继续吗？'))) {
    select.value = item.spec.table;
    if (pending.value) message.value = '请先核对或放弃页面提交的草稿。';
    return;
  }
  item.spec.table = select.value;
  delete item.spec.tool;
  delete item.spec.privateFields;
  item.spec.fields = [];
  item.spec.rule.field = '';
  item.spec.published = item.spec.hook = item.spec.sandboxAppend = false;
  item.spec.rule.steps = [];
  draftFields.value = {};
}
function trialRun() {
  const item = active.value,
    t = table.value;
  if (!item || !t) return;
  try {
    const values = Object.fromEntries(form.value.map((f) => [f.id, draftFields.value[f.id] || '']));
    const cells = formRecord(t, item.spec, values);
    const result = applies(item.spec.rule, cells) ? item.spec.rule.steps : [];
    trial.value = result.length
      ? '试运行通过 · 入表 → ' + result.join(' → ')
      : '试运行通过 · 仅入表';
  } catch (e) {
    trial.value = e instanceof Error ? e.message : String(e);
  }
}
async function save() {
  const item = active.value,
    t = table.value;
  if (!item || !t || props.saving || props.dirty || invalid.value) return;
  const designOnly =
    !!saved.value && !saved.value.changed && appearanceOnly(saved.value.spec, item.spec);
  const summary = designOnly
    ? ['本次仅更新名称、工具展示列、外观或统计。不改变数据表、表单权限、Webhook 密钥和待办步骤。']
    : [
        '目标表 ' + (tables.value.find((v) => v.table.id === t.id)?.label || t.name),
        '允许新增的字段 ' + form.value.map((f) => f.name).join('、'),
        item.spec.published ? '公开表单可由知道地址的人填写。' : '',
        item.spec.hook ? '接收入站 Webhook，保存时轮换密钥。' : '',
        item.spec.sandboxAppend ? '允许沙箱提出新记录，由主人逐条确认。' : '',
        item.version ? '旧版本未完成的流程会暂停，可在流程收件箱取消剩余步骤。' : '',
      ].filter(Boolean);
  if (
    (item.version || item.spec.published || item.spec.hook || item.spec.sandboxAppend) &&
    !confirm(summary.join('\n') + '\n确认保存应用与授权？')
  )
    return;
  const payload = JSON.parse(JSON.stringify(item)) as LightConfig;
  const expectedSchema = await sha256Hex(tableSignature(t));
  if (!alive) return;
  const result = await api<{ version: number; designVersion: number; secret: string }>(
    '/api/studio/apps',
    'PUT',
    {
      ...payload,
      expectedSchema,
    },
  );
  if (!alive) return;
  item.version = result.version;
  item.designVersion = result.designVersion;
  secret.value = result.secret;
  baseline.value = JSON.stringify(item);
  if (item.id !== props.selected) emit('select', item.id);
  await load();
  message.value = designOnly ? '应用已保存，现有授权和流程保持不变' : '应用已保存';
}
async function remove() {
  const selected = active.value;
  if (
    !selected ||
    !confirm(
      '移除应用和对外入口，清空未保存的草稿？表中记录仍保留，未完成的步骤将暂停，可在流程收件箱取消。',
    )
  )
    return;
  await api('/api/studio/apps/' + selected.id, 'DELETE', undefined, {
    ifMatch: selected.version + '.' + (selected.designVersion ?? 0),
  });
  select();
  await load();
  message.value = '应用已移除，表中记录已保留';
}
function demonstrate() {
  const item = active.value;
  if (
    !item?.spec.html.trim() ||
    !confirm('将执行当前页面的 HTML 和脚本，请仅预览已审阅的源码。此页面不接收私人表格记录。')
  )
    return;
  clearPreview();
  message.value = '';
  preview.value =
    "<meta http-equiv=\"Content-Security-Policy\" content=\"default-src 'none'; style-src 'unsafe-inline'; script-src 'unsafe-inline'; img-src data:; form-action 'none'; base-uri 'none'; worker-src 'none'; child-src 'none'; connect-src 'none'\"><meta name=\"referrer\" content=\"no-referrer\">" +
    item.spec.html;
}
async function loadHtml(event: Event) {
  const control = event.target as HTMLInputElement,
    file = control.files?.[0],
    item = active.value;
  control.value = '';
  if (!file || !item) return;
  if (file.size > 262144 || !/[.]html?$/i.test(file.name))
    throw Error('请选择 65536 字符以内的 HTML 页面');
  const source = await file.text();
  if (source.length > 65536) throw Error('页面超过 65536 字符');
  if (active.value !== item || !alive) return;
  if (item.spec.html && !confirm('用所选页面替换编辑中的源码？')) return;
  item.spec.html = source;
}
function incoming(event: MessageEvent) {
  if (
    !alive ||
    !preview.value ||
    !frame.value ||
    event.source !== frame.value.contentWindow ||
    event.origin !== 'null' ||
    pending.value ||
    busy.value ||
    !active.value ||
    !table.value
  )
    return;
  if (!event.data || event.data.type !== 'dooknow-form') return;
  try {
    const values = sandboxProposal(event.data, form.value);
    formRecord(table.value, active.value.spec, values);
    pending.value = {
      requestId: uuid(),
      table: table.value.id,
      tableName: table.value.name,
      signature: tableSignature(table.value),
      fields: form.value.map(({ id, name }) => ({ id, name })),
      values,
    };
    message.value = '';
    void nextTick(() => review.value?.scrollIntoView({ block: 'nearest' }));
  } catch {
    message.value = '未接受页面请求，请检查字段授权、类型、长度和必填项。';
  }
}
async function approveDraft() {
  const draft = pending.value,
    item = active.value,
    t = table.value;
  if (!draft || !item || !t || !maySubmit.value || invalid.value) return;
  if (!confirm('确认将这条记录追加到「' + t.name + '」？')) return;
  await api('/api/studio/apps/' + item.id + '/append', 'POST', {
    requestId: draft.requestId,
    values: draft.values,
    version: item.version,
  });
  pending.value = undefined;
  preview.value = '';
  if (alive) {
    emit('refresh');
    await load();
    message.value = '记录已新增';
  }
}
async function processEvent(event: FlowItem, submitAnalysis = false) {
  if (busy.value || props.dirty || props.saving || dirtyConfig.value || pending.value) return;
  const step = event.steps[event.done.length];
  const text = analyses.value[event.id]?.trim();
  if (!step || (submitAnalysis && (step !== 'AI 分析' || !text))) return;
  const approvalText =
    step === 'AI 分析'
      ? submitAnalysis
        ? '已核对「' + event.title + '」的分析内容，确认保存结果并完成此步骤？'
        : '在助手中预览应用标题和记录标识？返回后需填写并确认分析结果，本次不会完成步骤。'
      : step === 'Webhook'
        ? '将事件、应用和记录标识发送至 ' + targetHost.value + '？'
        : '执行「' + step + '」？仅使用应用标题与记录标识。';
  if (!confirm(approvalText)) return;
  let question: string | undefined;
  await run(async () => {
    const requestId = 'run-' + event.id + '-' + event.done.length;
    const result = await api<FlowStepResult>('/api/studio/apps/step', 'POST', {
      id: event.id,
      step,
      requestId,
      ...(submitAnalysis ? { analysis: { text, confirmed: true } } : {}),
    });
    if (!result.ok) {
      question = result.question;
      message.value = '尚未完成分析。请返回流程收件箱，填写并确认结果。';
      return;
    }
    if (step === 'AI 分析') {
      if (!result.analysis || result.analysis !== text)
        throw Error('未收到已保存的分析结果，请刷新核对');
      delete analyses.value[event.id];
    }
    if (result.noteId)
      window.dispatchEvent(
        new CustomEvent('dooknow-workspace-changed', { detail: { noteId: result.noteId } }),
      );
    if (result.taskId) window.dispatchEvent(new Event('dooknow-to-doo-changed'));
    await load();
    message.value = '已处理「' + step + '」';
  });
  if (question && alive) emit('ask', { job: 'chat', noteIds: [], question });
}
</script>

<template>
  <ToolDesignHistory
    ref="designHistory" :scope="scope"
    :blocked="busy || dirty || saving || dirtyConfig || !!pending || hasTrial || !!builder?.hasUnsavedChanges()"
    @restored="designRestored"
  />
  <ToolBuilder
    @history="(id) => designHistory?.show(id)"
    ref="builder"
    :tables="tables"
    :tools="items"
    v-show="!active"
    :scope="scope"
    :version="version"
    :disabled="
      dirty ||
      saving ||
      busy ||
      !!active ||
      !!generated ||
      !!promptText ||
      !!candidate ||
      Object.values(analyses).some(Boolean)
    "
    @open="(id) => emit('open', id)"
    @settings="emit('settings')"
    @refresh="emit('refresh')"
    @design="designing = $event"
  />
  <template v-if="!designing">
    <div v-if="active" class="tool-editor-info">
      <button type="button" @click="requestSwitch() && select()">
        <Icon name="back" :size="15" />我的工具
      </button>
      <strong>{{ active.spec.title }} · 设计与授权</strong>
      <button v-if="active.version && !saved?.changed" :disabled="busy||saving" type="button" @click="designHistory?.show(active.id)">设计历史</button>
      <button
        type="button"
        class="accent"
        v-if="active.version"
        :disabled="busy || dirtyConfig || !!saved?.changed"
        @click="emit('open', active.id)"
      >
        打开工具
      </button>
    </div>
    <section v-if="!active" class="tool-shelf">
      <div class="ui-section-heading">
        <h3>
          我的工具 <small>{{ items.length }}</small>
        </h3>
        <button
          type="button"
          :disabled="busy || saving"
          @click="refreshTools"
          aria-label="刷新我的工具"
        >
          <Icon name="refresh" :size="16" />
        </button>
      </div>
      <div v-if="items.length" class="saved-apps" role="group" aria-label="已保存轻应用">
        <article
          v-for="item in items"
          :key="item.id"
          :style="{ '--tint': themeColors[item.spec.tool?.theme || '青松'] }"
        >
          <button
            type="button"
            class="tool-open"
            :disabled="busy || saving"
            :aria-label="'打开' + item.spec.title"
            @click="item.changed ? requestSwitch() && select(item) : emit('open', item.id)"
          >
            <span class="tool-card-icon"
              ><Icon :name="item.spec.tool?.icon || 'table'" :size="21"
            /></span>
            <span
              ><strong>{{ item.spec.title }}</strong>
              <small
                >{{ item.changed ? '需核对授权' : item.spec.published ? '表单已公开' : '私有工具' }}
                ·
                {{ tables.find((t) => t.table.id === item.spec.table)?.count ?? '—' }}
                条记录</small
              >
            </span>
            <Icon name="forward" :size="16" />
          </button>
          <div class="saved-tool-actions">
            <button v-if="!item.changed" type="button" :aria-label="'设计历史 '+item.spec.title"
              class="tool-setup" :disabled="busy||saving||builder?.pending()" @click="designHistory?.show(item.id)">
              <Icon name="clock" :size="15"/> 设计历史
            </button>
            <button
              v-if="!item.changed"
              type="button"
              :aria-label="'AI 调整 ' + item.spec.title"
              class="tool-setup"
              :disabled="busy || saving || builder?.pending()"
              @click="builder?.adjust(item.id)"
            >
              <Icon name="sparkles" :size="15" /> AI 调整
            </button>
            <button
              type="button"
              :aria-label="'设计与授权 ' + item.spec.title"
              class="tool-setup"
              :disabled="busy || saving"
              @click="requestSwitch() && select(item)"
            >
              <Icon name="settings" :size="14" />设计与授权
            </button>
          </div>
        </article>
      </div>
      <p v-else-if="!busy && !message" class="no-tools">
        创建的工具会保存在这里。点上方模板，可先用示例数据试用。
      </p>
    </section>
    <div v-if="!active" class="form-library">
      <div class="ui-section-heading">
        <h3 class="section-title">表单与流程</h3>
      </div>
      <div class="line">
        <button @click="create('自定义表单')" :disabled="busy || saving">选择已有表</button>
        <button
          v-for="(fields, name) in templates"
          :key="name"
          :disabled="busy || saving"
          @click="create(name, fields)"
        >
          {{ name }}模板
        </button>
      </div>
      <details>
        <summary>高级导入 · AI 设计轻应用与自定义 HTML</summary>
        <div class="line">
          <textarea v-model="promptText" placeholder="描述要制作的工具" maxlength="2800" /><button
            :disabled="busy || !promptText.trim()"
            @click="generate"
          >
            在助手中预览需求
          </button>
        </div>
        <p>
          粘贴助手生成的
          JSON，先核对字段、处理步骤及页面源码。确认创建后数据表保存在当前工作台，公开入口默认关闭。
        </p>
        <textarea
          v-model="generated"
          class="source"
          placeholder="粘贴 JSON"
          maxlength="180000"
          rows="5"
        />
        <button @click="reviewGenerated" :disabled="!generated.trim() || busy">预览生成方案</button>
        <section v-if="candidate" class="tile">
          <h3>{{ candidate.spec.title }}</h3>
          <p v-for="f in candidate.table.fields" :key="f.id">
            {{ f.name }} · {{ f.kind }} {{ f.required ? '必填' : '' }} {{ f.options }}
          </p>
          <p>处理顺序 · {{ candidate.spec.rule.steps.join(' → ') || '仅入表' }}</p>
          <pre>{{ candidate.spec.html }}</pre>
          <button class="accent" @click="confirmGenerated" :disabled="busy || saving">
            确认创建私有草稿
          </button>
        </section>
      </details>
    </div>
    <p class="hint" v-if="active">
      {{ saved?.changed ? '入口暂停' : saved?.spec.published ? '标准表单已公开' : '标准表单未公开'
      }}{{ dirtyConfig ? ' · 尚未保存' : '' }}
    </p>
    <p role="status">{{ message }}</p>
    <fieldset v-if="active" class="tile app-editor" :disabled="busy">
      <div class="design-body">
        <section>
          <div class="grid app-fields">
            <label
              >应用名称<input v-model="active.spec.title" aria-label="应用名称" maxlength="100"
            /></label>
            <label
              >目标表<select
                aria-label="目标表"
                :value="active.spec.table"
                @change="changeTable"
                :disabled="!!pending"
              >
                <option v-for="t in tables" :key="t.table.id" :value="t.table.id">
                  {{ t.label }}
                </option>
              </select></label
            >
          </div>
          <p v-if="saved?.changed" role="alert">
            原表结构已变化，旧入口已暂停。请重新核对列，并保存授权。
          </p>
          <h3>表单字段</h3>
          <p v-if="active.spec.privateFields?.length">
            仅工具内使用的字段 ·
            {{
              active.spec.privateFields
                .map((id) => available.find((f) => f.id === id)?.name || '已移除')
                .join('、')
            }}。勾选后将纳入表单授权范围。
          </p>
          <div class="line" v-if="active.spec.privateFields?.length">
            <button
              type="button"
              v-for="(id, index) in active.spec.privateFields"
              :key="id"
              @click="active.spec.privateFields?.splice(index, 1)"
            >
              解除工具列 · {{ available.find((f) => f.id === id)?.name || '已移除' }}
            </button>
          </div>
          <div class="line">
            <label v-for="f in available" :key="f.id"
              ><input
                type="checkbox"
                v-model="active.spec.fields"
                :value="f.id"
                @change="
                  active.spec.privateFields = active.spec.privateFields?.filter((id) => id !== f.id)
                "
              />{{ f.name }}</label
            >
          </div>
          <p>
            拖动下列字段调整顺序。访客只能提交，无法查询已有记录。附件、关联和公式不能对外开放。
          </p>
          <div
            class="line field-sequence"
            v-for="(id, i) in active.spec.fields"
            :key="id"
            draggable="true"
            @dragstart="drag = i"
            @dragend="drag = -1"
            @dragover.prevent
            @drop.prevent="reorder('field', i)"
          >
            <span
              >⠿ {{ i + 1 }} · {{ available.find((f) => f.id === id)?.name || '字段已移除' }}</span
            >
            <button
              :disabled="!i"
              @click="
                drag = i;
                reorder('field', i - 1);
              "
            >
              上移
            </button>
            <button
              :disabled="i === active.spec.fields.length - 1"
              @click="
                drag = i;
                reorder('field', i + 1);
              "
            >
              下移
            </button>
            <button @click="active.spec.fields.splice(i, 1)">移除</button>
          </div>
          <details>
            <summary>工具外观与统计图表</summary>
            <ToolOptions
              v-if="active.spec.tool"
              :profile="active.spec.tool"
              :fields="ownerFields"
            />
            <button
              v-else
              type="button"
              :disabled="!form.length"
              @click="active.spec.tool = defaultProfile(form)"
            >
              自定义工具界面
            </button>
          </details>
          <details>
            <summary>提交后的处理流程</summary>
            <div class="line">
              <select v-model="active.spec.rule.field" aria-label="触发条件">
                <option value="">每次提交</option>
                <option v-for="f in form" :key="f.id" :value="f.id">{{ f.name }}</option>
              </select>
              <template v-if="active.spec.rule.field">
                <select
                  aria-label="比较方式"
                  :value="active.spec.rule.operator || '包含'"
                  @change="
                    active.spec.rule.operator = ($event.target as HTMLSelectElement)
                      .value as (typeof comparisons)[number]
                  "
                >
                  <option v-for="kind in comparisons" :key="kind">{{ kind }}</option>
                </select>
                <input
                  v-if="active.spec.rule.operator !== '非空'"
                  v-model="active.spec.rule.contains"
                  maxlength="100"
                  placeholder="比较值"
                />
              </template>
            </div>
            <p>
              符合条件的提交会进入流程收件箱。按勾选顺序执行，可以拖动步骤重新排列。笔记、任务、助手和外部投递均由主人逐项确认。
            </p>
            <div class="line">
              <label v-for="step in flowSteps" :key="step"
                ><input
                  type="checkbox"
                  v-model="active.spec.rule.steps"
                  :value="step"
                  :disabled="
                    step === 'Webhook' && !outgoing && !active.spec.rule.steps.includes('Webhook')
                  "
                />{{ step }}</label
              >
            </div>
            <p v-if="!outgoing">外部投递需要管理员配置 HTTPS 目标。</p>
            <p v-else>外部投递目标 · {{ targetHost }}</p>
            <ol class="pipeline">
              <li>表单提交</li>
              <li
                v-for="(step, i) in active.spec.rule.steps"
                :key="step"
                draggable="true"
                @dragstart="flowDrag = i"
                @dragend="flowDrag = -1"
                @dragover.prevent
                @drop.prevent="reorder('flow', i)"
              >
                ⠿ {{ step }}
                <button
                  :disabled="!i"
                  :aria-label="'提前步骤 ' + step"
                  @click="
                    flowDrag = i;
                    reorder('flow', i - 1);
                  "
                >
                  ←
                </button>
                <button
                  :disabled="i === active.spec.rule.steps.length - 1"
                  :aria-label="'推后步骤 ' + step"
                  @click="
                    flowDrag = i;
                    reorder('flow', i + 1);
                  "
                >
                  →
                </button>
              </li>
            </ol>
          </details>
        </section>
        <section class="app-preview">
          <div class="ui-panel">
            <h3>表单预览</h3>
            <p class="hint">仅以下字段可通过标准表单提交。</p>
            <p v-if="!form.length">请先选择表单字段</p>
            <div class="preview-field" v-for="f in form" :key="f.id">
              <strong>{{ f.name }}</strong
              ><small>{{ f.kind }}{{ f.required ? ' · 必填' : '' }}</small>
            </div>
          </div>
          <details>
            <summary>预览表单与试运行</summary>
            <p>测试值仅用于本页校验和判断流程，不写入真实记录，不发送请求。</p>
            <div class="grid">
              <label v-for="f in form" :key="f.id"
                >{{ f.name }}{{ f.required ? ' *' : '' }}
                <select v-if="f.kind === '枚举'" v-model="draftFields[f.id]">
                  <option value="">请选择</option>
                  <option v-for="opt in enumValues(f)" :key="opt">{{ opt }}</option>
                </select>
                <input
                  v-else
                  :value="draftFields[f.id] || ''"
                  :type="f.kind === '日期' ? 'date' : f.kind === '网址' ? 'url' : 'text'"
                  maxlength="4096"
                  @input="draftFields[f.id] = ($event.target as HTMLInputElement).value"
                />
              </label>
            </div>
            <button :disabled="!!invalid" @click="trialRun">试运行</button>
            <button v-if="hasTrial" @click="clearTrial">清空试填</button>
            <p role="status">{{ trial }}</p>
          </details>
        </section>
      </div>
      <details>
        <summary>自定义页面 · 本机沙箱预览</summary>
        <p>
          只运行已核对的自包含 HTML、CSS 和
          JavaScript。标准表单不托管自定义脚本。沙箱不会接收已有数据，只可向宿主提出待确认的表单草稿。
        </p>
        <label
          >导入 HTML 文件<input
            type="file"
            accept=".htm,.html"
            @change="run(() => loadHtml($event))"
        /></label>
        <textarea
          v-model="active.spec.html"
          class="source"
          rows="8"
          placeholder="HTML、内联 CSS 和 JavaScript"
          maxlength="65536"
        />
        <p>脚本可以用列名提交提案。收到提案后在框架外核对，主人确认前不会写入。</p>
        <pre>parent.postMessage({type: 'dooknow-form', values: {'姓名': '示例'}}, '*')</pre>
        <div class="line">
          <button @click="demonstrate" :disabled="!!pending || !active.spec.html.trim()">
            运行预览</button
          ><button @click="clearPreview">关闭预览</button>
        </div>
        <iframe
          v-if="preview"
          ref="frame"
          title="轻应用预览"
          sandbox="allow-scripts"
          referrerpolicy="no-referrer"
          :srcdoc="preview"
          style="width: 100%; height: 340px; background: white"
        ></iframe>
      </details>
      <section v-if="pending" ref="review" class="tile">
        <h3>核对页面提交的草稿</h3>
        <p>目标表 · {{ pending.tableName }}</p>
        <p v-for="f in pending.fields" :key="f.id">
          {{ f.name }} · {{ pending.values[f.id] || '（空）' }}
        </p>
        <p v-if="!matchesDraft" role="alert">字段已变化，草稿仍保留。请恢复原字段后再提交。</p>
        <p v-else-if="!maySubmit">草稿尚未入表。请先允许沙箱提交，核对后保存应用与授权。</p>
        <button v-if="maySubmit" @click="run(approveDraft)" class="accent">核对并新增此记录</button
        ><button @click="discardDraft">放弃该草稿</button>
      </section>
      <div class="publish-panel">
        <h3>保存与授权</h3>
        <p>
          确认后生效 ·
          {{
            active.spec.published
              ? '公开表单，可提交到「' + (table?.name || '目标表') + '」'
              : '不公开标准表单'
          }}{{ active.spec.hook ? ' · 接收入站请求' : ''
          }}{{ active.spec.sandboxAppend ? ' · 允许沙箱提交草稿' : '' }}
        </p>
        <div class="line">
          <label><input type="checkbox" v-model="active.spec.published" />公开标准表单</label>
          <label><input type="checkbox" v-model="active.spec.hook" />允许 Webhook 新增记录</label>
          <label
            ><input
              type="checkbox"
              v-model="active.spec.sandboxAppend"
            />允许沙箱提交待确认草稿</label
          >
        </div>
        <p v-if="invalid" role="alert">{{ invalid }}</p>
        <div class="line">
          <button
            class="accent"
            @click="run(save)"
            :disabled="saving || dirty || !!invalid || (!!pending && !matchesDraft)"
          >
            保存应用与授权
          </button>
          <button class="danger" v-if="active.version" :disabled="saving" @click="run(remove)">
            移除应用
          </button>
          <a
            v-if="saved?.spec.published && !saved.changed"
            :href="'/blog/forms/' + active.id"
            target="_blank"
            rel="noopener noreferrer"
            >查看已发布表单</a
          >
        </div>
      </div>
      <details v-if="secret">
        <summary>本次入站 Webhook 密钥（仅显示一次）</summary>
        <p>POST /api/public/hooks/{{ active.id }} · 版本 {{ active.version }}</p>
        <p>
          使用 Bearer 授权。提交 requestId、version、values，values
          以以下字段标识为键。相同请求重试须保持正文一致。
        </p>
        <p v-for="f in form" :key="f.id">
          {{ f.name }} · <code>{{ f.id }}</code>
        </p>
        <code>{{ secret }}</code>
      </details>
    </fieldset>
    <section class="tile" ref="inbox" tabindex="-1">
      <h3>流程收件箱</h3>
      <p role="status" v-if="eventNotice">{{ eventNotice }}</p>
      <p>
        仅处理当前已授权版本的事件。外部投递只包含事件、应用和记录标识。再次点击失败步骤会复用原请求标识。
      </p>
      <button :disabled="busy" @click="run(load, 'read')">刷新步骤</button>
      <section v-for="id in orphanAnalyses" :key="id">
        <p role="alert">原流程已变更或暂未载入，以下内容尚未提交，请复制留存或刷新步骤。</p>
        <pre>{{ analyses[id] }}</pre>
        <button :disabled="busy" @click="discardAnalysis(id)">放弃此分析草稿</button>
      </section>
      <div
        class="line flow-card"
        v-for="item in events"
        :key="item.id"
        :id="'flow-' + item.id"
        tabindex="-1"
        :class="{ highlighted: highlighted === item.id }"
      >
        <strong>{{ item.title }}</strong> · {{ new Date(item.at).toLocaleString() }} ·
        {{ item.done.length }} / {{ item.steps.length }}
        <small>记录 {{ item.row.slice(-8) }}</small>
        <span class="paused" v-if="item.paused"
          >已暂停 · {{ item.paused }}。旧步骤不会继续执行。</span
        >
        <section v-else-if="item.steps[item.done.length] === 'AI 分析'" class="analysis">
          <p>记录 {{ item.row }} · 请核对分析结果后再完成步骤。助手只接收标题与记录标识。</p>
          <button
            :disabled="busy || saving || dirty || dirtyConfig || !!pending"
            @click="processEvent(item)"
          >
            在助手中预览分析问题
          </button>
          <textarea
            v-model="analyses[item.id]"
            aria-label="待核对的分析结果"
            placeholder="粘贴助手答复，或填写自己的分析结果"
            :disabled="busy"
            :maxlength="analysisMaxLength"
            rows="4"
          />
          <button
            :disabled="
              busy || saving || dirty || dirtyConfig || !!pending || !analyses[item.id]?.trim()
            "
            @click="processEvent(item, true)"
          >
            确认分析结果并完成步骤
          </button>
        </section>
        <button
          v-else-if="item.steps.length > item.done.length"
          :disabled="busy || saving || dirty || dirtyConfig || !!pending"
          @click="processEvent(item)"
        >
          处理 {{ item.steps[item.done.length] }}
        </button>
        <span v-else>已处理</span>
        <button
          v-if="item.steps.length > item.done.length"
          type="button"
          :disabled="busy || saving"
          @click="cancelFlow(item)"
        >
          取消剩余步骤
        </button>
        <details v-if="item.analysis">
          <summary>已核对的分析结果</summary>
          <pre>{{ item.analysis }}</pre>
        </details>
        <span v-else-if="item.done.includes('AI 分析')">旧流程未保存分析结果</span>
      </div>
    </section>
  </template>
</template>
<style scoped>
.flow-card {
  padding: 10px;
  border: 1px solid var(--border);
  border-radius: 12px;
  background: var(--panel);
}
.flow-card.highlighted {
  border-color: var(--blue);
  background: var(--blue-soft);
}
.flow-card small,
.flow-card .paused {
  font-size: 13px;
  color: var(--muted);
}
.flow-card .paused {
  width: 100%;
}
.tool-shelf {
  margin-bottom: 23px;
}
.tool-shelf .ui-section-heading {
  margin-bottom: 10px;
}
.tool-shelf h3 {
  margin: 0;
}
.tool-shelf h3 small {
  font-size: 13px;
  color: var(--muted);
  font-weight: 400;
}
.tool-shelf .no-tools {
  margin: 0;
  padding: 20px;
  border: 1px dashed var(--ui-field-line);
  border-radius: 13px;
  text-align: center;
}
.tool-editor-info,
.tool-editor-info button,
.tool-shelf button {
  display: flex;
  align-items: center;
  gap: 7px;
  flex-wrap: wrap;
}
.tool-editor-info {
  margin: 10px 0;
}
.tool-editor-info strong {
  flex: 1;
  min-width: 120px;
}
.tool-shelf .saved-apps {
  display: grid;
  grid-template-columns: repeat(auto-fill, minmax(min(100%, 266px), 1fr));
  gap: 12px;
}
.tool-shelf article {
  border-radius: 14px;
  min-width: 0;
  border: 1px solid var(--border);
  background: var(--panel);
  overflow: hidden;
  padding: 6px;
}
.tool-shelf .tool-open {
  width: 100%;
  text-align: start;
  flex-wrap: nowrap;
  gap: 12px;
  border: 0;
  padding: 13px 10px;
  background: none;
}
.tool-shelf .tool-open:hover {
  background: var(--surface);
}
.tool-open > span:nth-child(2) {
  flex: 1;
  min-width: 0;
}
.tool-open strong,
.tool-open small {
  display: block;
  overflow-wrap: anywhere;
  line-height: 1.55;
}
.tool-open strong {
  font-size: 16px;
}
.tool-open small {
  color: var(--muted);
  font-size: 13px;
}
.tool-open .tool-card-icon {
  width: 42px;
  height: 42px;
  display: grid;
  place-items: center;
  border-radius: 13px;
  background: color-mix(in srgb, var(--tint) 12%, var(--panel));
  color: var(--tint);
  flex: none;
}
.saved-tool-actions {
  display: flex;
  align-items: center;
  justify-content: flex-end;
  gap: 4px;
  flex-wrap: wrap;
}
.saved-tool-actions .tool-setup:first-child {
  margin-left: 0;
  color: var(--blue);
}
.tool-shelf .tool-setup {
  padding-inline: 6px;
  margin-left: auto;
  color: var(--muted);
  font-size: 13px;
  border: 0;
  background: none;
}
.tool-shelf .tool-setup:hover {
  color: var(--blue);
}
.form-library {
  border-top: 1px solid var(--border);
  padding-top: 18px;
}

.saved-apps button {
  overflow-wrap: anywhere;
  white-space: normal;
}
.analysis {
  width: 100%;
  overflow-wrap: anywhere;
}
.analysis textarea,
.studio .source {
  width: 100%;
  display: block;
  box-sizing: border-box;
  font-family: ui-monospace, monospace;
  margin: 10px 0;
}
pre {
  max-height: 250px;
  overflow: auto;
  white-space: pre-wrap;
  overflow-wrap: anywhere;
}
.pipeline {
  display: flex;
  align-items: center;
  gap: 8px;
  flex-wrap: wrap;
  padding: 0;
  list-style: none;
}
.pipeline li {
  border: 1px solid var(--studio-line);
  border-radius: 8px;
  padding: 8px;
}
.pipeline li[draggable] {
  cursor: grab;
}
.pipeline button {
  padding: 4px;
  min-width: 34px;
}
fieldset {
  min-inline-size: 0;
}
.design-body {
  display: grid;
  grid-template-columns: minmax(0, 1.5fr) minmax(290px, 1fr);
  gap: var(--ui-pad);
  align-items: start;
}
.app-fields.grid {
  grid-template-columns: repeat(2, minmax(0, 1fr));
  margin-top: 0;
}
.app-editor .field-sequence {
  border-bottom: 1px solid var(--border);
  padding-bottom: 6px;
  margin: 6px 0;
}
.field-sequence span {
  flex: 1 1 115px;
}
.field-sequence button {
  font-size: 13px;
  padding-inline: 9px;
}
.app-preview .ui-panel {
  background: var(--surface);
}
.preview-field {
  display: flex;
  flex-wrap: wrap;
  gap: 8px;
  justify-content: space-between;
  align-items: center;
  padding-block: 10px;
  border-bottom: 1px solid var(--border);
}
.preview-field:last-child {
  border: 0;
}
.preview-field small {
  color: var(--muted);
}
@media (max-width: 920px) {
  .design-body {
    grid-template-columns: minmax(0, 1fr);
  }
}
@media (max-width: 600px) {
  .app-fields.grid {
    grid-template-columns: minmax(0, 1fr);
  }
  .field-sequence span {
    flex-basis: 100%;
  }
}
</style>
