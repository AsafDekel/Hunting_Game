import "./_setup.mjs";
import test from "node:test";
import assert from "node:assert/strict";
import { CONFIG } from "../../../js/config.js";
import { beamWidth, beamAlpha } from "../../../js/render/laser.js";

const L = CONFIG.laser;

test("the beam is wider for stronger shots", () => {
  assert.equal(beamWidth(0, L), L.widthMin);
  assert.equal(beamWidth(1, L), L.widthMax);
  assert.ok(beamWidth(1, L) >= 3 * beamWidth(0, L), "full power clearly wider");
});

test("beam strength: flare, hold, fade", () => {
  assert.equal(beamAlpha(-1, L), 0);
  assert.equal(beamAlpha(L.flareMs / 2, L), 0.5);
  assert.equal(beamAlpha(L.flareMs + 10, L), 1);
  assert.equal(beamAlpha(L.flareMs + L.holdMs + L.fadeMs / 2, L), 0.5);
  assert.equal(beamAlpha(L.flareMs + L.holdMs + L.fadeMs + 1, L), 0);
});
