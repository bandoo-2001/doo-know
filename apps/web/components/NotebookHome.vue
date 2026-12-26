<script setup lang="ts">
import { computed, ref } from 'vue';
import { Button as AButton } from 'ant-design-vue';
import { useIntervalFn } from '@vueuse/core';
import type { TreeEntry } from '../../../shared/contracts';
import type { CollectionKind } from '../../../shared/collection-contracts';
import { newestEntries, noteDate } from '../notebook-home';
import Icon from './Icon.vue';
import LakeScene from './LakeScene.vue';
import AiHome from './ai/AiHome.vue';
import type { AiLaunch } from '../../../shared/ai-contracts';

const props = defineProps<{
  entries: TreeEntry[];
  roots: TreeEntry[];
  favorites: string[];
  quickBusy: boolean;
  uploading: boolean;
  favoriteBusy: boolean;
}>();
const emit = defineEmits<{
  select: [entry: TreeEntry];
  favorite: [id: string];
  collection: [kind: CollectionKind];
  create: [type: 'folder' | 'note'];
  quick: [];
  upload: [];
  import: [];
  ask: [request: AiLaunch];
}>();

const now = ref(new Date());
useIntervalFn(() => (now.value = new Date()), 60000);
const kind = ref<CollectionKind>('recent');
const showAllFolders = ref(false);
const roots = computed(() => props.roots.filter((entry) => entry.type === 'folder'));
const folders = computed(() => (showAllFolders.value ? roots.value : roots.value.slice(0, 4)));
const folderCount = computed(() => props.entries.filter((entry) => entry.type === 'folder').length);
const notes = computed(() => props.entries.filter((entry) => entry.type === 'note' && entry.id));
const favorites = computed(() => new Set(props.favorites));
const visibleNotes = computed(() =>
  newestEntries(
    kind.value === 'recent'
      ? notes.value
      : notes.value.filter((entry) => favorites.value.has(entry.id!)),
    6,
  ),
);
function parent(path: string) {
  return path.split('/').slice(0, -1).join(' / ') || '根目录';
}
</script>

<template>
  <div class="notebook-home">
    <header class="home-cover">
      <div class="home-landscape"><LakeScene /></div>
      <div class="home-title">
        <h1>我的知识库</h1>
        <p>{{ notes.length }} 篇笔记<span>·</span>{{ folderCount }} 个文件夹</p>
      </div>
      <div class="home-actions">
        <AButton
          type="primary"
          :loading="quickBusy"
          :disabled="quickBusy"
          aria-label="快速记录"
          title="在 00-Inbox 中新建笔记"
          @click="emit('quick')"
        >
          <template #icon><Icon name="write" :size="17" /></template>快速记录
        </AButton>
        <AButton :disabled="uploading" @click="emit('upload')">
          <template #icon><Icon name="upload" :size="17" /></template>上传文件
        </AButton>
        <AButton aria-label="导入 Markdown" @click="emit('import')">
          <template #icon><Icon name="file" :size="17" /></template>导入<span class="import-format">
            Markdown</span
          >
        </AButton>
      </div>
    </header>
    <AiHome :entries="entries" @launch="emit('ask', $event)" />

    <section v-if="roots.length" class="home-folders" aria-label="根目录中的文件夹">
      <div class="home-section-head">
        <h2>文件夹</h2>
        <button
          class="home-icon-button"
          type="button"
          aria-label="在根目录新建文件夹"
          title="在根目录新建文件夹"
          @click="emit('create', 'folder')"
        >
          <Icon name="plus" :size="18" />
        </button>
        <button
          v-if="roots.length > 4"
          class="home-link"
          type="button"
          :aria-expanded="showAllFolders"
          @click="showAllFolders = !showAllFolders"
        >
          {{ showAllFolders ? '收起' : '展开全部 (' + roots.length + ')'
          }}<Icon name="chevron" :size="14" />
        </button>
      </div>
      <div class="home-folder-grid">
        <button
          v-for="folder in folders"
          :key="folder.path"
          type="button"
          class="home-folder"
          :title="folder.path"
          :aria-label="'进入文件夹 ' + folder.name"
          @click="emit('select', folder)"
        >
          <svg width="35" height="32" viewBox="0 0 36 32" aria-hidden="true">
            <path fill="#e99c3e" d="M2 6a3 3 0 0 1 3-3h8l4 4h13a3 3 0 0 1 3 3v15H2Z" />
            <rect fill="#ffefcc" x="4" y="9" width="27" height="13" rx="2" />
            <path
              fill="#fac367"
              d="M2 15a3 3 0 0 1 3-3h27a2 2 0 0 1 2 2l-1.5 12a3 3 0 0 1-3 3H5a3 3 0 0 1-3-3Z"
            />
          </svg>
          <span
            ><strong>{{ folder.name }}</strong
            ><small>{{ folder.children?.length || 0 }} 项</small></span
          >
        </button>
      </div>
    </section>

    <section v-if="notes.length" class="home-notes" aria-labelledby="home-note-heading">
      <h2 id="home-note-heading" class="sr-only">选择一篇笔记</h2>
      <div class="home-section-head">
        <div role="group" aria-label="筛选笔记" class="home-filters">
          <button type="button" :aria-pressed="kind === 'recent'" @click="kind = 'recent'">
            <Icon name="clock" :size="17" />最近修改
          </button>
          <button type="button" :aria-pressed="kind === 'favorites'" @click="kind = 'favorites'">
            <Icon name="star" :size="17" />我的收藏
          </button>
        </div>
        <button
          type="button"
          class="home-link"
          :aria-label="kind === 'recent' ? '查看全部最近笔记' : '查看全部收藏笔记'"
          @click="emit('collection', kind)"
        >
          查看全部<Icon name="chevron" :size="14" />
        </button>
      </div>
      <ul v-if="visibleNotes.length" class="home-note-list">
        <li v-for="entry in visibleNotes" :key="entry.id" class="home-note-row">
          <button
            type="button"
            class="home-note-open"
            :aria-label="'打开笔记 ' + entry.path"
            :title="entry.path"
            @click="emit('select', entry)"
          >
            <span class="home-note-icon">
              <Icon
                :name="
                  entry.documentType === 'mindmap'
                    ? 'graph'
                    : entry.documentType === 'flowchart'
                      ? 'code'
                      : entry.documentType === 'whiteboard'
                        ? 'whiteboard'
                        : 'file'
                "
                :size="18"
              />
            </span>
            <strong>{{ entry.name.replace(/\.md$/i, '') }}</strong>
            <span class="home-note-path">{{ parent(entry.path) }}</span>
            <time
              :datetime="entry.updatedAt"
              :title="
                entry.updatedAt ? new Date(entry.updatedAt).toLocaleString('zh-CN') : undefined
              "
              >{{ noteDate(entry.updatedAt, now) }}</time
            >
          </button>
          <button
            type="button"
            class="home-icon-button home-star"
            :aria-pressed="favorites.has(entry.id!)"
            :disabled="favoriteBusy"
            :aria-label="(favorites.has(entry.id!) ? '取消收藏 ' : '收藏 ') + entry.name"
            :title="favorites.has(entry.id!) ? '取消收藏' : '收藏'"
            @click="emit('favorite', entry.id!)"
          >
            <Icon name="star" :size="17" />
          </button>
        </li>
      </ul>
      <div v-else class="home-hint" role="status">
        <Icon name="star" :size="26" />
        <p>点击笔记旁的星标，就能在这里找到它。</p>
        <button type="button" class="home-link" @click="kind = 'recent'">查看最近修改</button>
      </div>
    </section>
    <section v-else class="home-hint">
      <Icon name="book" :size="32" />
      <h2>写下第一篇笔记</h2>
      <p>快速记录会存到 00-Inbox。也可以先选好文件夹，再给笔记取名。</p>
      <AButton @click="emit('create', 'note')">创建第一篇笔记</AButton>
    </section>
  </div>
</template>
<style scoped>
.notebook-home {
  width: min(100%, 1056px);
  margin: 0 auto;
  padding: clamp(20px, 4cqi, 48px) clamp(22px, 4.5cqi, 52px) 44px;
  color: var(--text);
}
.home-cover {
  --scene-sky: color-mix(in srgb, var(--blue) 22%, var(--blue-soft));
  position: relative;
  isolation: isolate;
  padding: 26px 32px 38px;
}
.home-landscape {
  position: absolute;
  inset: 0;
  z-index: -1;
  overflow: hidden;
  border-radius: 16px;
  background: linear-gradient(110deg, var(--blue-soft) 30%, var(--scene-sky));
}
.home-landscape .lake-scene {
  position: absolute;
  height: 125%;
  right: 0;
  top: -4%;
  mask-image: linear-gradient(to right, transparent 2%, black 37%);
}
.home-title h1 {
  font-size: 28px;
  line-height: 1.4;
  letter-spacing: 0.01em;
  margin: 0;
}
.home-title p {
  font-size: 13px;
  margin: 5px 0 0;
  color: color-mix(in srgb, var(--muted) 70%, var(--text));
}
.home-title p span {
  margin-inline: 10px;
}
.home-actions,
.home-section-head,
.home-filters,
.home-note-row,
.home-section-head button,
.home-folder,
.home-icon-button {
  display: flex;
  align-items: center;
}
.home-actions {
  flex-wrap: wrap;
  gap: 10px;
  margin-top: 24px;
}
.home-actions .ant-btn {
  padding-inline: 14px;
  font-size: 13px;
}
.home-actions .ant-btn:not(.ant-btn-primary) {
  border-color: color-mix(in srgb, var(--blue) 10%, var(--border));
  background: var(--panel);
}
.home-actions .import-format {
  margin-left: -4px;
}
.home-folders,
.home-notes {
  margin-top: 20px;
}
.home-section-head {
  gap: 6px;
  margin-bottom: 12px;
}
.notebook-home h2 {
  margin: 0;
  font-size: 17px;
  line-height: 1.5;
}
.notebook-home :where(button:not(.ant-btn)) {
  color: var(--muted);
  border: 0;
  border-radius: 7px;
  background: none;
  min-width: 0;
  padding: 0;
  transition:
    color var(--motion-fast),
    background-color var(--motion-fast),
    border-color var(--motion-fast);
}
.home-icon-button {
  justify-content: center;
  width: 32px;
  height: 32px;
  flex-shrink: 0;
}
.notebook-home .home-link {
  gap: 4px;
  min-height: 32px;
  font-size: 13px;
}
.home-section-head .home-link {
  margin-left: auto;
}
.home-link[aria-expanded='false'] svg {
  transform: rotate(90deg);
}
.home-link[aria-expanded='true'] svg {
  transform: rotate(-90deg);
}
.home-folder-grid {
  display: grid;
  gap: 12px;
  grid-template-columns: repeat(auto-fit, minmax(min(100%, max(150px, 23%)), 1fr));
}
.home-folder-grid .home-folder {
  gap: 14px;
  padding: 14px 18px;
  text-align: left;
  border: 1px solid var(--border);
  border-radius: 11px;
}
.home-folder svg {
  flex: none;
}
.home-folder span,
.home-note-open {
  min-width: 0;
}
.notebook-home strong,
.home-note-path {
  display: block;
  overflow: hidden;
  white-space: nowrap;
  text-overflow: ellipsis;
}
.notebook-home strong {
  font-size: 14px;
  color: var(--text);
  font-weight: 500;
}
.home-folder small {
  display: block;
  font-size: 12px;
  margin-top: 1px;
}
.home-notes .home-section-head {
  margin-bottom: 0;
  border-bottom: 1px solid var(--border);
}
.home-filters {
  gap: 24px;
}
.home-filters button {
  position: relative;
  min-height: 46px;
  font-size: 15px;
  font-weight: 500;
  gap: 7px;
}
.home-filters button[aria-pressed='true'] {
  color: var(--blue);
}
.home-filters button[aria-pressed='true']::after {
  position: absolute;
  content: '';
  bottom: -1px;
  left: 0;
  right: 0;
  height: 2px;
  background: currentColor;
}
.home-note-list {
  margin: 0;
  padding: 0;
  list-style: none;
}
.home-note-row {
  gap: 16px;
  padding: 0 6px;
  border-bottom: 1px solid var(--border);
}
.home-note-open {
  display: grid;
  grid-template-columns: auto minmax(0, 1.4fr) minmax(0, 1fr) 100px;
  gap: 16px;
  align-items: center;
  flex: 1;
  min-height: 58px;
  text-align: left;
}
.home-note-open time,
.home-note-path {
  font-size: 12px;
}
.home-note-open time {
  text-align: right;
  font-variant-numeric: tabular-nums;
}
.home-note-icon {
  display: grid;
  place-items: center;
  width: 32px;
  height: 34px;
  background: var(--blue-soft);
  color: var(--blue);
  border-radius: 8px;
}
.home-icon-button.home-star[aria-pressed='true'] {
  color: var(--ui-warning-text);
}
.home-star[aria-pressed='true'] svg {
  fill: #fac367;
}
.home-hint {
  display: grid;
  justify-items: center;
  text-align: center;
  gap: 10px;
  margin-top: 28px;
  padding: 32px 16px;
  color: var(--muted);
}
.home-hint p {
  margin: 0;
  max-width: 32em;
  text-wrap: balance;
}
.home-hint .home-link,
.home-section-head button:hover,
.home-note-open:hover strong,
.home-folder:hover strong,
.home-icon-button:hover {
  color: var(--blue);
}
.home-note-row:hover,
.home-note-row:focus-within,
.home-icon-button:hover {
  background: var(--surface);
}
.home-folder-grid .home-folder:hover {
  background: var(--surface);
  border-color: color-mix(in srgb, var(--border), var(--blue) 45%);
}
@container notebook (max-width: 860px) {
  .home-cover {
    padding: 24px 24px 34px;
  }
  .home-folder-grid .home-folder {
    padding-inline: 11px;
    gap: 8px;
  }
  .home-folder svg {
    width: 26px;
  }
  .home-landscape .lake-scene {
    right: -8%;
  }
  .home-actions .ant-btn {
    padding-inline: 10px;
  }
}
@container notebook (max-width: 710px) {
  .notebook-home {
    padding: 18px 16px 28px;
  }
  .home-cover {
    padding: 0;
  }
  .home-title {
    padding: 24px 20px;
  }
  .home-title h1 {
    font-size: 22px;
  }
  .home-title p {
    font-size: 12px;
  }
  .home-landscape {
    inset: 0 0 auto;
    height: 106px;
    border-radius: 12px;
  }
  .home-landscape .lake-scene {
    height: 108%;
    top: 0;
    right: -20px;
    mask-image: linear-gradient(to right, transparent 10%, black 45%);
  }
  .home-actions {
    margin-top: 16px;
    gap: 8px;
  }
  .home-actions .ant-btn {
    flex: 1;
    padding-inline: 6px;
    min-height: 42px;
  }
  .home-folders,
  .home-notes {
    margin-top: 20px;
  }
  .home-section-head {
    margin-bottom: 8px;
  }
  .notebook-home h2 {
    font-size: 16px;
  }
  .home-folder-grid {
    grid-template-columns: repeat(2, minmax(0, 1fr));
    gap: 10px;
  }
  .home-folder-grid .home-folder {
    padding: 11px;
    gap: 9px;
  }
  .home-folder svg {
    width: 28px;
  }
  .home-note-row {
    gap: 4px;
    padding-inline: 0;
  }
  .home-note-open {
    grid-template-columns: auto minmax(0, 1fr) auto;
    gap: 0 10px;
    padding-block: 9px;
    min-height: 64px;
  }
  .home-note-open strong {
    align-self: end;
  }
  .home-note-icon {
    grid-area: 1 / 1 / 3 / 2;
  }
  .home-note-path {
    grid-area: 2 / 2;
    align-self: start;
  }
  .home-note-open time {
    grid-area: 1 / 3 / 3 / 4;
    font-size: 11px;
  }
  .home-icon-button {
    width: 40px;
    height: 42px;
  }
}
@container notebook (max-width: 450px) {
  .import-format {
    display: none;
  }
  .home-filters {
    gap: 16px;
  }
  .home-filters button {
    gap: 5px;
    font-size: 14px;
  }
  .home-actions .ant-btn {
    font-size: 12px;
  }
}
@container notebook (max-width: 360px) {
  .home-title {
    padding-inline: 14px;
  }
  .home-title p span {
    margin-inline: 5px;
  }
  .home-folder svg {
    width: 22px;
  }
  .home-folder strong {
    font-size: 12px;
  }
  .home-landscape .lake-scene {
    right: -54px;
  }
  .home-actions {
    gap: 5px;
  }
  .home-folder-grid .home-folder {
    gap: 6px;
    padding: 9px 7px;
  }
  .home-note-open {
    column-gap: 7px;
  }
  .home-filters {
    gap: 12px;
  }
  .home-filters svg {
    display: none;
  }
}
@media (max-height: 740px) {
  @container notebook (max-width: 710px) {
    .notebook-home {
      padding-top: 10px;
    }
    .home-title {
      padding-block: 12px;
    }
    .home-landscape {
      height: 80px;
    }
    .home-actions,
    .home-folders,
    .home-notes {
      margin-top: 12px;
    }
    .home-section-head {
      margin-bottom: 4px;
    }
    .home-folder-grid .home-folder {
      padding-block: 8px;
    }
  }
}
</style>
