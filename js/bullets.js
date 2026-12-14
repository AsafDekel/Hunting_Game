// Plasma bullets drawn on the 2D game canvas: muzzle burst, a glowing bolt with a tapered trail
// that shrinks with distance (perspective), and an impact burst (sparks + shock ring).

const rand = (a, b) => a + Math.random() * (b - a);

export class Bullets {
  constructor() {
    this.list = [];
    this.bursts = [];
  }

  /**
   * from/to: screen points. opts: {color:"r,g,b", speed px/s, onArrive(), hit:boolean, depth 0..1 (how far away the target is)}
   */
  fire(from, to, opts = {}) {
    const dist = Math.hypot(to.x - from.x, to.y - from.y);
    const speed = opts.speed || 2200;
    const b = {
      from, to,
      born: performance.now(),
      dur: Math.max(110, Math.min(420, (dist / speed) * 1000)),
      color: opts.color || "120,230,255",
      end: opts.depth ?? 0.65,
      hit: opts.hit !== false,
      onArrive: opts.onArrive,
      trail: [],
      wobble: rand(0, Math.PI * 2)
    };
    this.list.push(b);
    this._burst(from.x, from.y, b.color, 0.7, true);
    return b;
  }

  active() { return this.list.length > 0 || this.bursts.length > 0; }

  _burst(x, y, color, size, muzzle = false) {
    const sparks = [];
    const n = muzzle ? 10 : 22;
    for (let i = 0; i < n; i++) {
      const a = rand(0, Math.PI * 2);
      const v = rand(180, 520) * size;
      sparks.push({ vx: Math.cos(a) * v, vy: Math.sin(a) * v, len: rand(6, 16) * size });
    }
    this.bursts.push({ x, y, color, size, born: performance.now(), dur: muzzle ? 160 : 380, sparks, muzzle });
  }

  draw(ctx, now) {
    if (!this.active()) return;
    ctx.save();
    ctx.globalCompositeOperation = "lighter";
    ctx.lineCap = "round";

    for (const b of [...this.list]) {
      const p = Math.min(1, Math.max(0, (now - b.born) / b.dur)); // the frame time can be a little older than "born"
      const e = 1 - Math.pow(1 - p, 1.6); // fast start, slows a little (feels like depth)
      const x = b.from.x + (b.to.x - b.from.x) * e;
      const y = b.from.y + (b.to.y - b.from.y) * e;
      const scale = 1 - (1 - b.end) * e; // smaller as it flies away
      b.trail.push({ x, y, s: scale });
      if (b.trail.length > 9) b.trail.shift();

      // tapered trail
      for (let i = 1; i < b.trail.length; i++) {
        const a = b.trail[i - 1], c = b.trail[i];
        const k = i / b.trail.length;
        ctx.strokeStyle = `rgba(${b.color},${0.55 * k})`;
        ctx.lineWidth = 14 * c.s * k;
        ctx.beginPath(); ctx.moveTo(a.x, a.y); ctx.lineTo(c.x, c.y); ctx.stroke();
        ctx.strokeStyle = `rgba(255,255,255,${0.7 * k})`;
        ctx.lineWidth = 4 * c.s * k;
        ctx.beginPath(); ctx.moveTo(a.x, a.y); ctx.lineTo(c.x, c.y); ctx.stroke();
      }
      // glowing head
      const r = 16 * scale;
      const g = ctx.createRadialGradient(x, y, 0, x, y, r * 2.2);
      g.addColorStop(0, "rgba(255,255,255,1)");
      g.addColorStop(0.25, `rgba(${b.color},0.95)`);
      g.addColorStop(1, `rgba(${b.color},0)`);
      ctx.fillStyle = g;
      ctx.beginPath(); ctx.arc(x, y, r * 2.2, 0, Math.PI * 2); ctx.fill();
      // small orbiting sparkle
      const w = b.wobble + now / 40;
      ctx.fillStyle = "rgba(255,255,255,0.9)";
      ctx.beginPath(); ctx.arc(x + Math.cos(w) * r * 0.9, y + Math.sin(w) * r * 0.9, 2 * scale + 0.5, 0, Math.PI * 2); ctx.fill();

      if (p >= 1) {
        this.list = this.list.filter(o => o !== b);
        if (b.hit) this._burst(b.to.x, b.to.y, b.color, 0.6 + b.end * 0.6);
        else this._burst(b.to.x, b.to.y, "200,200,200", 0.35);
        try { b.onArrive?.(); } catch (err) { console.error(err); }
      }
    }

    for (const s of [...this.bursts]) {
      const p = Math.max(0, (now - s.born) / s.dur);
      if (p >= 1) { this.bursts = this.bursts.filter(o => o !== s); continue; }
      const t = (now - s.born) / 1000;
      const fade = 1 - p;
      // flash + shock ring
      const R = (s.muzzle ? 28 : 46) * s.size;
      const g = ctx.createRadialGradient(s.x, s.y, 0, s.x, s.y, R * (0.6 + p));
      g.addColorStop(0, `rgba(255,255,255,${0.9 * fade})`);
      g.addColorStop(0.4, `rgba(${s.color},${0.6 * fade})`);
      g.addColorStop(1, `rgba(${s.color},0)`);
      ctx.fillStyle = g;
      ctx.beginPath(); ctx.arc(s.x, s.y, R * (0.6 + p), 0, Math.PI * 2); ctx.fill();
      if (!s.muzzle) {
        ctx.strokeStyle = `rgba(${s.color},${0.8 * fade})`;
        ctx.lineWidth = 3 * fade + 1;
        ctx.beginPath(); ctx.arc(s.x, s.y, R * (0.3 + p * 1.4), 0, Math.PI * 2); ctx.stroke();
      }
      // sparks with a little gravity
      for (const sp of s.sparks) {
        const x = s.x + sp.vx * t, y = s.y + sp.vy * t + 300 * t * t;
        const vx = sp.vx, vy = sp.vy + 600 * t;
        const l = Math.hypot(vx, vy) || 1;
        ctx.strokeStyle = `rgba(255,${200 + (s.muzzle ? 40 : 0)},150,${fade})`;
        ctx.lineWidth = 2;
        ctx.beginPath(); ctx.moveTo(x, y); ctx.lineTo(x - vx / l * sp.len, y - vy / l * sp.len); ctx.stroke();
      }
    }
    ctx.restore();
  }
}
