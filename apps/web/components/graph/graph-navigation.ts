import type { WorkspaceMainMenuDefinition } from '../../workspace-main-menu';

export function graphNavigation(
  activeId: string,
  onSelect: WorkspaceMainMenuDefinition['onSelect'],
  status?: { pending?: number; suggested?: number },
  disabled = false,
): WorkspaceMainMenuDefinition {
  return {
    id: 'graph',
    label: '知识图谱',
    icon: 'share',
    activeId,
    items: [
      { id: 'knowledge', label: '知识图谱', icon: 'share', disabled },
      { id: 'notes', label: '笔记图谱', icon: 'file', disabled },
      { id: 'review', label: '关系审核', icon: 'check', badge: status?.suggested, disabled },
      { id: 'tasks', label: '后台分析', icon: 'task', badge: status?.pending, disabled },
      { id: 'relations', label: '关系地图', icon: 'graph', disabled },
      { id: 'ask', label: '图谱问答', icon: 'help', disabled },
      { id: 'views', label: '视图与导出', icon: 'star', disabled },
    ],
    utilities: [{ id: 'model', label: '模型设置', icon: 'settings', disabled }],
    onSelect,
  };
}
