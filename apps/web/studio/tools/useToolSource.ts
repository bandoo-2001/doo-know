import { computed, ref } from 'vue';
import type { LightConfig } from '../../../../shared/light-apps';
import { ownerColumns, writable } from '../../../../shared/light-apps';
import type { MiniField, MiniTable } from '../../../../shared/studio';
import {
  defaultProfile,
  toolPlanSchema,
  type ToolContext,
  type ToolPlan,
} from '../../../../shared/personal-tools';

type SourceOptions = {
  tables: { table: MiniTable; label: string; count?: number }[];
  tools: (LightConfig & { changed: boolean })[];
};
export type ToolBinding = {
  table: string;
  fields: string[];
  app?: { version: number; designVersion: number };
};
export type ToolSource = {
  id: string;
  binding: ToolBinding;
  base: ToolPlan;
  context: ToolContext;
  label: string;
  total: number;
};
function asDefinition(f: MiniField): ToolContext['fields'][number] {
  if (!writable(f)) throw Error('仅支持普通字段');
  return { name: f.name, kind: f.kind as ToolContext['fields'][number]['kind'] };
}
export function useToolSource(props: SourceOptions) {
  const sourceId = ref(''),
    selectedIds = ref<string[]>([]);
  const adjusting = computed(() => sourceId.value.startsWith('app:'));
  const target = computed(() =>
    props.tools.find((a) => sourceId.value === 'app:' + a.id && !a.changed),
  );
  const table = computed(
    () =>
      props.tables.find((t) => t.table.id === (target.value?.spec.table ?? sourceId.value))?.table,
  );
  const choices = computed(() => {
    const available = table.value?.fields.filter(writable) ?? [];
    return target.value
      ? ownerColumns(target.value.spec).flatMap((id) => available.filter((f) => f.id === id))
      : available;
  });
  const picked = computed(() => choices.value.filter((f) => selectedIds.value.includes(f.id)));
  const sourceIssue = computed(() => {
    if (!sourceId.value) return '';
    if (!table.value) return '数据表或原授权已变化，请重新选择。';
    if (!picked.value.length) return '请勾选可以发送给模型的字段名和类型。';
    if ((target.value ? choices.value : picked.value).length > 24)
      return 'AI 设计单次支持最多 24 个字段。';
    if (!target.value) {
      const missing = table.value.fields.find(
        (f) => f.required && !f.initial && !picked.value.some((p) => p.id === f.id),
      );
      if (missing) return '新工具需包含必填字段「' + missing.name + '」。';
    }
    return '';
  });
  function selectSource(value: string) {
    sourceId.value = value;
    selectedIds.value = [];
  }
  function configure(): ToolSource | undefined {
    if (!sourceId.value) return;
    if (sourceIssue.value || !table.value) throw Error(sourceIssue.value || '请选择有效数据表');
    const app = target.value;
    const existing = app ? choices.value : picked.value;
    // Users may select fewer model-visible columns than their tool contains.
    // All old columns still belong to the tool and are retained locally.
    const fields = existing.map((f) => ({
      ...asDefinition(f),
      required: f.required,
      initial: '',
      options: f.options,
    }));
    const profile = app?.spec.tool ?? defaultProfile(fields);
    return {
      id: app?.id ?? crypto.randomUUID(),
      label: app?.spec.title ?? table.value.name,
      total:
        props.tables.find((t) => t.table.id === table.value?.id)?.count ?? table.value.rows.length,
      context: { mode: app ? 'adjust' : 'bind', fields: picked.value.map(asDefinition) },
      base: toolPlanSchema.parse({
        title: app?.spec.title ?? table.value.name.slice(0, 100),
        fields,
        ...profile,
      }),
      binding: {
        table: table.value.id,
        fields: existing.map((f) => f.id),
        app: app ? { version: app.version, designVersion: app.designVersion ?? 0 } : undefined,
      },
    };
  }
  return {
    sourceId,
    table,
    adjusting,
    choices,
    picked,
    selectedIds,
    sourceIssue,
    configure,
    selectSource,
  };
}

export function changeList(prior: ToolSource, next: ToolPlan) {
  const summary: string[] = [];
  const additions = next.fields.slice(prior.binding.fields.length);
  if (additions.length)
    summary.push(
      '追加可选列 ' +
        additions.map((f) => f.name + '（' + f.kind + '）').join('、') +
        '。原记录留空。',
    );
  if (!prior.binding.app) {
    summary.push('创建私有工具，关联 ' + prior.binding.fields.length + ' 个现有字段。');
  } else {
    const pairs = [
      ['charts', '图表'],
      ['metrics', '指标'],
    ] as const;
    for (const [key, label] of pairs) {
      const changes: string[] = [];
      for (const item of next[key]) {
        const old = prior.base[key].find((v) => v.title === item.title);
        if (!old) changes.push('新增「' + item.title + '」');
        else if (JSON.stringify(old) !== JSON.stringify(item))
          changes.push('更新「' + item.title + '」');
      }
      for (const item of prior.base[key])
        if (!next[key].some((n) => n.title === item.title))
          changes.push('移除「' + item.title + '」');
      if (changes.length) summary.push(label + ' · ' + changes.join('，'));
    }
    if (
      (['theme', 'icon', 'layout', 'description', 'primary'] as const).some(
        (k) => prior.base[k] !== next[k],
      )
    )
      summary.push('更新外观或记录标题字段。');
  }
  return summary;
}
