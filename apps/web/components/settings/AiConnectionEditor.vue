<script setup lang="ts">
import { computed, ref, watch, onBeforeUnmount, onMounted, nextTick, shallowRef } from 'vue';
import { Alert as AAlert, Button as AButton } from 'ant-design-vue';
import { api } from '../../api';
import { referencePrice } from '../../../../shared/ai-prices';
import Icon from '../Icon.vue';
import AiModelCatalog from './AiModelCatalog.vue';
import {
  aiVendors,
  maxAiModels,
  defaultUsdCny,
  quotePrices,
  aiRoles,
  type AiVendor,
  type AiState,
  type AiConnection,
  type AiModel,
  type CatalogItem,
  type ModelCatalog,
} from '../../../../shared/ai-contracts';

const props = defineProps<{
  state: AiState;
  initial?: AiConnection;
  provider: AiVendor;
  refresh: boolean;
}>();
const emit = defineEmits<{ cancel: []; saved: [state: AiState] }>();
const original = props.initial;
const provider = ref(props.provider);
function newName(id: AiVendor) {
  const base = aiVendors[id][0];
  let title: string = base;
  for (
    let i = 2;
    props.state.connections.some((c) => c.id !== original?.id && c.name === title);
    i++
  )
    title = base + ' ' + i;
  return title;
}
const name = ref(original?.name ?? newName(props.provider));
const baseUrl = ref<string>(original?.baseUrl ?? aiVendors[props.provider][1]);
const usdCny = ref(original?.usdCny ?? defaultUsdCny);
const key = ref(''),
  clearKey = ref(false),
  enabled = ref(original?.remoteAllowed ?? false);
const fetching = ref(false),
  saving = ref(false),
  problem = ref(''),
  message = ref('');
const catalog = shallowRef<ModelCatalog>(),
  firstList = shallowRef<Set<string>>();
const selected = ref<AiModel[]>(original ? JSON.parse(JSON.stringify(original.models)) : []);
const initialChat = props.state.preferences.roles.chat;
const selectedHere = !!original && initialChat.startsWith(original.id + '/');
const chosen = ref(selectedHere ? initialChat.slice(original!.id.length + 1) : '');
const keepDefault = computed(() => !!initialChat && !selectedHere);
const manual = ref(false);
const manualFocus = ref<HTMLElement>();
const modelsHeading = ref<HTMLElement>();
const selectedHeading = ref<HTMLElement>();
function jump(target?: HTMLElement) {
  target?.focus({ preventScroll: true });
  target?.scrollIntoView({ block: 'start' });
}
const touched = ref(false);
const summary = computed(() => activeModels.value.find((m) => m.name === chosen.value));
const matchesSaved = computed(
  () =>
    original?.provider === provider.value && original.baseUrl === baseUrl.value.replace(/\/+$/, ''),
);
const storedKey = computed(
  () => !!original?.keySet && matchesSaved.value && !clearKey.value && !key.value,
);
const local = computed(() => {
  try {
    return (
      provider.value === 'ollama' &&
      ['127.0.0.1', 'localhost', '[::1]'].includes(new URL(baseUrl.value).hostname)
    );
  } catch {
    return false;
  }
});
const offersDefault = computed(() => !original || local.value || enabled.value);
const optional = computed(() => ['ollama', 'compatible'].includes(provider.value));
// Never present offline suggestions as a successful account lookup.
const examples: Partial<Record<AiVendor, string[]>> = {
  responses: ['gpt-6-luna', 'gpt-5.4-mini'],
  openai: ['gpt-6-luna', 'gpt-5.4-mini'],
  anthropic: ['claude-sonnet-5-6', 'claude-haiku-4-5'],
  gemini: ['gemini-4-hydrogen', 'gemini-3.5-flash-lite'],
  deepseek: ['deepseek-flash', 'deepseek-v4-pro'],
  qwen: ['qwen-plus', 'qwen-flash'],
  moonshot: ['kimi-k3.1-pro', 'kimi-k2.6'],
  zhipu: ['glm-5.3-flash', 'glm-5.4'],
  ark: ['doubao-seed-2-1-pro-260915'],
  siliconflow: ['Qwen/Qwen3.6-27B', 'deepseek-ai/DeepSeek-V4-Pro'],
};
const fallback = computed(() =>
  baseUrl.value.replace(/\/+$/, '') === aiVendors[provider.value][1]
    ? examples[provider.value]
    : undefined,
);
const canRead = computed(
  () => !!baseUrl.value && (optional.value || storedKey.value || !!key.value),
);
const catalogById = computed(() => new Map(catalog.value?.items.map((m) => [m.name, m])));
const selectedIds = computed(() => new Set(selected.value.map((m) => m.name)));
const newIds = computed(
  () =>
    new Set(
      catalog.value?.newNames ??
        catalog.value?.items
          .filter((item) => firstList.value && !firstList.value.has(item.name))
          .map((v) => v.name),
    ),
);
const anyUSD = computed(
  () =>
    selected.value.some((m) => m.quote?.currency === 'USD') ||
    catalog.value?.items.some((m) => m.quote?.currency === 'USD'),
);
const activeModels = computed(() => selected.value.filter((m) => m.name));
const blank = () => ({ name: '', label: '', inputPrice: 0, outputPrice: 0 });
const fieldId = (k: string) => original?.id + '/' + k;
const locked = computed(() => {
  const names = new Map<string, string>();
  if (!original) return names;
  for (const [role, id] of Object.entries(props.state.preferences.roles)) {
    if (role !== 'chat' && id.startsWith(original.id + '/'))
      names.set(id, aiRoles[role as keyof typeof aiRoles]);
  }
  for (const s of props.state.preferences.schedules) names.set(s.model, '定时任务');
  return names;
});
const lockReason = (id: string) => locked.value.get(fieldId(id));
const hasCatalog = computed(() => !!catalog.value?.items.length);
const selectionFull = computed(() => selected.value.length >= maxAiModels);
// Only offer undo until the next change, so it cannot discard subsequent edits.
const batchStart = ref<number>();
watch(
  [selected, chosen],
  () => {
    batchStart.value = undefined;
  },
  { deep: true, flush: 'sync' },
);

let timer: ReturnType<typeof setTimeout> | undefined;
let controller: AbortController | undefined;
function stop() {
  clearTimeout(timer);
  controller?.abort();
  controller = undefined;
  fetching.value = false;
}
onBeforeUnmount(stop);
function resetList() {
  stop();
  batchStart.value = undefined;
  catalog.value = undefined;
  firstList.value = undefined;
  message.value = '';
  problem.value = '';
}
function destinationChanged(changeProvider = false) {
  resetList();
  key.value = '';
  clearKey.value = false;
  enabled.value = false;
  if (changeProvider) {
    name.value = newName(provider.value);
    baseUrl.value = aiVendors[provider.value][1];
  }
  if (original && !matchesSaved.value) {
    for (const m of selected.value)
      if (m.quote) {
        m.quote = undefined;
        m.inputPrice = 0;
        m.outputPrice = 0;
      }
  }
  if (!original || changeProvider) {
    selected.value = [];
    chosen.value = '';
    touched.value = false;
    manual.value = false;
  }
  if (matchesSaved.value && original) {
    selected.value = JSON.parse(JSON.stringify(original.models));
    enabled.value = original.remoteAllowed;
    chosen.value = selectedHere ? initialChat.slice(original.id.length + 1) : '';
  }
  if (provider.value === 'ollama' && local.value) schedule();
}
function keyChanged() {
  resetList();
  if (!original && !touched.value) {
    selected.value = [];
    chosen.value = '';
  }
  if (key.value.trim()) schedule();
}
function schedule() {
  clearTimeout(timer);
  if (!canRead.value) return;
  timer = setTimeout(() => void discover(), 650);
}
onMounted(() => {
  if (props.refresh) void discover();
  else if (!original && local.value) schedule();
});
function converted(item: CatalogItem): AiModel {
  return {
    ...item,
    ...(item.quote ? quotePrices(item.quote, usdCny.value) : { inputPrice: 0, outputPrice: 0 }),
  };
}
watch(usdCny, () => {
  if (!Number.isFinite(usdCny.value) || usdCny.value <= 0) return;
  for (const m of selected.value)
    if (m.quote?.currency === 'USD') Object.assign(m, quotePrices(m.quote, usdCny.value));
});
function ensureDefault() {
  if (
    (!chosen.value && !keepDefault.value) ||
    (chosen.value && !selectedIds.value.has(chosen.value))
  )
    chosen.value = activeModels.value[0]?.name ?? '';
}
async function discover() {
  stop();
  if (!canRead.value) return;
  batchStart.value = undefined;
  const active = (controller = new AbortController());
  fetching.value = true;
  message.value = '';
  problem.value = '';
  try {
    const result = await api<ModelCatalog>(
      '/api/ai/models',
      'POST',
      {
        version: props.state.version,
        id: original?.id,
        provider: provider.value,
        baseUrl: baseUrl.value,
        apiKey: clearKey.value ? null : key.value || undefined,
      },
      { timeoutMs: 25000, signal: active.signal },
    );
    if (active !== controller) return;
    if (!firstList.value) firstList.value = new Set(result.items.map((v) => v.name));
    else if (catalog.value && !catalog.value.partial)
      firstList.value = new Set(catalog.value.items.map((v) => v.name));
    catalog.value = result;
    if (!result.items.length) {
      message.value = '接口未返回可用于对话的模型，可手动添加。';
      manual.value = true;
      return;
    }
    // A refresh cannot silently replace a hand-edited label or a negotiated price.
    for (const m of selected.value) {
      const item = catalogById.value.get(m.name);
      if (!item) continue;
      if (!m.label) m.label = item.label;
      m.capabilities = item.capabilities;
      if (m.quote && item.quote)
        Object.assign(m, { quote: item.quote }, quotePrices(item.quote, usdCny.value));
    }
    if (!original && !touched.value && !activeModels.value.length && result.recommended) {
      const best = catalogById.value.get(result.recommended);
      if (best) {
        selected.value = [converted(best)];
        ensureDefault();
        manual.value = false;
      }
    }
  } catch (error) {
    if (active !== controller) return;
    catalog.value = undefined;
    message.value = error instanceof Error ? error.message : '暂时无法读取模型列表。';
    manual.value = true;
  } finally {
    if (active === controller) {
      fetching.value = false;
      controller = undefined;
    }
  }
}
function choose(item: CatalogItem) {
  touched.value = true;
  if (selectedIds.value.has(item.name)) {
    const i = selected.value.findIndex((v) => v.name === item.name);
    if (i !== -1) remove(i);
  } else if (selected.value.length < maxAiModels) {
    selected.value.push(converted(item));
    ensureDefault();
  }
}
function remove(i: number) {
  if (locked.value.has(fieldId(selected.value[i].name))) return;
  touched.value = true;
  selected.value.splice(i, 1);
  ensureDefault();
}
function batch(items: CatalogItem[]) {
  touched.value = true;
  const start = selected.value.length;
  selected.value.push(...items.map(converted));
  ensureDefault();
  batchStart.value = start;
}
function undoBatch() {
  if (batchStart.value === undefined) return;
  selected.value.splice(batchStart.value);
  ensureDefault();
}
function addManual() {
  if (selected.value.length >= maxAiModels) return;
  touched.value = true;
  selected.value.push(blank());
  manual.value = true;
  void nextTick(() =>
    manualFocus.value
      ?.querySelectorAll<HTMLInputElement>('.model-id')
      .item(selected.value.length - 1)
      ?.focus(),
  );
}
function nameChanged(m: AiModel) {
  touched.value = true;
  if (m.quote) {
    m.inputPrice = 0;
    m.outputPrice = 0;
  }
  m.quote = undefined;
  m.capabilities = undefined;
  ensureDefault();
}
function applySuggestion(m: AiModel) {
  const item = catalogById.value.get(m.name);
  if (item) Object.assign(m, converted(item));
  else {
    const quote = referencePrice(provider.value, baseUrl.value.replace(/\/+$/, ''), m.name);
    if (quote) Object.assign(m, { quote }, quotePrices(quote, usdCny.value));
  }
  ensureDefault();
}
function restoreQuote(m: AiModel) {
  const quote =
    catalogById.value.get(m.name)?.quote ??
    referencePrice(provider.value, baseUrl.value.replace(/\/+$/, ''), m.name);
  if (quote) Object.assign(m, { quote }, quotePrices(quote, usdCny.value));
}
function useExample(id: string) {
  if (selectedIds.value.has(id) || selected.value.length >= maxAiModels) return;
  touched.value = true;
  const model = { ...blank(), name: id, label: id };
  restoreQuote(model);
  selected.value.push(model);
  ensureDefault();
}
async function save(allow: boolean) {
  if (saving.value || fetching.value) return;
  problem.value = '';
  if (!canRead.value) {
    problem.value = '请填写服务地址和 API Key';
    return;
  }
  if (!selected.value.length || selected.value.some((m) => !m.name.trim())) {
    manual.value = true;
    problem.value = '请选择模型，或手动填写模型 ID。';
    return;
  }
  if (selectedIds.value.size !== selected.value.length) {
    manual.value = true;
    problem.value = '模型 ID 重复，请移除重复项。';
    return;
  }
  if (
    !name.value.trim() ||
    !Number.isFinite(usdCny.value) ||
    usdCny.value < 0.01 ||
    usdCny.value > 100
  ) {
    problem.value = '请检查连接名称和美元折算系数。';
    return;
  }
  ensureDefault();
  stop();
  saving.value = true;
  try {
    const result = await api<AiState>('/api/ai/connections', 'PUT', {
      version: props.state.version,
      id: original?.id,
      name: name.value,
      provider: provider.value,
      baseUrl: baseUrl.value,
      apiKey: clearKey.value ? null : key.value || undefined,
      models: selected.value,
      remoteAllowed: !local.value && allow,
      chatModel: local.value || allow ? chosen.value || undefined : undefined,
      usdCny: usdCny.value,
      catalogNames:
        catalog.value && !catalog.value.partial
          ? catalog.value.items.map((v) => v.name)
          : undefined,
    });
    key.value = '';
    emit('saved', result);
  } catch (error) {
    problem.value = error instanceof Error ? error.message : '连接未保存。';
  } finally {
    saving.value = false;
  }
}
</script>
<template>
  <form class="connect" autocomplete="off" @submit.prevent="save(enabled)">
    <fieldset :disabled="saving" class="setup panel">
      <header class="line">
        <h2><Icon name="plug" :size="18" />{{ original ? '编辑连接' : '添加连接' }}</h2>
        <span v-if="hasCatalog && !fetching" class="ready" role="status"
          ><Icon name="check" :size="14" />已读取模型列表</span
        >
        <AButton @click="emit('cancel')">取消</AButton>
      </header>
      <div class="credentials">
        <label
          >服务商<select aria-label="服务商" v-model="provider" @change="destinationChanged(true)">
            <option v-for="(v, k) in aiVendors" :value="k" :key="k">{{ v[0] }}</option>
          </select></label
        >
        <label>连接名称<input v-model.trim="name" maxlength="80" required /></label>
        <label
          >基础地址<input
            v-model.trim="baseUrl"
            type="url"
            placeholder="https://api.example.com/v1"
            required
            @input="destinationChanged()"
        /></label>
        <label
          >API Key<input
            v-model.trim="key"
            type="password"
            autocomplete="new-password"
            :disabled="clearKey"
            :placeholder="
              storedKey
                ? '已加密保存，留空保留原密钥'
                : optional
                  ? '无需密钥时留空'
                  : '粘贴后自动获取可用模型'
            "
            @input="keyChanged"
        /></label>
      </div>
      <small v-if="provider === 'qwen'"
        >按百炼控制台选择地域及业务空间地址，使用兼容模式的基础地址。</small
      >
      <div v-if="!hasCatalog || fetching || original" class="line notes">
        <span role="status" aria-live="polite" v-if="!hasCatalog || fetching">
          <template v-if="fetching"><Icon name="refresh" :size="14" />正在查询模型列表…</template>
          <template v-else-if="local"
            ><Icon name="monitor" :size="15" />请确认服务和模型均在本机运行。</template
          >
          <template v-else
            ><Icon name="lock" :size="14" />查询模型只访问所填地址，不发送笔记。</template
          >
        </span>
        <label v-if="original?.keySet" class="check">
          <input
            type="checkbox"
            v-model="clearKey"
            @change="
              key = '';
              resetList();
            "
          />清空已有密钥
        </label>
        <label v-if="!local && original" class="check">
          <input type="checkbox" v-model="enabled" />允许向此服务发送我核对过的内容
        </label>
      </div>
    </fieldset>

    <div class="workspace-models" :class="{ split: hasCatalog }">
      <fieldset :disabled="saving" class="browser panel">
        <header class="line">
          <h3 tabindex="-1" ref="modelsHeading"><Icon name="list" :size="18" />可用模型</h3>
          <AButton :loading="fetching" :disabled="!canRead" @click="discover">
            <template #icon><Icon name="refresh" :size="14" /></template
            >{{ catalog || original ? '刷新模型' : '获取模型' }}
          </AButton>
          <AButton :disabled="selectionFull" @click="addManual">
            <template #icon><Icon name="plus" :size="15" /></template>添加模型
          </AButton>
        </header>
        <AAlert v-if="message" type="warning" show-icon :message="message" role="alert" />
        <div v-if="message && !catalog?.items.length && fallback" class="line examples">
          <small>常用模型 ID，当前密钥的访问权限尚未验证</small>
          <AButton
            v-for="id in fallback"
            :key="id"
            size="small"
            :disabled="selectedIds.has(id) || selectionFull"
            @click="useExample(id)"
          >
            {{ id }}
          </AButton>
        </div>
        <AiModelCatalog
          v-if="catalog?.items.length"
          :catalog="catalog"
          :selected="selected"
          :new-ids="newIds"
          :usd-cny="usdCny"
          :local="local"
          :lock-reason="lockReason"
          :allow-undo="batchStart !== undefined"
          @choose="choose"
          @batch="batch"
          @undo="undoBatch"
        />
        <div v-else-if="!message" class="waiting">
          <Icon :name="fetching ? 'refresh' : 'list'" :size="22" />
          <div>
            <b>{{
              fetching
                ? '正在获取可用模型…'
                : original
                  ? '刷新列表可选择更多模型'
                  : optional
                    ? '从服务商获取模型'
                    : '填写 API Key 后，模型会显示在这里'
            }}</b>
            <small>如果服务商不提供列表，可点击「添加模型」手动填写 ID。</small>
          </div>
        </div>
      </fieldset>

      <fieldset
        v-if="selected.length || hasCatalog"
        ref="manualFocus"
        :disabled="saving"
        class="selection panel"
        aria-label="已选模型"
      >
        <header class="line">
          <h3 ref="selectedHeading" tabindex="-1">
            已选模型 <span class="count">{{ activeModels.length }} / {{ maxAiModels }}</span>
          </h3>
          <button
            type="button"
            class="link back-to-models"
            v-if="hasCatalog"
            @click="jump(modelsHeading)"
          >
            <Icon name="back" :size="14" />返回列表
          </button>
        </header>
        <small v-if="!selected.length" class="empty"
          >勾选可用模型后，可在这里指定默认问答模型，调整名称和单价。</small
        >
        <template v-else>
          <label v-if="activeModels.length && offersDefault" class="default-model"
            >默认问答模型
            <select aria-label="默认问答模型" v-model="chosen">
              <option v-if="keepDefault" value="">保持现有默认模型</option>
              <option v-for="m in activeModels" :key="m.name" :value="m.name">
                {{ m.label || m.name }}{{ m.label && m.label !== m.name ? ' · ' + m.name : '' }}
              </option>
            </select>
          </label>
          <div class="chosen-list">
            <div v-for="(m, i) in selected" :key="i" class="chosen">
              <div class="line chosen-title">
                <b>{{ m.label || m.name || '手动添加' }}</b>
                <template v-if="m.name && offersDefault">
                  <span v-if="m.name === chosen" class="default-label">默认</span>
                  <button
                    v-else
                    class="link set-default"
                    type="button"
                    :aria-label="'将 ' + (m.label || m.name) + ' 设为默认'"
                    @click="chosen = m.name"
                  >
                    设为默认
                  </button>
                </template>
                <button
                  class="remove"
                  type="button"
                  :disabled="!!lockReason(m.name)"
                  :aria-label="'移除 ' + (m.label || m.name || '未命名模型')"
                  :title="lockReason(m.name) ? lockReason(m.name) + '正在使用' : '移除'"
                  @click="remove(i)"
                >
                  <Icon :name="lockReason(m.name) ? 'lock' : 'close'" :size="15" />
                </button>
              </div>
              <small v-if="m.name && m.label && m.name !== m.label">{{ m.name }}</small>
              <small v-if="lockReason(m.name)"
                >{{ lockReason(m.name) }}正在使用，如需移除请先改配。</small
              >
              <small
                v-if="m.name && catalog && !catalog.partial && !catalogById.has(m.name)"
                class="notice"
                >本次列表未返回，已保留原配置。</small
              >
              <small v-if="m.name" class="note">
                <template v-if="local">本机运行</template>
                <template v-else-if="m.quote || m.inputPrice || m.outputPrice">
                  {{ m.quote ? (m.quote.source === 'api' ? '接口报价' : '参考价') : '手动定价' }}
                  · 输入 ¥{{ m.inputPrice }} / 输出 ¥{{ m.outputPrice }}
                </template>
                <template v-else>价格待补充，暂按零估算</template>
              </small>
              <div class="fields" v-if="manual || !m.name || !hasCatalog">
                <label
                  >模型 ID<input
                    class="model-id"
                    @focus="manual = true"
                    v-model.trim="m.name"
                    :disabled="!!lockReason(m.name)"
                    maxlength="200"
                    required
                    @input="nameChanged(m)"
                    @change="applySuggestion(m)"
                /></label>
                <label
                  >显示名称<input v-model.trim="m.label" maxlength="80" placeholder="可选"
                /></label>
                <label
                  >输入单价<input
                    type="number"
                    v-model.number="m.inputPrice"
                    min="0"
                    step="any"
                    required
                    @input="m.quote = undefined"
                /></label>
                <label
                  >输出单价<input
                    type="number"
                    v-model.number="m.outputPrice"
                    min="0"
                    step="any"
                    required
                    @input="m.quote = undefined"
                /></label>
              </div>
              <small v-if="manual && m.quote && !local">
                {{ m.quote.currency }} {{ m.quote.input }} / {{ m.quote.output }} · 每百万 Token
              </small>
              <button
                v-if="
                  manual &&
                  !m.quote &&
                  (catalogById.get(m.name)?.quote || referencePrice(provider, baseUrl, m.name))
                "
                type="button"
                class="link"
                @click="restoreQuote(m)"
              >
                使用参考价
              </button>
            </div>
          </div>
          <button
            v-if="hasCatalog"
            type="button"
            class="link details-toggle"
            :disabled="activeModels.length < selected.length"
            :aria-expanded="manual"
            @click="manual = !manual"
          >
            <Icon name="sliders" :size="15" />{{ manual ? '收起详情' : '编辑名称和单价' }}
          </button>
          <label v-if="anyUSD" class="fx"
            >美元折算系数
            <input type="number" v-model.number="usdCny" min="0.01" max="100" step="any" required />
            元 / 美元
          </label>
          <small v-if="!local && (manual || !hasCatalog)">
            单价按人民币 / 百万 Token 填写。分档、缓存、折扣和汇率会影响实际账单。
          </small>
        </template>
      </fieldset>
    </div>

    <footer class="save-connection" v-if="selected.length || hasCatalog">
      <AAlert v-if="problem" type="error" role="alert" :message="problem" show-icon />
      <div class="save-row">
        <div class="summary">
          <button
            type="button"
            class="link"
            aria-label="查看已选模型"
            @click="jump(selectedHeading)"
          >
            <Icon name="check" :size="16" v-if="activeModels.length" />
            已选 {{ activeModels.length }} 个<Icon name="forward" :size="14" />
          </button>
          <span v-if="activeModels.length && offersDefault">{{
            summary ? '默认问答 · ' + (summary.label || summary.name) : '保持现有默认模型'
          }}</span>
          <span v-else-if="activeModels.length">仅可测试</span>
          <span v-else>请先选择模型或填写模型 ID</span>
        </div>
        <small v-if="!original && !local" class="permission"
          ><Icon name="shield" :size="13" />启用后，仅发送你核对并确认的内容。</small
        >
        <div class="line save-actions">
          <AButton
            :type="original || local ? 'primary' : 'default'"
            html-type="submit"
            :loading="saving"
            :disabled="!canRead || fetching || !activeModels.length"
          >
            {{ original || local ? '保存连接' : '仅保存，不启用' }}
          </AButton>
          <AButton
            v-if="!original && !local"
            type="primary"
            :disabled="!canRead || fetching || !activeModels.length"
            :loading="saving"
            @click="save(true)"
            >保存并启用</AButton
          >
        </div>
      </div>
    </footer>
  </form>
</template>
<style scoped>
.connect {
  display: grid;
  grid-template-columns: minmax(0, 1fr);
  gap: 16px;
  font-size: 13px;
  min-width: 0;
}
.panel {
  min-width: 0;
  margin: 0;
  border: 1px solid var(--border);
  border-radius: var(--ui-panel-radius);
  background: var(--panel);
  padding: var(--settings-card-padding);
}
.connect h2,
.connect h3 {
  margin: 0 auto 0 0;
  font-size: 16px;
  font-weight: 600;
  display: flex;
  align-items: center;
  gap: 8px;
  scroll-margin-top: 20px;
}
.connect :is(h2, h3) > svg {
  color: var(--blue);
}
.connect label:not(.check, .fx) {
  display: grid;
  gap: 6px;
  font-weight: 500;
  min-width: 0;
}
.connect small,
.notes {
  font-size: 12px;
  color: var(--muted);
  line-height: 1.6;
  font-weight: 400;
}
.connect small {
  display: block;
  overflow-wrap: anywhere;
}
.connect :deep(:where(input:not([type='checkbox']), select)) {
  font: inherit;
  font-weight: 400;
  background: var(--panel);
  color: var(--text);
  min-height: var(--ui-control);
  border: 1px solid var(--ui-field-line);
  padding: 6px 10px;
  border-radius: var(--ui-radius);
  min-width: 0;
  width: 100%;
  box-sizing: border-box;
}
.connect :deep(input[type='checkbox']) {
  width: 16px;
  height: 16px;
  accent-color: var(--blue);
  flex: none;
  margin: 0;
}
.connect :deep(:is(input, select, button)) {
  scroll-margin-block: 64px 126px;
}
.connect :deep(:is(input:not([type='checkbox']), select):focus-visible) {
  outline: none;
  border-color: var(--blue);
  box-shadow: 0 0 0 3px color-mix(in srgb, var(--blue) 12%, transparent);
}
.connect :deep(:is(button, input[type='checkbox']):focus-visible) {
  outline: 2px solid var(--blue);
  outline-offset: 2px;
}
.connect :deep(.ant-btn) {
  min-height: var(--ui-control);
}
.connect .link,
.remove {
  margin: 0;
  background: none;
  color: var(--blue);
  border: 0;
  padding: 0;
  font: inherit;
  display: inline-flex;
  align-items: center;
  justify-content: center;
  gap: 5px;
  min-height: 34px;
  cursor: pointer;
}
.connect .link:hover {
  text-decoration: underline;
}
.line,
.check,
.fx,
.notes span,
.waiting,
.summary,
.connect .permission {
  display: flex;
  align-items: center;
  gap: 8px;
  flex-wrap: wrap;
}
.line.notes {
  margin-top: 12px;
  gap: 8px 18px;
}
.notes span {
  margin-right: auto;
  gap: 5px;
}
.setup h2 {
  margin-right: 4px;
}
.setup header > button {
  margin-left: auto;
}
.ready {
  display: inline-flex;
  align-items: center;
  gap: 4px;
  padding: 3px 8px;
  color: var(--ui-success-text);
  border-radius: 6px;
  background: color-mix(in srgb, var(--todo-green) 10%, var(--panel));
  font-size: 12px;
}
.check {
  color: var(--text);
  font-size: 13px;
}
.credentials,
.fields,
.workspace-models {
  display: grid;
  gap: 14px;
  min-width: 0;
  grid-template-columns: minmax(0, 1fr);
}
.credentials {
  grid-template-columns: minmax(176px, 1fr) minmax(140px, 0.9fr) minmax(240px, 1.45fr) minmax(
      215px,
      1.2fr
    );
  margin-top: 14px;
}
.setup > small {
  margin-top: 10px;
}
.workspace-models {
  gap: 16px;
  align-items: start;
}
.workspace-models.split {
  grid-template-columns: minmax(0, 1fr) clamp(288px, 31%, 344px);
}
.browser > header {
  margin-bottom: 14px;
}
.waiting {
  background: var(--surface);
  border-radius: var(--ui-radius);
  color: var(--muted);
  padding: 22px 16px;
  gap: 12px;
  flex-wrap: nowrap;
}
.waiting svg {
  flex: none;
  color: var(--blue);
}
.waiting b {
  display: block;
  color: var(--text);
  margin-bottom: 3px;
  font-weight: 550;
}
.examples {
  margin-top: 14px;
}
.selection {
  container: selected / inline-size;
}
.split .selection {
  position: sticky;
  top: 14px;
}
.selection .back-to-models {
  display: none;
}
.count {
  font-size: 12px;
  color: var(--blue);
  border-radius: 6px;
  background: var(--blue-soft);
  padding: 2px 7px;
  line-height: 1.6;
  font-variant-numeric: tabular-nums;
}
.empty,
.default-model {
  margin-top: 14px;
}
.chosen-list {
  margin-top: 12px;
}
.split .chosen-list {
  max-height: clamp(230px, calc(100dvh - 470px), 492px);
  overflow-y: auto;
  scrollbar-width: thin;
  margin-inline: -5px;
  padding-inline: 5px;
}
.chosen {
  border-top: 1px solid var(--border);
  padding: 8px 0 12px;
}
.chosen-title {
  flex-wrap: nowrap;
}
.chosen-title b {
  font-size: 13px;
  font-weight: 600;
  flex: 1;
  min-width: 0;
  overflow-wrap: anywhere;
}
.default-label,
.chosen .link.set-default {
  font-size: 12px;
  color: var(--blue);
  flex: none;
  margin: 0;
}
.default-label {
  border-radius: 4px;
  background: var(--blue-soft);
  padding: 2px 6px;
}
.chosen .remove {
  width: 30px;
  min-height: 30px;
  color: var(--muted);
  flex: none;
  border-radius: 6px;
}
.chosen .remove:disabled {
  cursor: default;
}
.chosen .remove:hover:not(:disabled) {
  color: var(--ui-danger-text);
  background: var(--surface);
}
.chosen .notice {
  color: var(--ui-warning-text);
}
.chosen .note {
  margin-top: 4px;
  font-variant-numeric: tabular-nums;
}
.chosen .link {
  margin-top: 4px;
}
.fields {
  grid-template-columns: 1.6fr 1.2fr 1fr 1fr;
  gap: 12px;
  margin: 8px 0;
}
.connect .details-toggle {
  min-height: var(--ui-control);
  width: 100%;
  border-radius: var(--ui-radius);
  background: var(--surface);
  font-weight: 500;
}
.connect .details-toggle:disabled {
  color: var(--muted);
  cursor: default;
}
.connect .details-toggle:hover:enabled {
  background: var(--blue-soft);
  text-decoration: none;
}
.fx {
  border-top: 1px solid var(--border);
  margin-top: 14px;
  padding-block: 12px 2px;
  font-size: 12px;
  color: var(--muted);
}
.connect .fx input[type='number'] {
  width: 76px;
}
.save-connection {
  position: sticky;
  bottom: 0;
  z-index: 2;
  border-top: 1px solid var(--border);
  margin-top: -2px;
  background: var(--panel);
  padding: 12px 2px max(10px, env(safe-area-inset-bottom));
  box-shadow: 0 -7px 20px -12px color-mix(in srgb, var(--text) 15%, transparent);
}
.save-connection .ant-alert {
  margin-bottom: 10px;
}
.save-row {
  display: grid;
  grid-template-columns: minmax(0, 1fr) auto;
  align-items: center;
  column-gap: 8px;
}
.save-actions {
  grid-column: 2;
  grid-row: 1 / span 2;
}
.save-actions .ant-btn {
  white-space: nowrap;
}
.summary {
  min-width: 0;
  flex-wrap: nowrap;
}
.summary span {
  color: var(--muted);
  white-space: nowrap;
  overflow: hidden;
  text-overflow: ellipsis;
}
.summary .link {
  flex: none;
  font-weight: 600;
}
.connect .permission {
  gap: 4px;
}
@container ai-settings (min-width: 571px) {
  .save-connection {
    padding: 9px 16px 11px;
  }
}
@container selected (max-width: 560px) {
  .fields {
    grid-template-columns: repeat(2, minmax(0, 1fr));
  }
  .fields label:nth-child(-n + 2) {
    grid-column: 1 / -1;
  }
}
@container ai-settings (max-width: 859px) {
  .credentials {
    grid-template-columns: repeat(2, minmax(0, 1fr));
  }
  .workspace-models.split {
    grid-template-columns: minmax(0, 1fr);
  }
  .split .selection {
    position: static;
  }
  .selection .back-to-models {
    display: inline-flex;
  }
  .split .chosen-list {
    max-height: max(380px, 55dvh);
  }
}
@container ai-settings (max-width: 570px) {
  .connect,
  .workspace-models {
    gap: 12px;
  }
  .credentials {
    grid-template-columns: minmax(0, 1fr);
  }
  .summary span {
    display: none;
  }
  .summary .link {
    gap: 2px;
    min-height: 44px;
  }
  .setup .ant-btn {
    padding-inline: 8px;
  }
  .selection .remove {
    width: 38px;
    min-height: 38px;
  }
  .save-actions {
    gap: 6px;
    grid-row: 1;
  }
  .save-actions .ant-btn,
  .browser .ant-btn {
    padding-inline: 9px;
  }
  .connect .permission {
    grid-column: 1 / -1;
  }
  .waiting svg {
    display: none;
  }
  .connect :deep(input:not([type='checkbox']):focus) {
    font-size: 16px;
  }
}
@container ai-settings (max-width: 341px) {
  .browser > .line h3 {
    width: 100%;
  }
  .ready {
    order: 3;
  }
  .save-row {
    gap: 4px;
  }
  .save-actions .ant-btn {
    padding-inline: 6px;
  }
  .summary .link svg:first-child {
    display: none;
  }
  .summary .link {
    font-size: 12px;
    gap: 0;
  }
  .setup > header {
    row-gap: 6px;
  }
  .setup h2 {
    flex: 1;
    min-width: 130px;
  }
}
@media (max-height: 665px) {
  .split .selection {
    position: static;
  }
}
@media (max-height: 460px) {
  .save-connection {
    position: static;
  }
}
</style>
