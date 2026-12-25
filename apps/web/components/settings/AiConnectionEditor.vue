<script setup lang="ts">
import { computed, ref, watch, onBeforeUnmount, onMounted, nextTick, shallowRef } from 'vue';
import { Alert as AAlert, Button as AButton } from 'ant-design-vue';
import { api } from '../../api';
import { referencePrice } from '../../../../shared/ai-prices';
import Icon from '../Icon.vue';
import {
  aiVendors,
  aiCapabilities,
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
  type AiCapability,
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
const filter = ref(''),
  category = ref<AiCapability | 'new' | ''>(''),
  page = ref(0);
const manual = ref(false),
  countPerPage = 8;
const manualFocus = ref<HTMLElement>();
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
const filtered = computed(() => {
  const term = filter.value.trim().toLowerCase();
  const cap = category.value;
  return (catalog.value?.items ?? []).filter(
    (item) =>
      (!term || (item.name + ' ' + item.label).toLowerCase().includes(term)) &&
      (!cap || (cap === 'new' ? newIds.value.has(item.name) : item.capabilities.includes(cap))),
  );
});
const pages = computed(() => Math.max(1, Math.ceil(filtered.value.length / countPerPage)));
const visible = computed(() =>
  filtered.value.slice(page.value * countPerPage, (page.value + 1) * countPerPage),
);
const toAdd = computed(() =>
  filtered.value
    .filter((m) => !selectedIds.value.has(m.name))
    .slice(0, Math.max(0, maxAiModels - selected.value.length)),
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
let timer: ReturnType<typeof setTimeout> | undefined;
let controller: AbortController | undefined;
function stop() {
  clearTimeout(timer);
  controller?.abort();
  controller = undefined;
  fetching.value = false;
}
onBeforeUnmount(stop);
watch([filter, category], () => {
  page.value = 0;
});
function resetList() {
  stop();
  catalog.value = undefined;
  firstList.value = undefined;
  filter.value = '';
  category.value = '';
  page.value = 0;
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
function formatRate(m: CatalogItem) {
  if (!m.quote) return local.value ? '本机' : '待补充';
  const p = quotePrices(m.quote, usdCny.value);
  return '¥' + p.inputPrice + ' / ' + p.outputPrice;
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
    page.value = 0;
    category.value = '';
    filter.value = '';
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
  } else if (activeModels.value.length < maxAiModels) {
    selected.value = [...activeModels.value, converted(item)];
    ensureDefault();
  }
}
function remove(i: number) {
  if (locked.value.has(fieldId(selected.value[i].name))) return;
  touched.value = true;
  selected.value.splice(i, 1);
  ensureDefault();
}
function batch() {
  touched.value = true;
  selected.value = [...activeModels.value, ...toAdd.value.map(converted)];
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
  selected.value = [...activeModels.value, model];
  ensureDefault();
}
async function save(allow: boolean) {
  if (saving.value) return;
  problem.value = '';
  if (!canRead.value) {
    problem.value = '请填写服务地址和 API Key';
    return;
  }
  if (!selected.value.length || selected.value.some((m) => !m.name.trim())) {
    problem.value = '请选择模型，或手动填写模型 ID。';
    return;
  }
  if (selectedIds.value.size !== selected.value.length) {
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
    <header class="line">
      <h2>{{ original ? '编辑连接' : '添加连接' }}</h2>
      <AButton :disabled="saving" @click="emit('cancel')">取消</AButton>
    </header>
    <fieldset :disabled="saving">
      <div class="pair">
        <label
          >服务商<select aria-label="服务商" v-model="provider" @change="destinationChanged(true)">
            <option v-for="(v, k) in aiVendors" :value="k" :key="k">{{ v[0] }}</option>
          </select></label
        >
        <label>连接名称<input v-model.trim="name" maxlength="80" required /></label>
      </div>
      <label
        >基础地址<input
          v-model.trim="baseUrl"
          type="url"
          placeholder="https://api.example.com/v1"
          required
          @input="destinationChanged()"
      /></label>
      <small v-if="provider === 'qwen'"
        >按百炼控制台选择地域及业务空间地址，使用兼容模式的基础地址。</small
      >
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
      <label v-if="original?.keySet" class="check"
        ><input
          type="checkbox"
          v-model="clearKey"
          @change="
            key = '';
            resetList();
          "
        />清空已有密钥</label
      >
      <small role="status" aria-live="polite">
        <template v-if="fetching">正在查询模型列表，不发送笔记或试问…</template>
        <template v-else-if="message">未能获取可用模型，请查看下方提示。</template>
        <span v-else-if="catalog?.items.length" class="ready">
          <Icon name="check" :size="14" />
          {{
            activeModels.length
              ? '已读取模型列表，可在下方保存或调整。'
              : '已读取列表，请在下方选择模型。'
          }}
        </span>
        <template v-else>填写后仅向上方地址查询模型，不发送笔记或试问。</template>
        {{ local ? '请确认服务和模型确实在本机运行。' : '' }}
      </small>
      <label v-if="!local && original" class="check"
        ><input type="checkbox" v-model="enabled" />允许向此服务发送我核对过的内容</label
      >
    </fieldset>
    <AAlert v-if="problem" type="error" role="alert" :message="problem" show-icon />
    <div class="save-connection" v-if="activeModels.length">
      <div class="summary-text">
        <div class="save-summary">
          {{
            activeModels.length === 1
              ? '已选 ' + (activeModels[0].label || activeModels[0].name)
              : '已选 ' + activeModels.length + ' 个模型'
          }}
          <span v-if="summary"
            >· 默认问答{{
              activeModels.length > 1 ? ' ' + (summary.label || summary.name) : ''
            }}</span
          ><span v-else>· 保持现有默认模型</span>
        </div>
        <small v-if="!original && !local">启用后，仅发送你核对并确认的内容。</small>
      </div>
      <div class="line">
        <AButton
          v-if="!original && !local"
          type="primary"
          :disabled="!canRead || fetching"
          :loading="saving"
          @click="save(true)"
          >保存并启用</AButton
        >
        <AButton
          :type="original || local ? 'primary' : 'default'"
          html-type="submit"
          :loading="saving"
          :disabled="!canRead || fetching"
          >{{ original || local ? '保存连接' : '仅保存，不启用' }}</AButton
        >
      </div>
    </div>
    <fieldset :disabled="saving">
      <div class="line tools">
        <h3>可用模型</h3>
        <AButton :loading="fetching" :disabled="!canRead" @click="discover"
          ><template #icon><Icon name="refresh" :size="14" /></template
          >{{ catalog || original ? '刷新模型' : '获取模型' }}</AButton
        >
        <AButton :disabled="selected.length >= maxAiModels" @click="addManual">添加模型</AButton>
      </div>
      <AAlert v-if="message" type="warning" show-icon :message="message" role="alert" />
      <div v-if="message && !catalog?.items.length && fallback" class="line">
        <small>常用模型 ID，当前密钥的访问权限尚未验证</small>
        <AButton
          v-for="id in fallback"
          :key="id"
          size="small"
          :disabled="selectedIds.has(id) || selected.length >= maxAiModels"
          @click="useExample(id)"
          >{{ id }}</AButton
        >
      </div>
      <section
        v-if="!fetching && catalog?.items.length"
        class="results"
        aria-label="服务商模型列表"
      >
        <div class="line">
          <span role="status"
            ><Icon name="check" :size="15" /> 已获取 {{ catalog.items.length }} 个模型{{
              catalog.partial ? '（部分结果）' : ''
            }}</span
          >
          <button type="button" class="link" :disabled="!toAdd.length" @click="batch">
            批量添加 {{ toAdd.length }} 个
          </button>
        </div>
        <div class="filters">
          <input
            type="search"
            v-model="filter"
            aria-label="搜索模型"
            placeholder="搜索名称或模型 ID"
            @keydown.enter.prevent
          />
          <select v-model="category" aria-label="筛选能力">
            <option value="">全部能力</option>
            <option v-if="newIds.size" value="new">新发现 ({{ newIds.size }})</option>
            <option v-for="(v, k) in aiCapabilities" :key="k" :value="k">{{ v }}</option>
          </select>
        </div>
        <label
          v-for="item in visible"
          :key="item.name"
          class="entry"
          :class="{ picked: selectedIds.has(item.name) }"
        >
          <input
            type="checkbox"
            :checked="selectedIds.has(item.name)"
            :aria-label="'选取 ' + item.name"
            :disabled="
              locked.has(fieldId(item.name)) ||
              (!selectedIds.has(item.name) && activeModels.length >= maxAiModels)
            "
            @change="choose(item)"
          />
          <span class="identity"
            ><b>{{ item.label }}</b
            ><em v-if="item.name === catalog.recommended">推荐</em
            ><em v-if="newIds.has(item.name)">新增</em><small>{{ item.name }}</small></span
          >
          <span class="caps"
            ><span v-for="cap in item.capabilities" :key="cap">{{
              aiCapabilities[cap]
            }}</span></span
          >
          <small class="rates">{{ formatRate(item) }}</small>
        </label>
        <small v-if="!visible.length">没有匹配的模型，试试其他关键词。</small>
        <div class="line pagination" v-if="pages > 1">
          <AButton size="small" :disabled="!page" @click="page--">上一页</AButton>
          <small>{{ page + 1 }} / {{ pages }}</small>
          <AButton size="small" :disabled="page >= pages - 1" @click="page++">下一页</AButton>
        </div>
        <small
          >价格为每百万 Token 的人民币输入 / 输出估算。能力由接口或名称识别，助手目前仅发送文本。{{
            catalog.filtered ? '已隐藏 ' + catalog.filtered + ' 个非对话或不支持的条目。' : ''
          }}</small
        >
      </section>
      <p v-else-if="!fetching && !message">可以手动添加模型 ID，兼容服务不支持列表时也能配置。</p>
      <div ref="manualFocus" class="selection" v-if="selected.length">
        <div class="line">
          <h3>已选模型 · {{ activeModels.length }} / {{ maxAiModels }}</h3>
          <button type="button" class="link" @click="manual = !manual">
            {{ manual ? '收起详情' : '编辑名称和单价' }}
          </button>
        </div>
        <label v-if="activeModels.length"
          >默认问答模型<select aria-label="默认问答模型" v-model="chosen">
            <option v-if="keepDefault" value="">保持现有默认模型</option>
            <option v-for="m in activeModels" :key="m.name" :value="m.name">
              {{ m.label || m.name }} · {{ m.name }}
            </option>
          </select></label
        >
        <label v-if="anyUSD" class="fx"
          >美元折算系数<input
            type="number"
            v-model.number="usdCny"
            min="0.01"
            max="100"
            step="any"
            required
          />
          元 / 美元（估算，可调整）</label
        >
        <div v-for="(m, i) in selected" :key="i" class="chosen">
          <div class="line">
            <b>{{ m.label || m.name || '手动添加' }}</b>
            <small v-if="m.name">{{ m.name }}</small>
            <button
              class="link"
              type="button"
              :disabled="!!locked.get(fieldId(m.name))"
              @click="remove(i)"
            >
              移除
            </button>
          </div>
          <small v-if="locked.has(fieldId(m.name))"
            >{{ locked.get(fieldId(m.name)) }} 正在使用，如需移除请先改配。</small
          >
          <small v-if="m.name && catalog && !catalog.partial && !catalogById.has(m.name)"
            >本次列表未返回，已保留原配置。</small
          >
          <small v-if="m.name" class="note">
            {{
              local
                ? '本机运行'
                : m.quote
                  ? (m.quote.source === 'api' ? '接口报价' : '内置参考价') +
                    ' · ' +
                    m.quote.currency +
                    ' ' +
                    m.quote.input +
                    ' / ' +
                    m.quote.output
                  : m.inputPrice || m.outputPrice
                    ? '手动定价'
                    : '价格待补充'
            }}
            <template v-if="!local"> · ¥{{ m.inputPrice }} / ¥{{ m.outputPrice }}</template>
          </small>
          <div class="fields" v-if="manual || !m.name || !catalog">
            <label
              >模型 ID<input
                class="model-id"
                v-model.trim="m.name"
                :disabled="locked.has(fieldId(m.name))"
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
        <small
          >单价按人民币 / 百万 Token
          填写，未知价格按零估算。分档、缓存、折扣和汇率会影响实际账单。列表访问成功不保证有推理额度。</small
        >
      </div>
    </fieldset>
  </form>
</template>
<style scoped>
.connect {
  display: grid;
  gap: 14px;
  min-width: 0;
}
.connect fieldset {
  margin: 0;
  padding: 0;
  border: 0;
  display: grid;
  gap: 14px;
  min-width: 0;
  grid-template-columns: minmax(0, 1fr);
}
.connect h2,
.connect h3,
.connect p {
  margin: 0;
}
.connect h2,
.connect h3 {
  font-size: 16px;
  font-weight: 600;
}
.connect label {
  display: grid;
  gap: 5px;
  font-weight: 500;
  font-size: 13px;
  min-width: 0;
}
.connect small,
.connect p {
  color: var(--muted);
  font-size: 12px;
  font-weight: 400;
  line-height: 1.65;
  overflow-wrap: anywhere;
}
.connect small {
  display: block;
}
.ready {
  display: inline-flex;
  align-items: center;
  gap: 4px;
  color: var(--blue);
}
.connect :is(input:not([type='checkbox']), select) {
  background: var(--panel);
  color: var(--text);
  border: 1px solid var(--border);
  font: inherit;
  padding: 8px 10px;
  border-radius: var(--ui-radius, 8px);
  width: 100%;
  min-width: 0;
  box-sizing: border-box;
}
.connect :is(input, select):focus-visible {
  outline: 2px solid var(--blue);
  outline-offset: 1px;
}
.pair,
.fields,
.filters {
  display: grid;
  grid-template-columns: repeat(2, minmax(0, 1fr));
  gap: 12px;
  align-items: end;
}
.fields {
  grid-template-columns: 1.6fr 1.2fr 1fr 1fr;
}
.filters {
  grid-template-columns: minmax(0, 1fr) minmax(116px, 25%);
  font-size: 13px;
}
.line,
.connect .check,
.connect .fx {
  display: flex;
  align-items: center;
  gap: 9px;
  flex-wrap: wrap;
}
.line h2,
.tools h3,
.line > b,
.results .line > span,
.selection h3 {
  margin-right: auto;
}
.line > b {
  overflow-wrap: anywhere;
}
.connect .selection label.fx {
  display: flex;
  align-items: center;
  gap: 8px;
  flex-wrap: wrap;
}
.connect .selection label.fx input[type='number'] {
  max-width: 88px;
}
.connect input[type='checkbox'] {
  width: 16px;
  height: 16px;
  accent-color: var(--blue);
  flex: none;
  margin: 0;
}
.results,
.selection {
  display: grid;
  gap: 10px;
  min-width: 0;
  grid-template-columns: minmax(0, 1fr);
}
.results {
  padding: 14px;
  border: 1px solid var(--border);
  border-radius: 14px;
  background: var(--surface);
}
.results .line > span {
  color: var(--blue);
  font-size: 14px;
  font-weight: 550;
}
.connect .entry {
  display: grid;
  grid-template-columns: auto minmax(110px, 1fr) auto auto;
  align-items: center;
  gap: 10px;
  padding: 9px 12px;
  cursor: pointer;
  border: 1px solid transparent;
  border-radius: 9px;
}
.entry:hover {
  background: var(--panel);
}
.entry.picked {
  background: var(--blue-soft);
  border-color: color-mix(in srgb, var(--blue) 26%, var(--border));
}
.identity {
  overflow-wrap: anywhere;
}
.entry b,
.chosen b {
  font-weight: 600;
}
.entry em,
.caps span {
  display: inline-block;
  white-space: nowrap;
  font-size: 11px;
  border-radius: 6px;
  font-style: normal;
  padding: 2px 5px;
}
.entry em {
  background: var(--panel);
  margin-left: 6px;
  color: var(--blue);
}
.caps {
  display: flex;
  gap: 4px;
  flex-wrap: wrap;
}
.caps span {
  background: var(--panel);
  color: var(--muted);
}
.entry .rates {
  min-width: 104px;
  text-align: right;
  font-variant-numeric: tabular-nums;
}
.link {
  font: inherit;
  font-size: 13px;
  color: var(--blue);
  padding: 4px 0;
  background: none;
  border: none;
  cursor: pointer;
}
.link:disabled {
  color: var(--muted);
  cursor: default;
}
.pagination {
  justify-content: center;
}
.chosen {
  display: grid;
  gap: 7px;
  border-bottom: 1px solid var(--border);
  padding: 6px 0 12px;
  min-width: 0;
}
.connect .save-connection {
  position: sticky;
  top: 0;
  z-index: 2;
  padding: 12px;
  border: 1px solid var(--border);
  border-radius: 12px;
  display: flex;
  flex-wrap: wrap;
  align-items: center;
  justify-content: space-between;
  gap: 8px;
  background: var(--panel);
  box-shadow: 0 4px 14px -8px color-mix(in srgb, var(--blue) 28%, transparent);
}
.summary-text {
  flex: 1 1 235px;
  min-width: 0;
}
.connect :is(input, select, button) {
  scroll-margin-block: 130px;
}
@media (max-height: 530px) {
  .connect .save-connection {
    position: static;
  }
}
.save-summary {
  color: var(--blue);
  font-size: 13px;
  font-weight: 550;
  overflow-wrap: anywhere;
}
.connect .save-connection .line {
  gap: 6px;
}
.save-connection .ant-btn {
  padding-inline: 11px;
}
@container (max-width:720px) {
  .connect .entry {
    grid-template-columns: auto minmax(0, 1fr);
  }
  .entry .rates,
  .caps {
    grid-column: 2;
    text-align: left;
  }
  .pair,
  .filters {
    grid-template-columns: minmax(0, 1fr);
  }
  .fields {
    grid-template-columns: repeat(2, minmax(0, 1fr));
  }
  .results {
    padding: 10px;
  }
}
</style>
