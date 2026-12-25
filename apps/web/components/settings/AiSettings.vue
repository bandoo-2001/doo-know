<script setup lang="ts">
import { computed, onMounted, ref } from 'vue';
import { Button as AButton, Alert as AAlert, Popconfirm as APopconfirm } from 'ant-design-vue';
import {
  aiJobs,
  aiRoles,
  aiVendors,
  modelOptions,
  type AiConnection,
  type AiModel,
  type AiState,
  type AiVendor,
} from '../../../../shared/ai-contracts';
import { api } from '../../api';
import Icon from '../Icon.vue';
import SettingsTabs from './SettingsTabs.vue';

const tabs = [
  { key: 'models', label: '模型连接' },
  { key: 'policy', label: '用途与隐私' },
  { key: 'jobs', label: '定时任务' },
  { key: 'cost', label: '用量与预算' },
] as const;
const active = ref<(typeof tabs)[number]['key']>('models');
const state = ref<AiState>(),
  busy = ref(false),
  error = ref(''),
  message = ref('');
const draft = ref<AiConnection>(),
  key = ref(''),
  clearKey = ref(false),
  folders = ref(''),
  baseline = ref('');
const tests = ref<Record<string, string>>({});
const presets = [
  { provider: 'responses', label: 'OpenAI', icon: 'sparkles', detail: 'Responses API' },
  { provider: 'deepseek', label: 'DeepSeek', icon: 'graph', detail: '对话与推理' },
  { provider: 'qwen', label: '通义千问', icon: 'book', detail: '阿里云百炼' },
  { provider: 'anthropic', label: 'Claude', icon: 'write', detail: 'Messages API' },
  { provider: 'gemini', label: 'Gemini', icon: 'star', detail: 'Google AI' },
  { provider: 'ollama', label: 'Ollama', icon: 'shield', detail: '本机模型' },
] as const;
function startPreset(provider: AiVendor) {
  edit();
  draft.value!.provider = provider;
  updateVendor();
}
const options = computed(() => modelOptions(state.value?.connections ?? []));
const local = computed(() => options.value.filter((v) => v.local));
const prefs = computed(() => state.value?.preferences);
const dirty = computed(
  () => !!state.value && JSON.stringify([prefs.value, folders.value]) !== baseline.value,
);
const total = computed(() => state.value?.usage.reduce((sum, v) => sum + v.cost, 0) ?? 0);
const graphManaged = computed(() => prefs.value?.roles.graph);
const emptyModel = (): AiModel => ({ name: '', label: '', inputPrice: 0, outputPrice: 0 });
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
  }
}
const load = () => work(async () => receive(await api('/api/ai/settings')));
onMounted(load);
function edit(c?: AiConnection) {
  message.value = '';
  error.value = '';
  key.value = '';
  clearKey.value = false;
  draft.value = c
    ? JSON.parse(JSON.stringify(c))
    : {
        id: '',
        name: 'OpenAI',
        provider: 'responses',
        baseUrl: aiVendors.responses[1],
        models: [emptyModel()],
        remoteAllowed: false,
        keySet: false,
        local: false,
      };
}
function updateVendor() {
  const d = draft.value!;
  const preset = aiVendors[d.provider as AiVendor];
  d.name = preset[0];
  d.baseUrl = preset[1];
  key.value = '';
  d.remoteAllowed = false;
  clearKey.value = false;
}
function saveConnection() {
  const d = draft.value!;
  if (!state.value || !d) return;
  void work(async () => {
    if (dirty.value) throw Error('请先保存用途与隐私等设置');
    if (!d.models.length || d.models.some((m) => !m.name.trim()))
      throw Error('至少填写一个模型 ID');
    const result = await api<AiState>('/api/ai/connections', 'PUT', {
      id: d.id || undefined,
      name: d.name,
      baseUrl: d.baseUrl,
      provider: d.provider,
      models: d.models,
      remoteAllowed: d.remoteAllowed,
      apiKey: clearKey.value ? null : key.value || undefined,
      version: state.value!.version,
    });
    key.value = '';
    draft.value = undefined;
    receive(result);
    message.value = '已保存连接，可以测试每个模型。';
  });
}
function cancel() {
  draft.value = undefined;
  key.value = '';
  error.value = '';
}
function remove(id: string) {
  void work(async () => {
    receive(await api('/api/ai/connections/' + id, 'DELETE', { version: state.value!.version }));
    message.value = '连接和所属定时任务已移除。';
  });
}
function test(c: AiConnection) {
  void work(async () => {
    const model = tests.value[c.id] || c.models[0].name;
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
    await api(
      '/api/ai/schedules/' + id + '/run',
      'POST',
      { version: state.value!.version },
      { timeoutMs: 150000 },
    );
    state.value!.usage = (await api<AiState>('/api/ai/settings')).usage;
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
  <div class="settings-stack ai-prefs">
    <AAlert v-if="error" type="error" show-icon :message="error" role="alert" />
    <AAlert v-else-if="message" type="success" show-icon :message="message" role="status" />
    <section v-if="!state || !prefs" class="settings-card">
      <AButton :loading="busy" @click="load">重新加载</AButton>
    </section>
    <section v-else-if="draft" class="settings-card">
      <form @submit.prevent="saveConnection" autocomplete="off">
        <div class="ai-row">
          <h2>{{ draft.id ? '编辑连接' : '添加连接' }}</h2>
          <AButton :disabled="busy" @click="cancel">取消</AButton>
        </div>
        <div class="ai-pair">
          <label
            >服务商<select v-model="draft.provider" @change="updateVendor">
              <option v-for="(v, k) in aiVendors" :key="k" :value="k">{{ v[0] }}</option>
            </select></label
          >
          <label>连接名称<input v-model.trim="draft.name" maxlength="80" required /></label>
        </div>
        <label
          >基础地址<input
            v-model.trim="draft.baseUrl"
            type="url"
            placeholder="https://api.example.com/v1"
            required
            @input="
              key = '';
              draft.remoteAllowed = false;
            "
        /></label>
        <p>使用服务商控制台提供的基础地址。仅本机回环地址的 Ollama 视为本机处理。</p>
        <label
          >API Key<input
            v-model.trim="key"
            type="password"
            autocomplete="new-password"
            :disabled="clearKey"
            :placeholder="
              draft.keySet ? '已加密保存，留空保留原密钥' : '输入密钥，本机 Ollama 可以留空'
            "
        /></label>
        <label v-if="draft.keySet" class="check"
          ><input type="checkbox" v-model="clearKey" @change="key = ''" />清空已有密钥</label
        >
        <label
          class="check"
          v-if="
            draft.provider !== 'ollama' ||
            !/^https?:\/\/(127\.0\.0\.1|localhost|\[::1\])([:/]|$)/.test(draft.baseUrl)
          "
          ><input
            type="checkbox"
            v-model="draft.remoteAllowed"
          />允许向此服务发送我核对过的内容</label
        >
        <div class="ai-row">
          <h3>可用模型</h3>
          <AButton :disabled="draft.models.length >= 40" @click="draft.models.push(emptyModel())"
            >添加模型</AButton
          >
        </div>
        <div v-for="(m, i) in draft.models" :key="i" class="ai-model">
          <label
            >模型 ID<input
              required
              v-model.trim="m.name"
              maxlength="200"
              placeholder="填写服务商的模型 ID"
          /></label>
          <label>显示名称<input v-model.trim="m.label" maxlength="80" placeholder="可选" /></label>
          <label
            >输入单价<input v-model.number="m.inputPrice" type="number" min="0" step="any" required
          /></label>
          <label
            >输出单价<input
              v-model.number="m.outputPrice"
              type="number"
              min="0"
              step="any"
              required
          /></label>
          <AButton danger :disabled="draft.models.length === 1" @click="draft.models.splice(i, 1)"
            >移除</AButton
          >
        </div>
        <p>
          填写每百万 Token 的人民币价格。留为 0 时对应费用按 0
          估算。修改或删除已分配的模型前，请先调整用途和定时任务。
        </p>
        <div class="ai-row">
          <AButton type="primary" html-type="submit" :loading="busy">保存连接</AButton>
        </div>
      </form>
    </section>
    <section v-else class="settings-card">
      <SettingsTabs v-model="active" :tabs="tabs" label="AI 设置分类">
        <template #models>
          <div class="ai-row">
            <h2>模型连接</h2>
            <AButton type="primary" :disabled="dirty || busy" @click="edit()"
              ><template #icon><Icon name="plus" :size="16" /></template>添加连接</AButton
            >
          </div>
          <template v-if="!state.connections.length">
            <p>选择服务商开始配置。可以连接多个账号，首个模型会用于问答。</p>
            <div class="ai-presets">
              <button
                v-for="v in presets"
                :key="v.provider"
                :disabled="busy || dirty"
                type="button"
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
            <AButton type="link" :disabled="busy || dirty" @click="startPreset('compatible')"
              >使用自定义兼容接口</AButton
            >
          </template>
          <div class="ai-row connection" v-for="c in state.connections" :key="c.id">
            <span class="vendor-symbol" :data-provider="c.provider"
              ><Icon
                :name="presets.find((v) => v.provider === c.provider)?.icon || 'plug'"
                :size="20"
            /></span>
            <div class="ai-info">
              <strong>{{ c.name }}</strong>
              <p>
                {{ c.local ? '本机' : c.remoteAllowed ? '已允许核对后发送' : '仅可测试' }} ·
                {{ c.keySet ? '已保存密钥' : '无密钥' }} · {{ c.models.length }} 个模型
              </p>
              <small>{{ c.baseUrl }}</small>
            </div>
            <div class="ai-row">
              <select
                :aria-label="c.name + ' 测试模型'"
                :value="tests[c.id] || c.models[0].name"
                @change="tests[c.id] = ($event.target as HTMLSelectElement).value"
              >
                <option v-for="m in c.models" :key="m.name" :value="m.name">
                  {{ m.label || m.name }}
                </option>
              </select>
              <AButton :disabled="busy" @click="test(c)">测试</AButton
              ><AButton :disabled="dirty || busy" @click="edit(c)">编辑</AButton>
              <APopconfirm
                title="删除此连接和关联定时任务？历史回答会保留。"
                ok-text="确认删除"
                cancel-text="取消"
                @confirm="remove(c.id)"
                ><AButton danger :disabled="dirty || busy">删除</AButton></APopconfirm
              >
            </div>
          </div>
          <p>测试使用合成问题，可能产生费用。密钥仅在服务端加密保存，不写入知识库。</p>
        </template>
        <template #policy>
          <h2>按用途选择默认模型</h2>
          <div class="ai-pair">
            <label v-for="(label, k) in aiRoles" :key="k"
              >{{ label }}
              <select v-model="prefs.roles[k]">
                <option value="">
                  {{ k === 'graph' ? '沿用独立图谱设置' : k === 'chat' ? '每次手选' : '跟随问答' }}
                </option>
                <option v-if="k === 'graph'" value="off">仅基础分析</option>
                <option
                  v-for="m in k === 'graph' ? local : options"
                  :key="m.value"
                  :value="m.value"
                >
                  {{ m.label }}
                </option>
              </select>
            </label>
          </div>
          <p v-if="graphManaged && graphManaged !== 'off'">
            保存后将使用本机模型重新分析知识图谱。
          </p>
          <label
            >仅限本机的私人目录<textarea
              v-model="folders"
              rows="3"
              placeholder="每行一个库内相对目录，例如 50-Journal"
            />
          </label>
          <p>子目录同样受限。设置后独立图谱的远程分析会暂停。手动输入的内容请自行核对。</p>
          <label
            >长期记忆<textarea
              v-model="prefs.memory"
              maxlength="4000"
              rows="4"
              placeholder="常用背景、偏好或应长期记住的规则"
            />
          </label>
          <p>保存在当前实例。每次提问可选择是否带入，发送前还可以移除。</p>
        </template>
        <template #jobs>
          <div class="ai-row">
            <h2>定时生成建议</h2>
            <AButton :disabled="!local.length || prefs.schedules.length >= 16" @click="addSchedule"
              >添加定时任务</AButton
            >
          </div>
          <p>
            使用本机 Ollama，按服务器时区
            {{ state.timeZone }} 运行，结果进入会话历史。到点后启动服务会补跑当天一次。
          </p>
          <p v-if="!local.length">请先添加本机 Ollama 连接。</p>
          <div v-for="(s, i) in prefs.schedules" :key="s.id" class="job">
            <div class="ai-pair">
              <label
                >任务<select v-model="s.job">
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
                ><input v-model="s.includeTasks" type="checkbox" />包含 To Doo</label
              >
              <label class="check"><input v-model="s.enabled" type="checkbox" />启用</label>
              <AButton :disabled="dirty || busy" @click="runSchedule(s.id)">立即运行一次</AButton>
              <AButton danger @click="prefs.schedules.splice(i, 1)">移除</AButton>
            </div>
            <p v-for="run in state.runs.filter((r) => r.id === s.id).slice(0, 1)" :key="run.day">
              {{ run.day }} · {{ run.status }}
            </p>
          </div>
        </template>
        <template #cost>
          <div class="ai-row">
            <h2>{{ state.month }} 用量</h2>
            <strong>预估 ¥{{ total.toFixed(5) }}</strong>
          </div>
          <div class="ai-row connection" v-for="u in state.usage" :key="u.model">
            <div>
              <strong>{{ u.model }}</strong>
              <p>
                {{ u.calls }} 次 · 输入 {{ u.input }} / 输出 {{ u.output }} Token ·
                {{ u.estimated }} 次估算
              </p>
            </div>
            <strong>¥{{ u.cost.toFixed(5) }}</strong>
          </div>
          <label
            >月度预算（元，0 表示不限）<input
              type="number"
              v-model.number="prefs.monthlyBudget"
              min="0"
              step="0.01"
          /></label>
          <p>
            按连接单价预留本轮费用，超过预算时停止调用。服务未返回用量时按文本大小估算，实际费用以服务商为准。独立图谱连接不在此统计中。
          </p>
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
.ai-presets {
  display: grid;
  grid-template-columns: repeat(auto-fit, minmax(min(216px, 100%), 1fr));
  gap: 12px;
  margin: 20px 0 8px;
}
.ai-presets button {
  display: flex;
  align-items: center;
  text-align: left;
  background: var(--panel);
  border: 1px solid var(--border);
  border-radius: 14px;
  color: var(--text);
  padding: 17px 13px;
  gap: 12px;
  cursor: pointer;
  transition:
    box-shadow 0.16s,
    border-color 0.16s;
}
.ai-presets button:hover {
  border-color: var(--blue);
  box-shadow: 0 4px 14px -6px color-mix(in srgb, var(--blue) 20%, transparent);
}
.ai-presets button > svg {
  margin-left: auto;
  color: var(--muted);
}
.ai-presets strong {
  font-size: 15px;
}
.ai-presets button small {
  display: block;
  margin: 3px 0 0;
  font-size: 12px;
}
.vendor-symbol {
  display: grid;
  place-items: center;
  width: 40px;
  height: 40px;
  flex: none;
  border-radius: 12px;
  color: var(--blue);
  background: var(--blue-soft);
}
.vendor-symbol[data-provider='responses'],
.vendor-symbol[data-provider='ollama'] {
  color: light-dark(#15735f, #8de4ba);
  background: color-mix(in srgb, #19af83 11%, var(--panel));
}
.vendor-symbol[data-provider='qwen'] {
  color: light-dark(#704ecd, #c5b0f3);
  background: color-mix(in srgb, #8261e8 13%, var(--panel));
}
.vendor-symbol[data-provider='anthropic'] {
  color: light-dark(#b55b3d, #ffc4a5);
  background: color-mix(in srgb, #e39062 16%, var(--panel));
}
.ai-prefs {
  container-type: inline-size;
}
.ai-prefs :deep(.ant-alert) {
  position: sticky;
  top: 6px;
  z-index: 3;
}
.ai-prefs h2,
.ai-prefs h3 {
  font-size: 16px;
  margin: 0;
  font-weight: 600;
}
.ai-prefs p,
.ai-prefs small {
  font-size: 13px;
  color: var(--muted);
  line-height: 1.65;
  margin: 6px 0;
}
.ai-row {
  display: flex;
  align-items: center;
  justify-content: space-between;
  gap: 8px;
  flex-wrap: wrap;
  margin: 10px 0;
}
.ai-row > .ai-row {
  margin: 0;
  justify-content: flex-start;
  min-width: 0;
}
.ai-info {
  min-width: 0;
  flex: 1 1 220px;
}
.connection,
.job,
.save {
  padding: 14px 0;
  border-top: 1px solid var(--border);
}
.ai-pair,
.ai-model {
  display: grid;
  grid-template-columns: repeat(2, minmax(0, 1fr));
  gap: 12px;
  align-items: end;
}
.ai-model {
  grid-template-columns: 1.6fr 1.1fr 1fr 1fr auto;
  margin-bottom: 10px;
}
.ai-prefs label {
  display: grid;
  min-width: 0;
  gap: 5px;
  margin: 10px 0 0;
  font-size: 13px;
  font-weight: 500;
}
.ai-prefs .check {
  display: flex;
  align-items: center;
  gap: 8px;
}
.ai-prefs :is(input:not([type='checkbox']), textarea, select) {
  border: 1px solid var(--border);
  border-radius: var(--ui-radius, 8px);
  background: var(--panel);
  color: var(--text);
  font: inherit;
  font-weight: 400;
  padding: 7px 10px;
  min-width: 0;
  max-width: 100%;
  width: 100%;
  box-sizing: border-box;
}
.ai-prefs .ai-row > select {
  width: auto;
  max-width: min(210px, 100%);
}
.ai-prefs textarea {
  resize: vertical;
}
.ai-prefs :is(select, input, textarea):focus-visible {
  outline: 2px solid var(--blue);
  outline-offset: 2px;
}
.ai-prefs :deep(.settings-tab-bar) {
  flex-wrap: wrap;
}
@container (max-width:660px) {
  .ai-model {
    grid-template-columns: 1fr 1fr;
  }
  .ai-pair {
    grid-template-columns: 1fr;
  }
  .ai-prefs :deep(.settings-tab-bar button) {
    flex: 1 1 40%;
  }
  .ai-model {
    border-bottom: 1px solid var(--border);
    padding-bottom: 10px;
  }
}
</style>
