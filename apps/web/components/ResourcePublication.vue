<script setup lang="ts">
import { computed, onMounted, ref, watch } from 'vue';
import {
  Modal as AModal,
  Button as AButton,
  Input as AInput,
  Checkbox as ACheckbox,
} from 'ant-design-vue';
import type {
  PublicationList,
  ResourcePreview,
  ResourcePublication,
} from '../../../shared/folder-views';
import { api } from '../api';
import { copyText } from '../copy-text';

const props = defineProps<{ folder: string; inline?:boolean }>();
const emit = defineEmits<{ close: [] }>();
const folder = ref(props.folder);
const fileFilter = ref(''),
  fileLimit = ref(60),
  days = ref<number | null>(null);
const kinds = {
  home: '网站首页',
  listing: '文件列表',
  files: '仅文件直链',
  expired: '已到期',
  unavailable: '目录失效',
};
const accessible = (site: ResourcePublication) =>
  site.entry !== 'expired' && site.entry !== 'unavailable';
const hasLanding = (site: ResourcePublication) => site.entry === 'home' || site.entry === 'listing';
const result = ref<PublicationList>(),
  preview = ref<ResourcePreview>(),
  busy = ref(false),
  message = ref(''),
  problem = ref('');
const slug = ref(''),
  listing = ref(false),
  confirmed = ref(false);
const current = computed(() => result.value?.items.find((s) => s.folder === folder.value));
const matches = computed(() => {
  const needle = fileFilter.value.trim().normalize('NFKC').toLowerCase();
  return (
    preview.value?.files.filter((file) =>
      file.path.normalize('NFKC').toLowerCase().includes(needle),
    ) ?? []
  );
});
watch(fileFilter, () => {
  fileLimit.value = 60;
});
watch([slug, listing, days], () => {
  confirmed.value = false;
});
function size(bytes: number) {
  if (bytes < 1024) return bytes + ' B';
  return bytes < 1048576
    ? (bytes / 1024).toFixed(1) + ' KiB'
    : (bytes / 1048576).toFixed(1) + ' MiB';
}
const overlaps = computed(() =>
  !folder.value
    ? []
    : (result.value?.items
        .filter(
          (site) =>
            accessible(site) &&
            (folder.value.startsWith(site.folder + '/') ||
              site.folder.startsWith(folder.value + '/')),
        )
        .map((site) => site.folder) ?? []),
);
const base = computed(() => (result.value ? new URL(result.value.base, location.origin).href : ''));
const hasIndex = computed(() => preview.value?.files.some((f) => f.path === 'index.html'));
const total = computed(() => preview.value?.files.reduce((sum, x) => sum + x.bytes, 0) || 0);
const url = (path: string, file = '') =>
  base.value + path + '/' + file.split('/').map(encodeURIComponent).join('/');
const valid = computed(() => /^[a-z0-9][a-z0-9-]{0,47}$/.test(slug.value));
async function run(action: () => Promise<void>) {
  if (busy.value) return;
  busy.value = true;
  problem.value = '';
  message.value = '';
  try {
    await action();
  } catch (e) {
    problem.value = String(e);
  } finally {
    busy.value = false;
  }
}
async function load() {
  confirmed.value = false;
  fileFilter.value = '';
  fileLimit.value = 60;
  preview.value = undefined;
  result.value = await api<PublicationList>('/api/resource-sites');
  if (!folder.value || (current.value && !accessible(current.value))) return;
  slug.value = current.value?.slug || slug.value;
  listing.value = current.value?.listing ?? false;
  preview.value = await api<ResourcePreview>('/api/resource-sites/preview', 'POST', {
    folder: folder.value,
  });
}
onMounted(() => run(load));
function inspect(site: ResourcePublication) {
  folder.value = site.folder;
  slug.value = site.slug;
  run(load);
}
function publish() {
  if (!confirmed.value || !valid.value || !preview.value?.files.length) return;
  run(async () => {
    await api('/api/resource-sites', 'POST', {
      folder: folder.value,
      slug: slug.value,
      revision: preview.value!.revision,
      listing: listing.value,
      days: days.value,
    });
    await load();
    message.value = '已发布，文件链接可供访问。';
  });
}
function stop(site: ResourcePublication) {
  run(async () => {
    await api('/api/resource-sites/' + site.id, 'DELETE');
    if (site.folder === folder.value) {
      folder.value = props.folder;
      slug.value = '';
      days.value = null;
    }
    await load();
    message.value = '已停止发布，原文件保留。';
  });
}
function copy(link: string) {
  run(async () => {
    await copyText(link);
    message.value = '链接已复制';
  });
}
defineExpose({hasUnsavedChanges:()=>busy.value, requestLeave:()=>!busy.value});
</script>
<template>
  <component :is="inline ? 'section' : AModal"
    v-bind="inline ? {class:'settings-card'} : {
      centered:true, open:true, width:650, footer:null, closable:!busy,
      class:'resource-publish-modal', title:folder?'发布目录资源':'已发布目录',
      onCancel:()=>!busy && emit('close')
    }"
  >
    <div class="resource-panel">
      <div class="line">
        <strong>{{ folder || '发布管理' }}</strong>
        <AButton :disabled="busy" size="small" @click="run(load)">刷新清单</AButton>
      </div>
      <p v-if="result" class="hint">
        {{
          result.isolated
            ? '使用独立资源域名，可运行静态网页脚本。'
            : '当前使用只读预览，HTML 禁止执行脚本。运行脚本需配置独立资源域名。'
        }}
      </p>
      <p v-if="overlaps.length" class="warning">
        有重叠的发布目录（{{ overlaps.join('、') }}）。停止一处发布不会关闭其他地址。
      </p>
      <p v-if="current && !accessible(current)" class="warning">
        此地址{{ kinds[current.entry] }}，资源无法访问。请先停止旧发布，再核对目录并重新发布。
      </p>
      <div v-if="folder && preview">
        <div class="line">
          <b
            >{{ current ? '已公开' : '拟公开' }} {{ preview.files.length }} 个文件 ·
            {{ size(total) }}</b
          >
          <span v-if="current" class="kind">{{ kinds[current.entry] }}</span>
        </div>
        <p class="hint">
          已排除 {{ preview.excluded }} 项，包括隐藏项、笔记原文、链接或不支持的类型。目录中的
          index.html 会作为首页。
        </p>
        <AInput
          v-if="preview.files.length > 1"
          v-model:value="fileFilter"
          allow-clear
          aria-label="查找资源文件"
          placeholder="按文件名或子目录查找"
        />
        <p v-if="fileFilter" class="hint">匹配 {{ matches.length }} 个文件，筛选不改变公开范围。</p>
        <ul v-if="matches.length" class="files">
          <li v-for="file in matches.slice(0, fileLimit)" :key="file.path">
            <a
              v-if="current"
              :href="url(current.slug, file.path)"
              target="_blank"
              rel="noopener noreferrer"
              >{{ file.path }}</a
            >
            <span v-else>{{ file.path }}</span>
            <AButton
              v-if="current"
              size="small"
              type="link"
              @click="copy(url(current.slug, file.path))"
              >复制直链</AButton
            >
            <small v-else>{{ size(file.bytes) }}</small>
          </li>
          <li v-if="matches.length > fileLimit">
            <AButton size="small" @click="fileLimit += 60"
              >查看更多文件（剩余 {{ matches.length - fileLimit }}）</AButton
            >
          </li>
        </ul>
        <template v-if="!current && preview.files.length">
          <label
            >访问路径
            <AInput
              v-model:value="slug"
              :disabled="busy"
              aria-label="访问路径"
              placeholder="小写英文、数字和连字符，如 my-site"
              :maxlength="48"
            />
          </label>
          <div class="hint">{{ base }}{{ slug || '…' }}/</div>
          <p v-if="slug && !valid" role="alert">
            请以小写字母或数字开头，只使用小写字母、数字和连字符。
          </p>
          <label class="line"
            >有效期
            <select v-model="days" aria-label="发布有效期" :disabled="busy">
              <option :value="null">长期有效</option>
              <option v-for="d in [1, 7, 30]" :key="d" :value="d">{{ d }} 天</option>
            </select>
          </label>
          <ACheckbox v-model:checked="listing" :disabled="busy">没有首页时，公开文件列表</ACheckbox>
          <p v-if="!hasIndex && !listing" class="hint">没有首页，访客只能使用文件直链。</p>
          <p class="warning">
            任何知道地址的人均可访问。这里实时读取目录，后续新增、替换或 Git
            拉取的同类文件也会自动公开。请确认目录中没有隐私或密钥。
          </p>
          <ACheckbox v-model:checked="confirmed" :disabled="busy"
            >我已核对清单，同意公开此目录的资源</ACheckbox
          >
          <div class="line">
            <AButton type="primary" :disabled="!valid || !confirmed || busy" @click="publish"
              >确认发布</AButton
            >
          </div>
        </template>
        <p v-if="!preview.files.length">当前目录没有可发布的资源。</p>
      </div>
      <p v-if="busy" role="status">正在处理…</p>
      <p v-if="problem" role="alert">{{ problem }}</p>
      <p v-if="message" role="status">{{ message }}</p>
      <template v-if="result">
        <b v-if="folder">全部已发布目录</b>
        <p v-if="!result.items.length" class="hint">暂无已发布目录</p>
        <div v-for="site in result.items" :key="site.id" class="publication">
          <div class="line">
            <strong>{{ site.folder }}</strong
            ><span class="kind">{{ kinds[site.entry] }}</span>
          </div>
          <small>{{
            site.expiresAt ? new Date(site.expiresAt).toLocaleString('zh-CN') + ' 到期' : '长期有效'
          }}</small>
          <a
            v-if="hasLanding(site)"
            :href="url(site.slug)"
            target="_blank"
            rel="noopener noreferrer"
            >{{ url(site.slug) }}</a
          >
          <p v-else class="hint">
            路径 /{{ site.slug }}/ ·
            {{ site.entry === 'files' ? '请在文件清单中复制直链' : '当前链接不可用' }}
          </p>
          <div class="line">
            <AButton
              v-if="accessible(site) && site.folder !== folder"
              size="small"
              :disabled="busy"
              @click="inspect(site)"
              >查看文件</AButton
            >
            <AButton
              v-if="hasLanding(site)"
              size="small"
              :disabled="busy"
              @click="copy(url(site.slug))"
              >复制目录地址</AButton
            >
            <AButton danger size="small" :disabled="busy" @click="stop(site)">停止发布</AButton>
          </div>
        </div>
      </template>
    </div>
  </component>
</template>
<style scoped>
.settings-card .resource-panel { max-height:none; }
.resource-panel {
  max-height: 70dvh;
  overflow: auto;
  overflow-wrap: anywhere;
  padding: 0 3px;
}
.resource-panel p,
.line,
.files,
label {
  margin: 10px 0;
}
.line,
.files li {
  display: flex;
  align-items: center;
  justify-content: space-between;
  gap: 10px;
}
.line {
  flex-wrap: wrap;
}
.kind {
  font-size: 12px;
  padding: 3px 8px;
  background: var(--surface);
  border-radius: 6px;
}
.resource-panel select {
  font: inherit;
  color: inherit;
  border: 1px solid var(--border);
  background: var(--panel);
  border-radius: 6px;
  padding: 4px 10px;
}
.files {
  list-style: none;
  max-height: 180px;
  overflow: auto;
  padding: 4px 12px;
  background: var(--surface);
  border-radius: 8px;
}
.files li {
  padding: 5px 0;
}
.files small,
.files button {
  flex-shrink: 0;
}
.hint,
small {
  font-size: 13px;
  color: var(--muted);
}
.warning {
  background: var(--surface);
  border-left: 3px solid var(--blue);
  padding: 10px;
}
.publication {
  border-top: 1px solid var(--border);
  margin-top: 10px;
  padding-top: 10px;
}
.publication a {
  display: block;
}
[role='alert'] {
  color: var(--ui-danger-text);
}
</style>
