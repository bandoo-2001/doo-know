<script setup lang="ts">
import { nextTick, ref, watch } from 'vue';
import { Modal as AModal, Button as AButton, Input as AInput } from 'ant-design-vue';
import {
  railEditorOpen,
  railRevision,
  saveDesktopRail,
  resetDesktopRail,
  syncDesktopRail,
  canUndoRail,
  undoDesktopRail,
} from '../app-shortcuts';
import type { WorkspaceMainMenuItem } from '../workspace-main-menu';
import { useRowDrag } from '../row-drag';
import Icon from './Icon.vue';

const props = defineProps<{ items: readonly WorkspaceMainMenuItem[] }>();
const emit = defineEmits<{ unsaved: [] }>();
const entries = ref<WorkspaceMainMenuItem[]>([]);
const panel = ref<HTMLElement>();
const stale = ref(false);
let revision = 0;
function reload() {
  entries.value = props.items.map((item) => ({ ...item }));
  stale.value = false;
  revision = railRevision.value;
}
reload();
watch([railRevision, () => props.items.map((item) => item.id).join('\n')], () => {
  if (railEditorOpen.value) stale.value = true;
});
function finish(action: 'save' | 'reset' | 'undo') {
  syncDesktopRail();
  if (stale.value || revision !== railRevision.value) {
    stale.value = true;
    return;
  }
  const groups = Object.fromEntries(
    entries.value.filter((item) => item.divider).map((item) => [item.id, item.label.trim()]),
  );
  const saved =
    action === 'undo'
      ? undoDesktopRail()
      : action === 'reset'
        ? resetDesktopRail()
        : saveDesktopRail(
            entries.value.map((item) => item.id),
            groups,
          );
  if (!saved) emit('unsaved');
  railEditorOpen.value = false;
}
function add(named: boolean) {
  const id = 'divider-' + crypto.randomUUID();
  entries.value.push({ id, divider: true, label: named ? '新分组' : '', icon: '' });
  void nextTick(() => {
    const last = panel.value?.lastElementChild;
    last?.scrollIntoView({ block: 'nearest' });
    const field = last?.querySelector('input');
    field?.focus();
    field?.select();
  });
}
function move(index: number, to: number) {
  if (to < 0 || to >= entries.value.length || index === to) return;
  const entry = entries.value.splice(index, 1)[0];
  entries.value.splice(to, 0, entry);
  void nextTick(() => panel.value?.children[to]?.scrollIntoView({ block: 'nearest' }));
}
type Drop = { kind: 'before' | 'after'; index: number };
const start = useRowDrag<Drop>();
function drag(event: PointerEvent, index: number) {
  const row = event.currentTarget as HTMLElement;
  if ((event.target as Element).closest('input,button')) return;
  start(event, row, {
    enabled: () => !stale.value && railEditorOpen.value,
    targets: '.rail-editor-row',
    scroller: '.rail-editor-list',
    marker: 'railDrop',
    hintClass: 'rail-drag-hint',
    resolve(node, ratio) {
      const target = Number(node.dataset.index);
      if (target === index) return;
      const after = Math.abs(ratio - 0.5) < 0.1 ? index < target : ratio > 0.5;
      return {
        kind: after ? 'after' : 'before',
        index: target + Number(after) - Number(index < target),
      };
    },
    describe: () => entries.value[index]?.label || '分隔线',
    apply: (drop) => move(index, drop.index),
  });
}
</script>
<template>
  <AModal
    :open="true"
    title="自定义侧栏"
    :width="460"
    centered
    :footer="null"
    @cancel="railEditorOpen = false"
  >
    <div class="rail-editor">
      <p>拖动调整顺序。分组名称留空时只显示横线。</p>
      <div ref="panel" class="rail-editor-list">
        <div
          v-for="(item, index) in entries"
          :key="item.id"
          class="rail-editor-row"
          :class="{ divider: item.divider }"
          :data-index="index"
          @pointerdown="drag($event, index)"
        >
          <span class="row-drag-icon" aria-hidden="true">⠿</span>
          <template v-if="item.divider">
            <AInput
              v-model:value="item.label"
              :maxlength="12"
              :aria-label="'分组名称 ' + (index + 1)"
              placeholder="分隔线"
            />
            <AButton
              type="text"
              danger
              :aria-label="'删除' + (item.label || '分隔线')"
              @click="entries.splice(index, 1)"
            >
              <Icon name="close" :size="16" />
            </AButton>
          </template>
          <template v-else
            ><Icon :name="item.icon" :size="17" /><span class="entry-name">{{
              item.title || item.label
            }}</span></template
          >
          <AButton
            type="text"
            :disabled="index === 0"
            :aria-label="'上移' + (item.label || '分隔线')"
            @click="move(index, index - 1)"
            >↑</AButton
          >
          <AButton
            type="text"
            :disabled="index === entries.length - 1"
            :aria-label="'下移' + (item.label || '分隔线')"
            @click="move(index, index + 1)"
            >↓</AButton
          >
        </div>
      </div>
      <div class="rail-editor-actions">
        <AButton @click="add(true)">＋ 新建分组</AButton>
        <AButton @click="add(false)">添加分隔线</AButton>
      </div>
      <p v-if="stale" role="status">
        侧栏已在别处更新。<AButton type="link" @click="reload">载入最新布局</AButton>
      </p>
      <footer class="rail-editor-actions">
        <AButton
          type="text"
          :disabled="stale"
          title="保留固定入口，恢复默认分组与排序"
          @click="finish('reset')"
          >恢复默认</AButton
        >
        <AButton v-if="canUndoRail" type="text" :disabled="stale" @click="finish('undo')"
          >撤销上次调整</AButton
        >
        <AButton style="margin-inline-start: auto" @click="railEditorOpen = false">取消</AButton>
        <AButton type="primary" :disabled="stale" @click="finish('save')">保存</AButton>
      </footer>
    </div>
  </AModal>
</template>
<style scoped>
.rail-editor p {
  margin: 0 0 12px;
  color: var(--muted);
  font-size: 13px;
}
.rail-editor-list {
  max-height: min(48dvh, 490px);
  overflow-y: auto;
  overscroll-behavior: contain;
  scrollbar-width: thin;
}
.rail-editor-row {
  display: flex;
  align-items: center;
  gap: 8px;
  min-height: 41px;
  padding: 3px 6px;
  cursor: grab;
  border-radius: 7px;
}
.rail-editor-row:hover {
  background: var(--surface);
}
.rail-editor-row.divider {
  background: var(--blue-soft);
  margin: 4px 0;
}
.rail-editor-row .row-drag-icon {
  color: var(--muted);
  font-size: 18px;
  padding-inline: 5px;
  user-select: none;
}
.rail-editor-row .entry-name,
.rail-editor-row .ant-input {
  flex: 1;
  min-width: 0;
  text-overflow: ellipsis;
  overflow: hidden;
  white-space: nowrap;
}
.rail-editor-row .ant-btn {
  padding: 0;
  min-width: 32px;
  font-size: 16px;
}
.rail-editor-row[data-rail-drop='before'] {
  box-shadow: inset 0 2px var(--blue);
}
.rail-editor-row[data-rail-drop='after'] {
  box-shadow: inset 0 -2px var(--blue);
}
.rail-editor-actions {
  display: flex;
  align-items: center;
  flex-wrap: wrap;
  gap: 6px;
  margin-top: 12px;
}
.rail-editor-actions .ant-btn {
  padding-inline: 9px;
}
.rail-editor footer {
  padding-top: 14px;
  border-top: 1px solid var(--border);
}
</style>
