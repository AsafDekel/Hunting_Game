// Monster "bank": how many monsters this player has in the world.
// One at a time (monsterMax). After it dies, the next one comes monsterGrantMs later
// (also while the app is closed). Walking makes it come sooner.

export class MonsterBank {
  constructor(cfg, playerId) {
    this.cfg = cfg;
    this.key = `facetag:monsters:${playerId}`;
    const now = Date.now();
    let d = null;
    try { d = JSON.parse(localStorage.getItem(this.key) || "null"); } catch {}
    this.available = Math.min(cfg.monsterMax, d ? d.available : 1);
    this.nextAt = d ? Math.min(d.nextAt, now + cfg.monsterGrantMs) : now + cfg.monsterGrantMs;
    this.accrue(now);
  }

  save() {
    localStorage.setItem(this.key, JSON.stringify({ available: this.available, nextAt: this.nextAt }));
  }

  /** Adds monsters that became due. Returns how many were added. */
  accrue(now = Date.now()) {
    let added = 0;
    if (this.available >= this.cfg.monsterMax) {
      this.nextAt = Math.max(this.nextAt, now + this.cfg.monsterGrantMs); // timer waits while full
    } else {
      while (now >= this.nextAt && this.available < this.cfg.monsterMax) {
        this.available++;
        added++;
        this.nextAt += this.cfg.monsterGrantMs;
      }
      if (this.available >= this.cfg.monsterMax) this.nextAt = Math.max(this.nextAt, now + this.cfg.monsterGrantMs);
    }
    this.save();
    return added;
  }

  /** Walking: each step brings the next monster a little sooner. */
  addSteps(n) {
    if (this.available >= this.cfg.monsterMax) return;
    this.nextAt -= n * this.cfg.stepBonusMs;
    this.save();
  }

  consume() {
    const wasFull = this.available >= this.cfg.monsterMax;
    this.available = Math.max(0, this.available - 1);
    if (wasFull) this.nextAt = Date.now() + this.cfg.monsterGrantMs; // the wait starts when it dies
    this.save();
  }

  /** Proof-of-concept button: a monster is due right now. */
  grantNow() {
    this.available = this.cfg.monsterMax;
    this.save();
  }

  msToNext(now = Date.now()) {
    return this.available >= this.cfg.monsterMax ? null : Math.max(0, this.nextAt - now);
  }
}

/** Very small step detector from DeviceMotion (peaks in acceleration). */
export class StepCounter {
  constructor(onStep) {
    this.onStep = onStep;
    this.base = 9.8;
    this.lastStep = 0;
    this.above = false;
    this._h = e => this._motion(e);
  }

  /** Call inside a tap (iOS permission). */
  async start() {
    try {
      if (typeof DeviceMotionEvent !== "undefined" && typeof DeviceMotionEvent.requestPermission === "function") {
        if ((await DeviceMotionEvent.requestPermission()) !== "granted") return false;
      }
      window.addEventListener("devicemotion", this._h);
      return true;
    } catch {
      return false;
    }
  }

  stop() { window.removeEventListener("devicemotion", this._h); }

  _motion(e) {
    const a = e.accelerationIncludingGravity;
    if (!a || a.x == null) return;
    const m = Math.hypot(a.x, a.y, a.z);
    this.base += (m - this.base) * 0.05;
    const now = performance.now();
    if (!this.above && m > this.base + 1.4 && now - this.lastStep > 300) {
      this.above = true;
      this.lastStep = now;
      this.onStep(1);
    } else if (this.above && m < this.base + 0.4) {
      this.above = false;
    }
  }
}
