// Laser shots drawn on the 2D game canvas: a wide, bright beam from the muzzle to the impact point that
// flares and fades, with a glow around it, crackling edges, an impact flare with sparks, and a scorch ring.
// Width and brightness grow with power. Numbers: CONFIG.laser.

const rand = (a, b) => a + Math.random() * (b - a);

/** Beam width in px for a shot of power p (0..1). */
export function beamWidth(power, cfg) {
  return cfg.widthMin + (cfg.widthMax - cfg.widthMin) * power;
}

/** Beam strength over its life (0..1): a fast flare, a short hold, then a fade. t in ms since the shot. */
export function beamAlpha(t, cfg) {
  if (t < 0) return 0;
  if (t < cfg.flareMs) return t / cfg.flareMs;
  if (t < cfg.flareMs + cfg.holdMs) return 1;
  return Math.max(0, 1 - (t - cfg.flareMs - cfg.holdMs) / cfg.fadeMs);
}

/** A beam piece that is w0 wide at `a` and w1 wide at `b` (perspective: the far end is thinner), round ends. */
function taper(ctx, a, b, w0, w1) {
  const len = Math.hypot(b.x - a.x, b.y - a.y) || 1;
  const nx = -(b.y - a.y) / len, ny = (b.x - a.x) / len;
  ctx.beginPath();
  ctx.moveTo(a.x + nx * w0 / 2, a.y + ny * w0 / 2);
  ctx.lineTo(b.x + nx * w1 / 2, b.y + ny * w1 / 2);
  ctx.lineTo(b.x - nx * w1 / 2, b.y - ny * w1 / 2);
  ctx.lineTo(a.x - nx * w0 / 2, a.y - ny * w0 / 2);
  ctx.closePath();
  ctx.fill();
  ctx.beginPath(); ctx.arc(a.x, a.y, w0 / 2, 0, Math.PI * 2); ctx.fill();
  ctx.beginPath(); ctx.arc(b.x, b.y, w1 / 2, 0, Math.PI * 2); ctx.fill();
}

export class Lasers {
  constructor(cfg) {
    this.cfg = cfg;
    this.list = [];
  }

  /**
   * from/to: screen points. opts: { power 0..1, color "r,g,b", hit (bool), onArrive() } — onArrive runs when
   * the beam reaches full strength (the hit is judged then).
   */
  fire(from, to, opts = {}) {
    const c = this.cfg;
    const s = {
      from, to, born: performance.now(), power: opts.power ?? 1, color: opts.color || "90,220,255", hit: opts.hit !== false,
      onArrive: opts.onArrive, arrived: false, seed: Math.random() * 1000,
      sparks: Array.from({ length: opts.hit === false ? 8 : 18 }, () => {
        const a = rand(0, Math.PI * 2), v = rand(120, 520);
        return { vx: Math.cos(a) * v, vy: Math.sin(a) * v, len: rand(5, 16) };
      })
    };
    this.list.push(s);
    return s;
  }

  active() { return this.list.length > 0; }

  draw(ctx, now) {
    if (!this.list.length) return;
    const c = this.cfg;
    const life = c.flareMs + c.holdMs + c.fadeMs;
    ctx.save();
    ctx.globalCompositeOperation = "lighter";
    ctx.lineCap = "round";
    for (const s of [...this.list]) {
      const t = now - s.born;
      if (t >= c.flareMs && !s.arrived) { s.arrived = true; try { s.onArrive?.(); } catch (e) { console.error(e); } }
      if (t > life + 300) { this.list = this.list.filter(o => o !== s); continue; }
      const a = beamAlpha(t, c);
      const w = beamWidth(s.power, c) * (0.8 + 0.2 * a);
      const { from, to } = s;
      const len = Math.hypot(to.x - from.x, to.y - from.y) || 1;
      const nx = -(to.y - from.y) / len, ny = (to.x - from.x) / len;
      if (a > 0) {
        // outer glow, then the coloured beam, then the white-hot core
        const far = c.farWidth;             // the far end is this part of the near end's width
        for (const [k, alpha] of [[3.2, 0.3], [1.9, 0.55], [1.0, 0.95]]) {
          ctx.fillStyle = `rgba(${s.color},${alpha * a})`;
          taper(ctx, from, to, w * k, w * k * far);
        }
        ctx.fillStyle = `rgba(255,255,255,${0.95 * a})`;
        taper(ctx, from, to, Math.max(2, w * 0.32), Math.max(1.5, w * 0.32 * far));
        // crackle: a thin jagged line wrapping the beam
        ctx.strokeStyle = `rgba(220,250,255,${0.6 * a})`;
        ctx.lineWidth = 1.5;
        ctx.beginPath();
        const n = Math.max(6, Math.round(len / 18));
        for (let i = 0; i <= n; i++) {
          const f = i / n, off = Math.sin(f * 37 + s.seed + now / 25) * w * 0.7;
          const x = from.x + (to.x - from.x) * f + nx * off, y = from.y + (to.y - from.y) * f + ny * off;
          if (i) ctx.lineTo(x, y); else ctx.moveTo(x, y);
        }
        ctx.stroke();
        // muzzle bloom
        const mg = ctx.createRadialGradient(from.x, from.y, 0, from.x, from.y, w * 2.6);
        mg.addColorStop(0, `rgba(255,255,255,${a})`);
        mg.addColorStop(0.4, `rgba(${s.color},${0.6 * a})`);
        mg.addColorStop(1, `rgba(${s.color},0)`);
        ctx.fillStyle = mg;
        ctx.beginPath(); ctx.arc(from.x, from.y, w * 2.6, 0, Math.PI * 2); ctx.fill();
      }
      // impact: flare, sparks flying out, a ring spreading (after the beam arrives)
      const ti = t - c.flareMs;
      if (ti >= 0) {
        const p = Math.min(1, ti / (c.holdMs + c.fadeMs + 200));
        const fade = 1 - p;
        const R = (s.hit ? 34 : 20) * (0.6 + 0.6 * s.power);
        const ig = ctx.createRadialGradient(to.x, to.y, 0, to.x, to.y, R * (0.8 + p));
        ig.addColorStop(0, `rgba(255,255,255,${fade})`);
        ig.addColorStop(0.35, `rgba(${s.color},${0.7 * fade})`);
        ig.addColorStop(1, `rgba(${s.color},0)`);
        ctx.fillStyle = ig;
        ctx.beginPath(); ctx.arc(to.x, to.y, R * (0.8 + p), 0, Math.PI * 2); ctx.fill();
        ctx.strokeStyle = `rgba(${s.color},${0.8 * fade})`;
        ctx.lineWidth = 3 * fade + 1;
        ctx.beginPath(); ctx.arc(to.x, to.y, R * (0.4 + p * 1.6), 0, Math.PI * 2); ctx.stroke();
        const sec = ti / 1000;
        ctx.strokeStyle = `rgba(255,240,210,${fade})`;
        ctx.lineWidth = 2;
        for (const k of s.sparks) {
          const x = to.x + k.vx * sec, y = to.y + k.vy * sec + 500 * sec * sec;
          ctx.beginPath(); ctx.moveTo(x, y); ctx.lineTo(x - k.vx * 0.02, y - k.vy * 0.02 - 4); ctx.stroke();
        }
      }
    }
    ctx.restore();
  }
}
