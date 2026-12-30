import { readFileSync } from 'node:fs';
import { compileScript, parse } from '@vue/compiler-sfc';
import ts from 'typescript';
import * as Vue from 'vue';
import { afterEach, expect, it, vi } from 'vitest';
import * as theme from '../apps/web/platform-theme';

// Exercise both the shared pointer/keyboard handle and To Doo's persistence
// wrapper. A small renderer keeps this suite independent of browser services.
function component(path: string): Vue.Component {
  const source = readFileSync(
    new URL('../apps/web/components/' + path + '.vue', import.meta.url),
    'utf8',
  );
  const compiled = compileScript(parse(source).descriptor, { id: path, inlineTemplate: true });
  const output = { exports: {} as { default?: Vue.Component } };
  const script = ts.transpileModule(compiled.content, {
    compilerOptions: { module: ts.ModuleKind.CommonJS, target: ts.ScriptTarget.ES2022 },
  }).outputText;
  new Function('require', 'module', 'exports', script)(
    (name: string) => {
      if (name === 'vue') return Vue;
      if (name === '../../platform-theme') return theme;
      if (name === '../SidebarResizer.vue')
        return { __esModule: true, default: component('SidebarResizer') };
      throw Error('Unexpected dependency: ' + name);
    },
    output,
    output.exports,
  );
  return output.exports.default!;
}
const subject = component('to-doo/ToDooDirectoryResizer');
const cleanups: (() => void)[] = [];
afterEach(() => {
  cleanups.splice(0).forEach((fn) => fn());
  vi.unstubAllGlobals();
});
function mount(saved?: string, blocked = false) {
  const storage = {
    getItem: vi.fn(() => {
      if (blocked) throw Error('storage denied');
      return saved ?? null;
    }),
    setItem: vi.fn((_key: string, value: string) => {
      if (blocked) throw Error('storage denied');
      saved = value;
    }),
    removeItem: vi.fn(() => {
      if (blocked) throw Error('storage denied');
      saved = undefined;
    }),
  };
  vi.stubGlobal('localStorage', storage);
  vi.stubGlobal('window', { addEventListener() {}, removeEventListener() {} });
  let handle: Record<string, any> = {};
  const renderer = Vue.createRenderer<any, any>({
    createElement: () => (handle = {}),
    createText: () => ({}),
    createComment: () => ({}),
    patchProp(node, key, _previous, next) {
      node[key] = next;
    },
    insert() {},
    remove() {},
    setText() {},
    setElementText() {},
    parentNode: () => null,
    nextSibling: () => null,
  });
  const props = Vue.reactive({
    active: true,
    docked: false,
    viewportWidth: 1440,
    controls: 'test-directory',
  });
  const changed = vi.fn();
  const app = renderer.createApp({ render: () => Vue.h(subject, { ...props, onResize: changed }) });
  app.mount({});
  cleanups.push(() => app.unmount());
  const setPointerCapture = vi.fn();
  async function fire(name: string, extra: Record<string, unknown> = {}) {
    const event = {
      button: 0,
      isPrimary: true,
      pointerId: 1,
      clientX: 256,
      currentTarget: { setPointerCapture },
      preventDefault() {},
      ...extra,
    };
    for (const prop of [name + 'Capture', name]) {
      const listeners = handle[prop];
      if (listeners) for (const listener of [listeners].flat()) listener(event);
    }
    await Vue.nextTick();
  }
  return { props, storage, changed, setPointerCapture, fire, attr: (name: string) => handle[name] };
}

it('captures a drag, previews changes live, commits on release and discards a cancelled drag', async () => {
  const view = mount();
  expect(view.attr('role')).toBe('separator');
  expect(view.attr('aria-orientation')).toBe('vertical');
  expect(view.attr('aria-controls')).toBe('test-directory');
  expect(view.attr('aria-valuenow')).toBe(200);
  await view.fire('onPointerdown', { button: 2 });
  await view.fire('onPointerdown', { isPrimary: false });
  expect(view.setPointerCapture).not.toHaveBeenCalled();
  await view.fire('onPointerdown');
  expect(view.setPointerCapture).toHaveBeenCalledWith(1);
  await view.fire('onPointermove', { clientX: 396 });
  expect(view.changed).toHaveBeenLastCalledWith(340);
  expect(view.storage.setItem).not.toHaveBeenCalled();
  await view.fire('onPointerup');
  expect(view.storage.setItem).toHaveBeenCalledWith('to-doo.navigation-directory-width.v1', '340');
  await view.fire('onPointerdown');
  await view.fire('onPointermove', { clientX: 996 });
  expect(view.attr('aria-valuenow')).toBe(480);
  await view.fire('onPointercancel');
  expect(view.changed).toHaveBeenLastCalledWith(340);
  expect(view.storage.setItem).toHaveBeenCalledTimes(1);
});

it('reserves task content space, without rewriting the preference during resize or collapse', async () => {
  const view = mount('460');
  expect(view.attr('aria-valuenow')).toBe(460);
  Object.assign(view.props, { docked: true, viewportWidth: 1280 });
  await Vue.nextTick();
  expect(view.attr('aria-valuemax')).toBe(352);
  expect(view.changed).toHaveBeenLastCalledWith(352);
  await view.fire('onKeydown', { key: 'End' });
  view.props.active = false;
  await Vue.nextTick();
  expect(view.changed).toHaveBeenLastCalledWith(undefined);
  Object.assign(view.props, { active: true, viewportWidth: 1440 });
  await Vue.nextTick();
  expect(view.attr('aria-valuenow')).toBe(460);
  expect(view.changed).toHaveBeenLastCalledWith(460);
  expect(view.storage.setItem).not.toHaveBeenCalled();
});

it('allows keyboard adjustments and restores the responsive default after double click or Enter', async () => {
  const view = mount('315');
  for (const [key, expected] of [
    ['ArrowRight', 331],
    ['ArrowLeft', 315],
    ['Home', 176],
    ['End', 480],
  ] as const) {
    await view.fire('onKeydown', { key });
    expect(view.attr('aria-valuenow')).toBe(expected);
    expect(view.storage.setItem).toHaveBeenLastCalledWith(
      'to-doo.navigation-directory-width.v1',
      String(expected),
    );
  }
  await view.fire('onDblclick');
  expect(view.storage.removeItem).toHaveBeenCalledTimes(1);
  expect(view.changed).toHaveBeenLastCalledWith(undefined);
  view.props.viewportWidth = 1920;
  await Vue.nextTick();
  expect(view.attr('aria-valuenow')).toBe(232);
  await view.fire('onKeydown', { key: 'ArrowLeft' });
  await view.fire('onKeydown', { key: 'Enter' });
  expect(view.attr('aria-valuenow')).toBe(232);
  expect(view.storage.removeItem).toHaveBeenCalledTimes(2);
});

it.each(['broken', '120', '9999', '205.5', 'Infinity'])(
  'ignores invalid persisted widths (%s)',
  (raw) => {
    expect(mount(raw).attr('aria-valuenow')).toBe(200);
  },
);

it('supports local adjustments if browser storage is unavailable', async () => {
  const view = mount(undefined, true);
  await view.fire('onKeydown', { key: 'ArrowRight' });
  expect(view.attr('aria-valuenow')).toBe(216);
  await view.fire('onDblclick');
  expect(view.attr('aria-valuenow')).toBe(200);
});
