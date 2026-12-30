<script setup lang="ts">
import Icon from '../Icon.vue';
import { computed, onBeforeUnmount, ref, watch } from 'vue';
import { Button as AButton, Select as ASelect, Switch as ASwitch } from 'ant-design-vue';
import { editorSettingsDraft as draft, editorPreferencesPersisted, hasUnsavedEditorSettings, discardEditorSettingsDraft, setEditorPreferences } from '../../preferences';
import { documentEditorEnabled } from '../../editor/compatibility';
import SettingsTabs from './SettingsTabs.vue';
import SettingsActionCard from './SettingsActionCard.vue';
import SettingsOverlay from './SettingsOverlay.vue';
const documentEditingEnabled = documentEditorEnabled();
const emit = defineEmits<{ 'preferences-changed': [] }>();
const notice = ref('');
const shortcutsOpen = ref(false);
const tabs = [{ key: 'editing', label: '编辑行为' }, { key: 'reading', label: '阅读外观' }] as const;
const activeTab = ref<(typeof tabs)[number]['key']>('editing');
const shortcuts = [
  ['搜索知识库', 'Ctrl / ⌘ + Shift + F'],
  ['选择搜索结果', '↑ / ↓'],
  ['打开搜索结果', 'Enter'],
  ['查找当前笔记', 'Ctrl / ⌘ + F'],
  ['保存笔记', 'Ctrl / ⌘ + S'],
  ['撤销', 'Ctrl / ⌘ + Z'],
  ['重做', 'Ctrl / ⌘ + Shift + Z'],
  ['加粗', 'Ctrl / ⌘ + B'],
  ['斜体', 'Ctrl / ⌘ + I'],
  ['插入或编辑链接', 'Ctrl / ⌘ + K'],
  ['关闭弹层', 'Esc'],
];
const appearanceQuery =
  typeof matchMedia === 'undefined' ? undefined : matchMedia('(prefers-color-scheme: dark)');
const systemDark = ref(appearanceQuery?.matches || false);
function updateSystemAppearance(event: MediaQueryListEvent) {
  systemDark.value = event.matches;
}
appearanceQuery?.addEventListener('change', updateSystemAppearance);
onBeforeUnmount(() => appearanceQuery?.removeEventListener('change', updateSystemAppearance));
const previewTheme = computed(() =>
  draft.theme === 'system' ? (systemDark.value ? 'dark' : 'light') : draft.theme,
);
const dirty = computed(hasUnsavedEditorSettings);
const readingLabels = { comfortable: '舒适宽度', wide: '宽屏阅读', full: '铺满区域' };
const previewWidth = computed(
  () => ({ comfortable: '78%', wide: '92%', full: '100%' })[draft.readingWidth],
);
const sample =
  '把今天的想法记下来，让原文、链接和附件留在一起。调整显示方式，为下一次阅读留出舒服的空间。';
watch(
  draft,
  () => {
    notice.value = '';
  },
  { flush: 'sync' },
);
function cancel() {
  discardEditorSettingsDraft();
  notice.value = '已取消未保存的更改';
}

watch(() => draft.editorKind, (kind) => {
  if (documentEditingEnabled && kind === 'document' && draft.mode === 'split') draft.mode = 'edit';
}, { flush: 'sync' });
function save() {
  const persisted = setEditorPreferences({
    ...draft,
    ...(!documentEditingEnabled && draft.mode === 'split' ? { editorKind: 'source' as const } : {}),
  });
  discardEditorSettingsDraft();
  notice.value = persisted ? '编辑器偏好已保存' : '偏好已应用到当前页面。浏览器存储不可用，刷新后需要重新设置。';
  emit('preferences-changed');
}
function reset() {
  Object.assign(draft, {
    editorKind: 'document',
    mode: 'edit',
    autoSaveSeconds: 0,
    homeToday: false,
    wrap: true,
    lineNumbers: false,
    fontSize: 15,
    readingWidth: 'comfortable',
    theme: 'light',
  });
  notice.value = '默认设置已载入预览，点击保存后生效。';
}
</script>
<template>
  <div class="settings-stack">
    <section class="settings-card">
      <h2 class="settings-section-title"><Icon name="file" :size="18" />编辑与阅读</h2>
      <p class="settings-muted">
        偏好保存在当前账户使用的这台浏览器中。
      </p>
      <div class="editor-settings-toolbar">
        <div class="settings-actions" role="group" aria-label="编辑器偏好操作">
          <AButton type="primary" html-type="submit" form="editor-preferences-form"
            ><template #icon><Icon class="settings-button-icon" name="save" :size="15" /></template
            >保存偏好</AButton
          ><AButton :disabled="!dirty" @click="cancel">取消更改</AButton
          ><AButton @click="reset"
            ><template #icon
              ><Icon class="settings-button-icon" name="refresh" :size="15" /></template
            >恢复默认设置</AButton
          >
        </div>
        <p class="editor-settings-status" role="status">
          <span :class="notice && !dirty && editorPreferencesPersisted ? 'settings-success' : 'settings-muted'">{{
            notice || (dirty ? '有未保存的更改' : editorPreferencesPersisted ? '当前偏好已保存' : '当前偏好仅在此页面生效')
          }}</span>
        </p>
      </div>
      <form id="editor-preferences-form" @submit.prevent="save" @change="notice = ''">
        <SettingsTabs v-model="activeTab" :tabs="tabs" label="编辑偏好选项">
          <template #default="{ tab }">
          <template v-if="tab.key === 'editing'">
        <div v-if="documentEditingEnabled" class="settings-row">
          <div>
            <label for="pref-editor-kind">默认编辑方式</label>
            <p class="settings-muted">文档编辑直接排版，Markdown 源码适合精确编辑。</p>
          </div>
          <ASelect
            id="pref-editor-kind"
            aria-label="默认编辑方式"
            v-model:value="draft.editorKind"
            :options="[
              { label: '文档编辑', value: 'document' },
              { label: 'Markdown 源码', value: 'source' },
            ]"
            style="min-width: 150px"
          />
        </div>
        <div class="settings-row">
          <div>
            <label for="pref-mode">默认打开方式</label>
            <p class="settings-muted">新打开笔记时使用的视图。</p>
          </div>
          <ASelect
            id="pref-mode"
            aria-label="默认打开方式"
            v-model:value="draft.mode"
            :options="[
              { label: '编辑', value: 'edit' },
              { label: '预览', value: 'preview' },
              {
                label: documentEditingEnabled ? '源码与预览分屏' : '分屏',
                value: 'split',
                disabled: documentEditingEnabled && draft.editorKind === 'document',
              },
            ]"
            style="min-width: 150px"
          />
        </div>
        <div class="settings-row">
          <div>
            <label for="pref-saving">自动保存原文</label>
            <p class="settings-muted">普通笔记停止输入后保存到服务器。已分享的内容也会更新。</p>
          </div>
          <ASelect id="pref-saving" aria-label="自动保存原文" v-model:value="draft.autoSaveSeconds" :options="[0,5,15,30,60].map(value=>({value,label:value?value+' 秒':'关闭'}))" style="min-width: 110px" />
        </div>
        <div class="settings-row settings-row-switch">
          <div>
            <label for="pref-wrap">自动换行</label>
            <p class="settings-muted">Markdown 源码中的长段落随编辑区域宽度换行。</p>
          </div>
          <ASwitch id="pref-wrap" aria-label="自动换行" v-model:checked="draft.wrap" />
        </div>
        <div class="settings-row settings-row-switch">
          <div>
            <label for="pref-lines">显示行号</label>
            <p class="settings-muted">在 Markdown 源码中显示行号，便于定位原文段落。</p>
          </div>
          <ASwitch id="pref-lines" aria-label="显示行号" v-model:checked="draft.lineNumbers" />
        </div>
        <div class="settings-row settings-row-switch">
          <div>
            <label for="pref-today">首页显示今日待办</label>
            <p class="settings-muted">在知识库首页显示 To Doo 今天的待办数量，点击可打开任务列表。</p>
          </div>
          <ASwitch id="pref-today" aria-label="首页显示今日待办" v-model:checked="draft.homeToday" />
        </div>
          </template>
          <template v-else>
        <div class="settings-row">
          <label for="pref-size">文字大小</label
          ><ASelect
            id="pref-size"
            aria-label="文字大小"
            v-model:value="draft.fontSize"
            :options="[14, 15, 16, 18, 20].map((value) => ({ label: value + ' px', value }))"
            style="min-width: 150px"
          />
        </div>
        <div class="settings-row">
          <label for="pref-width">阅读宽度</label
          ><ASelect
            id="pref-width"
            aria-label="阅读宽度"
            v-model:value="draft.readingWidth"
            :options="[
              { label: '舒适', value: 'comfortable' },
              { label: '宽屏', value: 'wide' },
              { label: '铺满', value: 'full' },
            ]"
            style="min-width: 150px"
          />
        </div>
        <div class="settings-row">
          <label for="pref-theme">外观</label
          ><ASelect
            id="pref-theme"
            aria-label="外观"
            v-model:value="draft.theme"
            :options="[
              { label: '跟随系统', value: 'system' },
              { label: '浅色', value: 'light' },
              { label: '深色', value: 'dark' },
            ]"
            style="min-width: 150px"
          />
        </div>
        <details class="editor-preview-details">
          <summary>显示预览</summary>
          <section
            class="editor-preview"
            aria-label="编辑器显示预览"
            :data-preview-theme="previewTheme"
          >
            <div class="preview-toolbar">
              <strong>显示预览</strong
              ><span
                >{{ readingLabels[draft.readingWidth] }} · {{ draft.fontSize }} px ·
                {{ previewTheme === 'dark' ? '深色' : '浅色' }}</span
              >
            </div>
            <p class="preview-caption">预览为缩略示意；点击「保存偏好」后应用到笔记。</p>
            <div
              class="preview-view"
              :class="{ 'preview-split': draft.mode === 'split' }"
              :style="{ fontSize: draft.fontSize + 'px' }"
            >
              <div v-if="draft.mode !== 'preview'" class="preview-pane preview-source">
                <div class="preview-source-line">
                  <span v-if="draft.lineNumbers" class="preview-line-number" aria-hidden="true"
                    >1</span
                  ><code># 阅读与记录</code>
                </div>
                <div class="preview-source-line">
                  <span v-if="draft.lineNumbers" class="preview-line-number" aria-hidden="true"
                    >2</span
                  ><code
                    :style="{
                      whiteSpace: draft.wrap ? 'pre-wrap' : 'pre',
                      overflowWrap: draft.wrap ? 'anywhere' : 'normal',
                    }"
                    >{{ sample }}</code
                  >
                </div>
              </div>
              <div v-if="draft.mode !== 'edit'" class="preview-pane preview-reading">
                <div :style="{ width: previewWidth }" class="preview-reading-page">
                  <div class="preview-title">阅读与记录</div>
                  <p>{{ sample }}</p>
                </div>
              </div>
            </div>
            <p v-if="draft.mode === 'edit'" class="preview-caption">
              阅读宽度：{{ readingLabels[draft.readingWidth] }}，在预览或分屏视图中查看效果。
            </p>
          </section>
        </details>
          </template>
          </template>
        </SettingsTabs>
      </form>
    </section>
    <SettingsActionCard
      title="键盘操作"
      description="查看常用快捷键，让编辑和浏览更顺手。"
      icon="keyboard"
      action-label="查看快捷键"
      @open="shortcutsOpen = true"
    />
    <SettingsOverlay
      v-model:show="shortcutsOpen"
      title="键盘操作"
      description="Ctrl 用于 Windows 和 Linux，⌘ 用于 macOS。"
      icon="keyboard"
    >
      <dl class="settings-shortcuts">
        <div v-for="[label, keys] in shortcuts" :key="label">
          <dt>{{ label }}</dt>
          <dd>
            <kbd>{{ keys }}</kbd>
          </dd>
        </div>
      </dl>
      <p class="settings-muted">自动保存默认关闭，离开前请留意保存状态。</p>
      <template #footer="{ close }"
        ><AButton type="primary" @click="close"
          ><template #icon><Icon class="settings-button-icon" name="check" :size="15" /></template
          >完成</AButton
        ></template
      >
    </SettingsOverlay>
  </div>
</template>

<style scoped>
.editor-settings-toolbar {
  position: sticky;
  top: var(--settings-sticky-top, 0px);
  z-index: 2;
  padding: 10px 0;
  border-bottom: 1px solid var(--border);
  background: var(--panel);
}
.settings-workspace .editor-settings-toolbar .settings-actions {
  gap: 8px;
  margin-top: 0;
}
.settings-workspace .editor-settings-status {
  min-height: 22px;
  margin: 6px 0 0;
}
.editor-preview-details > summary {
  width: fit-content;
}
.settings-row :deep(input),
.settings-row :deep(button),
.editor-preview-details > summary {
  scroll-margin-top: calc(var(--settings-sticky-top, 0px) + 148px);
  scroll-margin-bottom: 16px;
}
@media (max-width: 600px) {
  .editor-settings-toolbar .ant-btn {
    padding-inline: 8px;
    font-size: 13px;
  }
}
.editor-preview {
  --preview-bg: #fff;
  --preview-text: #272b3a;
  --preview-muted: #657084;
  --preview-border: #e6e9f1;
  --preview-toolbar: #f7f8fa;
  border: 1px solid var(--preview-border);
  border-radius: var(--ui-radius, 8px);
  overflow: hidden;
  background: var(--preview-bg);
  color: var(--preview-text);
  margin-top: 10px;
}
.editor-preview[data-preview-theme='dark'] {
  --preview-bg: #1b1e29;
  --preview-text: #e5e8f0;
  --preview-muted: #a1a9bb;
  --preview-border: #323746;
  --preview-toolbar: #252937;
}
.preview-toolbar {
  display: flex;
  align-items: center;
  justify-content: space-between;
  gap: 8px;
  padding: 10px 13px;
  background: var(--preview-toolbar);
  font-size: 12px;
  flex-wrap: wrap;
}
.preview-toolbar strong {
  font-weight: 500;
}
.preview-toolbar span {
  color: var(--preview-muted);
  font-size: 11px;
}
.settings-workspace .preview-caption {
  color: var(--preview-muted);
  font-size: 11px;
  line-height: 1.7;
  margin: 10px 13px;
}
.preview-view {
  display: grid;
  min-width: 0;
  line-height: 1.75;
}
.preview-split {
  grid-template-columns: minmax(0, 1fr) minmax(0, 1fr);
}
.preview-pane {
  padding: 14px;
  min-width: 0;
}
.preview-source {
  overflow-x: auto;
  min-height: 115px;
}
.preview-split .preview-source {
  border-right: 1px solid var(--preview-border);
}
.preview-source-line {
  display: flex;
  align-items: baseline;
  gap: 12px;
}
.preview-source-line code {
  font-size: inherit;
  font-family: ui-monospace, SFMono-Regular, Consolas, monospace;
  display: block;
  min-width: 0;
}
.preview-line-number {
  flex-shrink: 0;
  width: 14px;
  color: var(--preview-muted);
  font-size: 0.8em;
  text-align: right;
  user-select: none;
}
.preview-reading-page {
  margin: 0 auto;
  min-width: 0;
}
.preview-title {
  font-size: 1.3em;
  font-weight: 600;
  line-height: 1.5;
}
.settings-workspace .preview-reading-page p {
  font-size: inherit;
  line-height: 1.75;
  margin: 8px 0;
}
.preview-reading {
  background: var(--preview-bg);
}
@media (max-width: 430px) {
  .preview-split {
    grid-template-columns: minmax(0, 1fr);
  }
  .preview-split .preview-source {
    border-right: 0;
    border-bottom: 1px solid var(--preview-border);
  }
  .preview-pane {
    padding: 12px;
  }
}
</style>
