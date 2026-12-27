<script setup lang="ts">
import { computed, nextTick, onBeforeUnmount, onMounted, ref, watch } from 'vue';

const props = defineProps<{ text: string; field: string; search?: string }>();
const excerpt = ref<HTMLElement>();
const trigger = ref<HTMLButtonElement>();
const modal = ref<HTMLDialogElement>();
const body = ref<HTMLElement>();
const clipped = ref(false);
const opened = ref(false);
const hit = computed(() => {
  if (!props.text || !props.search?.trim()) return;
  const text = props.text.toLocaleLowerCase();
  let first: { start: number; end: number } | undefined;
  for (const word of props.search.trim().toLocaleLowerCase().split(/\s+/)) {
    const index = text.indexOf(word);
    if (index >= 0 && (!first || index < first.start))
      first = { start: index, end: index + word.length };
  }
  return first;
});
// Keep the first match in the first few lines, even in a very narrow column.
const start = computed(() => {
  if (!hit.value) return 0;
  const before = props.text.slice(0, hit.value.start);
  if (before.length < 17 && !before.includes('\n')) return 0;
  let index = Math.max(before.length - 12, before.lastIndexOf('\n') + 1);
  if (/[\uDC00-\uDFFF]/.test(before[index])) index++;
  return index;
});
const end = computed(() => {
  const at = start.value + 380;
  return /[\uD800-\uDBFF]/.test(props.text[at - 1]) ? at - 1 : at;
});
const shortened = computed(() => start.value > 0 || props.text.length > end.value);
let observer: ResizeObserver | undefined;
function measure() {
  const el = excerpt.value;
  if (!el) return;
  clipped.value = el.scrollHeight > el.clientHeight + 1;
}
function monitor() {
  observer?.disconnect();
  clipped.value = false;
  if (!excerpt.value || shortened.value || (props.text.length < 16 && !props.text.includes('\n')))
    return;
  if (typeof ResizeObserver !== 'undefined') {
    observer ??= new ResizeObserver(measure);
    observer.observe(excerpt.value);
  }
  measure();
}
onMounted(monitor);
watch(() => [props.text, props.search], monitor, { flush: 'post' });
onBeforeUnmount(() => observer?.disconnect());
async function show() {
  opened.value = true;
  await nextTick();
  modal.value?.showModal();
  const content = body.value;
  const mark = content?.querySelector('mark');
  if (content && mark)
    content.scrollTop = Math.max(
      0,
      mark.getBoundingClientRect().top -
        content.getBoundingClientRect().top -
        content.clientHeight / 3,
    );
}
function close() {
  modal.value?.close();
  opened.value = false;
  trigger.value?.focus({ preventScroll: true });
}
</script>

<template>
  <span class="mini-text">
    <span ref="excerpt" class="mini-excerpt"
      ><template v-if="start">…</template
      ><template v-if="hit"
        >{{ text.slice(start, hit.start)
        }}<mark>{{ text.slice(hit.start, Math.min(hit.end, end)) }}</mark
        >{{ text.slice(hit.end, end) }}</template
      ><template v-else>{{ text.slice(0, end) }}</template
      ><template v-if="text.length > end">…</template></span
    >
    <button
      v-if="shortened || clipped"
      type="button"
      ref="trigger"
      class="mini-expand"
      :aria-label="'查看全文 · ' + field"
      @click.stop="show"
    >
      查看全文
    </button>
  </span>
  <Teleport v-if="opened" to="body">
    <dialog
      ref="modal"
      :aria-label="field + ' · 全文'"
      class="mini-full-text"
      @keydown.stop
      @cancel.prevent="close"
    >
      <header>
        <strong>{{ field }}</strong
        ><button type="button" autofocus @click="close">收起全文</button>
      </header>
      <div ref="body" tabindex="0" class="mini-prose">
        <template v-if="hit"
          >{{ text.slice(0, hit.start) }}<mark>{{ text.slice(hit.start, hit.end) }}</mark
          >{{ text.slice(hit.end) }}</template
        ><template v-else>{{ text }}</template>
      </div>
    </dialog>
  </Teleport>
</template>

<style scoped>
.mini-text {
  display: block;
  min-width: 0;
}
.mini-excerpt {
  display: -webkit-box;
  -webkit-box-orient: vertical;
  -webkit-line-clamp: 4;
  line-height: 1.5;
  max-height: 6em;
  overflow: hidden;
  white-space: pre-wrap;
  overflow-wrap: anywhere;
}
.mini-text .mini-expand {
  font-size: 13px;
  border: none;
  padding: 2px 4px;
  background: transparent;
  color: var(--blue);
}
.mini-full-text {
  width: min(720px, 94vw);
  max-height: 88dvh;
  padding: 0;
  border: 1px solid var(--border);
  border-radius: var(--ui-panel-radius);
  color: var(--text);
  background: var(--panel);
  overflow: hidden;
  overflow-wrap: anywhere;
}
.mini-full-text[open] {
  display: flex;
  flex-direction: column;
}
.mini-full-text::backdrop {
  background: rgb(10 20 36 / 36%);
}
.mini-full-text header {
  display: flex;
  flex: none;
  align-items: center;
  justify-content: space-between;
  gap: 8px;
  padding: 8px var(--ui-pad);
  border-bottom: 1px solid var(--border);
}
.mini-full-text header strong {
  max-height: 16dvh;
  overflow: auto;
}
.mini-full-text button {
  flex: none;
  min-height: var(--ui-control);
  min-width: 80px;
  border: 1px solid var(--border);
  border-radius: var(--ui-radius);
  background: var(--surface);
  color: var(--blue);
  cursor: pointer;
}
.mini-prose {
  white-space: pre-wrap;
  line-height: 1.8;
  padding: var(--ui-pad);
  overflow: auto;
  overscroll-behavior: contain;
}
.mini-full-text mark,
.mini-excerpt mark {
  color: var(--text);
  background: color-mix(in srgb, var(--ui-warning-text) 24%, var(--panel));
  text-decoration: underline;
}
</style>
