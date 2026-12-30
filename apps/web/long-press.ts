// Delegate to the same menu triggers as keyboard and mouse users. Drag handles,
// links, checkboxes and editing controls retain their native gestures.
const rows = [
  ['.tree-row', '.tree-more'],
  ['.folder-table tr[data-library-path]', '.folder-entry-more'],
  ['.collection-card', '.collection-card-actions button[aria-haspopup="menu"]'],
  ['.todo-nav-list-row', '.todo-nav-list-more'],
  ['.todo-task-row', '.todo-task-menu-trigger'],
  ['.todo-notification', '.todo-notification-more'],
  ['.todo-habit-card', '.todo-habit-card-menu'],
  ['.todo-focus-topic', '.todo-focus-topic-menu'],
] as const;
const labels =
  '.tree-select,.folder-entry-open,.collection-card-open,.todo-nav-list-select,.todo-task-body,.todo-task-title,.todo-focus-topic-select';

export function bindWorkspaceLongPress() {
  const listeners = new AbortController();
  const capture = { capture: true, signal: listeners.signal };
  let press: { pointer: number; row: Element; x: number; y: number; timer: number } | undefined;
  let opened: Element | undefined;
  let releaseTimer: number | undefined;

  function cancel() {
    if (press) window.clearTimeout(press.timer);
    press = undefined;
  }
  function clear() {
    cancel();
    opened = undefined;
    window.clearTimeout(releaseTimer);
  }
  function start(event: PointerEvent) {
    clear();
    if (event.pointerType !== 'touch' || !event.isPrimary || event.button !== 0) return;
    const el = event.target;
    if (
      !(el instanceof Element) ||
      !el.closest('.workspace') ||
      el.closest(
        '.row-drag-icon,a,input,textarea,select,label,summary,[contenteditable],[role=checkbox]',
      )
    )
      return;
    const button = el.closest('button');
    if (button && !button.matches(labels)) return;
    for (const [selector, menu] of rows) {
      const row = el.closest(selector);
      const trigger = row?.querySelector<HTMLButtonElement>(menu);
      if (!row || !trigger || trigger.disabled) continue;
      const { clientX: x, clientY: y, pointerId: pointer } = event;
      const timer = window.setTimeout(() => {
        cancel();
        if (
          trigger.disabled ||
          !row.isConnected ||
          !row.contains(document.elementFromPoint(x, y)) ||
          trigger.getAttribute('aria-expanded') === 'true'
        )
          return;
        opened = row;
        trigger.click();
      }, 510);
      press = { pointer, x, y, row, timer };
      return;
    }
  }
  function swallow(event: MouseEvent) {
    // The menu can be teleported under the finger. The synthetic release click
    // may then target a menu action rather than the row that started the hold.
    if (event.type === 'click' && opened && event.isTrusted && event.detail > 0) {
      event.preventDefault();
      event.stopImmediatePropagation();
      return;
    }
    const row = opened || (event.type === 'contextmenu' ? press?.row : undefined);
    if (!row || !event.isTrusted || !(event.target instanceof Node) || !row.contains(event.target))
      return;
    event.preventDefault();
    event.stopImmediatePropagation();
  }
  document.addEventListener('pointerdown', start, capture);
  document.addEventListener(
    'touchend',
    (event) => {
      if (opened && event.cancelable) event.preventDefault();
    },
    { ...capture, passive: false },
  );
  document.addEventListener(
    'pointermove',
    (e) => {
      if (
        press?.pointer === e.pointerId &&
        Math.hypot(e.clientX - press.x, e.clientY - press.y) > 9
      )
        cancel();
    },
    capture,
  );
  for (const name of ['pointerup', 'pointercancel'] as const) {
    document.addEventListener(
      name,
      () => {
        cancel();
        if (opened) releaseTimer = window.setTimeout(clear, 650);
      },
      capture,
    );
  }
  document.addEventListener('contextmenu', swallow, capture);
  document.addEventListener('click', swallow, capture);
  document.addEventListener('scroll', cancel, capture);
  document.addEventListener('keydown', clear, capture);
  // Moving focus into the menu also blurs a button. Only leaving the window cancels the gesture.
  window.addEventListener('blur', clear, { signal: listeners.signal });
  return () => {
    clear();
    listeners.abort();
  };
}
