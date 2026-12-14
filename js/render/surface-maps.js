// Small generated textures that make simple shapes look like real materials: normal maps from a drawn
// height field (scratched metal, rubber grip, glove fabric), plus a few emissive textures. No image files.
import * as THREE from "../../vendor/three.bundle.js";

/** Deterministic random numbers, so the gun looks the same on every phone. */
function rng(seed) {
  let s = seed >>> 0;
  return () => ((s = (s * 1664525 + 1013904223) >>> 0) / 4294967296);
}

/** Height field drawn by draw(g, size, rnd) in grey → tangent-space normal map. */
function normalMap(size, seed, draw, strength = 2, repeat = [1, 1]) {
  const c = document.createElement("canvas");
  c.width = c.height = size;
  const g = c.getContext("2d", { willReadFrequently: true });
  g.fillStyle = "rgb(128,128,128)";
  g.fillRect(0, 0, size, size);
  draw(g, size, rng(seed));
  const h = g.getImageData(0, 0, size, size).data;
  const out = g.createImageData(size, size);
  const H = (x, y) => h[(((y + size) % size) * size + ((x + size) % size)) * 4] / 255;
  for (let y = 0; y < size; y++) {
    for (let x = 0; x < size; x++) {
      const dx = (H(x + 1, y) - H(x - 1, y)) * strength;
      const dy = (H(x, y + 1) - H(x, y - 1)) * strength;
      const l = Math.hypot(dx, dy, 1);
      const i = (y * size + x) * 4;
      out.data[i] = (-dx / l * 0.5 + 0.5) * 255;
      out.data[i + 1] = (dy / l * 0.5 + 0.5) * 255;
      out.data[i + 2] = (1 / l * 0.5 + 0.5) * 255;
      out.data[i + 3] = 255;
    }
  }
  g.putImageData(out, 0, 0);
  const t = new THREE.CanvasTexture(c);
  t.wrapS = t.wrapT = THREE.RepeatWrapping;
  t.repeat.set(repeat[0], repeat[1]);
  return t;
}

/** Roughness variation: smudges and polished wear (grey, used as roughnessMap). */
export function wearMap() {
  const c = document.createElement("canvas");
  c.width = c.height = 256;
  const g = c.getContext("2d");
  const r = rng(41);
  g.fillStyle = "rgb(200,200,200)";
  g.fillRect(0, 0, 256, 256);
  for (let i = 0; i < 70; i++) {
    const x = r() * 256, y = r() * 256, rad = 8 + r() * 40, v = 120 + r() * 120;
    const grad = g.createRadialGradient(x, y, 0, x, y, rad);
    grad.addColorStop(0, `rgba(${v},${v},${v},0.5)`);
    grad.addColorStop(1, `rgba(${v},${v},${v},0)`);
    g.fillStyle = grad;
    g.fillRect(x - rad, y - rad, rad * 2, rad * 2);
  }
  g.strokeStyle = "rgba(90,90,90,0.5)";
  for (let i = 0; i < 120; i++) {
    const x = r() * 256, y = r() * 256;
    g.lineWidth = 0.5 + r();
    g.beginPath(); g.moveTo(x, y); g.lineTo(x + (r() - 0.5) * 40, y + (r() - 0.5) * 10); g.stroke();
  }
  const t = new THREE.CanvasTexture(c);
  t.wrapS = t.wrapT = THREE.RepeatWrapping;
  t.repeat.set(2, 2);
  return t;
}

/** Worn gun metal: fine scratches and tiny pits. */
export function metalNormal() {
  return normalMap(256, 7, (g, s, r) => {
    for (let i = 0; i < 260; i++) {
      const x = r() * s, y = r() * s, len = 4 + r() * 30, a = (r() - 0.5) * 0.6;
      g.strokeStyle = `rgba(${r() < 0.5 ? 90 : 170},${r() < 0.5 ? 90 : 170},${r() < 0.5 ? 90 : 170},${0.15 + r() * 0.35})`;
      g.lineWidth = 0.6 + r() * 0.8;
      g.beginPath(); g.moveTo(x, y); g.lineTo(x + Math.cos(a) * len, y + Math.sin(a) * len); g.stroke();
    }
    for (let i = 0; i < 900; i++) {
      const v = 110 + r() * 40;
      g.fillStyle = `rgb(${v},${v},${v})`;
      g.fillRect(r() * s, r() * s, 1, 1);
    }
  }, 1.5, [2, 2]);
}

/** Polymer with a cast stipple (grips, magazine, handguard). */
export function stippleNormal() {
  return normalMap(256, 11, (g, s, r) => {
    for (let i = 0; i < 5000; i++) {
      const v = r() < 0.5 ? 100 : 160;
      g.fillStyle = `rgba(${v},${v},${v},0.5)`;
      g.beginPath(); g.arc(r() * s, r() * s, 0.8 + r() * 1.4, 0, Math.PI * 2); g.fill();
    }
  }, 2.5, [3, 3]);
}

/** Glove fabric: a tight weave with stitched seams. */
export function fabricNormal() {
  return normalMap(256, 23, (g, s, r) => {
    const n = 64, cell = s / n;
    for (let y = 0; y < n; y++) {
      for (let x = 0; x < n; x++) {
        const v = (x + y) % 2 ? 150 : 106;
        g.fillStyle = `rgb(${v},${v},${v})`;
        g.fillRect(x * cell, y * cell, cell, cell);
      }
    }
    g.strokeStyle = "rgba(60,60,60,0.8)";
    g.lineWidth = 2;
    for (let i = 0; i < 4; i++) {
      const y = (i + 0.5) * s / 4 + (r() - 0.5) * 8;
      g.setLineDash([5, 3]);
      g.beginPath(); g.moveTo(0, y); g.lineTo(s, y); g.stroke();
    }
    g.setLineDash([]);
  }, 1.8, [4, 4]);
}

/** Rubber knuckle armour: small raised hexagons. */
export function rubberNormal() {
  return normalMap(128, 31, (g, s) => {
    const R = 9;
    for (let y = 0; y < s + R; y += R * 1.5) {
      for (let x = 0; x < s + R; x += R * 1.75) {
        const ox = (Math.round(y / (R * 1.5)) % 2) * R * 0.87;
        const grad = g.createRadialGradient(x + ox, y, 0, x + ox, y, R * 0.8);
        grad.addColorStop(0, "rgb(190,190,190)");
        grad.addColorStop(1, "rgb(110,110,110)");
        g.fillStyle = grad;
        g.beginPath();
        for (let k = 0; k < 6; k++) {
          const a = (k / 6) * Math.PI * 2;
          g.lineTo(x + ox + Math.cos(a) * R * 0.8, y + Math.sin(a) * R * 0.8);
        }
        g.fill();
      }
    }
  }, 2, [2, 2]);
}

/** Holographic sight reticle: a red circle with a dot (drawn white, tinted by the material colour). */
export function reticleTexture() {
  const c = document.createElement("canvas");
  c.width = c.height = 128;
  const g = c.getContext("2d");
  g.strokeStyle = "white";
  g.fillStyle = "white";
  g.shadowColor = "white";
  g.shadowBlur = 6;
  g.lineWidth = 4;
  g.beginPath(); g.arc(64, 64, 40, 0, Math.PI * 2); g.stroke();
  for (const [x, y] of [[64, 14], [64, 114], [14, 64], [114, 64]]) {
    g.beginPath(); g.moveTo(x, y); g.lineTo(64 + (x - 64) * 0.78, 64 + (y - 64) * 0.78); g.stroke();
  }
  g.beginPath(); g.arc(64, 64, 5, 0, Math.PI * 2); g.fill();
  const t = new THREE.CanvasTexture(c);
  t.colorSpace = THREE.SRGBColorSpace;
  return t;
}

/** Soft round glow for muzzle flash and lights. */
export function glowTexture() {
  const c = document.createElement("canvas");
  c.width = c.height = 128;
  const g = c.getContext("2d");
  const grad = g.createRadialGradient(64, 64, 0, 64, 64, 64);
  grad.addColorStop(0, "rgba(255,255,255,1)");
  grad.addColorStop(0.2, "rgba(255,255,255,0.85)");
  grad.addColorStop(0.5, "rgba(255,255,255,0.25)");
  grad.addColorStop(1, "rgba(255,255,255,0)");
  g.fillStyle = grad;
  g.fillRect(0, 0, 128, 128);
  const t = new THREE.CanvasTexture(c);
  t.colorSpace = THREE.SRGBColorSpace;
  return t;
}
