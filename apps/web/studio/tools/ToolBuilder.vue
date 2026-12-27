<script setup lang="ts">
import { computed, onBeforeUnmount, onMounted, ref, watch, reactive } from 'vue';
import { api, ApiError } from '../../api';
import { modelOptions, type AiState } from '../../../../shared/ai-contracts';
import {
  toolPlanSchema,
  writableFieldKinds,
  planIssue,
  type ToolPlan,
} from '../../../../shared/personal-tools';
import ToolBoard from './ToolBoard.vue';
import ToolOptions from './ToolOptions.vue';
import Icon from '../../components/Icon.vue';
import { presets, sampleTool } from './presets';
const props = defineProps<{ scope: string; version: number; disabled: boolean }>();
const emit = defineEmits<{
  open: [id: string];
  settings: [];
  refresh: [];
  design: [value: boolean];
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
onMounted(connections);
onBeforeUnmount(() => controller?.abort());
function replace(next?: ToolPlan) {
  plan.value = next;
  optionsOpen.value = false;
  editingRequest.value = false;
  error.value = '';
  conflict.value = false;
  installId.value = next ? crypto.randomUUID() : '';
  emit('design', !!next);
}
function cancel() {
  if (plan.value && !confirm('放弃当前工具方案与示例修改？')) return;
  replace();
}
function startPreset(item: (typeof presets)[number]) {
  if (request.value.trim() && !confirm('用这个模板替换当前需求？')) return;
  request.value = item.prompt;
  replace(item.make());
}
async function generate() {
  if (
    props.disabled ||
    generating.value ||
    creating.value ||
    !selected.value ||
    !request.value.trim()
  )
    return;
  if (plan.value && !confirm('重新生成成功后将替换当前方案和预览数据，继续吗？')) return;
  const signal = (controller = new AbortController()).signal;
  generating.value = true;
  error.value = '';
  try {
    const result = await api<ToolPlan>(
      '/api/ai/light-app',
      'POST',
      {
        request: request.value.trim(),
        model: model.value,
        local: selected.value.local,
      },
      { signal, timeoutMs: 135000 },
    );
    if (!signal.aborted) replace(result);
  } catch (e) {
    error.value = signal.aborted ? '生成已取消，需求已保留。' : (e as Error).message;
  } finally {
    generating.value = false;
  }
}
async function install() {
  if (!plan.value || issue.value || props.disabled || creating.value || generating.value) return;
  creating.value = true;
  error.value = '';
  conflict.value = false;
  try {
    const result = await api<{ id: string }>('/api/studio/tools', 'POST', {
      scope: props.scope,
      studioVersion: props.version,
      id: installId.value,
      plan: plan.value,
    });
    request.value = '';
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
  list.push({ name, kind: '文本', options: '', initial: '', required: false });
}
watch(
  () => props.version,
  () => (conflict.value = false),
);
defineExpose({
  discard: () => {
    request.value = '';
    replace();
  },
  hasUnsavedChanges: () =>
    !!(generating.value || creating.value || plan.value || request.value.trim()),
  pending: () => generating.value || creating.value,
});
</script>
<template>
  <div class="tool-builder">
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
          <h2>一句话创建工具</h2>
          <p>描述想记录的内容和想看的统计，生成后可先试用。</p>
        </div>
      </header>
      <div class="tool-composer">
        <textarea
          v-model="request"
          aria-label="工具需求"
          maxlength="2800"
          rows="2"
          placeholder="例如，做一个车辆养护工具，记录日期、里程和费用，按月看趋势、按项目看支出占比。"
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
          <button v-else type="button" class="link-btn" @click="emit('settings')">
            <Icon name="settings" :size="16" />配置 AI 模型
          </button>
          <button type="button" v-if="generating" @click="controller?.abort()">取消生成</button>
          <button
            v-else
            type="button"
            class="accent"
            :disabled="disabled || creating || !request.trim() || !selected"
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
        仅向{{
          selected.local ? '本机' : '远程'
        }}模型发送这段需求和设计规范，笔记与表格记录不参与生成。
      </p>
      <p v-else-if="!loading">还没有可用模型。可以先用下方模板，或在 AI 设置中启用模型。</p>
    </section>
    <p v-if="error" role="alert">
      {{ error }}
      <button type="button" v-if="conflict" @click="emit('refresh')">刷新工作台，保留方案</button>
    </p>
    <template v-if="!plan">
      <div class="quick-presets">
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
        <div>
          <h3>试用工具</h3>
          <p>以下是示例数据，试用操作不会写入知识库。创建后从空表开始。</p>
        </div>
        <div class="trial-actions">
          <button type="button" :disabled="creating || generating" @click="cancel">放弃方案</button>
          <button type="button" :aria-expanded="optionsOpen" @click="optionsOpen = !optionsOpen">
            {{ optionsOpen ? '收起调整' : '调整设计' }}
          </button>
          <button
            type="button"
            class="accent"
            :disabled="disabled || creating || generating || !!issue || conflict"
            @click="install"
          >
            {{ creating ? '正在创建…' : '创建并打开' }}
          </button>
        </div>
      </div>
      <p role="alert" v-if="issue">{{ issue }}</p>
      <fieldset class="tool-customize" v-if="optionsOpen" :disabled="generating || creating">
        <label>工具名称<input v-model="plan.title" aria-label="工具名称" maxlength="100" /></label>
        <h3>数据字段</h3>
        <p>调整方案会重置示例记录。确认创建前，可在下方检查统计字段。</p>
        <section class="tool-field" v-for="(field, i) in plan.fields" :key="i">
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
          <label>默认值<input v-model="field.initial" maxlength="512" /></label>
          <label class="required-choice"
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
        </section>
        <button type="button" :disabled="plan.fields.length >= 24" @click="addField">
          添加字段
        </button>
        <h3>外观和统计</h3>
        <ToolOptions :profile="plan" :fields="plan.fields" />
        <p v-if="issue" role="alert">{{ issue }}</p>
        <button type="button" @click="optionsOpen = false" :disabled="!!issue">完成调整</button>
      </fieldset>
      <ToolBoard
        v-if="preview"
        :key="installId + JSON.stringify(plan.fields)"
        :data="preview"
        preview
      />
      <p class="install-info">
        <Icon name="lock" :size="15" />工具和新建的 Mini
        数据表仅自己可用，公开表单与外部连接默认关闭。
      </p>
    </template>
  </div>
</template>
<style scoped>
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
  margin-block: 20px 14px;
}
.trial-header h3 {
  margin: 0;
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
  .trial-actions .accent {
    width: 100%;
  }
}
</style>
