/** localStorage / sessionStorage that never throws (private mode, blocked storage). */
export const ls = {
  get(k: string): string | null {
    try {
      return localStorage.getItem(k);
    } catch {
      return null;
    }
  },
  set(k: string, v: string) {
    try {
      localStorage.setItem(k, v);
    } catch {
      /* ignore */
    }
  },
};
export const ss = {
  get(k: string): string | null {
    try {
      return sessionStorage.getItem(k);
    } catch {
      return null;
    }
  },
  set(k: string, v: string) {
    try {
      sessionStorage.setItem(k, v);
    } catch {
      /* ignore */
    }
  },
};

export const uid = () => crypto.randomUUID();

function stableId(store: typeof ls, key: string) {
  let v = store.get(key);
  if (!v) {
    v = uid();
    store.set(key, v);
  }
  return v;
}

/**
 * Per-browser random id, sent as a rate-limit FRICTION signal only. It is a
 * random value with no meaning, regenerated if site data is cleared. The
 * server only ever stores a one-way hash of it, per 3-hour window.
 */
export const browserId = () => stableId(ls, 'jobstead.client');
/** Per-tab id; fallback signal if localStorage is unavailable. */
export const sessionId = () => stableId(ss, 'jobstead.session');
