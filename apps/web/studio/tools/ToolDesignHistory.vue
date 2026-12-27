<script setup lang="ts">
import { computed, ref, onBeforeUnmount } from 'vue';
import { api } from '../../api';
import Icon from '../../components/Icon.vue';
import type { ToolHistory, ToolDisplay } from '../../../../shared/tool-presentation';
import type { ToolMeasure, ToolChart } from '../../../../shared/personal-tools';

const props = defineProps<{ scope: string; blocked: boolean }>();
const emit = defineEmits<{ restored: [id: string] }>();
const dialog = ref<HTMLDialogElement>(),
  data = ref<ToolHistory>(),
  id = ref(''),
  choice = ref(''),
  pending = ref(false),
  problem = ref(''),
  confirming = ref(false),
  styleOnly = ref(false);
const current = computed(() => data.value?.items.find((i) => i.id === choice.value));
let active = true;
onBeforeUnmount(() => (active = false));
async function show(app: string) {
  if (pending.value) return;
  id.value = app;
  confirming.value = false;
  problem.value = '';
  data.value = undefined;
  pending.value = true;
  if (!dialog.value?.open) dialog.value?.showModal();
  try {
    const response = await api<ToolHistory>(
      '/api/studio/tools/' + encodeURIComponent(app) + '/designs',
    );
    if (response.scope !== props.scope) throw Error('知识库已变更，请重新打开工具');
    data.value = response;
    pick(response.items[0]?.id || '');
  } catch (e) {
    problem.value = (e as Error).message;
  } finally {
    pending.value = false;
  }
}
function pick(key: string) {
  choice.value = key;
  confirming.value = false;
  styleOnly.value = !!current.value?.incompatible;
}
function measure(m: ToolMeasure | ToolChart) {
  return [
    m.title,
    'type' in m ? [m.type, m.group, m.period].join(' · ') : '',
    m.operation + ' ' + m.value,
    m.unit,
    m.where ? m.where.field + ' = ' + m.where.equals : '',
  ]
    .filter(Boolean)
    .join(' · ');
}
function summaries(d: ToolDisplay) {
  const p = d.profile;
  return [
    {
      label: '展示',
      lines: [p.layout + ' · ' + p.theme + ' · ' + p.icon, p.description || '未填简介'],
    },
    { label: '记录标题', lines: [p.primary] },
    {
      label: '字段',
      lines: d.fields.map((f) => f.name + ' · ' + f.kind + (f.required ? ' · 必填' : '')),
    },
    { label: '指标', lines: p.metrics.map(measure) },
    { label: '图表', lines: p.charts.map(measure) },
  ];
}
const diff = computed(() => {
  if (!current.value || !data.value) return [];
  const a = summaries(current.value.display),
    b = summaries(data.value.current);
  return a.map((item, i) => ({
    ...item,
    now: b[i].lines,
    changed: JSON.stringify(item.lines) !== JSON.stringify(b[i].lines),
  }));
});
const noDifference = computed(
  () =>
    !diff.value.some(
      (section) =>
        section.changed &&
        section.label !== '字段' &&
        (!styleOnly.value || section.label === '展示'),
    ),
);
async function restore() {
  const before = data.value,
    entry = current.value;
  if (
    !before ||
    !entry ||
    !confirming.value ||
    pending.value ||
    props.blocked ||
    noDifference.value
  )
    return;
  pending.value = true;
  problem.value = '';
  try {
    await api('/api/studio/tools/' + encodeURIComponent(id.value) + '/designs/restore', 'POST', {
      scope: before.scope,
      version: before.version,
      revision: before.revision,
      id: entry.id,
      styleOnly: styleOnly.value,
    });
    if (active) {
      dialog.value?.close();
      emit('restored', id.value);
    }
  } catch (e) {
    problem.value = (e as Error).message;
    confirming.value = false;
  } finally {
    pending.value = false;
  }
}
defineExpose({ show, isSaving: () => pending.value && confirming.value });
</script>
<template>
  <dialog
    ref="dialog"
    class="tool-history"
    aria-label="工具设计历史"
    @cancel="pending && confirming && $event.preventDefault()"
  >
    <header>
      <div>
        <h3>设计历史</h3>
        <small>{{ data?.current.title }} · 仅保留最近 30 份历史设计</small>
      </div>
      <button
        type="button"
        aria-label="关闭设计历史"
        @click="dialog?.close()"
        :disabled="pending && confirming"
      >
        <Icon name="close" :size="16" />
      </button>
    </header>
    <p v-if="problem" role="alert">{{ problem }} <button @click="show(id)">重新读取</button></p>
    <p v-if="pending && !data" role="status">正在读取历史…</p>
    <p v-if="data && !data.items.length" class="empty">
      当前只有一份设计。下次保存调整后可在这里对比。
    </p>
    <template v-if="data && current">
      <select
        aria-label="选择历史设计"
        :value="choice"
        @change="pick(($event.target as HTMLSelectElement).value)"
        :disabled="pending"
      >
        <option v-for="entry in data.items" :key="entry.id" :value="entry.id">
          {{ new Date(entry.at).toLocaleString('zh-CN') }} · {{ entry.source }} ·
          {{ entry.version }}.{{ entry.revision }}
        </option>
      </select>
      <div v-for="part in diff" class="compare" :key="part.label">
        <h4>{{ part.label }} <small v-if="part.changed">有变化</small></h4>
        <section>
          <b>历史 {{ current.version }}.{{ current.revision }}</b>
          <div v-for="(line, i) in part.lines" :key="i" :class="{ changed: line !== part.now[i] }">
            {{ line }}
          </div>
          <span v-if="!part.lines.length">无</span>
        </section>
        <section>
          <b>当前 {{ data.version }}.{{ data.revision }}</b>
          <div v-for="(line, i) in part.now" :key="i" :class="{ changed: line !== part.lines[i] }">
            {{ line }}
          </div>
          <span v-if="!part.now.length">无</span>
        </section>
      </div>
      <footer>
        <p v-if="current.incompatible" role="status">{{ current.incompatible }}。仅可恢复外观。</p>
        <p v-if="blocked">请先处理未保存的编辑或草稿。</p>
        <p v-else-if="confirming">
          确认将历史版本 {{ current.version }}.{{ current.revision }} 的{{
            styleOnly ? '布局、主题、图标和简介' : '展示、标题列、指标和图表'
          }}作为新设计保存？
        </p>
        <p v-else-if="noDifference">所选范围没有可恢复的变化。</p>
        <small>不改动工具名称、数据表字段和记录，不恢复历史表单、脚本、流程或授权。</small>
        <div class="buttons">
          <template v-if="!confirming">
            <label
              ><input
                type="checkbox"
                v-model="styleOnly"
                :disabled="!!current.incompatible"
              />仅恢复外观</label
            >
            <button
              class="accent"
              type="button"
              @click="confirming = true"
              :disabled="pending || blocked || noDifference"
            >
              恢复此设计
            </button>
          </template>
          <template v-else>
            <button type="button" @click="confirming = false" :disabled="pending">取消</button>
            <button
              class="accent"
              type="button"
              @click="restore"
              :disabled="pending || blocked || noDifference"
            >
              确认恢复
            </button>
          </template>
        </div>
      </footer>
    </template>
  </dialog>
</template>
<style scoped>
.tool-history {
  margin: auto;
  max-height: 85dvh;
  overscroll-behavior: contain;
  padding: 0 var(--ui-pad);
  width: min(740px, calc(100vw - 24px));
  background: var(--panel);
  color: var(--text);
  border: 1px solid var(--border);
  border-radius: var(--ui-panel-radius);
  overflow-wrap: anywhere;
}
.tool-history::backdrop {
  background: rgb(0 0 0 / 28%);
}
.tool-history header,
.tool-history .buttons,
.tool-history label {
  display: flex;
  align-items: center;
  justify-content: space-between;
  gap: 10px;
  flex-wrap: wrap;
}
.tool-history header,
.tool-history footer {
  position: sticky;
  background: var(--panel);
  padding: 12px 0;
  z-index: 1;
}
.tool-history header {
  top: 0;
}
.tool-history footer {
  bottom: 0;
  border-top: 1px solid var(--border);
}
.tool-history .buttons {
  margin-top: 10px;
}
.tool-history h3,
.tool-history h4,
.tool-history p {
  margin: 0;
}
.tool-history select {
  width: 100%;
  font-size: 14px;
}
.tool-history small,
.tool-history b {
  font-size: 13px;
  color: var(--muted);
}
.tool-history .empty {
  padding: 20px 0;
}
.tool-history .compare {
  display: grid;
  grid-template-columns: repeat(2, minmax(0, 1fr));
  gap: 8px;
  margin: 14px 0;
  font-size: 14px;
}
.compare h4 {
  grid-column: 1/-1;
}
.tool-history .compare h4 small,
.compare .changed {
  color: var(--blue);
}
.compare section {
  border-radius: 10px;
  background: var(--surface);
  padding: 10px;
}
.compare b {
  display: block;
  margin-bottom: 4px;
}
@media (max-width: 520px) {
  .tool-history .compare {
    grid-template-columns: 1fr;
  }
  .tool-history :is(button, label) {
    min-height: 44px;
  }
  .tool-history header {
    position: static;
  }
  .tool-history footer {
    position: static;
  }
}
@media (max-height: 500px) {
  .tool-history footer,
  .tool-history header {
    position: static;
  }
}
</style>
