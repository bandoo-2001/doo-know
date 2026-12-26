import { TextSelection, type EditorState } from '@tiptap/pm/state';

// A literal leading tab starts a Markdown code block. Two ideographic spaces
// keep the indentation visible in both document editing and reading modes.
const paragraphIndent = '\u3000\u3000';

export function paragraphTab(state: EditorState, outdent: boolean) {
  const cursor = state.selection instanceof TextSelection && state.selection.$cursor;
  // Leave nested paragraphs to the list and table keymaps.
  if (!cursor || cursor.depth !== 1 || cursor.parent.type.name !== 'paragraph') return;
  if (!outdent) return state.tr.insertText(paragraphIndent);

  const size = paragraphIndent.length;
  if (cursor.nodeBefore?.text?.endsWith(paragraphIndent))
    return state.tr.delete(cursor.pos - size, cursor.pos);
  if (cursor.parent.firstChild?.text?.startsWith(paragraphIndent))
    return state.tr.delete(cursor.start(), cursor.start() + size);
}

export function handleSaveShortcut(event: KeyboardEvent, save: () => void) {
  if (event.defaultPrevented || event.shiftKey || event.altKey) return;
  if ((event.ctrlKey || event.metaKey) && event.key.toLowerCase() === 's') {
    event.preventDefault();
    save();
  }
}
