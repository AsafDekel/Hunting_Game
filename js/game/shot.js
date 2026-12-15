// Charge-and-swipe shooting model (pure: no DOM, no clock, randomness injected). Numbers: docs/03-game-design.md §2.

/** Power 0..1 after holding still for heldMs. */
export function powerAt(heldMs, cfg) {
  return Math.max(0, Math.min(1, heldMs / cfg.chargeMs));
}

/** How far from the centre a shot of this power can reach (px): weak shots do not get to far targets. */
export function reachFor(power, cfg) {
  return cfg.reachMinPx + (cfg.reachMaxPx - cfg.reachMinPx) * power;
}

/** Time (ms) the aim line takes to grow from the centre to full reach (and the same to shrink back). Stronger = faster. */
export function sweepHalfMs(power, cfg) {
  return cfg.sweepSlowMs - (cfg.sweepSlowMs - cfg.sweepFastMs) * power;
}

/**
 * The aim line "charges" back and forth (v21, owner 15 Dec): after the slide starts, its length goes
 * 0 → reach → 0 → reach … The shot lands at the tip when the finger lets go. t: ms since the slide started.
 */
export function sweepLength(tMs, power, cfg) {
  const half = sweepHalfMs(power, cfg), reach = reachFor(power, cfg);
  const ph = (Math.max(0, tMs) / half) % 2;
  return reach * (ph <= 1 ? ph : 2 - ph);
}

/** Direction of the slide (unit vector from where the finger pressed to where it is now), or null if it has not moved. */
export function slideDir(downPt, nowPt) {
  const dx = nowPt.x - downPt.x, dy = nowPt.y - downPt.y, d = Math.hypot(dx, dy);
  return d < 1 ? null : { x: dx / d, y: dy / d };
}

/** The tip of the aim line: from the centre along dir, len px long, kept 8 px inside the screen. */
export function aimAlong(center, dir, len, size) {
  return { x: Math.max(8, Math.min(size.w - 8, center.x + dir.x * len)), y: Math.max(8, Math.min(size.h - 8, center.y + dir.y * len)) };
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
