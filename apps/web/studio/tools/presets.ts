import {
  preparePlan,
  type ToolPlan,
  type ToolData,
  type ToolProfile,
} from '../../../../shared/personal-tools';
import { enumValues } from '../../../../shared/mini-fields';

export const presets = [
  {
    name: '个人账本',
    prompt: '做一个个人账本，区分收入和支出，按类别显示支出占比，按月显示支出趋势。',
    icon: 'book',
    make: () =>
      preparePlan({
        title: '个人账本',
        description: '记录每一笔收支，了解钱花在了哪里。',
        theme: '青松',
        icon: 'book',
        fields: [
          { name: '事项', required: true },
          { name: '金额', kind: '数字', required: true },
          { name: '收支', kind: '枚举', options: '支出,收入', initial: '支出', required: true },
          { name: '分类', kind: '枚举', options: '餐饮,交通,居家,购物,工资,其他', required: true },
          { name: '日期', kind: '日期', required: true },
          { name: '备注' },
        ],
        metrics: ['支出', '收入'].map((key) => ({
          title: '总' + key,
          operation: '合计',
          value: '金额',
          unit: '元',
          where: { field: '收支', equals: key },
        })),
        charts: [
          {
            type: '环形图',
            title: '支出构成',
            group: '分类',
            operation: '合计',
            value: '金额',
            unit: '元',
            where: { field: '收支', equals: '支出' },
          },
          {
            type: '折线图',
            title: '月度支出',
            group: '日期',
            period: '月',
            operation: '合计',
            value: '金额',
            unit: '元',
            where: { field: '收支', equals: '支出' },
          },
        ],
      }),
  },
  {
    name: '家庭资产',
    prompt:
      '帮我建立家庭资产管理工具，卡片展示物品、分类、位置、价格、购买日和保修到期日，按房间统计数量和分类统计价值。',
    icon: 'apps',
    make: () =>
      preparePlan({
        title: '家庭资产',
        description: '查看家中物品、所在位置和保修日期。',
        theme: '靛蓝',
        icon: 'apps',
        layout: '卡片',
        fields: [
          { name: '物品', required: true },
          { name: '分类', kind: '枚举', options: '数码,家电,家具,其他' },
          { name: '位置', kind: '枚举', options: '客厅,卧室,书房,厨房,其他' },
          { name: '购入价格', kind: '数字' },
          { name: '保修到期', kind: '日期' },
          { name: '购买日期', kind: '日期' },
        ],
        metrics: [
          { title: '购入总额', value: '购入价格', operation: '合计', unit: '元' },
          { title: '平均价格', value: '购入价格', operation: '平均', unit: '元' },
        ],
        charts: [
          {
            title: '资产分类',
            type: '环形图',
            group: '分类',
            operation: '合计',
            value: '购入价格',
            unit: '元',
          },
          { title: '房间分布', type: '柱状图', group: '位置', operation: '计数', unit: '件' },
        ],
      }),
  },
  {
    name: '车辆养护',
    prompt:
      '生成车辆养护日志，记录每次保养的日期、里程、项目、分类和费用，统计各类支出和每月花费。',
    icon: 'stats',
    make: () =>
      preparePlan({
        title: '车辆养护',
        description: '按里程追踪维修保养和用车开支。',
        theme: '海蓝',
        icon: 'stats',
        fields: [
          { name: '项目', required: true },
          { name: '日期', kind: '日期', required: true },
          { name: '分类', kind: '枚举', options: '保养,维修,清洁,轮胎,其他' },
          { name: '里程', kind: '数字' },
          { name: '费用', kind: '数字', required: true },
          { name: '备注' },
        ],
        metrics: [
          { title: '总开支', operation: '合计', value: '费用', unit: '元' },
          { title: '最新里程', operation: '最大', value: '里程', unit: '公里' },
        ],
        charts: [
          {
            title: '分类开支',
            type: '柱状图',
            group: '分类',
            operation: '合计',
            value: '费用',
            unit: '元',
          },
          {
            title: '每月费用',
            type: '折线图',
            group: '日期',
            period: '月',
            operation: '合计',
            value: '费用',
            unit: '元',
          },
        ],
      }),
  },
  {
    name: '读书记录',
    prompt:
      '做一个私人阅读工具，用卡片展示书名、作者、阅读状态和五星评分，统计阅读状态和每月读完的书。',
    icon: 'star',
    make: () =>
      preparePlan({
        title: '读书记录',
        description: '收集想读的书，记录读完日期与评分。',
        theme: '琥珀',
        icon: 'star',
        layout: '卡片',
        fields: [
          { name: '书名', required: true },
          { name: '作者' },
          {
            name: '状态',
            kind: '枚举',
            options: '想读,在读,读完',
            initial: '想读',
            required: true,
          },
          { name: '评分', kind: '评分' },
          { name: '读完日期', kind: '日期' },
          { name: '书评' },
        ],
        metrics: [
          {
            title: '已读完',
            operation: '计数',
            unit: '本',
            where: { field: '状态', equals: '读完' },
          },
          { title: '平均评分', operation: '平均', value: '评分', unit: '分' },
        ],
        charts: [
          { title: '阅读进度', type: '环形图', group: '状态', operation: '计数', unit: '本' },
          {
            title: '每月读完',
            type: '柱状图',
            group: '读完日期',
            period: '月',
            operation: '计数',
            unit: '本',
            where: { field: '状态', equals: '读完' },
          },
        ],
      }),
  },
];
const labels: Record<string, string[]> = {
  个人账本: ['早餐', '公交卡充值', '日用品', '咖啡豆', '月薪', '电影票'],
  家庭资产: ['无线耳机', '冰箱', '书桌', '台灯', '相机', '洗衣机'],
  车辆养护: ['更换机油', '修补漆面', '精洗', '轮胎换位', '更换雨刮', '更换空滤'],
  读书记录: ['海上花园', '城市漫游', '松林手记', '回到山谷', '月下书简', '雨季来信'],
};
export function sampleTool(plan: ToolPlan): ToolData {
  const { title, fields: input, ...profile } = plan;
  const fields = input.map((f, i) => ({ ...f, id: 'field' + i }));
  const rows = Array.from({ length: 6 }, (_, index) => {
    const cells: Record<string, string> = {};
    for (const f of fields) {
      const amount = [28, 120, 66, 156, 650, 78][index];
      switch (f.kind) {
        case '数字':
          cells[f.id] = String(f.name === '里程' ? 15000 + index * 1000 : amount);
          break;
        case '日期':
          cells[f.id] = new Date(Date.UTC(2026, index, 8)).toISOString().slice(0, 10);
          break;
        case '枚举': {
          const choices = enumValues(f);
          cells[f.id] =
            f.name === '收支' && choices.includes('收入') && choices.includes('支出')
              ? index === 4
                ? '收入'
                : '支出'
              : choices[index % choices.length] || '';
          break;
        }
        case '网址':
          cells[f.id] = 'https://example.org/';
          break;
        case '进度':
          cells[f.id] = String((index + 1) * 15);
          break;
        case '评分':
          cells[f.id] = String(3 + (index % 3));
          break;
        default:
          cells[f.id] =
            f.name === profile.primary
              ? labels[title]?.[index] || '示例 ' + (index + 1)
              : f.initial || f.name + ' ' + (index + 1);
      }
    }
    return { id: 'demo' + index, cells };
  });
  return {
    id: 'demo',
    title,
    profile,
    fields,
    rows,
    table: '',
    database: '',
    scope: '',
    studioVersion: 0,
    version: 0,
    partial: false,
  };
}
export const themeColors: Record<ToolProfile['theme'], string> = {
  青松: '#157365',
  靛蓝: '#4d5cc5',
  琥珀: '#a35d1e',
  紫藤: '#8555bd',
  玫瑰: '#b4476a',
  海蓝: '#206fa7',
};
