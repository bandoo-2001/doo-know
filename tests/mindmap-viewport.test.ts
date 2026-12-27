import { afterEach, expect, it, vi } from 'vitest';
import type { MindElixirInstance } from 'mind-elixir';
import { installMindmapViewport, mindmapFit } from '../apps/web/diagrams/mindmap-viewport';

afterEach(() => {
  vi.unstubAllGlobals();
});

it('fits the actual label bounds at each size without progressively shrinking the text', () => {
  const phone = { width: 358, height: 620 };
  const desktop = { width: 1280, height: 720 };
  const first = mindmapFit(phone, { width: 440, height: 240 }, 1, 0.2, 16, false);
  expect(first.centerLabels).toBe(true);
  expect(first.scale * 440).toBeCloseTo(358);
  const scaled = { width: first.scale * 440, height: first.scale * 240 };
  expect(mindmapFit(phone, scaled, first.scale, 0.2, 16, false).scale).toBeCloseTo(first.scale);
  expect(mindmapFit(desktop, scaled, first.scale, 0.2, 16, false).scale).toBe(1);
  expect(mindmapFit(phone, desktop, 1, 0.2, 16, false)).toEqual({ scale: 1, centerLabels: false });
  expect(mindmapFit(phone, desktop, 1, 0.2, 16, true).scale).toBeCloseTo(358 / 1280);
});

it('preserves a manual zoom and center through a hidden panel and rotation, then allows refitting', async () => {
  let size = { width: 1440, height: 800 };
  let resize!: () => void;
  const disconnect = vi.fn();
  const events = new Map<string, () => void>();
  vi.stubGlobal('document', { fonts: { ready: Promise.resolve() } });
  vi.stubGlobal(
    'ResizeObserver',
    class {
      constructor(callback: () => void) {
        resize = callback;
      }
      observe() {}
      disconnect = disconnect;
    },
  );
  vi.stubGlobal('requestAnimationFrame', (callback: () => void) => {
    callback();
    return 1;
  });
  vi.stubGlobal('cancelAnimationFrame', vi.fn());
  vi.stubGlobal('getComputedStyle', () => ({ fontSize: '16px' }));
  const node = {
    offsetWidth: 100,
    getBoundingClientRect: () => ({ left: 0, top: 0, right: 100, bottom: 60 }),
  };
  const mind = {
    container: {
      getBoundingClientRect: () => ({
        ...size,
        left: 0,
        top: 0,
        right: size.width,
        bottom: size.height,
      }),
      querySelector: () => null,
      querySelectorAll: () => [node],
    },
    bus: { addListener: events.set.bind(events), removeListener: events.delete.bind(events) },
    toCenter: vi.fn(),
    move: vi.fn(() => events.get('move')?.()),
    scale: vi.fn(() => events.get('scale')?.()),
    scaleVal: 1,
    scaleMin: 0.2,
    disposable: [] as (() => void)[],
  };
  const fit = installMindmapViewport(mind as unknown as MindElixirInstance);
  await Promise.resolve();
  expect(mind.toCenter).toHaveBeenCalledTimes(1);
  mind.scaleVal = 1.5;
  events.get('scale')!();
  size = { width: 0, height: 0 };
  resize();
  size = { width: 390, height: 844 };
  resize();
  expect(mind.move).toHaveBeenLastCalledWith(-525, 22);
  expect(mind.scale).not.toHaveBeenCalled();
  fit();
  expect(mind.toCenter).toHaveBeenCalledTimes(2);
  expect(mind.scale).toHaveBeenCalledWith(1);
  mind.disposable.forEach((dispose) => dispose());
  expect(events.size).toBe(0);
  expect(disconnect).toHaveBeenCalledOnce();
});
