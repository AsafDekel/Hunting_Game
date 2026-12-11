// A light "game world" drawn over the real camera image.
// Objects live at fixed directions around the player (azimuth/elevation) and stay in
// place when the phone turns, using the gyroscope (DeviceOrientation). Without the
// gyroscope, a small set of objects is shown in front of the camera.
//
// Today everything spawns around the player when the game starts. In the native app
// with background GPS, spawn rate and positions can come from real map locations.

const DEG = Math.PI / 180;
const CAM_H = 1.4; // camera height above the floor, meters
const wrap = d => ((d % 360) + 540) % 360 - 180;
const rand = (a, b) => a + Math.random() * (b - a);
const pick = arr => arr[Math.floor(Math.random() * arr.length)];

const PROP_MIX = [
  ["plant", 4], ["flower", 2], ["crate", 3], ["girder", 2], ["barrel", 2], ["rock", 3], ["crystal", 2], ["mushroom", 2]
];
const PROP_HEIGHT = { plant: 0.8, flower: 1.0, crate: 0.6, girder: 1.6, barrel: 0.9, rock: 0.45, crystal: 0.7, mushroom: 0.4 };
const MONSTER_TYPES = [
  { name: "blob", color: "#7b2ff7", eye: 1, height: 0.9, hp: 1 },
  { name: "slime", color: "#2fbf4a", eye: 2, height: 0.7, hp: 1 },
  { name: "brute", color: "#d1452b", eye: 2, height: 1.5, hp: 2, horns: true }
];

export class World {
  constructor(cfg) {
    this.cfg = cfg;
    this.props = [];
    this.monsters = [];
    this.yaw = 0;
    this.pitch = 0;
    this.oriented = false;
    this.fallback = false;
    this.nextSpawnAt = 0;
    this.nextGrowlAt = 0;
    this.onEvent = null; // (name, data) => void
    this._onOrient = this._onOrient.bind(this);
  }

  /** Must be called from a tap (iOS asks for motion permission). Returns true if granted. */
  async enableOrientation() {
    try {
      if (typeof DeviceOrientationEvent !== "undefined" && typeof DeviceOrientationEvent.requestPermission === "function") {
        const r = await DeviceOrientationEvent.requestPermission();
        if (r !== "granted") return false;
      }
      window.addEventListener("deviceorientation", this._onOrient, true);
      return true;
    } catch {
      return false;
    }
  }

  stop() {
    window.removeEventListener("deviceorientation", this._onOrient, true);
  }

  _onOrient(e) {
    if (e.alpha == null || e.beta == null || e.gamma == null) return;
    // Direction of the back camera (device −Z axis) in world coordinates (W3C rotation matrix).
    const a = e.alpha * DEG, b = e.beta * DEG, g = e.gamma * DEG;
    const cA = Math.cos(a), sA = Math.sin(a), cB = Math.cos(b), sB = Math.sin(b), cG = Math.cos(g), sG = Math.sin(g);
    const fx = -(cG * sA * sB + cA * sG);
    const fy = -(sA * sG - cA * cG * sB);
    const fz = -(cB * cG);
    const yaw = Math.atan2(fx, fy) / DEG;
    const pitch = Math.asin(Math.max(-1, Math.min(1, fz))) / DEG;
    if (!this.oriented) { this.yaw = yaw; this.pitch = pitch; }
    this.yaw = wrap(this.yaw + wrap(yaw - this.yaw) * 0.35);
    this.pitch += (pitch - this.pitch) * 0.35;
    this.oriented = true;
  }

  /** Create the world. Call after the camera starts; `fallback` = no gyroscope. */
  generate(fallback) {
    this.fallback = fallback;
    this.props = [];
    this.monsters = [];
    const spread = fallback ? 50 : 360;
    const kinds = [];
    for (const [k, n] of PROP_MIX) for (let i = 0; i < n; i++) kinds.push(k);
    const list = fallback ? kinds.filter(k => k !== "girder").sort(() => Math.random() - 0.5).slice(0, 4) : kinds;
    list.forEach((kind, i) => {
      const az = this.yaw + (fallback ? -spread / 2 + (i + 0.5) * (spread / list.length) : (i / list.length) * 360) + rand(-6, 6);
      this.props.push(this._makeProp(kind, az, kind === "girder" ? rand(6, 10) : rand(fallback ? 5 : 3.5, 9)));
    });
    const first = fallback ? 1 : 2;
    for (let i = 0; i < first; i++) this._spawnMonster(this.yaw + (fallback ? rand(-15, 15) : rand(-40, 40) + i * 150));
    this.nextSpawnAt = performance.now() + rand(...this.cfg.monsterRespawnMs);
  }

  _makeProp(kind, az, d) {
    const seed = Array.from({ length: 12 }, () => Math.random());
    const tint = pick(["#2e8b57", "#3aa856", "#4caf50", "#228b22"]);
    return { kind, az, d, seed, tint, phase: Math.random() * 10 };
  }

  _spawnMonster(az) {
    const type = pick(MONSTER_TYPES);
    this.monsters.push({
      type, az, homeAz: az, d: type.height > 1 ? rand(4.5, 7.5) : rand(3.5, 7), hp: type.hp, phase: Math.random() * 10,
      speed: rand(4, 10) * (Math.random() < 0.5 ? -1 : 1), hurtAt: -1e9, screen: null, id: Math.random().toString(36).slice(2)
    });
  }

  update(now) {
    const t = now / 1000;
    for (const m of this.monsters) {
      m.az = m.homeAz + Math.sin(t * 0.25 + m.phase) * (this.fallback ? 10 : 25);
      m.d = Math.max(2.2, Math.min(7, m.d + Math.sin(t * 0.4 + m.phase * 2) * 0.01));
    }
    if (this.monsters.length < this.cfg.monsterMax && now > this.nextSpawnAt) {
      // Spawn somewhere else than the last kill, preferably not right in front of the player.
      const away = this.lastKillAz ?? this.yaw;
      const az = this.fallback ? this.yaw + rand(-15, 15) : away + (Math.random() < 0.5 ? -1 : 1) * rand(70, 180);
      this._spawnMonster(az);
      this.nextSpawnAt = now + rand(...this.cfg.monsterRespawnMs);
    }
    if (now > this.nextGrowlAt && this.monsters.length) {
      this.nextGrowlAt = now + rand(6000, 12000);
      const m = pick(this.monsters);
      const dx = wrap(m.az - this.yaw);
      if (Math.abs(dx) < 120) this.onEvent?.("growl", { pan: Math.max(-1, Math.min(1, dx / 60)) });
    }
  }

  /** Hit test in screen coordinates. Returns the closest monster under the point, or null. */
  monsterAt(x, y) {
    let best = null;
    for (const m of this.monsters) {
      const s = m.screen;
      if (s && x >= s.x && x <= s.x + s.w && y >= s.y && y <= s.y + s.h && (!best || m.d < best.d)) best = m;
    }
    return best;
  }

  /** Damage a monster. Returns {killed, pan}. */
  damage(m, now) {
    m.hp -= 1;
    m.hurtAt = now;
    const pan = m.screen ? Math.max(-1, Math.min(1, (m.screen.cx - this._w / 2) / (this._w / 2))) : 0;
    if (m.hp <= 0) {
      this.monsters = this.monsters.filter(x => x !== m);
      this.lastKillAz = m.az;
      this.nextSpawnAt = Math.max(this.nextSpawnAt, now + rand(...this.cfg.monsterRespawnMs));
      return { killed: true, pan };
    }
    return { killed: false, pan };
  }

  // ---------------------------------------------------------------- drawing

  /** `avoid`: screen rects (faces) that props should not hide — overlapping props are faded. */
  draw(ctx, W, H, now, avoid = []) {
    this._w = W;
    const ppd = H / this.cfg.cameraVfovDeg;
    const t = now / 1000;
    const items = [
      ...this.props.map(p => ({ o: p, monster: false })),
      ...this.monsters.map(m => ({ o: m, monster: true }))
    ].sort((a, b) => b.o.d - a.o.d);

    for (const { o, monster } of items) {
      const dx = wrap(o.az - this.yaw);
      const x = W / 2 + dx * ppd;
      if (x < -300 || x > W + 300) { if (monster) o.screen = null; continue; }
      const baseEl = -Math.atan(CAM_H / o.d) / DEG;
      const height = monster ? o.type.height : PROP_HEIGHT[o.kind];
      const topEl = Math.atan((height - CAM_H) / o.d) / DEG;
      const yBase = H / 2 - (baseEl - this.pitch) * ppd;
      const h = (topEl - baseEl) * ppd;
      if (h < 4) continue;
      ctx.save();
      const rect = { x: x - h * 0.6, y: yBase - h, w: h * 1.2, h };
      if (!monster && avoid.some(r => rect.x < r.x + r.w && rect.x + rect.w > r.x && rect.y < r.y + r.h && rect.y + rect.h > r.y)) ctx.globalAlpha = 0.25;
      shadow(ctx, x, yBase, h * (monster ? 0.7 : 0.6));
      if (monster) {
        const bob = Math.sin(t * 4 + o.phase) * h * 0.04;
        drawMonster(ctx, x, yBase + bob, h, t, o, now);
        o.screen = { x: x - h * 0.55, y: yBase - h * 1.05 + bob, w: h * 1.1, h: h * 1.1, cx: x };
      } else {
        DRAW[o.kind](ctx, x, yBase, h, t, o);
      }
      ctx.restore();
    }
  }
}

// ---------------------------------------------------------------- sprites

function shadow(ctx, x, y, w) {
  ctx.fillStyle = "rgba(0,0,0,0.28)";
  ctx.beginPath();
  ctx.ellipse(x, y, w / 2, w / 9, 0, 0, Math.PI * 2);
  ctx.fill();
}

const DRAW = {
  plant(ctx, x, y, h, t, o) {
    const sway = Math.sin(t * 1.3 + o.phase) * 0.12;
    for (let i = 0; i < 6; i++) {
      const ang = (-0.9 + i * 0.36 + (o.seed[i] - 0.5) * 0.2) + sway;
      const len = h * (0.65 + o.seed[i + 6] * 0.35);
      ctx.save();
      ctx.translate(x, y);
      ctx.rotate(ang);
      const g = ctx.createLinearGradient(0, 0, 0, -len);
      g.addColorStop(0, "#1d5e2c");
      g.addColorStop(1, o.tint);
      ctx.fillStyle = g;
      ctx.beginPath();
      ctx.moveTo(0, 0);
      ctx.quadraticCurveTo(len * 0.28, -len * 0.5, 0, -len);
      ctx.quadraticCurveTo(-len * 0.28, -len * 0.5, 0, 0);
      ctx.fill();
      ctx.strokeStyle = "rgba(0,0,0,0.25)";
      ctx.lineWidth = Math.max(1, h * 0.01);
      ctx.beginPath();
      ctx.moveTo(0, 0);
      ctx.lineTo(0, -len * 0.95);
      ctx.stroke();
      ctx.restore();
    }
  },
  flower(ctx, x, y, h, t, o) {
    const sway = Math.sin(t * 1.1 + o.phase) * h * 0.06;
    ctx.strokeStyle = "#2c7a3f";
    ctx.lineWidth = Math.max(2, h * 0.035);
    ctx.beginPath();
    ctx.moveTo(x, y);
    ctx.quadraticCurveTo(x + h * 0.1, y - h * 0.5, x + sway, y - h * 0.82);
    ctx.stroke();
    const pulse = 0.85 + Math.sin(t * 3 + o.phase) * 0.15;
    const r = h * 0.14 * pulse;
    const cx = x + sway, cy = y - h * 0.88;
    const glow = ctx.createRadialGradient(cx, cy, 0, cx, cy, r * 3);
    glow.addColorStop(0, o.seed[0] > 0.5 ? "rgba(255,90,200,0.55)" : "rgba(80,230,255,0.55)");
    glow.addColorStop(1, "rgba(0,0,0,0)");
    ctx.fillStyle = glow;
    ctx.beginPath(); ctx.arc(cx, cy, r * 3, 0, Math.PI * 2); ctx.fill();
    ctx.fillStyle = o.seed[0] > 0.5 ? "#ff5ac8" : "#50e6ff";
    ctx.beginPath(); ctx.arc(cx, cy, r, 0, Math.PI * 2); ctx.fill();
    ctx.fillStyle = "#3aa856";
    ctx.beginPath(); ctx.ellipse(x - h * 0.08, y - h * 0.3, h * 0.12, h * 0.04, -0.6, 0, Math.PI * 2); ctx.fill();
  },
  crate(ctx, x, y, h) {
    const w = h, top = h * 0.22;
    ctx.fillStyle = "#b07a45";
    ctx.beginPath();
    ctx.moveTo(x - w / 2, y - h); ctx.lineTo(x - w / 2 + top, y - h - top * 0.6);
    ctx.lineTo(x + w / 2 + top, y - h - top * 0.6); ctx.lineTo(x + w / 2, y - h); ctx.fill();
    ctx.fillStyle = "#7d522b";
    ctx.beginPath();
    ctx.moveTo(x + w / 2, y); ctx.lineTo(x + w / 2, y - h); ctx.lineTo(x + w / 2 + top, y - h - top * 0.6);
    ctx.lineTo(x + w / 2 + top, y - top * 0.6); ctx.fill();
    ctx.fillStyle = "#9b6a3c";
    ctx.fillRect(x - w / 2, y - h, w, h);
    ctx.strokeStyle = "#5e3c1e";
    ctx.lineWidth = Math.max(1.5, h * 0.035);
    ctx.strokeRect(x - w / 2, y - h, w, h);
    for (let i = 1; i < 4; i++) { ctx.beginPath(); ctx.moveTo(x - w / 2, y - h + (h * i) / 4); ctx.lineTo(x + w / 2, y - h + (h * i) / 4); ctx.stroke(); }
    ctx.lineWidth = Math.max(2, h * 0.06);
    ctx.beginPath(); ctx.moveTo(x - w / 2, y); ctx.lineTo(x + w / 2, y - h); ctx.stroke();
  },
  girder(ctx, x, y, h) {
    const w = h * 0.16, fl = h * 0.06;
    const g = ctx.createLinearGradient(x - w, 0, x + w, 0);
    g.addColorStop(0, "#5b6068"); g.addColorStop(0.5, "#a7adb5"); g.addColorStop(1, "#4b5058");
    ctx.fillStyle = g;
    ctx.fillRect(x - w * 0.25, y - h, w * 0.5, h);
    ctx.fillRect(x - w, y - h, w * 2, fl);
    ctx.fillRect(x - w, y - fl, w * 2, fl);
    ctx.fillStyle = "#c46a2b";
    ctx.fillRect(x - w * 2.2, y - h * 0.62, w * 4.4, fl * 0.9);
    ctx.fillStyle = "#30343a";
    for (let i = 0; i < 6; i++) { ctx.beginPath(); ctx.arc(x, y - h * (0.12 + i * 0.15), Math.max(1.2, w * 0.08), 0, Math.PI * 2); ctx.fill(); }
  },
  barrel(ctx, x, y, h, t, o) {
    const w = h * 0.65, e = w * 0.16;
    const toxic = o.seed[1] > 0.5;
    const g = ctx.createLinearGradient(x - w / 2, 0, x + w / 2, 0);
    g.addColorStop(0, toxic ? "#2f5d1e" : "#5a2a1e");
    g.addColorStop(0.45, toxic ? "#69b33f" : "#a5503a");
    g.addColorStop(1, toxic ? "#244a17" : "#4a2017");
    ctx.fillStyle = g;
    ctx.fillRect(x - w / 2, y - h + e, w, h - e);
    ctx.beginPath(); ctx.ellipse(x, y, w / 2, e, 0, 0, Math.PI); ctx.fill();
    ctx.fillStyle = toxic ? "#7ed957" : "#b86a52";
    ctx.beginPath(); ctx.ellipse(x, y - h + e, w / 2, e, 0, 0, Math.PI * 2); ctx.fill();
    ctx.strokeStyle = "rgba(0,0,0,0.4)";
    ctx.lineWidth = Math.max(1.5, h * 0.03);
    [0.3, 0.7].forEach(k => { ctx.beginPath(); ctx.ellipse(x, y - h * k, w / 2, e, 0, 0, Math.PI); ctx.stroke(); });
    if (toxic) {
      ctx.fillStyle = "#e8f542";
      ctx.font = `bold ${Math.max(8, h * 0.28)}px sans-serif`;
      ctx.textAlign = "center";
      ctx.fillText("☢", x, y - h * 0.42);
    }
  },
  rock(ctx, x, y, h, t, o) {
    const w = h * 1.6;
    const g = ctx.createLinearGradient(0, y - h, 0, y);
    g.addColorStop(0, "#9a9a9a"); g.addColorStop(1, "#555");
    ctx.fillStyle = g;
    ctx.beginPath();
    ctx.moveTo(x - w / 2, y);
    const n = 7;
    for (let i = 0; i <= n; i++) {
      const px = x - w / 2 + (w * i) / n;
      const py = y - h * (0.35 + 0.65 * Math.sin((i / n) * Math.PI)) * (0.75 + o.seed[i] * 0.25);
      ctx.lineTo(px, py);
    }
    ctx.lineTo(x + w / 2, y);
    ctx.closePath();
    ctx.fill();
  },
  crystal(ctx, x, y, h, t, o) {
    const glow = 0.6 + Math.sin(t * 2 + o.phase) * 0.25;
    for (let i = 0; i < 4; i++) {
      const hh = h * (0.5 + o.seed[i] * 0.5), w = h * 0.16, off = (i - 1.5) * w * 0.9, tilt = (i - 1.5) * 0.18;
      ctx.save();
      ctx.translate(x + off, y);
      ctx.rotate(tilt);
      ctx.shadowColor = `rgba(170,90,255,${glow})`;
      ctx.shadowBlur = h * 0.25;
      ctx.fillStyle = i % 2 ? "#a970ff" : "#7b3fe4";
      ctx.beginPath();
      ctx.moveTo(-w / 2, 0); ctx.lineTo(-w / 2, -hh * 0.75); ctx.lineTo(0, -hh); ctx.lineTo(w / 2, -hh * 0.75); ctx.lineTo(w / 2, 0);
      ctx.fill();
      ctx.restore();
    }
  },
  mushroom(ctx, x, y, h) {
    ctx.fillStyle = "#efe3c8";
    ctx.fillRect(x - h * 0.12, y - h * 0.6, h * 0.24, h * 0.6);
    ctx.fillStyle = "#d8262e";
    ctx.beginPath(); ctx.ellipse(x, y - h * 0.6, h * 0.5, h * 0.38, 0, Math.PI, 0); ctx.fill();
    ctx.fillStyle = "#fff";
    [[-0.22, -0.78, 0.07], [0.12, -0.86, 0.06], [0.28, -0.68, 0.05], [-0.02, -0.7, 0.05]].forEach(([dx, dy, r]) => {
      ctx.beginPath(); ctx.arc(x + dx * h, y + dy * h, r * h, 0, Math.PI * 2); ctx.fill();
    });
  }
};

function drawMonster(ctx, x, y, h, t, m, now) {
  const type = m.type;
  const w = h * 0.95;
  const squish = 1 + Math.sin(t * 6 + m.phase) * 0.05;
  const hurt = now - m.hurtAt < 180;

  // legs / tentacles
  ctx.strokeStyle = type.color;
  ctx.lineWidth = Math.max(2, h * 0.07);
  ctx.lineCap = "round";
  for (let i = 0; i < 4; i++) {
    const lx = x - w * 0.3 + (i * w * 0.6) / 3;
    const k = Math.sin(t * 8 + i * 1.7 + m.phase) * h * 0.05;
    ctx.beginPath(); ctx.moveTo(lx, y - h * 0.2); ctx.quadraticCurveTo(lx + k, y - h * 0.08, lx - k, y); ctx.stroke();
  }
  // horns
  if (type.horns) {
    ctx.fillStyle = "#f1e6c8";
    [-1, 1].forEach(s => {
      ctx.beginPath();
      ctx.moveTo(x + s * w * 0.25, y - h * 0.85);
      ctx.quadraticCurveTo(x + s * w * 0.55, y - h * 1.1, x + s * w * 0.45, y - h * 1.18);
      ctx.quadraticCurveTo(x + s * w * 0.4, y - h * 0.98, x + s * w * 0.12, y - h * 0.9);
      ctx.fill();
    });
  }
  // body
  const g = ctx.createRadialGradient(x - w * 0.15, y - h * 0.65, h * 0.05, x, y - h * 0.5, h * 0.6);
  g.addColorStop(0, hurt ? "#ffffff" : lighten(type.color));
  g.addColorStop(1, hurt ? "#ffdddd" : type.color);
  ctx.fillStyle = g;
  ctx.beginPath();
  ctx.ellipse(x, y - h * 0.5, (w / 2) * squish, (h * 0.45) / squish, 0, 0, Math.PI * 2);
  ctx.fill();
  // eyes
  const blink = Math.sin(t * 1.7 + m.phase * 3) > 0.97;
  const eyes = type.eye === 1 ? [0] : [-0.18, 0.18];
  for (const ex of eyes) {
    const er = type.eye === 1 ? h * 0.16 : h * 0.1;
    const cx = x + ex * w, cy = y - h * 0.62;
    ctx.fillStyle = "#fff";
    ctx.beginPath(); ctx.ellipse(cx, cy, er, blink ? er * 0.12 : er, 0, 0, Math.PI * 2); ctx.fill();
    if (!blink) {
      ctx.fillStyle = "#111";
      ctx.beginPath(); ctx.arc(cx + Math.sin(t * 0.9 + m.phase) * er * 0.35, cy + er * 0.1, er * 0.45, 0, Math.PI * 2); ctx.fill();
    }
  }
  // mouth + teeth
  const open = 0.5 + Math.sin(t * 3 + m.phase) * 0.5;
  ctx.fillStyle = "#3a0010";
  ctx.beginPath(); ctx.ellipse(x, y - h * 0.32, w * 0.24, h * (0.05 + 0.07 * open), 0, 0, Math.PI * 2); ctx.fill();
  ctx.fillStyle = "#fff";
  for (let i = 0; i < 5; i++) {
    const tx = x - w * 0.18 + (i * w * 0.36) / 4;
    ctx.beginPath(); ctx.moveTo(tx - w * 0.03, y - h * 0.37); ctx.lineTo(tx + w * 0.03, y - h * 0.37); ctx.lineTo(tx, y - h * 0.31); ctx.fill();
  }
  // HP pips for tougher monsters
  if (type.hp > 1) {
    for (let i = 0; i < type.hp; i++) {
      ctx.fillStyle = i < m.hp ? "#ff3b4f" : "rgba(255,255,255,0.35)";
      ctx.fillRect(x - type.hp * 7 + i * 14, y - h * 1.25, 10, 5);
    }
  }
}

function lighten(hex) {
  const n = parseInt(hex.slice(1), 16);
  const r = Math.min(255, ((n >> 16) & 255) + 70), g = Math.min(255, ((n >> 8) & 255) + 70), b = Math.min(255, (n & 255) + 70);
  return `rgb(${r},${g},${b})`;
}
