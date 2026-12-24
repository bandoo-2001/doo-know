type Change = { path: string; code: string };

// Match the familiar light-theme Git colors used by code editors.
function status(code: string) {
  if (['DD', 'AU', 'UD', 'UA', 'DU', 'AA', 'UU'].includes(code))
    return { color: '#ad0707', title: '存在合并冲突', priority: 5 };
  if (code.includes('D')) return { color: '#ad0707', title: '文件已删除', priority: 4 };
  if (/[MT]/.test(code)) return { color: '#895503', title: '文件已修改', priority: 3 };
  if (/[RC]/.test(code)) return { color: '#6c6cc4', title: '文件已重命名或复制', priority: 2 };
  if (code === '??' || code.includes('A'))
    return {
      color: '#587c0c',
      title: code === '??' ? '新增文件，尚未纳入 Git 版本管理' : '新增文件，已暂存',
      priority: 1,
    };
  return { color: '#646464', title: '文件包含变更', priority: 0 };
}

// Index all changed paths once per status snapshot. A direct change wins over
// its descendants, and equal-priority children retain their original order.
export function indexGitDecorations(changes: readonly Change[]) {
  const result = new Map<string, ReturnType<typeof status>>();
  for (const { path, code } of changes) {
    if (!result.has(path)) result.set(path, status(code));
  }
  const direct = new Set(result.keys());
  for (const { path, code } of changes) {
    const change = status(code);
    for (let i = path.indexOf('/'); i >= 0; i = path.indexOf('/', i + 1)) {
      const parent = path.slice(0, i);
      if (direct.has(parent) || (result.get(parent)?.priority ?? -1) >= change.priority) continue;
      result.set(parent, { ...change, title: '目录包含变更：' + change.title });
    }
  }
  return result;
}

export function gitDecoration(changes: Change[], path: string) {
  return indexGitDecorations(changes).get(path);
}
