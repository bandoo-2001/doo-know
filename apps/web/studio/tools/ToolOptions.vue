<script setup lang="ts">
import { computed, ref } from 'vue';
import {
  toolThemes,
  toolIcons,
  chartTypes,
  groupUnits,
  measures,
  defaultProfile,
  type ToolProfile,
  type ToolMeasure,
  type ToolChart,
} from '../../../../shared/personal-tools';
import type { MiniField } from '../../../../shared/studio';
import { numericKinds } from '../../../../shared/mini-fields';
import { themeColors } from './presets';
import Icon from '../../components/Icon.vue';
const props = defineProps<{
  profile: ToolProfile;
  panel?: '外观' | '统计';
  fields: Pick<MiniField, 'name' | 'options' | 'kind'>[];
}>();
const active = ref(0);
const numbers = computed(() => props.fields.filter((f) => numericKinds.has(f.kind)));
const options = computed(() => [...props.profile.metrics, ...props.profile.charts]);
const isChart = (m: ToolMeasure): m is ToolChart => 'group' in m;
const dateField = (name: string) => props.fields.find((f) => f.name === name)?.kind === '日期';
function changeOp(m: ToolMeasure) {
  if (m.operation === '计数') m.value = '';
  else if (!m.value) m.value = numbers.value[0]?.name || '';
}
function add(chart: boolean) {
  const m: ToolMeasure = {
    operation: '计数',
    title: chart ? '分类统计' : '记录数',
    value: '',
    unit: '条',
  };
  if (chart)
    props.profile.charts.push({
      ...m,
      type: '柱状图',
      group: props.fields[0]?.name || '',
      period: '原值',
    });
  else props.profile.metrics.push(m);
  active.value = chart ? options.value.length - 1 : props.profile.metrics.length - 1;
}
function remove(m: ToolMeasure) {
  const list = isChart(m) ? props.profile.charts : props.profile.metrics;
  list.splice(
    list.findIndex((x) => x === m),
    1,
  );
}
function restore() {
  const { primary, metrics, charts } = defaultProfile(props.fields);
  Object.assign(props.profile, { primary, metrics, charts });
}
</script>
<template>
  <div class="tool-options">
    <template v-if="panel !== '统计'">
      <div class="tool-option-row">
        <label
          >记录标题<select v-model="profile.primary">
            <option v-for="(f, i) in fields" :key="i">{{ f.name }}</option>
          </select></label
        >
        <label
          >默认视图<select v-model="profile.layout">
            <option>表格</option>
            <option>卡片</option>
          </select></label
        >
        <label>工具简介<input v-model="profile.description" maxlength="180" /></label>
      </div>
      <div class="tool-palette">
        <div role="group" aria-label="主题色">
          <button
            v-for="c in toolThemes"
            :key="c"
            type="button"
            :title="c"
            :aria-label="c + '主题'"
            :aria-pressed="profile.theme === c"
            :style="{ '--swatch': themeColors[c] }"
            @click="profile.theme = c"
          >
            <i></i>
          </button>
        </div>
        <div role="group" aria-label="工具图标">
          <button
            v-for="(icon, i) in toolIcons"
            :key="icon"
            type="button"
            :aria-label="'图标 ' + (i + 1)"
            :aria-pressed="profile.icon === icon"
            @click="profile.icon = icon"
          >
            <Icon :name="icon" :size="17" />
          </button>
        </div>
      </div>
    </template>
    <template v-if="panel !== '外观'">
      <div v-for="(m, i) in options" :key="i" class="measure-options">
        <div class="measure-head">
          <button
            type="button"
            class="measure-toggle"
            :aria-expanded="active === i"
            @click="active = active === i ? -1 : i"
          >
            {{ isChart(m) ? '图表' : '指标' }} · {{ m.title }}
            <small>{{ active === i ? '收起' : '编辑' }}</small></button
          ><button type="button" :aria-label="'移除' + m.title" @click="remove(m)">移除</button>
        </div>
        <div v-if="active === i" class="tool-option-row">
          <label>名称<input maxlength="120" v-model="m.title" /></label>
          <template v-if="isChart(m)">
            <label
              >图表类型<select v-model="m.type">
                <option v-for="v in chartTypes" :key="v">{{ v }}</option>
              </select></label
            >
            <label
              >分组字段<select
                v-model="m.group"
                @change="m.period = dateField(m.group) ? '月' : '原值'"
              >
                <option v-for="(f, j) in fields" :key="j">{{ f.name }}</option>
              </select></label
            >
            <label v-if="dateField(m.group)"
              >按日期分组<select v-model="m.period">
                <option v-for="v in groupUnits" :key="v">{{ v }}</option>
              </select></label
            >
          </template>
          <label
            >统计方式<select v-model="m.operation" @change="changeOp(m)">
              <option v-for="v in measures" :key="v" :disabled="v !== '计数' && !numbers.length">
                {{ v }}
              </option>
            </select></label
          >
          <label v-if="m.operation !== '计数'"
            >数值字段<select v-model="m.value">
              <option v-for="(f, j) in numbers" :key="j">{{ f.name }}</option>
            </select></label
          >
          <label>单位<input maxlength="12" v-model="m.unit" /></label>
          <label
            >筛选字段<select
              :value="m.where?.field || ''"
              @change="
                (e) => {
                  const field = (e.target as HTMLSelectElement).value;
                  m.where = field ? { field, equals: '' } : undefined;
                }
              "
            >
              <option value="">不限制</option>
              <option v-for="(f, j) in fields" :key="j">{{ f.name }}</option>
            </select></label
          >
          <label v-if="m.where">等于<input v-model="m.where.equals" maxlength="120" /></label>
        </div>
      </div>
      <div class="measure-actions">
        <button type="button" :disabled="profile.metrics.length >= 3" @click="add(false)">
          添加指标
        </button>
        <button
          type="button"
          :disabled="!fields.length || profile.charts.length >= 4"
          @click="add(true)"
        >
          添加图表
        </button>
        <button type="button" :disabled="!fields.length" @click="restore">
          按当前字段重置统计
        </button>
      </div>
    </template>
  </div>
</template>
<style scoped>
.measure-options .measure-head .measure-toggle {
  flex: 1;
  min-width: 90px;
  text-align: left;
  color: var(--text);
  font-size: 14px;
  font-weight: 600;
  overflow-wrap: anywhere;
}
.measure-toggle small {
  margin-left: 6px;
  color: var(--blue);
}
.measure-options .measure-head {
  margin-bottom: 2px;
}
.measure-options .measure-head button {
  min-height: 39px;
}
.measure-options:has([aria-expanded='false']) {
  padding-block: 4px;
}

.tool-options {
  display: grid;
  gap: 12px;
  min-width: 0;
  margin: 12px 0;
}
.tool-option-row {
  display: grid;
  grid-template-columns: repeat(auto-fit, minmax(min(100%, 148px), 1fr));
  gap: 10px;
  min-width: 0;
}
.tool-option-row label {
  display: grid;
  gap: 4px;
  font-size: 13px;
  color: var(--muted);
}
.tool-option-row label :is(input, select) {
  width: 100%;
  min-width: 0;
  color: var(--text);
  font-size: 14px;
}
.tool-palette,
.tool-palette div,
.measure-head,
.measure-actions {
  display: flex;
  align-items: center;
  gap: 6px;
  flex-wrap: wrap;
}
.tool-palette {
  justify-content: space-between;
}
.tool-palette button {
  display: inline-grid;
  place-items: center;
  padding: 5px;
  width: 36px;
  min-height: 36px;
}
.tool-palette button[aria-pressed='true'] {
  outline: 2px solid var(--blue);
  outline-offset: 1px;
}
.tool-palette button i {
  width: 19px;
  height: 19px;
  border-radius: 100%;
  background: var(--swatch);
  border: 1px solid white;
}
.measure-options {
  padding: 12px;
  min-width: 0;
  background: var(--panel);
  border: 1px solid var(--border);
  border-radius: 10px;
}
.measure-head {
  justify-content: space-between;
  margin-bottom: 6px;
}
.measure-head button {
  border: 0;
  background: none;
  font-size: 13px;
  color: var(--muted);
}
@media (max-width: 600px) {
  .tool-option-row label :is(input, select) {
    font-size: 16px;
  }
  .tool-palette button {
    width: 40px;
    min-height: 42px;
  }
}
</style>
