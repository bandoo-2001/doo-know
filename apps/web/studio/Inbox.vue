<script setup lang="ts">
import { computed, ref, watch } from 'vue';
import type { Studio } from '../../../shared/studio';
import type { NoteDocument } from '../../../shared/contracts';
import type { InboxItem } from './inbox';
import { api } from '../api';
import { uuid } from './mini';

const props = defineProps<{ items: InboxItem[]; data: Studio; saving: boolean }>();
const emit = defineEmits<{
  save: [];
  open: [item: InboxItem];
  updated: [id: string];
  quick: [id: string];
  projects: [];
}>();
const scope = ref('全部'),
  query = ref(''),
  unassigned = ref(false),
  projectId = ref(''),
  limit = ref(25);
const title = ref(''),
  idea = ref(''),
  sending = ref(false),
  message = ref(''),
  error = ref('');
const project = computed(() => props.data.projects.find((p) => p.id === projectId.value));
const labels = { notes: '笔记与剪藏', files: '文件', tasks: '任务' };
const filtered = computed(() => {
  const term = query.value.trim().toLocaleLowerCase();
  return props.items.filter(
    (item) =>
      (scope.value === '全部' || scope.value === labels[item.section]) &&
      (!unassigned.value || (!item.projectNames.length && !item.inReading)) &&
      (!term ||
        [item.path, item.title, ...item.projectNames].some((s) =>
          s.toLocaleLowerCase().includes(term),
        )),
  );
});
watch([query, unassigned, scope], () => (limit.value = 25));
function associate(item: InboxItem) {
  const target = project.value?.[item.section];
  if (!target || target.includes(item.reference) || props.saving) return;
  error.value = '';
  if (target.length >= 1000 || item.reference.length > 2048) {
    error.value = '项目已达到关联数量或路径长度上限。';
    return;
  }
  target.push(item.reference);
  message.value = '已关联「' + item.title + '」到「' + project.value!.name + '」';
  emit('save');
}
function readLater(item: InboxItem) {
  if (!item.canRead || !item.id || item.inReading || props.saving) return;
  error.value = '';
  if (props.data.reading.length >= 2000) {
    error.value = '阅读列表已满，请先整理。';
    return;
  }
  props.data.reading.unshift({
    id: uuid(),
    source: item.id,
    name: item.title.slice(0, 120),
    progress: 0,
    quotes: [],
  });
  message.value = '「' + item.title + '」已加入阅读列表';
  emit('save');
}
let pending: { title: string; markdown: string; sourceUrl: string; requestId: string } | undefined;
async function capture() {
  const markdown = idea.value.trim(),
    name = title.value.trim() || '随手想法';
  if (!markdown || sending.value) return;
  if (!pending || pending.title !== name || pending.markdown !== markdown)
    pending = { title: name, markdown, sourceUrl: '', requestId: uuid() };
  sending.value = true;
  message.value = error.value = '';
  try {
    const note = await api<NoteDocument>('/api/web-capture/save', 'POST', pending);
    title.value = idea.value = '';
    pending = undefined;
    message.value = '已保存到 ' + note.relativePath;
    emit('updated', note.id);
  } catch (e) {
    error.value = String(e) + '。如未收到回执，保持内容不变再次提交可核对原请求。';
  } finally {
    sending.value = false;
  }
}
const hasUnsavedChanges = () => !!(title.value || idea.value || sending.value);
defineExpose({
  hasUnsavedChanges,
  requestLeave: () =>
    !sending.value && (!hasUnsavedChanges() || confirm('放弃收集箱里的未保存想法？')),
});
</script>

<template>
  <section class="inbox-view">
    <div class="ui-section-heading">
      <h3 class="section-title">统一收集箱</h3>
      <span class="hint">00-Inbox · 未分配清单的任务</span>
    </div>
    <form class="tile idea-capture" @submit.prevent="capture">
      <input
        aria-label="想法标题"
        placeholder="想法标题（可选）"
        v-model="title"
        maxlength="120"
        :disabled="sending"
      />
      <textarea
        aria-label="想法正文"
        placeholder="记下想法，支持 Markdown"
        rows="1"
        :class="{ expanded: !!idea }"
        v-model="idea"
        :disabled="sending"
        maxlength="32000"
      />
      <div class="ui-toolbar">
        <button type="submit" class="accent" :disabled="sending || !idea.trim()">
          {{ sending ? '保存中…' : '保存想法' }}
        </button>
        <button type="button" @click="emit('quick', 'clip')">剪藏网页</button>
        <button type="button" @click="emit('quick', 'task')">新建任务</button>
      </div>
    </form>
    <div class="line inbox-filters">
      <input
        type="search"
        v-model="query"
        placeholder="按标题、路径或项目搜索"
        aria-label="搜索收集箱"
      />
      <select v-model="scope" aria-label="收集箱类型">
        <option v-for="name in ['全部', ...Object.values(labels)]" :key="name">{{ name }}</option>
      </select>
      <label><input type="checkbox" v-model="unassigned" />仅待分流</label>
      <strong>{{ filtered.length }} 项</strong>
      <div class="ui-toolbar">
        <select v-if="data.projects.length" aria-label="分流到项目" v-model="projectId">
          <option value="">选择目标项目</option>
          <option v-for="p in data.projects" :key="p.id" :value="p.id">{{ p.name }}</option>
        </select>
        <button @click="emit('projects')">
          {{ data.projects.length ? '管理项目' : '创建项目' }}
        </button>
      </div>
    </div>
    <p class="hint">关联项目或加入阅读列表后，原件会留在原处。</p>
    <p role="alert" v-if="error">{{ error }}</p>
    <p role="status" v-else-if="message">{{ message }}</p>
    <p v-if="!filtered.length">暂无符合条件的收集项。</p>
    <article v-for="item in filtered.slice(0, limit)" class="tile" :key="item.key">
      <div class="inbox-content">
        <button
          v-if="item.id"
          class="inbox-title"
          :title="item.path || item.title"
          @click="emit('open', item)"
        >
          {{ item.title }}
        </button>
        <a
          v-else
          :href="'/api/library-files/download?path=' + encodeURIComponent(item.path)"
          download
          >下载 · {{ item.title }}</a
        >
        <small
          >{{ labels[item.section] }} · {{ item.projectNames.join('、') || '未关联项目'
          }}{{ item.inReading ? ' · 已加入阅读' : '' }}</small
        >
        <small v-if="item.path && !item.path.startsWith('00-Inbox/' + item.title)">{{
          item.path
        }}</small>
      </div>
      <div class="ui-toolbar">
        <button
          v-if="project"
          :disabled="saving || project[item.section].includes(item.reference)"
          @click="associate(item)"
        >
          {{ project[item.section].includes(item.reference) ? '已关联' : '关联项目' }}
        </button>
        <button v-if="item.canRead && !item.inReading" :disabled="saving" @click="readLater(item)">
          稍后阅读
        </button>
      </div>
    </article>
    <button v-if="limit < filtered.length" @click="limit += 25">加载更多收集项</button>
  </section>
</template>
<style scoped>
.inbox-view .idea-capture {
  display: grid;
  grid-template-columns: minmax(125px, 1fr) minmax(180px, 2fr) auto;
  align-items: start;
  gap: 8px;
  background: var(--surface);
}
.idea-capture :is(input, textarea) {
  width: 100%;
  background: var(--panel);
}
.idea-capture textarea {
  resize: vertical;
  height: var(--ui-control);
}
.idea-capture textarea:is(:focus, .expanded) {
  min-height: 6em;
}
.inbox-filters .ui-toolbar {
  margin-inline-start: auto;
}
.inbox-filters select {
  max-width: min(200px, 100%);
}
.inbox-view article.tile {
  display: flex;
  align-items: center;
  gap: 6px 16px;
  margin: 0;
  border: 0;
  border-bottom: 1px solid var(--border);
  border-radius: 0;
  padding: 10px 4px;
  justify-content: space-between;
}
.inbox-content {
  min-width: 0;
}
.inbox-view small {
  display: block;
  color: var(--muted);
  font-size: var(--ui-caption);
}
.inbox-content .inbox-title {
  background: transparent;
  border: 0;
  text-align: left;
  min-height: 28px;
  padding: 2px 0;
  font-weight: 600;
  overflow-wrap: anywhere;
}
.inbox-content .inbox-title:hover {
  color: var(--blue);
}
.inbox-view article .ui-toolbar {
  flex: none;
}
@media (max-width: 960px) {
  .inbox-view .idea-capture {
    grid-template-columns: minmax(0, 1fr) minmax(0, 2fr);
  }
  .idea-capture .ui-toolbar {
    grid-column: 1/-1;
  }
  .inbox-filters .ui-toolbar {
    margin-inline-start: 0;
  }
}
@media (max-width: 600px) {
  .inbox-view .idea-capture {
    grid-template-columns: minmax(0, 1fr);
  }
  .inbox-view article.tile {
    flex-wrap: wrap;
  }
  .inbox-view .ui-toolbar button {
    padding-inline: 8px;
  }
  .inbox-view .idea-capture .ui-toolbar {
    gap: 4px;
  }
  .idea-capture .ui-toolbar button {
    flex: 1 1 auto;
    padding-inline: 4px;
  }
  .inbox-filters input[type='search'] {
    flex: 1 1 45%;
  }
  .inbox-filters > .ui-toolbar {
    width: 100%;
  }
  .inbox-filters .ui-toolbar select {
    flex: 1;
  }
}
</style>
