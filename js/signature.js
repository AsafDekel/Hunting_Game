// Face signature (ArcFace embeddings, L2-normalised, 512 numbers each):
//   enrolled — guided selfies (several angles + farther away)
//   assisted — photos a friend took with the BACK camera (mandatory; matches game conditions)
//   recent   — added by the automatic face check on app open
//   age      — median estimated age at registration (used as a sanity check)
//   model    — which recognition model produced the embeddings

export function cosine(a, b) {
  if (!a || !b || a.length !== b.length) return -1;
  let s = 0;
  for (let i = 0; i < a.length; i++) s += a[i] * b[i];
  return s;
}

export function normalize(v) {
  let s = 0;
  for (const x of v) s += x * x;
  s = Math.sqrt(s) || 1;
  return Array.from(v, x => x / s);
}

export function emptySignature(model = null) {
  return { enrolled: [], assisted: [], recent: [], age: null, model };
}

export function allSamples(sig) {
  if (!sig) return [];
  return [...(sig.enrolled || []), ...(sig.assisted || []), ...(sig.recent || [])];
}

export function isEmpty(sig) {
  return !sig || !sig.enrolled || sig.enrolled.length === 0;
}

/** Similarity of an embedding to a signature: mean of the 3 closest samples (more robust than the single closest). */
export function simTo(sig, emb, k = 3) {
  const sims = allSamples(sig).map(s => cosine(s, emb)).sort((a, b) => b - a);
  if (!sims.length) return -1;
  const top = sims.slice(0, Math.min(k, sims.length));
  return top.reduce((a, b) => a + b, 0) / top.length;
}

/** Highest similarity between any sample of `a` and any sample of `b`. */
export function maxCross(a, b, limit = 20) {
  const A = allSamples(a).slice(0, limit), B = allSamples(b).slice(0, limit);
  let best = -1;
  for (const x of A) for (const y of B) best = Math.max(best, cosine(x, y));
  return best;
}

const keepLast = (arr, max) => arr.slice(Math.max(0, arr.length - max));
export const withRecent = (sig, samples, max) => ({ ...sig, recent: keepLast([...(sig.recent || []), ...samples], max) });
export const withAssisted = (sig, samples, max) => ({ ...sig, assisted: keepLast([...(sig.assisted || []), ...samples], max) });

export function median(values) {
  const v = values.filter(x => Number.isFinite(x)).sort((a, b) => a - b);
  if (!v.length) return NaN;
  const m = Math.floor(v.length / 2);
  return v.length % 2 ? v[m] : (v[m - 1] + v[m]) / 2;
}

// Storage: each embedding is quantised to 8-bit (512 bytes) and stored as base64.
// Precision loss is negligible for cosine similarity.
export function encode(vec) {
  // Scale so the largest component maps to ±127; the scale itself is not needed
  // because decode() re-normalises.
  let maxAbs = 0;
  for (const x of vec) maxAbs = Math.max(maxAbs, Math.abs(x));
  const k = maxAbs > 0 ? 127 / maxAbs : 0;
  const bytes = new Uint8Array(vec.length);
  for (let i = 0; i < vec.length; i++) bytes[i] = (Math.round(vec[i] * k) + 256) % 256;
  let bin = "";
  for (let i = 0; i < bytes.length; i++) bin += String.fromCharCode(bytes[i]);
  return btoa(bin);
}

export function decode(str) {
  try {
    const bin = atob(str);
    if (!bin.length) return null;
    const v = new Array(bin.length);
    for (let i = 0; i < bin.length; i++) {
      const b = bin.charCodeAt(i);
      v[i] = b > 127 ? b - 256 : b;
    }
    return normalize(v);
  } catch {
    return null;
  }
}
