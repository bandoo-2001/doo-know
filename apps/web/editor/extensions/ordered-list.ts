import { OrderedList } from '@tiptap/extension-list';

export const DocumentOrderedList = OrderedList.extend({
  parseMarkdown(token, helpers) {
    const list = this.parent!(token, helpers);
    if (!Array.isArray(list)) {
      // Enter creates an empty paragraph which the Markdown parser omits.
      for (const item of list.content || []) {
        if (item.type === 'listItem' && !item.content?.length)
          item.content = [{ type: 'paragraph' }];
      }
    }
    return list;
  },
  renderMarkdown(node, helpers, context) {
    const text = this.parent!(node, helpers, context);
    // An empty marker cannot interrupt the parent paragraph in CommonMark.
    // Separate it until the user types into the first nested item.
    const first = node.content?.[0]?.content?.[0];
    if (context.parentType === 'listItem' && first?.type === 'paragraph' && !first.content?.length)
      return '\n' + text;
    return text;
  },
});
