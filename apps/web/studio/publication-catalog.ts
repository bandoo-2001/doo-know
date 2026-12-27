import type { TreeEntry } from '../../../shared/contracts';
import type { BlogDashboard } from '../../../shared/blog-contracts';
import type { PublicationList } from '../../../shared/folder-views';
import type { FormOverview, SiteOverview } from '../../../shared/publication-overview';

export type PublicationTarget = 'blog' | 'sites' | 'light-apps' | 'shares' | 'folders';
export type SharedSource = { id: string; path: string; permission: string; expires: number | null };
export type PublicationRow = {
  key: string;
  target: PublicationTarget;
  name: string;
  source: string;
  search?: string;
  manage: string;
  status: string;
  public: boolean;
  sourceNoteId?: string;
  id: string;
  expires?: number | null;
  repair?: boolean;
  editable?: boolean;
};
export function publicationRows(
  input: {
    entries: TreeEntry[];
    shares: SharedSource[];
    directories?: PublicationList;
    blog?: BlogDashboard;
    sites: SiteOverview[];
    forms: FormOverview[];
  },
  now = Date.now(),
) {
  const paths = new Map(
    input.entries.filter((e) => e.type === 'note' && e.id).map((e) => [e.id!, e.path]),
  );
  const rows: PublicationRow[] = [];
  for (const item of input.shares) {
    const expired = item.expires !== null && item.expires <= now;
    const editable = item.permission === 'edit';
    rows.push({
      key: 'share:' + item.id,
      id: item.id,
      target: 'shares',
      name: item.path,
      source: '笔记原文 · 随保存同步',
      status: expired ? '已到期' : editable ? '允许编辑' : '只读',
      editable,
      public: !expired,
      sourceNoteId: item.id,
      manage: '停止分享',
      expires: item.expires,
    });
  }
  for (const item of input.directories?.items || []) {
    const expired = item.entry === 'expired' || (item.expiresAt !== null && item.expiresAt <= now);
    const missing = item.entry === 'unavailable';
    rows.push({
      key: 'folder:' + item.id,
      id: item.id,
      target: 'folders',
      name: item.folder,
      source: '目录文件 · 跟随原件 /' + item.slug,
      manage: '停止发布',
      public: !expired && !missing,
      status: missing ? '不可用' : expired ? '已到期' : '公开',
      repair: missing,
      expires: item.expiresAt,
    });
  }
  for (const post of input.blog?.posts || []) {
    if (post.state !== 'published') continue;
    const enabled = !!input.blog?.settings.enabled;
    const path = paths.get(post.sourceNoteId) || post.sourceTitle;
    rows.push({
      key: 'blog:' + post.id,
      id: post.id,
      target: 'blog',
      name: post.title || post.sourceTitle,
      source: '文章副本 · ' + path,
      search: post.slug + ' ' + post.sourceTitle,
      status: !enabled
        ? '博客已关闭'
        : post.hasUnpublishedChanges
          ? '已发布 · 有更新待发布'
          : '已发布',
      public: enabled,
      sourceNoteId: paths.has(post.sourceNoteId) ? post.sourceNoteId : undefined,
      manage: '管理文章',
    });
  }
  for (const site of input.sites) {
    if (!site.pages?.length) {
      rows.push({
        key: 'site:' + site.id,
        target: 'sites',
        id: site.id,
        name: site.title,
        source: '文档站',
        manage: '管理站点',
        public: site.enabled,
        repair: site.needsApproval,
        status: site.needsApproval
          ? '待重新授权'
          : site.enabled
            ? '站点开启 · ' + site.articles + ' 篇公开'
            : '未公开',
        expires: site.nextExpiry,
      });
    }
    for (const page of site.pages || []) {
      const path = page.sourceNoteId ? paths.get(page.sourceNoteId) : undefined;
      const expired = page.end !== null && page.end <= now;
      rows.push({
        key: 'page:' + site.id + '-' + page.id,
        id: site.id,
        target: 'sites',
        name: page.title,
        source:
          '文档站副本 · ' +
          site.title +
          ' · ' +
          (path || (page.sourceNoteId ? '原文未载入' : '旧副本未记录原文')),
        search: page.section,
        sourceNoteId: path ? page.sourceNoteId : undefined,
        public: site.enabled && !expired,
        status: expired ? '已到期' : '已发布',
        expires: page.end,
        manage: '管理站点',
      });
    }
  }
  for (const form of input.forms) {
    rows.push({
      key: 'form:' + form.id,
      id: form.id,
      target: 'light-apps',
      name: form.title,
      source: '表单 · 不公开表中记录',
      manage: '管理表单',
      public: form.published && !form.changed,
      repair: form.changed,
      status: form.changed ? '待重新授权' : form.published ? '仅允许提交' : '未公开',
    });
  }
  return rows;
}
export function expiring(row: PublicationRow, now: number) {
  return row.public && !!row.expires && row.expires > now && row.expires - now <= 7 * 86400000;
}
