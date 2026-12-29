<script setup lang="ts">
import OfflineNotes from './components/OfflineNotes.vue';
import {clearOffline,confirmOfflineLogout} from './offline-notes';
import { computed, ref, watch, provide, onMounted, onBeforeUnmount, defineAsyncComponent, defineComponent, h } from 'vue';
import { NConfigProvider, NModal, NAlert, NButton, darkTheme } from 'naive-ui';
import { ConfigProvider as AConfigProvider, theme as antAlgorithms } from 'ant-design-vue';
import zhCN from 'ant-design-vue/es/locale/zh_CN';
import { antTheme } from './ant-design';
import { platformAntTokens, platformNaiveOverrides, applyPlatformCssVariables } from './platform-theme';
import type { PlatformStatus } from '../../shared/platform-contracts';
import { api, ApiError, refreshCsrf, resetCsrf, inDesk } from './api';
import { clearMcpSettings, hasUnsavedMcpSettings } from './mcp-settings-draft';
import { clearFeatures } from './features';
import { hasUnsavedGitSettings } from './git/settings-draft';
import { discardEditorSettingsDraft, hasUnsavedEditorSettings, initializeEditorPreferences, resolvedTheme } from './preferences';
import { initializeAppShortcuts } from './app-shortcuts';
import LoadingState from './components/LoadingState.vue';
let launch = typeof document !== 'undefined' ? document.getElementById('dk-launch') : null;
// Keep the loading UI as the only keyboard and screen reader target until
// the actual async page (or its recovery screen) has mounted.
if (launch) {
  const root = document.getElementById('app');
  root?.setAttribute('inert', '');
  root?.setAttribute('aria-hidden', 'true');
}
function startupPhase(detail: string) {
  launch?.dispatchEvent(new CustomEvent('dk-phase', { detail }));
}
function pageMounted() {
  launch?.dispatchEvent(new Event('dk-ready'));
  launch = null;
}
const PageLoading = defineComponent({
  inheritAttrs: false,
  setup: () => () => h(LoadingState, { variant: 'page', label: '正在打开知识空间…' }),
});
const LoginLoading = defineComponent({
  inheritAttrs: false,
  props: { compact: Boolean },
  setup: (props) => () => h(LoadingState, {
    variant: props.compact ? 'inline' : 'page',
    label: '正在加载登录…',
  }),
});
const PageLoadError = defineComponent({
  mounted: pageMounted,
  inheritAttrs: false,
  props: { compact: Boolean },
  setup: (props) => () => h('section', {
    class: props.compact ? 'editor-warning' : 'share-error',
    role: 'alert',
  }, [
    h('p', '界面暂时无法加载。'),
    h('p', props.compact ? '请检查网络连接，稍后重试登录。' : '请检查网络连接后重新打开此页面。'),
    !props.compact && h(NButton, { onClick: () => location.reload() }, () => '重新加载'),
  ]),
});
const asyncPageOptions = {
  loadingComponent: PageLoading,
  errorComponent: PageLoadError,
  delay: 160,
};
const Login = defineAsyncComponent({
  ...asyncPageOptions,
  loader: () => import('./components/Login.vue'),
  loadingComponent: LoginLoading,
});
const loadWorkspace = () => import('./components/Workspace.vue');
const Workspace = defineAsyncComponent({ ...asyncPageOptions, loader: loadWorkspace });
const ShareReader = defineAsyncComponent({
  ...asyncPageOptions,
  loadingComponent: typeof document !== 'undefined' && document.getElementById('share-ssr') ? undefined : PageLoading,
  loader: () => import('./components/ShareReader.vue'),
});
const SetupWizard = defineAsyncComponent({
  ...asyncPageOptions,
  loader: () => import('./components/SetupWizard.vue'),
});
const OAuthConsent = defineAsyncComponent({
  ...asyncPageOptions,
  loader: () => import('./components/OAuthConsent.vue'),
});
const token = location.pathname.startsWith('/s/') ? location.pathname.slice(3) : '',
  loggedIn = ref(false),
  mountedWorkspace = ref(false),
  expired = ref(false),
  ready = ref(false);
const offlineAtStartup=ref<InstanceType<typeof OfflineNotes>>();
const sessionCheckBusy = ref(false),
  sessionCheckError = ref('');
const platform = ref<PlatformStatus>();
const platformError = ref(''),
  platformBusy = ref(false),
  platformLogoutBusy = ref(false),
  platformLogoutError = ref('');
const workspaceServiceUnavailable = computed(() =>
  platform.value && platform.value.phase !== 'ready'
    ? '知识库服务尚未就绪，当前编辑和本地草稿已保留，暂时无法保存到服务器。请检查服务后重试。'
    : '',
);
const ownerId = ref('');
provide('dooknow.owner-id', ownerId);
const username = ref('');
if (typeof document !== 'undefined') {
  watch(resolvedTheme, mode => applyPlatformCssVariables(document.documentElement, mode), { immediate: true });
}
const activeAntTheme = computed(() => ({
  ...antTheme,
  algorithm:
    resolvedTheme.value === 'dark' ? antAlgorithms.darkAlgorithm : antAlgorithms.defaultAlgorithm,
  token: platformAntTokens(resolvedTheme.value),
}));
const oauthMode =
  location.pathname === '/oauth/consent'
    ? 'consent'
    : location.pathname === '/login' && location.search
      ? 'login'
      : '';
const oauthQuery =
  new URLSearchParams(location.search).get('oauth_query') || location.search.slice(1);
const oauthError = ref(''),
  resumingOAuth = ref(false);
async function continueOAuth() {
  if (resumingOAuth.value) return;
  resumingOAuth.value = true;
  oauthError.value = '';
  try {
    const result = await api('/api/platform/mcp/oauth/continue', 'POST', {
      oauth_query: oauthQuery,
    });
    window.location.assign(result.url);
  } catch {
    oauthError.value = '无法继续授权，请回到连接客户端重新发起连接。';
    resumingOAuth.value = false;
  }
}
type PlatformRead = { ok: true; status: PlatformStatus } | { ok: false; cause: unknown };
async function readPlatform(): Promise<PlatformRead> {
  try {
    return {
      ok: true,
      status: await api<PlatformStatus>('/api/platform/status', 'GET', undefined, {
        notifySessionExpired: false,
      }),
    };
  } catch (cause) {
    // The initial read may finish before CSRF, including a rejected response.
    // Hold that outcome until the checks permit accepting the session.
    return { ok: false, cause };
  }
}
async function completePlatformRead(prepared?: Promise<PlatformRead>) {
  if (platformBusy.value || platformLogoutBusy.value) return;
  platformBusy.value = true;
  platformError.value = '';
  platformLogoutError.value = '';
  try {
    const result = await (prepared || readPlatform());
    if (!result.ok) throw result.cause;
    platform.value = result.status;
    const usable = platform.value?.phase === 'ready' && !platform.value.onboardingRequired;
    if (!mountedWorkspace.value) mountedWorkspace.value = !!usable && !oauthMode;
    if (usable && oauthMode === 'login') await continueOAuth();
  } catch (cause) {
    // Publish expiry only for an accepted read. An abandoned preload must not
    // expire a later successful session.
    if (cause instanceof ApiError && cause.status === 401)
      window.dispatchEvent(new Event('dooknow-session-expired'));
    platformError.value = '登录信息已保留，请检查连接后重试。';
  } finally {
    platformBusy.value = false;
  }
}
async function refreshPlatform() {
  await completePlatformRead();
}
async function logoutPlatform() {
  if (platformBusy.value || platformLogoutBusy.value || !confirmOfflineLogout()) return;
  platformLogoutBusy.value = true;
  platformLogoutError.value = '';
  try {
    await api('/api/auth/sign-out', 'POST', {});
    completeLogout();
  } catch {
    platformLogoutError.value = '暂时无法退出，请检查连接后重试。';
  } finally {
    platformLogoutBusy.value = false;
  }
}
function completeLogout() {
  deskChannel?.postMessage('signed-out');
  clearOffline();
  discardEditorSettingsDraft();
  clearMcpSettings();
  clearFeatures();
  resetCsrf();
  loggedIn.value = false;
  mountedWorkspace.value = false;
  expired.value = false;
  platform.value = undefined;
  platformError.value = '';
  ownerId.value = '';
  username.value = '';
}
const activeNaiveTheme = computed(() => platformNaiveOverrides(resolvedTheme.value));

async function acceptSession(
  session: {
    user?: { id?: string; displayUsername?: string; username?: string; name?: string };
  } | null,
  preparedPlatform?: Promise<PlatformRead>,
) {
  if (typeof session?.user?.id !== 'string' || !session.user.id) {
    expired.value = true;
    return;
  }
  // The same owner keeps the mounted editor on reauthentication. A different
  // identity gets a new workspace and cannot inherit the previous draft scope.
  if (ownerId.value && ownerId.value !== session.user.id) {
    clearMcpSettings();
    clearFeatures();
    mountedWorkspace.value = false;
    platform.value = undefined;
  }
  ownerId.value = session.user.id;
  username.value =
    session.user.displayUsername || session.user.username || session.user.name || '当前账户';
  initializeEditorPreferences(ownerId.value);
  initializeAppShortcuts(ownerId.value);
  loggedIn.value = true;
  expired.value = false;
  await completePlatformRead(preparedPlatform);
}
// A sibling pane must verify the actual cookie itself. No token is broadcast.
let deskChannel: BroadcastChannel | undefined;
async function login() {
  const session = await api('/api/auth/get-session');
  if (!session?.user?.id) return false;
  await acceptSession(session);
  deskChannel?.postMessage('signed-in');
  return true;
}
async function checkInitialSession() {
  if (sessionCheckBusy.value) return;
  if(offlineAtStartup.value?.hasUnsavedChanges()){
    sessionCheckError.value='离线笔记尚未保存或正在处理，请先完成本机保存，再重试连接。';
    return;
  }
  sessionCheckBusy.value = true;
  startupPhase('正在验证登录状态…');
  try {
    const session = await api('/api/auth/get-session');
    if (session?.user) {
      startupPhase('正在打开知识空间…');
      const confirmedOwner = typeof session.user.id === 'string' && !!session.user.id;
      if (!oauthMode && confirmedOwner)
        void loadWorkspace().catch(() => {});
      const preparedPlatform = confirmedOwner ? readPlatform() : undefined;
      await refreshCsrf();
      await acceptSession(session, preparedPlatform);
    }
    if (!session?.user) startupPhase('正在打开登录页…');
    sessionCheckError.value = '';
  } catch (error) {
    sessionCheckError.value =
      error instanceof ApiError && error.status === 401
        ? ''
        : error instanceof ApiError && error.status === 429
          ? '登录状态检查过于频繁，请稍后重试。'
          : typeof navigator !== 'undefined' && navigator.onLine === false
            ? '当前处于离线状态，联网后请重试。'
            : '可能已离线或服务暂时不可用，请检查连接后重试。';
  } finally {
    sessionCheckBusy.value = false;
    ready.value = true;
  }
}
function sourceUnavailable() {
  if (loggedIn.value && platform.value?.phase === 'ready') void refreshPlatform();
}
function sessionExpired() {
  if (loggedIn.value) expired.value = true;
}
function protectFeatureDrafts(event: BeforeUnloadEvent) {
  if (!hasUnsavedMcpSettings() && !hasUnsavedGitSettings() && !hasUnsavedEditorSettings()) return;
  event.preventDefault();
  event.returnValue = '';
}
onMounted(async () => {
  window.addEventListener('beforeunload', protectFeatureDrafts);
  if (!token) {
    if (inDesk && typeof BroadcastChannel !== 'undefined') {
      try {
        deskChannel = new BroadcastChannel('dooknow-desk-session');
        deskChannel.onmessage = ({data}) => {
          if (data === 'signed-out') sessionExpired();
          if (data === 'signed-in' && (!loggedIn.value || expired.value)) void checkInitialSession();
        };
      } catch { /* Storage isolation can disable browser channels. */ }
    }
    window.addEventListener('dooknow-session-expired', sessionExpired);
    window.addEventListener('dooknow-source-unavailable', sourceUnavailable);
    await checkInitialSession();
  } else ready.value = true;
});
onBeforeUnmount(() => {
  deskChannel?.close();
  window.removeEventListener('dooknow-session-expired', sessionExpired);
  window.removeEventListener('dooknow-source-unavailable', sourceUnavailable);
  window.removeEventListener('beforeunload', protectFeatureDrafts);
  clearMcpSettings();
  clearFeatures();
});
</script>
<template>
  <AConfigProvider :locale="zhCN" :theme="activeAntTheme" :auto-insert-space-in-button="false"
    ><NConfigProvider
      :theme="resolvedTheme === 'dark' ? darkTheme : null"
      :theme-overrides="activeNaiveTheme"
      ><ShareReader v-if="token" :token="token" /><template v-else-if="ready"
        ><section
          v-if="sessionCheckError || sessionCheckBusy"
          class="share-error startup-unavailable"
          @vue:mounted="pageMounted"
          :aria-busy="sessionCheckBusy"
        >
          <img width="72" height="72" src="/icons/dooknow-192.png" alt="DooKnow" />
          <h1>暂时无法确认登录状态</h1>
          <p>{{ sessionCheckError || '正在检查登录状态…' }}</p>
          <NButton
            type="primary"
            :loading="sessionCheckBusy"
            :disabled="sessionCheckBusy"
            @click="checkInitialSession"
            >重试连接</NButton
          >
          <OfflineNotes v-if="sessionCheckError" ref="offlineAtStartup" :paused="sessionCheckBusy" />
        </section>
        <OAuthConsent
          v-else-if="
            loggedIn &&
            platform?.phase === 'ready' &&
            !platform.onboardingRequired &&
            oauthMode === 'consent'
          "
          :oauth-query="oauthQuery" />
        <div
          v-else-if="
            loggedIn &&
            platform?.phase === 'ready' &&
            !platform.onboardingRequired &&
            oauthMode === 'login'
          "
          class="share-error"
        >
          <NAlert v-if="oauthError" type="error">{{ oauthError }}</NAlert>
          <p v-else>正在继续授权…</p>
          <NButton v-if="oauthError" @click="continueOAuth">重试</NButton>
        </div>
        <Workspace
          v-else-if="mountedWorkspace"
          @vue:mounted="pageMounted"
          :key="ownerId"
          :username="username"
          :service-unavailable="workspaceServiceUnavailable"
          @retry-service="refreshPlatform"
          @logout="completeLogout" /><Login v-else-if="!loggedIn" @vue:mounted="pageMounted" :confirm-session="login" />
        <section
          v-else-if="platformError || !platform"
          @vue:mounted="pageMounted"
          :class="platformError ? 'share-error' : undefined"
          :aria-busy="platformBusy || platformLogoutBusy"
        >
          <template v-if="platformError">
            <h1>暂时无法打开知识库</h1>
            <p>{{ platformError }}</p>
            <NAlert v-if="platformLogoutError" type="error" role="alert">{{
              platformLogoutError
            }}</NAlert>
            <NButton
              type="primary"
              :loading="platformBusy"
              :disabled="platformBusy || platformLogoutBusy"
              @click="refreshPlatform"
              >重新尝试</NButton
            >
            <NButton
              :loading="platformLogoutBusy"
              :disabled="platformBusy || platformLogoutBusy"
              @click="logoutPlatform"
              >退出并重新登录</NButton
            >
          </template>
          <LoadingState v-else variant="page" label="正在打开知识库…" />
        </section>
        <SetupWizard
          v-else-if="platform"
          @vue:mounted="pageMounted"
          :status="platform"
          :username="username"
          :checking="platformBusy"
          :logout-busy="platformLogoutBusy"
          :logout-error="platformLogoutError"
          @refresh="refreshPlatform"
          @logout="logoutPlatform"
        />
        <NModal
          :show="loggedIn && expired"
          :mask-closable="false"
          :close-on-esc="false"
          preset="card"
          class="dialog-card"
          :closable="false"
          ><Login compact :confirm-session="login" /></NModal
      ></template>
      <LoadingState v-else variant="page" label="正在打开知识空间…" /></NConfigProvider
    ></AConfigProvider
  >
</template>

<style scoped>
.startup-unavailable {
  min-height: 100dvh;
  padding: 32px 20px;
  display: flex;
  flex-direction: column;
  justify-content: center;
  align-items: center;
  background: #f7f9ff;
  color: #546686;
}
.startup-unavailable h1 {
  margin: 24px 0 0;
  color: #20355f;
  font-size: 22px;
}
.startup-unavailable p {
  margin: 12px 0 24px;
}
@media (prefers-color-scheme: dark) {
  .startup-unavailable { background: #13151e; color: #aebbd7; }
  .startup-unavailable h1 { color: #edf2ff; }
}
</style>
