import "./_setup.mjs";
import test from "node:test";
import assert from "node:assert/strict";
import { CONFIG } from "../../../js/config.js";
import { effectiveLevel, burnPreview, flickerAt, Atmosphere } from "../../../js/render/atmosphere.js";

const D = CONFIG.dark;

test("a dark room gets less added darkness", () => {
  assert.equal(effectiveLevel(0.6, CONFIG), D.level);
  assert.equal(effectiveLevel(0.35, CONFIG), D.level);
  assert.ok(Math.abs(effectiveLevel(0.1, CONFIG) - D.level * D.adaptMin) < 1e-9);
  assert.equal(effectiveLevel(null, CONFIG), D.level); // not measured yet
});

test("colour-burn: lamps stay bright, the room gets dark", () => {
  const c = D.burnColor[1] / 255, a = D.level;
  assert.equal(burnPreview(1, a, c), 1);                   // a lamp: unchanged
  assert.ok(burnPreview(0.92, a, c) > 0.85);                // a bright wall near a lamp: almost unchanged
  const mid = burnPreview(0.5, a, c);
  assert.ok(mid > 0.1 && mid < 0.25, `mid-grey → ${mid}`);  // a normal room: 50–80 % darker
  assert.ok(burnPreview(0.2, a, c) < 0.06);                 // shadows: almost black
});

test("flicker: two short dips, otherwise nothing", () => {
  const s = { at: 1000 };
  assert.equal(flickerAt(900, s, CONFIG), 0);
  assert.equal(flickerAt(1050, s, CONFIG), D.flickerAdd);
  assert.equal(flickerAt(1000 + D.flickerDipMs + 10, s, CONFIG), 0);
  assert.equal(flickerAt(1000 + 2 * D.flickerDipMs + 10, s, CONFIG), D.flickerAdd);
  assert.equal(flickerAt(1000 + 3 * D.flickerDipMs + 10, s, CONFIG), 0);
});

test("the layer writes CSS variables only when they change, and follows the aim a little", () => {
  const props = {};
  let writes = 0;
  const el = { hidden: true, style: { setProperty: (k, v) => { props[k] = v; writes++; } } };
  const at = new Atmosphere(el, CONFIG, () => 0.5);
  at.setEnabled(true);
  assert.equal(el.hidden, false);
  at.update(0, { w: 390, h: 844, brightness: 0.5, aim: null });
  assert.equal(props["--tx"], "195px");
  const n = writes;
  at.update(16, { w: 390, h: 844, brightness: 0.5, aim: null });
  assert.equal(writes, n, "nothing changed, nothing written");
  for (let i = 0; i < 60; i++) at.update(32 + i * 16, { w: 390, h: 844, brightness: 0.5, aim: { x: 390, y: 422 } });
  assert.equal(props["--tx"], `${Math.round(195 + 195 * D.torchFollow)}px`);
});
