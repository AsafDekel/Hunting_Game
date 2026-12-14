// Shared test helpers: a memory localStorage and a controllable clock.
export function memoryStorage() {
  const m = new Map();
  return { getItem: k => (m.has(k) ? m.get(k) : null), setItem: (k, v) => m.set(k, String(v)), removeItem: k => m.delete(k), clear: () => m.clear() };
}
globalThis.localStorage = memoryStorage();
export const clock = { now: 1_700_000_000_000 };
export function useFakeClock() { Date.now = () => clock.now; }
