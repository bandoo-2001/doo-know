<script setup lang="ts">
import PageState from '../components/PageState.vue';
import { ref, onMounted, onBeforeUnmount, computed, watch } from 'vue';
import type { TreeEntry, NoteDocument } from '../../../shared/contracts';
import {
  published,
  siteSchema,
  maxSitePages,
  maxPageCharacters,
  maxSiteBytes,
  type SiteReport,
  type PersonalSite,
  type BatchReport,
  type SiteComment,
  type WebArticle,
} from '../../../shared/personal-sites';
import { api } from '../api';
import { uuid } from './mini';

type DirectoryEntry = { id: string; title: string };
type MailBatch = { scope: string; id: string; article: string; version: number; requestId: string };
const props = defineProps<{ entries: TreeEntry[]; selected?: string }>();
const emit = defineEmits<{ select: [id: string, replace?: boolean] }>();
const directory = ref<DirectoryEntry[]>([]),
  report = ref<SiteReport>(),
  scope = ref(''),
  domains = ref<string[]>([]),
  current = ref<PersonalSite>(),
  mail = ref(false),
  note = ref(''),
  message = ref(''),
  working = ref(false),
  stopping = ref(false),
  dispatching = ref(false),
  reader = ref(''),
  busy = computed(() => working.value || stopping.value),
  baseline = ref(''),
  now = ref(Date.now()),
  batch = ref<MailBatch>();
const replies = ref<Record<string, { text: string; revision: string }>>({});
const dirty = computed(() => !!current.value && JSON.stringify(current.value) !== baseline.value);
const showIntro = computed(() => !current.value && !directory.value.length && !!scope.value);
const intro = {
  icon: 'monitor',
  title: '从笔记创建文档站',
  description: '先设置站点标题和路径，再添加文章副本。核对正文和公开范围后，选择发布或保留为草稿。',
};
const drafts = computed(() => dirty.value || Object.keys(replies.value).length > 0);
const publishedIds = computed(
  () => new Set(report.value ? published(report.value.site, now.value).map((p) => p.id) : []),
);
const siteSize = computed(() =>
  current.value ? new TextEncoder().encode(JSON.stringify(current.value)).length : 0,
);
const domainUnavailable = computed(
  () => !!current.value?.domain && !domains.value.includes(current.value.domain),
);
function requestLeave() {
  return !busy.value && (!drafts.value || confirm('放弃尚未保存的站点修改和评论回复？'));
}
defineExpose({ requestLeave, hasUnsavedChanges: () => busy.value || drafts.value });
async function run(fn: () => Promise<void>) {
  if (busy.value) return;
  working.value = true;
  message.value = '';
  try {
    await fn();
  } catch (e) {
    message.value = e instanceof Error ? e.message : String(e);
  } finally {
    working.value = false;
  }
}
function select(item?: SiteReport) {
  report.value = item;
  current.value = item ? JSON.parse(JSON.stringify(item.site)) : undefined;
  baseline.value = JSON.stringify(item?.site) || '';
  note.value = '';
  replies.value = {};
  reader.value = '';
  now.value = Date.now();
}
let alive = true;
async function load(id?: string, mode: 'select' | 'restore' | 'replace' = 'select') {
  const selected = id && siteSchema.shape.id.safeParse(id).success ? id : 'first';
  const data = await api<{
    scope: string;
    items: SiteReport[];
    domains: string[];
    mail: boolean;
    directory: DirectoryEntry[];
  }>('/api/studio/sites?selected=' + encodeURIComponent(selected));
  if (!alive || (mode === 'restore' && id !== props.selected)) return;
  directory.value = data.directory;
  mail.value = data.mail;
  domains.value = data.domains;
  scope.value = data.scope;
  const item = id ? data.items.find((entry) => entry.site.id === id) : data.items[0];
  select(item);
  if (id && !item) message.value = '文档站已不存在或无权访问，请重新选择。';
  if (item && item.site.id !== props.selected)
    emit('select', item.site.id, !id || mode === 'replace');
}
function restoreSelection() {
  void run(async () => {
    let id: string | undefined;
    do {
      id = props.selected;
      await load(id, 'restore');
    } while (alive && id !== props.selected && props.selected !== report.value?.site.id);
  });
}
watch(
  () => props.selected,
  (id) => {
    if ((id || '') !== (report.value?.site.id || '')) restoreSelection();
  },
);
let timer: ReturnType<typeof setInterval> | undefined;
onMounted(() => {
  restoreSelection();
  timer = setInterval(() => {
    now.value = Date.now();
  }, 15000);
});
onBeforeUnmount(() => {
  alive = false;
  clearInterval(timer);
});
function create() {
  if (!requestLeave()) return;
  select();
  if (props.selected) emit('select', '');
  current.value = {
    id: uuid(),
    title: '我的文档站',
    summary: '',
    slug: 'docs-' + uuid().slice(0, 6),
    enabled: false,
    comments: false,
    subscription: false,
    domain: '',
    theme: '青绿',
    pages: [],
  };
}
async function addPage() {
  const target = current.value;
  if (!target || !note.value) return;
  if (target.pages.length >= maxSitePages) throw Error('站点的文章数量已满，请先移除旧副本');
  const doc = await api<NoteDocument>('/api/notes/' + encodeURIComponent(note.value));
  if (
    !doc.content ||
    doc.content.length > maxPageCharacters ||
    (doc.documentType && doc.documentType !== 'markdown')
  )
    throw Error('请选择一篇非空且不超过 15 万字符的普通笔记');
  if (target !== current.value) return;
  target.pages.push({
    id: uuid(),
    sourceNoteId: doc.id,
    title: doc.title.slice(0, 120),
    summary: '',
    section: '',
    markdown: doc.content,
    start: null,
    end: null,
  });
  note.value = '';
}
function removePage(id: string) {
  if (!current.value || !confirm('保存后将移除这个站点中的文章副本，原笔记保持不变。继续吗？'))
    return;
  current.value.pages = current.value.pages.filter((p) => p.id !== id);
}
function stamp(input: number | null) {
  if (input === null) return '';
  const d = new Date(input),
    local = new Date(input - d.getTimezoneOffset() * 60000);
  return Number.isFinite(local.getTime()) ? local.toISOString().slice(0, 16) : '';
}
function timestamp(event: Event) {
  const v = (event.target as HTMLInputElement).value;
  if (!v) return null;
  const value = new Date(v).valueOf();
  return Number.isFinite(value) ? value : null;
}
function articleStatus(p: WebArticle) {
  if (publishedIds.value.has(p.id)) return dirty.value ? '当前公开，修改尚未保存' : '公开中';
  if (!p.start && p.start !== 0) return '草稿';
  if (dirty.value) return '待保存';
  if (!report.value?.site.enabled) return '站点已关闭';
  return p.start > now.value ? '待发布' : '已结束';
}
async function stopNow() {
  if (stopping.value || (busy.value && !dispatching.value)) return;
  stopping.value = true;
  try {
    await stop();
  } catch (e) {
    message.value = e instanceof Error ? e.message : String(e);
  } finally {
    stopping.value = false;
  }
}
async function stop() {
  const saved = report.value;
  if (
    !saved ||
    !confirm('立即关闭当前站点及其订阅入口？本地未保存修改将丢弃，已保存的副本与记录保留。')
  )
    return;
  await api('/api/studio/sites/stop', 'POST', {
    scope: scope.value,
    id: saved.site.id,
    version: saved.version,
  });
  await load(saved.site.id);
  message.value = '站点已关闭，待发通知会停止领取新收件人。';
}
async function save() {
  const site = current.value;
  if (!site) return;
  const parsed = siteSchema.safeParse(site);
  if (!parsed.success)
    throw Error('请核对站点路径、标题、文章时间和长度。' + parsed.error.issues[0].message);
  if (siteSize.value > maxSiteBytes) throw Error('站点超过 1.8 MB，请删除或精简副本后再保存');
  const prior = report.value?.site;
  const changing = prior && (site.domain !== prior.domain || site.slug !== prior.slug);
  const questions = [
    site.enabled
      ? '确认按所选时间公开这些文章副本？正文中的文本和路径可能对访客可见。'
      : '确认保存并关闭站点及订阅入口？',
    changing ? '站点地址变化后原订阅、评论不继承，原地址将停用。' : '',
    Object.keys(replies.value).length ? '评论回复草稿将丢弃，请先确认已处理。' : '',
  ].filter(Boolean);
  if (!confirm(questions.join('\n'))) return;
  await api('/api/studio/sites', 'PUT', {
    site: parsed.data,
    scope: scope.value,
    version: report.value?.version || 0,
  });
  await load(site.id, 'replace');
  message.value = '站点设置已保存';
}
function editReply(c: SiteComment, event: Event) {
  const value = (event.target as HTMLInputElement).value;
  if (value === c.reply) delete replies.value[c.id];
  else replies.value[c.id] = { text: value, revision: c.revision };
}
async function moreComments() {
  const r = report.value;
  if (!r?.nextComment) return;
  const page = await api<Pick<SiteReport, 'comments' | 'nextComment'>>(
    '/api/studio/sites/' + r.site.id + '/comments?before=' + r.nextComment,
  );
  r.comments.push(...page.comments);
  r.nextComment = page.nextComment;
}
async function moderate(c: SiteComment, action: 'approve' | 'hide' | 'delete') {
  const r = report.value;
  if (!r || dirty.value) return;
  if (action === 'delete' && !confirm('永久删除评论及回复？')) return;
  const draft = replies.value[c.id],
    reply = draft?.text ?? c.reply;
  const result = await api<{ revision?: string }>('/api/studio/sites/moderate', 'POST', {
    site: r.site.id,
    id: c.id,
    reply,
    action,
    expected: draft?.revision ?? c.revision,
    scope: scope.value,
  });
  if (action === 'delete') r.comments = r.comments.filter((item) => item.id !== c.id);
  else {
    c.approved = Number(action === 'approve');
    c.reply = reply;
    if (result.revision) c.revision = result.revision;
  }
  delete replies.value[c.id];
  message.value = '评论已更新';
}
async function notify(article: string) {
  const r = report.value;
  if (!r || drafts.value || !mail.value) return;
  const { id } = r.site;
  if (!confirm('确认向已订阅邮箱发送此版文章的通知？每批最多 50 个，结果不明的记录须先核对。'))
    return;
  const previous = batch.value;
  const request =
    previous &&
    previous.scope === scope.value &&
    previous.id === id &&
    previous.article === article &&
    previous.version === r.version
      ? previous
      : { scope: scope.value, id, article, version: r.version, requestId: uuid() };
  batch.value = request;
  dispatching.value = true;
  let result: BatchReport;
  try {
    result = await api<BatchReport>('/api/studio/sites/notify', 'POST', request, {
      timeoutMs: 120000,
    });
  } catch (e) {
    if (stopping.value || report.value !== r) return;
    throw e;
  } finally {
    dispatching.value = false;
  }
  if (stopping.value || report.value !== r) return;
  batch.value = undefined;
  await load(id);
  message.value =
    '本批已投递 ' +
    result.sent +
    ' 封 · 明确失败 ' +
    result.failed +
    ' 封 · 待核对 ' +
    result.unknown +
    ' 封 · 剩余 ' +
    result.remaining +
    ' 封' +
    (result.stopped ? '。站点状态变更或发送时间已到，请核对后再发送。' : '');
}
async function resolve(reference: string, action: 'accepted' | 'retry') {
  const r = report.value;
  if (!r || drafts.value) return;
  if (
    !confirm(
      action === 'accepted'
        ? '确认邮件服务已接收该邮件？'
        : '仅在已核实邮件未被接收时继续。标记后，下次通知将允许重试。',
    )
  )
    return;
  await api('/api/studio/sites/delivery', 'POST', {
    id: r.site.id,
    scope: scope.value,
    reference,
    action,
  });
  r.uncertain = r.uncertain.filter((item) => item.reference !== reference);
  message.value = action === 'accepted' ? '已标为接收成功' : '下次发送该版通知时允许重试';
}
async function revokeReader() {
  const r = report.value,
    email = reader.value.trim();
  if (!r || !email || drafts.value || !confirm('确认停止此邮箱在当前站点的订阅？')) return;
  await api('/api/studio/sites/revoke-reader', 'POST', {
    scope: scope.value,
    id: r.site.id,
    email,
    version: r.version,
  });
  await load(r.site.id);
  message.value = '已停止该邮箱的订阅';
}
function title(id: string) {
  return id
    ? report.value?.site.pages.find((p) => p.id === id)?.title || '已移除的副本'
    : '站点首页';
}
</script>

<template>
  <div v-if="current || directory.length" class="ui-section-heading">
    <h3 class="section-title">文档站</h3>
    <span class="hint" v-if="current"
      >当前状态 ·
      {{ report?.needsApproval ? '待重新授权' : report?.site.enabled ? '已公开' : '未公开'
      }}{{ dirty ? ' · 有未保存的修改' : '' }}</span
    >
  </div>
  <div role="group" aria-label="文档站管理">
    <component :is="showIntro ? PageState : 'div'" v-bind="showIntro ? intro : { class: 'line' }">
      <button class="accent" @click="create" :disabled="busy || !scope">新建文档站</button>
      <button
        @click="requestLeave() && run(() => load(report?.site.id || selected))"
        :disabled="busy"
      >
        重新载入站点
      </button>
    </component>
    <div v-if="directory.length" class="line site-actions">
      <button
        v-for="entry in directory"
        :key="entry.id"
        :aria-pressed="entry.id === current?.id"
        :disabled="busy"
        @click="requestLeave() && run(() => load(entry.id))"
      >
        {{ entry.title }}
      </button>
    </div>
  </div>
  <p v-if="message" role="status">{{ message }}</p>
  <p v-if="report?.needsApproval" role="alert">
    绑定、授权或域名已变化。旧公开入口已停止，请核对副本和域名后重新授权。
  </p>
  <div class="line" v-if="report?.site.enabled || report?.needsApproval">
    <button class="danger" :disabled="stopping || (busy && !dispatching)" @click="stopNow">
      立即关闭已发布站点
    </button>
    <a
      v-if="report?.site.enabled"
      :href="
        (report.site.domain ? 'https://' + report.site.domain : '') +
        '/blog/sites/' +
        report.site.slug
      "
      target="_blank"
      rel="noopener noreferrer"
      >访问公开站点</a
    >
  </div>
  <fieldset v-if="current" :disabled="busy" class="tile site-editor">
    <div class="site-body">
      <section>
        <h3>站点设置</h3>
        <div class="grid">
          <label>站点标题<input v-model="current.title" maxlength="120" /></label>
          <label
            >路径（2 至 49 位，小写英文开头）<input v-model="current.slug" maxlength="49"
          /></label>
          <label>搜索摘要<input v-model="current.summary" maxlength="300" /></label>
          <label
            >主题<select v-model="current.theme">
              <option>青绿</option>
              <option>靛蓝</option>
              <option>砂岩</option>
            </select></label
          >
        </div>
        <h3>文章副本</h3>
        <p>
          导入后仅发布文本副本，不加载原文图片与附件。开始时间为空的文章保持私有。时间按本设备时区填写。
        </p>
        <p>
          共 {{ current.pages.length }} / {{ maxSitePages }} 篇 ·
          {{ (siteSize / 1000000).toFixed(2) }} / 1.8 MB
        </p>
        <div class="line">
          <select v-model="note" aria-label="选择文章">
            <option value="">选择普通笔记</option>
            <option
              v-for="e in entries.filter(
                (e) =>
                  e.type === 'note' && e.id && (!e.documentType || e.documentType === 'markdown'),
              )"
              :key="e.id"
              :value="e.id"
            >
              {{ e.path }}
            </option>
          </select>
          <button
            :disabled="!note || current.pages.length >= maxSitePages || siteSize >= maxSiteBytes"
            @click="run(addPage)"
          >
            添加文章副本
          </button>
        </div>
        <details v-for="p in current.pages" :key="p.id">
          <summary>{{ p.title }} · {{ articleStatus(p) }}</summary>
          <div class="grid">
            <label>文章标题<input v-model="p.title" maxlength="120" /></label>
            <label>目录分组<input v-model="p.section" maxlength="80" /></label>
            <label>摘要<input v-model="p.summary" maxlength="300" /></label>
            <label
              >开始时间<input
                type="datetime-local"
                :value="stamp(p.start)"
                @input="p.start = timestamp($event)"
            /></label>
            <label
              >撤回时间<input
                type="datetime-local"
                :value="stamp(p.end)"
                @input="p.end = timestamp($event)"
            /></label>
          </div>
          <textarea
            v-model="p.markdown"
            rows="12"
            style="width: 100%; box-sizing: border-box"
            :maxlength="maxPageCharacters"
            aria-label="核对公开正文"
          ></textarea>
          <div class="line">
            <button @click="p.start = Date.now()">保存后立即生效</button
            ><button @click="p.start = null">转为草稿</button>
            <button class="danger" @click="removePage(p.id)">移除副本</button>
            <button
              v-if="current.subscription && mail && publishedIds.has(p.id)"
              :disabled="drafts"
              @click="run(() => notify(p.id))"
            >
              通知订阅者
            </button>
          </div>
        </details>
      </section>
      <aside class="ui-panel site-preview">
        <h3>目录预览</h3>
        <p class="hint">按当前编辑内容预览，包含尚未公开的文章。</p>
        <strong>{{ current.title || '未命名站点' }}</strong>
        <p>{{ current.summary }}</p>
        <p v-if="!current.pages.length">选择普通笔记并添加副本。</p>
        <details v-for="p in current.pages" :key="p.id">
          <summary>{{ p.title || '未命名文章' }}</summary>
          <small>{{ p.section }} · {{ articleStatus(p) }}</small>
          <pre>{{ p.markdown }}</pre>
        </details>
      </aside>
    </div>
    <div class="publish-panel">
      <h3>公开范围与发布</h3>
      <div class="grid">
        <label
          >域名<select v-model="current.domain">
            <option value="">当前站点</option>
            <option v-if="domainUnavailable" :value="current.domain">域名未验证</option>
            <option v-for="d in domains" :key="d">{{ d }}</option>
          </select></label
        >
      </div>
      <div class="line">
        <label><input type="checkbox" v-model="current.enabled" />公开站点</label>
        <label><input type="checkbox" v-model="current.comments" />接受评论，先审后发</label>
        <label
          ><input
            type="checkbox"
            v-model="current.subscription"
            :disabled="!mail && !current.subscription"
          />邮件订阅{{ mail ? '' : '（未配置投递）' }}</label
        >
      </div>
      <p role="status">
        {{
          current.enabled
            ? '保存后按每篇文章的时间公开。没有开始时间的文章仍为草稿。'
            : '保存后站点保持私有，公开入口将关闭。'
        }}
      </p>
      <div class="line"><button class="accent" @click="run(save)">保存站点与发布安排</button></div>
    </div>
  </fieldset>
  <template v-if="report">
    <details v-if="report.uncertain.length">
      <summary>待核对投递 · {{ report.uncertain.length }}</summary>
      <p>邮件服务可能已经接收。请先按邮件标识核对服务记录，避免重复投递。</p>
      <div class="line" v-for="item in report.uncertain" :key="item.reference">
        {{ title(item.article) }} · {{ new Date(item.updated).toLocaleString() }} ·
        <code>{{ item.reference }}</code>
        <button :disabled="drafts || busy" @click="run(() => resolve(item.reference, 'accepted'))">
          已确认接收
        </button>
        <button :disabled="drafts || busy" @click="run(() => resolve(item.reference, 'retry'))">
          已确认未接收
        </button>
      </div>
    </details>
    <details>
      <summary>阅读统计与来源 · {{ report.subscribers }} 位确认订阅者</summary>
      <form class="line" @submit.prevent="run(revokeReader)">
        <label
          >订阅邮箱
          <input type="email" v-model="reader" maxlength="254" autocomplete="off" required
        /></label>
        <button :disabled="busy || drafts || !reader.trim()">停止该邮箱订阅</button>
      </form>
      <p>累计访问量</p>
      <p v-for="item in report.totals" :key="item.article">
        {{ title(item.article) }} · {{ item.count }}
      </p>
      <p>最近 500 组记录，按 UTC 日期统计。</p>
      <p v-for="(v, i) in report.views" :key="i">
        {{ v.day }} · {{ title(v.article) }} · {{ v.source }} · {{ v.count }} 次
      </p>
    </details>
    <details>
      <summary>评论审核 · {{ report.comments.length }}{{ report.nextComment ? '＋' : '' }}</summary>
      <section class="tile" v-for="c in report.comments" :key="c.id">
        <h3>{{ title(c.article) }} · {{ c.approved ? '公开' : '隐藏' }}</h3>
        <p>{{ c.name }} · {{ c.body }}</p>
        <div class="line">
          <input
            :value="replies[c.id]?.text ?? c.reply"
            :disabled="busy"
            maxlength="1000"
            placeholder="站长回复"
            @input="editReply(c, $event)"
          />
          <button :disabled="dirty || busy" @click="run(() => moderate(c, 'approve'))">
            批准并回复
          </button>
          <button :disabled="dirty || busy" @click="run(() => moderate(c, 'hide'))">隐藏</button>
          <button :disabled="dirty || busy" @click="run(() => moderate(c, 'delete'))">
            删除评论
          </button>
        </div>
      </section>
      <button v-if="report.nextComment" :disabled="busy" @click="run(moreComments)">
        加载更早评论
      </button>
    </details>
  </template>
</template>

<style scoped>
.site-actions button {
  overflow-wrap: anywhere;
  white-space: normal;
}
.site-editor {
  min-inline-size: 0;
}
.site-body {
  display: grid;
  grid-template-columns: minmax(0, 2fr) minmax(270px, 1fr);
  gap: var(--ui-pad);
  align-items: start;
}
.site-body .grid {
  grid-template-columns: repeat(2, minmax(0, 1fr));
}
.site-body select {
  flex: 1;
}
.site-body .line select {
  max-width: 400px;
}
.site-editor .site-preview {
  background: var(--surface);
  max-height: 520px;
  overflow: auto;
}
.site-editor .site-preview > strong {
  display: block;
  font-size: var(--ui-section);
  margin-top: 16px;
}
.site-preview pre {
  white-space: pre-wrap;
  font: inherit;
  line-height: 1.8;
  overflow-wrap: anywhere;
}
@media (max-width: 900px) {
  .site-body {
    grid-template-columns: minmax(0, 1fr);
  }
}
@media (max-width: 650px) {
  .site-body .grid {
    grid-template-columns: minmax(0, 1fr);
  }
}
</style>
