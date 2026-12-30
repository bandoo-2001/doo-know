import { answerMarkdown } from './answer-markdown';
import { syncMath } from '../../diagrams/math';
export { applyPlatformCssVariables as applyPanelTheme } from '../../platform-theme';

export function present(text: string) {
  const el = document.createElement('div');
  el.className = 'prose';
  el.innerHTML = answerMarkdown(text, []);
  void syncMath(el).catch(() => {});
  el.addEventListener('click', async (e) => {
    const b = e.target instanceof Element ? e.target.closest('button') : null;
    const block = b?.closest('.ai-data-block');
    if (!block || !b) return;
    const table = block.querySelector('table');
    if (table && b.hasAttribute('data-expand-block')) {
      const dialog = document.createElement('dialog'),
        exit = document.createElement('button');
      exit.textContent = '关闭表格';
      exit.onclick = () => dialog.close();
      dialog.append(exit, table.cloneNode(true));
      dialog.onclose = () => dialog.remove();
      el.append(dialog);
      dialog.showModal();
      return;
    }
    const value = table
      ? Array.from(table.rows, (r) => Array.from(r.cells, (c) => c.innerText).join('\t')).join('\n')
      : block.querySelector('code')?.textContent;
    if (value)
      try {
        await navigator.clipboard.writeText(value);
        b.textContent = '已复制';
      } catch {
        b.textContent = '请手动复制';
      }
  });
  return el;
}
