// Public app IDs are bookmarks. "blog" remains the original blog editor URL.
export const workspaceApps = [
  {
    id: 'projects',
    name: '项目空间',
    icon: 'folder',
    description: '汇集项目资料、任务、日程和复盘。',
    aliases: '项目管理',
  },
  {
    id: 'to-doo',
    name: 'To Doo',
    icon: 'task',
    description: '安排任务与日历，跟踪习惯和目标。',
    aliases: '待办 清单 todo todoo',
  },
  {
    id: 'reading',
    name: '阅读中心',
    icon: 'book',
    description: '继续阅读，整理摘录和媒体笔记。',
    aliases: '阅读与摘录 稍后读 批注',
  },
  {
    id: 'graph',
    name: '知识图谱',
    icon: 'share',
    description: '探索笔记联系，核对关系和来源。',
    aliases: '笔记图谱 关系审核 概念关系 笔记关系',
  },
  {
    id: 'assistant',
    name: '知识助手',
    icon: 'sparkles',
    description: '查找引用，研究资料，回顾会话。',
    aliases: 'AI 知识助手 多文档研究',
  },
  {
    id: 'blog',
    name: '分享与发布',
    icon: 'monitor',
    description: '管理博客、文档站和公开链接。',
    aliases: '发布中心 公开范围 发布管理',
  },
] as const;
export const primaryApps = ['reading', 'projects', 'to-doo'] as const;
export const secondaryApps = workspaceApps.filter(
  (item) => !primaryApps.some((id) => id === item.id),
);
export type WorkspaceAppId = (typeof workspaceApps)[number]['id'];
export function knownApp(value: unknown): value is WorkspaceAppId {
  return workspaceApps.some((app) => app.id === value);
}

export const tools = [
  { id: 'inbox', app: undefined, label: '统一收集箱', icon: 'download', aliases: '分流' },
  { id: 'cross', app: undefined, label: '跨目录笔记', icon: 'list', aliases: '跨目录视图' },
  { id: 'offline', app: undefined, label: '离线笔记', icon: 'hard-drive', aliases: '离线阅读' },
  { id: 'sync', app: undefined, label: '同步设置', icon: 'cloud', aliases: '隐私设置' },
  {
    id: 'planner',
    app: 'to-doo',
    label: '排期与统计',
    icon: 'calendar',
    aliases: '工作量 任务排期',
  },
  {
    id: 'relations',
    app: 'graph',
    label: '手工关系',
    icon: 'graph',
    aliases: '关系地图 关系历史 阅读路线',
  },
  {
    id: 'discover',
    app: 'graph',
    label: '知识发现',
    icon: 'sparkles',
    aliases: '知识缺口 主题与审查 聚类 资料合并',
  },
  {
    id: 'media',
    app: 'reading',
    label: '电子书与音视频',
    icon: 'book',
    aliases: 'EPUB 媒体与识别 时间点笔记',
  },
  { id: 'ocr', app: undefined, label: '图片识别', icon: 'image', aliases: 'OCR 识别文字' },
  { id: 'public', app: 'blog', label: '公开范围', icon: 'shield', aliases: '发布概览' },
  { id: 'sites', app: 'blog', label: '文档站', icon: 'monitor', aliases: '站点' },
  { id: 'shares', app: 'blog', label: '分享链接', icon: 'link', aliases: '共享链接 单篇分享' },
  { id: 'folders', app: 'blog', label: '已发布目录', icon: 'folder', aliases: '目录发布' },
] as const;
export type AppTool = (typeof tools)[number]['id'];
export const locationKeys = ['tool', 'project', 'post', 'site', 'graphNote', 'graphView'] as const;
export type AppLocation = { tool?: AppTool } & Partial<
  Record<Exclude<(typeof locationKeys)[number], 'tool'>, string>
>;
export type AppDestination = AppLocation & { app?: WorkspaceAppId };
export function appHome(app: WorkspaceAppId): AppDestination {
  return app === 'blog' ? { app, tool: 'public' } : { app };
}
export function toolDestination(tool: AppTool): AppDestination {
  return { app: tools.find((t) => t.id === tool)?.app, tool };
}
// Only the owning app may restore a selection. Never serialize filters or private titles.
export function appLocation({
  app,
  tool,
  project,
  post,
  site,
  graphNote,
  graphView,
}: AppDestination): AppLocation {
  const location: AppLocation = {};
  if (tools.some((t) => t.app === app && t.id === tool)) location.tool = tool;
  const valid = (value?: string) => !!value && /^[A-Za-z0-9_-]{1,128}$/.test(value);
  if (app === 'projects' && valid(project)) location.project = project;
  if (app === 'blog' && !tool && valid(post)) location.post = post;
  if (location.tool === 'sites' && valid(site)) location.site = site;
  if (app === 'graph' && !tool && (graphView === 'notes' || graphView === 'knowledge'))
    location.graphView = graphView;
  if (app === 'graph' && valid(graphNote)) location.graphNote = graphNote;
  return location;
}
export const appCommands = [
  ...workspaceApps.map((item) => ({
    id: 'app:' + item.id,
    label: item.name,
    icon: item.icon,
    aliases: item.aliases,
    destination: appHome(item.id),
  })),
  ...tools.map((item) => ({
    id: 'tool:' + item.id,
    label: item.label,
    icon: item.icon,
    aliases: item.aliases,
    destination: toolDestination(item.id),
  })),
  ...(['notes', 'knowledge'] as const).map((graphView) => ({
    id: 'graph:' + graphView,
    label: graphView === 'notes' ? '笔记关系' : '概念关系',
    icon: 'graph',
    aliases: graphView === 'notes' ? '笔记图谱' : '概念图谱',
    destination: { app: 'graph', graphView } as AppDestination,
  })),
  {
    id: 'open:blog',
    label: '博客',
    icon: 'book',
    aliases: '个人博客 文章管理',
    destination: { app: 'blog' } as AppDestination,
  },
];

export const taskDestinations = [
  { label: '全部任务', aliases: '任务 所有任务', icon: 'task', section: 'tasks', filter: 'all' },
  { label: '今天', aliases: '今日任务', icon: 'task', section: 'tasks', filter: 'today' },
  {
    label: '任务收集箱',
    aliases: '待办收集箱',
    icon: 'download',
    section: 'tasks',
    filter: 'inbox',
  },
  { label: '习惯', aliases: '打卡 每日习惯', icon: 'habits', section: 'habits' },
  { label: '纪念日', aliases: '生日', icon: 'anniversaries', section: 'anniversaries' },
  { label: '看板', aliases: '任务看板', icon: 'apps', section: 'board' },
  { label: '四象限', aliases: '矩阵', icon: 'matrix', section: 'matrix' },
  { label: '时间线', aliases: '时间轴', icon: 'calendar', section: 'timeline' },
  { label: '专注', aliases: '番茄钟', icon: 'focus', section: 'focus' },
  { label: '统计与复盘', aliases: '复盘', icon: 'stats', section: 'stats' },
  { label: 'To Doo 设置', aliases: '任务设置', icon: 'settings', section: 'settings' },
] as const;
