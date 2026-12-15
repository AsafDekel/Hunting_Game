import "./_setup.mjs";
import test from "node:test";
import assert from "node:assert/strict";
import { CONFIG } from "../../../js/config.js";
import { powerAt, linePath, pathLength, pathPart, fillMs, missChance, wildEnd, damageFor, quality } from "../../../js/game/shot.js";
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

test("miss chance: 2.5 × the part of the line still dark; the light reaching the dot first is a sure miss", () => {
  const close = (a, b) => Math.abs(a - b) < 1e-9;
  assert.ok(close(missChance(0.95, C), 0.125));
  assert.ok(close(missChance(0.9, C), 0.25), "last 10%: up to 25%");
  assert.ok(close(missChance(0.8, C), 0.5));
  assert.ok(close(missChance(0.7, C), 0.75));
  assert.equal(missChance(0.6, C), 1, "40% still dark: a sure miss");
  assert.equal(missChance(0.2, C), 1);
  assert.equal(missChance(1, C), 1, "reached the red dot");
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

// Holds until `hold` ms, draws through pts (one every 16 ms), rests until the line is set. Returns the time it was set.
function draw(r, hold, pts, from = { x: 200, y: 600 }) {
  r.ev("pointerdown", from.x, from.y);
  r.clock.t = hold;
  for (const p of pts) { r.ev("pointermove", p.x, p.y); r.inp.tick(); r.clock.t += 16; }
  for (let i = 0; i < 200 && r.inp.state !== "filling"; i++) { r.inp.tick(); r.clock.t += 4; }
  assert.equal(r.inp.state, "filling");
  return r.inp.fillAt;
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

test("lifting reports how much of the line was lit; lifting while drawing counts as nothing lit", () => {
  for (const f of [0.5, 0.9, 0.99]) {
    const r = rig(); const t0 = draw(r, 1000, line(80, -120));
    const aim = r.inp.view().aim;
    r.clock.t = t0 + fillMs(1, C) * f; r.ev("pointerup", 280, 480);
    const shot = shotOf(r)[0];
    assert.equal(shot.timing, "lifted");
    assert.ok(Math.abs(shot.fill - f) < 1e-9, `fill ${shot.fill}`);
    assert.deepEqual(shot.aim, aim);
  }
  const r = rig();
  r.ev("pointerdown", 200, 600); r.clock.t = 800;
  for (const p of line(80, -120)) { r.ev("pointermove", p.x, p.y); r.clock.t += 16; }
  r.ev("pointerup", 280, 480);
  assert.equal(shotOf(r)[0].fill, 0);
});

test("a finger that never lifts fires a late shot once, and the lift after it does nothing", () => {
  const r = rig(); const t0 = draw(r, 1000, line(80, -120));
  r.clock.t = t0 + fillMs(1, C) + 1; r.inp.tick(); r.inp.tick();
  r.ev("pointerup", 280, 480);
  assert.deepEqual(shotOf(r).map(e => e.timing), ["late"]);
});

test("moving the finger after the line is set does not change it", () => {
  const r = rig(); const t0 = draw(r, 1000, line(80, -120)); const aim = r.inp.view().aim;
  r.clock.t = t0 + 100; r.ev("pointermove", 100, 300);
  assert.deepEqual(r.inp.view().aim, aim);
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

test("stronger = the light is faster", () => {
  assert.ok(fillMs(1, C) < fillMs(0.3, C));
});

test("a part of a path: ends on the path at that share of its length", () => {
  const p = linePath([{ x: 100, y: 300 }, { x: 200, y: 300 }], size), half = pathPart(p, 0.5);
  assert.deepEqual(half[half.length - 1], { x: 150, y: 300 });
  assert.equal(pathLength(pathPart(p, 1)), 100);
  assert.equal(linePath([{ x: 100, y: 300 }, { x: 900, y: 300 }], size)[1].x, 382, "kept inside the screen");
});

test("wild shots reach every side of the screen, never toward the target; under a quarter power they die on the way", () => {
  let seed = 9;
  const rnd = () => ((seed = (seed * 16807) % 2147483647) / 2147483647);
  const from = { x: 150, y: 520 }, sides = { up: 0, right: 0, down: 0, left: 0 };
  const onEdge = p => Math.abs(p.y) < 1e-6 ? "up" : Math.abs(p.x - size.w) < 1e-6 ? "right" : Math.abs(p.y - size.h) < 1e-6 ? "down" : Math.abs(p.x) < 1e-6 ? "left" : null;
  const turn = (a, b) => { const d = Math.atan2(a.y - from.y, a.x - from.x) - Math.atan2(b.y - from.y, b.x - from.x); return Math.abs(Math.atan2(Math.sin(d), Math.cos(d))) * 180 / Math.PI; };
  for (let i = 0; i < 2000; i++) {
    const target = { x: rnd() * size.w, y: rnd() * size.h };
    const p = wildEnd(from, target, 0.25 + rnd() * 0.75, size, C, rnd);
    const side = onEdge(p); assert.ok(side, JSON.stringify(p)); sides[side]++;
    assert.ok(turn(p, target) >= C.wildMinTurnDeg - 1e-6);
    const q = wildEnd(from, target, 0.24, size, C, rnd);
    assert.equal(onEdge(q), null, "short"); assert.ok(turn(q, target) >= C.wildMinTurnDeg - 1e-6);
  }
  for (const k in sides) assert.ok(sides[k] > 250, JSON.stringify(sides));
});
