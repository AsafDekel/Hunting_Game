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

export function median(values) {
  if (!values.length) return Infinity;
  const s = [...values].sort((a, b) => a - b);
  const m = Math.floor(s.length / 2);
  return s.length % 2 ? s[m] : (s[m - 1] + s[m]) / 2;
}

const center = b => ({ x: b.x + b.w / 2, y: b.y + b.h / 2 });

/**
 * Follows faces from frame to frame and identifies them against nearby players.
 *
 * Accuracy measures:
 *  - Voting: a track remembers its distance to every candidate over the last
 *    `voteFrames` frames and uses the MEDIAN, so one bad frame (blur, angle)
 *    doesn't decide. One very close frame (`strongMatchDistance`) is enough.
 *  - Ambiguity: if two players are almost equally close, nobody is identified.
 *  - Too far: tiny faces give unreliable descriptors, so they are labelled
 *    "too far" instead of "not a player".
 *  - Memory: an identity survives `identityMemoryMs` after the face turns away.
 */
export class Tracker {
  constructor(cfg) {
    this.cfg = cfg;
    this.tracks = [];
    this.nextId = 1;
  }

  _findPrevious(box, used) {
    let prev = null, best = 0;
    for (const t of this.tracks) {
      if (used.has(t.id)) continue;
      const v = iou(t.box, box);
      if (v > best) { best = v; prev = t; }
    }
    if (best >= 0.2) return prev;
    // Fast movement: fall back to the nearest center within one face width.
    const c = center(box);
    let nearest = null, nd = Infinity;
    for (const t of this.tracks) {
      if (used.has(t.id)) continue;
      const tc = center(t.box);
      const d = Math.hypot(tc.x - c.x, tc.y - c.y);
      if (d < nd) { nd = d; nearest = t; }
    }
    return nearest && nd < Math.max(box.w, nearest.box.w) ? nearest : null;
  }

  update(faces, candidates, now) {
    const cfg = this.cfg;
    const used = new Set();
    const next = [];

    for (const f of faces) {
      const prev = this._findPrevious(f.box, used);
      if (prev) used.add(prev.id);

      const tooSmall = f.box.w < cfg.minFacePx;
      const history = {};
      if (prev) for (const [id, arr] of Object.entries(prev.history)) history[id] = [...arr];

      // Distances this frame.
      const frame = [];
      if (!tooSmall) {
        for (const c of candidates) {
          const d = distanceTo(c.signature, f.descriptor);
          frame.push({ c, d });
          const h = history[c.id] || (history[c.id] = []);
          h.push(d);
          if (h.length > cfg.voteFrames) h.shift();
        }
      }
      frame.sort((a, b) => a.d - b.d);

      // Median over recent frames, per candidate.
      const voted = candidates
        .map(c => ({ c, med: median(history[c.id] || []), n: (history[c.id] || []).length }))
        .filter(v => v.n > 0)
        .sort((a, b) => a.med - b.med);

      let matched = null;
      const clearOf = (list, key, best) => list.length < 2 || list[1][key] - best[key] >= cfg.ambiguityMargin;
      if (frame.length && frame[0].d <= cfg.strongMatchDistance && clearOf(frame, "d", frame[0])) {
        matched = frame[0].c;
      } else if (voted.length && voted[0].n >= 2 && voted[0].med <= cfg.matchDistance && clearOf(voted, "med", voted[0])) {
        matched = voted[0].c;
      }

      const shown = voted[0] || null;
      const track = {
        id: prev ? prev.id : this.nextId++,
        box: f.box,
        visible: true,
        tooSmall,
        lastSeen: now,
        history,
        bestName: shown ? shown.c.name : null,
        bestDist: shown ? shown.med : null,
        playerId: null, name: null, identifiedAt: null,
        newlyIdentified: false
      };
      if (matched) {
        track.playerId = matched.id;
        track.name = matched.name;
        track.identifiedAt = now;
      } else if (prev && prev.playerId && now - prev.identifiedAt < cfg.identityMemoryMs) {
        track.playerId = prev.playerId;
        track.name = prev.name;
        track.identifiedAt = prev.identifiedAt;
      }
      track.newlyIdentified = !!track.playerId && (!prev || prev.playerId !== track.playerId);
      next.push(track);
    }

    // Identified people whose face vanished for a moment stay as "ghosts".
    for (const t of this.tracks) {
      if (!used.has(t.id) && t.playerId && now - t.lastSeen < cfg.identityMemoryMs) {
        next.push({ ...t, visible: false, newlyIdentified: false });
      }
    }

    this.tracks = next;
    return next;
  }
}
