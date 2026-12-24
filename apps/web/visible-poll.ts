/**
 * For background status reads only. Saves, reminder delivery and running jobs
 * keep their own lifecycles. A missed interval never queues another request.
 */
export function startVisiblePoll(
  read: () => Promise<unknown> | void,
  interval: number,
  immediate = true,
) {
  let timer: ReturnType<typeof setInterval> | undefined;
  let pending = false;
  function available() {
    return !document.hidden && navigator.onLine !== false;
  }
  async function tick() {
    if (pending || !available()) return;
    pending = true;
    try {
      await read();
    } finally {
      pending = false;
    }
  }
  function pause() {
    if (timer !== undefined) clearInterval(timer);
    timer = undefined;
  }
  function resume(runNow: boolean) {
    if (!available()) return pause();
    if (timer !== undefined) return;
    timer = setInterval(tick, interval);
    if (runNow) void tick();
  }
  const sync = () => resume(true);
  document.addEventListener('visibilitychange', sync);
  window.addEventListener('offline', pause);
  window.addEventListener('online', sync);
  resume(immediate);
  return () => {
    pause();
    document.removeEventListener('visibilitychange', sync);
    window.removeEventListener('offline', pause);
    window.removeEventListener('online', sync);
  };
}
