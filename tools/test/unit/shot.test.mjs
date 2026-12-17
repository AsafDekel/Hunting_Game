import "./_setup.mjs";
import test from "node:test";
import assert from "node:assert/strict";
import { CONFIG } from "../../../js/config.js";
import { powerAt, linePath, pathLength, pathPart, damageFor, quality } from "../../../js/game/shot.js";
import { ShotInput } from "../../../js/game/shot-input.js";

const C = CONFIG.shot, size = { w: 390, h: 844 }, center = { x: 195, y: 422 };

test("power charges linearly and stops at full", () => {
  assert.equal(powerAt(0, C), 0);
  assert.equal(powerAt(C.chargeMs / 2, C), 0.5);
  assert.equal(powerAt(C.chargeMs * 3, C), 1);
});

test("damage grows with power: full power takes a quarter of a top player's health", () => {
  assert.equal(damageFor(1, C), 2.5);
  assert.equal(damageFor(0.4, C), 1);
  assert.equal(damageFor(0, C), 0);
  assert.equal(quality(0.1, C), "dud");
  assert.equal(quality(0.7, C), "normal");
  assert.equal(quality(0.96, C), "perfect");
});

// A fake element and clock to drive the input state machine.
function rig(opts = {}) {
  const listeners = {};
  const el = { addEventListener: (t, f) => (listeners[t] = f), removeEventListener() {}, setPointerCapture() {},
    getBoundingClientRect: () => ({ left: 0, top: 0 }) };
  const clock = { t: 0 };
  const events = [];
  const inp = new ShotInput(el, { cfg: { ...C, overheatMs: 1e9 }, now: () => clock.t, size: () => size,
    canStart: () => true, isTagTap: () => !!opts.tag, onTagTap: () => events.push("tag"), onFire: e => events.push(e),
    onDud: () => events.push("dud"), onOverheat: () => events.push("overheat"), onLock: () => events.push("lock") });
  const ev = (type, x, y) => listeners[type]({ pointerId: 1, clientX: x, clientY: y, target: {} });
  return { inp, ev, clock, events };
}

// Holds until `hold` ms, then draws through pts (one every 16 ms) without lifting.
function draw(r, hold, pts, from = { x: 200, y: 600 }) {
  r.ev("pointerdown", from.x, from.y);
  r.clock.t = hold;
  for (const p of pts) { r.ev("pointermove", p.x, p.y); r.inp.tick(); r.clock.t += 16; }
  assert.equal(r.inp.state, "drawing");
}
const line = (dx, dy, n = 12) => Array.from({ length: n }, (_, i) => ({ x: 200 + dx * (i + 1) / n, y: 600 + dy * (i + 1) / n }));
const shotOf = r => r.events.filter(e => e.aim);

test("jitter and slow creep of the pressing finger do not stop the charge: full power is reached", () => {
  const r = rig();
  r.ev("pointerdown", 200, 600);
  for (let t = 16; t <= 1600; t += 16) { // trembles ±6 px and creeps 25 px altogether
    r.clock.t = t; r.ev("pointermove", 200 + Math.sin(t) * 6 + t / 64, 600 + Math.cos(t * 1.7) * 6); r.inp.tick();
    assert.equal(r.inp.state, "charging", `at ${t} ms`);
  }
  assert.equal(r.inp.view().power, 1);
  r.inp.destroy(); // stops the overheat timer
});

test("the power is the charge when the move began, not when it was recognised", () => {
  const r = rig();
  draw(r, C.chargeMs / 2, line(100, -60));
  assert.ok(Math.abs(r.inp.power - 0.5) < 0.04, String(r.inp.power));
});

test("the line has the length and the end of the finger's move, and may curve", () => {
  for (const [dx, dy] of [[60, -20], [-120, -150]]) {
    const r = rig(); draw(r, 700, line(dx, dy));
    const end = r.inp.view().aim;
    assert.ok(Math.hypot(end.x - (200 + dx), end.y - (600 + dy)) < C.pointStepPx + C.startPx, JSON.stringify(end));
    const start = r.inp.view().path[0];
    assert.ok(Math.hypot(start.x - 200, start.y - 600) < C.startPx + C.pointStepPx, "starts where the finger began to move: " + JSON.stringify(start));
  }
  const r = rig();
  draw(r, 700, Array.from({ length: 30 }, (_, i) => { const a = (i + 1) / 30 * Math.PI; return { x: 200 + 60 - 60 * Math.cos(a), y: 600 - 60 * Math.sin(a) }; }));
  const v = r.inp.view();
  assert.ok(Math.hypot(v.aim.x - 320, v.aim.y - 600) < C.pointStepPx + C.startPx);
  assert.ok(pathLength(v.path) > 170, "keeps the bend: " + pathLength(v.path));
});

test("v28: lifting fires exactly where the finger stopped, with the power of the charge; no timing", () => {
  for (const wait of [0, 300, 3000]) { // resting before lifting changes nothing
    const r = rig(); draw(r, 1000, line(80, -120));
    r.clock.t += wait; r.inp.tick();
    assert.equal(r.inp.state, "drawing");
    r.ev("pointerup", 280, 480);
    const shots = shotOf(r);
    assert.equal(shots.length, 1);
    assert.deepEqual(shots[0].aim, { x: 280, y: 480 });
    assert.equal(shots[0].power, 1);
    assert.equal(shots[0].fill, undefined);
  }
});

test("lifting without drawing fires at the finger, with the power so far", () => {
  const r = rig();
  r.ev("pointerdown", 150, 300); r.clock.t = C.chargeMs / 2; r.ev("pointerup", 150, 300);
  const [shot] = shotOf(r);
  assert.deepEqual(shot.aim, { x: 150, y: 300 });
  assert.ok(Math.abs(shot.power - 0.5) < 1e-9);
});

test("a short press fires nothing (dud); a quick tap on a tag is a tag tap", () => {
  const a = rig();
  a.ev("pointerdown", 200, 600); a.clock.t = 50; a.ev("pointerup", 200, 600);
  assert.deepEqual(a.events, ["dud"]);
  const b = rig({ tag: true });
  b.ev("pointerdown", 200, 300); b.clock.t = 100; b.ev("pointerup", 200, 300);
  assert.deepEqual(b.events, ["tag"]);
});

test("sliding off the bottom cancels", () => {
  const { ev, clock, events } = rig();
  ev("pointerdown", 200, 600);
  clock.t = 900; ev("pointermove", 200, 840);
  ev("pointerup", 200, 840);
  assert.ok(!events.some(e => e.aim || e === "dud"), JSON.stringify(events));
});

test("a part of a path: ends on the path at that share of its length", () => {
  const p = linePath([{ x: 100, y: 300 }, { x: 200, y: 300 }], size), half = pathPart(p, 0.5);
  assert.deepEqual(half[half.length - 1], { x: 150, y: 300 });
  assert.equal(pathLength(pathPart(p, 1)), 100);
  assert.equal(linePath([{ x: 100, y: 300 }, { x: 900, y: 300 }], size)[1].x, 382, "kept inside the screen");
});
