<script setup lang="ts">
import { onBeforeUnmount, ref, watch } from 'vue';
import { Button as AButton } from 'ant-design-vue';
import type { ToDooDateTime } from '../../../../shared/to-doo-contracts';
import type { ToDooWorkbench } from '../../to-doo-workbench';
import { useToDooConfirm } from '../../to-doo-controls';
import ToDooDisclosure from './ToDooDisclosure.vue';
const props = defineProps<{
  model: ToDooWorkbench;
  busy: boolean;
  run: (action: () => Promise<void>) => Promise<void>;
}>();
const confirmAction = useToDooConfirm();
let disposed = false;
onBeforeUnmount(() => {
  disposed = true;
});
type Change = {
  title: string;
  direction: 'pull' | 'push' | 'review' | 'link';
  reason: string;
  token: string;
  local?: ToDooDateTime;
  remote?: ToDooDateTime;
  localTitle?: string;
  remoteTitle?: string;
  localEnd?: ToDooDateTime | null;
  remoteEnd?: ToDooDateTime | null;
  localDescription?: string;
  remoteDescription?: string;
  destination: string;
  rebind?: boolean;
};
const changes = ref<Change[]>(),
  calendarError = ref(''),
  provider = ref<'caldav' | 'google'>('caldav');
watch([provider, () => props.model.state.snapshot?.version], () => {
  changes.value = undefined;
  calendarError.value = '';
});
function calendarTime(value?: ToDooDateTime | null) {
  return value
    ? [
        value.date,
        value.time || '全天',
        value.timeMode === 'floating' ? '浮动时间' : value.timeZone,
      ].join(' ')
    : '—';
}
async function sync(item?: Change) {
  if (props.busy) return;
  const dataset = props.model.state.snapshot?.datasetId;
  if (!dataset) return;
  if (item) {
    const action =
      item.direction === 'link'
        ? '仅登记同步关系，不修改日程正文。'
        : item.direction === 'pull'
          ? '将所选远端日程写入本地。'
          : '将标题、时间和说明写入这个日历。';
    if (
      !(await confirmAction(
        [
          item.rebind ? '授权账户可能已变更。请先确认重新绑定的日历。' : '',
          item.destination,
          '「' + item.title + '」',
          action,
        ]
          .filter(Boolean)
          .join('\n'),
      ))
    )
      return;
  }
  if (
    disposed ||
    dataset !== props.model.state.snapshot?.datasetId ||
    (item && !changes.value?.includes(item))
  )
    return;
  await props.run(async () => {
    calendarError.value = '';
    try {
      if (item) {
        await props.model.request(
          '/api/studio/calendar/apply',
          'POST',
          { token: item.token, source: provider.value },
          { timeoutMs: 30000 },
        );
        changes.value = undefined;
        if (!disposed && dataset === props.model.state.snapshot?.datasetId) {
          await props.model.load();
          props.model.state.notice = '已处理所选日程，继续前请重新检查远端变化。';
        }
        return;
      }
      changes.value = undefined;
      const version = props.model.state.snapshot?.version;
      const preview = await props.model.request(
        '/api/studio/calendar/preview',
        'POST',
        { source: provider.value },
        { timeoutMs: 20000 },
      );
      if (
        !disposed &&
        dataset === props.model.state.snapshot?.datasetId &&
        version === props.model.state.snapshot?.version
      )
        changes.value = preview;
    } catch (e) {
      if (item) changes.value = undefined;
      calendarError.value = (e as Error).message;
    }
  });
}
</script>
<template>
  <ToDooDisclosure class="todo-connection-disclosure">
    <template #header><span>同步 CalDAV 与 Google Calendar</span></template>
    <div class="calendar-exchange">
      <div class="line">
        <label
          >同步服务
          <select v-model="provider" :disabled="busy">
            <option value="caldav">CalDAV</option>
            <option value="google">Google Calendar</option>
          </select></label
        >
      </div>
      <p>
        核对每项标题、说明和时间后单独确认。重复日程、订阅、删除和双端冲突保留在原日历，不会自动覆盖。
      </p>
      <AButton html-type="button" :disabled="busy" @click="sync()">检查远端变化</AButton>
      <p v-if="calendarError" role="alert">{{ calendarError }}</p>
      <p v-if="changes?.[0]">{{ changes[0].destination }}</p>
      <p v-if="changes?.[0]?.rebind" role="alert">
        授权已更新，请核对目标后重新绑定。相同内容仅登记关系，双端差异需人工核对。
      </p>
      <p v-if="changes && !changes.length">没有待处理的日程</p>
      <details v-for="c in changes" :key="c.token">
        <summary>{{ c.title }} · {{ c.reason }}</summary>
        <p v-if="c.local">
          本地 · {{ c.localTitle }} · {{ calendarTime(c.local) }} – {{ calendarTime(c.localEnd) }}
        </p>
        <p v-if="c.localDescription">{{ c.localDescription }}</p>
        <p v-if="c.remote">
          远端 · {{ c.remoteTitle }} · {{ calendarTime(c.remote) }} –
          {{ calendarTime(c.remoteEnd) }}
        </p>
        <p v-if="c.remoteDescription">{{ c.remoteDescription }}</p>
        <AButton
          html-type="button"
          v-if="c.direction !== 'review'"
          :disabled="busy"
          @click="sync(c)"
        >
          {{
            c.direction === 'link'
              ? '登记同步关系'
              : c.direction === 'pull'
                ? '接收日程'
                : '发送日程'
          }}
        </AButton>
      </details>
    </div>
  </ToDooDisclosure>
</template>
<style scoped>
.calendar-exchange {
  display: grid;
  gap: 10px;
  overflow-wrap: anywhere;
}
.calendar-exchange :is(select, summary) {
  padding: 6px;
  cursor: pointer;
  color: inherit;
}
.calendar-exchange select {
  background: var(--surface);
  border: 1px solid var(--border);
  border-radius: var(--ui-radius);
  margin-inline-start: 8px;
}
.calendar-exchange button {
  justify-self: start;
}
.calendar-exchange p {
  margin: 4px 0;
}
</style>
