<script setup lang="ts">
import { computed } from 'vue';

const props = defineProps<{ text: string; pattern?: RegExp }>();
const parts = computed(() => {
  if (!props.pattern) return [{ text: props.text, match: false }];
  const result: { text: string; match: boolean }[] = [];
  let offset = 0;
  for (const match of props.text.matchAll(props.pattern)) {
    if (match.index > offset)
      result.push({ text: props.text.slice(offset, match.index), match: false });
    result.push({ text: match[0], match: true });
    offset = match.index + match[0].length;
  }
  if (offset < props.text.length) result.push({ text: props.text.slice(offset), match: false });
  return result;
});
</script>

<template>
  <template v-for="(part, index) in parts" :key="index"
    ><mark v-if="part.match">{{ part.text }}</mark
    ><template v-else>{{ part.text }}</template></template
  >
</template>
