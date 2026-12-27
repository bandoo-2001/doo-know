import type { MindElixirInstance } from 'mind-elixir';

type Size = Pick<DOMRect, 'width' | 'height'>;

export function mindmapFit(
  available: Size,
  labels: Size,
  currentScale: number,
  minScale: number,
  smallestFont: number,
  overview: boolean,
) {
  const scale = Math.min(
    1,
    (currentScale * available.width) / labels.width,
    (currentScale * available.height) / labels.height,
  );
  // Automatic layout keeps text readable. Explicit overview may zoom out further.
  if (!overview && scale < Math.max(minScale, 12 / smallestFont))
    return { scale: 1, centerLabels: false };
  return { scale: Math.max(minScale, scale), centerLabels: true };
}

function extent(nodes: HTMLElement[]) {
  const rects = nodes.map((node) => node.getBoundingClientRect());
  return {
    left: Math.min(...rects.map((rect) => rect.left)),
    top: Math.min(...rects.map((rect) => rect.top)),
    right: Math.max(...rects.map((rect) => rect.right)),
    bottom: Math.max(...rects.map((rect) => rect.bottom)),
  };
}

// Mind Elixir positions the map with a pixel translation, independent of its host's size.
// Only the live canvas follows this policy. PNG exports keep their own fixed view.
export function installMindmapViewport(mind: MindElixirInstance) {
  const { container, bus } = mind;
  let previous = container.getBoundingClientRect();
  let mode: 'auto' | 'manual' | 'overview' = 'auto';
  let applying = false;
  let disposed = false;
  let frame = 0;

  function layout() {
    if (disposed) return;
    const bounds = container.getBoundingClientRect();
    if (!bounds.width || !bounds.height) return;
    const before = previous;
    previous = bounds;
    const toolbar = container.querySelector('.mindmap-controls')?.getBoundingClientRect();
    const top = Math.min(bounds.top + bounds.height / 3, (toolbar?.bottom ?? bounds.top) + 12);
    const bottom = bounds.bottom - 16;
    const editing = container.querySelector<HTMLElement>('#input-box');
    applying = true;
    try {
      if (mode === 'manual' || editing) {
        mind.move((bounds.width - before.width) / 2, (bounds.height - before.height) / 2);
      } else {
        // Native nodes include generous margins. Measure visible labels to avoid tiny text.
        const nodes = [...container.querySelectorAll<HTMLElement>('me-tpc')].filter(
          (node) => node.offsetWidth > 0,
        );
        if (!nodes.length) return;
        mind.toCenter();
        const box = extent(nodes);
        const font = Math.min(...nodes.map((node) => parseFloat(getComputedStyle(node).fontSize)));
        let fit = mindmapFit(
          { width: bounds.width - 32, height: bottom - top },
          { width: box.right - box.left, height: box.bottom - box.top },
          mind.scaleVal,
          mind.scaleMin,
          font,
          mode === 'overview',
        );
        // If the entire tree would be too small, frame the root and the selected
        // branch together. On very deep trees keep the selected text readable.
        let framed = nodes;
        const selected = mind.currentNode;
        const root = container.querySelector<HTMLElement>('me-root me-tpc');
        if (!fit.centerLabels && root && selected?.isConnected && selected !== root) {
          framed = [root, selected];
          const pair = extent(framed);
          fit = mindmapFit(
            { width: bounds.width - 16, height: bottom - top },
            { width: pair.right - pair.left, height: pair.bottom - pair.top },
            mind.scaleVal,
            Math.max(mind.scaleMin, Math.min(1, 11 / font)),
            font,
            true,
          );
        }
        if (Math.abs(mind.scaleVal - fit.scale) > 0.001) mind.scale(fit.scale);
        if (fit.centerLabels) {
          const fitted = extent(framed);
          mind.move(
            (bounds.left + bounds.right - fitted.left - fitted.right) / 2,
            (top + bottom - fitted.top - fitted.bottom) / 2,
          );
        }
      }
      // Avoid hiding an active input behind the toolbar or a mobile keyboard on rotation.
      const focus = editing ?? (mode === 'auto' && mind.currentNode);
      if (focus && focus.isConnected) {
        const rect = focus.getBoundingClientRect();
        const dx =
          Math.max(0, bounds.left + 8 - rect.left) - Math.max(0, rect.right - bounds.right + 8);
        const dy = Math.max(0, top - rect.top) - Math.max(0, rect.bottom - bottom);
        if (dx || dy) mind.move(dx, dy);
      }
    } finally {
      applying = false;
    }
  }

  const markManual = () => {
    if (!applying) mode = 'manual';
  };
  function schedule() {
    if (disposed) return;
    cancelAnimationFrame(frame);
    frame = requestAnimationFrame(layout);
  }
  bus.addListener('move', markManual);
  bus.addListener('scale', markManual);
  const resize = new ResizeObserver(schedule);
  resize.observe(container);
  void document.fonts.ready.then(schedule);
  mind.disposable.push(() => {
    disposed = true;
    resize.disconnect();
    cancelAnimationFrame(frame);
    bus.removeListener('move', markManual);
    bus.removeListener('scale', markManual);
  });
  return () => {
    mode = 'overview';
    schedule();
  };
}
