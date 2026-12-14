// A frozen camera pose: converts between screen pixels and world directions.
// The camera only rotates (gyro); its position is (0, floorHeight, 0). The floor is y = 0.
import * as THREE from "../../vendor/three.bundle.js";

export class View {
  constructor(position, quaternion, fovDeg, aspect, w, h) {
    this.pos = position.clone();
    this.q = quaternion.clone();
    this.qInv = quaternion.clone().invert();
    this.tanY = Math.tan((fovDeg * Math.PI) / 360);
    this.tanX = this.tanY * aspect;
    this.w = w;
    this.h = h;
  }

  static of(camera, w, h, q = null) {
    return new View(camera.position, q || camera.quaternion, camera.fov, camera.aspect, w, h);
  }

  /** Unit world direction through screen pixel (x, y). */
  dirOf(x, y) {
    const v = new THREE.Vector3(((x / this.w) * 2 - 1) * this.tanX, (1 - (y / this.h) * 2) * this.tanY, -1);
    return v.applyQuaternion(this.q).normalize();
  }

  /** Screen pixel of a world point: {x, y, depth (meters along the view axis), front (in front of the camera)}. */
  project(p) {
    const c = p.clone().sub(this.pos).applyQuaternion(this.qInv);
    const depth = -c.z;
    if (depth <= 1e-4) return { x: NaN, y: NaN, depth, front: false };
    return {
      x: ((c.x / (depth * this.tanX) + 1) / 2) * this.w,
      y: ((1 - c.y / (depth * this.tanY)) / 2) * this.h,
      depth,
      front: true
    };
  }

  /** Screen pixel of a direction (a point far away along it). */
  projectDir(dir) {
    return this.project(this.pos.clone().addScaledVector(dir, 10));
  }

  /** Where the ray through (x, y) meets the floor, or null when it does not go down. */
  floorAt(x, y) {
    const d = this.dirOf(x, y);
    if (d.y > -0.02) return null;
    return this.pos.clone().addScaledVector(d, this.pos.y / -d.y);
  }

  onScreen(p, margin = 0) {
    return p.front && p.x >= -margin && p.y >= -margin && p.x <= this.w + margin && p.y <= this.h + margin;
  }
}

/**
 * A silhouette seen in one frame: box in screen pixels of that frame, a gw×gh grid of 0..255, and the view
 * it was seen with. sample() answers "is this pixel of the CURRENT view inside the silhouette?".
 */
export function sampleMask(mask, viewNow, x, y) {
  const s = mask.view.projectDir(viewNow.dirOf(x, y));
  if (!s.front) return 0;
  const gx = Math.floor(((s.x - mask.box.x) / mask.box.w) * mask.gw);
  const gy = Math.floor(((s.y - mask.box.y) / mask.box.h) * mask.gh);
  if (gx < 0 || gy < 0 || gx >= mask.gw || gy >= mask.gh) return 0;
  return mask.data[gy * mask.gw + gx];
}

/** Screen box of a mask as seen in the current view (corners re-projected). */
export function maskBoxNow(mask, viewNow) {
  const b = mask.box;
  let x0 = Infinity, y0 = Infinity, x1 = -Infinity, y1 = -Infinity;
  for (const [x, y] of [[b.x, b.y], [b.x + b.w, b.y], [b.x, b.y + b.h], [b.x + b.w, b.y + b.h]]) {
    const p = viewNow.projectDir(mask.view.dirOf(x, y));
    if (!p.front) return null;
    x0 = Math.min(x0, p.x); y0 = Math.min(y0, p.y); x1 = Math.max(x1, p.x); y1 = Math.max(y1, p.y);
  }
  return { x: x0, y: y0, w: x1 - x0, h: y1 - y0 };
}
