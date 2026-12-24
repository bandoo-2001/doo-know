import type { NoteTaskPage } from '../../shared/note-tasks';

export const templates = {
  blank: { name: '空白笔记', body: '# {{标题}}\n\n' },
  daily: {
    name: '日记',
    body: '---\ndate: "{{日期}}"\ntags: [日记]\n---\n# {{日期}} · {{星期}}\n\n## 今日计划\n\n- [ ] \n\n## 记录\n\n## 今日回顾\n',
  },
  weekly: {
    name: '周记',
    body: '---\ndate: "{{开始日期}}"\ntags: [周记]\n---\n# {{周次}} 周记\n\n{{开始日期}} 至 {{结束日期}}\n\n## 本周成果\n\n## 遇到的问题\n\n## 下周计划\n\n- [ ] \n',
  },
  monthly: {
    name: '月报',
    body: '---\ndate: "{{开始日期}}"\ntags: [月报]\n---\n# {{月份}} 月报\n\n## 目标进展\n\n## 本月总结\n\n## 下月计划\n\n- [ ] \n',
  },
  meeting: {
    name: '会议记录',
    body: '---\ndate: "{{日期}}"\ntags: [会议]\n---\n# {{标题}}\n\n参会人：\n\n## 议题\n\n## 会议结论\n\n## 行动事项\n\n- [ ] \n',
  },
  book: {
    name: '读书笔记',
    body: '---\ndate: "{{日期}}"\ntags: [阅读]\nstatus: 在读\n作者: ""\n评分: 0\n---\n# {{标题}}\n\n## 摘录\n\n## 我的思考\n',
  },
  project: {
    name: '项目管理',
    body: '---\ndate: "{{日期}}"\ntags: [项目]\nstatus: 进行中\n---\n# {{标题}}\n\n## 目标\n\n## 里程碑\n\n## 下一步\n\n- [ ] \n',
  },
  custom: { name: '使用已有 Markdown 笔记', body: '' },
};
export type TemplateKey = keyof typeof templates;
export const periods = ['daily', 'weekly', 'monthly'] as const;
export type Period = (typeof periods)[number];
export function periodic(key: TemplateKey): key is Period {
  return periods.some((p) => p === key);
}
export function dayKey(d = new Date()) {
  return [
    d.getFullYear(),
    String(d.getMonth() + 1).padStart(2, '0'),
    String(d.getDate()).padStart(2, '0'),
  ].join('-');
}
export function periodInfo(key: TemplateKey, date: string) {
  const d = new Date(date + 'T12:00:00');
  if (!Number.isFinite(d.getTime()) || dayKey(d) !== date) throw Error('请选择有效日期');
  const monday = new Date(d);
  monday.setDate(d.getDate() - ((d.getDay() + 6) % 7));
  const thursday = new Date(monday);
  thursday.setDate(monday.getDate() + 3);
  const weekYear = thursday.getFullYear();
  const weekNumber = Math.ceil(
    ((Date.UTC(weekYear, thursday.getMonth(), thursday.getDate()) - Date.UTC(weekYear, 0, 1)) /
      86400000 +
      1) /
      7,
  );
  const week = weekYear + '-W' + String(weekNumber).padStart(2, '0');
  const month = date.slice(0, 7);
  const start = new Date(key === 'weekly' ? monday : d);
  if (key === 'monthly') start.setDate(1);
  start.setHours(0, 0, 0, 0);
  const end = new Date(start);
  if (key === 'monthly') end.setMonth(start.getMonth() + 1);
  else end.setDate(start.getDate() + (key === 'weekly' ? 7 : 1));
  const last = new Date(end.getTime() - 1);
  const from = dayKey(start),
    to = dayKey(last);
  return {
    name: key === 'weekly' ? week + ' 周记' : key === 'monthly' ? month + ' 月报' : date + ' 日记',
    range: { from, to, start: start.toISOString(), end: end.toISOString() },
    vars: {
      日期: date,
      周次: week,
      月份: month,
      星期: '星期' + '日一二三四五六'[d.getDay()],
      开始日期: from,
      结束日期: to,
    },
  };
}
export function renderTemplate(
  key: TemplateKey,
  date: string,
  name: string,
  custom = '',
  tasks?: NoteTaskPage,
) {
  const source = key === 'custom' ? custom : templates[key].body;
  if (!source.trim()) throw Error('请选择有内容的 Markdown 模板');
  const vars: Record<string, string> = {
    ...periodInfo(key, date).vars,
    标题: name.replace(/\.md$/i, ''),
  };
  const safeTitle = (title: string) =>
    title.replace(/[\r\n]+/g, ' ').replace(/[\\`*_{}[\]()<>#!|~]/g, '\\$&');
  const lines = (done: boolean) =>
    tasks!.items
      .filter((t) => (t.status === 'done') === done)
      .map((t) => '- ' + safeTitle(t.title))
      .join('\n') || '暂无';
  if (tasks) {
    if (tasks.total > tasks.items.length) throw Error('本期任务过多，请缩短周期或取消带入任务');
    if ((tasks.schedule?.length ?? 0) > 100) throw Error('本期日程过多，请缩短周期或取消带入任务');
    vars.待办任务 = vars.今日待办 = lines(false);
    vars.已完成任务 = lines(true);
    vars.今日日程 = vars.本期日程 =
      tasks.schedule
        ?.map((e) => '- ' + e.date + ' ' + (e.time || '全天') + ' ' + safeTitle(e.title))
        .join('\n') || '暂无';
  }
  let body = source.replace(/\{\{([^{}\n]+)\}\}/g, (s, key) =>
    Object.hasOwn(vars, key) ? vars[key] : s,
  );
  if (tasks && !/\{\{(待办任务|今日待办|已完成任务|今日日程|本期日程)\}\}/.test(source))
    body +=
      '\n## 本期任务快照\n\n### 日程\n\n' +
      vars.本期日程 +
      '\n\n### 计划与到期\n\n' +
      vars.待办任务 +
      '\n\n### 已完成\n\n' +
      vars.已完成任务 +
      '\n';
  return body;
}
