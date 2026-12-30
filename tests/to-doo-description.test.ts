import { hasTaskMarkdown, taskDescriptionExcerpt } from '../apps/web/to-doo-description-text';
import { describe, expect, it } from 'vitest';
import { marked } from 'marked';
import {
  readTaskDescription,
  writeTaskDescription,
  plainTaskDescription,
  taskPosition,
  taskLink,
} from '../apps/web/editor/task-description';

describe('lightweight Markdown for descriptions', () => {
  it('does not change the note parser or leak task extensions into other parsers', () => {
    expect(marked.defaults.breaks).toBe(false);
    expect(marked.parse('==普通文字==')).not.toContain('<mark>');
  });
  it.each([
    ['# 今天', 'heading'],
    ['## 今天', 'heading'],
    ['### 今天', 'heading'],
    ['> 复盘', 'blockquote'],
    ['- 资料\n- 课程', 'bulletList'],
    ['1. 准备\n2. 完成', 'orderedList'],
    ['- [ ] 先读题\n- [x] 已练习', 'taskList'],
    ['```ts\nconst n = 1;\n```', 'codeBlock'],
  ])('round-trips a %s block', (text, type) => {
    const doc = readTaskDescription(text)!;
    expect(doc.content?.[0].type).toBe(type);
    expect(readTaskDescription(writeTaskDescription(doc))).toEqual(doc);
  });
  it('retains inline marks, line breaks and the course URL after editing', () => {
    const source =
      '**复盘**　*章节*　++下划线++　~~删除~~　==高亮==　`4:40`\n[课程](https://example.org/lesson?q=1)';
    const parsed = readTaskDescription(source)!;
    const line = parsed.content?.[0].content!;
    expect(line.flatMap((child) => child.marks?.map((m) => m.type) ?? [])).toEqual([
      'bold',
      'italic',
      'underline',
      'strike',
      'highlight',
      'code',
      'link',
    ]);
    expect(line.some((n) => n.type === 'hardBreak')).toBe(true);
    expect(readTaskDescription(writeTaskDescription(parsed))).toEqual(parsed);
  });
  it.each([
    '<img src="https://example.com/path">',
    '[点这里](javascript:alert(42))',
    '![图](https://example.org/path)',
    '[编辑](data:text/html,unsafe)',
    '[链接][1]\n\n[1]: https://example.com',
    '| 列 |\n| --- |\n| 1 |',
    '#### 四级标题',
    '<u>样式</u>',
  ])(
    'keeps unsupported input as untouched source instead of rendering or dropping it: %s',
    (text) => {
      expect(readTaskDescription(text)).toBeUndefined();
    },
  );
  it('maps plain selections across newlines and UTF-16 pairs', () => {
    const text = '说明📚\n练习\n\n复盘';
    expect(taskPosition(text, text.indexOf('练习'))).toBe(7);
    expect(taskPosition(text, text.length)).toBe(text.length + 4);
    expect(plainTaskDescription(text).content).toHaveLength(4);
  });
  it('allows ordinary links and rejects unsafe or malformed schemes', () => {
    for (const u of ['https://example.org/path', 'mailto:someone@example.org', 'tel:1234'])
      expect(taskLink(u)).toBe(true);
    for (const u of [
      '',
      'data:text/plain,test',
      '//evil.test',
      'https://',
      'https://u:p@example.org',
      'http://host\nx',
      'javascript:alert(1)',
    ])
      expect(taskLink(u)).toBe(false);
  });
});

it('keeps ordinary prose light and strips formatting from board summaries', () => {
  const sample = '### 观看顺序\n\n- [ ] **复盘**　[课件](https://example.org)　`4:40`\n- ==重点==';
  expect(hasTaskMarkdown(sample)).toBe(true);
  expect(hasTaskMarkdown('普通任务说明\n下一步')).toBe(false);
  expect(taskDescriptionExcerpt(sample)).toBe('观看顺序 复盘 课件 4:40 重点');
  expect(taskDescriptionExcerpt('很长'.repeat(10000))).toHaveLength(80);
});
