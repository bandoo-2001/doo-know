<script setup lang="ts">
import { computed, onMounted, ref } from 'vue';
import { useShortcuts } from '../object-shortcuts';
import Icon from './Icon.vue';
const emit = defineEmits<{ navigate: [] }>();
const model = useShortcuts();
const managing = ref(false),
  filter = ref(''),
  shown = ref(20);
const catalog = computed(
  () =>
    model?.catalog.value.filter((item) =>
      (item.kind + item.title + item.detail)
        .toLocaleLowerCase()
        .includes(filter.value.trim().toLocaleLowerCase()),
    ) || [],
);
onMounted(() => model?.refresh());
</script>
<template>
  <section v-if="model" class="object-pins" aria-label="常用项目">
    <div class="pin-head">
      <strong>常用入口</strong>
      <button
        v-for="item in model.pinned.value"
        :key="item.id"
        type="button"
        class="target-chip"
        :title="item.detail + ' · ' + item.title"
        @click="emit('navigate');model.open(item.destination)"
      >
        <Icon name="folder" :size="16" /><span>{{ item.title }}</span>
      </button>
      <button
        type="button"
        class="manage-targets"
        :aria-expanded="managing"
        @click="managing = !managing"
      >
        <Icon :name="managing ? 'close' : 'plus'" :size="16" />{{
          managing ? '收起管理' : '固定项目'
        }}
      </button>
    </div>
    <div v-if="managing" class="pin-catalog">
      <input
        type="search"
        placeholder="搜索项目"
        aria-label="筛选可固定的入口"
        v-model="filter"
      />
      <p v-if="model.error.value">
        {{ model.error.value }} <button type="button" @click="model.refresh">重试</button>
      </p>
      <p v-else-if="!catalog.length">
        {{
          model.loading.value
            ? '读取中…'
            : filter
              ? '未找到匹配的入口'
              : '创建项目后，可在这里固定。'
        }}
      </p>
      <button
        v-for="item in catalog.slice(0, shown)"
        :key="item.id"
        type="button"
        class="target-row"
        :aria-pressed="model.ids.value.includes(item.id)"
        @click="model.toggle(item)"
      >
        <span
          ><b>{{ item.title }}</b
          ><small>{{ item.kind }} · {{ item.detail }}</small></span
        >
        <span>{{ model.ids.value.includes(item.id) ? '取消固定' : '固定' }}</span>
      </button>
      <button type="button" v-if="catalog.length > shown" @click="shown += 20">更多入口</button>
      <button type="button" v-if="model.missing.value && !model.error.value" @click="model.clean">
        清除 {{ model.missing.value }} 个不可用的入口
      </button>
    </div>
  </section>
</template>
<style scoped>
.object-pins {
  color: var(--text);
  margin: 12px 0 20px;
  min-width: 0;
}
.object-pins .pin-head,
.object-pins button {
  display: flex;
  align-items: center;
  gap: 7px;
  flex-wrap: wrap;
}
.object-pins button {
  padding: 7px 11px;
  min-height: 40px;
  max-width: 100%;
  background: var(--panel);
  border: 1px solid var(--border);
  border-radius: 9px;
  font-size: 14px;
  cursor: pointer;
  color: var(--text);
}
.object-pins .manage-targets {
  background: none;
  color: var(--blue);
  border-style: dashed;
}
.object-pins .target-chip {
  flex-wrap: nowrap;
  max-width: min(230px, 100%);
}
.object-pins .target-chip span {
  white-space: nowrap;
  overflow: hidden;
  text-overflow: ellipsis;
}
.object-pins button:hover,
.object-pins .target-row[aria-pressed='true'] {
  color: var(--blue);
  background: var(--blue-soft);
}
.pin-catalog {
  border: 1px solid var(--border);
  background: var(--panel);
  border-radius: 12px;
  margin-top: 9px;
  max-height: 48dvh;
  overflow: auto;
  padding: 12px;
  overscroll-behavior: contain;
}
.pin-catalog input[type='search'] {
  background: var(--surface);
  color: inherit;
  border-radius: 8px;
  border: 1px solid var(--ui-field-line);
  font: inherit;
  font-size: 16px;
  padding: 10px;
  width: 100%;
  margin-bottom: 6px;
}
.object-pins .target-row {
  width: 100%;
  justify-content: space-between;
  text-align: start;
  border: 0;
  border-bottom: 1px solid var(--border);
  margin-top: 4px;
}
.target-row span:first-child {
  min-width: 90px;
  flex: 1;
  overflow-wrap: anywhere;
}
.target-row small {
  display: block;
  color: var(--muted);
}
</style>
