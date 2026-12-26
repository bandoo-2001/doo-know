<script setup lang="ts">
import { computed, ref, onMounted, onBeforeUnmount } from 'vue';
import type { TreeEntry } from '../../../shared/contracts';
import { sha256Hex } from '../../../shared/sha256';
import type { AuditReport } from '../../../shared/studio';
import type { PublicationList } from '../../../shared/folder-views';
import { enableSync, intervalMinutes, syncMessage, syncing } from './sync';
import { download } from './mini';
import { withOperationPreviews } from '../diagrams/operation-previews';
import { api, ApiError } from '../api';
import type { MCPConnectionState } from '../../../shared/mcp-connection-contracts';
import type { AiState } from '../../../shared/ai-contracts';
import { describePermissionPolicy } from '../mcp-permissions';
const props = defineProps<{ scope?: string }>();
const emit = defineEmits<{ settings: [id: string]; open: [id: string] }>();
const report = ref<AuditReport>(),
  shares = ref<{ id: string; path: string; permission: string; expires: number | null }[]>([]),
  sites = ref<PublicationList>(),
  busy = ref(false),
  error = ref(''),
  q = ref(''),
  mode = ref('全部'),
  by = ref('目录');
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
async function revokeClient(clientId: string) {
  if (!confirm('确认撤回该客户端的 MCP 授权？')) return;
  await run(async () => {
    await api('/api/platform/mcp/clients/revoke', 'POST', { clientId });
    await readAccess();
  });
}
async function readAccess() {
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
onMounted(() => run(readAccess));
function revoke(url: string, label: string) {
  if (confirm('确认停止公开「' + label + '」？'))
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
const files = computed(() =>
  (report.value?.files || []).filter(
    (f) =>
      f.path.toLowerCase().includes(q.value.toLowerCase()) &&
      (mode.value === '全部' ||
        (mode.value === '内容重复'
          ? f.hash && (counts.value.get(f.hash) || 0) > 1
          : !f.refs.length)),
  ),
);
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
  <section class="tile">
    <h3>Git 自动同步</h3>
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
    <p>{{ syncing ? '正在同步' : syncMessage }}</p>
  </section>
  <section class="tile">
    <h3>权限与隐私</h3>
    <div class="line">
      <button @click="emit('settings', 'ai')">核对 AI 数据范围</button
      ><button @click="emit('settings', 'mcp')">查看 MCP 授权</button
      ><button @click="run(readAccess)">刷新公开范围</button>
    </div>
    <p v-if="error" role="alert">{{ error }}</p>
    <details>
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
          <button :disabled="busy" @click="revokeClient(c.clientId)">撤回该客户端授权</button>
        </div>
      </template>
      <p v-else>MCP 连接状态暂不可用</p>
    </details>
    <p v-if="sites">{{ shares.length }} 篇有效分享 · {{ sites.items.length }} 个目录配置</p>
    <div class="line" v-for="s in shares" :key="s.id">
      <button @click="emit('open', s.id)">{{ s.path }}</button
      >{{ s.permission === 'edit' ? '允许编辑' : '只读' }} ·
      {{ s.expires ? new Date(s.expires).toLocaleString() : '长期' }}
      <button @click="revoke('/api/notes/' + s.id + '/share', s.path)">停止分享</button>
    </div>
    <div class="line" v-for="s in sites?.items" :key="s.id">
      {{ s.folder }} · /{{ s.slug }} ·
      {{ s.entry === 'expired' ? '已到期' : s.entry === 'unavailable' ? '不可用' : '公开'
      }}<button @click="revoke('/api/resource-sites/' + s.id, s.folder)">停止发布</button>
    </div>
  </section>
  <div class="line">
    <button class="accent" :disabled="busy" @click="run(inspect)">
      {{ busy ? '正在读取…' : '检查引用、索引与附件' }}
    </button>
  </div>
  <template v-if="report">
    <p>已检查 {{ report.scanned }} 项。仅统计普通 Markdown 直接引用，不据此判定文件可删除。</p>
    <p role="alert" v-if="report.partial">部分文件超出检查范围或读取失败，统计不完整。</p>
    <details v-if="report.issues.length">
      <summary>需要核对的项目 · {{ report.issues.length }}</summary>
      <p v-for="(issue, i) in report.issues" :key="i">{{ issue.path }} · {{ issue.reason }}</p>
    </details>
    <div class="line">
      <input v-model="q" :disabled="busy" placeholder="查找附件" /><select
        :disabled="busy"
        aria-label="附件筛选"
        v-model="mode"
      >
        <option>全部</option>
        <option>内容重复</option>
        <option>未发现直接引用</option>
      </select>
      <select v-model="by" aria-label="统计维度">
        <option>目录</option>
        <option>类型</option>
        <option>月份</option>
      </select>
    </div>
    <details>
      <summary>存储统计 · {{ files.length }} 个文件</summary>
      <p v-for="[key, n] in sizes" :key="key">{{ key }} · {{ n.toLocaleString() }} 字节</p>
    </details>
    <details>
      <summary>批量整理 · 已选择 {{ checked.length }}</summary>
      <div class="line">
        <input
          :disabled="busy || !!pending.length"
          placeholder="目标目录，空白保留原目录"
          v-model="destination"
        /><input :disabled="busy || !!pending.length" placeholder="文件名前缀" v-model="prefix" />
        <button :disabled="busy || !!pending.length" @click="run(() => batch('move'))">
          批量移动或加前缀</button
        ><button :disabled="busy" @click="run(() => batch('download'))">下载 ZIP</button>
        <button :disabled="busy || !!pending.length" @click="run(() => batch('cleanup'))">
          复核并移入回收站
        </button>
      </div>
      <button :disabled="busy" @click="checked = []">清空选择</button>
      <div v-if="pending.length" class="line">
        <button :disabled="busy" @click="run(retryBatch)">
          按原请求核对 {{ pending.length }} 项
        </button>
        <button :disabled="busy" @click="discardPending">放弃核对</button>
      </div>
      <p v-for="(item, i) in result" :key="i">{{ item }}</p>
    </details>
    <div class="overflow">
      <table>
        <thead>
          <tr>
            <th>文件</th>
            <th>字节</th>
            <th>同内容文件数</th>
            <th>引用来源</th>
          </tr>
        </thead>
        <tbody>
          <tr v-for="f in files.slice(0, visibleCount)" :key="f.path">
            <td>
              <label
                ><input type="checkbox" :disabled="busy" v-model="checked" :value="f.path" />{{
                  f.path
                }}{{ f.assetId ? ' · 文档资源' : ''
                }}{{ publishedDirectory(f.path) ? ' · 已发布目录内' : '' }}</label
              >
            </td>
            <td>{{ f.size }}</td>
            <td>{{ f.hash ? counts.get(f.hash) : '未核验' }}</td>
            <td>
              <span v-if="!f.refs.length">—</span>
              <button
                v-for="source in f.refs"
                :key="source"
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
</template>
