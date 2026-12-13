import {
  initializeApp, getAuth, signInAnonymously, onAuthStateChanged, signOut,
  getFirestore, doc, getDoc, getDocs, setDoc, updateDoc, addDoc, collection,
  query, where, onSnapshot, serverTimestamp, Timestamp
} from "../vendor/firebase.bundle.js";
import { firebaseConfig } from "./config.js";
import { encode, decode } from "./signature.js";

// Firestore layout:
//   players/{pid}: pid = "p_" + SHA-256(phone) — the account survives clearing the browser.
//                  authUid (the Firebase sign-in that currently owns it), name, available,
//                  signature*, lat, lon, accuracy, locationAt, phoneLast4
//                  Older accounts were keyed by the sign-in uid; they get migratedTo = new pid.
//   hits/{id}:     shooterId, shooterName, targetId, targetName, kind, points, seen, createdAt

let app = null, auth = null, db = null;

export function initFirebase() {
  if (app) return;
  app = initializeApp(firebaseConfig);
  auth = getAuth(app);
  db = getFirestore(app);
}

/** Anonymous sign-in. The same browser keeps the same player. */
export function waitForUser() {
  return new Promise((resolve, reject) => {
    const unsub = onAuthStateChanged(auth, async user => {
      if (user) { unsub(); resolve(user.uid); return; }
      try { await signInAnonymously(auth); } catch (e) { unsub(); reject(e); }
    });
  });
}

export async function logout() {
  await signOut(auth);
}

function playerFromDoc(id, d) {
  if (!d || typeof d.name !== "string") return null;
  return {
    id,
    name: d.name,
    authUid: d.authUid || null,
    migratedTo: d.migratedTo || null,
    available: d.available !== false,
    lat: typeof d.lat === "number" ? d.lat : null,
    lon: typeof d.lon === "number" ? d.lon : null,
    signature: {
      enrolled: (d.signatureEnrolled || []).map(decode).filter(Boolean),
      assisted: (d.signatureAssisted || []).map(decode).filter(Boolean),
      recent: (d.signatureRecent || []).map(decode).filter(Boolean),
      age: typeof d.signatureAge === "number" ? d.signatureAge : null,
      model: d.signatureModel || null
    }
  };
}

export async function fetchPlayer(uid) {
  const snap = await getDoc(doc(db, "players", uid));
  return snap.exists() ? playerFromDoc(uid, snap.data()) : null;
}

export async function fetchAllPlayers() {
  // Fine for a handful of test players.
  const snap = await getDocs(collection(db, "players"));
  return snap.docs.map(s => playerFromDoc(s.id, s.data())).filter(Boolean);
}

/** Account currently owned by this sign-in (if any). */
export async function findPlayerByAuth(uid) {
  const snap = await getDocs(query(collection(db, "players"), where("authUid", "==", uid)));
  const docs = snap.docs.filter(d => !d.data().migratedTo);
  return docs.length ? playerFromDoc(docs[0].id, docs[0].data()) : null;
}

export async function createPlayer(pid, { name, authUid, phoneLast4 }) {
  await setDoc(doc(db, "players", pid), { name, authUid, phoneLast4, available: true, createdAt: serverTimestamp(), updatedAt: serverTimestamp() });
}

/** Take over an existing account on this device (after the face check). */
export async function claimPlayer(pid, authUid) {
  await updateDoc(doc(db, "players", pid), { authUid, reclaimedAt: serverTimestamp() });
}

/** Move an old uid-keyed account to its phone-based id. */
export async function migrateLegacy(legacyId, pid, authUid, phoneLast4) {
  const snap = await getDoc(doc(db, "players", legacyId));
  if (!snap.exists()) return;
  const data = snap.data();
  await setDoc(doc(db, "players", pid), { ...data, authUid, phoneLast4, migratedFrom: legacyId, updatedAt: serverTimestamp() });
  await updateDoc(doc(db, "players", legacyId), { available: false, migratedTo: pid });
}

export async function saveSignature(uid, sig) {
  await setDoc(doc(db, "players", uid), {
    signatureEnrolled: sig.enrolled.map(encode),
    signatureAssisted: (sig.assisted || []).map(encode),
    signatureRecent: (sig.recent || []).map(encode),
    signatureAge: Number.isFinite(sig.age) ? sig.age : null,
    signatureModel: sig.model || null,
    signatureUpdatedAt: serverTimestamp()
  }, { merge: true });
}

export async function setAvailable(uid, available) {
  await setDoc(doc(db, "players", uid), { available }, { merge: true });
}

export async function updateLocation(uid, pos) {
  await setDoc(doc(db, "players", uid), {
    lat: pos.lat, lon: pos.lon, accuracy: pos.accuracy,
    locationAt: Timestamp.fromMillis(pos.time)
  }, { merge: true });
}

/**
 * Records a scoring event in "hits".
 * kind: "player-wound" (1st hit, 0 points) | "player-kill" | "npc" | "monster"
 * target: the player for player events, otherwise null.
 */
export async function recordEvent(shooter, kind, points, target = null) {
  await addDoc(collection(db, "hits"), {
    shooterId: shooter.id, shooterName: shooter.name,
    targetId: target ? target.id : null, targetName: target ? target.name : null,
    kind, points, seen: false, createdAt: serverTimestamp()
  });
}

/** All hits, for the scoreboard (fine for a handful of test players). */
export async function fetchAllHits() {
  const snap = await getDocs(collection(db, "hits"));
  return snap.docs.map(s => ({ id: s.id, ...s.data() }));
}

/** Calls onHit({id, shooterName}) for each unseen hit on this player. Returns an unsubscribe function. */
export function listenForHits(uid, onHit) {
  const q = query(collection(db, "hits"), where("targetId", "==", uid), where("seen", "==", false));
  return onSnapshot(q, snap => {
    snap.docChanges().forEach(ch => {
      if (ch.type === "added") {
        const d = ch.doc.data();
        onHit({ id: ch.doc.id, shooterName: d.shooterName || "מישהו", kind: d.kind || "player-kill" });
      }
    });
  }, err => console.error("hits listener", err));
}

export async function markHitSeen(id) {
  await updateDoc(doc(db, "hits", id), { seen: true });
}
