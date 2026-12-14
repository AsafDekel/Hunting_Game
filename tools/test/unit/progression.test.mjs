import "./_setup.mjs";
import test from "node:test";
import assert from "node:assert/strict";
import { CONFIG } from "../../../js/config.js";
import { xpToNext, xpToReach, levelFor, maxHp, maxMana, xpFor, pvpDamage, unlocksAt } from "../../../js/game/progression.js";
import { ManaPool, canCast, cast, isActive } from "../../../js/game/spells.js";

const C = CONFIG;

test("XP table of the design doc", () => {
  const table = { 1: 15, 2: 50, 3: 95, 4: 160, 5: 230, 6: 315, 7: 410, 8: 515, 9: 630, 10: 750, 15: 1500, 20: 2445 };
  for (const [l, v] of Object.entries(table)) assert.equal(xpToNext(+l, C), v, `level ${l}`);
  const reach = { 2: 15, 3: 65, 4: 160, 5: 320, 10: 2420, 15: 7585, 20: 16890, 30: 51670 };
  for (const [l, v] of Object.entries(reach)) assert.equal(xpToReach(+l, C), v, `reach ${l}`);
  assert.equal(xpToNext(30, C), 0);
});

test("levelFor at the boundaries", () => {
  assert.deepEqual(levelFor(0, C), { level: 1, into: 0, need: 15 });
  assert.equal(levelFor(14, C).level, 1);
  assert.equal(levelFor(15, C).level, 2);
  assert.deepEqual(levelFor(70, C), { level: 3, into: 5, need: 95 });
  assert.deepEqual(levelFor(999999, C), { level: 30, into: 0, need: 0 });
});

test("health and mana by level", () => {
  const rows = [[1, 4, 0], [2, 4, 10], [3, 5, 12], [4, 5, 14], [5, 6, 16], [10, 8, 26], [15, 10, 36], [20, 10, 40], [30, 10, 40]];
  for (const [l, hp, mana] of rows) {
    assert.equal(maxHp(l, C), hp, `hp at ${l}`);
    assert.equal(maxMana(l, C), mana, `mana at ${l}`);
  }
});

test("XP awards; player kills scale with the level difference", () => {
  assert.equal(xpFor("monster", {}, C), 10);
  assert.equal(xpFor("lootMonster", {}, C), 15);
  assert.equal(xpFor("npc", {}, C), 4);
  assert.equal(xpFor("orb", {}, C), 1);
  assert.equal(xpFor("playerWound", { damage: 0.5 }, C), 3);
  const kill = d => xpFor("playerKill", { myLevel: 20, victimLevel: 20 + d }, C);
  assert.deepEqual([-10, -5, 0, 5, 20].map(kill), [15, 15, 30, 45, 60]);
});

test("player-versus-player damage: always two full hits", () => {
  assert.equal(pvpDamage(4, 1), 2);
  assert.equal(pvpDamage(4, 0.5), 1);
  assert.equal(pvpDamage(7, 1), 4);
  assert.equal(pvpDamage(10, 1), 5);
  assert.deepEqual(unlocksAt(2, C), ["invulnerable"]);
});

test("mana refills by the clock, also while closed, and stops at max", () => {
  const store = new Map();
  const storage = { getItem: k => store.get(k) ?? null, setItem: (k, v) => store.set(k, v) };
  const p = new ManaPool(C, "p1", storage, 0);
  p.setMax(10, 0);
  assert.equal(p.value(0), 0);
  assert.equal(p.value(12000), 2);
  // "closed" for a minute: a new pool reads the saved state
  const q = new ManaPool(C, "p1", storage, 70000);
  q.setMax(10, 70000);
  assert.equal(q.value(70000), 10);
  assert.ok(q.spend(10, 70000));
  assert.equal(q.value(70000), 0);
  assert.ok(!q.spend(1, 70000));
  assert.equal(q.value(75000), 1);
});

test("canCast gives each reason", () => {
  const base = { level: 2, mana: 10, dead: false, spells: {} };
  assert.equal(canCast("invulnerable", { ...base, level: 1 }, 0, C).reason, "level");
  assert.equal(canCast("invulnerable", { ...base, dead: true }, 0, C).reason, "dead");
  assert.equal(canCast("invulnerable", { ...base, mana: 4 }, 0, C).missing, 6);
  const after = cast("invulnerable", 1000, C);
  assert.ok(isActive({ invulnerable: after }, "invulnerable", 6999));
  assert.ok(!isActive({ invulnerable: after }, "invulnerable", 7000));
  assert.equal(canCast("invulnerable", { ...base, spells: { invulnerable: after } }, 2000, C).reason, "active");
  assert.equal(canCast("invulnerable", { ...base, spells: { invulnerable: after } }, 10000, C).reason, "cooldown");
  assert.ok(canCast("invulnerable", { ...base, spells: { invulnerable: after } }, 46000, C).ok);
});
