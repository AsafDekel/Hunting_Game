import { cosine, simTo, normalize, median } from "./signature.js";

// Boxes are {x, y, w, h} in camera pixel coordinates.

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

const center = b => ({ x: b.x + b.w / 2, y: b.y + b.h / 2 });

/** Is the estimated age plausible for this player? (Stops a child matching a grandparent.) */
export function ageOk(trackAge, playerAge, cfg) {
  if (!cfg.ageGate || !Number.isFinite(trackAge) || !Number.isFinite(playerAge)) return true;
  return Math.abs(trackAge - playerAge) <= Math.max(cfg.maxAgeDiffYears, cfg.maxAgeDiffRatio * playerAge);
}

/**
 * Follows faces between frames and tags them.
 *   kind "player" — a registered nearby player, confirmed over several good frames
 *   kind "npc"    — a clear face that is confidently NOT any nearby player
 *   kind "scan"   — not decided yet (too few good frames, poor angle, or borderline): not shootable
 *
 * Candidates: [{id, name, signature, threshold, age}] — threshold is per player (see prepareCandidates).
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

      const frames = prev ? prev.frames.slice() : []; // good-quality frames: {sims:{id:sim}, age, emb}
      const goodNow = !!(f.quality.ok && f.embedding);
      if (goodNow) {
        const sims = {};
        for (const c of candidates) sims[c.id] = simTo(c.signature, f.embedding);
        frames.push({ sims, age: f.age, emb: f.embedding });
        if (frames.length > cfg.voteFrames) frames.shift();
      }

      const track = {
        id: prev ? prev.id : this.nextId++,
        box: f.box,
        visible: true,
        quality: f.quality,
        lastSeen: now,
        frames,
        goodFrames: (prev ? prev.goodFrames : 0) + (goodNow ? 1 : 0),
        kind: "scan", playerId: null, name: null, taggedAt: prev ? prev.taggedAt : null,
        best: null, // {name, sim, threshold} for the calibration overlay
        newTag: false
      };

      // Decide only on a fresh good frame; otherwise rely on the short memory below.
      const decision = goodNow ? this._decide(frames, candidates) : { kind: "scan", best: prev ? prev.best : null };
      track.best = decision.best;
      if (decision.kind !== "scan" && frames.length >= cfg.voteMin) {
        track.kind = decision.kind;
        track.playerId = decision.playerId;
        track.name = decision.name;
        track.taggedAt = now;
      } else if (prev && prev.kind !== "scan" && now - prev.taggedAt < cfg.identityMemoryMs) {
        // Keep the last tag briefly (e.g. head turned for a moment).
        track.kind = prev.kind;
        track.playerId = prev.playerId;
        track.name = prev.name;
        track.taggedAt = prev.taggedAt;
      }
      track.newTag = track.kind !== "scan" && (!prev || prev.kind !== track.kind || prev.playerId !== track.playerId);
      track.embedding = frames.length ? normalize(frames.reduce((acc, fr) => acc.map((v, i) => v + fr.emb[i]), new Array(frames[0].emb.length).fill(0))) : null;
      next.push(track);
    }

    // Tagged people whose face vanished for a moment stay as "ghosts".
    for (const t of this.tracks) {
      if (!used.has(t.id) && t.kind !== "scan" && now - t.lastSeen < cfg.identityMemoryMs) {
        next.push({ ...t, visible: false, newTag: false });
      }
    }

    this.tracks = next;
    return next;
  }

  _decide(frames, candidates) {
    const cfg = this.cfg;
    if (frames.length < cfg.voteMin) return { kind: "scan", best: null };
    const trackAge = median(frames.map(f => f.age));
    const scored = candidates
      .map(c => ({ c, med: median(frames.map(f => f.sims[c.id])) }))
      .filter(s => Number.isFinite(s.med))
      .sort((a, b) => b.med - a.med);

    if (!scored.length) return { kind: "npc", best: null };
    const [top, second] = scored;
    const best = { name: top.c.name, sim: top.med, threshold: top.c.threshold };
    const clear = !second || top.med - second.med >= cfg.minMarginSim;

    if (top.med >= top.c.threshold && clear && ageOk(trackAge, top.c.age, cfg)) {
      return { kind: "player", playerId: top.c.id, name: top.c.name, best };
    }
    // Close to someone's threshold (or ambiguous) → don't decide; never call a real player an NPC.
    if (top.med >= top.c.threshold - cfg.uncertainBand && ageOk(trackAge, top.c.age, cfg)) {
      return { kind: "scan", best };
    }
    return { kind: "npc", best };
  }
}

/**
 * Per-player threshold: at least CONFIG.matchSim, and clearly above how similar this
 * player's samples are to any OTHER registered player's samples (family look-alikes).
 */
export function prepareCandidates(nearby, everyone, cfg, crossSim) {
  return nearby.map(c => {
    let closestOther = -1;
    for (const p of everyone) if (p.id !== c.id) closestOther = Math.max(closestOther, crossSim(c.signature, p.signature));
    const threshold = Math.min(cfg.maxPlayerThreshold, Math.max(cfg.matchSim, closestOther + cfg.impostorGap));
    return { id: c.id, name: c.name, signature: c.signature, age: c.signature.age, threshold, closestOther };
  });
}

export { cosine };
