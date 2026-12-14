// In-browser stub of the Firebase API surface used by the app (test only).
const KEY = "stubdb";
const load = () => { const d = JSON.parse(localStorage.getItem(KEY) || '{"players":{},"hits":{}}'); d.loot ||= {}; return d; };
const save = db => localStorage.setItem(KEY, JSON.stringify(db));
const authListeners = [], snapListeners = [];
const auth = { get currentUser() { const u = localStorage.getItem("stubuid"); return u ? { uid: u } : null; } };
export const initializeApp = c => ({ c });
export const getAuth = () => auth;
export function onAuthStateChanged(a, cb) { let on = true; const f = () => on && cb(auth.currentUser); authListeners.push(f); setTimeout(f, 0); return () => { on = false; }; }
export async function signInAnonymously() { localStorage.setItem("stubuid", "u" + Math.random().toString(36).slice(2, 8)); authListeners.forEach(f => f()); return { user: auth.currentUser }; }
export async function signOut() { localStorage.removeItem("stubuid"); }
export const getFirestore = () => ({});
export const collection = (db, name) => ({ name });
export const doc = (db, name, id) => ({ name, id });
export async function getDoc(r) { const d = load()[r.name][r.id]; return { exists: () => !!d, data: () => d }; }
export async function getDocs(c) { return { docs: Object.entries(load()[c.name]).filter(([, d]) => (c.where || []).every(w => d[w.f] === w.v)).map(([id, d]) => ({ id, data: () => d })) }; }
function write(r, data, merge) { const db = load(); db[r.name][r.id] = { ...(merge ? db[r.name][r.id] : {}), ...data }; save(db); snapListeners.forEach(f => f()); }
export async function setDoc(r, data, opt) { write(r, data, opt?.merge); }
export async function updateDoc(r, data) { write(r, data, true); }
export async function addDoc(c, data) { const id = "h" + Math.random().toString(36).slice(2, 8); write({ name: c.name, id }, data, false); return { id }; }
export const query = (c, ...w) => ({ name: c.name, where: w });
export const where = (f, op, v) => ({ f, v });
export function onSnapshot(q, cb) { const seen = new Set(); const run = () => { const docs = Object.entries(load()[q.name]).filter(([, d]) => (q.where || []).every(w => d[w.f] === w.v)); const ch = docs.filter(([id]) => !seen.has(id)).map(([id, d]) => ({ type: "added", doc: { id, data: () => d } })); docs.forEach(([id]) => seen.add(id)); cb({ docChanges: () => ch, docs: docs.map(([id, d]) => ({ id, data: () => d })) }); }; snapListeners.push(run); setTimeout(run, 0); return () => {}; }
export const serverTimestamp = () => "TS";
export const Timestamp = { fromMillis: m => m };
