// What the game knows about the real room: furniture (anchors) with their silhouettes, people, depth scans,
// and validated places where virtual things may stand (spots).
// Everything is anchored by DIRECTION from the player (the page only knows how the phone turns, not where it is).
import * as THREE from "../../vendor/three.bundle.js";
import { sampleMask, maskBoxNow } from "./view.js";
import { topContour, sideContour, flatRuns, coverage, judge, depthAgrees } from "./placement.js";

// Furniture the camera can name. depth: how deep it is (m), typH: usual height, hide: monsters may hide behind it.
// v20 (owner, 14 Dec): monsters stand WHOLE next to furniture ("beside"), never half behind it. The older
// hiding poses (over / side / under) stay in the code but no furniture uses them.
export const FURNITURE = {
  couch: { depth: 0.9, typH: 0.85, hide: true, poses: ["beside"] },
  chair: { depth: 0.5, typH: 0.9, hide: true, poses: ["beside"] },
  "dining table": { depth: 0.9, typH: 0.75, hide: true, poses: ["beside"] },
  bed: { depth: 1.9, typH: 0.55, hide: true, poses: ["beside"] },
  "potted plant": { depth: 0.4, typH: 0.8, hide: true, poses: ["beside"] }
};

const ROWS = 9, COLS = 7;
let nextId = 1;

export class SceneModel {
  constructor(cfg) {
    this.cfg = cfg;
    this.anchors = [];
    this.persons = [];
    this.scans = [];
    this.version = 0;          // bumps whenever mattes change (the matte layer re-syncs)
    this.lastRefusal = "";
    this.invalidatedAt = 0;
  }

  // ------------------------------------------------------------------ input

  /**
   * One detection result. furniture/persons: [{label, score, box, mask: {box, gw, gh, data}}] in SCREEN pixels of
   * the frame, view: View of that frame.
   */
  ingest({ furniture = [], persons = [] }, view, now) {
    const c = this.cfg.scene;
    this.persons = persons.filter(p => p.mask).map(p => ({
      id: `p${nextId++}`, kind: "person", at: now,
      mask: { ...p.mask, view, version: nextId },
      dist: personDistance(p.box, view, c)
    }));
    for (const f of furniture) {
      const kind = FURNITURE[f.label];
      if (!kind || !f.mask || f.score < c.anchorMinScore) continue;
      const mask = { ...f.mask, view, version: nextId++ };
      const centre = view.dirOf(f.box.x + f.box.w / 2, f.box.y + f.box.h / 2);
      let a = this.anchors.find(x => x.label === f.label && x.dir.angleTo(centre) < c.anchorMatchRad);
      const near = furnitureDistance(f.mask, view, kind, c);
      if (a) {
        a.dir.lerp(centre, 0.4).normalize();
        if (near != null) a.geomNear = a.geomNear == null ? near : a.geomNear + (near - a.geomNear) * 0.35;
        a.iou = maskIou(a.mask, mask, view);
        a.mask = mask;
        a.count++;
        a.score = Math.max(a.score * 0.8, f.score);
      } else {
        if (near == null) continue;
        if (this.anchors.length >= c.maxAnchors) this.anchors.sort((p, q) => p.seenAt - q.seenAt).shift();
        a = { id: `a${nextId++}`, label: f.label, kind, dir: centre, near, geomNear: near, mask, count: 1, score: f.score, iou: 0 };
        this.anchors.push(a);
      }
      a.seenAt = now;
      a.depthNear = this.depthNear(a, view);
      a.near = a.depthNear ?? a.geomNear;
    }
    this.version++;
  }

  /** The player walked: every direction-based fact is wrong now. */
  invalidate(now) {
    this.anchors = [];
    this.persons = [];
    this.scans = [];
    this.invalidatedAt = now;
    this.version++;
  }

  // ------------------------------------------------------------------ freshness

  /** An anchor is trusted when its silhouette was confirmed recently, or when it is out of sight (nothing to confirm). */
  anchorAlive(a, view, now) {
    if (!a || !this.anchors.includes(a)) return false;
    if (now - a.seenAt <= this.cfg.scene.onScreenGraceMs) return true;
    const b = maskBoxNow(a.mask, view);
    const visible = b && b.x + b.w * 0.25 > 0 && b.x + b.w * 0.75 < view.w && b.y + b.h * 0.25 > 0 && b.y + b.h * 0.75 < view.h;
    return !visible; // on screen but not detected for a while: do not trust it
  }

  /** Drop anchors that are on screen and have not been seen for a long time. */
  prune(view, now) {
    const before = this.anchors.length;
    this.anchors = this.anchors.filter(a => this.anchorAlive(a, view, now) || now - a.seenAt < this.cfg.scene.dropAfterMs);
    this.persons = this.persons.filter(p => now - p.at <= this.cfg.scene.personMaxAgeMs);
    if (this.anchors.length !== before) this.version++;
  }

  /** Silhouettes that hide virtual things right now: [{id, kind, mask, dist}]. */
  mattes(view, now) {
    const out = [];
    for (const a of this.anchors) if (this.anchorAlive(a, view, now)) out.push({ id: a.id, kind: "furniture", mask: a.mask, dist: a.near });
    for (const p of this.persons) if (now - p.at <= this.cfg.scene.personMaxAgeMs) out.push({ id: p.id, kind: "person", mask: p.mask, dist: p.dist });
    return out;
  }

  /** Is screen pixel (x, y) covered by a real thing nearer than `dist` meters? */
  isHidden(view, x, y, dist, now, mattes = null) {
    for (const m of mattes || this.mattes(view, now)) {
      if (m.dist < dist && sampleMask(m.mask, view, x, y) >= 128) return true;
    }
    return false;
  }

  // ------------------------------------------------------------------ depth scans (filled by the depth worker)

  addScan(scan) {
    this.scans.push(scan);
    const max = this.cfg.scan.maxScans;
    if (this.scans.length > max) {
      // replace the one closest in direction to the new scan
      const fwd = scan.forward;
      let worst = 0, wi = 0;
      this.scans.slice(0, -1).forEach((s, i) => { const d = s.forward.dot(fwd); if (d > worst) { worst = d; wi = i; } });
      this.scans.splice(wi, 1);
    }
  }

  /**
   * Does a new scan agree with the furniture distances measured without depth (from where they meet the floor)?
   * A scan that fitted the wrong horizontal surface as "floor" (a sofa seat, a table top) has the wrong scale.
   * Returns {ok, compared, error}.
   */
  scanAgrees(scan) {
    const errs = [];
    for (const a of this.anchors) {
      if (a.geomNear == null || a.count < 2) continue;
      const vals = [];
      const m = a.mask;
      for (let gy = 1; gy < m.gh; gy += 2) for (let gx = 1; gx < m.gw; gx += 2) {
        if (m.data[gy * m.gw + gx] < 160) continue;
        const d = scan.distAlong(m.view.dirOf(m.box.x + ((gx + 0.5) / m.gw) * m.box.w, m.box.y + ((gy + 0.5) / m.gh) * m.box.h));
        if (d != null) vals.push(d);
      }
      if (vals.length < 8) continue;
      vals.sort((p, q) => p - q);
      errs.push(Math.abs(vals[Math.floor(vals.length * 0.3)] / a.geomNear - 1));
    }
    if (!errs.length) return { ok: !this.cfg.scan.requireFurnitureCheck, compared: 0, error: null };
    errs.sort((p, q) => p - q);
    const error = errs[errs.length >> 1];
    return { ok: error <= this.cfg.scan.maxScaleError, compared: errs.length, error };
  }

  /** Horizontal distance (m) of the real surface seen at screen pixel (x, y), from the newest scan that covers it. */
  depthAt(view, x, y) {
    if (!this.scans.length) return null;
    const dir = view.dirOf(x, y);
    for (let i = this.scans.length - 1; i >= 0; i--) {
      const r = this.scans[i].distAlong(dir);
      if (r != null) return r;
    }
    return null;
  }

  /** Is the floor really visible at this pixel (per depth scan)? null when unknown. */
  floorAt(view, x, y) {
    if (!this.scans.length) return null;
    const dir = view.dirOf(x, y);
    for (let i = this.scans.length - 1; i >= 0; i--) {
      const r = this.scans[i].isFloor(dir);
      if (r != null) return r;
    }
    return null;
  }

  /** Is this pixel (of any view) inside a known furniture or person silhouette? Used to keep them out of the floor fit. */
  insideKnown(view, x, y) {
    for (const a of this.anchors) if (sampleMask(a.mask, view, x, y) >= 128) return true;
    for (const p of this.persons) if (sampleMask(p.mask, view, x, y) >= 128) return true;
    return false;
  }

  /** Front distance of an anchor from depth (median over its silhouette), or null. */
  depthNear(a, view) {
    if (!this.scans.length) return null;
    const m = a.mask, vals = [];
    for (let gy = 1; gy < m.gh; gy += 2) for (let gx = 1; gx < m.gw; gx += 2) {
      if (m.data[gy * m.gw + gx] < 160) continue;
      const x = m.box.x + ((gx + 0.5) / m.gw) * m.box.w, y = m.box.y + ((gy + 0.5) / m.gh) * m.box.h;
      const d = this.depthAt(m.view, x, y);
      if (d != null) vals.push(d);
    }
    if (vals.length < 8) return null;
    vals.sort((p, q) => p - q);
    return vals[Math.floor(vals.length * 0.3)]; // the nearer part of it (its front)
  }

  // ------------------------------------------------------------------ places for virtual things

  /**
   * A validated place for a thing {height, botY, topY, radius, hover} or null (then nothing is placed).
   * opts: {avoid: [spot], prefer: "hide"|"open"}
   */
  requestSpot(thing, view, now, opts = {}) {
    const c = this.cfg.spot;
    const mattes = this.mattes(view, now);
    let best = null;
    const reasons = {};
    const note = r => { reasons[r] = (reasons[r] || 0) + 1; };
    for (const a of opts.openOnly ? [] : this.anchors) {
      if (!a.kind.hide || !this.anchorAlive(a, view, now)) { note("anchor not usable"); continue; }
      if (a.count < c.anchorMinCount || (a.count > 1 && a.iou < c.anchorMinIou)) { note("anchor not stable yet"); continue; }
      if ((opts.avoid || []).some(s => s.anchorId === a.id)) continue;
      // Candidates come in groups (one edge, increasing distance). Per group take the NEAREST valid distance:
      // a monster right behind the sofa looks natural; one far behind it looks lost.
      const done = new Set();
      for (const cand of this._candidates(a, thing)) {
        if (done.has(cand.group)) continue;
        const res = this.check({ ...cand, anchorId: a.id }, thing, view, now, mattes);
        if (!res.ok) { note(res.reason); continue; }
        const score = res.score * Math.min(1, a.score / 0.6);
        if (score < c.minConfidence) { note("low confidence"); continue; }
        done.add(cand.group);
        if (!best || score > best.score) best = { ...cand, id: `s${nextId++}`, anchorId: a.id, score, at: now, depthKnown: res.depthKnown };
      }
    }
    if (!best && opts.allowOpen) best = this._openSpot(thing, view, now, mattes, note, opts.avoid || []);
    this.lastRefusal = best ? "" : Object.entries(reasons).sort((p, q) => q[1] - p[1]).map(([r, n]) => `${r}×${n}`).slice(0, 3).join(", ") || "no furniture seen";
    return best;
  }

  /** Candidate poses behind/next to/under one piece of furniture (positions on the floor, in meters). */
  _candidates(a, thing) {
    const c = this.cfg.spot, m = a.mask, out = [];
    const dirAt = (gx, gy) => m.view.dirOf(m.box.x + (gx / m.gw) * m.box.w, m.box.y + (gy / m.gh) * m.box.h);
    const dMin = Math.max(a.near + a.kind.depth + thing.radius * 0.6, this.cfg.monsterMinDist);
    const ranges = d0 => { const r = []; for (let d = d0; d <= d0 + c.searchMeters; d += c.searchStep) r.push(d); return r; };
    const horiz = d => new THREE.Vector3(d.x, 0, d.z).normalize();
    const minElev = (c.minEdgeElevationDeg * Math.PI) / 180;
    if (a.kind.poses.includes("over")) {
      const runs = flatRuns(topContour(m), 1, 3).sort((p, q) => (q.end - q.start) - (p.end - p.start)).slice(0, 3);
      for (const run of runs) {
        const e = dirAt(run.mid + 0.5, run.value);
        if (Math.asin(e.y) < minElev) continue; // looking down onto a surface: no "behind" there
        for (const d of ranges(dMin)) out.push({ pose: "over", h: horiz(e), dist: d, group: `over${run.mid}` });
      }
    }
    if (a.kind.poses.includes("side")) {
      for (const side of [-1, 1]) {
        const runs = flatRuns(sideContour(m, side), 1, 4).sort((p, q) => (q.end - q.start) - (p.end - p.start)).slice(0, 1);
        for (const run of runs) {
          const e = dirAt(run.value + (side > 0 ? 1 : 0), run.mid + 0.5);
          for (const d of ranges(dMin)) out.push({ pose: "side", side, h: horiz(e), dist: d, group: `side${side}` });
        }
      }
    }
    if (a.kind.poses.includes("beside")) {
      // standing on the floor just outside the furniture's left or right edge, about level with its front
      for (const side of [-1, 1]) {
        const runs = flatRuns(sideContour(m, side), 1, 2).sort((p, q) => (q.end - q.start) - (p.end - p.start)).slice(0, 1);
        for (const run of runs) {
          const e = horiz(dirAt(run.value + (side > 0 ? 1 : 0), run.mid + 0.5));
          const right = new THREE.Vector3(-e.z, 0, e.x);
          for (let d = a.near + thing.radius * 0.5; d <= a.near + a.kind.depth * 0.6; d += c.searchStep) {
            const off = Math.atan2(thing.radius + c.besideGap, Math.max(0.5, d));
            const h = e.clone().addScaledVector(right, side * Math.tan(off)).normalize();
            out.push({ pose: "beside", side, h, dist: Math.max(d, this.cfg.monsterMinDist * 0.6), group: `beside${side}` });
          }
        }
      }
    }
    if (a.kind.poses.includes("under") && thing.height <= c.underMaxHeight && !thing.hover) {
      const e = dirAt(m.gw / 2, m.gh * 0.85);
      for (let d = a.near + 0.25; d <= a.near + a.kind.depth - 0.15; d += 0.15) out.push({ pose: "under", h: horiz(e), dist: d, group: "under" });
    }
    return out;
  }

  /** Free floor with nothing in front (needs a depth scan): only for virtual cover or props. */
  /**
   * A place out of the camera's view (v26, owner 16 Dec: "beyond the picture there is always room somewhere; part of
   * the fun is to look for it"): on the floor 70–180° to the left or right of where the phone looks, 1.8–3.5 m away.
   * Checked against the real room only once it comes into view (World3D.revalidate).
   */
  awaySpot(thing, view, avoid = []) {
    const c = this.cfg.spot;
    const fwd = view.dirOf(view.w / 2, view.h / 2);
    const yaw0 = Math.atan2(fwd.x, -fwd.z);
    for (let i = 0; i < 12; i++) {
      const turn = (Math.random() < 0.5 ? -1 : 1) * THREE.MathUtils.degToRad(c.awayMinDeg + Math.random() * (180 - c.awayMinDeg));
      const yaw = yaw0 + turn;
      const h = new THREE.Vector3(Math.sin(yaw), 0, -Math.cos(yaw));
      const dist = c.awayMinDist + Math.random() * (c.awayMaxDist - c.awayMinDist);
      if (avoid.some(o => o.h && o.h.angleTo(h) < c.openSpacingRad)) continue;
      return { pose: "away", h, dist, id: `s${nextId++}`, anchorId: null, score: 0.5, at: performance.now(), depthKnown: false };
    }
    return null;
  }

  _openSpot(thing, view, now, mattes, note, avoid) {
    if (!this.scans.length) { note("no depth for open floor"); return null; }
    const c = this.cfg.spot;
    let best = null;
    for (let i = 0; i < 24; i++) {
      const x = view.w * (0.15 + 0.7 * Math.random()), y = view.h * (0.55 + 0.35 * Math.random());
      const p = view.floorAt(x, y);
      if (!p) continue;
      const dist = Math.hypot(p.x - view.pos.x, p.z - view.pos.z);
      if (dist < c.openMinDist || dist > c.openMaxDist) continue;
      const cand = { pose: "open", h: new THREE.Vector3(p.x - view.pos.x, 0, p.z - view.pos.z).normalize(), dist };
      if (avoid.some(o => o.h && o.h.angleTo(cand.h) < c.openSpacingRad && Math.abs(o.dist - dist) < 1.0)) { note("too close to another thing"); continue; }
      const res = this.check(cand, thing, view, now, mattes);
      if (!res.ok) { note(res.reason); continue; }
      if (!best || res.score > best.score) best = { ...cand, id: `s${nextId++}`, anchorId: null, score: res.score, at: now, depthKnown: true };
    }
    return best;
  }

  /** Where the thing stands (world, feet on the floor) for a spot, with an optional lean (0..1) out of cover. */
  position(spot, thing, lean = 0) {
    const p = new THREE.Vector3(0, 0, 0);
    const cam = this._camPos || new THREE.Vector3();
    p.set(cam.x + spot.h.x * spot.dist, 0, cam.z + spot.h.z * spot.dist);
    if (spot.pose === "side" && lean) {
      const right = new THREE.Vector3(-spot.h.z, 0, spot.h.x); // screen-right of the direction
      p.addScaledVector(right, spot.side * lean * thing.radius * this.cfg.spot.leanFraction);
    }
    return p;
  }

  /** Validate a pose against what the camera sees now. {ok, reason, score, depthKnown, cov} */
  check(spot, thing, view, now, mattes = null) {
    this._camPos = view.pos;
    const c = this.cfg.spot;
    mattes = mattes || this.mattes(view, now);
    const p = this.position(spot, thing);
    // A hider hides behind ITS furniture only. Anything else in front of it (a person, other furniture) makes the
    // place unusable: people move, and two covers would not look like hiding.
    const own = spot.anchorId ? mattes.filter(m => m.id === spot.anchorId) : [];
    const others = mattes.filter(m => m.id !== spot.anchorId);
    const grid = this.sampleThing(p, thing, view, spot.dist, now, own, others);
    if (!grid) return { ok: false, reason: "behind the camera" };
    if (grid.blocked > c.blockedMax) return { ok: false, reason: "something else in front" };
    const cov = coverage(grid);
    const pose = spot.pose === "open" ? "open" : spot.pose;
    const verdict = judge(pose, cov, c);
    if (!verdict.ok) return { ...verdict, cov };
    const dep = depthAgrees(grid, spot.dist, thing.radius + c.roomBehind, c);
    if (!dep.ok) return { ok: false, reason: dep.reason, cov };
    if (!dep.known && !c.allowWithoutDepth[pose]) return { ok: false, reason: "needs depth", cov };
    if (pose === "open") {
      // the floor under its feet must really be floor
      const f = view.project(p);
      if (this.floorAt(view, f.x, f.y) !== true) return { ok: false, reason: "no floor there", cov };
    }
    return { ok: true, score: verdict.score * (dep.known ? 1 : c.noDepthFactor), depthKnown: dep.known, cov };
  }

  /** ROWS×COLS samples over the thing's outline (an ellipse inside its screen rectangle). */
  sampleThing(p, thing, view, dist, now, mattes, others = []) {
    const toCam = new THREE.Vector3(view.pos.x - p.x, 0, view.pos.z - p.z).normalize();
    const right = new THREE.Vector3(-toCam.z, 0, toCam.x).multiplyScalar(thing.radius);
    const pts = [];
    for (const y of [thing.botY, thing.topY]) for (const s of [-1, 1]) pts.push(view.project(p.clone().add(new THREE.Vector3(0, y, 0)).addScaledVector(right, s)));
    if (pts.some(q => !q.front)) return null;
    const x0 = Math.min(...pts.map(q => q.x)), x1 = Math.max(...pts.map(q => q.x));
    const y0 = Math.min(...pts.map(q => q.y)), y1 = Math.max(...pts.map(q => q.y));
    const grid = [];
    let blocked = 0, counted = 0;
    for (let r = 0; r < ROWS; r++) {
      const row = [];
      for (let k = 0; k < COLS; k++) {
        const u = (k + 0.5) / COLS, v = (r + 0.5) / ROWS;
        const x = x0 + u * (x1 - x0), y = y0 + v * (y1 - y0);
        const inside = ((u - 0.5) / 0.5) ** 2 + ((v - 0.5) / 0.55) ** 2 <= 1;
        const onScreen = x >= 0 && y >= 0 && x <= view.w && y <= view.h;
        const hidden = inside && onScreen && this.isHidden(view, x, y, dist - thing.radius * 0.5, now, mattes);
        if (inside && onScreen && !hidden && others.length && this.isHidden(view, x, y, dist - thing.radius * 0.5, now, others)) blocked++;
        if (inside && onScreen) counted++;
        const realDepth = inside && onScreen && !hidden ? this.depthAt(view, x, y) : null;
        row.push({ x, y, inside, onScreen, hidden, realDepth });
      }
      grid.push(row);
    }
    grid.rect = { x: x0, y: y0, w: x1 - x0, h: y1 - y0 };
    grid.blocked = counted ? blocked / counted : 0;
    return grid;
  }

  /** Is a spot still trustworthy (its furniture alive)? */
  spotAlive(spot, view, now) {
    if (!spot) return false;
    if (!spot.anchorId) return this.invalidatedAt < spot.at;
    return this.anchorAlive(this.anchors.find(a => a.id === spot.anchorId), view, now);
  }
}

// ------------------------------------------------------------------ distance estimates (no depth)

/** Front distance of furniture from where its silhouette meets the floor, else from its usual height. */
export function furnitureDistance(mask, view, kind, c) {
  const { gw, gh, data, box } = mask;
  let bottom = -1;
  for (let gy = gh - 1; gy >= 0 && bottom < 0; gy--) {
    let n = 0;
    for (let gx = Math.floor(gw * 0.2); gx < Math.ceil(gw * 0.8); gx++) if (data[gy * gw + gx] >= 128) n++;
    if (n >= Math.max(2, gw * 0.15)) bottom = gy;
  }
  if (bottom < 0) return null;
  const yb = box.y + ((bottom + 1) / gh) * box.h, xc = box.x + box.w / 2;
  if (yb < view.h - 6) {
    const p = view.floorAt(xc, yb);
    if (p) return clamp(Math.hypot(p.x - view.pos.x, p.z - view.pos.z), 0.8, 6);
  }
  // bottom cut by the screen edge: its top is at its usual height
  const top = topContour(mask);
  const col = Math.floor(gw / 2);
  if (top[col] < 0 || box.y + (top[col] / gh) * box.h <= 6) return null;
  const d = view.dirOf(xc, box.y + (top[col] / gh) * box.h);
  const drop = view.pos.y - kind.typH;
  if (d.y > -0.04 || drop <= 0.05) return null;
  return clamp((drop / -d.y) * Math.hypot(d.x, d.z), 0.8, 6);
}

function personDistance(box, view, c) {
  if (box.y + box.h < view.h - 6) {
    const p = view.floorAt(box.x + box.w / 2, box.y + box.h);
    if (p) return clamp(Math.hypot(p.x - view.pos.x, p.z - view.pos.z), 0.5, 8);
  }
  return c.personDefaultDist;
}

/** Overlap of two silhouettes, after moving the old one into the new view. */
function maskIou(a, b, view) {
  if (!a) return 0;
  const ba = maskBoxNow(a, view), bb = b.box;
  if (!ba) return 0;
  const x0 = Math.max(ba.x, bb.x), y0 = Math.max(ba.y, bb.y), x1 = Math.min(ba.x + ba.w, bb.x + bb.w), y1 = Math.min(ba.y + ba.h, bb.y + bb.h);
  if (x1 <= x0 || y1 <= y0) return 0;
  let inter = 0, uni = 0;
  const N = 12;
  for (let i = 0; i < N; i++) for (let j = 0; j < N; j++) {
    const x = Math.min(ba.x, bb.x) + ((i + 0.5) / N) * (Math.max(ba.x + ba.w, bb.x + bb.w) - Math.min(ba.x, bb.x));
    const y = Math.min(ba.y, bb.y) + ((j + 0.5) / N) * (Math.max(ba.y + ba.h, bb.y + bb.h) - Math.min(ba.y, bb.y));
    const ia = sampleMask(a, view, x, y) >= 128, ib = sampleMask(b, view, x, y) >= 128;
    if (ia && ib) inter++;
    if (ia || ib) uni++;
  }
  return uni ? inter / uni : 0;
}

const clamp = (v, a, b) => Math.max(a, Math.min(b, v));
