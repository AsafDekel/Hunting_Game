import "./_setup.mjs";
import test from "node:test";
import assert from "node:assert/strict";
import * as THREE from "../../../vendor/three.bundle.js";
import { CONFIG } from "../../../js/config.js";
import { fitScan } from "../../../js/scene/depth-fit.js";
import { View } from "../../../js/scene/view.js";
import { box } from "./_room.mjs";

// A synthetic depth image: floor, a wall 5 m ahead, a sofa at 2.5 m; the "model" output is a*(1/z)+b with unknown a, b.
function synth(view, w, h, boxes, wallDist = 5) {
  const s = new Float32Array(w * h), truth = new Float32Array(w * h), isFloor = new Uint8Array(w * h);
  const fwd = new THREE.Vector3(0, 0, -1).applyQuaternion(view.q);
  const ray = new THREE.Ray(), hit = new THREE.Vector3();
  for (let y = 0; y < h; y++) for (let x = 0; x < w; x++) {
    const d = view.dirOf(x + 0.5, y + 0.5);
    ray.set(view.pos, d);
    let t = Infinity, floor = false;
    if (d.y < -1e-3) { t = view.pos.y / -d.y; floor = true; }
    if (d.z < -1e-3) { const tw = wallDist / -d.z; if (tw < t) { t = tw; floor = false; } }
    for (const b of boxes) if (ray.intersectBox(b, hit)) { const tb = hit.distanceTo(view.pos); if (tb < t) { t = tb; floor = false; } }
    const z = t * d.dot(fwd);
    truth[y * w + x] = z;
    isFloor[y * w + x] = floor ? 1 : 0;
    s[y * w + x] = 3.0 * (1 / z) + 0.4; // unknown scale and shift
  }
  return { s, truth, isFloor };
}

test("floor fit recovers meters and the floor", () => {
  const w = 63, h = 112;
  const q = new THREE.Quaternion().setFromEuler(new THREE.Euler(-0.25, 0, 0, "YXZ"));
  const view = new View(new THREE.Vector3(0, 1.4, 0), q, CONFIG.cameraVfovDeg, 9 / 16, w, h);
  const { s, truth, isFloor } = synth(view, w, h, [box({ dist: 2.5, w: 2, h: 0.85, d: 0.9 })]);
  let seed = 1;
  const rnd = () => ((seed = (seed * 16807) % 2147483647) / 2147483647);
  const scan = fitScan(s, w, h, view, { ...CONFIG.scan, minCandidates: 50 }, rnd);
  assert.ok(scan, "fit failed");
  let err = [], floorHit = 0, floorN = 0;
  for (let i = 0; i < w * h; i++) {
    if (truth[i] < 12) err.push(Math.abs(scan.Z[i] - truth[i]) / truth[i]);
    if (isFloor[i]) { floorN++; if (scan.floor[i]) floorHit++; }
  }
  err.sort((p, r) => p - r);
  assert.ok(err[err.length >> 1] < 0.05, `median error ${err[err.length >> 1]}`);
  assert.ok(floorHit / floorN > 0.8, `floor found ${floorHit / floorN}`);
  // horizontal distance to the sofa front (a point on its front face)
  const p = view.project(new THREE.Vector3(0, 0.5, -2.5));
  const d = scan.distAlong(view.dirOf(p.x, p.y));
  assert.ok(d > 2.3 && d < 2.8, `sofa distance ${d}`);
});

test("a table top filling the bottom of the frame is not taken for the floor", () => {
  const w = 63, h = 112;
  const q = new THREE.Quaternion().setFromEuler(new THREE.Euler(-0.5, 0, 0, "YXZ"));
  const view = new View(new THREE.Vector3(0, 1.4, 0), q, CONFIG.cameraVfovDeg, 9 / 16, w, h);
  const table = box({ dist: 0.3, w: 3, h: 0.75, d: 1.6 });
  const { s } = synth(view, w, h, [table]);
  let seed = 7;
  const rnd = () => ((seed = (seed * 16807) % 2147483647) / 2147483647);
  // the table's silhouette is known (excluded); what is left of the floor is not at the bottom
  const inTable = (x, y) => { const r = new THREE.Ray(view.pos, view.dirOf(x, y)); return r.intersectsBox(table); };
  assert.equal(fitScan(s, w, h, view, { ...CONFIG.scan, minCandidates: 50 }, rnd, 0, inTable), null);
});

test("props and crates only on floor the depth scan confirmed, with room behind", async () => {
  const { SceneModel } = await import("../../../js/scene/scene-model.js");
  const { makeView, THINGS } = await import("./_room.mjs");
  const screen = makeView({ pitchDeg: -20 });
  const run = wallDist => {
    const w = 63, h = 112;
    const view = new View(screen.pos, screen.q, CONFIG.cameraVfovDeg, 9 / 16, w, h);
    const { s } = synth(view, w, h, [], wallDist);
    let seed = 3;
    const rnd = () => ((seed = (seed * 16807) % 2147483647) / 2147483647);
    const scan = fitScan(s, w, h, view, { ...CONFIG.scan, minCandidates: 50 }, rnd, 500);
    const sm = new SceneModel(CONFIG);
    sm.addScan(scan);
    const prop = { botY: 0, topY: 0.4, height: 0.4, radius: 0.25, hover: false };
    let spot = null;
    for (let i = 0; i < 6 && !spot; i++) spot = sm.requestSpot(prop, screen, 1000, { openOnly: true, allowOpen: true });
    return { sm, spot };
  };
  const open = run(6);
  assert.ok(open.spot, "refused: " + open.sm.lastRefusal);
  assert.ok(open.spot.dist >= CONFIG.spot.openMinDist && open.spot.dist < 5.5);
  // a wall 1.6 m away: no floor far enough
  const tight = run(1.6);
  assert.equal(tight.spot, null);
  void THINGS;
});
