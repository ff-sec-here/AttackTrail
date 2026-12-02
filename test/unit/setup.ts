// Minimal chrome.* stub for unit tests (injected into every test bundle).
const store: Record<string, unknown> = {};
const permissions = new Set<string>();

(globalThis as unknown as { chrome: unknown }).chrome = {
  storage: {
    local: {
      async get(key: string | string[]) {
        const keys = Array.isArray(key) ? key : [key];
        return Object.fromEntries(keys.filter((k) => k in store).map((k) => [k, structuredClone(store[k])]));
      },
      async set(items: Record<string, unknown>) {
        for (const [k, v] of Object.entries(items)) store[k] = structuredClone(v);
      },
      async remove(key: string) {
        delete store[key];
      },
    },
  },
  permissions: {
    async contains(p: { permissions?: string[] }) {
      return (p.permissions ?? []).every((x) => permissions.has(x));
    },
  },
  runtime: { id: 'testextensionid', lastError: undefined },
  __test: { store, permissions },
};
export {};
