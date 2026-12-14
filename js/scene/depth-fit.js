// Turns the depth model's output (relative inverse depth: bigger = nearer, unknown scale) into meters, using the
// floor: we know the camera height and how the phone is tilted, so we know how far every floor pixel must be.
// Pure: no DOM, no clock; randomness is injected.
import * as THREE from "../../vendor/three.bundle.js";
import { View } from "./view.js";

/**
 * s: Float32Array (w×h, row-major), view: View of the frame the depth was computed from (full camera frame, w×h).
 * Returns null when no floor could be fitted, else a Scan.
 */
export function fitScan(s, w, h, view, cfg, rnd = Math.random, at = 0, exclude = null) {
  const camY = view.pos.y;
  // camera-space ray (z = −1) of a pixel, rotated to the world; its y tells where it meets the floor
  const step = cfg.fitStep;
  const cand = [];
  for (let y = Math.floor(h * 0.3); y < h; y += step) for (let x = 0; x < w; x += step) {
    const dy = rayY(view, x + 0.5, y + 0.5);
    if (dy > -cfg.minDownY) continue;
    if (exclude && exclude(x + 0.5, y + 0.5)) continue; // furniture and people are not floor
    const invFloor = -dy / camY;                     // 1 / z-depth of the floor at this pixel
    cand.push({ s: s[y * w + x], inv: invFloor, y });
  }
  if (cand.length < cfg.minCandidates) return null;
  let best = null;
  for (let it = 0; it < cfg.ransacIters; it++) {
    const p = cand[Math.floor(rnd() * cand.length)], q = cand[Math.floor(rnd() * cand.length)];
    if (Math.abs(p.s - q.s) < 1e-6) continue;
    const a = (p.inv - q.inv) / (p.s - q.s), b = p.inv - a * p.s;
    if (!(a > 0)) continue;
    let n = 0;
    for (const c of cand) if (Math.abs(a * c.s + b - c.inv) < cfg.inlierTol * c.inv) n++;
    if (!best || n > best.n) best = { a, b, n };
  }
  if (!best || best.n < cfg.minInlierShare * cand.length) return null;
  // least squares on the inliers, twice: the second time with a tighter tolerance (drops the bottom of furniture
  // standing on the floor, which is almost floor-distance and would bias the far range)
  let a = best.a, b = best.b, n = 0;
  for (const tol of [cfg.inlierTol, cfg.inlierTol / 2]) {
    let sx = 0, sy = 0, sxx = 0, sxy = 0, k = 0;
    for (const c of cand) if (Math.abs(a * c.s + b - c.inv) < tol * c.inv) { sx += c.s; sy += c.inv; sxx += c.s * c.s; sxy += c.s * c.inv; k++; }
    const den = k * sxx - sx * sx;
    if (k < 20 || Math.abs(den) < 1e-12) break;
    a = (k * sxy - sx * sy) / den; b = (sy - a * sx) / k;
    if (tol === cfg.inlierTol) n = k;
  }
  if (!(a > 0)) return null;
  // Any horizontal surface fits this model at some scale (a table top looks like a closer floor). The real floor is
  // what fills the bottom of the frame: require floor inliers there.
  const bottomRows = cand.filter(c => c.y >= h * 0.85);
  const bottomIn = bottomRows.filter(c => Math.abs(a * c.s + b - c.inv) < cfg.inlierTol * c.inv).length;
  if (bottomRows.length < 10 || bottomIn < cfg.bottomFloorShare * bottomRows.length) return null;
  const Z = new Float32Array(w * h), floor = new Uint8Array(w * h);
  for (let y = 0; y < h; y++) for (let x = 0; x < w; x++) {
    const i = y * w + x;
    const inv = a * s[i] + b;
    Z[i] = inv > 1 / cfg.maxDepth ? Math.max(cfg.minDepth, 1 / inv) : cfg.maxDepth;
    const dy = rayY(view, x + 0.5, y + 0.5);
    if (dy < -cfg.minDownY && !(exclude && exclude(x + 0.5, y + 0.5))) {
      const invFloor = -dy / camY;
      floor[i] = Math.abs(inv - invFloor) < cfg.inlierTol * invFloor ? 1 : 0;
    }
  }
  return new Scan(view, w, h, Z, floor, n / cand.length, at);
}

/** y of the world ray of a pixel, for the camera-space direction (x, y, −1) (not normalised). */
function rayY(view, x, y) {
  const v = new THREE.Vector3(((x / view.w) * 2 - 1) * view.tanX, (1 - (y / view.h) * 2) * view.tanY, -1);
  return v.applyQuaternion(view.q).y;
}

export class Scan {
  constructor(view, w, h, Z, floor, quality, at) {
    Object.assign(this, { view, w, h, Z, floor, quality, at });
    this.forward = new THREE.Vector3(0, 0, -1).applyQuaternion(view.q);
  }

  _pixel(dir) {
    const p = this.view.projectDir(dir);
    if (!p.front || p.x < 0 || p.y < 0 || p.x >= this.w || p.y >= this.h) return -1;
    return Math.floor(p.y) * this.w + Math.floor(p.x);
  }

  /** Horizontal distance (m) to the real surface in direction `dir`, or null if outside this scan. */
  distAlong(dir) {
    const i = this._pixel(dir);
    if (i < 0) return null;
    const z = this.Z[i];
    const along = z / Math.max(1e-3, dir.dot(this.forward)); // z-depth → distance along the ray
    return along * Math.hypot(dir.x, dir.z);
  }

  /** true/false: is the real surface in direction `dir` floor? null if outside this scan. */
  isFloor(dir) {
    const i = this._pixel(dir);
    return i < 0 ? null : this.floor[i] === 1;
  }
}

/** The View of a whole camera frame (not the cropped screen) with rotation q. */
export function frameView(camPos, q, cfg, w, h, videoAspect) {
  return new View(camPos, q, cfg.cameraVfovDeg, videoAspect, w, h);
}
