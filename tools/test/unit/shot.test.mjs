import "./_setup.mjs";
import test from "node:test";
import assert from "node:assert/strict";
import { CONFIG } from "../../../js/config.js";
import { powerAt, aimPoint, aimGainFor, reachFor, glideStep, glideKickFor, offsetOf, spreadPx, impactPoint, damageFor, quality } from "../../../js/game/shot.js";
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
  const a = aimPoint(center, { x: 100, y: 100 }, { x: 140, y: 100 }, C, size, 1);
  assert.equal(a.x, 195 + 40 * C.aimGainMax);
  assert.ok(aimPoint(center, { x: 100, y: 100 }, { x: 140, y: 100 }, C, size, 0.2).x < a.x, "weak shots move the circle less");
  assert.equal(aimPoint(center, { x: 0, y: 0 }, { x: 999, y: 0 }, C, size).x, 390 - 8, "kept inside the screen");
  const far = aimPoint(center, { x: 0, y: 0 }, { x: 0, y: -999 }, C, size, 0.2);
  assert.ok(Math.abs(center.y - far.y - reachFor(0.2, C)) < 1e-6, "a weak shot cannot reach far");
  assert.ok(aimGainFor(0, C) < 1 && aimGainFor(1, C) > 1);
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
  assert.ok(Math.abs(shot.aim.x - 195) <= reachFor(0.5, C) + glideKickFor(0.5, C) / C.glideOmega, `landed in range: ${shot.aim.x}`);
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

test("weak shots calm down sooner than strong ones; the path does not depend on the frame rate", () => {
  const swing = power => {
    let g = { x: 0, y: 0, vx: 0, vy: 0 }, late = 0;
    for (let t = 0; t < 3000; t += 16) { g = glideStep(g, { x: 100, y: 0 }, 16, power, C); if (t > 2000) late = Math.max(late, Math.abs(g.x - 100)); }
    return late;
  };
  assert.ok(swing(0.1) < swing(1) / 3, `weak ${swing(0.1)} vs strong ${swing(1)}`);
  let a = { x: 0, y: 0, vx: 0, vy: 0 }, b = { ...a };
  for (let i = 0; i < 30; i++) a = glideStep(a, { x: 100, y: 0 }, 16, 1, C);
  for (let i = 0; i < 15; i++) b = glideStep(b, { x: 100, y: 0 }, 32, 1, C);
  assert.ok(Math.abs(a.x - b.x) < 1);
});

test("the hidden aim swings: even a tiny slide at full power overshoots, so the moment you let go matters", () => {
  let g = { x: 195, y: 422, vx: glideKickFor(1, C), vy: 0 }, max = 0, crossings = 0, prev = 0;
  for (let t = 0; t < C.aimMs; t += 16) {
    g = glideStep(g, { x: 215, y: 422 }, 16, 1, C);
    max = Math.max(max, g.x - 215);
    const side = Math.sign(g.x - 215);
    if (prev && side && side !== prev) crossings++;
    if (side) prev = side;
  }
  assert.ok(max > 50, `overshoot ${max}px`);
  assert.ok(crossings >= 2, `it passes the target more than once (${crossings})`);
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
