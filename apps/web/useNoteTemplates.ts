import { computed, ref, watch, type Ref } from 'vue';
import type { NoteDocument, TreeEntry } from '../../shared/contracts';
import type { NoteTaskPage } from '../../shared/note-tasks';
import type { DraftScope } from './drafts';
import { api, ApiError } from './api';
import {
  dayKey,
  periodInfo,
  periodic,
  periods,
  renderTemplate,
  templates,
  type Period,
  type TemplateKey,
} from './note-templates';

export function useNoteTemplates(
  scope: Ref<DraftScope | undefined>,
  entries: Ref<TreeEntry[]>,
  name: Ref<string>,
  folder: Ref<string>,
) {
  const kind = ref<TemplateKey>('blank'),
    date = ref(dayKey()),
    customId = ref(''),
    includeTasks = ref(false);
  const storageKey = computed(
    () =>
      scope.value &&
      'dooknow.periods:' + JSON.stringify([scope.value.ownerId, scope.value.knowledgeId]),
  );
  const rules = ref<Partial<Record<Period, string>>>({});
  let manualName = '';
  let manualFolder = '';
  let suggestedFolder = '';
  const preview = ref('');
  const previewBusy = ref(false);
  const previewError = ref('');
  let generation = 0;
  function clearPreview() {
    generation++;
    preview.value = '';
    previewBusy.value = false;
    previewError.value = '';
  }
  watch([kind, date, customId, includeTasks, name, folder, storageKey], clearPreview, {
    flush: 'sync',
  });
  async function showPreview() {
    clearPreview();
    const epoch = generation;
    previewBusy.value = true;
    try {
      const body = await content();
      if (epoch === generation) preview.value = body;
    } catch (cause) {
      if (epoch === generation) previewError.value = String(cause);
    } finally {
      if (epoch === generation) previewBusy.value = false;
    }
  }
  const customOptions = computed(() =>
    entries.value
      .filter(
        (e) => e.type === 'note' && e.id && (!e.documentType || e.documentType === 'markdown'),
      )
      .map((e) => ({ label: e.path, value: e.id! })),
  );
  const automatic = computed(() => (periodic(kind.value) ? rules.value[kind.value] : undefined));
  const periodName = computed(() =>
    periodic(kind.value) && date.value ? periodInfo(kind.value, date.value).name : '',
  );
  const existing = computed(() =>
    periodName.value && folder.value
      ? entries.value.find(
          (e) => e.path === folder.value + '/' + periodName.value + '.md' && e.type === 'note',
        )
      : undefined,
  );
  watch(
    storageKey,
    (key) => {
      rules.value = {};
      try {
        const stored = JSON.parse((key && localStorage.getItem(key)) || '{}');
        for (const p of periods)
          if (typeof stored[p] === 'string' && stored[p]) rules.value[p] = stored[p];
      } catch {}
    },
    { immediate: true },
  );
  function toggleAuto() {
    const key = storageKey.value,
      p = kind.value;
    if (!periodic(p) || !key) return;
    const next = { ...rules.value };
    if (next[p]) delete next[p];
    else if (folder.value) next[p] = folder.value;
    localStorage.setItem(key, JSON.stringify(next));
    rules.value = next;
  }
  function reset() {
    clearPreview();
    manualName = '';
    manualFolder = '';
    date.value = dayKey();
    kind.value = 'blank';
    includeTasks.value = false;
    customId.value = '';
  }
  function choose(value: TemplateKey, preferJournal = false) {
    const wasPeriodic = periodic(kind.value);
    if (!wasPeriodic && periodic(value)) {
      manualName = name.value;
      manualFolder = folder.value;
    }
    kind.value = value;
    if (periodic(value)) {
      if (wasPeriodic && folder.value !== suggestedFolder) manualFolder = folder.value;
      if (preferJournal || !folder.value) {
        const target = rules.value[value] || '50-Journal';
        if (entries.value.some((e) => e.type === 'folder' && e.path === target))
          folder.value = target;
      }
      suggestedFolder = folder.value;
      name.value = periodName.value;
    } else if (wasPeriodic) {
      name.value = manualName;
      if (folder.value === suggestedFolder) folder.value = manualFolder;
    }
    includeTasks.value = false;
  }
  function changeDate(value: string) {
    date.value = value;
    if (periodic(kind.value)) name.value = periodName.value;
  }
  async function content() {
    if (preview.value) return preview.value;
    const template = kind.value,
      day = date.value,
      filename = name.value;
    if (template === 'blank') return '# ' + filename.replace(/\.md$/, '') + '\n\n';
    let custom = '';
    if (template === 'custom') {
      if (!customId.value) throw Error('请选择模板笔记');
      const doc = await api<NoteDocument>('/api/notes/' + encodeURIComponent(customId.value));
      if (doc.publication || (doc.documentType && doc.documentType !== 'markdown'))
        throw Error('模板笔记暂不可用');
      custom = doc.content;
    }
    const tasks = includeTasks.value
      ? await api<NoteTaskPage>('/api/to-doo/note-tasks', 'POST', periodInfo(template, day).range)
      : undefined;
    return renderTemplate(template, day, filename, custom, tasks);
  }
  async function runAuto(current: () => boolean) {
    const key = storageKey.value;
    const missing: string[] = [];
    let changed = false;
    if (!key) return { changed, missing };
    const day = dayKey();
    for (const period of periods) {
      const target = rules.value[period];
      if (!current() || storageKey.value !== key) break;
      if (!target) continue;
      if (!entries.value.some((e) => e.type === 'folder' && e.path === target)) {
        missing.push(templates[period].name + '（' + target + '）');
        continue;
      }
      const fileName = periodInfo(period, day).name + '.md';
      const stamp = key + ':' + period;
      const path = target + '/' + fileName;
      if (localStorage.getItem(stamp) === path) continue;
      if (!entries.value.some((e) => e.path === path)) {
        try {
          await api('/api/notes', 'POST', {
            folderPath: target,
            fileName,
            content: renderTemplate(period, day, fileName),
            requestId: crypto.randomUUID(),
          });
        } catch (e) {
          if (!(e instanceof ApiError && e.status === 409)) throw e;
          const tree = await api<TreeEntry[]>('/api/tree');
          const contains = (items: TreeEntry[]): boolean =>
            items.some(
              (item) =>
                (item.path === path && item.type === 'note') ||
                (!!item.children && contains(item.children)),
            );
          if (!contains(tree)) throw e;
        }
        changed = true;
      }
      localStorage.setItem(stamp, path);
    }
    return { changed, missing };
  }
  return {
    preview,
    previewBusy,
    previewError,
    showPreview,
    clearPreview,
    kind,
    date,
    templates,
    customId,
    customOptions,
    includeTasks,
    periodName,
    automatic,
    existing,
    reset,
    choose,
    changeDate,
    content,
    runAuto,
    toggleAuto,
  };
}
