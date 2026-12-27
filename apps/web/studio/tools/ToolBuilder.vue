<script setup lang="ts">
import { computed, onBeforeUnmount, onMounted, ref, watch, reactive, nextTick } from 'vue';
import { api, ApiError } from '../../api';
import { modelOptions, type AiState } from '../../../../shared/ai-contracts';
import {
  toolPlanSchema,
  writableFieldKinds,
  planIssue,
  type ToolPlan,
  type ToolDelta,
  extendTool,
} from '../../../../shared/personal-tools';
import ToolBoard from './ToolBoard.vue';
import ToolOptions from './ToolOptions.vue';
import Icon from '../../components/Icon.vue';
import { presets, sampleTool } from './presets';
import type { MiniTable } from '../../../../shared/studio';
import type { LightConfig } from '../../../../shared/light-apps';
import { useToolSource, changeList, type ToolSource } from './useToolSource';
const props = defineProps<{
  scope: string;
  version: number;
  disabled: boolean;
  tables: { label: string; table: MiniTable; count?: number }[];
  tools: (LightConfig & { changed: boolean })[];
}>();
const emit = defineEmits<{
  open: [id: string];
  settings: [];
  refresh: [];
  design: [value: boolean];
  history: [id: string];
}>();
const request = ref(''),
  model = ref(''),
  loading = ref(true),
  generating = ref(false),
  creating = ref(false);
const models = ref<ReturnType<typeof modelOptions>>([]);
const selected = computed(() => models.value.find((m) => m.value === model.value));
const modelError = ref(''),
  error = ref(''),
  conflict = ref(false),
  plan = ref<ToolPlan>(),
  installId = ref('');
const {
  sourceId,
  table,
  adjusting,
  choices,
  picked,
  selectedIds,
  sourceIssue,
  configure,
  selectSource,
} = useToolSource(props);
const source = ref<ToolSource>();
const destination = computed(() =>
  source.value
    ? (props.tables.find((t) => t.table.id === source.value?.binding.table)?.label ??
      source.value.label)
    : plan.value?.title,
);
const updates = computed(() =>
  source.value && plan.value ? changeList(source.value, plan.value) : [],
);
const builderRoot = ref<HTMLElement>();
const sourceBrief = ref<HTMLTextAreaElement>();
const designTab = ref<'字段' | '外观' | '统计'>('外观');
const openedField = ref(0);
const tabs = ['外观', '字段', '统计'] as const;
const preserved = ref(false),
  restored = ref(false);
const resumeKey = 'dooknow.tool-request:' + props.scope;
function modelSettings() {
  if (!plan.value && request.value.trim()) {
    try {
      sessionStorage.setItem(
        resumeKey,
        JSON.stringify({
          text: request.value,
          source: sourceId.value,
          fields: selectedIds.value,
          at: Date.now(),
        }),
      );
      preserved.value = true;
    } catch {
      error.value = '浏览器未允许保存输入。请先复制需求，再从设置中配置模型。';
      return;
    }
  }
  emit('settings');
}
watch(
  request,
  () => {
    if (preserved.value) {
      preserved.value = false;
      try {
        sessionStorage.removeItem(resumeKey);
      } catch {}
    }
  },
  { flush: 'sync' },
);
function recover() {
  try {
    const draft = JSON.parse(sessionStorage.getItem(resumeKey) || 'null');
    sessionStorage.removeItem(resumeKey);
    if (!draft || Date.now() - draft.at > 4 * 3600000 || typeof draft.text !== 'string') return;
    request.value = draft.text.slice(0, 2800);
    if (typeof draft.source === 'string') selectSource(draft.source);
    if (Array.isArray(draft.fields))
      selectedIds.value = draft.fields.filter((f: unknown) => typeof f === 'string');
    restored.value = true;
  } catch {
    /* Optional per-tab draft. */
  }
}
const optionsOpen = ref(false),
  editingRequest = ref(false);
let controller: AbortController | undefined;
const preview = computed(() =>
  plan.value && !issue.value ? reactive(sampleTool(plan.value)) : undefined,
);
const issue = computed(() => {
  if (!plan.value) return '';
  const result = toolPlanSchema.safeParse(plan.value);
  if (!result.success) return '请填写工具名称、字段、指标和图表名称，并核对选项。';
  if (!result.data.charts.length) return '请至少添加一张统计图。';
  return planIssue(result.data);
});
async function connections() {
  loading.value = true;
  try {
    const state = await api<AiState>('/api/ai/settings');
    const allowed = modelOptions(state.connections).filter((m) => m.enabled);
    models.value = allowed;
    model.value =
      (
        allowed.find((m) => m.value === state.preferences.roles.chat) ??
        allowed.find((m) => m.local) ??
        allowed[0]
      )?.value || '';
    modelError.value = '';
  } catch (e) {
    modelError.value = '读取模型失败，' + (e as Error).message;
  } finally {
    loading.value = false;
  }
}
onMounted(() => {
  recover();
  void connections();
});
onBeforeUnmount(() => controller?.abort());
function replace(next?: ToolPlan, from?: ToolSource) {
  source.value = from;
  designTab.value = '外观';
  openedField.value = from?.binding.fields.length ?? 0;
  restored.value = false;
  plan.value = next;
  optionsOpen.value = false;
  editingRequest.value = false;
  error.value = '';
  conflict.value = false;
  installId.value = next ? from?.id || crypto.randomUUID() : '';
  emit('design', !!next);
}
function cancel() {
  if (plan.value && !confirm('放弃当前工具方案与示例修改？')) return;
  replace();
}
function startPreset(item: (typeof presets)[number]) {
  if (request.value.trim() && !confirm('用这个模板替换当前需求？')) return;
  selectSource('');
  request.value = item.prompt;
  replace(item.make());
}
async function generate() {
  if (
    props.disabled ||
    generating.value ||
    creating.value ||
    !selected.value ||
    !!sourceIssue.value ||
    !request.value.trim()
  )
    return;
  if (plan.value && !confirm('重新生成成功后将替换当前方案和预览数据，继续吗？')) return;
  const signal = (controller = new AbortController()).signal;
  generating.value = true;
  error.value = '';
  try {
    const from = configure();
    const result = await api<ToolPlan | ToolDelta>(
      '/api/ai/light-app',
      'POST',
      {
        request: request.value.trim(),
        model: model.value,
        local: selected.value.local,
        ...(from ? { context: from.context } : {}),
      },
      { signal, timeoutMs: 135000 },
    );
    if (!signal.aborted)
      replace(
        from ? extendTool(from.base, result, !!from.binding.app) : (result as ToolPlan),
        from,
      );
  } catch (e) {
    error.value = signal.aborted ? '生成已取消，需求已保留。' : (e as Error).message;
  } finally {
    generating.value = false;
  }
}
async function install() {
  if (!plan.value || issue.value || props.disabled || creating.value || generating.value) return;
  if (source.value) {
    const base = source.value;
    if (base.binding.app && !updates.value.length) {
      error.value = '没有检测到变化，请调整设计后再保存。';
      return;
    }
    if (
      !confirm(
        '目标 · ' +
          base.label +
          '（' +
          base.total +
          ' 条已有记录）\n' +
          updates.value.join('\n') +
          '\n不改写历史记录、已有流程、公开表单和 Webhook 授权。确认应用？',
      )
    )
      return;
  }
  creating.value = true;
  error.value = '';
  conflict.value = false;
  try {
    const result = await api<{ id: string }>('/api/studio/tools', 'POST', {
      scope: props.scope,
      studioVersion: props.version,
      id: installId.value,
      plan: plan.value,
      source: source.value?.binding,
    });
    request.value = '';
    selectSource('');
    replace();
    creating.value = false;
    emit('open', result.id);
  } catch (e) {
    conflict.value = e instanceof ApiError && e.status === 409;
    error.value = (e as Error).message;
  } finally {
    creating.value = false;
  }
}
function rename(i: number, name: string) {
  const p = plan.value!;
  const old = p.fields[i].name;
  p.fields[i].name = name;
  if (!old || p.fields.some((f, j) => i !== j && f.name === old)) return;
  if (p.primary === old) p.primary = name;
  for (const m of [...p.metrics, ...p.charts]) {
    if (m.value === old) m.value = name;
    if (m.where?.field === old) m.where.field = name;
  }
  for (const c of p.charts) if (c.group === old) c.group = name;
}
function addField() {
  if (!plan.value) return;
  const list = plan.value.fields;
  let name = '新字段',
    i = 1;
  while (list.some((f) => f.name === name)) name = '新字段' + i++;
  openedField.value = list.length;
  list.push({ name, kind: '文本', options: '', initial: '', required: false });
}
watch(
  () => props.version,
  () => (conflict.value = false),
);
async function adjust(id: string) {
  if (request.value.trim() && !confirm('切换到指定工具并清空当前需求？')) return;
  request.value = '';
  selectSource('app:' + id);
  await nextTick();
  builderRoot.value?.scrollIntoView({ block: 'start' });
  sourceBrief.value?.focus({ preventScroll: true });
}
defineExpose({
  adjust,
  discard: () => {
    request.value = '';
    selectSource('');
    replace();
  },
  hasUnsavedChanges: () =>
    !!(
      generating.value ||
      creating.value ||
      plan.value ||
      (!preserved.value && request.value.trim())
    ),
  pending: () => generating.value || creating.value,
});
</script>
<template>
  <div class="tool-builder" ref="builderRoot">
    <div class="brief-summary" v-if="plan">
      <Icon name="sparkles" :size="17" /><span :title="request">{{ request }}</span>
      <button
        type="button"
        :aria-expanded="editingRequest"
        @click="editingRequest = !editingRequest"
      >
        {{ editingRequest ? '收起需求' : '修改需求' }}
      </button>
    </div>
    <section class="tool-brief" v-if="!plan || editingRequest">
      <header>
        <span><Icon name="sparkles" :size="21" /></span>
        <div>
          <h2>
            {{ adjusting ? '继续调整工具' : sourceId ? '基于数据表生成工具' : '一句话创建工具' }}
          </h2>
          <p>描述想记录的内容和想看的统计，生成后可先试用。</p>
        </div>
      </header>
      <p v-if="restored" role="status">已恢复这次需求。请核对模型后再点生成。</p>
      <div class="source-select">
        <label
          >设计目标
          <select
            aria-label="设计目标"
            :disabled="generating || creating || !!plan"
            :value="sourceId"
            @change="selectSource(($event.target as HTMLSelectElement).value)"
          >
            <option value="">创建新工具和数据表</option>
            <optgroup v-if="tables.length" label="基于已有表生成">
              <option v-for="entry in tables" :key="entry.table.id" :value="entry.table.id">
                {{ entry.label }}
              </option>
            </optgroup>
            <optgroup v-if="tools.length" label="调整已有工具">
              <option
                v-for="item in tools"
                :key="item.id"
                :value="'app:' + item.id"
                :disabled="item.changed"
              >
                {{ item.spec.title }}{{ item.changed ? ' · 请先核对授权' : '' }}
              </option>
            </optgroup>
          </select></label
        >
        <fieldset
          v-if="sourceId"
          class="column-review"
          :disabled="generating || creating || !!plan"
        >
          <legend>可发送的字段定义 · {{ picked.length }} / {{ choices.length }}</legend>
          <button v-if="adjusting" type="button" @click="emit('history',sourceId.slice(4))">查看设计历史</button>
          <p>
            只向模型提供以下勾选的字段名称和类型，不发送默认值、枚举选项或记录。{{
              adjusting ? '未勾选字段继续保留。' : '新工具仅使用勾选字段和新加的列。'
            }}
          </p>
          <div class="column-checks">
            <label v-for="f in choices" :key="f.id"
              ><input type="checkbox" v-model="selectedIds" :value="f.id" />{{ f.name }} ·
              {{ f.kind }}</label
            >
          </div>
          <button
            type="button"
            @click="selectedIds = picked.length === choices.length ? [] : choices.map((f) => f.id)"
          >
            {{ picked.length === choices.length ? '全部取消' : '勾选全部' }}
          </button>
          <p v-if="!choices.length && table">
            仅支持普通文本、数字、日期、网址、评分、枚举或进度字段。
          </p>
          <p v-if="sourceIssue">{{ sourceIssue }}</p>
        </fieldset>
      </div>
      <div class="tool-composer">
        <textarea
          ref="sourceBrief"
          v-model="request"
          aria-label="工具需求"
          maxlength="2800"
          rows="2"
          :placeholder="
            sourceId
              ? '例如，增加按月汇总费用的折线图和一列备注。'
              : '例如，做一个车辆养护工具，记录日期、里程和费用，按月看趋势、按项目看支出占比。'
          "
          :disabled="generating || creating"
          @keydown.ctrl.enter.prevent="generate"
          @keydown.meta.enter.prevent="generate"
        />
        <div class="composer-toolbar">
          <select
            v-if="models.length"
            aria-label="生成模型"
            v-model="model"
            :disabled="generating || creating"
          >
            <option v-for="m in models" :key="m.value" :value="m.value">
              {{ m.local ? '本机' : '远程' }} · {{ m.label }}
            </option>
          </select>
          <span v-else-if="loading">正在读取模型…</span>
          <button v-else type="button" class="link-btn" @click="modelSettings">
            <Icon name="settings" :size="16" />配置 AI 模型
          </button>
          <button type="button" v-if="generating" @click="controller?.abort()">取消生成</button>
          <button
            v-else
            type="button"
            class="accent"
            :disabled="disabled || creating || !request.trim() || !selected || !!sourceIssue"
            @click="generate"
          >
            <Icon name="sparkles" :size="16" />{{ plan ? '重新生成' : 'AI 生成工具' }}
          </button>
        </div>
      </div>
      <p v-if="generating" role="status">正在生成字段、界面和统计图…</p>
      <p v-else-if="modelError" role="alert">
        {{ modelError }} <button type="button" @click="connections">重试</button>
      </p>
      <p v-else-if="selected">
        仅向{{ selected.local ? '本机' : '远程' }}模型发送需求、设计规范{{
          sourceId ? '及勾选的字段名和类型' : ''
        }}。笔记与表格记录不参与生成。
      </p>
      <p v-else-if="!loading">还没有可用模型。可以先用下方模板，或在 AI 设置中启用模型。</p>
    </section>
    <p v-if="error" role="alert">
      {{ error }}
      <button type="button" v-if="conflict" @click="emit('refresh')">刷新工作台，保留方案</button>
    </p>
    <template v-if="!plan">
      <div class="quick-presets" v-if="!sourceId">
        <button
          type="button"
          v-for="item in presets"
          :key="item.name"
          :disabled="disabled || generating"
          @click="startPreset(item)"
        >
          <Icon :name="item.icon" :size="18" /><span>{{ item.name }}</span
          ><Icon name="forward" :size="14" />
        </button>
      </div>
    </template>
    <template v-else>
      <div class="trial-header">
        <div class="trial-scope">
          <h3>{{ optionsOpen ? '调整工具设计' : '试用工具' }}</h3>
          <p>
            {{ source ? '目标表' : '将新建空表' }} · <strong>{{ destination }}</strong>
            <span v-if="source"> · 保留 {{ source.total }} 条原记录</span>
          </p>
          <details class="trial-check">
            <summary>
              核对 {{ plan.fields.length }} 个字段 · {{ plan.metrics.length }} 个指标 ·
              {{ plan.charts.length }} 张图
            </summary>
            <dl>
              <dt>字段</dt>
              <dd>{{ plan.fields.map((f) => f.name + '（' + f.kind + '）').join('、') }}</dd>
              <dt>指标</dt>
              <dd>{{ plan.metrics.map((m) => m.title).join('、') || '无自定义指标' }}</dd>
              <dt>图表</dt>
              <dd>{{ plan.charts.map((c) => c.title).join('、') || '尚未设置' }}</dd>
            </dl>
          </details>
          <p>示例数据仅供试用，创建或更新时不会写入目标表。</p>
        </div>
        <div class="trial-actions">
          <button type="button" :disabled="creating || generating" @click="cancel">放弃方案</button>
          <button type="button" :aria-expanded="optionsOpen" @click="optionsOpen = !optionsOpen">
            {{ optionsOpen ? '收起调整' : '调整设计' }}
          </button>
          <button
            v-if="!optionsOpen"
            type="button"
            class="accent"
            :disabled="disabled || creating || generating || !!issue || conflict"
            @click="install"
          >
            {{ creating ? '正在保存…' : source?.binding.app ? '确认更新工具' : '创建并打开' }}
          </button>
        </div>
      </div>
      <section v-if="source" class="change-summary">
        <strong>改动范围 · {{ source.label }}</strong>
        <p v-for="change in updates" :key="change">{{ change }}</p>
        <p>保持已有字段、公开授权和流程。新增字段仅在个人工具中使用。</p>
      </section>
      <p role="alert" v-if="issue">{{ issue }}</p>
      <div class="design-layout" :class="{ adjusting: optionsOpen }">
        <fieldset class="tool-customize" v-if="optionsOpen" :disabled="generating || creating">
          <div class="design-switch">
            <nav aria-label="调整工具设计">
              <button
                type="button"
                v-for="key in tabs"
                :key="key"
                :aria-pressed="designTab === key"
                @click="designTab = key"
              >
                {{ key }}
              </button>
              <button type="button" @click="optionsOpen = false">预览</button>
            </nav>
            <button
              type="button"
              class="done-design"
              @click="optionsOpen = false"
              :disabled="!!issue"
            >
              完成调整
            </button>
            <span class="design-hint">完成后预览并确认</span>
          </div>
          <label v-if="designTab === '外观'"
            >工具名称<input
              :disabled="!!source?.binding.app"
              v-model="plan.title"
              aria-label="工具名称"
              maxlength="100"
          /></label>
          <template v-if="designTab === '字段'">
            <h3>数据字段</h3>
            <p>调整方案会重置示例记录。确认创建前，可在下方检查统计字段。</p>
            <section class="field-accordion" v-for="(field, i) in plan.fields" :key="i">
              <button
                type="button"
                class="field-header"
                :disabled="i < (source?.binding.fields.length ?? 0)"
                :aria-expanded="openedField === i"
                @click="openedField = openedField === i ? -1 : i"
              >
                <span>{{ i + 1 }} · {{ field.name }}</span>
                <small
                  >{{ field.kind }} {{ field.required ? ' · 必填' : ''
                  }}{{
                    i < (source?.binding.fields.length ?? 0)
                      ? ' · 已有字段'
                      : openedField === i
                        ? ' · 收起'
                        : ' · 编辑'
                  }}</small
                >
              </button>
              <div
                v-if="openedField === i && i >= (source?.binding.fields.length ?? 0)"
                class="tool-field"
              >
                <label
                  >字段名<input
                    maxlength="120"
                    :value="field.name"
                    @change="rename(i, ($event.target as HTMLInputElement).value)"
                /></label>
                <label
                  >类型<select
                    v-model="field.kind"
                    @change="
                      field.options = '';
                      field.initial = '';
                    "
                  >
                    <option v-for="kind in writableFieldKinds" :key="kind">{{ kind }}</option>
                  </select></label
                >
                <label v-if="field.kind === '枚举'"
                  >选项<input v-model="field.options" placeholder="用逗号分隔" maxlength="512"
                /></label>
                <label v-if="!source"
                  >默认值<input v-model="field.initial" maxlength="512"
                /></label>
                <label v-if="!source" class="required-choice"
                  ><input type="checkbox" v-model="field.required" />必填</label
                >
                <button
                  type="button"
                  :disabled="plan.fields.length < 2"
                  :aria-label="'删除字段' + field.name"
                  @click="plan.fields.splice(i, 1)"
                >
                  移除
                </button>
              </div>
            </section>
            <button type="button" :disabled="plan.fields.length >= 24" @click="addField">
              添加字段
            </button>
          </template>
          <ToolOptions v-else :profile="plan" :fields="plan.fields" :panel="designTab" />
          <p v-if="issue" role="alert">{{ issue }}</p>
        </fieldset>
        <ToolBoard
          v-if="preview"
          :key="installId + JSON.stringify(plan.fields)"
          :data="preview"
          preview
        />
      </div>
      <p class="install-info" v-if="!source">
        <Icon name="lock" :size="15" />工具和新建的 Mini
        数据表仅自己可用，公开表单与外部连接默认关闭。
      </p>
    </template>
  </div>
</template>
<style scoped>
.source-select {
  margin: 14px 0;
}
.source-select > label {
  display: flex;
  align-items: center;
  gap: 10px;
  flex-wrap: wrap;
  color: var(--muted);
  font-size: 14px;
}
.source-select select {
  color: var(--text);
  max-width: min(100%, 460px);
  flex: 1;
  min-width: 135px;
  background: var(--panel);
}
.column-review,
.change-summary {
  min-width: 0;
  border-radius: 12px;
  background: var(--panel);
  border: 1px solid var(--border);
  margin: 12px 0 0;
  padding: 12px;
}
.change-summary {
  margin-bottom: 16px;
}
.column-checks {
  display: flex;
  gap: 6px 16px;
  flex-wrap: wrap;
  margin-block: 10px;
}
.column-checks label {
  display: flex;
  align-items: center;
  gap: 6px;
  font-size: 14px;
  min-height: 36px;
}
.design-layout {
  display: grid;
  grid-template-columns: minmax(0, 1fr);
  gap: 12px;
}
.design-switch {
  display: flex;
  justify-content: space-between;
  flex-wrap: wrap;
  align-items: center;
  gap: 6px;
  position: sticky;
  top: 0;
  padding-block: 6px;
  background: var(--surface);
  z-index: 1;
}
.design-switch nav {
  display: grid;
  grid-template-columns: repeat(4, minmax(0, 1fr));
  gap: 4px;
  flex: 1;
  min-width: min(208px, 100%);
}
.tool-builder .design-switch nav {
  flex-basis: 100%;
}
.tool-builder .design-switch button {
  font-size: 14px;
  padding-inline: 4px;
  min-height: 40px;
}
.tool-builder .done-design {
  color: var(--blue);
  border-color: var(--blue);
  padding-inline: 8px;
}
.tool-builder .field-accordion .field-header {
  display: flex;
  justify-content: space-between;
  gap: 6px;
  min-height: 44px;
  width: 100%;
  text-align: start;
  background: var(--panel);
  color: var(--text);
  margin-bottom: 7px;
}
.field-header[aria-expanded='true'] small {
  color: var(--blue);
}
@container builder (min-width:940px) {
  .design-layout.adjusting {
    grid-template-columns: minmax(350px, 0.9fr) minmax(0, 1.3fr);
    align-items: start;
  }
  .design-layout.adjusting .tool-customize {
    position: sticky;
    top: 0;
    max-height: calc(100dvh - 125px);
    overflow: auto;
    margin-top: 0;
  }
  .design-layout.adjusting :deep(.tool-board) {
    position: sticky;
    top: 0;
    max-height: calc(100dvh - 125px);
    overflow: auto;
  }
}
@container builder (max-width:450px) {
  .source-select > label select {
    flex-basis: 100%;
    font-size: 16px;
  }
  .tool-customize .design-switch {
    position: sticky;
    top: 0;
  }
  .tool-builder .design-switch .done-design,
  .tool-builder .design-switch .accent {
    flex: auto;
  }
  .design-layout.adjusting :deep(.tool-board) {
    display: none;
  }
}
.brief-summary {
  display: flex;
  gap: 8px;
  align-items: center;
  padding: 7px 12px;
  border-radius: 12px;
  background: var(--blue-soft);
  color: var(--blue);
  font-size: 14px;
  margin-bottom: 10px;
}
.brief-summary span {
  min-width: 0;
  flex: 1;
  color: var(--text);
  overflow: hidden;
  text-overflow: ellipsis;
  white-space: nowrap;
}
.brief-summary button {
  flex: none;
  background: var(--panel);
  border: none;
  color: var(--blue);
  font-size: 13px;
}

.tool-builder {
  margin-bottom: 22px;
  container: builder / inline-size;
}
.tool-brief {
  border: 1px solid color-mix(in srgb, var(--blue) 17%, var(--border));
  background: linear-gradient(117deg, var(--blue-soft), var(--panel));
  border-radius: 18px;
  padding: clamp(16px, 2.4vw, 27px);
}
.tool-brief header,
.trial-header,
.trial-actions,
.composer-toolbar,
.install-info,
.tool-builder button {
  display: flex;
  align-items: center;
  gap: 8px;
  flex-wrap: wrap;
}
.tool-brief header {
  flex-wrap: nowrap;
  gap: 12px;
  margin-bottom: 16px;
}
.tool-brief header > span {
  width: 44px;
  height: 44px;
  display: grid;
  place-items: center;
  border-radius: 13px;
  background: var(--panel);
  color: var(--blue);
  flex: none;
}
.tool-brief h2 {
  font-size: clamp(19px, 2vw, 23px);
  margin: 0;
  line-height: 1.4;
}
.tool-brief p,
.trial-header p,
.tool-builder .install-info {
  color: var(--muted);
  font-size: 13px;
  line-height: 1.6;
  margin: 6px 0 0;
}
.tool-brief header p {
  margin: 2px 0 0;
}
.tool-composer {
  background: var(--panel);
  border-radius: 13px;
  border: 1px solid var(--ui-field-line);
  box-shadow: 0 3px 12px #1c398c08;
  padding: 10px 12px;
}
.tool-composer:focus-within {
  border-color: var(--blue);
}
.tool-brief .tool-composer textarea {
  display: block;
  resize: vertical;
  width: 100%;
  min-height: 68px;
  max-height: 230px;
  border: 0;
  background: transparent;
  padding: 3px;
  outline: none;
  font: inherit;
  font-size: 16px;
  line-height: 1.6;
}
.composer-toolbar {
  justify-content: space-between;
  color: var(--muted);
  font-size: 13px;
  gap: 6px;
}
.tool-brief .composer-toolbar select {
  border: none;
  background: var(--surface);
  color: var(--text);
  max-width: min(100%, 360px);
  min-width: 0;
  text-overflow: ellipsis;
}
.tool-brief .composer-toolbar .link-btn {
  color: var(--blue);
  background: none;
  border: none;
  padding-inline: 3px;
}
.tool-builder button {
  font-size: 14px;
  justify-content: center;
  cursor: pointer;
}
.tool-builder button.accent {
  background: var(--blue);
  color: var(--on-accent);
  min-height: 42px;
  padding: 8px 16px;
}
.tool-builder button.accent:disabled {
  opacity: 0.56;
}
.quick-presets {
  display: grid;
  grid-template-columns: repeat(4, 1fr);
  gap: 10px;
  margin-top: 13px;
}
.quick-presets button {
  display: flex;
  flex-wrap: nowrap;
  min-height: 56px;
  justify-content: start;
  background: var(--panel);
  padding: 10px 14px;
  font-weight: 550;
}
.quick-presets svg {
  color: var(--blue);
  flex: none;
}
.quick-presets svg:last-child {
  margin-left: auto;
  color: var(--muted);
}
.trial-header {
  justify-content: space-between;
  margin-block: 12px;
  padding: var(--ui-pad);
  border-radius: var(--ui-panel-radius);
  border: 1px solid var(--border);
  background: var(--panel);
}
.trial-header h3 {
  margin: 0;
}
.trial-scope {
  min-width: 0;
  flex: 1 1 285px;
  overflow-wrap: anywhere;
}
.tool-builder .trial-check {
  margin: 5px 0 0;
  border: 0;
  padding: 0;
  background: transparent;
}
.trial-check summary,
.design-hint {
  color: var(--blue);
  font-size: 13px;
  min-height: 28px;
  line-height: 28px;
}
.trial-check dl {
  font-size: 14px;
  display: grid;
  grid-template-columns: auto minmax(0, 1fr);
  gap: 6px 12px;
  margin: 6px 0;
}
.trial-check dd {
  margin: 0;
}
.trial-check dt,
.design-hint {
  color: var(--muted);
}
.tool-customize {
  border: 1px solid var(--border);
  background: var(--surface);
  border-radius: 14px;
  margin: 12px 0;
  padding: 14px;
  min-width: 0;
}
.tool-customize h3 {
  font-size: 16px;
  margin-top: 18px;
}
.tool-customize label {
  display: grid;
  gap: 3px;
  color: var(--muted);
  font-size: 13px;
  min-width: 0;
}
.tool-customize label :is(input:not([type='checkbox']), select) {
  width: 100%;
  background: var(--panel);
  color: var(--text);
  font-size: 14px;
}
.tool-field {
  display: grid;
  align-items: end;
  grid-template-columns: repeat(auto-fit, minmax(115px, 1fr));
  margin-bottom: 12px;
  gap: 10px;
}
.tool-field .required-choice {
  display: flex;
  align-items: center;
  min-height: 38px;
}
.tool-builder .install-info {
  margin-block: 15px;
  flex-wrap: nowrap;
}
@container builder (max-width:710px) {
  .quick-presets {
    grid-template-columns: 1fr 1fr;
    gap: 8px;
  }
  .quick-presets button {
    font-size: 14px;
    min-height: 47px;
    padding: 8px;
    gap: 6px;
  }
  .quick-presets svg:last-child {
    display: none;
  }
  .trial-actions {
    width: 100%;
  }
  .trial-actions button {
    flex: auto;
    justify-content: center;
    min-height: 44px;
  }
  .tool-field {
    grid-template-columns: repeat(2, minmax(0, 1fr));
    border-bottom: 1px solid var(--border);
    padding-bottom: 10px;
  }
  .tool-customize label :is(input:not([type='checkbox']), select) {
    font-size: 16px;
  }
}
@container builder (max-width:450px) {
  .composer-toolbar > * {
    width: 100%;
  }
  .tool-brief {
    padding: 13px;
  }
  .tool-brief header {
    align-items: start;
  }
  .tool-brief header > span {
    width: 34px;
    height: 34px;
  }
  .tool-brief .tool-composer textarea {
    min-height: 107px;
  }
  .trial-actions {
    display: grid;
    grid-template-columns: repeat(2, minmax(0, 1fr));
  }
  .trial-actions .accent {
    grid-column: 1 / -1;
  }
}
</style>
