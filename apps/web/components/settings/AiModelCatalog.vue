<script setup lang="ts">
import { computed, ref, watch } from 'vue';
import { Button as AButton } from 'ant-design-vue';
import {
  aiCapabilities,
  maxAiModels,
  quotePrices,
  type AiCapability,
  type AiModel,
  type CatalogItem,
  type ModelCatalog,
} from '../../../../shared/ai-contracts';
import Icon from '../Icon.vue';

const props = defineProps<{
  catalog: ModelCatalog;
  newIds: Set<string>;
  selected: AiModel[];
  local: boolean;
  usdCny: number;
  allowUndo: boolean;
  lockReason: (id: string) => string | undefined;
}>();
const emit = defineEmits<{
  choose: [item: CatalogItem];
  batch: [items: CatalogItem[]];
  undo: [];
}>();
const filter = ref('');
const category = ref<AiCapability | 'new' | ''>('');
const page = ref(0);
const perPage = 8;
const heading = ref<HTMLElement>();
const order = ref<'inputPrice' | 'outputPrice' | ''>('');
const descending = ref(false);
const prices = [
  { key: 'inputPrice', label: '输入' },
  { key: 'outputPrice', label: '输出' },
] as const;
const selectedIds = computed(() => new Set(props.selected.map((m) => m.name)));
const capacity = computed(() => maxAiModels - props.selected.length);
const rates = computed(() => {
  const map = new Map<string, ReturnType<typeof quotePrices>>();
  const validRate = Number.isFinite(props.usdCny) && props.usdCny > 0;
  for (const m of props.catalog.items) {
    if (m.quote && (m.quote.currency === 'CNY' || validRate))
      map.set(m.name, quotePrices(m.quote, props.usdCny));
  }
  return map;
});
const filtered = computed(() => {
  const term = filter.value.trim().toLowerCase();
  const cap = category.value;
  const list = props.catalog.items.filter(
    (item) =>
      (!term || (item.name + ' ' + item.label).toLowerCase().includes(term)) &&
      (!cap || (cap === 'new' ? props.newIds.has(item.name) : item.capabilities.includes(cap))),
  );
  const key = order.value;
  if (!key) return list;
  // Unknown prices stay at the end in either direction. Preserve provider order on ties.
  return list.sort((a, b) => {
    const x = rates.value.get(a.name)?.[key];
    const y = rates.value.get(b.name)?.[key];
    if (x == null || y == null) return Number(x == null) - Number(y == null);
    return descending.value ? y - x : x - y;
  });
});
const pages = computed(() => Math.max(1, Math.ceil(filtered.value.length / perPage)));
const start = computed(() => page.value * perPage);
const visible = computed(() => filtered.value.slice(start.value, start.value + perPage));
const toAdd = computed(() =>
  filtered.value.filter((m) => !selectedIds.value.has(m.name)).slice(0, capacity.value),
);
watch([filter, category, order, descending], () => {
  page.value = 0;
});
watch(
  () => props.catalog,
  () => {
    page.value = 0;
    if (category.value === 'new' && !props.newIds.size) category.value = '';
  },
);
function sortBy(key: typeof order.value) {
  if (key !== order.value) {
    order.value = key;
    descending.value = false;
  } else if (descending.value) {
    order.value = '';
    descending.value = false;
  } else descending.value = true;
}
function goTo(index: number) {
  page.value = index;
  heading.value?.focus({ preventScroll: true });
  heading.value?.scrollIntoView({ block: 'nearest' });
}
</script>

<template>
  <section class="catalog" aria-label="服务商模型列表">
    <div class="filters">
      <label class="query">
        <Icon name="search" :size="16" />
        <input
          type="search"
          v-model="filter"
          aria-label="搜索模型"
          placeholder="搜索名称或模型 ID"
          @keydown.enter.prevent
        />
      </label>
      <select v-model="category" aria-label="筛选能力">
        <option value="">全部能力</option>
        <option v-if="newIds.size" value="new">新发现 ({{ newIds.size }})</option>
        <option v-for="(v, k) in aiCapabilities" :key="k" :value="k">{{ v }}</option>
      </select>
    </div>
    <div class="catalog-meta" ref="heading" tabindex="-1">
      <span role="status">
        <template v-if="filter || category">匹配 {{ filtered.length }} 个模型</template>
        <template v-else>已获取 {{ catalog.items.length }} 个模型</template>
        {{ catalog.partial ? '（部分结果）' : '' }}
        <span v-if="!local" class="unit">单价（元 / 百万 Token）</span>
      </span>
      <button v-if="allowUndo" type="button" class="batch" @click="emit('undo')">
        <Icon name="undo" :size="14" />撤销批量添加
      </button>
      <button
        v-if="toAdd.length || (!allowUndo && !capacity)"
        type="button"
        class="batch"
        :disabled="!capacity"
        :title="'按当前排序从所有匹配页添加，最多选 ' + maxAiModels + ' 个'"
        @click="emit('batch', toAdd)"
      >
        <Icon v-if="capacity" name="plus" :size="14" />
        {{ capacity ? '批量添加 ' + toAdd.length + ' 个' : '已选满' }}
      </button>
    </div>
    <div class="model-list" :class="{ local }">
      <div class="columns">
        <span>模型名称 / ID</span>
        <span class="caps-title">能力</span>
        <template v-if="!local">
          <button
            v-for="price in prices"
            :key="price.key"
            type="button"
            :class="{ ordered: order === price.key }"
            :aria-label="
              '按' +
              price.label +
              '价格排序' +
              (order === price.key ? (descending ? '，当前降序' : '，当前升序') : '')
            "
            :title="'按' + price.label + '单价排序'"
            @click="sortBy(price.key)"
          >
            {{ price.label }}
            <span aria-hidden="true">{{ order !== price.key ? '↕' : descending ? '↓' : '↑' }}</span>
          </button>
        </template>
      </div>
      <label
        v-for="item in visible"
        :key="item.name"
        class="entry"
        :class="{ picked: selectedIds.has(item.name) }"
        :title="lockReason(item.name) ? lockReason(item.name) + '正在使用' : item.name"
      >
        <input
          type="checkbox"
          :checked="selectedIds.has(item.name)"
          :aria-label="'选取 ' + item.name"
          :disabled="!!lockReason(item.name) || (!selectedIds.has(item.name) && !capacity)"
          @change="emit('choose', item)"
        />
        <span class="identity">
          <span class="name">
            <b>{{ item.label || item.name }}</b>
            <em v-if="item.name === catalog.recommended">推荐</em>
            <em v-if="newIds.has(item.name)" class="new">新增</em>
          </span>
          <span v-if="item.name !== item.label && item.label" class="id">{{ item.name }}</span>
        </span>
        <span class="caps">
          <span v-for="cap in item.capabilities" :key="cap" :data-cap="cap">{{
            aiCapabilities[cap]
          }}</span>
        </span>
        <template v-if="!local">
          <template v-if="rates.has(item.name)">
            <span
              class="rate"
              v-for="p in prices"
              :key="p.key"
              :title="p.label + '单价（元 / 百万 Token）'"
            >
              <span>{{ p.label }}</span
              >{{ rates.get(item.name)?.[p.key] }}
            </span>
          </template>
          <span v-else class="no-rate">暂无报价</span>
        </template>
      </label>
      <div v-if="!visible.length" class="no-results" role="status">
        <Icon name="search" :size="22" /> 没有匹配的模型
        <button
          type="button"
          @click="
            filter = '';
            category = '';
          "
        >
          重置筛选
        </button>
      </div>
    </div>
    <nav class="pagination" v-if="pages > 1" aria-label="模型分页">
      <span aria-live="polite"
        >{{ start + 1 }} – {{ start + visible.length }} / {{ filtered.length }}</span
      >
      <AButton aria-label="上一页" :disabled="!page" @click="goTo(page - 1)"
        ><Icon name="back" :size="16"
      /></AButton>
      <select
        aria-label="模型页码"
        :value="page"
        @change="goTo(Number(($event.target as HTMLSelectElement).value))"
      >
        <option v-for="n in pages" :key="n" :value="n - 1">{{ n }} / {{ pages }}</option>
      </select>
      <AButton aria-label="下一页" :disabled="page >= pages - 1" @click="goTo(page + 1)"
        ><Icon name="forward" :size="16"
      /></AButton>
    </nav>
    <p class="footnote">
      能力根据接口或模型名称识别。<template v-if="!local">报价仅供估算。</template
      ><template v-if="catalog.filtered">已隐藏 {{ catalog.filtered }} 个不支持的条目。</template>
    </p>
  </section>
</template>

<style scoped>
.catalog {
  container-type: inline-size;
  min-width: 0;
  font-size: 13px;
}
.filters,
.catalog-meta,
.pagination,
.name,
.caps,
.batch,
.columns button,
.no-results {
  display: flex;
  align-items: center;
  gap: 8px;
}
.filters {
  gap: 10px;
}
.query {
  position: relative;
  min-width: 0;
  flex: 1;
}
.query svg {
  position: absolute;
  top: 50%;
  left: 11px;
  transform: translateY(-50%);
  color: var(--muted);
  pointer-events: none;
}
.query input[type='search'] {
  padding-left: 34px;
}
.filters select {
  width: min(35%, 154px);
}
.catalog-meta,
.footnote,
.pagination,
.no-rate,
.id,
.columns {
  color: var(--muted);
  font-size: 12px;
}
.catalog-meta {
  min-height: 42px;
  justify-content: space-between;
  flex-wrap: wrap;
  gap: 0 6px;
  scroll-margin-top: 74px;
}
.unit::before {
  content: ' · ';
}
.catalog-meta:focus {
  outline: none;
}
.catalog button:not(.ant-btn) {
  border: 0;
  padding: 0;
  cursor: pointer;
  background: none;
  font: inherit;
  color: var(--blue);
  min-height: 32px;
  gap: 4px;
}
.catalog button:not(.ant-btn):disabled {
  cursor: default;
  color: var(--muted);
}
.model-list {
  --cols: 17px minmax(0, 1fr) minmax(124px, 26%) repeat(2, minmax(60px, 10%));
  border: 1px solid var(--border);
  border-radius: var(--ui-radius);
  overflow: clip;
}
.model-list.local {
  --cols: 17px minmax(0, 1fr) minmax(136px, 32%);
}
.columns,
.entry {
  display: grid;
  grid-template-columns: var(--cols);
  align-items: center;
  gap: 5px 10px;
  padding: 0 14px;
}
.columns {
  background: var(--surface);
  min-height: 35px;
  font-weight: 500;
}
.columns > :first-child {
  grid-column: 1 / 3;
}
.catalog .columns button {
  justify-content: end;
  font-variant-numeric: tabular-nums;
  color: inherit;
}
.catalog .columns button.ordered,
.catalog .columns button:hover {
  color: var(--blue);
}
.columns button span {
  font-size: 14px;
}
.entry {
  border-top: 1px solid var(--border);
  min-height: 57px;
  padding-block: 8px;
  cursor: pointer;
}
.entry:hover {
  background: var(--surface);
}
.entry.picked {
  background: color-mix(in srgb, var(--blue-soft) 78%, var(--panel));
}
.entry.picked .name b {
  color: var(--blue);
}
.entry:has(input:disabled) {
  cursor: default;
}
.entry:has(input:disabled:not(:checked)) {
  color: var(--muted);
}
.entry:focus-within {
  box-shadow: inset 3px 0 var(--blue);
}
.name,
.caps {
  flex-wrap: wrap;
  gap: 4px;
}
.identity,
.identity b,
.rate {
  min-width: 0;
  overflow-wrap: anywhere;
}
.name b {
  font-size: 13px;
  font-weight: 600;
  line-height: 1.45;
}
.id {
  display: block;
  margin-top: 2px;
  line-height: 1.45;
}
.name em,
.caps span {
  color: var(--muted);
  font-weight: 500;
  font-size: 11px;
  padding: 2px 5px;
  border-radius: 4px;
  background: var(--surface);
  font-style: normal;
  line-height: 1.45;
}
.caps [data-cap='vision'],
.name em.new {
  background: color-mix(in srgb, var(--todo-green) 11%, var(--panel));
  color: var(--ui-success-text);
}
.caps [data-cap='reasoning'] {
  color: light-dark(#7052a6, #ccb9fa);
  background: color-mix(in srgb, #9270dc 12%, var(--panel));
}
.name em,
.caps [data-cap='tools'] {
  color: var(--blue);
  background: color-mix(in srgb, var(--blue) 12%, var(--panel));
}
.rate,
.no-rate {
  text-align: right;
  font-variant-numeric: tabular-nums;
}
.rate span {
  display: none;
}
.no-rate {
  grid-column: span 2;
}
.no-results {
  padding: 30px 12px;
  justify-content: center;
  color: var(--muted);
  flex-wrap: wrap;
}
.pagination {
  margin-top: 12px;
  justify-content: end;
  font-variant-numeric: tabular-nums;
  gap: 6px;
}
.pagination > span {
  margin-right: auto;
}
.pagination select {
  width: auto;
  padding-inline: 6px;
}
.pagination .ant-btn {
  width: var(--ui-control);
  padding: 0;
}
.footnote {
  line-height: 1.6;
  margin: 12px 0 0;
}
@container (max-width: 519px) {
  .model-list,
  .model-list.local {
    --cols: 16px minmax(0, 1fr) auto auto;
  }
  .entry,
  .columns {
    column-gap: 8px;
    padding-inline: 10px;
  }
  .columns .caps-title {
    display: none;
  }
  .entry {
    padding-block: 12px;
  }
  .identity {
    grid-column: 2 / -1;
  }
  .caps {
    grid-column: 2;
  }
  .rate {
    font-size: 12px;
    overflow-wrap: anywhere;
  }
  .rate span {
    display: inline;
    color: var(--muted);
  }
  .rate span::after {
    content: ' ¥';
  }
  .filters {
    gap: 6px;
  }
  .filters select {
    max-width: 112px;
    min-width: 94px;
    padding-inline: 5px;
  }
  .query input[type='search'] {
    padding-left: 28px;
  }
  .query svg {
    left: 8px;
  }
}
@container (max-width: 426px) {
  .catalog-meta {
    min-height: 52px;
  }
  .unit {
    display: block;
    line-height: 1.5;
  }
  .unit::before {
    content: none;
  }
  .entry {
    grid-template-columns: 16px minmax(0, 1fr) minmax(74px, 30%);
  }
  .entry .identity {
    grid-column: 2;
  }
  .local .entry .identity {
    grid-column: 2 / -1;
  }
  .local .entry .caps {
    grid-column: 2 / -1;
  }
  .entry .caps {
    grid-column: 2;
  }
  .rate {
    grid-column: 3;
    grid-row: 2;
    align-self: start;
  }
  .caps + .rate {
    grid-row: 1;
    align-self: end;
  }
  .no-rate {
    grid-column: 3;
    grid-row: 1 / span 2;
  }
  .query input {
    font-size: 13px;
  }
  .catalog-meta {
    padding-block: 4px;
  }
}
@container (max-width: 290px) {
  .filters {
    flex-wrap: wrap;
  }
  .query {
    flex: 1 0 100%;
  }
  .filters select {
    width: 100%;
    max-width: none;
  }
  .pagination {
    flex-wrap: wrap;
  }
}
</style>
