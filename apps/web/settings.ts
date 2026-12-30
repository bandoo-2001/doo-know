import type { SettingsSection } from '../../shared/settings-contracts';
export const settingsSections: {
  key: SettingsSection;
  label: string;
  icon: string;
  description: string;
}[] = [
  {
    key: 'editor',
    label: '通用与编辑',
    icon: 'file',
    description: '设置当前设备上的阅读与编辑习惯。',
  },
  {
    key: 'library',
    label: '知识库与存储',
    icon: 'book',
    description: '导入导出资料，整理存储空间，检查附件与引用。',
  },
  {
    key: 'git',
    label: 'Git 版本管理',
    icon: 'git-branch',
    description: '设置提交署名、查看仓库状态和同步云端。',
  },
  {
    key: 'search',
    label: '搜索与索引',
    icon: 'search',
    description: '查看当前可用的搜索能力及索引状态。',
  },
  {
    key: 'ai',
    label: 'AI 设置',
    icon: 'sparkles',
    description: '连接模型，指定不同用途的默认模型，管理私人目录、记忆与用量。',
  },
  {
    key: 'backup',
    label: '备份与恢复',
    icon: 'shield',
    description: '创建加密备份、恢复独立副本并处理异常写入。',
  },
  {
    key: 'status',
    label: '后台状态',
    icon: 'task',
    description: '查看后台任务、搜索准备、索引更新与写入状态。',
  },
  {
    key: 'mcp',
    label: 'MCP 连接',
    icon: 'plug',
    description: '管理 MCP 服务、客户端授权和调用记录。',
  },
  { key: 'account', label: '账号与安全', icon: 'lock', description: '管理密码和登录设备。' },
  {
    key: 'about',
    label: '关于与诊断',
    icon: 'help',
    description: '查看版本、使用帮助和脱敏诊断。',
  },
];
export function normalizeSettingsSection(value?: string): SettingsSection {
  if (value === 'maintenance') return 'backup';
  return settingsSections.some((item) => item.key === value)
    ? (value as SettingsSection)
    : 'editor';
}
