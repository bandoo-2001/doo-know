<script setup lang="ts">
import Icon from '../Icon.vue';
import { clientVersion, checkForUpdate, versionCheck } from '../../web-version';
import { ref, onMounted } from 'vue';
import { Alert as AAlert, Button as AButton } from 'ant-design-vue';
import { api } from '../../api';
import type {
  ManagementOverview,
  ManagementDiagnostics,
} from '../../../../shared/management-contracts';
import { downloadBlob } from './download';
const environments: Record<string, string> = {
  development: '开发环境',
  production: '正式环境',
  test: '测试环境',
  unspecified: '未标注',
};
const state = ref<ManagementOverview>(),
  error = ref(''),
  busy = ref(false),
  diagnosticBusy = ref(false),
  diagnosticError = ref(''),
  notice = ref('');
async function load() {
  busy.value = true;
  error.value = '';
  try {
    state.value = await api<ManagementOverview>('/api/manage/overview');
  } catch (e) {
    error.value = (e as Error).message;
  } finally {
    busy.value = false;
  }
}
async function diagnostics() {
  diagnosticBusy.value = true;
  diagnosticError.value = '';
  notice.value = '';
  try {
    const data = await api<ManagementDiagnostics>('/api/manage/diagnostics');
    downloadBlob(
      new Blob([JSON.stringify(data, null, 2)], { type: 'application/json' }),
      'dooknow-diagnostics.json',
    );
    notice.value = '已下载脱敏诊断。';
  } catch (e) {
    diagnosticError.value = (e as Error).message;
  } finally {
    diagnosticBusy.value = false;
  }
}
onMounted(() => void load());
</script>
<template>
  <div class="settings-stack">
    <div class="settings-action-grid about-overview">
      <section class="settings-card">
        <div class="settings-item-header">
          <h2 class="settings-section-title"><Icon name="book" :size="18" />DooKnow</h2>
          <AButton size="small" :loading="busy" @click="load">
            <template #icon
              ><Icon class="settings-button-icon" name="refresh" :size="15" /></template
            >刷新信息</AButton
          >
        </div>
        <AAlert v-if="error" type="error" :message="error" />
        <p v-if="busy && !state" role="status">正在读取应用信息…</p>
        <template v-if="state">
          <p class="release-version">
            服务版本 <strong>{{ state.release.version }}</strong>
            <span v-if="clientVersion" class="client-version"
              >当前页面 <strong>{{ clientVersion }}</strong></span
            >
          </p>
          <div class="settings-actions">
            <AButton :loading="versionCheck.running" @click="checkForUpdate()">检查更新</AButton>
            <AButton
              v-if="versionCheck.deferred"
              :disabled="versionCheck.running"
              @click="checkForUpdate(true)"
              >重新显示更新提醒</AButton
            >
          </div>
          <p v-if="versionCheck.status" role="status" class="settings-muted">
            {{ versionCheck.status }}{{ versionCheck.deferred ? ' · 提醒已推迟' : '' }}
            <span v-if="versionCheck.time"> · 上次核对 {{ versionCheck.time }}</span>
          </p>
          <p class="settings-muted">
            运行环境：{{ environments[state.release.environment] || state.release.environment }}
          </p>
          <details>
            <summary>查看功能状态</summary>
            <p>
              知识库{{ state.library.ready ? '可用' : '尚未就绪' }} · 共享{{
                state.capabilities.shares ? '可用' : '尚未就绪'
              }}
              · 回收站{{ state.capabilities.trash ? '可用' : '尚未就绪' }} · 设备管理可用
            </p>
          </details>
        </template>
      </section>
      <section class="settings-card">
        <h2 class="settings-section-title"><Icon name="activity" :size="18" />诊断与支持</h2>
        <p class="settings-muted">
          下载版本、功能状态和数量统计。笔记正文、密码、密钥和私有目录已排除。
        </p>
        <AAlert v-if="diagnosticError" type="error" :message="diagnosticError" />
        <div class="settings-actions">
          <AButton :loading="diagnosticBusy" @click="diagnostics"
            ><template #icon
              ><Icon class="settings-button-icon" name="download" :size="15" /></template
            >下载脱敏诊断</AButton
          ><span class="settings-success" role="status">{{ notice }}</span>
        </div>
      </section>
    </div>
    <details class="settings-card settings-disclosure">
      <summary>
        <span class="settings-section-title"><Icon name="help" :size="18" />使用帮助</span
        ><Icon name="chevron" :size="15" />
      </summary>
      <ul class="settings-muted">
        <li>笔记采用手动保存，按 <kbd>Ctrl / ⌘ + S</kbd> 保存内容。</li>
        <li>按 <kbd>Ctrl / ⌘ + Shift + F</kbd> 搜索知识库，按上下键选择结果，回车打开。</li>
        <li>新建按钮和目录菜单中可以导入资料。</li>
        <li>回收站可以找回归档的笔记；永久删除前请确认范围。</li>
        <li>设置中的「后台状态」显示检索、写入和后台任务进度。</li>
        <li>弹窗打开时按 <kbd>Esc</kbd> 关闭允许关闭的弹窗。</li>
      </ul>
    </details>
    <section class="settings-card">
      <h2 class="settings-section-title"><Icon name="refresh" :size="18" />更新与回退</h2>
      <p class="settings-muted">
        更新由部署者在运行 DooKnow 的主机上操作。这里显示的服务版本可用于更新后核对。
      </p>
      <details class="settings-muted">
        <summary>查看操作顺序</summary>
        <ol>
          <li>先保存笔记和设置，再确认备份与恢复密钥可用。</li>
          <li>
            正式安装使用主机终端运行
            <code>dooknow update</code
            >。更新器会检查版本、准备候选并制作备份；不要关闭正在进行的更新。
          </li>
          <li>
            完成后刷新本页，核对服务版本，再打开一篇笔记检查功能。开发环境请由维护者更新源码并重新启动。
          </li>
          <li>
            候选启动失败会尝试恢复旧代码；需要人工回退时使用
            <code>dooknow rollback</code
            >。数据不兼容时，应在独立目录恢复备份，不能覆盖正在使用的资料。
          </li>
        </ol>
        <a
          href="https://github.com/bandoo-2001/doo-know#日常管理"
          target="_blank"
          rel="noopener noreferrer"
          >查看安装、更新与恢复说明</a
        >
      </details>
    </section>
  </div>
</template>

<style scoped>
.client-version {
  display: block;
  overflow-wrap: anywhere;
  font-size: 14px;
  margin-top: 6px;
}
.release-version {
  margin: 10px 0 4px;
}
.release-version strong {
  font-variant-numeric: tabular-nums;
}
</style>
