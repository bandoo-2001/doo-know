<script setup lang="ts">
import { computed, ref } from 'vue';
import type { AiCitation, AiLaunch, AiOrganization } from '../../../../shared/ai-contracts';
import type { TreeEntry } from '../../../../shared/contracts';
import type { DraftScope } from '../../drafts';
import Icon from '../Icon.vue';
import AiPanel from './AiPanel.vue';
import { readAssistantSession } from './assistant-session';
import './assistant-workspace.css';

const props = defineProps<{
  tree: TreeEntry[];
  draftScope?: DraftScope;
  launch?: AiLaunch;
}>();
const emit = defineEmits<{
  close: [];
  settings: [];
  cite: [source: AiCitation];
  refresh: [];
  organize: [source: AiCitation, proposal: AiOrganization];
  move: [source: AiCitation, folder: string];
}>();

const panel = ref<InstanceType<typeof AiPanel>>();
const handoff = computed(() => readAssistantSession(props.launch));
const capture = async () => handoff.value?.selection;
const flatten = (items: TreeEntry[]): TreeEntry[] =>
  items.flatMap((item) => [item, ...(item.children ? flatten(item.children) : [])]);
const entries = computed(() => flatten(props.tree));
const folders = computed(() => [
  { label: '知识库根目录', value: '' },
  ...entries.value
    .filter((x) => x.type === 'folder')
    .map((x) => ({ label: x.path, value: x.path })),
]);
const sections = [
  { key: 'messages', icon: 'reading-assistant', label: '当前对话', short: '对话' },
  { key: 'history', icon: 'clock', label: '会话历史', short: '历史' },
  { key: 'archives', icon: 'book', label: '库内归档', short: '归档' },
  { key: 'scheduled', icon: 'calendar', label: '定时任务结果', short: '定时结果' },
] as const;
const reviewLabel = computed(() =>
  panel.value?.preview ? '待确认发送' : panel.value?.reviewTurns.length ? '核对建议' : '',
);
defineExpose({
  hasUnsavedChanges: () => panel.value?.hasUnsavedChanges() ?? false,
  requestLeave: async () => panel.value?.requestLeave() ?? true,
});
</script>
<template>
  <section class="assistant-workspace" aria-label="知识助手工作空间">
    <div class="assistant-directory">
      <header>
        <h1>知识助手</h1>
        <button type="button" aria-label="打开 AI 设置" title="AI 设置" @click="emit('settings')">
          <Icon name="settings" :size="18" />
        </button>
        <button type="button" aria-label="退出全屏助手" title="退出全屏助手" @click="emit('close')">
          <Icon name="close" :size="18" />
        </button>
      </header>
      <div class="assistant-tools">
        <button
          type="button"
          class="assistant-new"
          :disabled="panel?.busy"
          @click="panel?.startConversation()"
        >
          <Icon name="plus" :size="17" />新对话
        </button>
        <button
          v-if="!panel?.project"
          type="button"
          :disabled="!panel?.canPick || panel.busy"
          title="选择 1 至 8 份笔记、PDF 或办公文档"
          @click="panel?.pickResearch()"
        >
          <Icon name="book" :size="17" />多文档问答
          <span v-if="panel?.picked.length">{{ panel.picked.length }}</span>
        </button>
        <span v-else class="assistant-project">
          <Icon name="folder" :size="16" />项目资料 · {{ panel.picked.length }} 份
        </span>
        <button
          v-if="reviewLabel"
          class="assistant-review"
          type="button"
          :disabled="panel?.busy"
          @click="panel?.review()"
        >
          <Icon name="task" :size="17" />{{ reviewLabel }}
        </button>
      </div>
      <nav aria-label="知识助手导航">
        <button
          v-for="item in sections"
          :key="item.key"
          type="button"
          :aria-label="item.label"
          :aria-current="panel?.view === item.key ? 'page' : undefined"
          :disabled="panel?.busy"
          @click="item.key === 'messages' ? panel?.showMessages() : panel?.list(item.key)"
        >
          <Icon :name="item.icon" :size="17" />
          <span>{{ item.label }}</span
          ><span class="assistant-short">{{ item.short }}</span>
        </button>
      </nav>
    </div>
    <AiPanel
      ref="panel"
      workspace
      visible
      :entries="entries"
      :folders="folders"
      :draft-scope="draftScope"
      :launch="launch"
      :note-id="handoff?.noteId"
      :folder="handoff?.folder ?? ''"
      :dirty="!!handoff?.dirty"
      :capture="capture"
      @close="emit('close')"
      @settings="emit('settings')"
      @cite="emit('cite', $event)"
      @refresh="emit('refresh')"
      @move="(source, folder) => emit('move', source, folder)"
      @organize="(source, proposal) => emit('organize', source, proposal)"
    />
  </section>
</template>
