import "./_setup.mjs";
import test from "node:test";
import assert from "node:assert/strict";
import { CONFIG } from "../../../js/config.js";
import * as THREE from "../../../vendor/three.bundle.js";
import { SceneModel, furnitureDistance, FURNITURE } from "../../../js/scene/scene-model.js";
import { topContour, flatRuns } from "../../../js/scene/placement.js";
import { makeView, box, silhouette, THINGS } from "./_room.mjs";

const sofa = () => box({ dist: 2.5, w: 2.0, h: 0.85, d: 0.9 });
const seen = (sm, view, furniture, times = 3) => { for (let i = 0; i < times; i++) sm.ingest({ furniture }, view, 1000 + i * 500); };

test("distance of a sofa from where it meets the floor", () => {
  const view = makeView();
  const s = silhouette(view, [sofa()]);
  const d = furnitureDistance(s.mask, view, FURNITURE.couch, CONFIG.scene);
  assert.ok(Math.abs(d - 2.5) < 0.2, `got ${d}`);
});

test("contours find the flat top of a sofa", () => {
  const view = makeView();
  const s = silhouette(view, [sofa()]);
  const runs = flatRuns(topContour(s.mask), 1, 3);
  assert.ok(runs.length >= 1 && runs[0].end - runs[0].start > s.mask.gw * 0.6);
});

test("a monster stands whole beside the furniture, level with its front (v20: never half hidden)", () => {
  const view = makeView({ height: 1.4, pitchDeg: -12 });
  const sm = new SceneModel(CONFIG);
  const chair = box({ x: 0.2, dist: 3.0, w: 0.6, h: 0.9, d: 0.5 });
  seen(sm, view, [silhouette(view, [chair], "chair")]);
  for (const thing of [THINGS.imp, THINGS.slime]) {
    const spot = sm.requestSpot(thing, view, 2600);
    assert.ok(spot, "refused: " + sm.lastRefusal);
    assert.equal(spot.pose, "beside");
    const res = sm.check(spot, thing, view, 2600);
    assert.ok(res.cov.hidden <= 0.05, `whole: hidden share ${res.cov.hidden}`);
    assert.ok(spot.dist >= 2.9 && spot.dist <= 3.4, `level with the chair: ${spot.dist}`);
    // not inside the chair: its centre is outside the chair's width
    const p = sm.position(spot, thing);
    assert.ok(p.x + thing.radius <= chair.min.x + 0.01 || p.x - thing.radius >= chair.max.x - 0.01, `beside, not inside: x ${p.x.toFixed(2)}`);
  }
});

test("a sofa filling the whole screen leaves no room beside it: nothing is placed", () => {
  const view = makeView();
  const sm = new SceneModel(CONFIG);
  seen(sm, view, [silhouette(view, [box({ dist: 1.6, w: 3.0, h: 0.85, d: 0.9 })])]);
  assert.equal(sm.requestSpot(THINGS.imp, view, 2600), null);
});

test("nothing hides 'behind' a bed seen from above", () => {
  const view = makeView({ pitchDeg: -30 });
  const sm = new SceneModel(CONFIG);
  seen(sm, view, [silhouette(view, [box({ dist: 1.2, w: 1.6, h: 0.5, d: 2.0 })], "bed")]);
  for (const t of Object.values(THINGS)) assert.equal(sm.requestSpot(t, view, 2600), null);
});

test("a monster is never placed without real furniture (no depth)", () => {
  const view = makeView();
  const sm = new SceneModel(CONFIG);
  assert.equal(sm.requestSpot(THINGS.imp, view, 2600, { allowOpen: true }), null);
});

test("furniture seen once is not trusted yet", () => {
  const view = makeView();
  const sm = new SceneModel(CONFIG);
  seen(sm, view, [silhouette(view, [sofa()])], 1);
  assert.equal(sm.requestSpot(THINGS.imp, view, 1100), null);
});

test("hidden only behind the silhouette and only for things farther than it", () => {
  const view = makeView();
  const sm = new SceneModel(CONFIG);
  const s = silhouette(view, [sofa()]);
  seen(sm, view, [s]);
  const cx = s.box.x + s.box.w / 2, cy = s.box.y + s.box.h * 0.7;
  assert.equal(sm.isHidden(view, cx, cy, 4, 2600), true);
  assert.equal(sm.isHidden(view, cx, cy, 2.0, 2600), false, "a thing in front of the sofa is not hidden");
  assert.equal(sm.isHidden(view, cx, s.box.y - 30, 4, 2600), false, "above the sofa is not hidden");
});

test("turning the phone: the silhouette stays on the sofa", () => {
  const view = makeView();
  const sm = new SceneModel(CONFIG);
  const s = silhouette(view, [sofa()]);
  seen(sm, view, [s]);
  const turned = makeView({ yawDeg: 8 });
  const s2 = silhouette(turned, [sofa()]);
  const cx = s2.box.x + s2.box.w / 2, cy = s2.box.y + s2.box.h * 0.6;
  assert.equal(sm.isHidden(turned, cx, cy, 4, 2600), true);
  assert.equal(sm.isHidden(turned, s2.box.x - 25, cy, 4, 2600), false);
});

test("walking resets everything", () => {
  const view = makeView();
  const sm = new SceneModel(CONFIG);
  seen(sm, view, [silhouette(view, [sofa()])]);
  sm.invalidate(3000);
  assert.equal(sm.anchors.length, 0);
  assert.equal(sm.requestSpot(THINGS.imp, view, 3100), null);
});

test("a person in front does not count as cover", () => {
  const view = makeView();
  const sm = new SceneModel(CONFIG);
  // only a "person" silhouette (a tall thin box), no furniture: nothing may hide behind it
  const person = silhouette(view, [box({ dist: 2.2, w: 0.5, h: 1.7, d: 0.3 })], "person");
  sm.ingest({ persons: [person] }, view, 1000);
  for (const t of Object.values(THINGS)) assert.equal(sm.requestSpot(t, view, 1100), null);
});

test("out-of-view places: 70–180° around, 1.8–3.5 m away, not on screen", () => {
  const view = makeView();
  const sm = new SceneModel(CONFIG);
  const fwd = view.dirOf(view.w / 2, view.h / 2);
  for (let i = 0; i < 40; i++) {
    const s = sm.awaySpot(THINGS.imp, view);
    assert.equal(s.pose, "away");
    const deg = s.h.angleTo(new THREE.Vector3(fwd.x, 0, fwd.z).normalize()) * 180 / Math.PI;
    assert.ok(deg >= CONFIG.spot.awayMinDeg - 0.5, `angle ${deg}`);
    assert.ok(s.dist >= CONFIG.spot.awayMinDist && s.dist <= CONFIG.spot.awayMaxDist);
    assert.ok(!view.onScreen(view.project(sm.position(s, THINGS.imp).setY(0.3))), "not on screen");
  }
});
