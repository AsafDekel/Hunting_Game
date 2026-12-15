import "./_setup.mjs";
import test from "node:test";
import assert from "node:assert/strict";
import { CONFIG } from "../../../js/config.js";
import { powerAt, reachFor, sweepHalfMs, sweepLength, slideDir, aimAlong, offsetOf, spreadPx, impactPoint, damageFor, quality } from "../../../js/game/shot.js";
import { ShotInput } from "../../../js/game/shot-input.js";

const C = CONFIG.shot, size = { w: 390, h: 844 }, center = { x: 195, y: 422 };

test("power charges linearly and stops at full", () => {
  assert.equal(powerAt(0, C), 0);
  assert.equal(powerAt(C.chargeMs / 2, C), 0.5);
  assert.equal(powerAt(C.chargeMs * 3, C), 1);
});

test("spread: the worked examples of the design doc", () => {
  const at = o => ({ x: center.x + o * 195, y: center.y });
  const r = (p, o) => Math.round(spreadPx(p, offsetOf(at(o), center, size), size, C));
  assert.equal(r(1, 0), 6);
  assert.equal(r(1, 0.5), Math.round(6 + C.spreadK * 0.5 * 195));
  assert.equal(r(0.5, 0.5), Math.round(6 + C.spreadK * 0.25 * 195));
  assert.equal(r(1, 1), Math.round(6 + C.spreadK * 195));
});

test("impact stays inside the circle", () => {
  let seed = 5;
  const rnd = () => ((seed = (seed * 16807) % 2147483647) / 2147483647);
  for (let i = 0; i < 1000; i++) {
    const p = impactPoint(center, 40, rnd);
    assert.ok(Math.hypot(p.x - center.x, p.y - center.y) <= 40 + 1e-9);
  }
});

test("damage and quality boundaries", () => {
  assert.equal(damageFor(C.weakBelow - 0.01, C), 0.5);
  assert.equal(damageFor(C.weakBelow, C), 1);
  assert.equal(quality(0.1, C), "dud");
  assert.equal(quality(C.weakBelow - 0.05, C), "weak");
  assert.equal(quality(0.7, C), "normal");
  assert.equal(quality(0.96, C), "perfect");
  assert.deepEqual(slideDir({ x: 0, y: 0 }, { x: 0, y: 0 }), null);
  assert.deepEqual(slideDir({ x: 0, y: 0 }, { x: 3, y: 4 }), { x: 0.6, y: 0.8 });
  assert.equal(aimAlong(center, { x: 1, y: 0 }, 999, size).x, 390 - 8, "kept inside the screen");
});

// A fake element and clock to drive the input state machine.
function rig(opts = {}) {
  const listeners = {};
  const el = { addEventListener: (t, f) => (listeners[t] = f), removeEventListener() {}, setPointerCapture() {},
    getBoundingClientRect: () => ({ left: 0, top: 0 }) };
  const clock = { t: 0 };
  const events = [];
  const inp = new ShotInput(el, { cfg: { ...C, overheatMs: 1e9, aimMs: 1e9 }, now: () => clock.t, size: () => size,
    canStart: () => true, isTagTap: () => !!opts.tag, onTagTap: () => events.push("tag"), onFire: e => events.push(e),
    onDud: () => events.push("dud"), onOverheat: () => events.push("overheat"), onLock: () => events.push("lock") });
  const ev = (type, x, y) => listeners[type]({ pointerId: 1, clientX: x, clientY: y, target: {} });
  return { inp, ev, clock, events };
}

test("press, hold, slide, lift = one shot with the power at the slide", () => {
  const { ev, clock, events } = rig();
  ev("pointerdown", 200, 600);
  clock.t = 450; ev("pointermove", 230, 600); // locks at half power
  clock.t = 1500; ev("pointermove", 240, 590);
  ev("pointerup", 240, 590);
  const shot = events.find(e => e.aim);
  assert.ok(shot, JSON.stringify(events));
  assert.equal(shot.power, 0.5);
  // let go 1050 ms after the slide started: the tip is that far along the back-and-forth, in the slide's direction
  const d = slideDir({ x: 200, y: 600 }, { x: 240, y: 590 }), len = sweepLength(1050, 0.5, C);
  assert.ok(Math.abs(shot.aim.x - (195 + d.x * len)) < 1e-6 && Math.abs(shot.aim.y - (422 + d.y * len)) < 1e-6, `tip of the line: ${JSON.stringify(shot.aim)}`);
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



test("holding too long after the slide loses the shot", async () => {
  const listeners = {};
  const el = { addEventListener: (t, f) => (listeners[t] = f), removeEventListener() {}, setPointerCapture() {}, getBoundingClientRect: () => ({ left: 0, top: 0 }) };
  let t = 0; const events = [];
  const inp = new ShotInput(el, { cfg: { ...C, aimMs: 30, overheatMs: 1e9 }, now: () => t, size: () => size, canStart: () => true,
    isTagTap: () => false, onFire: e => events.push(e), onFizzle: () => events.push("fizzle") });
  listeners.pointerdown({ pointerId: 1, clientX: 200, clientY: 600, target: {} });
  t = 900; listeners.pointermove({ pointerId: 1, clientX: 230, clientY: 600 });
  await new Promise(r => setTimeout(r, 60));
  t = 1500; listeners.pointerup({ pointerId: 1, clientX: 230, clientY: 600 });
  assert.deepEqual(events, ["fizzle"]);
  void inp;
});

test("the aim line grows to full reach and back; stronger shots sweep faster and reach further", () => {
  for (const p of [0.3, 1]) {
    const half = sweepHalfMs(p, C), reach = reachFor(p, C);
    assert.equal(sweepLength(0, p, C), 0);
    assert.ok(Math.abs(sweepLength(half / 2, p, C) - reach / 2) < 1e-9);
    assert.ok(Math.abs(sweepLength(half, p, C) - reach) < 1e-9);
    assert.ok(Math.abs(sweepLength(half * 1.5, p, C) - reach / 2) < 1e-9, "on its way back");
    assert.ok(Math.abs(sweepLength(half * 2, p, C)) < 1e-9);
  }
  assert.ok(sweepHalfMs(1, C) < sweepHalfMs(0.3, C) / 2);
  assert.ok(reachFor(1, C) > reachFor(0.3, C) * 2);
});
