<script setup lang="ts">
import { onBeforeUnmount, ref, watch } from 'vue';

import ProgressSync from './ProgressSync.vue';
import Icon from '../Icon.vue';
const props = defineProps<{ text: string; turnId?: string }>();
const hasSpeech =
  typeof window !== 'undefined' &&
  'speechSynthesis' in window &&
  'SpeechSynthesisUtterance' in window;
const active = ref(false),
  paused = ref(false),
  speed = ref(1),
  position = ref(0),
  status = ref('');
let sections: string[] = [],
  speech: SpeechSynthesisUtterance | undefined;
// The tab remembers an ordinal only. Temporary conversations have no key.
function bookmark(position?: number) {
  if (!props.turnId || !hasSpeech) return 0;
  try {
    const key = 'dooknow.ai.speech.' + props.turnId;
    if (position === undefined) return Number(sessionStorage.getItem(key) || 0);
    if (position > 0) sessionStorage.setItem(key, String(position));
    else sessionStorage.removeItem(key);
  } catch {
    /* Private browsing can disable tab storage. */
  }
  return 0;
}
function seek(value: number) {
  const resume = active.value;
  stop();
  position.value = Math.min(sections.length - 1, Math.max(value, 0));
  bookmark(position.value);
  if (resume) play();
  else paused.value = true;
}
function stop() {
  if (speech) {
    speech.onend = null;
    speech.onerror = null;
    speech = undefined;
    window.speechSynthesis.cancel();
  }
  active.value = paused.value = false;
}
function play() {
  if (!hasSpeech) return;
  const engine = window.speechSynthesis;
  const voice = engine.getVoices().find((v) => v.localService && /^zh(-|_|$)/i.test(v.lang));
  if (!voice) {
    status.value = '此浏览器没有可用的本机中文语音';
    return;
  }
  if (!sections.length) {
    sections = props.text
      .replace(/```[\s\S]*?```/g, '（代码略）')
      .replace(/\[(\d+)\]/g, '')
      .replace(/[#*_`]/g, '')
      .replace(/\|/g, '，')
      .split(/\n+|(?<=[。！？])/gu)
      .flatMap((text) => text.trim().match(/.{1,180}/gu) ?? []);
    const restored = position.value || bookmark();
    position.value =
      Number.isInteger(restored) && restored >= 0 && restored < sections.length ? restored : 0;
  }
  if (!sections.length) return;
  bookmark(position.value);
  if (position.value >= sections.length) position.value = 0;
  const current = new SpeechSynthesisUtterance(sections[position.value]);
  current.lang = voice.lang;
  current.voice = voice;
  current.rate = speed.value;
  current.onerror = () => {
    if (speech !== current) return;
    speech = undefined;
    stop();
    status.value = '本机语音不可用，已停止朗读';
  };
  current.onend = () => {
    if (speech !== current) return;
    speech = undefined;
    position.value++;
    if (position.value < sections.length) play();
    else {
      position.value = 0;
      bookmark(0);
      stop();
      status.value = '已读完';
    }
  };
  status.value = '';
  active.value = true;
  paused.value = false;
  speech = current;
  engine.speak(current);
}
function toggle() {
  if (active.value) {
    stop();
    paused.value = true;
  } else if (window.speechSynthesis.speaking) status.value = '请先停止正在进行的朗读。';
  else play();
}
watch(speed, () => {
  if (active.value) {
    stop();
    play();
  }
});
watch([() => props.text, () => props.turnId], () => {
  stop();
  sections = [];
  position.value = 0;
  status.value = '';
});
if (bookmark() > 0) paused.value = true;
onBeforeUnmount(stop);
</script>
<template>
  <template v-if="hasSpeech">
    <button
      type="button"
      title="本机朗读"
      :aria-label="active ? '暂停朗读' : paused || position ? '继续朗读' : '本机朗读'"
      @click="toggle"
    >
      <Icon name="earphone" :size="17" /><span v-if="active || paused">{{
        active ? '暂停' : '继续'
      }}</span>
    </button>
    <div v-if="(active || paused) && sections.length" class="speech-seek">
      <button
        type="button"
        :disabled="!position"
        @click="seek(position - 1)"
        aria-label="朗读上一段"
      >
        ‹
      </button>
      <input
        type="range"
        min="0"
        :max="sections.length - 1"
        :value="position"
        @change="seek(Number(($event.target as HTMLInputElement).value))"
        aria-label="朗读段落"
      />
      <span>{{ position + 1 }} / {{ sections.length }}</span>
      <button
        type="button"
        :disabled="position + 1 === sections.length"
        @click="seek(position + 1)"
        aria-label="朗读下一段"
      >
        ›
      </button>
    </div>
    <select v-if="active || paused" class="speech-rate" aria-label="朗读速度" v-model="speed">
      <option v-for="s in [0.75, 1, 1.25, 1.5, 2]" :key="s" :value="s">{{ s }}×</option>
    </select>
    <button
      type="button"
      v-if="active || paused"
      @click="
        stop();
        position = 0;
        bookmark(0);
      "
    >
      停止朗读
    </button>
    <ProgressSync
      v-if="turnId && (active || paused)"
      :key="turnId"
      :identity="'voice-' + turnId"
      :position="position"
      voice
      @restore="
        (mark) => {
          stop();
          position = mark.offset;
          bookmark(position);
          paused = true;
        }
      "
    />
    <small v-if="status" role="status">{{ status }}</small>
  </template>
</template>
<style scoped>
.speech-seek {
  display: flex;
  align-items: center;
  gap: 6px;
  min-width: 0;
  font-variant-numeric: tabular-nums;
  font-size: 12px;
}
.speech-seek input[type='range'] {
  width: 78px;
  min-width: 45px;
  accent-color: var(--blue);
}
.knowledge-ai select.speech-rate {
  width: auto;
  padding: 3px 6px;
  font-size: 12px;
}
</style>
