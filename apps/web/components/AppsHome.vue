<script setup lang="ts">
import { computed, ref } from 'vue';
import { Modal as AModal } from 'ant-design-vue';
import { mobileFavorite, workspaceApps, type WorkspaceAppId } from '../app-shortcuts';
import ObjectShortcuts from './ObjectShortcuts.vue';
import Icon from './Icon.vue';
const props = defineProps<{ compact: boolean; pinnedApps: readonly WorkspaceAppId[] }>();
const emit = defineEmits<{
  open: [id: WorkspaceAppId];
  workbench: [];
  pin: [id: WorkspaceAppId];
  reorder: [id: WorkspaceAppId, step: -1 | 1];
  favorite: [id?: WorkspaceAppId];
}>();
const app = (id: WorkspaceAppId) => workspaceApps.find((a) => a.id === id)!;
const pinned = computed(() => props.pinnedApps.map(app));
const replacement = ref<WorkspaceAppId>();
function choose(id: WorkspaceAppId) {
  if (mobileFavorite.value === id) emit('favorite');
  else replacement.value = id;
}
</script>
<template>
  <section class="apps-home" aria-labelledby="apps-title">
    <div class="apps-content">
      <header class="apps-heading">
        <h1 id="apps-title">应用</h1>
        <button class="studio-launch" type="button" @click="emit('workbench')">
          <Icon name="matrix" :size="17" />个人工作台<Icon name="forward" :size="14" />
        </button>
      </header>
      <section v-if="!compact && pinned.length" class="apps-pinned" aria-label="侧栏顺序">
        <h2>已固定</h2>
        <div v-for="(item, index) in pinned" :key="item.id" class="pin-row">
          <button type="button" @click="emit('open', item.id)">
            <Icon :name="item.icon" :size="16" />{{ item.name }}
          </button>
          <template v-if="pinned.length > 1">
            <button
              type="button"
              :disabled="!index"
              :aria-label="item.name + '上移'"
              @click="emit('reorder', item.id, -1)"
            >
              <Icon name="back" :size="14" />
            </button>
            <button
              type="button"
              :disabled="index === pinned.length - 1"
              :aria-label="item.name + '下移'"
              @click="emit('reorder', item.id, 1)"
            >
              <Icon name="forward" :size="14" />
            </button>
          </template>
        </div>
      </section>
      <ObjectShortcuts />
      <div class="apps-grid">
        <article
          v-for="item in workspaceApps"
          :key="item.id"
          class="app-card"
          :data-app="item.id"
          :aria-labelledby="'app-name-' + item.id"
        >
          <button
            type="button"
            class="app-open-button"
            :aria-label="'打开' + item.name"
            :aria-describedby="'app-description-' + item.id"
            @click="emit('open', item.id)"
          >
            <span class="app-card-icon"><Icon :name="item.icon" :size="23" /></span>
            <span class="app-card-body">
              <strong role="heading" aria-level="2" :id="'app-name-' + item.id">{{
                item.name
              }}</strong>
              <span :id="'app-description-' + item.id">{{ item.description }}</span>
            </span>
            <Icon name="forward" :size="16" />
          </button>
          <div class="app-card-actions">
            <button
              v-if="compact"
              class="app-pin-button"
              type="button"
              :aria-label="
                item.id === mobileFavorite ? '取消常用' + item.name : '将' + item.name + '设为常用'
              "
              :aria-pressed="mobileFavorite === item.id"
              @click="choose(item.id)"
            >
              <Icon :name="mobileFavorite === item.id ? 'check' : 'star'" :size="16" />
              {{ mobileFavorite === item.id ? '已在底栏' : '设为常用' }}
            </button>
            <button
              v-else
              class="app-pin-button"
              type="button"
              :aria-label="
                pinnedApps.includes(item.id)
                  ? '将' + item.name + '从左侧菜单移除'
                  : '将' + item.name + '加入左侧菜单'
              "
              :aria-pressed="pinnedApps.includes(item.id)"
              @click="emit('pin', item.id)"
            >
              <Icon :name="pinnedApps.includes(item.id) ? 'check' : 'sidebar'" :size="16" />
              {{ pinnedApps.includes(item.id) ? '已固定' : '固定到侧栏' }}
            </button>
          </div>
        </article>
      </div>
    </div>
    <AModal
      v-if="replacement"
      :open="true"
      centered
      title="更换底栏常用应用"
      ok-text="设为常用"
      cancel-text="取消"
      @cancel="replacement = undefined"
      @ok="
        emit('favorite', replacement);
        replacement = undefined;
      "
    >
      底栏的「{{ mobileFavorite ? app(mobileFavorite).name : '收藏' }}」将替换为「{{
        app(replacement).name
      }}」。
      {{
        mobileFavorite ? '原应用仍可从应用页打开。' : '收藏仍可从「更多」打开。'
      }}取消常用后恢复「收藏」。
    </AModal>
  </section>
</template>
<style scoped src="../apps-home.css"></style>
