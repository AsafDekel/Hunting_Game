// Face signature:
//   enrolled — guided selfies (several poses + a farther shot), taken at registration
//   assisted — photos a friend took of you with the back camera (like in the game)
//   recent   — rolling window added by the automatic face check on every app open
// Matching uses the closest stored descriptor.

export function euclidean(a, b) {
  if (!a || !b || a.length !== b.length) return Infinity;
  let sum = 0;
  for (let i = 0; i < a.length; i++) {
    const d = a[i] - b[i];
    sum += d * d;
  }
  return Math.sqrt(sum);
}

export function emptySignature() {
  return { enrolled: [], assisted: [], recent: [] };
}

export function isEmpty(sig) {
  return !sig || !sig.enrolled || sig.enrolled.length === 0;
}

export function allSamples(sig) {
  if (!sig) return [];
  return [...(sig.enrolled || []), ...(sig.assisted || []), ...(sig.recent || [])];
}

/** Smallest distance between `descriptor` and any stored sample. */
export function distanceTo(sig, descriptor) {
  let best = Infinity;
  for (const s of allSamples(sig)) best = Math.min(best, euclidean(s, descriptor));
  return best;
}

const keepLast = (arr, max) => arr.slice(Math.max(0, arr.length - max));

export function withRecent(sig, samples, max) {
  return { ...sig, recent: keepLast([...(sig.recent || []), ...samples], max) };
}

export function withAssisted(sig, samples, max) {
  return { ...sig, assisted: keepLast([...(sig.assisted || []), ...samples], max) };
}

// Firestore can't store nested arrays, so each descriptor is stored as base64 of a Float32Array.
export function encode(vector) {
  const bytes = new Uint8Array(new Float32Array(vector).buffer);
  let bin = "";
  for (let i = 0; i < bytes.length; i++) bin += String.fromCharCode(bytes[i]);
  return btoa(bin);
}

export function decode(str) {
  try {
    const bin = atob(str);
    if (bin.length === 0 || bin.length % 4 !== 0) return null;
    const bytes = new Uint8Array(bin.length);
    for (let i = 0; i < bin.length; i++) bytes[i] = bin.charCodeAt(i);
    return Array.from(new Float32Array(bytes.buffer));
  } catch {
    return null;
  }
}
