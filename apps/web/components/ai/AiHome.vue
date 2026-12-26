<script setup lang="ts">
import { ref, nextTick } from 'vue';
import type { TreeEntry } from '../../../../shared/contracts';
import type { AiLaunch } from '../../../../shared/ai-contracts';
import AiSources from './AiSources.vue';
import Icon from '../Icon.vue';
defineProps<{ entries: TreeEntry[] }>();
const emit = defineEmits<{ launch: [request: AiLaunch] }>();
const question = ref(''),
  ids = ref<string[]>([]),
  picker = ref<InstanceType<typeof AiSources>>(),
  box = ref<HTMLTextAreaElement>();
function launch(job: AiLaunch['job'] = 'ask', history = false) {
  emit('launch', {
    question: job === 'ask' ? question.value.trim() : '',
    job,
    history,
    noteIds: ids.value.slice(),
  });
}
function focus() {
  void nextTick(() => box.value?.focus({ preventScroll: true }));
}
function keyboard(e: KeyboardEvent) {
  if (e.isComposing) return;
  if (e.key === 'Enter' && !e.shiftKey) {
    e.preventDefault();
    launch();
  }
  if (
    e.key === '@' &&
    !e.ctrlKey &&
    !e.metaKey &&
    !e.altKey &&
    (!box.value?.selectionStart || /\s/.test(question.value[box.value.selectionStart - 1]))
  ) {
    e.preventDefault();
    picker.value?.show();
  }
}
</script>
<template>
  <div class="ai-home">
    <form class="ai-home-form" @submit.prevent="launch()">
      <div class="ai-entry">
        <Icon name="sparkles" :size="22" />
        <textarea
          v-model="question"
          ref="box"
          placeholder="问问知识库，输入 @ 选择参考笔记"
          aria-label="问问知识库"
          maxlength="4000"
          rows="2"
          @keydown="keyboard"
        />
      </div>
      <div class="ai-home-tools">
        <AiSources v-model="ids" :entries="entries" ref="picker" @done="focus" />
        <button
          type="button"
          class="ai-past"
          aria-label="问答历史"
          title="问答历史"
          @click="launch('ask', true)"
        >
          <Icon name="clock" :size="17" /><span>问答历史</span>
        </button>
        <button type="submit" class="ai-go" aria-label="打开助手提问">
          <span>提问</span><Icon name="arrow-up" :size="17" />
        </button>
      </div>
    </form>
    <nav aria-label="AI 快捷操作" class="ai-ideas">
      <button type="button" @click="launch('plan')">
        <Icon name="calendar" :size="15" />安排今天
      </button>
      <button type="button" @click="launch('weekly')">
        <Icon name="write" :size="15" />生成周报
      </button>
      <button type="button" @click="launch('review')">
        <Icon name="graph" :size="15" />检查知识库
      </button>
    </nav>
  </div>
</template>
<style scoped>
.ai-home {
  position: relative;
  margin: -14px clamp(10px, 2.8cqi, 30px) 0;
}
.ai-home-form {
  background: var(--panel);
  border-radius: 18px;
  padding: 16px 18px 13px;
  box-shadow:
    0 8px 25px -10px color-mix(in srgb, var(--blue) 22%, transparent),
    0 1px 3px #10142308;
  border: 1px solid color-mix(in srgb, var(--blue) 16%, var(--border));
  transition:
    border-color 0.15s,
    box-shadow 0.15s;
}
.ai-home-form:focus-within {
  border-color: color-mix(in srgb, var(--blue) 65%, var(--border));
  box-shadow: 0 6px 24px -7px color-mix(in srgb, var(--blue) 28%, transparent);
}
.ai-entry,
.ai-home-tools,
.ai-ideas,
.ai-home button {
  display: flex;
  align-items: center;
  gap: 10px;
  min-width: 0;
}
.ai-entry {
  align-items: flex-start;
  color: var(--blue);
}
.ai-entry > svg {
  margin-top: 1px;
  flex: none;
}
.ai-home textarea {
  display: block;
  flex: 1;
  min-width: 0;
  background: transparent;
  border: 0;
  padding: 0;
  resize: none;
  color: var(--text);
  outline: 0;
  font: inherit;
  font-size: 16px;
  line-height: 1.55;
  min-height: 50px;
  max-height: 132px;
  field-sizing: content;
}
.ai-home textarea::placeholder {
  color: var(--muted);
}
.ai-home-tools {
  margin-top: 5px;
  gap: 14px;
}
.ai-home button {
  border: 0;
  cursor: pointer;
  background: none;
  color: var(--muted);
  font: inherit;
  font-size: 13px;
  gap: 6px;
  padding: 6px 4px;
  border-radius: 8px;
  line-height: 1.4;
}
.ai-home button:hover {
  color: var(--blue);
  background: var(--blue-soft);
}
.ai-home .ai-go {
  padding: 8px 16px;
  background: var(--blue);
  color: var(--on-accent, #fff);
  border-radius: 24px;
  box-shadow: 0 2px 5px #4259ab22;
  font-weight: 550;
}
.ai-home .ai-go:hover {
  background: color-mix(in srgb, var(--blue) 87%, var(--text));
  color: var(--on-accent, #fff);
}
.ai-ideas {
  justify-content: center;
  gap: 16px;
  margin: 10px 0 0;
  flex-wrap: wrap;
}
.ai-ideas button {
  padding: 6px 10px;
  color: var(--muted);
}
.ai-ideas button svg {
  color: var(--blue);
}
@container notebook (max-width:710px) {
  .ai-home {
    margin: 15px 0 0;
  }
  .ai-home-form {
    padding: 12px 13px;
  }
  .ai-home-tools,
  .ai-ideas {
    gap: 6px;
  }
  .ai-home .ai-past span {
    display: none;
  }
  .ai-home .ai-past {
    padding: 10px;
  }
  .ai-ideas {
    justify-content: space-between;
    margin-top: 6px;
  }
  .ai-ideas button {
    padding: 8px 3px;
    font-size: 12px;
    gap: 4px;
  }
}
@container notebook (max-width:380px) {
  .ai-home .ai-go {
    padding: 10px;
  }
  .ai-home .ai-go span,
  .ai-ideas button svg {
    display: none;
  }
  .ai-home textarea {
    font-size: 14px;
  }
}
@media (max-height: 740px) {
  @container notebook (max-width: 710px) {
    .ai-home {
      margin-top: 10px;
    }
    .ai-home-form {
      padding-block: 8px;
    }
    .ai-home textarea {
      min-height: 36px;
    }
  }
}
</style>
