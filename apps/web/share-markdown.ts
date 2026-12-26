import MarkdownIt from 'markdown-it';
import DOMPurify from 'dompurify';
import { diagramFences } from '../../shared/diagram-fences';
import { knowledgeMarkdown } from '../../shared/knowledge-markdown';
import { markdownStyles } from '../../shared/markdown-styles';
import { markdownTasks } from '../../shared/markdown-tasks';
import { deferImageSource } from './image-requests';
import { publicShareAsset } from './public-share-api';

const md = new MarkdownIt({ html: false, linkify: true })
  .use(markdownStyles)
  .use(markdownTasks)
  .use(knowledgeMarkdown)
  .use(diagramFences);

// Both paginated reading and unsaved previews must resolve resources through
// this share, even if the browser also has an authenticated owner session.
export function renderShareMarkdown(content: string, shareToken: string) {
  const tokens = md.parse(content, {});
  function visit(items: typeof tokens) {
    for (const token of items) {
      if (token.type === 'image' || token.type === 'link_open') {
        const image = token.type === 'image';
        const attr = image ? 'src' : 'href';
        const url = String(token.attrGet(attr) || '');
        const asset = publicShareAsset(shareToken, url);
        if (image && asset) deferImageSource(token, asset);
        else if (!image && (asset || /^https?:\/\//i.test(url))) {
          token.attrSet('href', asset || url);
          token.attrSet('rel', 'noopener noreferrer');
          token.attrSet('target', '_blank');
        } else if (image || !url.startsWith('#')) token.attrSet(attr, '');
      }
      if (token.children) visit(token.children);
    }
  }
  visit(tokens);
  return DOMPurify.sanitize(md.renderer.render(tokens, md.options, {}), { ADD_ATTR: ['target'] });
}
