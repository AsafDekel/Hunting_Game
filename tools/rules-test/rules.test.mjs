// firestore.rules in the emulator. Runs in GitHub Actions before every rules deploy (the sandbox cannot
// download the emulator). Covers what players do today, so a rule change that locks them out fails here.
import test, { before, after, beforeEach } from "node:test";
import { readFileSync } from "node:fs";
import { initializeTestEnvironment, assertSucceeds, assertFails } from "@firebase/rules-unit-testing";
import { doc, setDoc, updateDoc, getDoc, addDoc, collection } from "firebase/firestore";

let env;
const PID = "p_me", OTHER = "p_other";

before(async () => {
  env = await initializeTestEnvironment({
    projectId: "demo-facetag",
    firestore: { rules: readFileSync(new URL("../../firestore.rules", import.meta.url), "utf8") }
  });
});
after(async () => { await env.cleanup(); });
beforeEach(async () => {
  await env.clearFirestore();
  await env.withSecurityRulesDisabled(async ctx => {
    const db = ctx.firestore();
    await setDoc(doc(db, "players", PID), { name: "me", authUid: "uidMe", available: true, xp: 100, level: 3 });
    await setDoc(doc(db, "players", OTHER), { name: "other", authUid: "uidOther", available: true });
  });
});
const me = () => env.authenticatedContext("uidMe").firestore();

test("creating an account: owned by me, no XP", async () => {
  const db = env.authenticatedContext("uidNew").firestore();
  await assertSucceeds(setDoc(doc(db, "players", "p_new"), { name: "n", authUid: "uidNew", available: true }));
  await assertFails(setDoc(doc(db, "players", "p_new2"), { name: "n", authUid: "uidNew", xp: 400 }));
  await assertFails(setDoc(doc(db, "players", "p_new3"), { name: "n", authUid: "someoneElse" }));
});

test("ordinary profile writes still work", async () => {
  const db = me();
  await assertSucceeds(setDoc(doc(db, "players", PID), { available: false }, { merge: true }));
  await assertSucceeds(setDoc(doc(db, "players", PID), { lat: 32, lon: 34.8, accuracy: 5, locationAt: 1 }, { merge: true }));
  await assertSucceeds(setDoc(doc(db, "players", PID), { downUntil: Date.now() + 30000 }, { merge: true }));
  await assertSucceeds(setDoc(doc(db, "players", PID), { shieldUntil: Date.now() + 6000 }, { merge: true }));
  await assertSucceeds(setDoc(doc(db, "players", PID), { signatureEnrolled: ["x"], signatureModel: "m" }, { merge: true }));
  await assertSucceeds(getDoc(doc(db, "players", OTHER)));
});

test("XP: grows by up to 500, never drops, level 1..30", async () => {
  const db = me();
  await assertSucceeds(setDoc(doc(db, "players", PID), { xp: 110, level: 3 }, { merge: true }));
  await assertSucceeds(setDoc(doc(db, "players", PID), { xp: 610, level: 6 }, { merge: true }));
  await assertFails(setDoc(doc(db, "players", PID), { xp: 1200, level: 7 }, { merge: true }));
  await assertFails(setDoc(doc(db, "players", PID), { xp: 50, level: 2 }, { merge: true }));
  await assertFails(setDoc(doc(db, "players", PID), { xp: 620, level: 31 }, { merge: true }));
  await assertFails(setDoc(doc(db, "players", PID), { xp: 620.5, level: 6 }, { merge: true }));
});

test("a player without XP yet can get his first XP", async () => {
  const db = env.authenticatedContext("uidOther").firestore();
  await assertSucceeds(setDoc(doc(db, "players", OTHER), { xp: 10, level: 1 }, { merge: true }));
});

test("nobody else can write my XP or my account", async () => {
  const db = env.authenticatedContext("uidOther").firestore();
  await assertFails(setDoc(doc(db, "players", PID), { xp: 200 }, { merge: true }));
  await assertFails(updateDoc(doc(db, "players", PID), { name: "hacked" }));
});

test("account recovery on a new device: only authUid and reclaimedAt", async () => {
  const db = env.authenticatedContext("uidNewPhone").firestore();
  await assertSucceeds(updateDoc(doc(db, "players", PID), { authUid: "uidNewPhone", reclaimedAt: 1 }));
  await assertFails(updateDoc(doc(db, "players", OTHER), { authUid: "uidNewPhone", xp: 9999 }));
});

test("hits: recorded only as myself", async () => {
  const db = me();
  await assertSucceeds(addDoc(collection(db, "hits"), { shooterId: PID, shooterName: "me", targetId: OTHER, kind: "player-wound", points: 0, seen: false, damage: 0.5 }));
  await assertFails(addDoc(collection(db, "hits"), { shooterId: OTHER, shooterName: "x", targetId: PID, kind: "player-kill", points: 25, seen: false }));
});
