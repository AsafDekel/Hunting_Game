// Charge-and-swipe shooting model (pure: no DOM, no clock, randomness injected). Numbers: docs/03-game-design.md §2.

/** Power 0..1 after holding still for heldMs. */
export function powerAt(heldMs, cfg) {
  return Math.max(0, Math.min(1, heldMs / cfg.chargeMs));
}

/**
 * A deliberate move of the finger: it got lockPx away from where it was lockWindowMs ago. Returns the index of the
 * first sample of that move (the charge ended there), or -1. A resting finger's jitter and slow creep never count.
 * samples: [{x, y, t}] in time order (the finger is still between samples).
 */
export function moveStart(samples, now, cfg) {
  const last = samples[samples.length - 1];
  const i0 = indexAt(samples, now - cfg.lockWindowMs), ref = samples[i0];
  if (dist(ref, last) < cfg.lockPx) return -1;
  let i = samples.length - 1;
  while (i > i0 + 1 && dist(ref, samples[i - 1]) > cfg.startPx) i--;
  return i;
}

/** True when the finger has (almost) not moved for settleMs: the line is finished. */
export function hasSettled(samples, now, cfg) {
  const last = samples[samples.length - 1];
  for (let i = indexAt(samples, now - cfg.settleMs); i < samples.length; i++) {
    if (samples[i].t > now - cfg.settleMs && i === 0) return false; // not enough history yet
    if (dist(samples[i], last) > cfg.settlePx) return false;
  }
  return true;
}

/** The last sample at or before time t (the finger's position then). */
function indexAt(samples, t) {
  let i = samples.length - 1;
  while (i > 0 && samples[i].t > t) i--;
  return i;
}

const dist = (a, b) => Math.hypot(a.x - b.x, a.y - b.y);

/** The finger's path moved so that it starts at the screen centre, kept 8 px inside the screen and smoothed. */
export function linePath(points, center, size) {
  const o = points[0];
  let p = points.map(q => ({
    x: Math.max(8, Math.min(size.w - 8, center.x + q.x - o.x)),
    y: Math.max(8, Math.min(size.h - 8, center.y + q.y - o.y))
  }));
  for (let round = 0; round < 2 && p.length > 2; round++) { // Chaikin corner cutting; both ends stay exactly in place
    const n = [p[0]];
    for (let i = 0; i < p.length - 1; i++) {
      const a = p[i], b = p[i + 1];
      n.push({ x: a.x * 0.75 + b.x * 0.25, y: a.y * 0.75 + b.y * 0.25 }, { x: a.x * 0.25 + b.x * 0.75, y: a.y * 0.25 + b.y * 0.75 });
    }
    n.push(p[p.length - 1]);
    p = n;
  }
  return p;
}

export function pathLength(path) {
  let l = 0;
  for (let i = 1; i < path.length; i++) l += dist(path[i - 1], path[i]);
  return l;
}

/** The first part of a path, f (0..1) of its length. */
export function pathPart(path, f) {
  let left = pathLength(path) * Math.max(0, Math.min(1, f));
  const out = [path[0]];
  for (let i = 1; i < path.length; i++) {
    const d = dist(path[i - 1], path[i]);
    if (d >= left) {
      const k = d ? left / d : 0;
      out.push({ x: path[i - 1].x + (path[i].x - path[i - 1].x) * k, y: path[i - 1].y + (path[i].y - path[i - 1].y) * k });
      break;
    }
    out.push(path[i]);
    left -= d;
  }
  return out;
}

/** Time (ms) the light takes to fill the whole line, whatever its length. Stronger = faster. */
export function fillMs(power, cfg) {
  return cfg.fillSlowMs - (cfg.fillSlowMs - cfg.fillFastMs) * power;
}

/**
 * Where a badly timed shot goes: a random point on a random side of the screen, never close to the intended
 * direction. Below shortBelow power the beam dies part of the way there. rnd: () => [0, 1).
 */
export function wildEnd(from, intended, power, size, cfg, rnd) {
  const want = Math.atan2(intended.y - from.y, intended.x - from.x);
  const turn = p => Math.abs(Math.atan2(Math.sin(Math.atan2(p.y - from.y, p.x - from.x) - want), Math.cos(Math.atan2(p.y - from.y, p.x - from.x) - want)));
  let best = null;
  for (let i = 0; i < 24; i++) {
    const side = Math.floor(rnd() * 4), k = 0.05 + rnd() * 0.9;
    const p = side === 0 ? { x: size.w * k, y: 0 } : side === 1 ? { x: size.w, y: size.h * k } : side === 2 ? { x: size.w * k, y: size.h } : { x: 0, y: size.h * k };
    if (!best || turn(p) > turn(best)) best = p;
    if (turn(p) >= cfg.wildMinTurnDeg * Math.PI / 180) { best = p; break; }
  }
  const f = power < cfg.shortBelow ? cfg.shortPart : 1;
  return { x: from.x + (best.x - from.x) * f, y: from.y + (best.y - from.y) * f };
}

/**
 * Chance (0..1) that a shot misses, from how much of the line was lit when the finger lifted (v23, owner 15 Dec):
 * 2.5 × the part still dark. Lifting in the last 10% before the red dot = up to 25%, at 20% = 50%, 40% or more
 * still dark = a sure miss. The light reaching the red dot before the finger lifts = a sure miss too.
 */
export function missChance(fill, cfg) {
  if (fill >= 1) return 1;
  return Math.min(1, cfg.missPerDark * (1 - Math.max(0, fill)));
}

/** Damage of a hit in health points: grows with power; full power = fullPowerHp (a quarter of a top player's health). */
export function damageFor(power, cfg) {
  return Math.max(0, Math.min(1, power)) * cfg.fullPowerHp;
}

export function quality(power, cfg) {
  if (power < cfg.minPower) return "dud";
  if (power >= cfg.perfectFrom) return "perfect";
  return "normal";
}
