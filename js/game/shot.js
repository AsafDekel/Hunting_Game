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

/** The last sample at or before time t (the finger's position then). */
function indexAt(samples, t) {
  let i = samples.length - 1;
  while (i > 0 && samples[i].t > t) i--;
  return i;
}

const dist = (a, b) => Math.hypot(a.x - b.x, a.y - b.y);

/**
 * The line exactly where the finger drew it (v24, owner: it starts where the finger started to move, not at the
 * screen centre), kept 8 px inside the screen and smoothed.
 */
export function linePath(points, size) {
  let p = points.map(q => ({ x: Math.max(8, Math.min(size.w - 8, q.x)), y: Math.max(8, Math.min(size.h - 8, q.y)) }));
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

/** Damage of a hit in health points: grows with power; full power = fullPowerHp (a quarter of a top player's health). */
export function damageFor(power, cfg) {
  return Math.max(0, Math.min(1, power)) * cfg.fullPowerHp;
}

export function quality(power, cfg) {
  if (power < cfg.minPower) return "dud";
  if (power >= cfg.perfectFrom) return "perfect";
  return "normal";
}
