import "./_setup.mjs";
import { clock, useFakeClock } from "./_setup.mjs";
import test from "node:test";
import assert from "node:assert/strict";
import { normalizePhone, playerIdForPhone } from "../../../js/account.js";
import { MonsterBank } from "../../../js/monsters.js";
import { encode, decode, cosine, normalize, simTo } from "../../../js/signature.js";
import { decideIdentity } from "../../../js/tracker.js";
import { scoreTable } from "../../../js/game/scores.js";
import { CONFIG, isTestMode, deepMerge } from "../../../js/config.js";

test("phone numbers", async () => {
  assert.equal(normalizePhone("050-123-4567"), "972501234567");
  assert.equal(normalizePhone("+972 50 1234567"), "972501234567");
  assert.equal(normalizePhone("123"), null);
  const a = await playerIdForPhone("972501234567"), b = await playerIdForPhone("972501234567");
  assert.equal(a, b);
  assert.match(a, /^p_[0-9a-f]{24}$/);
});

test("monster bank: one at a time, 5 minutes after a kill, steps help, survives reload", () => {
  useFakeClock();
  localStorage.clear();
  const cfg = { ...CONFIG };
  const bank = new MonsterBank(cfg, "p1");
  assert.equal(bank.available, 1);
  assert.equal(bank.msToNext(), null);
  bank.consume();
  assert.equal(bank.available, 0);
  assert.equal(bank.msToNext(), cfg.monsterGrantMs);
  bank.addSteps(20);
  assert.equal(bank.msToNext(), cfg.monsterGrantMs - 20 * cfg.stepBonusMs);
  clock.now += cfg.monsterGrantMs;
  bank.accrue();
  assert.equal(bank.available, 1);
  clock.now += 10 * cfg.monsterGrantMs;
  bank.accrue();
  assert.equal(bank.available, cfg.monsterMax, "never above the cap");
  assert.equal(new MonsterBank(cfg, "p1").available, 1, "kept after reload");
});

test("signature: encode/decode keeps the vector, simTo uses the 3 best", () => {
  const v = normalize(Array.from({ length: 512 }, (_, i) => Math.sin(i * 1.7)));
  assert.ok(cosine(v, decode(encode(v))) > 0.99);
  const sig = { enrolled: [v, v, normalize(v.map((x, i) => (i % 2 ? x : -x)))], assisted: [], recent: [] };
  const s = simTo(sig, v);
  assert.ok(s > 0.6 && s < 1.0, `top-3 mean, got ${s}`);
});

test("identity: clear match, uncertain, self", () => {
  const cfg = CONFIG;
  const cands = [{ id: "A", name: "A", threshold: 0.45, age: 40 }, { id: "B", name: "B", threshold: 0.45, age: 40 }];
  const frames = sims => Array.from({ length: 5 }, () => ({ age: 40, sims }));
  assert.equal(decideIdentity(frames({ A: 0.7, B: 0.1 }), cands, cfg).kind, "player");
  assert.equal(decideIdentity(frames({ A: 0.42, B: 0.1 }), cands, cfg).kind, "unknown");
  assert.equal(decideIdentity(frames({ A: 0.7, B: 0.65 }), cands, cfg).kind, "unknown", "not clear of the second best");
  const self = decideIdentity(frames({ A: 0.36, B: 0.1 }), [{ ...cands[0], self: true }, cands[1]], cfg);
  assert.equal(self.self, true);
});

test("scores: theft never below zero, loot claimed once, migrated ids", () => {
  const players = [{ id: "A", name: "A" }, { id: "B", name: "B" }, { id: "C", name: "C" }, { id: "old", name: "A", migratedTo: "A" }];
  const hits = [
    { shooterId: "old", kind: "monster", points: 1, at: 1 },
    { shooterId: "A", kind: "monster", points: 1, at: 2 },
    { shooterId: "A", kind: "monster-death", lootId: "L1", at: 3 },
    { shooterId: "B", kind: "player-kill", points: 25, targetId: "C", steal: true, at: 4 },
    { shooterId: "C", kind: "player-kill", points: 25, targetId: "B", steal: true, at: 5 },
    { shooterId: "C", kind: "loot", lootId: "L1", at: 6 },
    { shooterId: "B", kind: "loot", lootId: "L1", at: 7 }
  ];
  const t = Object.fromEntries(scoreTable(hits, players, CONFIG).map(r => [r.id, r]));
  assert.deepEqual([t.A.points, t.B.points, t.C.points], [0, 20, 32]);
  assert.deepEqual([t.A.deaths, t.B.deaths, t.C.deaths], [1, 1, 1]);
  assert.equal(t.old, undefined);
});

test("test mode only on localhost with ?test", () => {
  assert.equal(isTestMode({ hostname: "localhost", search: "?test=1" }), true);
  assert.equal(isTestMode({ hostname: "asafdekel.github.io", search: "?test=1" }), false);
  assert.equal(isTestMode({ hostname: "127.0.0.1", search: "" }), false);
  assert.deepEqual(deepMerge({ a: { b: 1, c: 2 }, d: [1] }, { a: { b: 5 }, d: [2, 3] }), { a: { b: 5, c: 2 }, d: [2, 3] });
});
