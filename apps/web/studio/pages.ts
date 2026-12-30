import {
  tools,
  workspaceApps,
  type AppDestination,
  type AppTool,
  type WorkspaceAppId,
} from '../app-catalog';

const appPages = {
  projects: '项目空间',
  reading: '阅读与摘录',
} as const;
const toolPages = {
  inbox: '统一收集箱',
  cross: '跨目录笔记',
  offline: '离线笔记',
  planner: '排期与统计',
  relations: '知识图谱',
  discover: '知识图谱',
  sites: '文档站',
  media: '媒体与识别',
  ocr: '媒体与识别',
  public: '公开范围',
  sync: '同步设置',
} as const;
export function studioPage({ app, tool }: AppDestination) {
  if (tool) return tool in toolPages ? toolPages[tool as keyof typeof toolPages] : undefined;
  return app && app in appPages ? appPages[app as keyof typeof appPages] : undefined;
}
export type StudioPage = NonNullable<ReturnType<typeof studioPage>>;

export function sectionGroup({ app, tool }: AppDestination) {
  const meta = workspaceApps.find((item) => item.id === app);
  const title = meta?.name ?? (tool === 'sync' ? '同步设置' : tool === 'ocr' ? '图片识别' : '笔记');
  const primary: Partial<Record<WorkspaceAppId, string>> = {
    blog: '博客',
    reading: '阅读与摘录',
    'to-doo': '任务与日历',
  };
  const tabs: { label: string; tool?: AppTool }[] = [];
  if (app && primary[app]) tabs.push({ label: primary[app]! });
  for (const item of tools) {
    if (app === 'graph' || item.app !== app) continue;
    if (!app && (title !== '笔记' || !['inbox', 'cross', 'offline'].includes(item.id))) continue;
    const tab = { label: item.label, tool: item.id };
    if (item.id === 'public') tabs.unshift(tab);
    else tabs.push(tab);
  }
  return { title, tabs };
}
