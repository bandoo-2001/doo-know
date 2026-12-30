<script setup lang="ts">
import { computed, nextTick, onMounted, ref, watch } from 'vue';
import { scheduleNames, type ModelReport } from '../../../../shared/assistant-study';
import type { AiSchedule } from '../../../../shared/ai-contracts';
import { Button as AButton, Alert as AAlert, Popconfirm as APopconfirm } from 'ant-design-vue';
import {
  aiJobs,
  aiRoles,
  type AiRole,
  modelOptions,
  type AiConnection,
  type AiState,
  type AiVendor,
} from '../../../../shared/ai-contracts';
import { api } from '../../api';
import Icon from '../Icon.vue';
import AiConnectionEditor from './AiConnectionEditor.vue';
import SettingsTabs from './SettingsTabs.vue';

const emit = defineEmits<{ 'open-thread': [id: string] }>();
const tabs = [
  { key: 'models', icon: 'plug', label: '模型连接' },
  { key: 'policy', icon: 'shield', label: '用途与隐私' },
  { key: 'jobs', icon: 'clock', label: '定时任务' },
  { key: 'cost', icon: 'stats', label: '用量与预算' },
] as const;
const active = ref<(typeof tabs)[number]['key']>('models');
const reports = ref<ModelReport[]>([]);
const reportError = ref('');
watch(active, async (key) => {
  if (key !== 'cost') return;
  reportError.value = '';
  try {
    reports.value = await api<ModelReport[]>('/api/ai/evaluation');
  } catch {
    reportError.value = '无法读取效果统计，请稍后重新打开。';
  }
});
function selectBriefing(s: AiSchedule, choice: string) {
  if (choice in scheduleNames) {
    const name = choice as keyof typeof scheduleNames;
    s.briefing = name;
    s.job = name === 'morning' || name === 'evening' ? 'plan' : 'review';
    s.changesOnly = true;
    s.time = name === 'morning' ? '08:00' : name === 'evening' ? '20:00' : s.time;
  } else {
    delete s.briefing;
    s.job = choice as AiSchedule['job'];
  }
}
function quiet(s: AiSchedule, enable: boolean) {
  if (enable) {
    s.quietFrom = '22:00';
    s.quietTo = '07:00';
  } else {
    delete s.quietFrom;
    delete s.quietTo;
  }
}
const state = ref<AiState>(),
  busy = ref(false),
  error = ref(''),
  message = ref('');
const draft = ref<{ initial?: AiConnection; provider: AiVendor; refresh: boolean }>(),
  folders = ref(''),
  baseline = ref('');
const testing = ref('');
const page = ref<HTMLElement>();
watch(active, () => {
  message.value = '';
});
let returnTarget: string | undefined;
const tests = ref<Record<string, string>>({});
const presets = [
  { provider: 'ollama', label: 'Ollama', icon: 'shield', detail: '本机模型' },
  { provider: 'responses', label: 'OpenAI', icon: 'sparkles', detail: 'Responses API' },
  { provider: 'deepseek', label: 'DeepSeek', icon: 'graph', detail: '对话与推理' },
  { provider: 'qwen', label: '通义千问', icon: 'book', detail: '阿里云百炼' },
  { provider: 'anthropic', label: 'Claude', icon: 'write', detail: 'Messages API' },
  { provider: 'gemini', label: 'Gemini', icon: 'star', detail: 'Google AI' },
  { provider: 'moonshot', label: 'Kimi', icon: 'book', detail: '月之暗面' },
  { provider: 'zhipu', label: '智谱 GLM', icon: 'graph', detail: '智谱开放平台' },
  { provider: 'ark', label: '豆包', icon: 'sparkles', detail: '火山方舟' },
  { provider: 'siliconflow', label: '硅基流动', icon: 'plug', detail: 'SiliconCloud' },
  { provider: 'openrouter', label: 'OpenRouter', icon: 'graph', detail: '聚合模型' },
  { provider: 'compatible', label: '自定义接口', icon: 'sliders', detail: 'OpenAI 兼容' },
] as const;
const options = computed(() => modelOptions(state.value?.connections ?? []));
const local = computed(() => options.value.filter((v) => v.local));
const prefs = computed(() => state.value?.preferences);
const dirty = computed(
  () => !!state.value && JSON.stringify([prefs.value, folders.value]) !== baseline.value,
);
const total = computed(() => state.value?.usage.reduce((sum, v) => sum + v.cost, 0) ?? 0);
const calls = computed(() => state.value?.usage.reduce((sum, v) => sum + v.calls, 0) ?? 0);
const tokens = computed(
  () => state.value?.usage.reduce((sum, v) => sum + v.input + v.output, 0) ?? 0,
);
const graphManaged = computed(() => prefs.value?.roles.graph);
const vendorQuery = ref(''),
  showPresets = ref(false);
const needle = computed(() => vendorQuery.value.trim().toLocaleLowerCase());
const vendors = computed(() =>
  presets.filter((item) =>
    [item.label, item.provider, item.detail, item.provider === 'ollama' ? '本地 离线' : ''].some(
      (name) => name.toLocaleLowerCase().includes(needle.value),
    ),
  ),
);
const configured = computed(() =>
  (state.value?.connections ?? []).filter(
    (c) =>
      [
        c.name,
        c.provider,
        c.local ? '本地 本机' : '',
        ...c.models.flatMap((m) => [m.name, m.label || '']),
      ].some((s) => s.toLocaleLowerCase().includes(needle.value)) ||
      vendors.value.some((v) => v.provider === c.provider),
  ),
);
function rolesFor(c: AiConnection) {
  const prefix = c.id + '/';
  return (Object.keys(aiRoles) as AiRole[]).flatMap((key) => {
    const value = prefs.value?.roles[key];
    return value?.startsWith(prefix)
      ? [(key === 'chat' ? '默认问答' : '默认' + aiRoles[key]) + ' · ' + value.slice(prefix.length)]
      : [];
  });
}
function receive(value: AiState) {
  state.value = value;
  folders.value = value.preferences.privateFolders.join('\n');
  baseline.value = JSON.stringify([value.preferences, folders.value]);
}
async function work(fn: () => Promise<void>) {
  if (busy.value) return;
  busy.value = true;
  error.value = '';
  message.value = '';
  try {
    await fn();
  } catch (e) {
    error.value = e instanceof Error ? e.message : '请求未完成';
  } finally {
    busy.value = false;
    testing.value = '';
  }
}
const load = () => work(async () => receive(await api('/api/ai/settings')));
onMounted(load);
function edit(c?: AiConnection, refresh = false, provider: AiVendor = 'responses') {
  message.value = '';
  error.value = '';
  const target = document.activeElement;
  returnTarget = target instanceof HTMLElement ? target.dataset.trigger : undefined;
  draft.value = { initial: c, provider: c?.provider ?? provider, refresh };
  void nextTick(() => {
    page.value?.closest('.settings-workspace')?.scrollIntoView({ block: 'start' });
    page.value?.querySelector<HTMLElement>('.connection-editor')?.focus({ preventScroll: true });
  });
}
function cancelEdit() {
  draft.value = undefined;
  void nextTick(() => {
    const buttons = page.value?.querySelectorAll<HTMLButtonElement>('[data-trigger]');
    const target = Array.from(buttons ?? []).find((b) => b.dataset.trigger === returnTarget);
    (target ?? page.value?.querySelector<HTMLElement>('[aria-selected="true"]'))?.focus();
    returnTarget = undefined;
  });
}
function startPreset(provider: AiVendor) {
  edit(undefined, false, provider);
}
function saved(result: AiState) {
  tests.value = {};
  returnTarget = undefined;
  vendorQuery.value = '';
  showPresets.value = false;
  draft.value = undefined;
  receive(result);
  message.value = '已保存连接。可在知识助手中使用已启用的模型。';
  void nextTick(() =>
    page.value?.closest('.settings-workspace')?.scrollIntoView({ block: 'start' }),
  );
}
function remove(id: string) {
  void work(async () => {
    receive(await api('/api/ai/connections/' + id, 'DELETE', { version: state.value!.version }));
    message.value = '连接和所属定时任务已移除。';
  });
}
function testModel(c: AiConnection) {
  const current = prefs.value?.roles.chat;
  return (
    tests.value[c.id] ||
    (current?.startsWith(c.id + '/') ? current.slice(c.id.length + 1) : c.models[0].name)
  );
}
function test(c: AiConnection) {
  void work(async () => {
    const model = testModel(c);
    testing.value = c.id;
    const result = await api(
      '/api/ai/test',
      'POST',
      { model: c.id + '/' + model },
      { timeoutMs: 130000 },
    );
    state.value!.usage = (await api<AiState>('/api/ai/settings')).usage;
    message.value =
      c.name +
      ' · ' +
      model +
      ' 连接正常，测试使用约 ' +
      (result.input + result.output) +
      ' Token。';
  });
}
function addSchedule() {
  if (!local.value.length || !prefs.value) return;
  prefs.value.schedules.push({
    id: crypto.randomUUID(),
    job: 'plan',
    model: local.value[0].value,
    folder: '',
    time: '08:00',
    weekday: -1,
    enabled: false,
    includeTasks: false,
  });
}
function runSchedule(id: string) {
  void work(async () => {
    try {
      await api(
        '/api/ai/schedules/' + id + '/run',
        'POST',
        { version: state.value!.version },
        { timeoutMs: 150000 },
      );
    } finally {
      const latest = await api<AiState>('/api/ai/settings');
      state.value!.usage = latest.usage;
      state.value!.runs = latest.runs;
    }
    message.value = '已生成一次，结果可在助手的会话历史中查看。定时计划未改变。';
  });
}
function save() {
  if (!state.value) return;
  void work(async () => {
    const preferences = {
      ...prefs.value,
      privateFolders: [
        ...new Set(
          folders.value
            .split('\n')
            .map((x) => x.trim().replace(/^\/+|\/+$/g, ''))
            .filter(Boolean),
        ),
      ],
    };
    receive(await api('/api/ai/settings', 'PUT', { version: state.value!.version, preferences }));
    message.value = '设置已保存。';
  });
}
</script>
<template>
  <div class="settings-stack ai-prefs" ref="page">
    <AAlert v-if="error" type="error" show-icon :message="error" role="alert" />
    <AAlert
      v-else-if="message"
      closable
      @close="message = ''"
      type="success"
      show-icon
      :message="message"
      role="status"
    />
    <section v-if="!state || !prefs" class="settings-card">
      <AButton :loading="busy" @click="load">重新加载</AButton>
    </section>
    <section v-else-if="draft" class="connection-editor" tabindex="-1">
      <AiConnectionEditor :state="state" v-bind="draft" @cancel="cancelEdit" @saved="saved" />
    </section>
    <section v-else class="settings-card">
      <SettingsTabs v-model="active" :tabs="tabs" label="AI 设置分类">
        <template #label="{ tab }">
          <Icon v-if="tab.icon" :name="tab.icon" :size="16" />{{ tab.label }}
        </template>
        <template #models>
          <div class="provider-tools">
            <label class="vendor-search">
              <Icon name="search" :size="16" />
              <input
                v-model="vendorQuery"
                type="search"
                aria-label="搜索服务商、连接或模型"
                placeholder="搜索服务商、连接或模型"
                autocomplete="off"
                maxlength="200"
              />
            </label>
            <AButton type="primary" :disabled="dirty || busy" data-trigger="add" @click="edit()">
              <template #icon><Icon name="plus" :size="16" /></template>添加连接
            </AButton>
          </div>

          <section v-if="configured.length" class="connections">
            <h2>
              我的连接 <span class="tally">{{ configured.length }}</span>
            </h2>
            <article class="connection" v-for="c in configured" :key="c.id">
              <div class="ai-row">
                <span class="vendor-symbol" :data-provider="c.provider">
                  <Icon
                    :name="presets.find((v) => v.provider === c.provider)?.icon || 'plug'"
                    :size="20"
                  />
                </span>
                <div class="ai-info">
                  <div class="title-line">
                    <strong>{{ c.name }}</strong>
                    <span class="settings-indicator" :class="{ ready: c.local || c.remoteAllowed }">
                      {{ c.local ? '本机运行' : c.remoteAllowed ? '已启用' : '仅可测试' }}
                    </span>
                  </div>
                  <small>{{ c.baseUrl }}</small>
                </div>
                <div class="actions">
                  <AButton
                    :disabled="dirty || busy"
                    :data-trigger="'refresh-' + c.id"
                    @click="edit(c, true)"
                  >
                    <template #icon><Icon name="refresh" :size="14" /></template>刷新模型
                  </AButton>
                  <AButton :disabled="dirty || busy" :data-trigger="'edit-' + c.id" @click="edit(c)"
                    >编辑</AButton
                  >
                  <APopconfirm
                    title="删除此连接和关联定时任务？历史回答会保留。"
                    ok-text="确认删除"
                    cancel-text="取消"
                    @confirm="remove(c.id)"
                  >
                    <AButton
                      type="text"
                      class="delete"
                      aria-label="删除"
                      title="删除连接"
                      :disabled="dirty || busy"
                    >
                      <Icon name="trash" :size="16" />
                    </AButton>
                  </APopconfirm>
                </div>
              </div>
              <div class="connection-summary">
                <span><Icon name="list" :size="14" />{{ c.models.length }} 个模型</span>
                <span
                  ><Icon :name="c.keySet ? 'lock' : 'key'" :size="14" />{{
                    c.keySet ? '已保存密钥' : '无密钥'
                  }}</span
                >
                <span v-for="role in rolesFor(c)" :key="role" class="active-model">{{ role }}</span>
              </div>
              <div class="test-row">
                <label
                  >测试模型
                  <select
                    :aria-label="c.name + ' 测试模型'"
                    :value="testModel(c)"
                    :disabled="busy"
                    @change="tests[c.id] = ($event.target as HTMLSelectElement).value"
                  >
                    <option v-for="m in c.models" :key="m.name" :value="m.name">
                      {{ m.label || m.name }}
                    </option>
                  </select>
                </label>
                <AButton :disabled="busy" :loading="testing === c.id" @click="test(c)">
                  <template #icon><Icon name="activity" :size="15" /></template>测试
                </AButton>
                <small>仅发送测试问题，可能产生费用。</small>
              </div>
            </article>
          </section>

          <section v-if="!state.connections.length || needle || showPresets" class="providers">
            <h2 v-if="vendors.length">{{ needle ? '匹配的服务商' : '选择服务商' }}</h2>
            <p v-if="!state.connections.length && !needle">
              选择服务商后填写密钥，首个启用的模型将用于问答。
            </p>
            <div v-if="needle && !configured.length && !vendors.length" role="status" class="hint">
              <Icon name="search" :size="20" />
              <div>
                没有匹配的服务商或模型。
                <p>可更换关键词，或手动填写兼容服务地址。</p>
              </div>
              <AButton
                :disabled="busy || dirty"
                data-trigger="custom"
                @click="startPreset('compatible')"
                >使用自定义兼容接口</AButton
              >
            </div>
            <div v-if="vendors.length" class="ai-presets">
              <button
                v-for="v in vendors"
                :key="v.provider"
                :disabled="busy || dirty"
                type="button"
                :data-trigger="v.provider"
                @click="startPreset(v.provider)"
              >
                <span class="vendor-symbol" :data-provider="v.provider"
                  ><Icon :name="v.icon" :size="20"
                /></span>
                <span
                  ><strong>{{ v.label }}</strong
                  ><small>{{ v.detail }}</small></span
                >
                <Icon name="forward" :size="15" />
              </button>
            </div>
          </section>
          <div v-if="state.connections.length && !needle" class="actions more-providers">
            <AButton :aria-expanded="showPresets" @click="showPresets = !showPresets">
              <template #icon><Icon name="apps" :size="15" /></template
              >{{ showPresets ? '收起服务商' : '浏览全部服务商' }}
            </AButton>
            <AButton
              v-if="!showPresets"
              :disabled="dirty || busy"
              data-trigger="local"
              @click="startPreset('ollama')"
              >添加本机 Ollama</AButton
            >
            <AButton
              v-if="!showPresets"
              :disabled="dirty || busy"
              data-trigger="custom"
              @click="startPreset('compatible')"
              >使用自定义兼容接口</AButton
            >
          </div>
          <p class="privacy">
            <Icon
              name="shield"
              :size="16"
            />密钥仅在服务端加密保存，不写入知识库。远程模型只接收你确认的内容。
          </p>
        </template>
        <template #policy>
          <div class="policy">
            <section class="defaults">
              <h2><Icon name="sliders" :size="17" />按用途选择默认模型</h2>
              <p>未单独指定的用途会沿用问答模型。这里的图谱模型限本机使用。</p>
              <label v-for="(label, k) in aiRoles" :key="k"
                >{{ label }}
                <select v-model="prefs.roles[k]">
                  <option value="">
                    {{
                      k === 'graph' ? '沿用独立图谱设置' : k === 'chat' ? '每次手选' : '跟随问答'
                    }}
                  </option>
                  <option v-if="k === 'graph'" value="off">仅基础分析</option>
                  <option
                    v-for="m in k === 'graph' ? local : options"
                    :key="m.value"
                    :value="m.value"
                    :disabled="!m.enabled"
                  >
                    {{ m.label }}{{ m.enabled ? '' : '（未启用）' }}
                  </option>
                </select>
              </label>
              <p v-if="graphManaged && graphManaged !== 'off'">
                保存后将使用本机模型重新分析知识图谱。
              </p>
            </section>
            <section>
              <h2><Icon name="shield" :size="17" />隐私与记忆</h2>
              <label
                >仅限本机的私人目录
                <textarea
                  v-model="folders"
                  rows="4"
                  placeholder="每行一个库内相对目录，例如 50-Journal"
                />
              </label>
              <p>子目录同样受限。设置后独立图谱的远程分析会暂停。手动输入的内容请自行核对。</p>
              <label
                >长期记忆
                <textarea
                  v-model="prefs.memory"
                  maxlength="4000"
                  rows="5"
                  placeholder="常用背景、偏好或应长期记住的规则"
                />
              </label>
              <p>保存在当前实例，每次提问都可选择是否带入。</p>
            </section>
          </div>
        </template>
        <template #jobs>
          <div class="ai-row">
            <h2><Icon name="clock" :size="17" />定时生成建议</h2>
            <AButton :disabled="!local.length || prefs.schedules.length >= 16" @click="addSchedule"
              >添加定时任务</AButton
            >
          </div>
          <p>
            使用本机 Ollama，按服务器时区
            {{ state.timeZone }} 运行，结果进入会话历史。到点后启动服务会补跑当天一次。
          </p>
          <div v-if="!local.length" class="hint">
            <Icon name="monitor" :size="22" />
            <div>
              请先添加本机 Ollama 连接。
              <p>定时任务仅使用本机模型。</p>
            </div>
            <AButton :disabled="dirty || busy" data-trigger="local" @click="startPreset('ollama')"
              >添加本机 Ollama</AButton
            >
          </div>
          <p v-else-if="!prefs.schedules.length" class="hint">
            暂无定时任务。创建后可以先手动运行一次，确认结果再启用。
          </p>
          <div v-for="(s, i) in prefs.schedules" :key="s.id" class="job">
            <div class="ai-pair">
              <label
                >任务<select
                  :value="s.briefing || s.job"
                  @change="selectBriefing(s, ($event.target as HTMLSelectElement).value)"
                >
                  <option v-for="(name, key) of scheduleNames" :value="key" :key="key">
                    {{ name }}
                  </option>
                  <option
                    v-for="k in ['plan', 'weekly', 'organize', 'review'] as const"
                    :key="k"
                    :value="k"
                  >
                    {{ aiJobs[k] }}
                  </option>
                </select></label
              >
              <label
                >本机模型<select v-model="s.model">
                  <option v-for="m in local" :key="m.value" :value="m.value">{{ m.label }}</option>
                </select></label
              >
              <label
                >频率<select v-model.number="s.weekday">
                  <option :value="-1">每天</option>
                  <option v-for="(d, n) in '日一二三四五六'" :key="n" :value="n">
                    每周{{ d }}
                  </option>
                </select></label
              >
              <label>时间<input v-model="s.time" type="time" /></label>
            </div>
            <label
              >资料目录<input v-model.trim="s.folder" placeholder="留空使用整个知识库"
            /></label>
            <div class="ai-row">
              <label class="check"
                ><input type="checkbox" v-model="s.changesOnly" />资料无变化时跳过</label
              >
              <label class="check"
                ><input
                  type="checkbox"
                  :checked="s.quietFrom !== undefined"
                  @change="quiet(s, ($event.target as HTMLInputElement).checked)"
                />静默时段</label
              >
              <template v-if="s.quietFrom !== undefined">
                <label>静默开始<input type="time" v-model="s.quietFrom" /></label>
                <label>静默结束<input type="time" v-model="s.quietTo" /></label>
              </template>
              <label class="check"
                ><input v-model="s.includeTasks" type="checkbox" />包含 To Doo</label
              >
              <label class="check"><input v-model="s.enabled" type="checkbox" />启用</label>
              <AButton :disabled="dirty || busy" @click="runSchedule(s.id)">立即运行一次</AButton>
              <AButton danger @click="prefs.schedules.splice(i, 1)">移除</AButton>
            </div>
            <p v-for="run in state.runs.filter((r) => r.id === s.id).slice(0, 1)" :key="run.day">
              {{ run.day }} · {{ run.status }}
              <AButton
                v-if="run.threadId"
                type="link"
                :disabled="dirty || busy"
                @click="emit('open-thread', run.threadId)"
                >打开结果</AButton
              >
            </p>
          </div>
        </template>
        <template #cost>
          <div class="billing">
            <div>
              <h2><Icon name="stats" :size="17" />{{ state.month }} 用量</h2>
              <div class="amount">
                预估 <strong>¥{{ total.toFixed(5) }}</strong>
              </div>
              <p>{{ calls }} 次调用 · {{ tokens.toLocaleString() }} Token</p>
            </div>
            <div>
              <label
                >月度预算（元，0 表示不限）
                <input type="number" v-model.number="prefs.monthlyBudget" min="0" step="0.01" />
              </label>
              <template v-if="prefs.monthlyBudget > 0">
                <progress
                  aria-label="预算使用进度"
                  :value="Math.min(total, prefs.monthlyBudget)"
                  :max="prefs.monthlyBudget"
                ></progress>
                <small>{{
                  total >= prefs.monthlyBudget
                    ? '预算已用完'
                    : '剩余 ¥' + (prefs.monthlyBudget - total).toFixed(5)
                }}</small>
              </template>
            </div>
          </div>
          <p>
            按连接单价预留本轮费用，超过预算时停止调用。服务未返回用量时按文本大小估算，实际费用以服务商账单为准。独立图谱连接不在此统计中。
          </p>
          <section class="usage">
            <h2>模型用量</h2>
            <p v-if="!state.usage.length">本月还没有调用记录。</p>
            <div class="ai-row metric" v-for="u in state.usage" :key="u.model">
              <div>
                <strong>{{ u.model }}</strong>
                <p>
                  {{ u.calls }} 次 · 输入 {{ u.input.toLocaleString() }} / 输出
                  {{ u.output.toLocaleString() }} Token · {{ u.estimated }} 次估算
                </p>
              </div>
              <strong>¥{{ u.cost.toFixed(5) }}</strong>
            </div>
          </section>
          <section v-if="reports.length || reportError" class="performance">
            <h2>本月模型表现</h2>
            <p>
              按模型显示名汇总当前账号的调用。反馈只统计本库已保存的回答，相同显示名会合并。未完成包含取消、超时和出错。
            </p>
            <p v-if="reportError" role="alert">{{ reportError }}</p>
            <article v-for="row in reports" :key="row.model" class="metric">
              <strong>{{ row.model }}</strong>
              <p>
                {{ row.calls }} 次 · 平均 {{ (row.avgMs / 1000).toFixed(1) }} 秒 · 未完成
                {{ row.failed }} 次 · 估算 ¥{{ row.cost.toFixed(5) }}
              </p>
              <small v-if="row.failed"
                >取消 {{ row.cancelled }} · 超时 {{ row.timeouts }} · 其他错误
                {{ row.errors }}</small
              >
              <p>
                有帮助 {{ row.helpful }} · 引用问题 {{ row.citation }} · 遗漏资料
                {{ row.incomplete }} · 结论有误 {{ row.incorrect }}
              </p>
            </article>
          </section>
        </template>
      </SettingsTabs>
      <div class="ai-row save" v-if="dirty">
        <span>有未保存的更改</span>
        <div class="ai-row">
          <AButton @click="load" :disabled="busy">放弃更改</AButton
          ><AButton type="primary" :loading="busy" @click="save">保存 AI 设置</AButton>
        </div>
      </div>
    </section>
  </div>
</template>
<style scoped>
:global(.settings-workspace:has(> .ai-prefs > .connection-editor)) {
  max-width: 1220px;
}
.connection-editor {
  min-width: 0;
  outline: none;
}
.ai-prefs {
  container: ai-settings / inline-size;
  font-size: 13px;
}
.ai-prefs > .ant-alert {
  position: sticky;
  top: 6px;
  z-index: 3;
}
.ai-prefs > .ant-alert-success {
  background: color-mix(in srgb, var(--todo-green) 10%, var(--panel));
  border-color: color-mix(in srgb, var(--todo-green) 25%, var(--border));
}
.ai-prefs > .settings-card {
  border-radius: var(--ui-panel-radius);
}
.ai-prefs :deep(.settings-tab-bar) {
  flex-wrap: wrap;
  margin-bottom: 20px;
}
.ai-prefs :deep(.settings-tab-bar button) {
  display: inline-flex;
  align-items: center;
  justify-content: center;
  gap: 7px;
}
.ai-prefs h2,
.ai-row,
.title-line,
.actions,
.hint,
.provider-tools,
.privacy,
.test-row,
.connection-summary,
.connection-summary span {
  display: flex;
  align-items: center;
  flex-wrap: wrap;
  gap: 8px;
}
.ai-prefs h2 {
  margin: 0;
  font-size: 16px;
  font-weight: 600;
}
.ai-prefs h2 svg {
  color: var(--blue);
}
.ai-prefs p,
.ai-prefs small {
  font-size: 13px;
  color: var(--muted);
  line-height: 1.65;
  margin: 6px 0 0;
}
.ai-prefs small {
  font-size: 12px;
}
.ai-row {
  justify-content: space-between;
}
.ai-row > * {
  min-width: 0;
}
.ai-prefs label:not(.vendor-search) {
  display: grid;
  gap: 6px;
  min-width: 0;
  margin-top: 14px;
  font-size: 13px;
  font-weight: 500;
}
.ai-prefs .job label.check {
  display: flex;
  align-items: center;
  gap: 7px;
  margin: 0;
}
.ai-prefs .job input[type='checkbox'] {
  width: 16px;
  height: 16px;
  margin: 0;
  accent-color: var(--blue);
}
.settings-card :where(input:not([type='checkbox']), textarea, select) {
  border: 1px solid var(--ui-field-line);
  border-radius: var(--ui-radius);
  background: var(--panel);
  color: var(--text);
  font: inherit;
  font-weight: 400;
  padding: 7px 10px;
  min-width: 0;
  min-height: var(--ui-control);
  width: 100%;
  box-sizing: border-box;
  scroll-margin-block: 76px 120px;
}
.ai-prefs textarea {
  resize: vertical;
  line-height: 1.6;
}
.settings-card :is(select, input, textarea, button):focus-visible {
  outline: 2px solid var(--blue);
  outline-offset: 2px;
}
.provider-tools {
  margin-bottom: 22px;
  flex-wrap: nowrap;
  gap: 12px;
}
.vendor-search {
  flex: 1;
  position: relative;
  min-width: 0;
}
.vendor-search svg {
  position: absolute;
  left: 12px;
  top: 50%;
  transform: translateY(-50%);
  pointer-events: none;
  color: var(--muted);
}
.vendor-search input[type='search'] {
  padding-left: 36px;
}
.ai-presets {
  display: grid;
  grid-template-columns: repeat(4, minmax(0, 1fr));
  gap: 12px;
  margin-top: 16px;
}
.ai-presets button {
  display: flex;
  align-items: center;
  min-width: 0;
  background: var(--panel);
  border: 1px solid var(--border);
  border-radius: var(--ui-panel-radius);
  color: var(--text);
  padding: 16px 12px;
  gap: 11px;
  text-align: left;
  font: inherit;
  cursor: pointer;
  transition:
    background 0.15s,
    border-color 0.15s;
}
.ai-presets button:disabled {
  cursor: default;
  opacity: 0.65;
}
.ai-presets button:enabled:hover {
  border-color: color-mix(in srgb, var(--blue) 55%, var(--border));
  background: color-mix(in srgb, var(--blue-soft) 40%, var(--panel));
}
.ai-presets button > svg {
  margin-left: auto;
  color: var(--muted);
  flex: none;
}
.ai-presets button > span {
  min-width: 0;
  overflow-wrap: anywhere;
}
.ai-presets strong,
.title-line strong {
  font-size: 14px;
  font-weight: 600;
}
.ai-presets small,
.ai-info small {
  display: block;
  margin-top: 2px;
}
.vendor-symbol {
  display: grid;
  place-items: center;
  width: 38px;
  height: 38px;
  flex: none;
  border-radius: 11px;
  color: var(--blue);
  background: var(--blue-soft);
}
.vendor-symbol[data-provider='responses'],
.vendor-symbol[data-provider='ollama'],
.vendor-symbol[data-provider='moonshot'] {
  color: var(--ui-success-text);
  background: color-mix(in srgb, var(--todo-green) 12%, var(--panel));
}
.vendor-symbol[data-provider='gemini'],
.vendor-symbol[data-provider='qwen'],
.vendor-symbol[data-provider='siliconflow'] {
  color: light-dark(#704ecd, #c5b0f3);
  background: color-mix(in srgb, #8261e8 12%, var(--panel));
}
.vendor-symbol[data-provider='anthropic'],
.vendor-symbol[data-provider='ark'] {
  color: light-dark(#b55b3d, #ffc4a5);
  background: color-mix(in srgb, #e39062 14%, var(--panel));
}
.vendor-symbol[data-provider='compatible'] {
  background: var(--surface);
  color: var(--muted);
}
.tally {
  font-size: 13px;
  color: var(--muted);
  font-weight: 500;
}
.connection,
.job {
  padding: 16px;
  border: 1px solid var(--border);
  border-radius: var(--ui-panel-radius);
  margin-top: 12px;
}
.connection > .ai-row {
  gap: 12px;
}
.ai-info {
  flex: 1 1 264px;
}
.connection-summary {
  margin-block: 12px;
  color: var(--muted);
  font-size: 12px;
  gap: 6px 16px;
}
.connection-summary span {
  gap: 4px;
  min-width: 0;
}
.active-model {
  color: var(--blue);
}
.test-row {
  padding-top: 12px;
  border-top: 1px solid var(--border);
}
.test-row label:not(.vendor-search) {
  margin-top: 0;
  display: flex;
  align-items: center;
  flex: 0 1 326px;
  flex-wrap: nowrap;
  white-space: nowrap;
  gap: 10px;
}
.test-row small {
  margin: 0 0 0 4px;
}
.connection .delete:not(:disabled) {
  color: var(--muted);
}
.connection .delete:not(:disabled):hover {
  color: var(--ui-danger-text);
}
.delete.ant-btn {
  padding-inline: 8px;
}
.connections + .providers {
  margin-top: 24px;
}
.more-providers {
  margin-top: 16px;
}
p.privacy {
  margin-top: 20px;
  padding-top: 16px;
  border-top: 1px solid var(--border);
  font-size: 12px;
  flex-wrap: nowrap;
  align-items: start;
}
.privacy svg {
  flex: none;
  color: var(--ui-success-text);
  margin-top: 2px;
}
.ai-pair,
.policy,
.billing {
  display: grid;
  grid-template-columns: repeat(2, minmax(0, 1fr));
  gap: 0 16px;
  align-items: end;
}
.policy {
  align-items: start;
  gap: 24px;
}
.policy > section + section {
  padding-left: 24px;
  border-left: 1px solid var(--border);
}
.policy p {
  font-size: 12px;
}
.policy .defaults label {
  grid-template-columns: 104px minmax(0, 1fr);
  align-items: center;
}
.hint,
.billing {
  background: var(--surface);
  padding: 18px;
  border-radius: var(--ui-panel-radius);
  gap: 14px;
}
.hint,
p.hint {
  margin-top: 18px;
}
.hint > div {
  flex: 1 1 200px;
}
.hint svg {
  color: var(--blue);
}
.hint p {
  margin: 0;
}
.job > .ai-row {
  justify-content: start;
  gap: 12px 18px;
  margin-top: 16px;
}
.job > .ai-row label {
  margin: 0;
}
.job > .ai-row button:first-of-type {
  margin-left: auto;
}
.job .ai-pair label:nth-child(-n + 2) {
  margin-top: 0;
}
.billing {
  align-items: center;
  margin-bottom: 12px;
  font-variant-numeric: tabular-nums;
}
.billing .amount {
  margin-top: 10px;
}
.amount strong {
  font-size: 22px;
  margin-left: 4px;
  font-weight: 650;
}
.billing progress {
  width: 100%;
  height: 7px;
  accent-color: var(--blue);
}
.billing label:not(.vendor-search) {
  margin: 0 0 4px;
}
.usage,
.performance {
  margin-top: 24px;
}
.metric {
  border-top: 1px solid var(--border);
  padding: 14px 0;
  font-variant-numeric: tabular-nums;
}
.metric:first-of-type {
  margin-top: 12px;
}
.ai-row.save {
  position: sticky;
  bottom: 0;
  background: var(--panel);
  padding-block: 14px;
  border-top: 1px solid var(--border);
  margin-top: 16px;
  color: var(--blue);
}
@container ai-settings (max-width: 860px) {
  .ai-presets {
    grid-template-columns: repeat(3, minmax(0, 1fr));
  }
  .policy .defaults label {
    grid-template-columns: minmax(0, 1fr);
  }
}
@container ai-settings (max-width: 710px) {
  .policy,
  .billing {
    grid-template-columns: minmax(0, 1fr);
  }
  .policy > section + section {
    border-top: 1px solid var(--border);
    border-left: 0;
    padding: 18px 0 0;
  }
  .ai-presets {
    grid-template-columns: repeat(2, minmax(0, 1fr));
  }
  .test-row label:not(.vendor-search) {
    flex: 1;
  }
  .test-row small {
    margin: 0;
    width: 100%;
  }
}
@container ai-settings (max-width: 545px) {
  .ai-prefs :deep(.settings-tab-bar) {
    gap: 0;
  }
  .ai-prefs :deep(.settings-tab-bar button) {
    flex: 1 1 auto;
    min-height: 44px;
    font-size: 13px;
    padding-inline: 2px;
  }
  .ai-prefs :deep(.settings-tab-bar svg) {
    display: none;
  }
  .ai-prefs .settings-card .ant-btn {
    min-height: 42px;
    padding-inline: 10px;
  }
  .provider-tools {
    gap: 8px;
  }
  .vendor-search input[type='search'] {
    padding-left: 28px;
  }
  .vendor-search svg {
    left: 8px;
  }
  .ai-pair {
    grid-template-columns: minmax(0, 1fr);
  }
  .job .ai-pair label:nth-child(2) {
    margin-top: 14px;
  }
  .job > .ai-row button:first-of-type {
    margin-left: 0;
  }
  .ai-presets {
    gap: 8px;
  }
  .ai-presets button {
    flex-direction: column;
    align-items: start;
    padding: 12px;
    gap: 8px;
  }
  .ai-presets button > svg {
    display: none;
  }
  .ai-presets .vendor-symbol {
    width: 32px;
    height: 32px;
  }
  .ai-presets strong {
    font-size: 14px;
  }
  .ai-info {
    flex-basis: calc(100% - 54px);
  }
  .connection .actions {
    width: 100%;
  }
  .connection .delete {
    margin-left: auto;
  }
  .ai-row.save {
    justify-content: end;
  }
  .ai-row.save > span {
    margin-right: auto;
  }
}
@container ai-settings (max-width: 340px) {
  .provider-tools {
    flex-wrap: wrap;
  }
  .vendor-search {
    flex-basis: 100%;
  }
  .ai-presets button {
    padding: 10px 7px;
  }
  .test-row label:not(.vendor-search) {
    flex-direction: column;
    align-items: start;
    gap: 4px;
  }
  .test-row {
    align-items: end;
  }
}
</style>
