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
      { id: 'notes', label: '笔记关系', icon: 'file', disabled },
      { id: 'knowledge', label: '概念关系', icon: 'share', disabled },
      { id: 'relations', label: '手工关系', icon: 'graph', disabled },
      { id: 'discover', label: '知识发现', icon: 'sparkles', disabled },
      { id: 'review', label: '关系审核', icon: 'check', badge: status?.suggested, disabled },
      { id: 'tasks', label: '后台分析', icon: 'task', badge: status?.pending, disabled },
      { id: 'ask', label: '图谱问答', icon: 'help', disabled },
      { id: 'views', label: '视图与导出', icon: 'star', disabled },
    ],
    utilities: [{ id: 'model', label: '模型设置', icon: 'settings', disabled }],
    onSelect,
  };
}
