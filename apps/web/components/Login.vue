<script setup lang="ts">
import { nextTick, ref } from 'vue';
import { Button as AButton, Input as AInput, Alert as AAlert } from 'ant-design-vue';
import { api, ApiError, refreshCsrf } from '../api';
import Icon from './Icon.vue';
import LakeScene from './LakeScene.vue';

const props = defineProps<{ compact?: boolean; confirmSession: () => Promise<boolean> }>();
const username = ref(''),
  password = ref(''),
  error = ref(''),
  busy = ref(false),
  signedIn = ref(false),
  showPassword = ref(false),
  capsLock = ref(false);
const passwordField = ref<{ focus(options: { cursor: 'all' }): void }>();

function checkCapsLock(event: KeyboardEvent) {
  capsLock.value = event.getModifierState('CapsLock');
}

async function login() {
  if (busy.value) return;
  if (!signedIn.value && !username.value.trim()) {
    error.value = '请输入用户名。';
    return;
  }
  if (!signedIn.value && !password.value) return;
  busy.value = true;
  error.value = '';
  showPassword.value = false;
  try {
    if (!signedIn.value) {
      await api('/api/auth/sign-in/username', 'POST', {
        username: username.value.trim(),
        password: password.value,
      });
      password.value = '';
      signedIn.value = true;
    }
    // A retry after successful sign-in only checks the existing session.
    await refreshCsrf();
    if (!(await props.confirmSession())) {
      signedIn.value = false;
      error.value = '登录状态未生效，请允许浏览器保存 Cookie 后重新登录。';
    }
  } catch (cause) {
    if (cause instanceof ApiError && cause.status === 401) signedIn.value = false;
    error.value = signedIn.value
      ? '已登录，暂时无法确认会话。请检查连接后重试。'
      : cause instanceof ApiError && cause.status === 429
        ? '尝试次数过多，请稍后再登录。'
        : cause instanceof ApiError && cause.status >= 400 && cause.status < 500
          ? '用户名或密码不正确，请核对后重试。'
          : '暂时无法连接服务，请检查网络后重试。';
  } finally {
    busy.value = false;
    if (error.value && !signedIn.value) {
      await nextTick();
      passwordField.value?.focus({ cursor: 'all' });
    }
  }
}
</script>
<template>
  <div :class="['login-page', { compact }]">
    <div class="login-panel">
      <section v-if="!compact" class="login-story">
        <div class="brand"><Icon name="book" :size="34" /><strong>DooKnow</strong></div>
        <h1>你的个人知识空间</h1>
        <LakeScene />
      </section>
      <form class="login-card" :aria-busy="busy" @submit.prevent="login">
        <div v-if="compact" class="brand"><Icon name="book" /><strong>DooKnow</strong></div>
        <h2>{{ compact ? '登录已失效' : '登录 DooKnow' }}</h2>
        <p>{{ compact ? '重新登录后可继续编辑，未保存内容仍保留。' : '登录后访问你的私人笔记' }}</p>
        <AAlert
          v-if="error"
          id="login-error"
          type="error"
          show-icon
          role="alert"
          :message="error"
          class="login-error"
        />
        <label for="username">用户名</label>
        <AInput
          id="username"
          v-model:value="username"
          placeholder="请输入用户名"
          autocomplete="username"
          autocapitalize="none"
          autocorrect="off"
          :spellcheck="false"
          aria-label="用户名"
          :aria-describedby="error ? 'login-error' : undefined"
          :disabled="busy || signedIn"
          required
          @input="error = ''"
        >
          <template #prefix><Icon name="user" :size="17" /></template>
        </AInput>
        <label for="password">密码</label>
        <AInput
          id="password"
          ref="passwordField"
          v-model:value="password"
          :type="showPassword ? 'text' : 'password'"
          placeholder="请输入密码"
          autocomplete="current-password"
          autocapitalize="none"
          autocorrect="off"
          :spellcheck="false"
          aria-label="密码"
          :aria-describedby="error ? 'login-error' : undefined"
          :disabled="busy || signedIn"
          required
          @keydown="checkCapsLock"
          @keyup="checkCapsLock"
          @blur="capsLock = false"
          @input="error = ''"
        >
          <template #prefix><Icon name="lock" :size="17" /></template>
          <template #suffix>
            <button
              type="button"
              class="login-visibility"
              :aria-label="showPassword ? '隐藏密码' : '显示密码'"
              :disabled="busy || signedIn"
              @mousedown.prevent
              @click="showPassword = !showPassword"
            >
              <Icon :name="showPassword ? 'eye-off' : 'eye'" :size="18" />
            </button>
          </template>
        </AInput>
        <div v-if="capsLock" class="login-caps" role="status">大写锁定已开启</div>
        <AButton
          html-type="submit"
          type="primary"
          :loading="busy"
          :disabled="busy"
          class="login-submit"
        >
          {{ signedIn ? '重新确认登录状态' : '登录' }}
        </AButton>
        <div class="login-private"><Icon name="lock" :size="14" />笔记默认私有，分享由你决定</div>
        <details v-if="!compact" class="login-help">
          <summary>第一次使用或还没有账号？<Icon name="chevron" :size="15" /></summary>
          <p>账号在安装 DooKnow 时创建。</p>
          <p>如果由他人部署，请向部署者获取用户名和密码。</p>
          <p>如果由你部署，请在运行 DooKnow 的设备终端中继续完成安装，再回到这里登录。</p>
          <a
            href="https://github.com/bandoo-2001/doo-know#安装"
            target="_blank"
            rel="noopener noreferrer"
            >查看安装说明</a
          >
        </details>
      </form>
    </div>
  </div>
</template>
<style scoped>
.login-page {
  min-height: 100dvh;
  display: grid;
  place-items: center;
  padding: 32px;
  background: var(--surface);
}
.login-panel {
  display: grid;
  grid-template-columns: 1.05fr 1fr;
  width: min(100%, 1000px);
  min-width: 0;
  background: var(--panel);
  border: 1px solid var(--border);
  border-radius: 24px;
  overflow: hidden;
  box-shadow: 0 16px 64px -30px #26396538;
}
.login-story {
  --scene-sky: color-mix(in srgb, var(--blue) 21%, var(--blue-soft));
  position: relative;
  overflow: hidden;
  background: linear-gradient(var(--blue-soft), var(--scene-sky) 40%);
  padding: clamp(40px, 5vw, 72px) 10%;
}
.brand {
  gap: 10px;
  color: var(--blue);
  font-size: 28px;
  letter-spacing: -0.04em;
}
.login-story h1 {
  position: relative;
  z-index: 1;
  margin: 18px 0 0;
  font-size: clamp(20px, 2vw, 27px);
  line-height: 1.4;
  font-weight: 500;
  letter-spacing: 0.06em;
}
.login-story .lake-scene {
  position: absolute;
  width: max(100%, 785px);
  left: 50%;
  bottom: 0;
  transform: translateX(-50%);
  mask-image: linear-gradient(transparent, black 12%);
}
.login-card {
  min-width: 0;
  align-self: center;
  padding: 56px clamp(32px, 5vw, 70px) 44px;
}
.login-card h2 {
  font-size: 25px;
  line-height: 1.4;
  margin: 0 0 6px;
}
.login-card > p {
  color: var(--muted);
  margin: 0 0 28px;
  font-size: 14px;
}
.login-card label {
  display: block;
  font-size: 14px;
  font-weight: 500;
  margin: 18px 0 8px;
}
.login-card :deep(.ant-input-affix-wrapper) {
  min-height: 46px;
  gap: 6px;
  padding-block: 0;
  border-color: color-mix(in srgb, var(--border) 80%, var(--muted));
}
.login-card :deep(.ant-input-affix-wrapper:focus-within) {
  border-color: var(--focus);
}
.login-card :deep(.ant-input) {
  font-size: 15px;
}
.login-card :deep(.ant-input::placeholder),
.login-card :deep(.ant-input-prefix) {
  color: var(--muted);
}
.login-visibility {
  display: grid;
  place-items: center;
  width: 42px;
  height: 42px;
  margin-right: -9px;
  border: 0;
  border-radius: 6px;
  color: var(--muted);
  background: transparent;
}
.login-visibility:hover {
  color: var(--blue);
}
.login-caps {
  color: var(--ui-warning-text);
  margin-top: 6px;
  font-size: 13px;
}
.login-submit {
  margin-top: 26px;
  width: 100%;
  height: 46px;
  font-size: 15px;
  font-weight: 600;
}
.login-private {
  display: flex;
  align-items: center;
  justify-content: center;
  gap: 6px;
  color: var(--muted);
  font-size: 12px;
  margin-top: 16px;
}
.login-help {
  margin-top: 26px;
  padding-top: 10px;
  border-top: 1px solid var(--border);
  color: var(--muted);
  font-size: 13px;
  line-height: 1.65;
}
.login-help summary {
  cursor: pointer;
  display: flex;
  align-items: center;
  justify-content: space-between;
  min-height: 42px;
}
.login-help summary::-webkit-details-marker {
  display: none;
}
.login-help[open] svg {
  transform: rotate(90deg);
}
.login-help summary:hover,
.login-help a {
  color: var(--blue);
}
.login-help p {
  margin: 0 0 10px;
}
.compact,
.compact .login-panel {
  display: block;
  padding: 0;
  min-height: 0;
  background: transparent;
  border: 0;
  box-shadow: none;
  overflow: visible;
}
.compact .login-card {
  padding: 6px 2px;
}
.compact .brand {
  margin-bottom: 16px;
  font-size: 20px;
}
.compact h2 {
  font-size: 21px;
}
@media (max-width: 780px) {
  .login-page:not(.compact) {
    padding: 20px;
  }
  .login-panel {
    grid-template-columns: minmax(0, 1fr);
    max-width: 440px;
    border-radius: 18px;
  }
  .login-story {
    padding: 34px 26px;
    background: var(--blue-soft);
  }
  .login-story .lake-scene {
    left: auto;
    right: 0;
    transform: none;
    width: 270px;
    mask-image:
      linear-gradient(to right, transparent 20%, black 62%), linear-gradient(transparent, black 35%);
    mask-composite: intersect;
  }
  .login-story h1 {
    font-size: 14px;
    margin-top: 6px;
  }
  .brand {
    position: relative;
    z-index: 1;
    font-size: 22px;
    gap: 6px;
  }
  .brand svg {
    width: 24px;
  }
  .login-card {
    padding: 28px 26px 16px;
  }
  .login-card h2 {
    font-size: 21px;
  }
  .login-card :deep(.ant-input) {
    font-size: 16px;
  }
}
@media (max-width: 480px) {
  .login-page:not(.compact) {
    padding: 0;
    background: var(--panel);
    align-items: start;
  }
  .login-panel {
    max-width: none;
    border: 0;
    border-radius: 0;
    box-shadow: none;
  }
  .login-story {
    padding-block: clamp(24px, 6vh, 56px);
  }
  .login-story .lake-scene {
    width: min(81%, 340px);
  }
}
</style>
