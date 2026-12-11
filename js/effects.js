// Short-lived visual effects drawn on the game canvas (screen coordinates):
// blood / goo splatter and floating "+25" texts.

const effects = [];

export function splatter(x, y, { color = "#b3001b", count = 28, size = 1, life = 1000 } = {}) {
  const now = performance.now();
  const drops = [];
  for (let i = 0; i < count; i++) {
    const a = Math.random() * Math.PI * 2;
    const sp = (60 + Math.random() * 380) * size;
    drops.push({ x, y, vx: Math.cos(a) * sp, vy: Math.sin(a) * sp - 120 * size, r: (2 + Math.random() * 5) * size });
  }
  const blobs = [];
  for (let i = 0; i < 7; i++) {
    blobs.push({ dx: (Math.random() - 0.5) * 70 * size, dy: (Math.random() - 0.5) * 70 * size, r: (8 + Math.random() * 18) * size });
  }
  effects.push({ type: "splat", x, y, color, drops, blobs, born: now, life });
}

export function floatText(x, y, text, color = "#ffd34d") {
  effects.push({ type: "text", x, y, text, color, born: performance.now(), life: 1300 });
}

export function drawEffects(ctx) {
  const now = performance.now();
  for (let i = effects.length - 1; i >= 0; i--) {
    const e = effects[i];
    const t = (now - e.born) / e.life;
    if (t >= 1) { effects.splice(i, 1); continue; }
    const s = (now - e.born) / 1000;
    ctx.save();
    if (e.type === "splat") {
      ctx.globalAlpha = Math.max(0, 1 - t * t);
      ctx.fillStyle = e.color;
      for (const b of e.blobs) {
        ctx.beginPath();
        ctx.arc(e.x + b.dx, e.y + b.dy, b.r * Math.min(1, t * 6), 0, Math.PI * 2);
        ctx.fill();
      }
      for (const d of e.drops) {
        const x = d.x + d.vx * s, y = d.y + d.vy * s + 600 * s * s;
        ctx.beginPath();
        ctx.ellipse(x, y, d.r, d.r * 1.4, Math.atan2(d.vy + 1200 * s, d.vx) - Math.PI / 2, 0, Math.PI * 2);
        ctx.fill();
      }
    } else if (e.type === "text") {
      ctx.globalAlpha = Math.max(0, 1 - t);
      ctx.font = "900 34px -apple-system, sans-serif";
      ctx.textAlign = "center";
      ctx.direction = "ltr";
      ctx.lineWidth = 5;
      ctx.strokeStyle = "rgba(0,0,0,0.6)";
      const y = e.y - 70 * t;
      ctx.strokeText(e.text, e.x, y);
      ctx.fillStyle = e.color;
      ctx.fillText(e.text, e.x, y);
    }
    ctx.restore();
  }
}

export function clearEffects() {
  effects.length = 0;
}
