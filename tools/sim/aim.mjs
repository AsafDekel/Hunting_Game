// Skilled-player simulation for the drawn line (docs/03-game-design.md §2, v23).
// The player puts the red dot on the target (misses its centre by σ 10 px) and lifts a planned moment before the
// light reaches the dot, with human timing noise σ ms (2nd argument). The chance to miss is then 2.5 × the part of
// the line still dark (sure miss if the light got there first). The planned moment is the best one for that power.
// Prints hit rates by power for hit radius 25 px (a monster's body) and 15 px (a head).
// Run from tools/sim: node aim.mjs ['{"fillFastMs":500}'] [50]
import { fillMs, missChance } from "../../js/game/shot.js";
import { CONFIG } from "../../js/config.js";

let seed = 1;
const rnd = () => (seed = (seed * 16807) % 2147483647) / 2147483647;
const gauss = () => Math.sqrt(-2 * Math.log(rnd() + 1e-12)) * Math.cos(2 * Math.PI * rnd());

const cfg = { ...CONFIG.shot, ...JSON.parse(process.argv[2] || "{}") };
const sigT = Number(process.argv[3] || 50), N = 6000;
const rate = (p, plan, hitR) => {
  let k = 0;
  for (let i = 0; i < N; i++) {
    const fill = (fillMs(p, cfg) * plan + gauss() * sigT) / fillMs(p, cfg);
    if (Math.hypot(gauss() * 10, gauss() * 10) < hitR && rnd() >= missChance(fill, cfg)) k++;
  }
  return k / N;
};
for (const hitR of [25, 15]) {
  const out = [];
  for (const p of [1, 0.7, 0.45]) {
    let best = { r: 0, plan: 0 };
    for (let plan = 0.6; plan <= 1.0001; plan += 0.01) { const r = rate(p, plan, hitR); if (r > best.r) best = { r, plan }; }
    out.push(`p${p}: ${(best.r * 100).toFixed(0)}% (lift at ${(best.plan * 100).toFixed(0)}%)`);
  }
  console.log(`σt ${sigT} ms, hit radius ${hitR}px: ` + out.join(" | "));
}
