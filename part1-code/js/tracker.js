import { cosine, simTo, normalize, median } from "./signature.js";

// Boxes are {x, y, w, h} in camera pixel coordinates.

export function iou(a, b) {
  const x1 = Math.max(a.x, b.x), y1 = Math.max(a.y, b.y);
  const x2 = Math.min(a.x + a.w, b.x + b.w), y2 = Math.min(a.y + a.h, b.y + b.h);
  const inter = Math.max(0, x2 - x1) * Math.max(0, y2 - y1);
  const union = a.w * a.h + b.w * b.h - inter;
  return union > 0 ? inter / union : 0;
}

/** Fraction of box `a` that lies inside box `b`. */
export function insideFraction(a, b) {
  const x1 = Math.max(a.x, b.x), y1 = Math.max(a.y, b.y);
  const x2 = Math.min(a.x + a.w, b.x + b.w), y2 = Math.min(a.y + a.h, b.y + b.h);
  const inter = Math.max(0, x2 - x1) * Math.max(0, y2 - y1);
  return a.w * a.h > 0 ? inter / (a.w * a.h) : 0;
}

export function containsPoint(b, p) {
  return p.x >= b.x && p.x <= b.x + b.w && p.y >= b.y && p.y <= b.y + b.h;
}

/** Rough body box estimated from a face box (head ≈ 1/7 of body height). */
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
 * Per-player threshold: at least cfg.matchSim, and clearly above how similar this player's
 * samples are to any OTHER registered player's samples (family look-alikes).
 */
export function prepareCandidates(nearby, everyone, cfg, crossSim) {
  return nearby.map(c => {
    let closestOther = -1;
    for (const p of everyone) if (p.id !== c.id) closestOther = Math.max(closestOther, crossSim(c.signature, p.signature));
    const threshold = Math.min(cfg.maxPlayerThreshold, Math.max(cfg.matchSim, closestOther + cfg.impostorGap));
    return { id: c.id, name: c.name, signature: c.signature, age: c.signature.age, threshold, closestOther };
  });
}

/**
 * Identity from recent good face frames: {kind: "player"|"unknown", playerId, name, best}.
 * Strict on purpose: a player is confirmed only with several clear, consistent frames.
 */
export function decideIdentity(frames, candidates, cfg) {
  if (frames.length < cfg.voteMin || !candidates.length) return { kind: "unknown", best: null };
  const trackAge = median(frames.map(f => f.age));
  const scored = candidates
    .map(c => ({ c, med: median(frames.map(f => f.sims[c.id])) }))
    .filter(s => Number.isFinite(s.med))
    .sort((a, b) => b.med - a.med);
  if (!scored.length) return { kind: "unknown", best: null };
  const [top, second] = scored;
  const best = { name: top.c.name, sim: top.med, threshold: top.c.threshold };
  const clear = !second || top.med - second.med >= cfg.minMarginSim;
  if (top.med >= top.c.threshold && clear && ageOk(trackAge, top.c.age, cfg)) {
    return { kind: "player", playerId: top.c.id, name: top.c.name, best, self: !!top.c.self };
  }
  // Looks like the shooter himself, even if not certain: never an NPC target.
  if (top.c.self && top.med >= cfg.matchSim - cfg.uncertainBand) return { kind: "unknown", best, self: true };
  return { kind: "unknown", best };
}

/**
 * Turns one frame's detections into "people":
 *  - every detected person (any angle/distance), unless it is inside a TV/laptop/phone screen
 *  - faces are attached to the person they belong to
 *  - a face without a detected body counts only if it is NOT on a screen and looks real
 * Returns [{box (body), face|null, hasBody}].
 */
export function buildEntities(scene, cfg) {
  const onScreen = b => scene.screens.some(s => insideFraction(b, s.box) >= cfg.screenOverlap);
  const ents = scene.persons
    .filter(p => !onScreen(p.box))
    .map(p => ({ box: p.box, face: null, hasBody: true }));

  for (const f of scene.faces) {
    const c = center(f.box);
    // smallest person box whose upper part contains the face
    let owner = null;
    for (const e of ents) {
      if (!e.hasBody || e.face) continue;
      const upper = { x: e.box.x, y: e.box.y - e.box.h * 0.05, w: e.box.w, h: e.box.h * 0.6 };
      if (containsPoint(upper, c) && (!owner || e.box.w * e.box.h < owner.box.w * owner.box.h)) owner = e;
    }
    if (owner) { owner.face = f; continue; }
    if (onScreen(f.box)) continue;                                   // face on a TV / screen
    if (f.real !== null && f.real < cfg.minRealScore) continue;     // looks like a photo/screen
    if (!f.quality.ok && f.quality.reason !== "angle") continue;    // too small/unsure without a body
    // A face with no detected body may only become a registered player (never an NPC):
    // faces on TVs/posters often have no body the detector can see.
    ents.push({ box: bodyBox(f.box), face: f, hasBody: false });
  }
  return ents;
}

/**
 * Tracks people between frames.
 *   kind "npc"    — a person who is not (yet) confirmed as a registered player. Shootable for 1 point.
 *   kind "player" — confirmed registered player (by face). Sticky for as long as the person is tracked,
 *                   so they stay a player when they turn away.
 *   kind "new"    — just appeared (or a face without a visible body that isn't a known player): not shown.
 * Events on a track: newTag (first time shown), promoted (npc → player).
 */
export class PersonTracker {
  constructor(cfg) {
    this.cfg = cfg;
    this.tracks = [];
    this.nextId = 1;
  }

  _match(box, used) {
    let prev = null, best = 0;
    for (const t of this.tracks) {
      if (used.has(t.id)) continue;
      const v = iou(t.box, box);
      if (v > best) { best = v; prev = t; }
    }
    if (best >= 0.25) return prev;
    const c = center(box);
    let nearest = null, nd = Infinity;
    for (const t of this.tracks) {
      if (used.has(t.id)) continue;
      const tc = center(t.box);
      const d = Math.hypot(tc.x - c.x, tc.y - c.y);
      if (d < nd) { nd = d; nearest = t; }
    }
    return nearest && nd < Math.max(box.w, nearest.box.w) * 0.6 ? nearest : null;
  }

  update(entities, candidates, now) {
    const cfg = this.cfg;
    const used = new Set();
    const next = [];

    for (const e of entities) {
      const prev = this._match(e.box, used);
      if (prev) used.add(prev.id);
      const frames = prev ? prev.frames.slice() : [];
      const f = e.face;
      const goodFace = !!(f && f.quality.ok && f.embedding);
      if (goodFace) {
        const sims = {};
        for (const c of candidates) sims[c.id] = simTo(c.signature, f.embedding);
        frames.push({ sims, age: f.age, emb: f.embedding });
        if (frames.length > cfg.voteFrames) frames.shift();
      }

      const t = {
        id: prev ? prev.id : this.nextId++,
        box: e.box,
        face: f ? f.box : null,
        hasBody: e.hasBody || !!(prev && prev.hasBody && e.hasBody),
        visible: true,
        seen: (prev ? prev.seen : 0) + 1,
        firstSeen: prev ? prev.firstSeen : now,
        lastSeen: now,
        frames,
        kind: prev ? prev.kind : "new",
        playerId: prev ? prev.playerId : null,
        name: prev ? prev.name : null,
        best: prev ? prev.best : null,
        embedding: prev ? prev.embedding : null,
        self: prev ? prev.self : false,
        newTag: false,
        promoted: false
      };

      if (goodFace) {
        const d = decideIdentity(frames, candidates, cfg);
        t.best = d.best;
        if (d.self) t.self = true;
        if (d.kind === "player" && t.kind !== "player") {
          t.promoted = t.kind === "npc" && !d.self;
          t.kind = "player";
          t.playerId = d.playerId;
          t.name = d.name;
        }
        t.embedding = normalize(frames.reduce((acc, fr) => acc.map((v, i) => v + fr.emb[i]), new Array(frames[0].emb.length).fill(0)));
      }
      if (t.kind === "new" && t.hasBody && t.seen >= cfg.npcMinFrames) t.kind = "npc";
      if (t.kind === "npc" && !e.hasBody && !(prev && prev.hasBody)) t.kind = "new";
      t.newTag = t.kind !== "new" && (!prev || prev.kind === "new");
      next.push(t);
    }

    // People who disappeared for a moment stay as "ghosts" (keeps identity if they reappear).
    for (const t of this.tracks) {
      if (!used.has(t.id) && t.kind !== "new" && now - t.lastSeen < cfg.trackMemoryMs) {
        next.push({ ...t, visible: false, newTag: false, promoted: false });
      }
    }
    this.tracks = next;
    return next;
  }
}

export { cosine };
