import { onBeforeUnmount } from 'vue';
import './row-drag.css';

type Placement = { kind: 'before' | 'after' | 'inside' | 'blocked' };
type DragOptions<T extends Placement> = {
  enabled: () => boolean;
  targets: string | ((x: number, y: number) => HTMLElement | undefined);
  scroller: string;
  marker: string;
  hintClass: string;
  resolve: (node: HTMLElement, ratio: number) => T | undefined;
  describe: (drop?: T) => string;
  expand?: (drop: T, node: HTMLElement) => void;
  apply: (drop: T) => void;
};

// Mouse drags start on the name or row. Only the existing icon claims touch
// gestures, leaving the rest of the row available for native vertical scrolling.
export function useRowDrag<T extends Placement>() {
  let cancel: (() => void) | undefined;
  onBeforeUnmount(() => cancel?.());

  return function start(event: PointerEvent, row: HTMLElement, options: DragOptions<T>) {
    if (event.button !== 0 || !event.isPrimary || !options.enabled()) return;
    if (event.pointerType !== 'mouse' && !(event.target as Element).closest('.row-drag-icon'))
      return;
    cancel?.();
    const pointer = event.pointerId;
    let badge: HTMLElement | undefined;
    let x = event.clientX,
      y = event.clientY,
      frame = 0;
    let marked: HTMLElement | undefined, expansion: ReturnType<typeof setTimeout> | undefined;
    let drop: T | undefined;
    const listeners = new AbortController();
    const listen = { capture: true, signal: listeners.signal };

    function clearMark() {
      clearTimeout(expansion);
      if (marked) delete marked.dataset[options.marker];
      marked = undefined;
      drop = undefined;
    }
    function locate() {
      if (!badge) return;
      const node = typeof options.targets === 'string'
        ? document.elementFromPoint(x, y)?.closest<HTMLElement>(options.targets)
        : options.targets(x, y);
      const bounds = node?.getBoundingClientRect();
      const next =
        node && bounds?.height
          ? options.resolve(node, (y - bounds.top) / bounds.height)
          : undefined;
      if (marked !== node || next?.kind !== drop?.kind) {
        clearMark();
        marked = node ?? undefined;
        if (node && next && next.kind !== 'blocked') node.dataset[options.marker] = next.kind;
        if (node && next?.kind === 'inside' && options.expand)
          expansion = setTimeout(() => options.expand?.(next, node), 650);
      }
      drop = next;
      const action = options.describe(next);
      if (badge.textContent !== action) badge.textContent = action;
      badge.classList.toggle('blocked', next?.kind === 'blocked');
      const left = Math.max(6, Math.min(x + 12, window.innerWidth - badge.offsetWidth - 8));
      const top = y > 64 ? y - badge.offsetHeight - 14 : y + 22;
      badge.style.transform = 'translate(' + left + 'px,' + top + 'px)';
    }
    function scroll() {
      if (!row.isConnected || !options.enabled()) return finish();
      const container = document.elementFromPoint(x, y)?.closest<HTMLElement>(options.scroller);
      if (container) {
        const rect = container.getBoundingClientRect();
        const distance = Math.min(y - rect.top, rect.bottom - y);
        if (distance < 36) {
          const before = container.scrollTop;
          container.scrollTop += (y < rect.top + 36 ? -1 : 1) * Math.ceil((36 - distance) / 3);
          if (before !== container.scrollTop) locate();
        }
      }
      frame = requestAnimationFrame(scroll);
    }
    function move(e: PointerEvent) {
      if (e.pointerId !== pointer) return;
      if (!badge && Math.hypot(e.clientX - x, e.clientY - y) < 6) return;
      if (!options.enabled() || !row.isConnected) return finish();
      if (!badge) {
        row.setPointerCapture(pointer);
        row.addEventListener(
          'lostpointercapture',
          (e) => {
            if (e.target === row && e.pointerId === pointer) finish();
          },
          { signal: listeners.signal },
        );
        row.classList.add('row-drag-source');
        document.body.classList.add('row-dragging');
        badge = document.createElement('div');
        badge.className = 'row-drag-hint ' + options.hintClass;
        badge.setAttribute('role', 'status');
        document.body.append(badge);
        frame = requestAnimationFrame(scroll);
      }
      e.preventDefault();
      x = e.clientX;
      y = e.clientY;
      locate();
    }
    function up(e: PointerEvent) {
      if (e.pointerId !== pointer) return;
      if (!badge || !row.isConnected || !options.enabled()) return finish();
      x = e.clientX;
      y = e.clientY;
      locate();
      const result = drop;
      finish();
      if (result && result.kind !== 'blocked') options.apply(result);
    }
    function finish() {
      cancel = undefined;
      listeners.abort();
      cancelAnimationFrame(frame);
      clearMark();
      if (!badge) return;
      if (row.hasPointerCapture(pointer)) row.releasePointerCapture(pointer);
      row.classList.remove('row-drag-source');
      document.body.classList.remove('row-dragging');
      badge.remove();
      // A release over a button may dispatch a click after pointerup.
      const swallow = (click: MouseEvent) => {
        click.preventDefault();
        click.stopImmediatePropagation();
      };
      window.addEventListener('click', swallow, { capture: true, once: true });
      setTimeout(() => window.removeEventListener('click', swallow, true), 0);
    }
    cancel = finish;
    window.addEventListener('pointermove', move, listen);
    window.addEventListener('pointerup', up, listen);
    window.addEventListener(
      'pointercancel',
      (e) => {
        if (e.pointerId === pointer) finish();
      },
      listen,
    );
    window.addEventListener('blur', finish, { signal: listeners.signal });
    window.addEventListener(
      'keydown',
      (e) => {
        if (e.key === 'Escape' && badge) {
          e.preventDefault();
          e.stopImmediatePropagation();
          finish();
        }
      },
      listen,
    );
  };
}
