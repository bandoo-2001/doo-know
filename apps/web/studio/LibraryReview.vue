<script setup lang="ts">
import OfficeAuditDetails from './OfficeAuditDetails.vue';
import PageState from '../components/PageState.vue';
import { computed, ref, watch, onBeforeUnmount } from 'vue';
import type { TreeEntry } from '../../../shared/contracts';
import { publicationRows, expiring, type PublicationTarget } from './publication-catalog';
import { libraryAction } from './media-kinds';
import type { MediaSource } from './media-source';
import { sha256Hex } from '../../../shared/sha256';
import type { OfficeAudit } from '../../../shared/office-audit';
import type { AuditReport } from '../../../shared/studio';
import type { PublicationList } from '../../../shared/folder-views';
import type { BlogDashboard } from '../../../shared/blog-contracts';
import type { FormOverview, SiteOverview } from '../../../shared/publication-overview';
import { enableSync, intervalMinutes, syncMessage, syncing } from './sync';
import { download } from './mini';
import { withOperationPreviews } from '../diagrams/operation-previews';
import { api, ApiError } from '../api';
import type { MCPConnectionState } from '../../../shared/mcp-connection-contracts';
import type { AiState } from '../../../shared/ai-contracts';
import { describePermissionPolicy } from '../mcp-permissions';
const props = defineProps<{
  scope?: string;
  entries?: TreeEntry[];
  section?: '文件检查' | '公开范围' | '同步设置';
}>();
const emit = defineEmits<{
  settings: [id: string];
  recognize: [source: MediaSource];
  file: [id: string, page?: number];
  open: [id: string];
  navigate: [target: PublicationTarget, id?: string];
}>();
const report = ref<AuditReport>(),
  shares = ref<{ id: string; path: string; permission: string; expires: number | null }[]>([]),
  sites = ref<PublicationList>(),
  busy = ref(false),
  error = ref(''),
  q = ref(''),
  mode = ref<'全部' | '内容重复' | '未发现直接引用' | '检查未完成'>('全部'),
  by = ref('目录');
const sections = ['文件检查', '公开范围', '同步设置'] as const;
const chosenSection = ref<(typeof sections)[number]>();
const category = computed(
  () =>
    props.section ||
    chosenSection.value ||
    (shares.value.length || sites.value?.items.length ? '公开范围' : '文件检查'),
);
function checkFiles() {
  chosenSection.value = '文件检查';
  void run(inspect);
}
async function run(fn: () => Promise<void>) {
  if (busy.value) return;
  busy.value = true;
  error.value = '';
  try {
    await fn();
  } catch (e) {
    error.value = String(e);
  } finally {
    busy.value = false;
  }
}
const modelScope = ref<{ local: string[]; remote: string[]; privateFolders: string[] }>();
const mcp = ref<MCPConnectionState>();
const blog = ref<BlogDashboard>();
const documents = ref<SiteOverview[]>([]);
const forms = ref<FormOverview[]>([]);
const failures = ref<string[]>([]);
const publications = computed(() => {
  const dashboard = blog.value;
  const enabledPosts = dashboard?.posts.filter((post) => post.state === 'published').length;
  const folders = sites.value?.items.filter(
    (item) => !['expired', 'unavailable'].includes(item.entry),
  );
  const cards: { target: PublicationTarget; label: string; status: string; source: string }[] = [
    {
      target: 'shares',
      label: '分享链接',
      status: shares.value.length + ' 篇有效',
      source: '笔记原文 · 按链接授权',
    },
    {
      target: 'folders',
      label: '目录发布',
      status: (folders?.length || 0) + ' 个公开',
      source: '目录文件 · 跟随原件',
    },
    {
      target: 'blog',
      label: '博客',
      status: !dashboard?.settings.enabled
        ? '已关闭'
        : dashboard.nextCursor
          ? '站点已开启'
          : enabledPosts + ' 篇已发布',
      source: '文章副本 · 发布后更新',
    },
    {
      target: 'sites',
      label: '文档站',
      status: documents.value.filter((item) => item.enabled).length + ' 个公开',
      source: '文章副本 · 按时段公开',
    },
    {
      target: 'light-apps',
      label: '公开表单',
      status: forms.value.filter((item) => item.published).length + ' 个公开',
      source: '仅可提交 · 无权读表',
    },
  ];
  return cards;
});
const query = ref(''),
  target = ref<PublicationTarget | ''>(''),
  accessFilter = ref('全部状态'),
  rowLimit = ref(40),
  today = ref(Date.now());
const exposed = computed(() =>
  publicationRows(
    {
      entries: props.entries || [],
      shares: shares.value,
      directories: sites.value,
      blog: blog.value,
      sites: documents.value,
      forms: forms.value,
    },
    today.value,
  ),
);
const exposureFilters = computed(
  () => query.value || target.value || accessFilter.value !== '全部状态',
);
const exceptions = computed(() => [
  { name: '7 天内到期', count: exposed.value.filter((row) => expiring(row, today.value)).length },
  { name: '需核对', count: exposed.value.filter((row) => row.repair).length },
]);
function resetExposure(filter = '全部状态') {
  query.value = '';
  target.value = '';
  accessFilter.value = filter;
}
const matched = computed(() => {
  const term = query.value.trim().toLocaleLowerCase();
  return exposed.value.filter((item) => {
    if (target.value && item.target !== target.value) return false;
    if (accessFilter.value === '当前公开' && !item.public) return false;
    if (accessFilter.value === '可编辑' && !(item.editable && item.public)) return false;
    if (accessFilter.value === '仅提交' && !(item.target === 'light-apps' && item.public))
      return false;
    if (accessFilter.value === '7 天内到期' && !expiring(item, today.value)) return false;
    if (accessFilter.value === '需核对' && !item.repair) return false;
    return (
      !term ||
      [item.name, item.source, item.status, item.search || ''].some((v) =>
        v.toLocaleLowerCase().includes(term),
      )
    );
  });
});
watch([query, target, accessFilter], () => {
  rowLimit.value = 40;
});
async function listBlog() {
  const data = await api<BlogDashboard>('/api/blog?limit=100');
  const cursors = new Set<string>();
  while (data.nextCursor && active) {
    const cursor = data.nextCursor;
    if (cursors.has(cursor)) throw Error('文章列表已变化，请刷新后重试。');
    cursors.add(cursor);
    const page = await api<BlogDashboard>(
      '/api/blog?limit=100&cursor=' + encodeURIComponent(cursor),
    );
    data.posts.push(...page.posts);
    data.nextCursor = page.nextCursor;
  }
  return data;
}
async function readPublications() {
  failures.value = [];
  async function read<T>(label: string, url: string) {
    try {
      return await api<T>(url);
    } catch {
      failures.value.push(label);
    }
  }
  const [links, directories, dashboard, siteList, apps] = await Promise.all([
    read<typeof shares.value>('分享链接', '/api/studio/shares'),
    read<PublicationList>('目录发布', '/api/resource-sites'),
    listBlog().catch(() => {
      failures.value.push('博客');
      return undefined;
    }),
    read<{ items: SiteOverview[] }>('文档站', '/api/studio/sites?overview=1'),
    read<{ items: FormOverview[] }>('公开表单', '/api/studio/apps?overview=1'),
  ]);
  if (!active) return;
  today.value = Date.now();
  shares.value = links || [];
  sites.value = directories;
  blog.value = dashboard;
  documents.value = siteList?.items || [];
  forms.value = apps?.items || [];
}
async function revokeClient(clientId: string) {
  if (!confirm('确认撤回该客户端的 MCP 授权？')) return;
  await run(async () => {
    await api('/api/platform/mcp/clients/revoke', 'POST', { clientId });
    await readAccess();
  });
}
async function readAccess() {
  if (props.section === '公开范围') return readPublications();
  const [connection, settings] = await Promise.allSettled([
    api<MCPConnectionState>('/api/platform/mcp/connection'),
    api<AiState>('/api/ai/settings'),
  ]);
  mcp.value = connection.status === 'fulfilled' ? connection.value : undefined;
  modelScope.value =
    settings.status === 'fulfilled'
      ? {
          local: settings.value.connections.filter((c) => c.local).map((c) => c.name),
          remote: settings.value.connections
            .filter((c) => !c.local && c.remoteAllowed)
            .map((c) => c.name),
          privateFolders: settings.value.preferences.privateFolders,
        }
      : undefined;
  shares.value = await api('/api/studio/shares');
  sites.value = await api('/api/resource-sites');
}
function revoke(url: string, label: string) {
  if (
    confirm(
      '确认停止公开「' +
        label +
        '」？仅关闭这个入口，其他分享、目录、博客、文档站和表单仍按各自设置生效。',
    )
  )
    void run(async () => {
      await api(url, 'DELETE');
      await readAccess();
    });
}
type BatchAction = 'move' | 'cleanup' | 'download';
type BatchItem = {
  action: BatchAction;
  path: string;
  size: number;
  assetId?: string;
  target: string;
  body: {
    path: string;
    folder: string;
    name: string;
    hash?: string;
    expectedSize: number;
    expectedDate: string;
    scope?: string;
    requestId: string;
    updateReferences: true;
  };
};
const checked = ref<string[]>([]),
  destination = ref(''),
  prefix = ref(''),
  result = ref<string[]>([]);
const pending = ref<BatchItem[]>([]),
  processing = ref(false),
  visibleCount = ref(500);
let active = true;
watch(
  () => props.section,
  (section) => {
    if (!section || section === '公开范围') void run(readAccess);
  },
  { immediate: true },
);
onBeforeUnmount(() => {
  active = false;
});
function requestLeave() {
  if (processing.value) {
    error.value = '文件整理进行中，请等本次操作完成。';
    return false;
  }
  return (
    !pending.value.length || confirm('有待核对的文件操作。离开后将不能使用原请求核对，确定离开？')
  );
}
defineExpose({ requestLeave, hasUnsavedChanges: () => processing.value || !!pending.value.length });
async function inspect() {
  checked.value = [];
  visibleCount.value = 500;
  const latest = await api<AuditReport>('/api/library-files/audit', 'GET', undefined, {
    timeoutMs: 120000,
  });
  if (!active) return;
  report.value = latest;
  sites.value = await api('/api/resource-sites');
}
async function updateOffice(file: AuditReport['files'][number], retry: boolean) {
  if (!file.index || !file.hash) return;
  const status = await api<OfficeAudit>('/api/library-files/audit/office', 'POST', {
    id: file.index.id,
    hash: file.hash,
    retry,
  });
  if (active && status.id === file.index.id) file.index = status;
}
function publishedDirectory(path: string) {
  return sites.value?.items.find(
    (site) =>
      (site.expiresAt == null || site.expiresAt > Date.now()) && path.startsWith(site.folder + '/'),
  )?.folder;
}
async function openReference(path: string) {
  const entries = await api<TreeEntry[]>('/api/tree');
  function find(list: TreeEntry[]): string | undefined {
    for (const entry of list) {
      if (entry.type === 'note' && entry.path === path) return entry.id;
      if (entry.type === 'folder' && path.startsWith(entry.path + '/'))
        return find(entry.children || []);
    }
  }
  const id = find(entries);
  if (!id) throw Error('原笔记已移动或不存在，请重新检查');
  if (active) emit('open', id);
}
function plan(action: BatchAction): BatchItem[] {
  const chosen = files.value.filter((f) => checked.value.includes(f.path));
  if (chosen.length !== checked.value.length)
    throw Error('部分已选文件在当前筛选范围之外，请清空选择再核对');
  if (!chosen.length || chosen.length > 50) throw Error('请在当前结果中选择 1 至 50 个文件');
  if (action !== 'download' && chosen.some((f) => f.assetId))
    throw Error('文档内部资源只能下载，请从来源笔记管理');
  if (action === 'cleanup' && chosen.some((f) => !f.hash || f.refs.length))
    throw Error('请选择有摘要且未发现直接引用的文件');
  if (action === 'download' && chosen.reduce((sum, f) => sum + f.size, 0) > 32 * 1024 * 1024)
    throw Error('每次下载最多 32 MB');
  const folder = destination.value.trim(),
    before = prefix.value;
  if (action === 'move' && ((!folder && !before.trim()) || /[\\/]/.test(before)))
    throw Error('请填写目标目录或有效的名称前缀');
  return chosen.map((f) => {
    const targetFolder = folder || f.path.split('/').slice(0, -1).join('/');
    const name = before + f.path.split('/').at(-1);
    const target = (targetFolder ? targetFolder + '/' : '') + name;
    const body = Object.freeze({
      path: f.path,
      folder: targetFolder,
      name,
      hash: f.hash,
      scope: props.scope,
      expectedSize: f.size,
      expectedDate: f.date,
      requestId: crypto.randomUUID(),
      updateReferences: true as const,
    });
    return Object.freeze({ action, path: f.path, size: f.size, assetId: f.assetId, target, body });
  });
}
async function verifiedDownload(item: BatchItem) {
  const response = await fetch(
    item.assetId
      ? '/api/assets/' + encodeURIComponent(item.assetId) + '?download=1'
      : '/api/library-files/download?' + new URLSearchParams({ path: item.path }),
    { cache: 'no-store', redirect: 'error', signal: AbortSignal.timeout(90000) },
  );
  if (!response.ok || !response.body) throw Error('无法下载');
  const length = response.headers.get('content-length');
  if (length !== null && Number(length) !== item.size) {
    await response.body.cancel();
    throw Error('文件大小已变化，请刷新');
  }
  const data = new Uint8Array(item.size),
    reader = response.body.getReader();
  let position = 0;
  try {
    while (true) {
      const next = await reader.read();
      if (next.done) break;
      if (!active || position + next.value.length > item.size) {
        await reader.cancel();
        throw Error('下载中断或大小已变化');
      }
      data.set(next.value, position);
      position += next.value.length;
    }
  } finally {
    reader.releaseLock();
  }
  if (position !== item.size || (item.body.hash && (await sha256Hex(data)) !== item.body.hash))
    throw Error('文件内容已变化，请重新检查');
  return data;
}
function uncertain(cause: unknown) {
  return (
    !(cause instanceof ApiError) ||
    cause.status === 0 ||
    cause.status === 408 ||
    cause.status >= 500 ||
    !!cause.data.retryable ||
    ['OPERATION_OUTCOME_UNKNOWN', 'OPERATION_IN_PROGRESS'].includes(String(cause.data.code))
  );
}
async function execute(items: BatchItem[]) {
  if (!active || processing.value) return;
  processing.value = true;
  result.value = [];
  const zip: Record<string, Uint8Array> = Object.create(null);
  const retry: BatchItem[] = [];
  try {
    for (const [index, item] of items.entries()) {
      if (!active) return;
      if (props.scope !== item.body.scope) {
        result.value.push('绑定已切换，余下操作未执行。');
        break;
      }
      try {
        if (item.action === 'move') {
          await withOperationPreviews(() => {
            if (!active || props.scope !== item.body.scope) throw Error('已离开本批次');
            return api('/api/library-files/move', 'POST', item.body, { timeoutMs: 90000 });
          });
        } else if (item.action === 'cleanup') {
          const { path, hash, requestId, expectedDate, expectedSize, scope } = item.body;
          await api(
            '/api/library-files/cleanup',
            'POST',
            { path, hash, requestId, expectedDate, expectedSize, scope },
            { timeoutMs: 90000 },
          );
        } else zip[item.path] = await verifiedDownload(item);
        result.value.push(
          '已处理 · ' + item.path + (item.action === 'move' ? ' → ' + item.target : ''),
        );
      } catch (cause) {
        const unknown = item.action !== 'download' && uncertain(cause);
        if (unknown) retry.push(item);
        result.value.push(
          (unknown ? '结果待核对 · ' : '已保留 · ') + item.path + ' · ' + String(cause),
        );
        if (
          cause instanceof ApiError &&
          ([401, 403].includes(cause.status) || cause.data.code === 'STUDIO_SCOPE_CHANGED')
        ) {
          result.value.push('授权或绑定已变化，剩余 ' + (items.length - index - 1) + ' 项未执行。');
          break;
        }
      }
    }
    if (!active) return;
    if (items[0].action === 'download') {
      if (Object.keys(zip).length) {
        const { zipSync } = await import('fflate');
        if (active) download(new Blob([new Uint8Array(zipSync(zip, { level: 0 }))]), '资料.zip');
      }
    } else {
      pending.value = retry;
      window.dispatchEvent(
        new CustomEvent('dooknow-workspace-changed', { detail: { scope: 'workspace' } }),
      );
      await inspect();
    }
  } finally {
    processing.value = false;
  }
}
async function batch(action: BatchAction) {
  if (pending.value.length && action !== 'download') throw Error('请先核对上次结果');
  const items = plan(action);
  if (action !== 'download') {
    const list = items.map((i) => i.path + (action === 'move' ? ' → ' + i.target : '')).join('\n');
    if (
      !confirm(
        (action === 'cleanup'
          ? '确认逐项核对后移入回收站？请先检查外部引用。'
          : '确认移动并同步更新已识别的笔记引用？') +
          '\n已发布目录与工作台仍关联的路径会保留。\n' +
          list,
      )
    )
      return;
  }
  await execute(items);
}
async function retryBatch() {
  const items = pending.value.slice();
  if (
    !items.length ||
    !confirm(
      '按已确认的文件、目标和请求编号重新核对？\n' +
        items.map((i) => i.path + (i.action === 'move' ? ' → ' + i.target : '')).join('\n'),
    )
  )
    return;
  await execute(items);
}
function discardPending() {
  if (confirm('请先核对原文件和目标位置。放弃核对不会撤销已完成的操作。')) pending.value = [];
}
const counts = computed(() => {
  const result = new Map<string, number>();
  for (const file of report.value?.files || [])
    if (file.hash) result.set(file.hash, (result.get(file.hash) || 0) + 1);
  return result;
});
const fileGroups = computed(() => {
  const all = report.value?.files ?? [];
  return {
    全部: all,
    内容重复: all.filter((f) => f.hash && (counts.value.get(f.hash) || 0) > 1),
    未发现直接引用: all.filter((f) => !f.refs.length),
    检查未完成: all.filter((f) => f.skip || (f.index && f.index.status !== 'ready')),
  };
});
const files = computed(() => {
  const needle = q.value.toLowerCase();
  const matching = fileGroups.value[mode.value].filter((f) =>
    f.path.toLowerCase().includes(needle),
  );
  if (mode.value === '内容重复') {
    matching.sort(
      (a, b) => (a.hash || '').localeCompare(b.hash || '') || a.path.localeCompare(b.path),
    );
  }
  return matching;
});
const selectedPaths = computed(() => new Set(checked.value));
const hiddenSelection = computed(() => {
  if (!checked.value.length) return 0;
  const visible = new Set(files.value.map((file) => file.path));
  return checked.value.filter((path) => !visible.has(path)).length;
});
const mayBatch = computed(
  () =>
    !!checked.value.length && checked.value.length <= 50 && !hiddenSelection.value && !busy.value,
);
watch([mode, q], () => {
  visibleCount.value = 500;
});
const sizes = computed(() => {
  const sums = new Map<string, number>();
  for (const f of files.value) {
    const key =
      by.value === '类型'
        ? f.path.split('.').at(-1)!.toLowerCase()
        : by.value === '月份'
          ? f.date.slice(0, 7)
          : f.path.includes('/')
            ? f.path.slice(0, f.path.lastIndexOf('/'))
            : '根目录';
    sums.set(key, (sums.get(key) || 0) + f.size);
  }
  return [...sums].sort((a, b) => b[1] - a[1]);
});
</script>
<template>
  <section class="review">
    <div v-if="!section" class="review-tabs" role="group" aria-label="资料与隐私分类">
      <button
        v-for="item in sections"
        :key="item"
        :aria-pressed="category === item"
        @click="chosenSection = item"
      >
        {{ item }}
      </button>
    </div>
    <p v-if="error" role="alert">{{ error }}</p>
    <p v-if="!section && pending.length && category !== '文件检查'" role="status">
      有 {{ pending.length }} 项文件操作待核对。
      <button class="quiet" @click="chosenSection = '文件检查'">查看处理结果</button>
    </p>
    <section class="ui-panel review-sync" v-if="category === '同步设置'">
      <h3>Git 自动同步</h3>
      <p>按选定的间隔检查并同步当前资料库。关闭此页面后停止。</p>
      <div class="ui-toolbar">
        <label
          >仅此页面会话
          <select
            :value="intervalMinutes"
            @change="enableSync(Number(($event.target as HTMLSelectElement).value))"
          >
            <option :value="0">关闭</option>
            <option v-for="n in [5, 15, 30, 60]" :key="n" :value="n">每 {{ n }} 分钟</option>
          </select></label
        >
        <button v-if="intervalMinutes" @click="enableSync(0)">停止后续同步</button>
      </div>
      <p role="status">
        {{
          syncing
            ? '正在同步'
            : syncMessage || (intervalMinutes ? '已启用定时同步' : '自动同步已关闭')
        }}
      </p>
    </section>
    <section v-else-if="category === '公开范围'" class="ui-panel review-access">
      <div class="ui-section-heading">
        <h3>{{ section ? '公开范围' : '权限与隐私' }}</h3>
        <button class="quiet" :disabled="busy" @click="run(readAccess)">刷新公开范围</button>
      </div>
      <template v-if="section">
        <p>各入口独立生效，关闭其中一项不会撤回其他链接或已发布的副本。</p>
        <div class="review-overview" aria-label="按来源管理公开内容" role="group">
          <button
            v-for="entry in publications"
            :key="entry.target"
            @click="emit('navigate', entry.target)"
            :disabled="busy"
          >
            <strong>{{ entry.label }} <span aria-hidden="true">›</span></strong>
            <span>{{
              busy ? '正在读取…' : failures.includes(entry.label) ? '读取失败' : entry.status
            }}</span>
            <small>{{ entry.source }}</small>
          </button>
        </div>
        <p v-if="!busy && failures.length" role="alert">
          {{ failures.join('、') }}暂时无法读取，请刷新或前往对应入口核对。
        </p>
        <div class="ui-section-heading review-filter-head">
          <h4>按来源核对公开范围</h4>
          <div class="ui-toolbar">
            <template v-for="entry in exceptions" :key="entry.name">
              <button
                v-if="!busy && entry.count"
                :aria-pressed="accessFilter === entry.name && !query && !target"
                @click="
                  resetExposure(
                    accessFilter === entry.name && !query && !target ? undefined : entry.name,
                  )
                "
              >
                {{ entry.name }} · {{ entry.count }}
              </button>
            </template>
            <button class="quiet" v-if="exposureFilters" @click="resetExposure()">清除筛选</button>
          </div>
        </div>
        <div class="publication-filters">
          <input
            type="search"
            v-model="query"
            placeholder="按标题、原文路径、目录或站点查找"
            aria-label="查找公开内容"
          />
          <select aria-label="公开来源" v-model="target">
            <option value="">全部来源</option>
            <option v-for="item in publications" :key="item.target" :value="item.target">
              {{ item.label }}
            </option>
          </select>
          <select aria-label="公开状态" v-model="accessFilter">
            <option
              v-for="item in ['全部状态', '当前公开', '可编辑', '仅提交', '7 天内到期', '需核对']"
              :key="item"
            >
              {{ item }}
            </option>
          </select>
        </div>
        <p v-if="busy" role="status">正在读取公开范围…</p>
        <PageState
          v-else-if="!matched.length && !failures.length"
          inline
          role="status"
          :icon="exposureFilters ? 'search' : 'shield'"
          :title="exposureFilters ? '没有匹配项' : '暂无可核对的发布记录'"
          :description="
            exposureFilters
              ? '尝试其他关键词，或清除来源和状态筛选。'
              : '上方可分别管理分享、目录、博客、文档站和公开表单。'
          "
        />
        <p v-else role="status">
          {{ failures.length ? '已载入的来源中，' : ''
          }}{{
            matched.length ? '找到 ' + matched.length + ' 个入口' : '没有匹配项'
          }}。目录按发布路径查找，早期文档站副本仅可按标题定位。
        </p>
        <div
          class="line review-permission"
          v-for="item in matched.slice(0, rowLimit)"
          :key="item.key"
        >
          <div>
            <button class="quiet" v-if="item.target === 'shares'" @click="emit('open', item.id)">
              {{ item.name }}
            </button>
            <strong v-else>{{ item.name }}</strong>
            <p>{{ item.source }}</p>
            <p :class="{ near: expiring(item, today) }">
              {{ item.status }}
              <span v-if="item.expires">
                · {{ new Date(item.expires).toLocaleString()
                }}{{ expiring(item, today) ? ' · 即将到期' : '' }}</span
              >
              <span v-else-if="item.target === 'shares' || item.target === 'folders'"> · 长期</span>
            </p>
          </div>
          <div class="ui-toolbar">
            <button
              v-if="item.target !== 'shares' && item.sourceNoteId"
              @click="emit('open', item.sourceNoteId)"
            >
              查看原文
            </button>
            <button
              v-if="item.target === 'shares' || item.target === 'folders'"
              class="danger"
              :disabled="busy"
              @click="
                revoke(
                  item.target === 'shares'
                    ? '/api/notes/' + item.id + '/share'
                    : '/api/resource-sites/' + item.id,
                  item.name,
                )
              "
            >
              {{ item.manage }}
            </button>
            <button v-else :disabled="busy" @click="emit('navigate', item.target, item.id)">
              {{ item.manage }}
            </button>
          </div>
        </div>
        <button v-if="matched.length > rowLimit" @click="rowLimit += 40">
          显示更多 · 剩余 {{ matched.length - rowLimit }} 项
        </button>
      </template>
      <div v-else class="line">
        <button @click="emit('settings', 'ai')">核对 AI 数据范围</button
        ><button @click="emit('settings', 'mcp')">查看 MCP 授权</button>
      </div>
      <details v-if="!section">
        <summary>AI 数据范围与客户端授权</summary>
        <template v-if="modelScope">
          <p>本机连接 · {{ modelScope.local.join('、') || '无' }}</p>
          <p>已允许发送的远端连接 · {{ modelScope.remote.join('、') || '无' }}</p>
          <p>内置助手排除的私人目录 · {{ modelScope.privateFolders.join('、') || '未指定' }}</p>
        </template>
        <p v-else>AI 设置暂不可用</p>
        <template v-if="mcp">
          <p>
            MCP 服务{{ mcp.mcp.enabled ? '已开启' : '已关闭' }} ·
            {{ mcp.clients.filter((c) => c.active).length }} 个有效客户端授权
          </p>
          <div v-for="c in mcp.clients.filter((c) => c.active)" :key="c.clientId">
            <strong>{{ c.clientId }}</strong>
            <p>
              {{
                c.effectivePolicy
                  ? describePermissionPolicy(c.effectivePolicy)
                  : c.effectiveScopes.join('、') || '当前不可访问'
              }}
            </p>
            <p v-if="c.effectivePrefixes.length">路径范围 · {{ c.effectivePrefixes.join('、') }}</p>
            <button class="danger" :disabled="busy" @click="revokeClient(c.clientId)">
              撤回该客户端授权
            </button>
          </div>
        </template>
        <p v-else>MCP 连接状态暂不可用</p>
      </details>
      <template v-if="!section">
        <h4>已分享笔记与目录</h4>
        <p v-if="section && !busy && !shares.length && !sites?.items.length && !failures.length">
          暂无有效分享或已配置的目录。
        </p>
        <p v-else-if="!section && sites">
          {{ shares.length }} 篇有效分享 · {{ sites.items.length }} 个目录配置
        </p>
        <p v-else-if="busy" role="status">正在读取公开范围…</p>
        <div class="line review-permission" v-for="s in shares" :key="s.id">
          <div>
            <button class="quiet" @click="emit('open', s.id)">{{ s.path }}</button>
            <p>
              {{ s.permission === 'edit' ? '允许编辑' : '只读' }} ·
              {{ s.expires ? new Date(s.expires).toLocaleString() : '长期' }}
            </p>
          </div>
          <button
            class="danger"
            :disabled="busy"
            @click="revoke('/api/notes/' + s.id + '/share', s.path)"
          >
            停止分享
          </button>
        </div>
        <div class="line review-permission" v-for="s in sites?.items" :key="s.id">
          <div>
            <strong>{{ s.folder }} · /{{ s.slug }}</strong>
            <p>
              {{ s.entry === 'expired' ? '已到期' : s.entry === 'unavailable' ? '不可用' : '公开' }}
              ·
              {{ s.expiresAt ? new Date(s.expiresAt).toLocaleString() : '长期' }}
            </p>
          </div>
          <button
            class="danger"
            :disabled="busy"
            @click="revoke('/api/resource-sites/' + s.id, s.folder)"
          >
            停止发布
          </button>
        </div>
      </template>
      <button v-if="!section" class="quiet" :disabled="busy" @click="checkFiles">
        检查引用、索引与附件
      </button>
    </section>
    <section v-else class="ui-panel review-files">
      <PageState
        v-if="!report"
        inline
        icon="hard-drive"
        title="引用与附件"
        description="检查 Markdown 直接引用、文件重复和索引状态。完成后可核对附件来源，再决定是否整理。"
      >
        <button class="accent" :disabled="busy" @click="checkFiles">
          {{ busy ? '正在读取…' : '检查引用、索引与附件' }}
        </button>
      </PageState>
      <div v-else class="ui-section-heading">
        <h3>引用与附件</h3>
        <button class="accent" :disabled="busy" @click="checkFiles">
          {{ busy ? '正在读取…' : '检查引用、索引与附件' }}
        </button>
      </div>
      <template v-if="report">
        <p>已检查 {{ report.scanned }} 项。仅统计普通 Markdown 直接引用，不据此判定文件可删除。</p>
        <p role="alert" v-if="report.partial">
          本轮文件检查或索引未完成，统计不完整。待处理结束后请重新检查。
        </p>
        <details v-if="report.issues.length">
          <summary>需要核对的项目 · {{ report.issues.length }}</summary>
          <p v-for="(issue, i) in report.issues" :key="i">{{ issue.path }} · {{ issue.reason }}</p>
        </details>
        <div class="ui-toolbar review-search">
          <input
            type="search"
            aria-label="查找附件"
            v-model="q"
            :disabled="busy"
            placeholder="查找附件"
          /><select :disabled="busy" aria-label="附件筛选" v-model="mode">
            <option v-for="(group, label) in fileGroups" :key="label" :value="label">
              {{ label }} · {{ group.length }}
            </option>
          </select>
          <select v-model="by" aria-label="统计维度">
            <option>目录</option>
            <option>类型</option>
            <option>月份</option>
          </select>
          <button
            v-if="q || mode !== '全部'"
            class="quiet"
            @click="
              q = '';
              mode = '全部';
            "
          >
            清除筛选
          </button>
        </div>
        <details class="review-stats">
          <summary>存储统计 · {{ files.length }} 个文件</summary>
          <p v-for="[key, n] in sizes" :key="key">{{ key }} · {{ n.toLocaleString() }} 字节</p>
        </details>
        <details
          class="review-batch"
          :open="!!pending.length || !!checked.length || !!result.length"
        >
          <summary>批量整理 · 已选择 {{ checked.length }} 项</summary>
          <p v-if="hiddenSelection" role="status">
            有 {{ hiddenSelection }} 项已选文件在筛选结果之外。请调整筛选，或清空选择后重新勾选。
          </p>
          <p v-else-if="checked.length > 50" role="status">
            每批最多处理 50 个文件，请减少勾选项。
          </p>
          <p v-else-if="!checked.length" class="hint">勾选下方文件后可批量整理，每批最多 50 项。</p>
          <div class="line">
            <input
              :disabled="busy || !!pending.length"
              placeholder="目标目录，空白保留原目录"
              v-model="destination"
            /><input
              :disabled="busy || !!pending.length"
              placeholder="文件名前缀"
              v-model="prefix"
            />
            <button :disabled="!mayBatch || !!pending.length" @click="run(() => batch('move'))">
              批量移动或加前缀</button
            ><button :disabled="!mayBatch" @click="run(() => batch('download'))">下载 ZIP</button>
            <button
              class="danger"
              :disabled="!mayBatch || !!pending.length"
              @click="run(() => batch('cleanup'))"
            >
              复核并移入回收站
            </button>
          </div>
          <button :disabled="busy || !checked.length" @click="checked = []">清空选择</button>
          <div v-if="pending.length" class="line">
            <button :disabled="busy" @click="run(retryBatch)">
              按原请求核对 {{ pending.length }} 项
            </button>
            <button :disabled="busy" @click="discardPending">放弃核对</button>
          </div>
          <p v-for="(item, i) in result" :key="i">{{ item }}</p>
        </details>
        <p role="status" v-if="!files.length">
          {{ report.files.length ? '没有匹配的附件，请调整筛选条件。' : '本次检查未发现附件。' }}
        </p>
        <div v-else class="overflow review-rows">
          <table aria-label="附件检查结果">
            <thead>
              <tr>
                <th scope="col">文件</th>
                <th scope="col">更新时间</th>
                <th scope="col">字节</th>
                <th scope="col">同内容文件数</th>
                <th scope="col">引用来源</th>
              </tr>
            </thead>
            <tbody>
              <tr
                v-for="f in files.slice(0, visibleCount)"
                :key="f.path"
                :class="{ 'review-checked': selectedPaths.has(f.path) }"
              >
                <td class="review-path">
                  <label>
                    <input
                      type="checkbox"
                      :disabled="busy"
                      v-model="checked"
                      :value="f.path"
                      :aria-label="f.path"
                    />
                    <span>
                      <strong>{{ f.path.split('/').at(-1) }}</strong>
                      <small v-if="f.path.includes('/')">{{
                        f.path.slice(0, f.path.lastIndexOf('/'))
                      }}</small>
                      <small v-if="f.assetId">文档资源</small>
                      <small v-if="publishedDirectory(f.path)" class="published"
                        >已发布目录内</small
                      >
                    </span>
                  </label>
                  <small v-if="f.skip">{{ f.skip }}</small>
                  <OfficeAuditDetails
                    v-if="f.index"
                    :index="f.index"
                    :busy="busy || processing"
                    @check="(retry) => run(() => updateOffice(f, retry))"
                    @page="(page) => f.index && emit('file', f.index.id, page)"
                  />
                  <button
                    type="button"
                    v-if="libraryAction(f.path)"
                    class="quiet"
                    :disabled="busy || processing"
                    @click="
                      emit('recognize', {
                        path: f.path,
                        assetId: f.assetId,
                        name: f.path.split('/').at(-1),
                      })
                    "
                  >
                    {{ libraryAction(f.path) }}
                  </button>
                </td>
                <td data-label="更新">
                  <time :datetime="f.date" :title="new Date(f.date).toLocaleString()">{{
                    f.date.slice(0, 10)
                  }}</time>
                </td>
                <td data-label="字节">{{ f.size.toLocaleString() }}</td>
                <td data-label="同内容文件数">{{ f.hash ? counts.get(f.hash) : '未核验' }}</td>
                <td class="review-refs">
                  <span v-if="!f.refs.length">未发现直接引用</span>
                  <button
                    v-for="source in f.refs"
                    :key="source"
                    class="quiet"
                    :disabled="busy"
                    @click="run(() => openReference(source))"
                  >
                    {{ source }}
                  </button>
                </td>
              </tr>
            </tbody>
          </table>
          <button v-if="files.length > visibleCount" @click="visibleCount += 500">
            继续显示 {{ files.length - visibleCount }} 项中的下一批
          </button>
        </div>
      </template>
    </section>
  </section>
</template>
<style scoped>
.review-filter-head {
  margin: var(--ui-pad) 0 8px;
}
.review-filter-head h4 {
  margin: 0;
}
.review-filter-head button {
  font-size: 14px;
}
.publication-filters {
  display: grid;
  gap: 9px;
  grid-template-columns: minmax(0, 1fr) auto auto;
}
.publication-filters :is(select, input) {
  width: 100%;
}
.review-permission .near {
  color: var(--ui-danger-text);
  font-weight: 600;
}
.review-permission .ui-toolbar {
  display: flex;
  flex-wrap: wrap;
  gap: 6px;
}
@media (max-width: 750px) {
  .publication-filters {
    grid-template-columns: 1fr 1fr;
  }
  .publication-filters input {
    grid-column: 1/-1;
  }
  .review-permission .ui-toolbar {
    flex: 1 1 100%;
  }
}

.review {
  container: library / inline-size;
  min-width: 0;
}
.review-tabs {
  display: flex;
  gap: 5px;
  padding: 4px;
  background: var(--surface);
  border: 1px solid var(--border);
  border-radius: var(--ui-panel-radius);
  width: fit-content;
  max-width: 100%;
  margin-bottom: var(--ui-gap);
}
.review .review-tabs button {
  border: 0;
  padding-inline: 14px;
  background: transparent;
  color: var(--muted);
}
.review .review-tabs button[aria-pressed='true'] {
  color: var(--blue);
  background: var(--panel);
  box-shadow: 0 1px 4px #0001;
  font-weight: 650;
}
.review h3 {
  margin: 0;
}
.review h4 {
  margin: var(--ui-pad) 0 4px;
}
.review .ui-panel {
  margin-top: var(--ui-gap);
}
.review .review-sync .ui-toolbar,
.review .review-search {
  margin-top: var(--ui-gap);
}
.review-sync label {
  display: flex;
  gap: 8px;
  align-items: center;
}
.review .review-permission {
  display: grid;
  grid-template-columns: minmax(0, 1fr) auto;
  gap: var(--ui-gap);
  padding-top: var(--ui-gap);
  margin-block: var(--ui-gap);
  border-top: 1px solid var(--border);
}
.review-overview {
  display: grid;
  gap: var(--ui-gap);
  grid-template-columns: repeat(5, minmax(0, 1fr));
}
.review .review-overview button {
  display: flex;
  flex-direction: column;
  align-items: stretch;
  justify-content: start;
  gap: 4px;
  height: auto;
  padding: var(--ui-gap);
  text-align: start;
  white-space: normal;
  background: var(--surface);
  font-variant-numeric: tabular-nums;
}
.review-overview strong {
  display: flex;
  justify-content: space-between;
  color: var(--blue);
}
.review-overview small {
  color: var(--muted);
  font-size: var(--ui-caption);
}
.review .review-overview button:is(:hover, :focus-visible) {
  border-color: var(--blue);
  background: var(--blue-soft);
}
.review-permission > div,
.review-rows td,
.review-batch p {
  min-width: 0;
  overflow-wrap: anywhere;
}
.review .review-rows tr.review-checked,
.review .review-rows tr.review-checked td {
  background: var(--blue-soft);
}
.review-permission .quiet {
  padding: 0;
  min-height: 0;
  text-align: left;
  overflow-wrap: anywhere;
}
.review-permission p {
  margin: 0;
}
.review-access details > div {
  border-top: 1px solid var(--border);
  padding-top: var(--ui-gap);
  margin-top: var(--ui-gap);
}
.review-search input {
  flex: 1 1 200px;
}
.review .review-stats,
.review .review-batch {
  padding: 10px 12px;
}
.review-batch .line input {
  flex: 1 1 170px;
}
.review-rows table {
  table-layout: fixed;
}
.review-rows th:first-child {
  width: 32%;
}
.review-rows th:last-child {
  width: 27%;
}
.review-rows table :is(th, td) {
  min-width: 0;
  font-variant-numeric: tabular-nums;
}
.review .review-path label {
  display: flex;
  align-items: flex-start;
  gap: 6px;
  cursor: pointer;
}
.review-path input {
  flex: none;
}
.review-path small {
  display: block;
  color: var(--muted);
}
.review-path .published {
  color: var(--ui-warning-text);
}
.review-refs {
  color: var(--muted);
}
.review-refs button {
  text-align: left;
  display: block;
  padding: 3px 0;
  overflow-wrap: anywhere;
}
@container library (max-width: 880px) {
  .review-overview {
    grid-template-columns: repeat(3, minmax(0, 1fr));
  }
}
@container library (max-width: 540px) {
  .review-overview {
    grid-template-columns: repeat(2, minmax(0, 1fr));
  }
  .review-overview button:last-child {
    grid-column: 1 / -1;
  }
}
@container library (max-width:720px) {
  .review .review-tabs {
    width: 100%;
    box-sizing: border-box;
  }
  .review .review-tabs button {
    padding-inline: 2px;
    flex: 1;
    font-size: 14px;
  }
  .review-search input {
    flex-basis: 100%;
  }
  .review-search select:first-of-type {
    flex: 1;
  }
  .review-rows :is(table, tbody) {
    display: block;
  }
  .review-rows thead {
    display: none;
  }
  .review-rows tr {
    display: flex;
    flex-wrap: wrap;
    gap: 4px 16px;
    padding: var(--ui-gap);
    border: 1px solid var(--border);
    border-radius: var(--ui-panel-radius);
    margin-bottom: var(--ui-gap);
  }
  .review-rows table td {
    display: block;
    max-width: 100%;
    border: 0;
    padding: 0;
  }
  .review-rows :is(.review-path, .review-refs) {
    flex-basis: 100%;
  }
  .review-rows [data-label] {
    font-size: var(--ui-caption);
  }
  .review-rows [data-label]::before {
    content: attr(data-label) ' ';
    color: var(--muted);
  }
  .review .review-permission {
    grid-template-columns: minmax(0, 1fr);
    justify-items: start;
    gap: 6px;
  }
}
</style>
