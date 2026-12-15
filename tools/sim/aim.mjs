// Skilled-player simulation for the back-and-forth aim line (docs/03-game-design.md §2).
// The player slides in the right direction (angle error σ 3°) and lets go when the line's tip should be on the
// target, with human timing noise σ ms (2nd argument). Prints hit rates by power and target distance from the
// centre, for hit radius 25 px (a monster's body) and 15 px (a head).
// Run from tools/sim: node aim.mjs ['{"sweepFastMs":260}'] [50]
import { sweepLength, sweepHalfMs, reachFor, spreadPx, offsetOf } from "../../js/game/shot.js";
import { CONFIG } from "../../js/config.js";

let seed = 1;
const rnd = () => (seed = (seed * 16807) % 2147483647) / 2147483647;
const gauss = () => Math.sqrt(-2 * Math.log(rnd() + 1e-12)) * Math.cos(2 * Math.PI * rnd());
const size = { w: 390, h: 844 }, C = { x: 195, y: 422 };

function trial(cfg, power, dist, sigT, hitR) {
  const reach = reachFor(power, cfg);
  if (dist > reach) return false;                        // too weak to get there
  const half = sweepHalfMs(power, cfg);
  const ideal = half * dist / reach;                     // first time the tip reaches the target
  const t = ideal + gauss() * sigT;
  if (t > cfg.aimMs) return false;
  const len = sweepLength(t, power, cfg);
  const ang = gauss() * (3 * Math.PI / 180);
  const x = C.x + Math.cos(ang) * len, y = C.y + Math.sin(ang) * len;
  const sp = spreadPx(power, offsetOf({ x, y }, C, size), size, cfg);
  const r = sp * Math.sqrt(rnd()), a = rnd() * Math.PI * 2;
  return Math.hypot(x + Math.cos(a) * r - (C.x + dist), y + Math.sin(a) * r - C.y) < hitR;
}

const cfg = { ...CONFIG.shot, ...JSON.parse(process.argv[2] || "{}") };
const sigT = Number(process.argv[3] || 50);
for (const hitR of [25, 15]) {
  const out = [];
  for (const p of [1, 0.7, 0.45]) for (const d of [30, 90, 160]) {
    let k = 0; for (let i = 0; i < 4000; i++) k += trial(cfg, p, d, sigT, hitR);
    out.push(`p${p} d${d}: ${(k / 40).toFixed(0)}%`);
  }
  console.log(`σt ${sigT} ms, hit radius ${hitR}px\n  ` + out.join(" | "));
}
