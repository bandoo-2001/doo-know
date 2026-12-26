<script setup lang="ts">
import { computed, ref } from 'vue';
import { mergeParts } from '../note-merge';
const props = defineProps<{ local: string; remote: string; title: string }>();
const emit = defineEmits<{ apply: [string] }>();
const parts = computed(() => mergeParts(props.local, props.remote));
const choices = ref<Record<number, 'local' | 'remote'>>({});
const ready = computed(() => parts.value.every((p, i) => !p.changed || choices.value[i]));
const merged = computed(() => parts.value.map((p, i) => p[choices.value[i] || 'local']).join(''));
function copy() {
  const url = URL.createObjectURL(new Blob([props.local], { type: 'text/markdown' }));
  const a = document.createElement('a');
  a.href = url;
  a.download = props.title + '-冲突副本.md';
  a.click();
  setTimeout(() => URL.revokeObjectURL(url), 1000);
}
</script>
<template>
  <section class="merge-note">
    <button type="button" @click="copy">下载本地冲突副本</button>
    <p>逐段选择保留的内容，合并后仍需确认保存。空段表示删除。</p>
    <div class="changes">
      <template v-for="(part, i) in parts" :key="i">
        <div v-if="part.changed" class="pair">
          <label v-for="side in ['local', 'remote'] as const" :key="side"
            ><input type="radio" :name="'part' + i" :value="side" v-model="choices[i]" />{{
              side === 'local' ? '本地' : '最新'
            }}
            <pre>{{ part[side] || '（空段）' }}</pre>
          </label>
        </div>
        <pre v-else>{{ part.local }}</pre>
      </template>
    </div>
    <button type="button" :disabled="!ready" @click="emit('apply', merged)">
      采用合并内容并保存
    </button>
  </section>
</template>
<style scoped>
.changes {
  max-height: 35dvh;
  overflow: auto;
}
.pair {
  display: grid;
  grid-template-columns: repeat(auto-fit, minmax(min(100%, 180px), 1fr));
  gap: 8px;
}
.pair label {
  background: #8881;
  padding: 6px;
  cursor: pointer;
}
.pair label:has(:checked) {
  outline: 1px solid #368976;
  outline-offset: -1px;
}
pre {
  white-space: pre-wrap;
  overflow-wrap: anywhere;
  margin: 4px 0;
}
button {
  padding: 6px 10px;
  cursor: pointer;
}
button:disabled {
  opacity: 0.5;
}
</style>
