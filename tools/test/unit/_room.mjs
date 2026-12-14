// A synthetic room for scene tests: boxes in meters, and their silhouettes as the segmentation model would give them.
import * as THREE from "../../../vendor/three.bundle.js";
import { View } from "../../../js/scene/view.js";

export const W = 390, H = 844;

export function makeView({ height = 1.4, pitchDeg = -12, yawDeg = 0 } = {}) {
  const q = new THREE.Quaternion().setFromEuler(new THREE.Euler((pitchDeg * Math.PI) / 180, (yawDeg * Math.PI) / 180, 0, "YXZ"));
  return new View(new THREE.Vector3(0, height, 0), q, 68 * 0.9, W / H, W, H);
}

/** Axis-aligned box: centre x, distance z (straight ahead = −z), size w×h×d, bottom at y0. */
export function box({ x = 0, dist, w, h, d, y0 = 0 }) {
  return new THREE.Box3(new THREE.Vector3(x - w / 2, y0, -dist - d), new THREE.Vector3(x + w / 2, y0 + h, -dist));
}

/** Silhouette of one or more boxes (one object) seen from `view`, on a grid like YOLO-seg (4 px cells). */
export function silhouette(view, boxes, label = "couch", score = 0.8) {
  const ray = new THREE.Ray();
  const hit = (x, y) => { ray.set(view.pos, view.dirOf(x, y)); return boxes.some(b => ray.intersectsBox(b)); };
  let x0 = W, y0 = H, x1 = 0, y1 = 0;
  for (let y = 0; y < H; y += 4) for (let x = 0; x < W; x += 4) if (hit(x + 2, y + 2)) {
    x0 = Math.min(x0, x); y0 = Math.min(y0, y); x1 = Math.max(x1, x + 4); y1 = Math.max(y1, y + 4);
  }
  if (x1 <= x0) return null;
  const gw = Math.round((x1 - x0) / 4), gh = Math.round((y1 - y0) / 4);
  const data = new Uint8ClampedArray(gw * gh);
  for (let gy = 0; gy < gh; gy++) for (let gx = 0; gx < gw; gx++) data[gy * gw + gx] = hit(x0 + gx * 4 + 2, y0 + gy * 4 + 2) ? 255 : 0;
  const b = { x: x0, y: y0, w: x1 - x0, h: y1 - y0 };
  return { label, score, box: b, mask: { box: b, gw, gh, data } };
}

export const THINGS = {
  imp: { kind: "imp", botY: 0, topY: 1.15, height: 1.15, radius: 0.4, hover: false },
  slime: { kind: "slime", botY: 0, topY: 0.45, height: 0.45, radius: 0.36, hover: false },
  jelly: { kind: "jelly", botY: 0.45, topY: 1.3, height: 0.85, radius: 0.3, hover: true }
};
