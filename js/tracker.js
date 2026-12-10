import { distanceTo } from "./signature.js";

// Boxes are {x, y, w, h} in video pixel coordinates.

export function iou(a, b) {
  const x1 = Math.max(a.x, b.x), y1 = Math.max(a.y, b.y);
  const x2 = Math.min(a.x + a.w, b.x + b.w), y2 = Math.min(a.y + a.h, b.y + b.h);
  const inter = Math.max(0, x2 - x1) * Math.max(0, y2 - y1);
  const union = a.w * a.h + b.w * b.h - inter;
  return union > 0 ? inter / union : 0;
}

export function containsPoint(b, p) {
  return p.x >= b.x && p.x <= b.x + b.w && p.y >= b.y && p.y <= b.y + b.h;
}

/** Rough body hitbox estimated from the face box (head ≈ 1/7 of body height). */
export function bodyBox(face) {
  return { x: face.x - face.w * 1.25, y: face.y - face.h * 0.3, w: face.w * 3.5, h: face.h * 7 };
}

/**
 * Identifies faces against nearby players and keeps an identity for a short
 * time when the face turns away or detection drops for a moment.
 */
export class Tracker {
  constructor(cfg) {
    this.cfg = cfg;
    this.tracks = [];
    this.nextId = 1;
  }

  /**
   * @param faces      [{box, descriptor}]
   * @param candidates nearby players [{id, name, signature}]
   * @param now        timestamp in ms
   */
  update(faces, candidates, now) {
    const used = new Set();
    const next = [];

    for (const f of faces) {
      // Best candidate for this face.
      let best = null, bestDist = Infinity;
      for (const c of candidates) {
        const d = distanceTo(c.signature, f.descriptor);
        if (d < bestDist) { bestDist = d; best = c; }
      }
      const matched = best && bestDist <= this.cfg.matchDistance ? best : null;

      // Same person as in a previous frame?
      let prev = null, prevIoU = 0;
      for (const t of this.tracks) {
        if (used.has(t.id)) continue;
        const v = iou(t.box, f.box);
        if (v > prevIoU) { prevIoU = v; prev = t; }
      }
      if (prevIoU < 0.2) prev = null;
      if (prev) used.add(prev.id);

      const track = {
        id: prev ? prev.id : this.nextId++,
        box: f.box,
        visible: true,
        lastSeen: now,
        bestName: best ? best.name : null,
        bestDist: Number.isFinite(bestDist) ? bestDist : null,
        playerId: null, name: null, identifiedAt: null
      };
      if (matched) {
        track.playerId = matched.id;
        track.name = matched.name;
        track.identifiedAt = now;
      } else if (prev && prev.playerId && now - prev.identifiedAt < this.cfg.identityMemoryMs) {
        track.playerId = prev.playerId;
        track.name = prev.name;
        track.identifiedAt = prev.identifiedAt;
      }
      next.push(track);
    }

    // Identified people whose face vanished for a moment stay as "ghosts".
    for (const t of this.tracks) {
      if (!used.has(t.id) && t.playerId && now - t.lastSeen < this.cfg.identityMemoryMs) {
        next.push({ ...t, visible: false });
      }
    }

    this.tracks = next;
    return next;
  }
}
