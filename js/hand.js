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

/** Landmarks (21 points, 0..1 of the video frame) or null. */
export async function detectHand(video) {
  if (!hands || video.readyState < 2) return null;
  const res = await new Promise(resolve => {
    pending = resolve;
    hands.onResults(r => { if (pending) { const p = pending; pending = null; p(r); } });
    hands.send({ image: video }).catch(() => resolve(null));
    setTimeout(() => { if (pending === resolve) { pending = null; resolve(null); } }, 1500);
  });
  return res && res.multiHandLandmarks && res.multiHandLandmarks[0] || null;
}

/** Shape metrics of one hand. */
export function handMetrics(k) {
  const size = d(k[0], k[9]) || 1e-6;
  const ext = (tip, pip) => d(k[tip], k[0]) / (d(k[pip], k[0]) || 1e-6);
  return {
    size,
    index: ext(8, 6),
    others: [ext(12, 10), ext(16, 14), ext(20, 18)],
    thumb: d(k[4], k[5]) / size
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

  update(k, now) {
    const cfg = this.cfg;
    if (!k) {
      this.gunFrames = 0;
      return { gun: false, seen: now - this.lastSeen < cfg.handLostMs };
    }
    const m = handMetrics(k);
    const gun = isFingerGun(m, cfg);
    this.gunFrames = gun ? this.gunFrames + 1 : 0;
    if (!gun) { this.armed = false; return { gun: false, seen: true, k }; }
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

    // thumb trigger with hysteresis
    this.thumbMax = Math.max(m.thumb, this.thumbMax * 0.97);
    let fired = false;
    if (!this.armed && m.thumb > cfg.thumbUp) this.armed = true;
    if (this.armed && m.thumb < cfg.thumbDown && m.thumb < this.thumbMax * cfg.thumbDropRatio &&
        now - this.lastShot > cfg.handShotCooldownMs && this.gunFrames >= 2) {
      fired = true;
      this.armed = false;
      this.lastShot = now;
    }
    // where it was aimed just before the thumb started to move
    const before = this.history.find(h => now - h.t <= cfg.aimBackMs) || aim;
    return { gun: true, seen: true, k, aim, fireAim: fired ? before : null, fired, armed: this.armed, thumb: m.thumb };
  }
}
