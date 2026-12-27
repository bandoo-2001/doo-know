import { readFileSync } from 'node:fs';
import { compileScript, parse } from '@vue/compiler-sfc';
import * as Vue from 'vue';
import { renderToString } from 'vue/server-renderer';
import ts from 'typescript';
import { afterEach, beforeEach, expect, it, vi } from 'vitest';

const source = readFileSync(
  new URL('../apps/web/components/NoteTabs.vue', import.meta.url),
  'utf8',
);
function component(inlineTemplate: boolean) {
  const script = compileScript(parse(source).descriptor, { id: 'note-tabs', inlineTemplate });
  const compiled = ts.transpileModule(script.content, {
    compilerOptions: {
      target: ts.ScriptTarget.ES2022,
      module: ts.ModuleKind.CommonJS,
    },
  });
  const mod = { exports: {} as any };
  const icon = Vue.defineComponent({
    render() {
      return Vue.h('svg');
    },
  });
  new Function('require', 'module', 'exports', compiled.outputText)(
    (name: string) => {
      if (name === 'vue') return Vue;
      if (name === './Icon.vue') return { default: icon };
      if (name === '@ant-design/icons-vue') return { PushpinFilled: icon, PushpinOutlined: icon };
      throw Error(name);
    },
    mod,
    mod.exports,
  );
  return mod.exports.default;
}
const setup = component(false).setup;
const renderable = component(true);
const saved = new Map<string, string>();
let scope: Vue.EffectScope;
function mount() {
  const props = Vue.reactive({
    scope: 'one',
    locked: true,
    current: 'b',
    entries: ['a', 'b', 'c'].map((id) => ({
      type: 'note',
      id,
      name: '较长的文件名.MD',
      path: id + '/较长的文件名.MD',
    })),
  });
  const emit = vi.fn();
  const state = scope.run(() => setup(props, { emit, expose: () => {} }));
  return { props, emit, state };
}
beforeEach(() => {
  scope = Vue.effectScope();
  saved.clear();
  saved.set(
    'one',
    JSON.stringify([
      { id: 'a', pin: false },
      { id: 'b', pin: false },
    ]),
  );
  vi.stubGlobal('localStorage', {
    getItem: (key: string) => saved.get(key) ?? null,
    setItem: (key: string, value: string) => saved.set(key, value),
  });
});
afterEach(() => {
  scope.stop();
  vi.unstubAllGlobals();
});
it('displays short titles with complete accessible names, disambiguating paths and the locked close action', async () => {
  const { props } = mount();
  const html = await renderToString(Vue.h(renderable, props));
  expect(html).toContain('aria-label="笔记标签页"');
  expect(html).toContain('aria-current="page"');
  expect(html).toContain('aria-label="切换笔记 较长的文件名.MD"');
  expect(html).toContain('title="a/较长的文件名.MD"');
  expect(html).toContain('title="b/较长的文件名.MD"');
  expect(html).toContain('<span>较长的文件名</span>');
  expect(html).toMatch(/disabled[^>]+请先保存当前笔记/);
  expect(html).not.toMatch(/[◇◆]/);
});
it('respects pinned and draft locks, preserves drag order, and restores only the active storage scope', async () => {
  const { props, emit, state } = mount();
  state.togglePin(state.tabs.value[0]);
  state.close(0);
  state.close(1);
  expect(state.tabs.value).toHaveLength(2);
  expect(emit).not.toHaveBeenCalled();
  const event = { dataTransfer: { setData: vi.fn() }, preventDefault: vi.fn() };
  state.startDrag(event, 'b');
  state.drop(event, 0);
  expect(JSON.parse(saved.get('one')!)).toEqual([
    { id: 'b', pin: false },
    { id: 'a', pin: true },
  ]);
  props.locked = false;
  state.close(0);
  expect(emit).toHaveBeenCalledWith('open', 'a');
  props.scope = 'two';
  props.current = 'c';
  await Vue.nextTick();
  expect(state.tabs.value).toEqual([{ id: 'c', pin: false }]);
  expect(JSON.parse(saved.get('one')!)).toEqual([{ id: 'a', pin: true }]);
});
it('reveals a newly active tab in the strip without scrolling the document', async () => {
  const { props, state } = mount();
  const rail = Vue.markRaw({
    clientWidth: 200,
    scrollWidth: 465,
    scrollLeft: 0,
    getBoundingClientRect: () => ({ left: 24, right: 224 }),
  });
  state.rail.value = rail;
  state.track.value = Vue.markRaw({
    scrollWidth: 465,
    querySelector: () => ({
      getBoundingClientRect: () => ({
        left: (props.current === 'b' ? 340 : 24) - rail.scrollLeft,
        right: (props.current === 'b' ? 489 : 173) - rail.scrollLeft,
      }),
    }),
  });
  await Vue.nextTick();
  expect(rail.scrollLeft).toBe(265);
  expect(state.overflow.value).toBe(true);
  expect(state.canForward.value).toBe(false);
  props.current = 'a';
  await Vue.nextTick();
  expect(rail.scrollLeft).toBe(0);
  expect(state.canBack.value).toBe(false);
});
it('preserves all 24 pins without losing sight of a newly opened document', () => {
  const original = Array.from({ length: 24 }, (_, i) => ({ id: String(i), pin: true }));
  saved.set('one', JSON.stringify(original));
  const { state } = mount();
  expect(state.tabs.value.at(-1)).toEqual({ id: 'b', pin: false });
  state.togglePin(state.tabs.value.at(-1));
  expect(JSON.parse(saved.get('one')!)).toEqual(original);
  state.togglePin(state.tabs.value[0]);
  expect(JSON.parse(saved.get('one')!)).toEqual([...original.slice(1), { id: 'b', pin: false }]);
});

it('restores a recently closed note only after navigation and distinguishes duplicate names by directory', async () => {
  const session = new Map<string, string>();
  vi.stubGlobal('sessionStorage', {
    getItem: (key: string) => session.get(key) ?? null,
    setItem: (key: string, value: string) => session.set(key, value),
  });
  const { props, state, emit } = mount();
  expect(state.disambiguate.value.has('较长的文件名.MD')).toBe(true);
  state.query.value = 'a/';
  expect(state.openedMatches.value.map((row: any) => row.id)).toEqual(['a']);
  state.close(1);
  expect(state.closedMatches.value).toHaveLength(0);
  state.close(0);
  expect(state.closedMatches.value).toEqual([
    { id: 'a', name: '较长的文件名.MD', path: 'a/较长的文件名.MD' },
  ]);
  state.choose('a');
  expect(emit).toHaveBeenCalledWith('open', 'a');
  expect(state.closedMatches.value).toHaveLength(1);
  props.current = 'a';
  await Vue.nextTick();
  expect(state.closedNotes.value).toEqual([]);
  state.close(0);
  props.scope = 'another-library';
  await Vue.nextTick();
  expect(state.closedNotes.value).toEqual([]);
});
