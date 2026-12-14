// Mana and spells. Adding a spell = a config entry in CONFIG.spells plus its effect where it matters.
// Numbers: docs/03-game-design.md §6.

/** Mana that refills by wall clock (+1 per regenMs, also while the app is closed), saved in localStorage. */
export class ManaPool {
  constructor(cfg, pid, storage = globalThis.localStorage, now = Date.now()) {
    this.cfg = cfg.mana;
    this.key = `facetag:mana:${pid}`;
    this.storage = storage;
    this.max = 0;
    let saved = null;
    try { saved = JSON.parse(storage?.getItem(this.key) || "null"); } catch {}
    this.base = saved?.value ?? 0;      // mana at time "at"
    this.at = saved?.at ?? now;
  }

  value(now = Date.now()) {
    return Math.min(this.max, this._raw(now));
  }

  _raw(now) {
    return this.base + Math.floor(Math.max(0, now - this.at) / this.cfg.regenMs);
  }

  _set(v, now) {
    // keep the part of the current regen interval already earned
    const carry = this.value(now) < this.max ? (Math.max(0, now - this.at) % this.cfg.regenMs) : 0;
    this.base = Math.max(0, Math.min(this.max, v));
    this.at = now - carry;
    try { this.storage?.setItem(this.key, JSON.stringify({ value: this.base, at: this.at })); } catch {}
  }

  /** New maximum (level changed). The current value is kept, capped. */
  setMax(max, now = Date.now()) {
    const v = this._raw(now); // what accrued so far, capped by the new maximum below
    this.max = max;
    this._set(Math.min(v, max), now);
  }

  spend(n, now = Date.now()) {
    const v = this.value(now);
    if (v < n) return false;
    this._set(v - n, now);
    return true;
  }

  refill(now = Date.now()) { this._set(this.max, now); }
}

/**
 * Can this spell be cast now? state: { level, mana (number), dead, spells: { [id]: { activeUntil, cooldownUntil } } }.
 * → { ok, reason: "level" | "mana" | "cooldown" | "active" | "dead" | null, missing (mana) , wait (ms) }
 */
export function canCast(id, state, now, cfg) {
  const s = cfg.spells[id];
  const st = state.spells?.[id] || {};
  if (state.level < s.level) return { ok: false, reason: "level" };
  if (state.dead) return { ok: false, reason: "dead" };
  if ((st.activeUntil || 0) > now) return { ok: false, reason: "active", wait: st.activeUntil - now };
  if ((st.cooldownUntil || 0) > now) return { ok: false, reason: "cooldown", wait: st.cooldownUntil - now };
  if (state.mana < s.cost) return { ok: false, reason: "mana", missing: s.cost - state.mana };
  return { ok: true, reason: null };
}

/** The spell's new timing after a cast (the caller spends the mana). */
export function cast(id, now, cfg) {
  const s = cfg.spells[id];
  return { activeUntil: now + s.durationMs, cooldownUntil: now + s.cooldownMs };
}

export function isActive(spells, id, now) {
  return (spells?.[id]?.activeUntil || 0) > now;
}
