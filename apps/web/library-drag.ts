import { useRowDrag } from './row-drag';
import type { TreeEntry } from '../../shared/contracts';
import { entryParent } from './library-order';

export type LibraryDrop =
  | { kind: 'before' | 'after'; target: TreeEntry }
  | { kind: 'inside'; folder: string }
  | { kind: 'blocked'; reason: string };

export function folderDrop(source: TreeEntry, folder: string): LibraryDrop {
  if (entryParent(source) === folder) return { kind: 'blocked', reason: '已在该目录中' };
  if (source.type === 'folder') {
    if (folder === source.path || folder.startsWith(source.path + '/'))
      return { kind: 'blocked', reason: '不能移入自身或子目录' };
    if (source.path === '90-Archive' || /^99-System(?:\/|$)/.test(source.path))
      return { kind: 'blocked', reason: '此目录受保护，不能移动' };
  }
  if (source.type === 'office' && !source.relativePath)
    return { kind: 'blocked', reason: '此文档不支持移动' };
  if (!folder && source.type === 'note' && source.name !== 'README.md')
    return { kind: 'blocked', reason: '根目录仅支持 README.md 笔记' };
  return { kind: 'inside', folder };
}

export function rowDrop(
  source: TreeEntry,
  target: TreeEntry,
  ratio: number,
  siblings: TreeEntry[],
): LibraryDrop | undefined {
  if (source.path === target.path) return;
  const same = entryParent(source) === entryParent(target);
  if (target.type === 'folder' && (!same || (ratio > 0.25 && ratio < 0.75)))
    return folderDrop(source, target.path);
  if (!same) return { kind: 'blocked', reason: '请拖到目标文件夹上' };
  // At the centre of a file, choose the far side so dropping on a neighbour swaps them.
  const after =
    Math.abs(ratio - 0.5) < 0.08
      ? siblings.indexOf(source) < siblings.indexOf(target)
      : ratio >= 0.5;
  return { kind: after ? 'after' : 'before', target };
}

type Options = {
  enabled: () => boolean;
  entry: (path: string) => TreeEntry | undefined;
  siblings: (parent: string) => TreeEntry[];
  reorder: (
    parent: string,
    entries: TreeEntry[],
    path: string,
    anchor: string,
    after: boolean,
  ) => void;
  move: (entry: TreeEntry, folder: string) => void;
  expand: (folder: string) => void;
};

export function useLibraryDrag(options: Options) {
  const start = useRowDrag<LibraryDrop>();

  function rowFor(event: Event) {
    return (event.target as Element).closest<HTMLElement>('[data-library-path]');
  }
  function keydown(event: KeyboardEvent) {
    if (
      !event.altKey ||
      event.ctrlKey ||
      event.metaKey ||
      event.shiftKey ||
      !['ArrowUp', 'ArrowDown'].includes(event.key) ||
      !options.enabled()
    )
      return;
    const row = rowFor(event);
    if (!row || !(event.target as Element).closest('.tree-select,.folder-entry-open')) return;
    const source = options.entry(row.dataset.libraryPath!);
    if (!source) return;
    event.preventDefault();
    event.stopPropagation();
    const parent = entryParent(source),
      siblings = options.siblings(parent);
    const after = event.key === 'ArrowDown';
    const anchor = siblings[siblings.indexOf(source) + (after ? 1 : -1)];
    if (anchor) {
      options.reorder(parent, siblings, source.path, anchor.path, after);
      requestAnimationFrame(() => row.scrollIntoView({ block: 'nearest' }));
    }
  }

  function pointerdown(event: PointerEvent) {
    if (event.button !== 0 || !event.isPrimary || !options.enabled()) return;
    const el = event.target as Element;
    if (el.closest('.tree-toggle,.tree-more,.folder-entry-more,.folder-entry-actions')) return;
    const row = rowFor(event);
    if (!row) return;
    const source = options.entry(row.dataset.libraryPath!);
    if (!source) return;
    const parent = entryParent(source);
    let siblings: TreeEntry[] | undefined;
    start(event, row, {
      enabled: () => options.enabled() && options.entry(source.path) === source,
      targets: '[data-library-path],[data-library-folder]',
      scroller: '.tree-scroll,.folder-view',
      marker: 'libraryDrop',
      hintClass: 'library-drag-hint',
      resolve(node, ratio) {
        if (node.dataset.libraryFolder !== undefined)
          return folderDrop(source, node.dataset.libraryFolder);
        const target = options.entry(node.dataset.libraryPath!);
        if (target) return rowDrop(source, target, ratio, (siblings ??= options.siblings(parent)));
      },
      expand(drop, node) {
        if (node.classList.contains('tree-row') && drop.kind === 'inside')
          options.expand(drop.folder);
      },
      describe(drop) {
        if (!drop) return '拖到行间排序，拖到文件夹内移入';
        if (drop.kind === 'blocked') return drop.reason;
        if (drop.kind === 'inside') return '移入 ' + (drop.folder || '笔记本根目录');
        return '排在「' + drop.target.name + '」' + (drop.kind === 'before' ? '之前' : '之后');
      },
      apply(drop) {
        if (drop.kind === 'blocked') return;
        if (drop.kind === 'inside') options.move(source, drop.folder);
        else
          options.reorder(
            parent,
            options.siblings(parent),
            source.path,
            drop.target.path,
            drop.kind === 'after',
          );
      },
    });
  }
  return { pointerdown, keydown };
}
