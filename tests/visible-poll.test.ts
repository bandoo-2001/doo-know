import { afterEach, beforeEach, expect, it, vi } from 'vitest';
import { startVisiblePoll } from '../apps/web/visible-poll';

beforeEach(() => {
  vi.useFakeTimers();
  vi.stubGlobal('document', Object.assign(new EventTarget(), { hidden: false }));
  vi.stubGlobal('window', new EventTarget());
  vi.stubGlobal('navigator', { onLine: true });
});
afterEach(() => {
  vi.useRealTimers();
  vi.unstubAllGlobals();
});

function hide(hidden: boolean) {
  Object.assign(document, { hidden });
  document.dispatchEvent(new Event('visibilitychange'));
}
it('pauses while hidden or offline, resumes once and cleans up after navigation', async () => {
  const read = vi.fn();
  const stop = startVisiblePoll(read, 5000);
  expect(read).toHaveBeenCalledTimes(1);
  await vi.advanceTimersByTimeAsync(10000);
  hide(true);
  await vi.advanceTimersByTimeAsync(60000);
  expect(read).toHaveBeenCalledTimes(3);
  Object.assign(navigator, { onLine: false });
  window.dispatchEvent(new Event('offline'));
  hide(false);
  await vi.advanceTimersByTimeAsync(60000);
  expect(read).toHaveBeenCalledTimes(3);
  Object.assign(navigator, { onLine: true });
  window.dispatchEvent(new Event('online'));
  hide(false);
  expect(read).toHaveBeenCalledTimes(4);
  stop();
  hide(true);
  hide(false);
  await vi.advanceTimersByTimeAsync(60000);
  expect(read).toHaveBeenCalledTimes(4);
  expect(vi.getTimerCount()).toBe(0);
});
it('does not stack slow reads and honors a separate initial read', async () => {
  let finish!: () => void;
  const read = vi.fn(
    () =>
      new Promise<void>((resolve) => {
        finish = resolve;
      }),
  );
  const stop = startVisiblePoll(read, 1000, false);
  expect(read).not.toHaveBeenCalled();
  await vi.advanceTimersByTimeAsync(60000);
  hide(true);
  hide(false);
  expect(read).toHaveBeenCalledTimes(1);
  finish();
  await vi.advanceTimersByTimeAsync(1000);
  expect(read).toHaveBeenCalledTimes(2);
  finish();
  stop();
});
