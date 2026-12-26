import { computed, nextTick, onBeforeUnmount, reactive, type Directive, type Ref } from 'vue';
import type { TaskItemGroup } from './to-doo-task-groups';

// Window by small blocks rather than assuming fixed row heights. Deadlines,
// wrapped metadata and touch layouts can all change a row's measured size.
export function useBlockWindow<G extends { id: string; items: unknown[] }>(
  groups: Ref<G[]>,
  estimate: number,
  size = 12,
) {
  const visible = reactive(new Set<string>());
  const heights = new Map<string, number>();
  const observers = new Map<Element | null, IntersectionObserver>();
  const roots = new Map<HTMLElement, Element | null>();
  const supported = typeof IntersectionObserver !== 'undefined';
  const vTaskBlock: Directive<HTMLElement, string> = {
    mounted(element, { value }) {
      if (!supported) return;
      const root = element.closest('.todo-quadrant-items, .todo-main');
      roots.set(element, root);
      let observer = observers.get(root);
      if (!observer) {
        observer = new IntersectionObserver(
          (entries) => {
            for (const entry of entries) {
              const block = entry.target as HTMLElement;
              const key = block.dataset.taskBlock;
              if (!key || !block.isConnected || !roots.has(block)) continue;
              if (entry.isIntersecting) visible.add(key);
              else if (visible.has(key) && !block.contains(document.activeElement)) {
                if (entry.boundingClientRect.height)
                  heights.set(key, entry.boundingClientRect.height);
                visible.delete(key);
              }
            }
          },
          { root, rootMargin: '320px 0px' },
        );
        observers.set(root, observer);
      }
      element.dataset.taskBlock = value;
      observer.observe(element);
    },
    beforeUnmount(element, { value }) {
      if (!roots.has(element)) return;
      const root = roots.get(element)!;
      roots.delete(element);
      const observer = observers.get(root);
      observer?.unobserve(element);
      if (![...roots.values()].includes(root)) {
        observer?.disconnect();
        observers.delete(root);
      }
      visible.delete(value);
      heights.delete(value);
    },
  };
  onBeforeUnmount(() => {
    for (const observer of observers.values()) observer.disconnect();
    observers.clear();
    roots.clear();
  });
  const windowed = computed(() => {
    const enabled =
      supported && groups.value.reduce((sum, group) => sum + group.items.length, 0) > 80;
    let index = 0;
    return groups.value.map((group) => {
      const blocks: { key: string; items: G['items']; show: boolean; height: number }[] = [];
      for (let start = 0; start < group.items.length; start += size) {
        const key = group.id + ':' + start;
        const items = group.items.slice(start, start + size);
        const show = !enabled || visible.has(key) || (!observers.size && index < size * 2);
        blocks.push({ key, items, show, height: heights.get(key) ?? items.length * estimate });
        index += items.length;
      }
      return { ...group, blocks };
    });
  });
  return { windowed, vTaskBlock, visible };
}

export function useTaskWindow(groups: Ref<TaskItemGroup[]>, panel: Ref<HTMLElement | undefined>) {
  const { windowed, vTaskBlock, visible } = useBlockWindow(groups, 48);
  async function revealTask(key: string) {
    for (const group of windowed.value) {
      const block = group.blocks.find((part) => part.items.some((item) => item.key === key));
      if (!block) continue;
      if (!block.show) {
        visible.add(block.key);
        await nextTick();
      }
      return panel.value?.querySelector<HTMLButtonElement>(
        '.todo-task-body[data-task-key="' + CSS.escape(key) + '"]',
      );
    }
  }
  return { windowed, revealTask, vTaskBlock };
}
