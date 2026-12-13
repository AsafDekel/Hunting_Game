// Finger-gun aiming with MediaPipe Hands (runs on the back camera video).
//   pose  : index finger straight, middle/ring/pinky curled.
//   aim   : from the index tip, in the direction PIP → tip.
//   shoot : fold the thumb down onto the hand (like a hammer), then lift it to re-arm.
// All measures are divided by the hand size (wrist → middle knuckle), so distance doesn't matter.

const d = (a, b) => Math.hypot(a.x - b.x, a.y - b.y);

let hands = null;
let loading = null;

function loadScript(src) {
  return new Promise((resolve, reject) => {
    const s = document.createElement("script");
    s.src = src;
    s.onload = resolve;
    s.onerror = () => reject(new Error("load " + src));
    document.head.appendChild(s);
  });
}

/** Loads the hand model once (≈12 MB, cached by the service worker). */
export function loadHands(cfg) {
  if (loading) return loading;
  loading = (async () => {
    await loadScript("vendor/mphands/hands.js");
    hands = new window.Hands({ locateFile: f => `vendor/mphands/${f}` });
    hands.setOptions({
      maxNumHands: 1,
      modelComplexity: cfg.handModelComplexity,
      minDetectionConfidence: 0.5,
      minTrackingConfidence: 0.5,
      selfieMode: false
    });
    await hands.initialize();
    return hands;
  })();
  loading.catch(() => { loading = null; });
  return loading;
}

let pending = null;

/** {k: image landmarks (0..1 of the frame), w: 3D landmarks in meters} or null. */
export async function detectHand(video) {
  if (!hands || video.readyState < 2) return null;
  const res = await new Promise(resolve => {
    pending = resolve;
    hands.onResults(r => { if (pending) { const p = pending; pending = null; p(r); } });
    hands.send({ image: video }).catch(() => resolve(null));
    setTimeout(() => { if (pending === resolve) { pending = null; resolve(null); } }, 1500);
  });
  const k = res && res.multiHandLandmarks && res.multiHandLandmarks[0];
  if (!k) return null;
  return { k, w: (res.multiHandWorldLandmarks && res.multiHandWorldLandmarks[0]) || null };
}

const d3 = (a, b) => Math.hypot(a.x - b.x, a.y - b.y, a.z - b.z);

/**
 * Shape metrics of one hand. The thumb is measured in 3D (MediaPipe "world" landmarks, in meters):
 * distance from the thumb tip to the middle joint of the index finger, divided by the hand size.
 * In 3D this doesn't change when the hand turns or moves, unlike distances in the picture.
 * Measured on real frames: thumb up 0.5-0.9, folded 0.30-0.42.
 */
export function handMetrics(k, w) {
  const size = d(k[0], k[9]) || 1e-6;
  const ext = (tip, pip) => d(k[tip], k[0]) / (d(k[pip], k[0]) || 1e-6);
  const thumb = w ? d3(w[4], w[6]) / (d3(w[0], w[9]) || 1e-6) : d(k[4], k[6]) / size;
  return {
    size,
    index: ext(8, 6),
    others: [ext(12, 10), ext(16, 14), ext(20, 18)],
    thumb
  };
}

export function isFingerGun(m, cfg) {
  const curled = m.others.filter(r => r < cfg.handCurledMax).length;
  return m.index > cfg.handIndexMin && curled >= 2;
}

/**
 * Turns hand frames into aim + trigger events.
 * update() returns { gun, aim:{x,y,dx,dy} (video 0..1), fired, armed }.
 */
export class FingerGun {
  constructor(cfg) {
    this.cfg = cfg;
    this.armed = false;
    this.thumbMax = 0;
    this.lastShot = 0;
    this.history = [];   // recent aims, to shoot where you aimed *before* the thumb moved the hand
    this.lastSeen = 0;
    this.gunFrames = 0;
  }

  update(hand, now) {
    const cfg = this.cfg;
    const k = hand && hand.k;
    if (!k) {
      this.gunFrames = 0;
      this.foldFrames = 0;
      return { gun: false, seen: now - this.lastSeen < cfg.handLostMs };
    }
    const m = handMetrics(k, hand.w);
    const gun = isFingerGun(m, cfg);
    this.gunFrames = gun ? this.gunFrames + 1 : 0;

    // how fast the hand moves (hand sizes per second): moving hands give bad thumb readings
    const wrist = k[0];
    const dt = Math.max(1, now - (this.lastT || now - 66));
    const speed = this.lastWrist ? d(wrist, this.lastWrist) / m.size / (dt / 1000) : 0;
    this.lastWrist = wrist; this.lastT = now;
    if (speed > cfg.handStillSpeed) this.movingUntil = now + 150;
    const moving = now < (this.movingUntil || 0);

    if (!gun) { this.armed = false; this.foldFrames = 0; return { gun: false, seen: true, k }; }
    this.lastSeen = now;

    const tip = k[8], pip = k[6];
    let dx = tip.x - pip.x, dy = tip.y - pip.y;
    const len = Math.hypot(dx, dy) || 1e-6;
    dx /= len; dy /= len;
    // smooth the jitter of the hand model (but follow quick moves)
    const p = this.smooth;
    const a = p && now - p.t < 300 ? cfg.aimSmoothing : 1;
    const aim = p && a < 1 ? {
      x: p.x + (tip.x - p.x) * a, y: p.y + (tip.y - p.y) * a,
      dx: p.dx + (dx - p.dx) * a, dy: p.dy + (dy - p.dy) * a, t: now
    } : { x: tip.x, y: tip.y, dx, dy, t: now };
    const l2 = Math.hypot(aim.dx, aim.dy) || 1e-6;
    aim.dx /= l2; aim.dy /= l2;
    this.smooth = aim;
    this.history.push(aim);
    while (this.history.length && now - this.history[0].t > 600) this.history.shift();

    // Thumb trigger:
    //  armed  = thumb up (above thumbUp) for 2 frames; its level is remembered as the "up" baseline
    //  fire   = thumb at least thumbDropRatio below that baseline AND under thumbDown,
    //           for 2 frames in a row (1 frame if very deep), while the hand is not moving
    const t = m.thumb;
    if (t > cfg.thumbUp) {
      this.upFrames = (this.upFrames || 0) + 1;
      this.baseline = this.baseline ? Math.max(t, this.baseline * 0.9 + t * 0.1) : t;
      if (this.upFrames >= 2 && !this.armed && !moving) this.armed = true;
    } else this.upFrames = 0;
    const folded = t < cfg.thumbDown && t < (this.baseline || cfg.thumbUp) * cfg.thumbDropRatio;
    this.foldFrames = folded && !moving ? (this.foldFrames || 0) + 1 : 0;
    let fired = false;
    if (this.armed && (this.foldFrames >= 2 || (this.foldFrames >= 1 && t < cfg.thumbDeep)) &&
        now - this.lastShot > cfg.handShotCooldownMs && this.gunFrames >= 3) {
      fired = true;
      this.armed = false;
      this.baseline = 0;
      this.lastShot = now;
    }
    // where it was aimed just before the thumb started to move
    const before = this.history.find(h => now - h.t <= cfg.aimBackMs) || aim;
    const fold = this.armed ? Math.max(0, Math.min(1, ((this.baseline || cfg.thumbUp) - t) / ((this.baseline || cfg.thumbUp) - cfg.thumbDeep))) : 0;
    return { gun: true, seen: true, k, aim, fireAim: fired ? before : null, fired, armed: this.armed, thumb: t, fold, moving };
  }
}
