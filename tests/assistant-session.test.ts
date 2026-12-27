import { ref } from 'vue';
import { expect, test } from 'vitest';
import {
  createAssistantSession,
  readAssistantSession,
  shareAssistantSession,
} from '../apps/web/components/ai/assistant-session';

test('全屏和笔记侧栏共享当前会话，选区与草稿不写入导航数据', () => {
  const session = createAssistantSession('selection', '私人目录');
  session.question.value = '未发送的草稿';
  session.conversation.value = 'conversation-A';
  const selection = { text: '选中的内容', line: 3, replace: async () => false };
  const launch = ref(
    shareAssistantSession({
      session,
      selection,
      noteId: 'private-note',
      folder: '私人目录',
      dirty: true,
    }),
  );
  const fullscreen = readAssistantSession(launch.value)!;
  expect(fullscreen.selection).toBe(selection);
  expect(fullscreen.session.conversation.value).toBe('conversation-A');
  expect(fullscreen.session.question.value).toBe('未发送的草稿');
  fullscreen.session.question.value = '全屏中继续编辑';
  expect(session.question.value).toBe('全屏中继续编辑');
  const serialized = JSON.parse(JSON.stringify(launch.value));
  expect(serialized).toEqual({ job: 'ask', noteIds: [], question: '' });
  expect(readAssistantSession(serialized)).toBeUndefined();
});

test('独立打开助手不会继承上个项目的资料或记忆', () => {
  const project = createAssistantSession('picked', '');
  project.project.value = { id: 'project-a', date: '2026-12-26', period: 'day', journal: false };
  project.picked.value = ['file-1'];
  project.includeMemory.value = true;
  const unrelated = createAssistantSession('library', '');
  expect(unrelated.project.value).toBeUndefined();
  expect(unrelated.picked.value).toEqual([]);
  expect(unrelated.includeMemory.value).toBe(false);
});
