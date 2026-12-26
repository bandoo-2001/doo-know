import { ref } from 'vue';
import { api } from '../api';
import { gitUnsaved } from '../git-sync';
import type { GitRemoteStatus, GitJob } from '../../../shared/git-contracts';

export const syncMessage = ref('');
export const intervalMinutes = ref(0);
export const syncing = ref(false);
const root = '/api/platform/git';
const status = () => api<GitRemoteStatus>(root + '/status');
let timer: ReturnType<typeof setInterval> | undefined,
  epoch = 0;
export function stopSync(message = '') {
  ++epoch;
  clearInterval(timer);
  intervalMinutes.value = 0;
  syncMessage.value = message;
}
export function syncGuard(s: GitRemoteStatus) {
  if (
    !s.enabled ||
    s.repository !== 'ready' ||
    !s.connection?.credentialAvailable ||
    !s.branch ||
    s.branch !== s.connection.branch
  )
    throw Error('请先关联并验证 Git 远端、凭据与当前分支');
  if (s.jobs.some((j) => ['queued', 'running', 'needs_reconciliation'].includes(j.status)))
    throw Error('存在运行中或待核对的 Git 任务');
  if (s.connection.ahead && s.connection.behind) throw Error('本地和远端已分歧');
  return JSON.stringify([s.connection.url, s.branch, s.connection.credentialId]);
}
export async function enableSync(minutes: number) {
  stopSync();
  if (![5, 15, 30, 60].includes(minutes)) return;
  const token = epoch;
  try {
    const current = await status(),
      identity = syncGuard(current);
    if (
      token !== epoch ||
      !confirm(
        '本次登录保持页面打开期间，每 ' +
          minutes +
          ' 分钟检查 ' +
          current.connection!.url +
          ' 的 ' +
          current.branch +
          ' 分支。将自动提交并推送普通 Markdown 变更，干净时可快进拉取。请确认该仓库允许同步这些笔记。',
      )
    )
      return;
    const check = () => {
      if (epoch !== token || gitUnsaved.value) throw Error('同步设置已变更或存在未保存内容');
    };
    async function verify() {
      check();
      const s = await status();
      check();
      if (syncGuard(s) !== identity) throw Error('仓库关联已变更');
      return s;
    }
    async function job(kind: 'check' | 'push' | 'pull', head?: string) {
      check();
      let receipt = await api<GitJob>(root + '/jobs', 'POST', {
        kind,
        requestId: crypto.randomUUID(),
        ...(head ? { expectedHead: head } : {}),
      });
      for (let i = 0; i < 60 && ['queued', 'running'].includes(receipt.status); i++) {
        await new Promise((resolve) => setTimeout(resolve, 1000));
        receipt = await api<GitJob>(root + '/jobs/' + receipt.id);
      }
      if (receipt.status !== 'succeeded') throw Error('Git 任务未成功，请核对任务记录');
      if (kind === 'pull')
        window.dispatchEvent(
          new CustomEvent('dooknow-workspace-changed', { detail: { scope: 'workspace' } }),
        );
    }
    const cycle = async () => {
      if (token !== epoch || syncing.value || gitUnsaved.value || !navigator.onLine) return;
      syncing.value = true;
      try {
        await verify();
        await job('check');
        const s = await verify(),
          remote = s.connection!;
        if (remote.behind === null || remote.ahead === null) throw Error('无法确认远端进度');
        if (remote.ahead) throw Error('存在未推送的手动提交，请核对后推送');
        if (remote.behind) {
          if (s.changes) throw Error('远端已更新且本地有改动，请手动合并');
          await job('pull');
        } else if (s.changes) {
          const command = <T>(id: string, input: unknown) =>
            api<T>(root + '/actions', 'POST', { kind: 'command', id, input }, { timeoutMs: 90000 });
          const preview = await command<{
            token: string;
            head: string | null;
            partialStaging: string[];
            changes: { path: string; code: string }[];
          }>('git.preview', { message: '个人笔记同步 ' + new Date().toISOString() });
          if (
            preview.head !== s.head ||
            preview.partialStaging.length > 0 ||
            !preview.changes.length ||
            preview.changes.some(
              (c) =>
                !c.path.endsWith('.md') || /(^|\/)\./.test(c.path) || !['A', 'M'].includes(c.code),
            )
          ) {
            await command('git.cancelPreview', { token: preview.token });
            throw Error('提交基线、暂存状态或文件范围需要手动审阅');
          }
          await verify();
          const result = await command<{ commit: string; needsReconciliation: boolean }>(
            'git.commit',
            { token: preview.token, requestId: crypto.randomUUID() },
          );
          if (result.needsReconciliation || !result.commit) throw Error('提交状态待核对');
          const after = await verify();
          if (after.head !== result.commit) throw Error('本地分支已改变');
          await job('push', result.commit);
        }
        if (epoch === token) syncMessage.value = '已检查 · ' + new Date().toLocaleTimeString();
      } catch (e) {
        if (epoch === token) stopSync('自动同步暂停 · ' + String(e));
      } finally {
        syncing.value = false;
      }
    };
    intervalMinutes.value = minutes;
    syncMessage.value = '已开启，首次检查将在 ' + minutes + ' 分钟后执行';
    timer = setInterval(() => void cycle(), minutes * 60000);
  } catch (e) {
    if (token === epoch) stopSync(String(e));
  }
}
