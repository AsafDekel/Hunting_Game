import "./_setup.mjs";
import test from "node:test";
import assert from "node:assert/strict";
import { CONFIG } from "../../../js/config.js";
import { powerAt, aimPoint, aimGainFor, glideStep, offsetOf, spreadPx, impactPoint, damageFor, quality } from "../../../js/game/shot.js";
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
  assert.equal(r(1, 0.5), 26);
  assert.equal(r(0.5, 0.5), 16);
  assert.equal(r(1, 1), 45);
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
  assert.equal(damageFor(0.39, C), 0.5);
  assert.equal(damageFor(0.40, C), 1);
  assert.equal(quality(0.1, C), "dud");
  assert.equal(quality(0.3, C), "weak");
  assert.equal(quality(0.7, C), "normal");
  assert.equal(quality(0.96, C), "perfect");
  const a = aimPoint(center, { x: 100, y: 100 }, { x: 140, y: 100 }, C, size, 1);
  assert.equal(a.x, 195 + 40 * C.aimGainMax);
  assert.ok(aimPoint(center, { x: 100, y: 100 }, { x: 140, y: 100 }, C, size, 0.2).x < a.x, "weak shots move the circle less");
  assert.equal(aimPoint(center, { x: 0, y: 0 }, { x: 999, y: 0 }, C, size).x, 390 - 8, "kept inside the screen");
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
  assert.ok(Math.abs(shot.aim.x - (195 + 40 * aimGainFor(0.5, C))) < 3, `circle settled near its target: ${shot.aim.x}`);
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

test("the circle slides: full power overshoots and swings, a weak shot stops where it is sent", () => {
  const run = power => {
    let g = { x: 0, y: 0, vx: 0, vy: 0 }, maxX = 0;
    for (let t = 0; t < 1500; t += 16) { g = glideStep(g, { x: 100, y: 0 }, 16, power, C); maxX = Math.max(maxX, g.x); }
    return { maxX, end: g.x };
  };
  const strong = run(1), weak = run(0.15);
  assert.ok(strong.maxX > 140, `full power overshoots: ${strong.maxX}`);
  assert.ok(weak.maxX < 102, `weak barely overshoots: ${weak.maxX}`);
  assert.ok(Math.abs(weak.end - 100) < 1);
  // same path at 60 and 30 frames a second
  let a = { x: 0, y: 0, vx: 0, vy: 0 }, b = { ...a };
  for (let i = 0; i < 30; i++) a = glideStep(a, { x: 100, y: 0 }, 16, 1, C);
  for (let i = 0; i < 15; i++) b = glideStep(b, { x: 100, y: 0 }, 32, 1, C);
  assert.ok(Math.abs(a.x - b.x) < 1);
});
