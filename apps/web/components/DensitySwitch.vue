<script setup lang="ts">
import { densityPersisted, interfaceDensity, setInterfaceDensity } from '../preferences';
</script>

<template>
  <div>
    <div class="density-switch" role="group" aria-label="界面密度">
      <span>界面密度</span>
      <button
        v-for="option in ['comfortable', 'compact'] as const"
        :key="option"
        type="button"
        :aria-pressed="interfaceDensity === option"
        @click="setInterfaceDensity(option)"
      >
        {{ option === 'compact' ? '紧凑' : '舒适' }}
      </button>
    </div>
    <small v-if="!densityPersisted" role="status">密度仅在本次会话中生效</small>
  </div>
</template>

<style scoped>
.density-switch {
  color: var(--text);
  display: flex;
  align-items: center;
  font-size: 13px;
  gap: 3px;
  padding: 6px;
}
.density-switch > span {
  margin-inline-end: auto;
  padding-inline: 4px 10px;
}
.density-switch button {
  display: inline-flex;
  justify-content: center;
  align-items: center;
  border: 0;
  height: 32px;
  width: auto;
  padding-inline: 10px;
  border-radius: 6px;
  font: inherit;
  background: var(--surface);
  color: var(--muted);
  cursor: pointer;
}
.density-switch button:hover,
.density-switch button[aria-pressed='true'] {
  color: var(--blue);
  background: var(--blue-soft);
  font-weight: 600;
}
@media (pointer: coarse) {
  .density-switch button {
    height: 40px;
  }
}
</style>
