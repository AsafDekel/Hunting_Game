// Pointer handling for charge-and-draw (v28, owner 17 Dec): press to charge, draw a line (without lifting) to the
// target, lift: the shot lands exactly where the finger stopped. The power only sets how hard it hits.
// States: idle → charging → drawing → idle (fire / dud / cancel), plus a short lockout after an overheat.
// It only reports intents; the game decides what a shot hits.
import { powerAt, moveStart, linePath } from "./shot.js";

export class ShotInput {
  /**
   * el: element receiving pointer events. opts: { cfg (CONFIG.shot), canStart(e) → bool, isTagTap(x, y) → bool,
   * onTagTap(x, y), onFire({aim, power}), onDud(), onOverheat(), onLock(power),
   * size() → {w, h}, now() }
   */
  constructor(el, opts) {
    this.el = el;
    this.o = opts;
    this.state = "idle";
    this.lockoutUntil = 0;
    this._down = e => this._onDown(e);
    this._move = e => this._onMove(e);
    this._up = e => this._onUp(e, false);
    this._cancel = e => this._onUp(e, true);
    el.addEventListener("pointerdown", this._down);
    el.addEventListener("pointermove", this._move);
    el.addEventListener("pointerup", this._up);
    el.addEventListener("pointercancel", this._cancel);
    this._timer = null;
  }

  destroy() {
    this.el.removeEventListener("pointerdown", this._down);
    this.el.removeEventListener("pointermove", this._move);
    this.el.removeEventListener("pointerup", this._up);
    this.el.removeEventListener("pointercancel", this._cancel);
    clearTimeout(this._timer);
  }

  _pt(e) {
    const r = this.el.getBoundingClientRect();
    return { x: e.clientX - r.left, y: e.clientY - r.top };
  }

  /** When the finger really did it: a busy frame delivers events late, and the red dot's window is short. */
  _time(e) {
    const now = this.o.now(), late = now - e.timeStamp;
    return late >= 0 && late < this.o.cfg.maxEventLagMs ? e.timeStamp : now;
  }

  /** Moves the state along with time. Call once per frame: a resting finger sends no events. */
  tick(now = this.o.now()) {
    const cfg = this.o.cfg;
    if (this.state === "charging") {
      const i = moveStart(this.samples, now, cfg);
      if (i < 0) return;
      // the charge ended when the move began, not when it was recognised; a swipe without a hold is the weakest shot
      this.power = Math.max(cfg.minPower, powerAt(this.samples[i].t - this.downAt, cfg));
      this.points = this.samples.slice(Math.max(0, i - 1));
      this.drawAt = now;
      this.state = "drawing";
      clearTimeout(this._timer);
      this.o.onLock?.(this.power);
    }
  }

  /** Where the finger is now, kept 8 px inside the screen: the shot lands here. */
  _finger(size = this.o.size()) {
    return { x: Math.max(8, Math.min(size.w - 8, this.nowPt.x)), y: Math.max(8, Math.min(size.h - 8, this.nowPt.y)) };
  }

  _path() {
    const size = this.o.size();
    return linePath(this.points, size); // where the finger drew it, from where the move began
  }

  /** Live values for drawing: {state, power, center, aim, path}. */
  view(now = this.o.now()) {
    const size = this.o.size();
    const center = { x: size.w / 2, y: size.h / 2 };
    if (this.state === "charging") return { state: "charging", power: powerAt(now - this.downAt, this.o.cfg), aim: center, center };
    if (this.state === "drawing") {
      const path = this._path();
      return { state: this.state, power: this.power, center, path, aim: this._finger(size) };
    }
    return { state: this.state, power: 0, aim: center, center };
  }

  _onDown(e) {
    const now = this.o.now();
    if (this.state !== "idle" || now < this.lockoutUntil || !this.o.canStart(e)) return;
    this.pointerId = e.pointerId;
    this.downPt = this.nowPt = this._pt(e);
    this.downAt = now;
    this.samples = [{ ...this.downPt, t: now }];
    this.onTag = this.o.isTagTap(this.downPt.x, this.downPt.y);
    this.state = "charging";
    try { this.el.setPointerCapture(e.pointerId); } catch {}
    clearTimeout(this._timer);
    this._timer = setTimeout(() => this._overheat(), this.o.cfg.overheatMs);
  }

  _onMove(e) {
    if (e.pointerId !== this.pointerId || this.state === "idle") return;
    const now = this._time(e);
    this.tick(now); // first what happened before this move (the finger may have rested until now)
    if (this.state === "idle") return;
    this.nowPt = this._pt(e);
    const s = { ...this.nowPt, t: now };
    this.samples.push(s);
    // keep only the history the rules look at
    const keep = this.o.cfg.lockWindowMs;
    while (this.samples.length > 2 && this.samples[1].t <= now - keep) this.samples.shift();
    if (this.state === "drawing") {
      const l = this.points[this.points.length - 1];
      if (Math.hypot(s.x - l.x, s.y - l.y) >= this.o.cfg.pointStepPx) this.points.push(s);
    } else if (this.state === "charging") this.tick(now);
  }

  _onUp(e, cancelled) {
    if (e.pointerId !== this.pointerId) return;
    if (this.state === "charging" && !cancelled && this.onTag && this.o.now() - this.downAt < this.o.cfg.tagTapMs) {
      this._reset();
      this.o.onTagTap(this.downPt.x, this.downPt.y);
      return;
    }
    this._release(cancelled, this._time(e));
  }

  _release(cancelled, now) {
    this.tick(now);
    const st = this.state;
    if (st === "idle") return;
    if (cancelled) { this._reset(); return; }
    if (st === "charging") {
      const power = powerAt(now - this.downAt, this.o.cfg), aim = this._finger();
      this._reset();
      if (power < this.o.cfg.minPower) this.o.onDud?.();
      else this.o.onFire({ aim, power }); // no line: it lands where the finger is
      return;
    }
    if (this.nowPt.y > this.o.size().h * (1 - this.o.cfg.cancelZone)) { this._reset(); return; } // slid to the bottom edge = cancel
    const aim = this._finger(), power = this.power;
    this._reset();
    this.o.onFire({ aim, power });
  }

  _overheat() {
    if (this.state !== "charging") return;
    this._reset();
    this.lockoutUntil = this.o.now() + this.o.cfg.overheatLockMs;
    this.o.onOverheat?.();
  }

  _reset() {
    clearTimeout(this._timer);
    this.state = "idle";
    this.pointerId = null;
  }
}
