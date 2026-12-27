import { Node } from '@tiptap/core';
import DOMPurify from 'dompurify';
import { syncMath, clearMath } from '../../diagrams/math';
import { trackImageRequest } from '../../image-requests';
import { readDocumentProperties } from '../../../../shared/frontmatter';

// Property values are a read-only view of the original protected source unit.
// They must never become editable ProseMirror content or serialized node attrs.
function propertyPanel(
  card: HTMLElement, source: string, edit: HTMLButtonElement, controls: HTMLElement,
) {
  const parsed = readDocumentProperties(source);
  if (!parsed.present || parsed.error) return false;
  const doc = card.ownerDocument;
  card.classList.add('note-property-block');
  const header = doc.createElement('div');
  header.className = 'note-property-heading';
  const toggle = doc.createElement('button');
  toggle.type = 'button';
  toggle.className = 'note-property-toggle';
  toggle.textContent = '笔记属性';
  const count = doc.createElement('small');
  count.textContent = parsed.properties.length + ' 项';
  toggle.append(count);
  toggle.setAttribute('aria-expanded', 'false');
  header.append(toggle,edit);
  const panel = doc.createElement('div');
  panel.className = 'note-property-panel';
  panel.hidden = true;
  toggle.addEventListener('click', () => {
    if (!panel.childElementCount) {
      const list = doc.createElement('dl');
      for (const item of parsed.properties) {
        const key = doc.createElement('dt'), value = doc.createElement('dd');
        key.textContent = item.key;
        value.textContent = !item.editable ? '复杂属性，请查看原文'
          : Array.isArray(item.value) ? item.value.join('、') : String(item.value ?? '');
        list.append(key,value);
      }
      const raw = doc.createElement('details'), summary = doc.createElement('summary'), code = doc.createElement('pre');
      summary.textContent = '查看 YAML 原文';
      code.textContent = source;
      raw.append(summary,code);
      panel.append(list,raw,controls);
    }
    panel.hidden = !panel.hidden;
    toggle.setAttribute('aria-expanded', String(!panel.hidden));
  });
  card.append(header,panel);
  return true;
}
export function opaqueSourceExtension(
  openSource?: (id: string) => void,
  remove?: (id: string) => void,
  copy?: (id: string) => void,
  resolveImage?: (url: string) => string | undefined,
  openLink?: (url: string) => void,
  readFrontmatter?: (id: string) => string | undefined,
) {
  return Node.create({
    name: 'opaqueSource',
    group: 'block',
    atom: true,
    selectable: true,
    draggable: false,
    addAttributes() {
      return { sourceId: { default: null, rendered: false }, previewHtml: { default: null, rendered: false }, internal: { default: false, rendered: false } };
    },
    parseHTML() {
      return [];
    },
    renderHTML() {
      return [
        'div',
        { 'data-opaque-source': 'true', class: 'opaque-source-card' },
        '此内容保留原文，可在源码中编辑',
      ];
    },
    addNodeView() {
      return ({ node, view }) => {
        const owner = view.dom.ownerDocument;
        const dom = owner.createElement('div');
        dom.className = 'opaque-source-card';
        dom.contentEditable = 'false';
        if (node.attrs.internal) {
          dom.hidden = true;
          dom.style.display = 'none';
          dom.setAttribute('aria-hidden', 'true');
          return { dom, stopEvent: () => true, ignoreMutation: () => true };
        }
        const stops: (() => void)[] = [];
        if (node.attrs.previewHtml) {
          dom.classList.add('opaque-source-preview');
          dom.style.display = 'block';
          const preview = owner.createElement('div');
          preview.className = 'markdown-body knowledge-source-preview';
          preview.style.color = 'var(--text)';
          const template = owner.createElement('template');
          template.innerHTML = DOMPurify.sanitize(String(node.attrs.previewHtml));
          // Never attach unresolved image URLs to the live document. Images
          // share the existing authorized, bounded and revocable request path.
          for (const image of template.content.querySelectorAll('img')) {
            const original = image.getAttribute('src') || '';
            const resolved = resolveImage?.(original);
            image.removeAttribute('src');
            image.removeAttribute('srcset');
            stops.push(trackImageRequest(image, () => ({ src: resolved || null })));
          }
          for (const link of template.content.querySelectorAll<HTMLAnchorElement>('a[href]')) {
            const href = link.getAttribute('href') || '';
            if (/^https?:\/\//i.test(href)) {
              link.target = '_blank';
              link.rel = 'noopener noreferrer';
            }
            if (href && !href.startsWith('#')) link.addEventListener('click', event => {
              if (openLink) {
                event.preventDefault();
                openLink(href);
              } else if (!/^https?:\/\//i.test(href)) {
                event.preventDefault();
              }
            });
          }
          preview.append(template.content);
          dom.append(preview);
          void syncMath(preview);
          stops.push(() => clearMath(preview));
        }
        const controls = owner.createElement('div');
        controls.className = 'opaque-source-controls';
        const label = owner.createElement('span');
        label.textContent = '此内容保留原文';
        const action = owner.createElement('button');
        action.type = 'button';
        action.textContent = '在源码中编辑';
        action.addEventListener('click', () => openSource?.(String(node.attrs.sourceId)));
        controls.append(label, action);
        if (copy) {
          const copying = owner.createElement('button');
          copying.type = 'button';
          copying.textContent = '复制原文';
          copying.addEventListener('click', () => copy(String(node.attrs.sourceId)));
          controls.append(copying);
        }
        if (remove) {
          const deletion = owner.createElement('button');
          deletion.type = 'button';
          deletion.textContent = '删除此内容';
          deletion.className = 'editor-menu-danger';
          deletion.addEventListener('click', () => remove(String(node.attrs.sourceId)));
          controls.append(deletion);
        }
        const raw = readFrontmatter?.(String(node.attrs.sourceId));
        if (raw && propertyPanel(dom,raw,action,controls)) label.remove();
        else dom.append(controls);
        return { dom, destroy: () => stops.forEach(stop => stop()), stopEvent: () => true, ignoreMutation: () => true };
      };
    },
  });
}
