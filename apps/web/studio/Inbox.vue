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
    <h3>统一收集箱</h3>
    <p>这里汇总 00-Inbox 下的资料和未分配清单的任务。关联项目和加入阅读列表会保留原件。</p>
    <form class="tile" @submit.prevent="capture">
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
        rows="3"
        v-model="idea"
        :disabled="sending"
        maxlength="32000"
      />
      <div class="line">
        <button type="submit" class="accent" :disabled="sending || !idea.trim()">
          {{ sending ? '保存中…' : '保存想法' }}
        </button>
        <button type="button" @click="emit('quick', 'clip')">剪藏网页</button>
        <button type="button" @click="emit('quick', 'task')">新建任务</button>
      </div>
    </form>
    <div class="line">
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
    </div>
    <div class="line">
      <select v-if="data.projects.length" aria-label="分流到项目" v-model="projectId">
        <option value="">选择目标项目</option>
        <option v-for="p in data.projects" :key="p.id" :value="p.id">{{ p.name }}</option>
      </select>
      <button @click="emit('projects')">
        {{ data.projects.length ? '管理项目' : '创建项目' }}
      </button>
    </div>
    <p role="alert" v-if="error">{{ error }}</p>
    <p role="status" v-else-if="message">{{ message }}</p>
    <p v-if="!filtered.length">暂无符合条件的收集项。</p>
    <article v-for="item in filtered.slice(0, limit)" class="tile" :key="item.key">
      <small
        >{{ labels[item.section] }} · {{ item.projectNames.join('、') || '未关联项目'
        }}{{ item.inReading ? ' · 已加入阅读' : '' }}</small
      >
      <div class="line">
        <button v-if="item.id" class="item" @click="emit('open', item)">{{ item.title }}</button>
        <a
          v-else
          :href="'/api/library-files/download?path=' + encodeURIComponent(item.path)"
          download
          >下载 · {{ item.title }}</a
        >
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
      <small v-if="item.path">{{ item.path }}</small>
    </article>
    <button v-if="limit < filtered.length" @click="limit += 25">加载更多收集项</button>
  </section>
</template>
<style scoped>
.inbox-view form input,
.inbox-view form textarea {
  width: 100%;
  box-sizing: border-box;
  margin-bottom: 8px;
}
.inbox-view form textarea {
  resize: vertical;
}
.inbox-view small {
  color: var(--muted);
}
</style>
