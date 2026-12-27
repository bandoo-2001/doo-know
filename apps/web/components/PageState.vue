<script setup lang="ts">
import Icon from './Icon.vue';
defineProps<{ icon: string; title: string; description?: string; inline?: boolean }>();
</script>

<template>
  <div class="page-state" :class="{ inline }">
    <div class="state-content">
      <span class="state-icon" aria-hidden="true"><Icon :name="icon" :size="22" /></span>
      <div class="state-text">
        <h3>{{ title }}</h3>
        <p v-if="description">{{ description }}</p>
      </div>
      <div v-if="$slots.default" class="state-actions"><slot /></div>
    </div>
  </div>
</template>

<style scoped>
.page-state {
  container-type: inline-size;
  min-width: 0;
  color: var(--text);
  overflow-wrap: anywhere;
}
.page-state:not(.inline) {
  background: var(--panel);
  border: 1px solid var(--border);
  border-radius: var(--ui-panel-radius);
  padding: clamp(16px, 2.6vw, 32px);
  margin-block: var(--ui-gap);
}
.page-state.inline {
  padding-block: var(--ui-pad);
}
.state-content {
  display: grid;
  grid-template-columns: auto minmax(0, 1fr) auto;
  align-items: center;
  gap: var(--ui-pad);
}
.state-icon {
  display: grid;
  place-items: center;
  width: 46px;
  height: 46px;
  border-radius: 13px;
  color: var(--blue);
  background: var(--blue-soft);
}
.page-state h3 {
  font-size: var(--ui-section);
  margin: 0;
  line-height: 1.5;
  font-weight: 650;
}
.page-state p {
  font-size: 14px;
  margin: 4px 0 0;
  line-height: 1.65;
  color: var(--muted);
  max-width: 48em;
}
.state-actions {
  min-width: 0;
  display: flex;
  flex-wrap: wrap;
  align-items: center;
  gap: 8px;
}
@container (max-width: 700px) {
  .state-content {
    grid-template-columns: auto minmax(0, 1fr);
    align-items: start;
    gap: 12px;
  }
  .state-icon {
    width: 38px;
    height: 38px;
    border-radius: 10px;
  }
  .state-actions {
    grid-column: 1 / -1;
  }
  .state-actions > :slotted(*) {
    flex: 1 1 auto;
    min-height: var(--ui-control);
    justify-content: center;
    text-align: center;
  }
}
</style>
