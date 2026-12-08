<script setup lang="ts">
import { copyText } from '../copy-text';
import Icon from './Icon.vue';
import { computed, nextTick, onBeforeUnmount, onMounted, ref, watch } from 'vue';
import { Alert as AAlert, Button as AButton } from 'ant-design-vue';
import type { FeatureView } from '../../../shared/feature-contracts';
import type { MCPConnectionState } from '../../../shared/mcp-connection-contracts';
import { api } from '../api';
import MCPClientPermissions from './MCPClientPermissions.vue';
import MCPApiClients from './MCPApiClients.vue';
import MCPActivity from './MCPActivity.vue';
import SettingsTabs from './settings/SettingsTabs.vue';
const props = defineProps<{ feature: FeatureView; dirty: boolean }>();
const tabs = [
  { key: 'guide', label: '接入指南' },
  { key: 'clients', label: '客户端' },
  { key: 'permissions', label: '权限设置' },
  { key: 'activity', label: '调用记录' },
] as const;
type Tab = (typeof tabs)[number]['key'];
const activeTab = ref<Tab>(props.dirty ? 'permissions' : 'guide');
const state = ref<MCPConnectionState>();
const apiClients = ref<InstanceType<typeof MCPApiClients>>();
const busy = ref(false),
  error = ref(''),
  actionError = ref(''),
  copyNotice = ref(''),
  notice = ref(''),
  revokeClient = ref('');
type ConnectionMode = 'oauth' | 'api-key';
const selectedMode = ref<ConnectionMode>();
const origin = computed(() => state.value?.origin || '');
const publicOrigin = computed(() => origin.value.startsWith('https://'));
const path = computed(
  () =>
    selectedMode.value ??
    (props.feature.config.oauthEnabled !== false &&
    (publicOrigin.value || props.feature.config.apiKeyEnabled === false)
      ? 'oauth'
      : 'api-key'),
);
const connection = computed(() =>
  path.value === 'api-key' ? state.value?.connection.apiKey : state.value?.connection.oauth,
);
const endpoint = computed(() => connection.value?.address || '');
const localReady = computed(() => !error.value && !busy.value && connection.value?.ready === true);
const canCreate = computed(() => path.value === 'api-key' && localReady.value && !props.dirty);
const connectionMessage = computed(() => {
  if (busy.value) return '正在检查连接…';
  if (error.value) return '';
  if (
    path.value === 'oauth' &&
    origin.value &&
    !publicOrigin.value &&
    props.feature.config.oauthEnabled !== false
  )
    return 'OAuth 需要客户端和授权浏览器可达的 HTTPS 站点。';
  if (props.feature.state !== 'enabled') return '启用 MCP 服务后即可连接。';
  if (!localReady.value) return connection.value?.reason || '正在读取连接地址…';
  return path.value === 'oauth'
    ? '在客户端粘贴服务地址，按网页提示登录并授权。'
    : '在客户端选择 Streamable HTTP，填入服务地址和 API Key。';
});
function chooseMode(mode: ConnectionMode) {
  selectedMode.value = mode;
  copyNotice.value = '';
}
async function createKey(selectTab: (tab: Tab) => void) {
  if (!canCreate.value) return;
  selectTab('clients');
  await nextTick();
  await apiClients.value?.beginCreate();
}
function scopes(values: string[]) {
  const labels: Record<string, string> = {
    'knowledge:read': '读取资料',
    'knowledge:write': '修改资料',
    'knowledge:index': '维护索引',
    'knowledge:organize': '自主整理',
    'knowledge:archive': '归档资料',
    'knowledge:share': '管理资料分享',
    'knowledge:manage': '维护资料设置',
    'blog:read': '查看博客',
    'blog:write': '编辑博客草稿',
    'blog:manage': '管理博客设置和文章',
    'blog:publish': '公开发布博客',
    'to-doo:read': '读取 To Doo',
    'to-doo:write': '修改 To Doo',
    'to-doo:share': '导出和分享 To Doo',
    'to-doo:integrations': '管理日历与提醒设备',
  };
  return values.map((value) => labels[value] || value).join('、') || '当前不可访问';
}
let loadVersion = 0;
onBeforeUnmount(() => {
  loadVersion++;
});
async function load() {
  const version = ++loadVersion;
  busy.value = true;
  error.value = '';
  try {
    const connection = await api<MCPConnectionState>('/api/platform/mcp/connection');
    if (version !== loadVersion) return;
    state.value = connection;
    if (
      actionError.value &&
      revokeClient.value &&
      state.value.clients.some((client) => client.clientId === revokeClient.value && !client.active)
    ) {
      revokeClient.value = '';
      actionError.value = '';
      notice.value = '已核对：连接授权已撤销。';
    }
  } catch {
    if (version === loadVersion) error.value = '暂时无法读取连接状态，请刷新重试。';
  } finally {
    if (version === loadVersion) busy.value = false;
  }
}
async function copy(value: string, label: string) {
  copyNotice.value = '';
  try {
    await copyText(value);
    copyNotice.value = label + '已复制';
  } catch {
    copyNotice.value = '无法自动复制，请选中下方内容手动复制。';
  }
}
async function revoke() {
  const clientId = revokeClient.value;
  busy.value = true;
  actionError.value = '';
  try {
    const result = await api('/api/platform/mcp/clients/revoke', 'POST', { clientId });
    if (state.value)
      state.value = {
        ...state.value,
        clients: state.value.clients.map((client) =>
          client.clientId === clientId
            ? { ...client, active: false, effectiveScopes: [], effectivePrefixes: [] }
            : client,
        ),
      };
    revokeClient.value = '';
    notice.value = result.cleanupPending
      ? '授权已撤销，令牌清理待重试。'
      : '授权已撤销；再次连接需要重新授权。';
  } catch {
    actionError.value = '撤销未完成，请刷新状态后核对并重试。';
  } finally {
    busy.value = false;
  }
  await load();
}
onMounted(load);
watch(() => [props.feature.state, props.feature.configVersion], load);
</script>
<template>
  <SettingsTabs v-model="activeTab" :tabs="tabs" label="MCP 连接选项" panel-class="settings-card">
    <template #default="{ tab, selectTab }">
      <div
        v-if="tab.key === 'guide' || tab.key === 'clients'"
        class="mcp-guide"
        role="region"
        :aria-label="tab.key === 'guide' ? 'MCP 连接指南' : 'MCP 客户端管理'"
      >
        <div class="guide-heading">
          <h2 class="settings-section-title">
            {{ tab.key === 'guide' ? '连接客户端' : '客户端授权' }}
          </h2>
          <span v-if="tab.key === 'guide' && localReady" class="guide-ready">本机已就绪</span>
          <AButton
            v-if="tab.key === 'clients' && path === 'oauth'"
            size="small"
            :loading="busy"
            @click="load"
          >
            刷新 OAuth 授权
          </AButton>
        </div>
        <AAlert
          v-if="error && (tab.key === 'guide' || path === 'oauth')"
          type="warning"
          show-icon
          :message="error"
        >
          <template #action><AButton size="small" @click="load">重试</AButton></template>
        </AAlert>
        <div
          class="guide-paths"
          role="group"
          :aria-label="tab.key === 'guide' ? '选择认证方式' : '客户端类型'"
        >
          <button type="button" :aria-pressed="path === 'oauth'" @click="chooseMode('oauth')">
            {{ tab.key === 'guide' ? 'OAuth 接入' : 'OAuth 授权' }}
          </button>
          <button type="button" :aria-pressed="path === 'api-key'" @click="chooseMode('api-key')">
            {{ tab.key === 'guide' ? 'API Key 接入' : 'API Key 客户端' }}
          </button>
        </div>
        <template v-if="tab.key === 'guide'">
          <p v-if="connectionMessage" class="guide-message">{{ connectionMessage }}</p>
          <div v-if="endpoint" class="guide-value">
            <div>
              <span>MCP 服务地址</span>
              <code tabindex="0">{{ endpoint }}</code>
            </div>
            <AButton
              :type="path === 'oauth' ? 'primary' : 'default'"
              @click="copy(endpoint, '连接地址')"
            >
              <template #icon
                ><Icon class="settings-button-icon" name="copy" :size="15"
              /></template>
              复制连接地址
            </AButton>
          </div>
          <div class="guide-actions">
            <AButton
              v-if="path === 'api-key' && !dirty"
              type="primary"
              :disabled="!canCreate"
              @click="createKey(selectTab)"
            >
              创建 API Key
            </AButton>
            <AButton v-if="dirty" @click="selectTab('permissions')">前往保存</AButton>
            <AButton type="link" class="manage-clients" @click="selectTab('clients')">
              {{ path === 'oauth' ? '管理 OAuth 授权' : '管理 API Key' }}
            </AButton>
            <span v-if="copyNotice" role="status" class="guide-notice">{{ copyNotice }}</span>
          </div>
          <details class="guide-troubleshooting">
            <summary>连接与验证步骤</summary>
            <div class="guide-help">
              <p v-if="path === 'oauth' && origin && !publicOrigin" class="guide-muted">
                如需使用 OAuth，请配置可访问的 HTTPS 反向代理和主访问地址 APP_ORIGIN。
              </p>
              <p v-if="path === 'api-key'">
                客户端若要求填写请求头，使用 <code>Authorization: Bearer &lt;API Key&gt;</code>。
              </p>
              <p v-if="feature.state !== 'enabled' && !dirty" class="guide-muted">
                配置已保存，MCP 尚未启用
              </p>
              <p class="guide-muted">外部连接尚未验证</p>
              <p v-if="!error && state?.latestSuccessfulCall" class="guide-muted">
                最近成功调用：{{ state.latestSuccessfulCall.tool }} ·
                {{ new Date(state.latestSuccessfulCall.at).toLocaleString() }}
              </p>
              <p v-else class="guide-muted">在客户端发起一次读取，再到「调用记录」核对。</p>
              <p
                v-if="!error && state?.latestConnectionAttempt?.outcome === 'rejected'"
                class="guide-muted"
              >
                最近连接被拒绝（{{ state.latestConnectionAttempt.code }}）。请核对连接方式和授权。
              </p>
              <AButton size="small" :loading="busy" @click="load">检查本机连接条件</AButton>
            </div>
          </details>
        </template>
        <template v-else>
          <p v-if="dirty" class="guide-muted" role="status">
            请先保存权限设置，再创建或修改客户端授权。
          </p>
          <KeepAlive>
            <MCPApiClients
              v-if="activeTab === 'clients' && path === 'api-key'"
              ref="apiClients"
              :endpoint="state?.connection.apiKey.address"
              :disabled="
                dirty || feature.state !== 'enabled' || feature.config.apiKeyEnabled === false
              "
            />
          </KeepAlive>
          <AAlert
            v-if="actionError && path === 'oauth'"
            type="error"
            show-icon
            :message="actionError"
          />
          <section
            v-show="path === 'oauth'"
            v-if="state"
            class="guide-clients"
            aria-label="连接授权管理"
          >
            <h4>OAuth 连接授权</h4>
            <p v-if="state.clients.length" class="guide-muted">
              关闭 MCP 服务会暂停访问，保留授权；重新启用后授权可能继续使用。撤销后需重新授权。
            </p>
            <p v-if="!state.clients.length && !error && !busy" role="status">
              暂无 OAuth 客户端授权。
            </p>
            <div v-for="client in state.clients" :key="client.clientId" class="guide-client">
              <strong>{{ client.clientId }}</strong
              ><span>{{ client.active ? '授权保留' : '已撤销' }}</span>
              <MCPClientPermissions :client="client" @updated="load" />
              <p v-if="!client.permissionPolicy">已授予：{{ scopes(client.scopes) }}</p>
              <p v-if="!client.effectivePolicy">
                当前生效：{{ scopes(client.effectiveScopes) }}；目录：{{
                  client.effectivePrefixes.join('、') || '无'
                }}
              </p>
              <AButton
                v-if="client.active && revokeClient !== client.clientId"
                size="small"
                :disabled="busy"
                @click="revokeClient = client.clientId"
                ><template #icon
                  ><Icon class="settings-button-icon" name="close" :size="15" /></template
                >撤销此连接授权</AButton
              >
              <div v-if="revokeClient === client.clientId" class="guide-paths">
                <span>此客户端将无法继续使用原授权。</span
                ><AButton size="small" danger :loading="busy" @click="revoke"
                  ><template #icon
                    ><Icon class="settings-button-icon" name="close" :size="15" /></template
                  >确认撤销授权</AButton
                ><AButton size="small" :disabled="busy" @click="revokeClient = ''">取消</AButton>
              </div>
            </div>
          </section>

          <p v-if="notice && path === 'oauth'" role="status" class="guide-notice">{{ notice }}</p>
        </template>
      </div>
      <slot v-else-if="tab.key === 'permissions'" name="permissions" />
      <template v-else>
        <MCPActivity v-if="feature.state === 'enabled'" :active="activeTab === 'activity'" />
        <p v-else class="settings-muted" role="status">启用 MCP 服务后可查看调用记录。</p>
      </template>
    </template>
  </SettingsTabs>
</template>
<style scoped>
.mcp-guide {
  min-width: 0;
  font-size: 13px;
}
.guide-heading,
.guide-actions {
  display: flex;
  flex-wrap: wrap;
  align-items: center;
  gap: 8px 12px;
}
.guide-heading {
  justify-content: space-between;
}
.guide-heading h2,
.mcp-guide h4 {
  margin: 0;
}
.mcp-guide h4 {
  font-size: 14px;
  font-weight: 600;
}
.guide-ready {
  color: var(--ui-success-text);
  font-size: 12px;
}
.guide-ready::before {
  display: inline-block;
  width: 6px;
  height: 6px;
  margin-inline-end: 6px;
  border-radius: 50%;
  background: var(--todo-green);
  vertical-align: 0.12em;
  content: '';
}
.mcp-guide :deep(.ant-alert) {
  margin-top: 12px;
}
.guide-paths {
  display: inline-flex;
  flex-wrap: wrap;
  gap: 4px;
  margin: 14px 0 6px;
  padding: 3px;
  border: 1px solid var(--border);
  border-radius: var(--ui-radius, 8px);
  background: var(--surface);
}
.guide-paths > button[aria-pressed] {
  min-height: 36px;
  padding: 5px 12px;
  border: 0;
  border-radius: 6px;
  background: transparent;
  color: var(--muted);
  font-size: 13px;
}
.guide-paths > button[aria-pressed]:hover,
.guide-paths > button[aria-pressed='true'] {
  background: var(--panel);
  color: var(--blue);
}
.guide-paths > button[aria-pressed='true'] {
  font-weight: 600;
}
.guide-message,
.guide-muted {
  color: var(--muted);
  overflow-wrap: anywhere;
}
.guide-message {
  margin: 8px 0;
}
.guide-muted {
  font-size: 12px;
}
.guide-value {
  display: flex;
  flex-wrap: wrap;
  align-items: center;
  justify-content: space-between;
  gap: 10px 16px;
  margin-block: 12px;
  padding: 12px 14px;
  border: 1px solid var(--border);
  border-radius: var(--ui-radius, 8px);
  background: var(--surface-soft);
}
.guide-value > div {
  flex: 1 1 230px;
  min-width: 0;
}
.guide-value span {
  color: var(--muted);
  font-size: 12px;
}
.guide-value code {
  display: block;
  margin-top: 3px;
  overflow-wrap: anywhere;
  user-select: all;
}
.guide-actions {
  margin-top: 10px;
}
.manage-clients {
  padding-inline: 7px;
}
.guide-troubleshooting {
  margin-top: 16px;
  padding-top: 13px;
  border-top: 1px solid var(--border);
}
.guide-troubleshooting summary {
  width: fit-content;
  cursor: pointer;
  color: var(--muted);
}
.guide-help {
  padding: 8px 0;
}
.guide-help p {
  margin: 4px 0 8px;
  overflow-wrap: anywhere;
}
.guide-clients {
  margin-top: 12px;
}
.guide-client {
  margin-top: 10px;
  padding-top: 10px;
  border-top: 1px solid var(--border);
  overflow-wrap: anywhere;
}
.guide-client > span {
  margin-inline-start: 10px;
  color: var(--muted);
}
.guide-client p {
  margin: 6px 0;
}
.guide-client .guide-paths {
  display: flex;
  align-items: center;
  padding: 0;
  border: 0;
  background: transparent;
}
.guide-notice {
  color: var(--blue);
}
</style>
