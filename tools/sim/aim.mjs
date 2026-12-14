// Skilled-player simulation for the hidden swinging aim (docs/03-game-design.md §2).
// A player who has learned the best moment to let go, with human timing noise (σ ms, 2nd argument),
// finger landing error 5 px + 6%. Prints hit rates by power and target distance from the centre (hit radius 25 px).
// Run from tools/sim: node aim.mjs ['{"glideKick":900}'] [50]
import { glideStep, aimGainFor, spreadPx, offsetOf } from "../../js/game/shot.js";
import { CONFIG } from "../../js/config.js";
let seed = 1; const rnd = () => (seed = (seed * 16807) % 2147483647) / 2147483647;
const gauss = () => Math.sqrt(-2 * Math.log(rnd() + 1e-12)) * Math.cos(2 * Math.PI * rnd());
const size = { w: 390, h: 844 }, C = { x: 195, y: 422 };
export function trial(cfg, power, dist, tRel, sigT, hitR = 25) {
  const ang = rnd() * Math.PI * 2, T = { x: C.x + Math.cos(ang) * dist, y: C.y + Math.sin(ang) * dist };
  const g = aimGainFor(power, cfg);
  const fingerErr = 5 + 0.06 * dist / g;              // finger lands with this much error (px of finger travel)
  const D = { x: (T.x - C.x) / g + gauss() * fingerErr, y: (T.y - C.y) / g + gauss() * fingerErr };
  const moveMs = 110 + rnd() * 60;
  const dl = Math.hypot(D.x, D.y) || 1, k0 = (cfg.glideKick || 0) * (0.5 + 0.5 * power);
  let gl = { x: C.x, y: C.y, vx: D.x / dl * k0, vy: D.y / dl * k0 };
  const release = Math.max(30, tRel + gauss() * sigT);
  if (release > cfg.aimMs) return false; // held too long: the shot fizzles
  for (let t = 0; t < release; t += 8) {
    const f = Math.min(1, t / moveMs), e = 1 - (1 - f) * (1 - f);
    const tgt = { x: C.x + D.x * g * e, y: C.y + D.y * g * e };
    gl = glideStep(gl, tgt, 8, power, cfg);
  }
  const sp = spreadPx(power, offsetOf(gl, C, size), size, cfg);
  const r = sp * Math.sqrt(rnd()), a = rnd() * Math.PI * 2;
  const hx = gl.x + Math.cos(a) * r, hy = gl.y + Math.sin(a) * r;
  return Math.hypot(hx - T.x, hy - T.y) < hitR;
}
export function rate(cfg, power, dist, sigT, n = 3000) {
  // a player who has learned the best moment to let go (for this power), with human timing noise
  let best = { t: 0, r: 0 };
  for (let t = 100; t <= cfg.aimMs; t += 25) {
    let k = 0; for (let i = 0; i < 600; i++) k += trial(cfg, power, dist, t, sigT);
    if (k / 600 > best.r) best = { t, r: k / 600 };
  }
  let k = 0; for (let i = 0; i < n; i++) k += trial(cfg, power, dist, best.t, sigT);
  return { r: k / n, t: best.t };
}
const cfg = { ...CONFIG.shot, ...JSON.parse(process.argv[2] || "{}") };
const sigT = Number(process.argv[3] || 60);
const out = [];
for (const p of [1, 0.7, 0.45]) for (const d of [30, 90, 160]) { const r = rate(cfg, p, d, sigT); out.push(`p${p} d${d}: ${(r.r * 100).toFixed(0)}% @${r.t}ms`); }
console.log(JSON.stringify(process.argv[2] || "current"), "σt", sigT, "\n " + out.join(" | "));
