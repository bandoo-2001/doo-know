import {
  tools,
  workspaceApps,
  type AppDestination,
  type AppTool,
  type WorkspaceAppId,
} from '../app-catalog';

const appPages = {
  projects: '项目空间',
  database: 'Mini 数据库',
  'light-apps': '轻应用',
  reading: '阅读与摘录',
  library: '资料与隐私',
} as const;
const toolPages = {
  today: '今日工作台',
  inbox: '统一收集箱',
  cross: '跨目录笔记',
  offline: '离线笔记',
  planner: '排期与统计',
  relations: '关系地图',
  sites: '文档站',
  media: '媒体与识别',
  ocr: '媒体与识别',
  public: '资料与隐私',
  sync: '资料与隐私',
} as const;
export function studioPage({ app, tool }: AppDestination) {
  if (tool) return tool in toolPages ? toolPages[tool as keyof typeof toolPages] : undefined;
  return app && app in appPages ? appPages[app as keyof typeof appPages] : undefined;
}
export type StudioPage = NonNullable<ReturnType<typeof studioPage>>;

export function sectionGroup({ app, tool }: AppDestination) {
  const meta = workspaceApps.find((item) => item.id === app);
  const group =
    tool === 'sync' ? '同步设置' : tool === 'offline' || tool === 'cross' ? '笔记' : '个人工作台';
  const title = meta?.name ?? group;
  const primary: Partial<Record<WorkspaceAppId, string>> = {
    blog: '博客',
    reading: '阅读与摘录',
    graph: '笔记与概念',
    library: '文件检查',
    'to-doo': '任务与日历',
  };
  const tabs: { label: string; tool?: AppTool }[] = [];
  if (app && primary[app]) tabs.push({ label: primary[app]! });
  for (const item of tools) {
    if (item.app !== app) continue;
    if (
      !app &&
      !(
        group === '个人工作台' ? ['today', 'inbox'] : group === '笔记' ? ['cross', 'offline'] : []
      ).includes(item.id)
    )
      continue;
    const tab = { label: item.label, tool: item.id };
    if (item.id === 'public') tabs.unshift(tab);
    else tabs.push(tab);
  }
  return { title, tabs };
}
