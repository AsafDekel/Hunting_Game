// Charge-and-swipe shooting model (pure: no DOM, no clock, randomness injected). Numbers: docs/03-game-design.md §2.

/** Power 0..1 after holding still for heldMs. */
export function powerAt(heldMs, cfg) {
  return Math.max(0, Math.min(1, heldMs / cfg.chargeMs));
}

/** How far the circle is pushed per pixel of finger travel: weak shots move it less (they cannot reach far). */
export function aimGainFor(power, cfg) {
  return cfg.aimGainMin + (cfg.aimGainMax - cfg.aimGainMin) * power;
}

/** How far from the centre a shot of this power can reach (px): weak shots do not get to far targets. */
export function reachFor(power, cfg) {
  return cfg.reachMinPx + (cfg.reachMaxPx - cfg.reachMinPx) * power;
}

/** Where the finger is sending the shot: the screen centre moved by gain(power) × finger travel, at most reach(power) away, inside the screen. */
export function aimPoint(center, downPt, nowPt, cfg, size, power = 1) {
  const g = aimGainFor(power, cfg);
  let dx = (nowPt.x - downPt.x) * g, dy = (nowPt.y - downPt.y) * g;
  const d = Math.hypot(dx, dy), reach = reachFor(power, cfg);
  if (d > reach) { dx *= reach / d; dy *= reach / d; }
  return { x: Math.max(8, Math.min(size.w - 8, center.x + dx)), y: Math.max(8, Math.min(size.h - 8, center.y + dy)) };
}

/** The push the shot gets when the slide starts (px/s, along the slide): it swings past the target and back. */
export function glideKickFor(power, cfg) {
  return cfg.glideKick * (0.5 + 0.5 * power);
}

/** Damping of the sliding circle: 1 = stops exactly where the finger sends it, lower = slides past and swings. */
export function glideDamping(power, cfg) {
  const q = 1 - power;                     // squared: only clearly weak shots settle down
  return cfg.glideDampMin + (cfg.glideDampMax - cfg.glideDampMin) * q * q;
}

/**
 * The circle slides toward the target like a weight on a spring: g = { x, y, vx, vy }. Strong shots are
 * damped less, so the circle overshoots and swings ("out of control"). Fixed sub-steps: same result at any frame rate.
 */
export function glideStep(g, target, dtMs, power, cfg) {
  const w = cfg.glideOmega, z = glideDamping(power, cfg);
  let { x, y, vx, vy } = g;
  for (let left = Math.min(dtMs, 1000); left > 0; left -= 8) {
    const h = Math.min(8, left) / 1000;
    vx += (w * w * (target.x - x) - 2 * z * w * vx) * h;
    vy += (w * w * (target.y - y) - 2 * z * w * vy) * h;
    x += vx * h; y += vy * h;
  }
  return { x, y, vx, vy };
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
