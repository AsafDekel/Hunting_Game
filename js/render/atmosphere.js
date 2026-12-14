// Dark mode: a layer between the camera video and the virtual world (docs/wp/WP4-atmosphere.md).
// It never touches camera pixels or the frames the models read. It uses mix-blend-mode: color-burn, which
// darkens dark and middle tones a lot and bright ones hardly at all: the room gets dark, but real lamps,
// windows and light stripes stay bright and stay where they are (the owner's request).
// The flashlight is a softer spot of the same layer around the aim.

/** Darkness for this room: a room that is already dark gets less, so the screen never goes black. */
export function effectiveLevel(brightness, cfg) {
  const d = cfg.dark;
  const k = Math.max(d.adaptMin, Math.min(1, (brightness ?? d.adaptRef) / d.adaptRef));
  return d.level * k;
}

/** What one colour channel (0..1) looks like under the layer with strength a (0..1) and burn colour c. */
export function burnPreview(x, a, c) {
  const burn = 1 - Math.min(1, (1 - x) / c);
  return (1 - a) * x + a * Math.max(0, burn);
}

/** Mild flicker: every 8–20 s two short dips. Pure: (seed time, now) → extra darkness. */
export function flickerAt(now, schedule, cfg) {
  const d = cfg.dark;
  if (!d.flicker || !schedule) return 0;
  const t = now - schedule.at;
  const dip = d.flickerDipMs;
  if ((t >= 0 && t < dip) || (t >= 2 * dip && t < 3 * dip)) return d.flickerAdd;
  return 0;
}

export class Atmosphere {
  constructor(el, cfg, rnd = Math.random) {
    this.el = el;
    this.cfg = cfg;
    this.rnd = rnd;
    this.on = false;
    this.tx = null; this.ty = null;
    this.last = "";
    this.flick = null;
  }

  setEnabled(on) {
    this.on = !!on;
    this.el.hidden = !this.on;
    this.el.style.setProperty("--burn", this.cfg.dark.burnColor.join(","));
    this.last = "";
  }

  _nextFlicker(now) {
    const [a, b] = this.cfg.dark.flickerEveryMs;
    return { at: now + a + this.rnd() * (b - a) };
  }

  /** Once per frame. s: { w, h, brightness (0..1), aim: {x, y} | null }. Writes CSS variables only when they change. */
  update(now, s) {
    if (!this.on) return;
    const d = this.cfg.dark;
    const goalX = s.w / 2 + (s.aim ? (s.aim.x - s.w / 2) * d.torchFollow : 0);
    const goalY = s.h / 2 + (s.aim ? (s.aim.y - s.h / 2) * d.torchFollow : 0);
    this.tx = this.tx == null ? goalX : this.tx + (goalX - this.tx) * d.ease;
    this.ty = this.ty == null ? goalY : this.ty + (goalY - this.ty) * d.ease;
    if (!this.flick || now > this.flick.at + 4 * d.flickerDipMs) this.flick = this._nextFlicker(now);
    const a1 = Math.min(1, effectiveLevel(s.brightness, this.cfg) + flickerAt(now, this.flick, this.cfg));
    const a0 = a1 * d.torchCenter;
    const r = d.torchRadius * s.h;
    const vals = `${this.tx.toFixed(0)}|${this.ty.toFixed(0)}|${a1.toFixed(3)}|${a0.toFixed(3)}|${r.toFixed(0)}`;
    if (vals === this.last) return;
    this.last = vals;
    const st = this.el.style;
    st.setProperty("--tx", `${this.tx.toFixed(0)}px`);
    st.setProperty("--ty", `${this.ty.toFixed(0)}px`);
    st.setProperty("--a1", a1.toFixed(3));
    st.setProperty("--a0", a0.toFixed(3));
    st.setProperty("--r", `${r.toFixed(0)}px`);
    st.setProperty("--soft", String(d.torchSoft));
  }
}
