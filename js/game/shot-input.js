// Pointer handling for charge-and-swipe: press to charge, slide (without lifting) to aim, lift to fire.
// States: idle → charging → aiming → idle (fire / dud / cancel), plus a short lockout after an overheat.
// It only reports intents; the game decides what a shot hits.
import { powerAt, sweepLength, slideDir, aimAlong } from "./shot.js";

export class ShotInput {
  /**
   * el: element receiving pointer events. opts: { cfg (CONFIG.shot), canStart(e) → bool, isTagTap(x, y) → bool,
   * onTagTap(x, y), onFire({aim, power}), onDud(), onOverheat(), onLock(), size() → {w, h}, now() }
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

  /** Live values for drawing: {state, power, aim, center, dir, len, reach}. */
  view(now = this.o.now()) {
    const size = this.o.size();
    const center = { x: size.w / 2, y: size.h / 2 };
    if (this.state === "charging") return { state: "charging", power: powerAt(now - this.downAt, this.o.cfg), aim: center, center };
    if (this.state === "aiming") {
      // direction: from where the finger pressed to where it is now (it can still steer); length: back and forth
      this.dir = slideDir(this.downPt, this.nowPt) || this.dir;
      const len = sweepLength(now - this.lockAt, this.power, this.o.cfg);
      return { state: "aiming", power: this.power, aim: aimAlong(center, this.dir, len, size), center, dir: this.dir, len };
    }
    return { state: this.state, power: 0, aim: center, center };
  }

  _onDown(e) {
    const now = this.o.now();
    if (this.state !== "idle" || now < this.lockoutUntil || !this.o.canStart(e)) return;
    this.pointerId = e.pointerId;
    this.downPt = this.nowPt = this._pt(e);
    this.downAt = now;
    this.onTag = this.o.isTagTap(this.downPt.x, this.downPt.y);
    this.state = "charging";
    try { this.el.setPointerCapture(e.pointerId); } catch {}
    clearTimeout(this._timer);
    this._timer = setTimeout(() => this._overheat(), this.o.cfg.overheatMs);
  }

  _onMove(e) {
    if (e.pointerId !== this.pointerId || this.state === "idle") return;
    this.nowPt = this._pt(e);
    if (this.state === "charging" && Math.hypot(this.nowPt.x - this.downPt.x, this.nowPt.y - this.downPt.y) >= this.o.cfg.lockPx) {
      this.power = powerAt(this.o.now() - this.downAt, this.o.cfg);
      this.dir = slideDir(this.downPt, this.nowPt);
      this.lockAt = this.o.now();
      this.state = "aiming";
      this.o.onLock?.(this.power);
      clearTimeout(this._timer);
      this._timer = setTimeout(() => this._fizzle(), this.o.cfg.aimMs); // held too long after the slide: the shot breaks up
    }
  }

  _onUp(e, cancelled) {
    if (e.pointerId !== this.pointerId) return;
    if (this.state === "charging" && !cancelled && this.onTag && this.o.now() - this.downAt < this.o.cfg.tagTapMs) {
      this._reset();
      this.o.onTagTap(this.downPt.x, this.downPt.y);
      return;
    }
    this._release(cancelled);
  }

  _release(cancelled) {
    const now = this.o.now();
    const v = this.view(now);
    const size = this.o.size();
    const st = this.state;
    this._reset();
    if (cancelled || st === "idle") return;
    if (st === "aiming" && this.nowPt.y > size.h * (1 - this.o.cfg.cancelZone)) return; // finger slid to the bottom edge = cancel
    if (v.power < this.o.cfg.minPower) { this.o.onDud?.(); return; }
    this.o.onFire({ aim: v.aim, power: v.power });
  }

  _fizzle() {
    if (this.state !== "aiming") return;
    this._reset();
    this.lockoutUntil = this.o.now() + this.o.cfg.overheatLockMs;
    this.o.onFizzle?.();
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
