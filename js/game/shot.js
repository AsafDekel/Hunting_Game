// Charge-and-swipe shooting model (pure: no DOM, no clock, randomness injected). Numbers: docs/03-game-design.md §2.

/** Power 0..1 after holding still for heldMs. */
export function powerAt(heldMs, cfg) {
  return Math.max(0, Math.min(1, heldMs / cfg.chargeMs));
}

/** Aim marker: the screen centre moved by gain × finger travel, kept 8 px inside the screen. */
export function aimPoint(center, downPt, nowPt, cfg, size) {
  const x = center.x + (nowPt.x - downPt.x) * cfg.aimGain;
  const y = center.y + (nowPt.y - downPt.y) * cfg.aimGain;
  return { x: Math.max(8, Math.min(size.w - 8, x)), y: Math.max(8, Math.min(size.h - 8, y)) };
}

/** How far the marker is from the centre: 0 at the centre, 1 at half the screen width. */
export function offsetOf(aim, center, size) {
  return Math.hypot(aim.x - center.x, aim.y - center.y) / (size.w / 2);
}

/** Radius (px) of the circle the bullet lands in. Full power far from the centre is inaccurate. */
export function spreadPx(power, offset, size, cfg) {
  return cfg.spreadBasePx + cfg.spreadK * power * offset * (size.w / 2);
}

/** A uniform random point inside the spread circle. rnd: () => [0, 1). */
export function impactPoint(aim, spread, rnd) {
  const r = spread * Math.sqrt(rnd()), a = rnd() * Math.PI * 2;
  return { x: aim.x + Math.cos(a) * r, y: aim.y + Math.sin(a) * r };
}

/** Damage of a hit: weak shots do half. */
export function damageFor(power, cfg) {
  return power < cfg.weakBelow ? 0.5 : 1;
}

export function quality(power, cfg) {
  if (power < cfg.minPower) return "dud";
  if (power < cfg.weakBelow) return "weak";
  if (power >= cfg.perfectFrom) return "perfect";
  return "normal";
}
