import { Editor, Mark, type JSONContent, type EditorOptions } from '@tiptap/core';
import { TaskItem, TaskList } from '@tiptap/extension-list';
import { MarkdownManager } from '@tiptap/markdown';
import StarterKit from '@tiptap/starter-kit';
import { Marked, type marked } from 'marked';
import { Slice } from '@tiptap/pm/model';
import { DocumentOrderedList } from './extensions/ordered-list';
import { DocumentHardBreak } from './extensions/hard-break';

export function taskLink(value: string) {
  if (!/^(?:https?:\/\/|mailto:|tel:)/i.test(value) || /[\\\s<>\u0000-\u001f]/.test(value))
    return false;
  try {
    const url = new URL(value);
    return !url.username && !url.password && !!(url.hostname || url.pathname);
  } catch {
    return false;
  }
}

const highlight = Mark.create({
  name: 'highlight',
  parseHTML: () => [{ tag: 'mark' }],
  renderHTML: () => ['mark', 0],
  parseMarkdown(token, helpers) {
    return helpers.applyMark('highlight', helpers.parseInline(token.tokens || []));
  },
  renderMarkdown(node, helpers) {
    return '==' + helpers.renderChildren(node) + '==';
  },
  markdownTokenizer: {
    name: 'highlight',
    level: 'inline',
    start: (text) => text.indexOf('=='),
    tokenize(text, _, lexer) {
      const match = /^==(?=\S)(.+?)(?<!\s)==/.exec(text);
      if (match) return { type: 'highlight', raw: match[0], tokens: lexer.inlineTokens(match[1]) };
    },
  },
});

const extensions = [
  StarterKit.configure({
    heading: { levels: [1, 2, 3] },
    trailingNode: false,
    dropcursor: false,
    orderedList: false,
    hardBreak: false,
    link: {
      openOnClick: false,
      autolink: false,
      linkOnPaste: false,
      isAllowedUri: taskLink,
      HTMLAttributes: { target: '_blank', rel: 'noopener noreferrer nofollow' },
    },
  }),
  DocumentOrderedList,
  DocumentHardBreak.extend({
    addKeyboardShortcuts: () => ({ 'Shift-Enter': ({ editor }) => editor.commands.setHardBreak() }),
  }),
  TaskList,
  TaskItem.configure({
    nested: true,
    a11y: { checkboxLabel: (node) => '检查项 ' + node.textContent },
  }),
  highlight,
];

// Marked's extension and soft-break options are mutable. Never install task
// tokenizers on the shared parser used by the full note editor.
const parser = new Marked({ gfm: true, breaks: true });
const markdown = new MarkdownManager({
  marked: parser as unknown as typeof marked,
  extensions,
});

export function readTaskDescription(source: string): JSONContent | undefined {
  // Keep unsupported Markdown verbatim. In particular, never hand an HTML token
  // or image to a DOM parser, even if this task came from a third-party import.
  const tokens = parser.lexer(source);
  let unsupported = Object.keys(tokens.links).length > 0;
  parser.walkTokens(tokens, (token) => {
    if (
      ['html', 'image', 'table'].includes(token.type) ||
      (token.type === 'link' && !taskLink(token.href)) ||
      (token.type === 'heading' && token.depth > 3)
    )
      unsupported = true;
  });
  if (unsupported) return;
  return markdown.parse(source);
}

export function writeTaskDescription(doc: JSONContent) {
  return markdown.serialize(doc);
}

// A native textarea remains the whole editor until formatting is requested.
// One paragraph per line lets an existing multi-line selection become a list.
export function plainTaskDescription(text: string): JSONContent {
  return {
    type: 'doc',
    content: text.split('\n').map((line) => ({
      type: 'paragraph',
      content: line ? [{ type: 'text', text: line }] : [],
    })),
  };
}
export function taskPosition(text: string, offset: number) {
  return offset + text.slice(0, offset).split('\n').length;
}

export type TaskBlock =
  | 'paragraph'
  | 'heading1'
  | 'heading2'
  | 'heading3'
  | 'bulletList'
  | 'orderedList'
  | 'taskList'
  | 'blockquote';
export function activeTaskBlock(editor: Editor): TaskBlock {
  for (const name of ['taskList', 'bulletList', 'orderedList', 'blockquote'] as const)
    if (editor.isActive(name)) return name;
  const level = editor.getAttributes('heading').level;
  return level ? (('heading' + level) as TaskBlock) : 'paragraph';
}

export function setTaskBlock(editor: Editor, name: TaskBlock) {
  const active = activeTaskBlock(editor);
  const chain = editor.chain().focus();
  if (name === active || name === 'paragraph') return chain.clearNodes().run();
  if (active !== 'paragraph') chain.clearNodes();
  if (name === 'bulletList') return chain.toggleBulletList().run();
  if (name === 'orderedList') return chain.toggleOrderedList().run();
  if (name === 'taskList') return chain.toggleTaskList().run();
  if (name === 'blockquote') return chain.toggleBlockquote().run();
  return chain.setHeading({ level: Number(name.at(-1)) as 1 | 2 | 3 }).run();
}

export function createTaskEditor(
  element: HTMLElement,
  content: JSONContent,
  events: Pick<EditorOptions, 'onUpdate' | 'onSelectionUpdate' | 'onFocus'>,
) {
  return new Editor({
    element,
    extensions,
    content,
    ...events,
    enableContentCheck: true,
    editorProps: {
      attributes: {
        role: 'textbox',
        'aria-label': '任务说明',
        'aria-multiline': 'true',
        class: 'todo-description-rich',
        tabindex: '0',
        spellcheck: 'false',
      },
      // Preserve the task-level save shortcut, including inside lists.
      handleKeyDown: (_, event) => event.key === 'Enter' && (event.ctrlKey || event.metaKey),
      handleClick: (_, __, event) => {
        const link = event.target instanceof Element ? event.target.closest('a') : null;
        if (!link || event.button !== 0 || event.shiftKey || !window.getSelection()?.isCollapsed)
          return false;
        event.preventDefault();
        const url = link.getAttribute('href');
        if (url && taskLink(url)) window.open(url, '_blank', 'noopener,noreferrer');
        return true;
      },
      handlePaste: (view, event) => {
        const text = event.clipboardData?.getData('text/plain');
        if (!text) return false;
        // Paste only plain text / Markdown, never the originating page's HTML.
        const parsed = readTaskDescription(text);
        if (!parsed?.content?.length || view.state.selection.$from.parent.type.spec.code) {
          view.dispatch(view.state.tr.insertText(text));
        } else {
          const doc = view.state.schema.nodeFromJSON(parsed);
          view.dispatch(
            view.state.tr.replaceSelection(Slice.maxOpen(doc.content)).scrollIntoView(),
          );
        }
        return true;
      },
    },
  });
}
