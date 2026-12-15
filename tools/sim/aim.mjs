// Skilled-player simulation for the drawn line (docs/03-game-design.md §2).
// The player draws a line whose end misses the target's centre by σ 10 px, and lifts when the light reaches the red
// dot, with human timing noise σ ms (2nd argument). Prints hit rates by power, for hit radius 25 px (a monster's
// body) and 15 px (a head). Run from tools/sim: node aim.mjs ['{"fillFastMs":500}'] [50]
import { fillMs, timingOf } from "../../js/game/shot.js";
import { CONFIG } from "../../js/config.js";

let seed = 1;
const rnd = () => (seed = (seed * 16807) % 2147483647) / 2147483647;
const gauss = () => Math.sqrt(-2 * Math.log(rnd() + 1e-12)) * Math.cos(2 * Math.PI * rnd());

const cfg = { ...CONFIG.shot, ...JSON.parse(process.argv[2] || "{}") };
const sigT = Number(process.argv[3] || 50), N = 20000;
for (const hitR of [25, 15]) {
  const out = [];
  for (const p of [1, 0.7, 0.45]) {
    let k = 0;
    for (let i = 0; i < N; i++) k += timingOf(fillMs(p, cfg) + gauss() * sigT, p, cfg) === "hit" && Math.hypot(gauss() * 10, gauss() * 10) < hitR;
    out.push(`p${p}: ${(k / N * 100).toFixed(0)}%`);
  }
  console.log(`σt ${sigT} ms, hit radius ${hitR}px: ` + out.join(" | "));
}
