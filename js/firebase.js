import {
  initializeApp, getAuth, signInAnonymously, onAuthStateChanged, signOut,
  getFirestore, doc, getDoc, getDocs, setDoc, updateDoc, addDoc, collection,
  query, where, onSnapshot, serverTimestamp, Timestamp
} from "../vendor/firebase.bundle.js";
import { firebaseConfig } from "./config.js";
import { encode, decode } from "./signature.js";

// Firestore layout (same as the iPhone version):
//   players/{uid}: name, available, signatureEnrolled[], signatureRecent[], lat, lon, accuracy, locationAt
//   hits/{id}:     shooterId, shooterName, targetId, targetName, seen, createdAt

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

export async function saveProfile(uid, name) {
  await setDoc(doc(db, "players", uid), { name, available: true, updatedAt: serverTimestamp() }, { merge: true });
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
