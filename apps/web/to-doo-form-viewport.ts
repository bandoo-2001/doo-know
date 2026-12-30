// On some phones the software keyboard shrinks or pans only the visual viewport.
// Keep the active form and its body-mounted Ant popups in the same coordinate space.
export function bindToDooFormViewport() {
  const viewport = window.visualViewport;
  const root = document.documentElement;
  const formScope = '.to-doo-workspace, .todo-ant-modal, .todo-focus-timer-drawer, .todo-ant-popup';
  let frame = 0;
  let adjusted = false;
  const popupSelector = '.todo-ant-popup:is(.ant-picker-dropdown, .ant-select-dropdown, .ant-popover, .ant-dropdown)';
  const moved = new Set<HTMLElement>();
  // Ant aligns portals after Vue mounts them, including when a field is already
  // focused. Observe only during keyboard use and leave its own transform intact.
  const portals = new MutationObserver((records) => {
    if (
      records.some(
        (record) =>
          (record.target instanceof Element && record.target.matches(popupSelector)) ||
          (record.type === 'childList' &&
            [...record.addedNodes].some(
              (node) =>
                node instanceof Element &&
                (node.matches(popupSelector) || node.querySelector(popupSelector)),
            )),
      )
    )
      schedule();
  });
  function fitPopups(top: number, height: number) {
    for (const popup of document.querySelectorAll<HTMLElement>(popupSelector)) {
      // Read the layout position, independent of our translation and Ant's enter
      // animation. A translated client rect can otherwise feed back into the next frame.
      const parent = popup.offsetParent;
      if (!(parent instanceof HTMLElement) || !popup.offsetHeight) continue;
      const parentTop =
        parent === document.body
          ? -window.scrollY
          : parent.getBoundingClientRect().top + parent.clientTop - parent.scrollTop;
      const original = parentTop + popup.offsetTop;
      const shift = Math.round(
        Math.max(top, Math.min(original, top + height - popup.offsetHeight)) - original,
      );
      const translation = shift ? '0 ' + shift + 'px' : '';
      if (popup.style.getPropertyValue('--todo-popup-translation') === translation) continue;
      popup.style.setProperty('--todo-popup-translation', translation);
      moved.add(popup);
    }
  }
  function reset() {
    if (!adjusted) return;
    portals.disconnect();
    for (const popup of moved) popup.style.removeProperty('--todo-popup-translation');
    moved.clear();
    root.style.removeProperty('--todo-visible-height');
    root.style.removeProperty('--todo-visible-top');
    root.style.removeProperty('--todo-visible-bottom');
    adjusted = false;
  }
  function update() {
    frame = 0;
    const active = document.activeElement;
    // Leave pinch zoom and browser panning under the user's control.
    if (viewport && Math.abs(viewport.scale - 1) > 0.01) return reset();
    if (
      viewport &&
      viewport.height > 0 &&
      viewport.height < window.innerHeight - 1 &&
      document.querySelector(formScope)
    ) {
      const top = Math.max(0, viewport.offsetTop);
      const bottom = Math.max(0, window.innerHeight - viewport.height - top);
      root.style.setProperty('--todo-visible-height', viewport.height + 'px');
      root.style.setProperty('--todo-visible-top', top + 'px');
      root.style.setProperty('--todo-visible-bottom', bottom + 'px');
      if (!adjusted) {
        portals.observe(document.body, {
          childList: true,
          subtree: true,
          attributes: true,
          attributeFilter: ['class', 'style'],
        });
        adjusted = true;
      }
      fitPopups(top, viewport.height);
    } else reset();

    if (!(active instanceof HTMLElement) || !active.closest(formScope)) return;
    const body = active.closest<HTMLElement>(
      '.todo-ant-modal .ant-modal-body, .todo-detail-body, .todo-focus-timer-drawer .ant-drawer-body, .todo-ant-popup .ant-popover-inner',
    );
    if (!body || active.closest('.todo-form-footer, .todo-ant-modal-actions')) return;
    const field =
      active.closest('.ant-select, .ant-picker, .ant-input-number, .ant-checkbox-wrapper') ||
      active;
    const bounds = body.getBoundingClientRect();
    const footer = body.querySelector('.todo-form-footer, .todo-ant-modal-actions');
    const bottom =
      Math.min(bounds.bottom, footer?.getBoundingClientRect().top ?? bounds.bottom) - 6;
    const box = field.getBoundingClientRect();
    const top = bounds.top + 6;
    if (box.height > bottom - top) return;
    if (box.top < top) body.scrollTop += box.top - top;
    else if (box.bottom > bottom) body.scrollTop += box.bottom - bottom;
  }
  function schedule() {
    if (!frame) frame = requestAnimationFrame(update);
  }
  function focus(event: FocusEvent) {
    if (
      event.target instanceof HTMLElement &&
      event.target.closest(formScope) &&
      event.target.matches('input, textarea, select, [contenteditable], :focus-visible')
    )
      schedule();
  }
  document.addEventListener('focusin', focus);
  viewport?.addEventListener('resize', schedule);
  viewport?.addEventListener('scroll', schedule);
  return () => {
    document.removeEventListener('focusin', focus);
    viewport?.removeEventListener('resize', schedule);
    viewport?.removeEventListener('scroll', schedule);
    cancelAnimationFrame(frame);
    reset();
  };
}
