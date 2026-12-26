<script setup lang="ts">
import { computed, onDeactivated, ref, watch } from 'vue';
import { Alert as AAlert, Button as AButton, Input as AInput } from 'ant-design-vue';
import type { ToDooRequest } from '../../to-doo-workbench';
import { useToDooConfirm } from '../../to-doo-controls';

const props = defineProps<{ request: ToDooRequest; active?: boolean }>();
const confirm = useToDooConfirm();
const endpoint = '/api/to-doo/watch/devices';
const devices = ref<{ id: string; createdAt: string; reminders?: boolean }[]>([]);
const userCode = ref('');
const normalizedCode = computed(() => userCode.value.toUpperCase().replace(/[\s-]/g, ''));
const validCode = computed(() => /^[A-HJ-NP-Z2-9]{8}$/.test(normalizedCode.value));
const busy = ref(false);
const error = ref('');
const notice = ref('');

async function refresh() {
  const result = await props.request(endpoint);
  devices.value = result.devices;
}

async function run(action: () => Promise<void>) {
  if (busy.value) return;
  busy.value = true;
  error.value = '';
  notice.value = '';
  try {
    await action();
  } catch (cause) {
    error.value = cause instanceof Error ? cause.message : '请求失败，请重试';
  } finally {
    busy.value = false;
  }
}

function approve() {
  if (!validCode.value) return;
  const code = normalizedCode.value;
  void run(async () => {
    await props.request(endpoint + '/approve', 'POST', { userCode: code });
    userCode.value = '';
    notice.value = '已授权，请回到手表完成连接。';
    await refresh();
  });
}

async function reminders(id: string, enabled: boolean) {
  if (
    enabled &&
    !(await confirm(
      '在这台已配对的手表上显示当前任务和习惯提醒，允许确认收到。确认提醒不会完成任务或打卡。',
      { title: '开启手表提醒' },
    ))
  )
    return;
  await run(async () => {
    await props.request(endpoint + '/' + encodeURIComponent(id) + '/reminders', 'PUT', { enabled });
    notice.value = enabled
      ? '已开启，手表下次同步时可查看提醒。'
      : '已停用，手表下次同步时会移除提醒。';
    await refresh();
  });
}

async function revoke(id: string) {
  if (
    !(await confirm('解除后，这块手表需要重新配对才能访问 To Doo。', {
      title: '解除手表配对',
      danger: true,
    }))
  )
    return;
  await run(async () => {
    await props.request(endpoint + '/' + encodeURIComponent(id), 'DELETE');
    notice.value = '已解除手表配对。';
    await refresh();
  });
}

watch(
  () => props.active !== false,
  (enabled) => {
    if (enabled) void run(refresh);
  },
  { immediate: true },
);
onDeactivated(() => {
  userCode.value = '';
});
</script>

<template>
  <section class="todo-panel" aria-label="手表配对">
    <div class="todo-panel-header">
      <h2>手表配对</h2>
      <AButton type="link" :disabled="busy" @click="run(refresh)">刷新手表列表</AButton>
    </div>
    <form class="todo-pad todo-form" @submit.prevent="approve">
      <p>打开手表上的 To Doo，在这里输入表上显示的 8 位配对码。</p>
      <label
        >手表配对码<AInput
          v-model:value="userCode"
          autocomplete="one-time-code"
          autocapitalize="characters"
          :maxlength="16"
          :disabled="busy"
          required
      /></label>
      <div class="todo-actions">
        <AButton type="primary" html-type="submit" :disabled="busy || !validCode">授权手表</AButton>
      </div>
      <AAlert v-if="error" type="error" :message="error" show-icon role="alert" />
      <p v-if="notice" role="status">{{ notice }}</p>
    </form>
    <p v-if="devices.length" class="todo-pad todo-muted">
      手表提醒按设备授权。应用在前台时同步最近到期的任务和习惯，手表熄屏时不主动唤醒。
    </p>
    <div v-for="device in devices" :key="device.id" class="todo-setting-row">
      <div>
        <h3>小米手表 · {{ device.id.slice(-6) }}</h3>
        <p>授权于 {{ new Date(device.createdAt).toLocaleString() }}</p>
      </div>
      <div class="todo-actions">
        <AButton type="link" :disabled="busy" @click="reminders(device.id, !device.reminders)">{{
          device.reminders ? '停用手表提醒' : '开启手表提醒'
        }}</AButton>
        <AButton type="link" danger :disabled="busy" @click="revoke(device.id)">解除配对</AButton>
      </div>
    </div>
  </section>
</template>
