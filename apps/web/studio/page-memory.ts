// Account and binding are both part of the server-issued studio scope.
// Browser storage can be unavailable or full. Callers keep their leave guard in that case.
export function pageMemory(scope: string | undefined, page: string, item = '') {
  const key = 'dooknow.studio.tab.v1:' + JSON.stringify([scope, page, item]);
  return {
    read() {
      if (!scope) return;
      try {
        return sessionStorage.getItem(key) ?? undefined;
      } catch {
        return;
      }
    },
    write(value?: string) {
      if (!scope) return false;
      try {
        if (value === undefined) sessionStorage.removeItem(key);
        else sessionStorage.setItem(key, value);
        return true;
      } catch {
        return false;
      }
    },
  };
}
