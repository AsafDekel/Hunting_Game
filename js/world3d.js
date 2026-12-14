// 3D game world rendered over the real camera image (Three.js).
//
// How it sits on the real floor (no ARKit in the browser):
//  - The phone's gyroscope gives the camera's exact rotation, so the virtual floor plane
//    stays level with the real floor and objects stay in place when you turn.
//  - The camera height above the floor: standing/sitting preset, fine-tuned by dragging a
//    visible grid until it sits on the real floor (saved on the phone). Default 1.35 m.
//  - Orientation is applied every frame with a small delay matching the camera preview
//    latency, so objects move together with the video instead of ahead of / behind it.
//  - Objects cast soft shadows onto an invisible "shadow catcher" floor and get contact
//    shadows, and the scene lighting follows the brightness/colour of the camera image.
//  - Props stand in small clusters around you (not everywhere) and fade out when a person
//    stands in front of them. Walking around is not tracked (that needs the native app).

import * as THREE from "../vendor/three.bundle.js";
import { ViewGun } from "./viewgun.js";
import { View } from "./scene/view.js";
import { MatteLayer } from "./render/matte-layer.js";

const rand = (a, b) => a + Math.random() * (b - a);
const pick = arr => arr[Math.floor(Math.random() * arr.length)];
const TAU = Math.PI * 2;
const FLOOR_KEY = "facetag:floorHeight";

// ---------------------------------------------------------------- textures (canvas-generated)

function canvasTexture(w, h, draw) {
  const c = document.createElement("canvas");
  c.width = w; c.height = h;
  draw(c.getContext("2d"), w, h);
  const t = new THREE.CanvasTexture(c);
  t.colorSpace = THREE.SRGBColorSpace;
  t.anisotropy = 4;
  return t;
}

let _tex = null;
function textures() {
  if (_tex) return _tex;
  const wood = canvasTexture(256, 256, (g, w, h) => {
    g.fillStyle = "#9a6a3a"; g.fillRect(0, 0, w, h);
    for (let i = 0; i < 5; i++) {
      const y = (i * h) / 5;
      g.fillStyle = i % 2 ? "#a8743f" : "#8f5f33";
      g.fillRect(0, y + 2, w, h / 5 - 4);
      g.strokeStyle = "rgba(60,30,10,0.35)";
      for (let k = 0; k < 6; k++) {
        g.beginPath();
        const yy = y + 6 + Math.random() * (h / 5 - 12);
        g.moveTo(0, yy);
        g.bezierCurveTo(w * 0.3, yy + rand(-4, 4), w * 0.6, yy + rand(-4, 4), w, yy + rand(-3, 3));
        g.stroke();
      }
    }
    g.strokeStyle = "#5b3a1c"; g.lineWidth = 18; g.strokeRect(9, 9, w - 18, h - 18);
    g.lineWidth = 16; g.beginPath(); g.moveTo(16, h - 16); g.lineTo(w - 16, 16); g.stroke();
    g.fillStyle = "#3b3b3b";
    for (const [x, y] of [[18, 18], [w - 18, 18], [18, h - 18], [w - 18, h - 18]]) { g.beginPath(); g.arc(x, y, 4, 0, TAU); g.fill(); }
  });
  const hazard = canvasTexture(256, 128, (g, w, h) => {
    g.fillStyle = "#e3b505"; g.fillRect(0, 0, w, h);
    g.fillStyle = "#1d1d1d";
    for (let x = -h; x < w; x += 36) { g.beginPath(); g.moveTo(x, 0); g.lineTo(x + 18, 0); g.lineTo(x + 18 + h, h); g.lineTo(x + h, h); g.fill(); }
    g.fillStyle = "#e3b505"; g.fillRect(w * 0.3, h * 0.22, w * 0.4, h * 0.56);
    g.fillStyle = "#1d1d1d"; g.font = "bold 54px sans-serif"; g.textAlign = "center"; g.textBaseline = "middle"; g.fillText("☢", w / 2, h / 2 + 3);
  });
  const contact = canvasTexture(128, 128, (g, w, h) => {
    const grd = g.createRadialGradient(w / 2, h / 2, 0, w / 2, h / 2, w / 2);
    grd.addColorStop(0, "rgba(0,0,0,0.55)"); grd.addColorStop(0.6, "rgba(0,0,0,0.18)"); grd.addColorStop(1, "rgba(0,0,0,0)");
    g.fillStyle = grd; g.fillRect(0, 0, w, h);
  });
  const ring = canvasTexture(256, 256, (g, w, h) => {
    g.strokeStyle = "rgba(90,255,160,0.95)"; g.lineWidth = 10;
    g.beginPath(); g.arc(w / 2, h / 2, w / 2 - 14, 0, TAU); g.stroke();
    g.lineWidth = 4; g.beginPath(); g.arc(w / 2, h / 2, w / 4, 0, TAU); g.stroke();
  });
  _tex = { wood, hazard, contact, ring };
  return _tex;
}

function contactShadow(radius) {
  const m = new THREE.Mesh(
    new THREE.PlaneGeometry(radius * 2, radius * 2),
    new THREE.MeshBasicMaterial({ map: textures().contact, transparent: true, depthWrite: false })
  );
  m.rotation.x = -Math.PI / 2;
  m.position.y = 0.005;
  m.renderOrder = -1;
  return m;
}

function shade(obj) {
  obj.traverse(o => { if (o.isMesh && !o.material.transparent) { o.castShadow = true; o.receiveShadow = true; } });
  return obj;
}

/** Organic irregularity: displace sphere-like geometry with smooth noise. */
function wobble(geo, amount, seed = Math.random() * 10) {
  const p = geo.attributes.position, v = new THREE.Vector3();
  for (let i = 0; i < p.count; i++) {
    v.fromBufferAttribute(p, i);
    const n = Math.sin(v.x * 7 + seed) * Math.sin(v.y * 6 + seed * 1.3) * Math.sin(v.z * 8 + seed * 0.7);
    v.multiplyScalar(1 + n * amount);
    p.setXYZ(i, v.x, v.y, v.z);
  }
  geo.computeVertexNormals();
  return geo;
}

// ---------------------------------------------------------------- props

function makeFern() {
  const g = new THREE.Group();
  const mat = new THREE.MeshStandardMaterial({ vertexColors: true, side: THREE.DoubleSide, roughness: 0.55 });
  const leaves = [];
  const n = 9;
  for (let i = 0; i < n; i++) {
    const len = rand(0.45, 0.75), wid = rand(0.07, 0.11), seg = 14;
    const pos = [], col = [], idx = [];
    const c0 = new THREE.Color("#1f5a2a"), c1 = new THREE.Color(pick(["#5fbf4a", "#7fd35b", "#4caf50"]));
    for (let s = 0; s <= seg; s++) {
      const t = s / seg;
      const w = wid * Math.sin(Math.PI * Math.min(1, t * 1.15)) * (1 - t * 0.3);
      const y = Math.sin(t * Math.PI * 0.55) * len * 0.75;
      const z = t * len * 0.85;
      const droop = t * t * len * 0.35;
      pos.push(-w, y - droop, z, w, y - droop, z, 0, y - droop + w * 0.25, z);
      const c = c0.clone().lerp(c1, t);
      for (let k = 0; k < 3; k++) col.push(c.r, c.g, c.b);
      if (s < seg) {
        const a = s * 3, b = a + 3;
        idx.push(a, a + 2, b + 2, a, b + 2, b, a + 2, a + 1, b + 1, a + 2, b + 1, b + 2);
      }
    }
    const geo = new THREE.BufferGeometry();
    geo.setAttribute("position", new THREE.Float32BufferAttribute(pos, 3));
    geo.setAttribute("color", new THREE.Float32BufferAttribute(col, 3));
    geo.setIndex(idx);
    geo.computeVertexNormals();
    const leaf = new THREE.Mesh(geo, mat);
    const pivot = new THREE.Group();
    pivot.rotation.y = (i / n) * TAU + rand(-0.2, 0.2);
    pivot.rotation.x = -rand(0.15, 0.45);
    pivot.add(leaf);
    g.add(pivot);
    leaves.push({ pivot, base: pivot.rotation.x, phase: Math.random() * 10 });
  }
  g.add(contactShadow(0.55));
  g.userData.animate = t => { for (const l of leaves) l.pivot.rotation.x = l.base + Math.sin(t * 1.4 + l.phase) * 0.05; };
  return shade(g);
}

function makeGlowFlowers() {
  const g = new THREE.Group();
  const bulbs = [];
  const [main, light] = pick([["#ff2fb9", "#ff9be0"], ["#18c8ff", "#a9ecff"], ["#ff8a1f", "#ffd29a"]]);
  const stemMat = new THREE.MeshStandardMaterial({ color: "#2f7d3a", roughness: 0.55 });
  const leafMat = new THREE.MeshStandardMaterial({ color: "#3f9b46", roughness: 0.5, side: THREE.DoubleSide });
  const petalMat = new THREE.MeshPhysicalMaterial({ color: main, roughness: 0.35, sheen: 0.8, sheenColor: new THREE.Color(light), side: THREE.DoubleSide });
  for (let i = 0; i < 3; i++) {
    const h = rand(0.35, 0.6);
    const ox = (i - 1) * 0.16 + rand(-0.04, 0.04), oz = rand(-0.12, 0.12);
    const curve = new THREE.CatmullRomCurve3([
      new THREE.Vector3(ox, 0, oz), new THREE.Vector3(ox + rand(-0.03, 0.03), h * 0.5, oz),
      new THREE.Vector3(ox + rand(-0.06, 0.06), h, oz + rand(-0.05, 0.05))
    ]);
    g.add(new THREE.Mesh(new THREE.TubeGeometry(curve, 16, 0.018, 8), stemMat));
    const top = curve.getPoint(1);
    // cup of petals
    for (let k = 0; k < 6; k++) {
      const petal = new THREE.Mesh(new THREE.SphereGeometry(0.07, 16, 10, 0, TAU, 0, Math.PI / 2), petalMat);
      petal.scale.set(0.55, 1.1, 0.25);
      const pivot = new THREE.Group();
      pivot.position.copy(top);
      pivot.rotation.y = (k / 6) * TAU;
      petal.position.set(0, 0.0, 0.035);
      petal.rotation.x = 0.55;
      pivot.add(petal);
      g.add(pivot);
    }
    const bulbMat = new THREE.MeshStandardMaterial({ color: light, emissive: main, emissiveIntensity: 2.2, roughness: 0.25 });
    const bulb = new THREE.Mesh(new THREE.SphereGeometry(0.035, 20, 14), bulbMat);
    bulb.position.copy(top).add(new THREE.Vector3(0, 0.02, 0));
    g.add(bulb);
    bulbs.push({ mat: bulbMat, phase: Math.random() * 10 });
    // a leaf on the stem
    const leaf = new THREE.Mesh(new THREE.SphereGeometry(0.06, 12, 8), leafMat);
    leaf.scale.set(1.4, 0.12, 0.5);
    leaf.position.set(ox + 0.06, h * 0.35, oz);
    leaf.rotation.z = 0.5;
    g.add(leaf);
  }
  g.add(contactShadow(0.35));
  g.userData.animate = t => { for (const b of bulbs) b.mat.emissiveIntensity = 1.6 + Math.sin(t * 2.2 + b.phase) * 0.8; };
  return shade(g);
}

function makeMushrooms() {
  const g = new THREE.Group();
  const capMat = new THREE.MeshPhysicalMaterial({ color: pick(["#d8262e", "#c2185b", "#e65100"]), roughness: 0.35, clearcoat: 0.6, clearcoatRoughness: 0.3 });
  const stemMat = new THREE.MeshStandardMaterial({ color: "#efe3c8", roughness: 0.8 });
  const dotMat = new THREE.MeshStandardMaterial({ color: "#fffaf0", roughness: 0.7 });
  const n = 2 + Math.floor(Math.random() * 2);
  for (let i = 0; i < n; i++) {
    const s = rand(0.6, 1.1);
    const m = new THREE.Group();
    const stem = new THREE.Mesh(new THREE.CylinderGeometry(0.035 * s, 0.05 * s, 0.22 * s, 16), stemMat);
    stem.position.y = 0.11 * s;
    const cap = new THREE.Mesh(new THREE.SphereGeometry(0.13 * s, 32, 16, 0, TAU, 0, Math.PI / 2), capMat);
    cap.scale.y = 0.75;
    cap.position.y = 0.21 * s;
    m.add(stem, cap);
    for (let k = 0; k < 7; k++) {
      const a = Math.random() * TAU, el = rand(0.25, 1.2);
      const d = new THREE.Mesh(new THREE.SphereGeometry(0.018 * s, 8, 6), dotMat);
      d.position.set(Math.cos(a) * Math.cos(el) * 0.13 * s, 0.21 * s + Math.sin(el) * 0.13 * s * 0.75, Math.sin(a) * Math.cos(el) * 0.13 * s);
      d.scale.y = 0.4;
      d.lookAt(d.position.clone().multiplyScalar(2));
      m.add(d);
    }
    m.position.set(rand(-0.15, 0.15), 0, rand(-0.15, 0.15));
    m.rotation.z = rand(-0.12, 0.12);
    g.add(m);
  }
  g.add(contactShadow(0.3));
  return shade(g);
}

function makeCrystals() {
  const g = new THREE.Group();
  const color = pick(["#9b5cff", "#4fd1ff", "#ff5fa2"]);
  const mat = new THREE.MeshPhysicalMaterial({
    color, roughness: 0.08, metalness: 0.1, clearcoat: 1, iridescence: 0.7, iridescenceIOR: 1.6,
    emissive: color, emissiveIntensity: 0.35, transparent: true, opacity: 0.9, flatShading: true
  });
  const shards = [];
  for (let i = 0; i < 6; i++) {
    const h = rand(0.18, 0.5), r = rand(0.035, 0.07);
    const shard = new THREE.Group();
    const body = new THREE.Mesh(new THREE.CylinderGeometry(r, r * 1.1, h, 6), mat);
    body.position.y = h / 2;
    const tip = new THREE.Mesh(new THREE.ConeGeometry(r, r * 2.2, 6), mat);
    tip.position.y = h + r * 1.1;
    shard.add(body, tip);
    shard.position.set(rand(-0.12, 0.12), 0, rand(-0.12, 0.12));
    shard.rotation.set(rand(-0.45, 0.45), Math.random() * TAU, rand(-0.45, 0.45));
    g.add(shard);
    shards.push(shard);
  }
  g.add(contactShadow(0.3));
  g.userData.animate = t => { mat.emissiveIntensity = 0.3 + Math.sin(t * 1.8) * 0.15; };
  g.traverse(o => { if (o.isMesh) o.castShadow = true; });
  return g;
}

function makeRocks() {
  const g = new THREE.Group();
  const mat = new THREE.MeshStandardMaterial({ color: pick(["#7d7a75", "#6b6259", "#8a8378"]), roughness: 0.95, flatShading: true });
  const n = 2 + Math.floor(Math.random() * 2);
  for (let i = 0; i < n; i++) {
    const s = rand(0.12, 0.28);
    const rock = new THREE.Mesh(wobble(new THREE.IcosahedronGeometry(s, 1), 0.22), mat);
    rock.scale.y = rand(0.5, 0.8);
    rock.position.set(rand(-0.25, 0.25), s * rock.scale.y * 0.7, rand(-0.25, 0.25));
    rock.rotation.y = Math.random() * TAU;
    g.add(rock);
  }
  g.add(contactShadow(0.45));
  return shade(g);
}

function makeCrate() {
  const s = rand(0.45, 0.6);
  const mat = new THREE.MeshStandardMaterial({ map: textures().wood, bumpMap: textures().wood, bumpScale: 2, roughness: 0.85 });
  const box = new THREE.Mesh(new THREE.BoxGeometry(s, s, s), mat);
  box.position.y = s / 2;
  box.rotation.y = Math.random() * TAU;
  const g = new THREE.Group();
  g.add(box, contactShadow(s * 0.9));
  if (Math.random() < 0.5) {
    const small = box.clone();
    small.scale.setScalar(0.6);
    small.position.set(s * 0.75, s * 0.3, rand(-0.1, 0.1));
    small.rotation.y += 0.6;
    g.add(small);
  }
  return shade(g);
}

function makeBarrel() {
  const g = new THREE.Group();
  const toxic = Math.random() < 0.5;
  const body = new THREE.Mesh(
    new THREE.CylinderGeometry(0.27, 0.27, 0.85, 40, 1),
    new THREE.MeshStandardMaterial(toxic ? { map: textures().hazard, metalness: 0.4, roughness: 0.5 } : { color: "#8c2f1e", metalness: 0.65, roughness: 0.45 })
  );
  body.position.y = 0.425;
  const ringMat = new THREE.MeshStandardMaterial({ color: "#3a3a3a", metalness: 0.9, roughness: 0.35 });
  for (const y of [0.15, 0.43, 0.7]) {
    const ring = new THREE.Mesh(new THREE.TorusGeometry(0.272, 0.015, 8, 40), ringMat);
    ring.rotation.x = Math.PI / 2;
    ring.position.y = y;
    g.add(ring);
  }
  const lid = new THREE.Mesh(new THREE.CylinderGeometry(0.26, 0.26, 0.02, 40), ringMat);
  lid.position.y = 0.86;
  g.add(body, lid, contactShadow(0.42));
  g.rotation.y = Math.random() * TAU;
  return shade(g);
}

function makePipes() {
  const g = new THREE.Group();
  const mat = new THREE.MeshStandardMaterial({ color: "#9aa3ad", metalness: 0.85, roughness: 0.3 });
  const rust = new THREE.MeshStandardMaterial({ color: "#a2512b", metalness: 0.5, roughness: 0.7 });
  const r = 0.08, len = rand(1.0, 1.5);
  const layout = [[-r * 1.05, r], [r * 1.05, r], [0, r * 2.75]];
  layout.forEach(([x, y], i) => {
    const p = new THREE.Mesh(new THREE.CylinderGeometry(r, r, len, 28, 1, false), i === 2 ? rust : mat);
    p.rotation.z = Math.PI / 2;
    p.position.set(0, y, x);
    g.add(p);
  });
  g.add(contactShadow(0.8));
  g.rotation.y = Math.random() * TAU;
  return shade(g);
}

const CLUSTERS = [
  () => [makeFern(), makeRocks(), makeMushrooms()],
  () => [makeCrystals(), makeRocks()],
  () => [makeCrate(), makeBarrel()],
  () => [makeGlowFlowers(), makeFern()],
  () => [makePipes(), makeRocks()],
  () => [makeMushrooms(), makeGlowFlowers()]
];

// ---------------------------------------------------------------- monsters

function eye(radius, irisColor) {
  const g = new THREE.Group();
  const white = new THREE.Mesh(new THREE.SphereGeometry(radius, 24, 16), new THREE.MeshPhysicalMaterial({ color: "#ffffff", roughness: 0.15, clearcoat: 1 }));
  const iris = new THREE.Mesh(new THREE.SphereGeometry(radius * 0.55, 20, 12), new THREE.MeshStandardMaterial({ color: irisColor, emissive: irisColor, emissiveIntensity: 0.6, roughness: 0.3 }));
  iris.position.z = radius * 0.8;
  iris.scale.z = 0.5;
  const pupil = new THREE.Mesh(new THREE.SphereGeometry(radius * 0.3, 16, 10), new THREE.MeshStandardMaterial({ color: "#050505", roughness: 0.2 }));
  pupil.position.z = radius * 0.98;
  pupil.scale.z = 0.4;
  const glint = new THREE.Mesh(new THREE.SphereGeometry(radius * 0.09, 8, 6), new THREE.MeshBasicMaterial({ color: "#ffffff" }));
  glint.position.set(radius * 0.18, radius * 0.2, radius * 1.1);
  g.add(white, iris, pupil, glint);
  return g;
}

function teeth(n, width, size, y, z, mat) {
  const g = new THREE.Group();
  for (let i = 0; i < n; i++) {
    const t = new THREE.Mesh(new THREE.ConeGeometry(size * 0.45, size, 6), mat);
    t.position.set(-width / 2 + (i + 0.5) * (width / n), y, z);
    t.rotation.x = Math.PI;
    g.add(t);
  }
  return g;
}

const MONSTERS = {
  jelly() {
    // Floating jellyfish: hovering creatures hide small floor-height errors.
    const g = new THREE.Group();
    const color = pick(["#ff6ad5", "#7ae0ff", "#b388ff"]);
    const mat = new THREE.MeshPhysicalMaterial({ color, roughness: 0.15, clearcoat: 1, transparent: true, opacity: 0.82, emissive: color, emissiveIntensity: 0.35, side: THREE.DoubleSide });
    const bell = new THREE.Mesh(new THREE.SphereGeometry(0.26, 40, 20, 0, TAU, 0, Math.PI * 0.55), mat);
    bell.scale.y = 0.85;
    const inner = new THREE.Mesh(new THREE.SphereGeometry(0.12, 20, 12), new THREE.MeshStandardMaterial({ color: "#ffffff", emissive: color, emissiveIntensity: 0.9, transparent: true, opacity: 0.7 }));
    inner.position.y = 0.06;
    const e1 = eye(0.05, "#1b1b6b"), e2 = eye(0.05, "#1b1b6b");
    e1.position.set(-0.08, 0.1, 0.2); e2.position.set(0.08, 0.1, 0.2);
    const holder = new THREE.Group();
    holder.add(bell, inner, e1, e2);
    const tentacles = [];
    const tmat = new THREE.MeshStandardMaterial({ color, emissive: color, emissiveIntensity: 0.4, transparent: true, opacity: 0.8 });
    for (let i = 0; i < 7; i++) {
      const a = (i / 7) * TAU;
      const pivot = new THREE.Group();
      pivot.position.set(Math.cos(a) * 0.16, -0.01, Math.sin(a) * 0.16);
      const len = rand(0.35, 0.55);
      const tent = new THREE.Mesh(new THREE.CylinderGeometry(0.012, 0.004, len, 6), tmat);
      tent.position.y = -len / 2;
      pivot.add(tent);
      holder.add(pivot);
      tentacles.push(pivot);
    }
    holder.position.y = 1.0;
    g.add(holder);
    return { group: g, body: holder, eyes: [e1, e2], mats: [mat], tentacles, height: 1.25, radius: 0.3, hp: 1, hover: true, speed: 0.3 };
  },
  slime() {
    const g = new THREE.Group();
    const color = pick(["#38d97a", "#29c4d9", "#b4e33d"]);
    const mat = new THREE.MeshPhysicalMaterial({ color, roughness: 0.18, clearcoat: 1, clearcoatRoughness: 0.05, sheen: 0.15, sheenColor: new THREE.Color("#ffffff"), emissive: color, emissiveIntensity: 0.04 });
    const geo = wobble(new THREE.SphereGeometry(0.34, 48, 32), 0.05);
    const p = geo.attributes.position;
    for (let i = 0; i < p.count; i++) if (p.getY(i) < 0) p.setY(i, p.getY(i) * 0.55);
    geo.computeVertexNormals();
    const body = new THREE.Mesh(geo, mat);
    body.position.y = 0.2;
        const eyes = new THREE.Group();
    const e1 = eye(0.075, "#2b6cff"), e2 = eye(0.06, "#2b6cff");
    e1.position.set(-0.1, 0.33, 0.29); e2.position.set(0.11, 0.31, 0.3);
    eyes.add(e1, e2);
    const mouth = new THREE.Mesh(new THREE.TorusGeometry(0.065, 0.018, 10, 24, Math.PI), new THREE.MeshStandardMaterial({ color: "#2a0b14", roughness: 0.6 }));
    mouth.position.set(0, 0.25, 0.325);
    mouth.rotation.set(-0.35, 0, Math.PI);
    g.add(body, eyes, mouth);
    return { group: g, body, eyes: [e1, e2], mats: [mat], height: 0.45, radius: 0.36, hp: 1, hop: 0.12, speed: 0.35 };
  },
  imp() {
    const g = new THREE.Group();
    const skin = new THREE.MeshPhysicalMaterial({ color: pick(["#d1452b", "#c2362f", "#e0662f"]), roughness: 0.55, sheen: 0.4, sheenColor: new THREE.Color("#ffb0a0") });
    const body = new THREE.Mesh(new THREE.CapsuleGeometry(0.24, 0.32, 8, 24), skin);
    body.position.y = 0.52;
    const belly = new THREE.Mesh(new THREE.SphereGeometry(0.19, 24, 16), new THREE.MeshStandardMaterial({ color: "#f2b28a", roughness: 0.7 }));
    belly.scale.set(1, 1.15, 0.45);
    belly.position.set(0, 0.46, 0.17);
    const big = eye(0.11, "#ff8a00");
    big.position.set(0, 0.74, 0.19);
    const hornMat = new THREE.MeshStandardMaterial({ color: "#efe2c2", roughness: 0.45 });
    const horns = [];
    for (const s of [-1, 1]) {
      const curve = new THREE.QuadraticBezierCurve3(new THREE.Vector3(s * 0.12, 0.86, 0), new THREE.Vector3(s * 0.3, 0.98, 0), new THREE.Vector3(s * 0.26, 1.14, -0.05));
      const pts = curve.getPoints(10);
      pts.forEach((pt, i) => {
        if (i === pts.length - 1) return;
        const r = 0.05 * (1 - i / pts.length) + 0.006;
        const seg = new THREE.Mesh(new THREE.SphereGeometry(r, 10, 8), hornMat);
        seg.position.copy(pt);
        g.add(seg);
      });
      horns.push(s);
    }
    const mouth = new THREE.Mesh(new THREE.SphereGeometry(0.1, 20, 10, 0, TAU, Math.PI / 2, Math.PI / 2), new THREE.MeshStandardMaterial({ color: "#2a0b14", roughness: 0.6, side: THREE.DoubleSide }));
    mouth.scale.set(1, 0.5, 0.6);
    mouth.position.set(0, 0.6, 0.21);
    const toothMat = new THREE.MeshStandardMaterial({ color: "#ffffff", roughness: 0.3 });
    const tth = teeth(4, 0.15, 0.035, 0.61, 0.25, toothMat);
    const limbs = [];
    for (const s of [-1, 1]) {
      const arm = new THREE.Mesh(new THREE.CapsuleGeometry(0.05, 0.22, 6, 12), skin);
      arm.position.set(s * 0.3, 0.55, 0.02);
      arm.rotation.z = s * 0.5;
      const leg = new THREE.Mesh(new THREE.CapsuleGeometry(0.065, 0.12, 6, 12), skin);
      leg.position.set(s * 0.12, 0.13, 0);
      g.add(arm, leg);
      limbs.push({ arm, leg, s });
    }
    g.add(body, belly, big, mouth, tth);
    return { group: g, body, eyes: [big], mats: [skin], limbs, height: 1.15, radius: 0.4, hp: 2, hop: 0.03, speed: 0.5 };
  },
  puffer() {
    const g = new THREE.Group();
    const color = pick(["#7b2ff7", "#5b3cc4", "#a12fd1"]);
    const mat = new THREE.MeshPhysicalMaterial({ color, roughness: 0.3, clearcoat: 0.8, sheen: 0.5, sheenColor: new THREE.Color("#e0c0ff") });
    const body = new THREE.Mesh(wobble(new THREE.IcosahedronGeometry(0.28, 3), 0.03), mat);
    const spikeMat = new THREE.MeshStandardMaterial({ color: "#f5e663", roughness: 0.4, emissive: "#6b5b00", emissiveIntensity: 0.3 });
    const dirs = new THREE.IcosahedronGeometry(1, 1).attributes.position;
    const seen = new Set();
    for (let i = 0; i < dirs.count; i++) {
      const v = new THREE.Vector3().fromBufferAttribute(dirs, i).normalize();
      const key = v.toArray().map(x => x.toFixed(2)).join();
      if (seen.has(key) || v.z > 0.55) continue;
      seen.add(key);
      const spike = new THREE.Mesh(new THREE.ConeGeometry(0.035, 0.14, 8), spikeMat);
      spike.position.copy(v.clone().multiplyScalar(0.3));
      spike.quaternion.setFromUnitVectors(new THREE.Vector3(0, 1, 0), v);
      body.add(spike);
    }
    const e1 = eye(0.07, "#00f0ff"), e2 = eye(0.07, "#00f0ff");
    e1.position.set(-0.1, 0.06, 0.24); e2.position.set(0.1, 0.06, 0.24);
    const mouth = new THREE.Mesh(new THREE.TorusGeometry(0.05, 0.015, 8, 16), new THREE.MeshStandardMaterial({ color: "#2a0b14" }));
    mouth.position.set(0, -0.08, 0.27);
    const holder = new THREE.Group();
    holder.add(body, e1, e2, mouth);
    holder.position.y = 0.75;
    g.add(holder);
    return { group: g, body: holder, eyes: [e1, e2], mats: [mat], height: 1.05, radius: 0.38, hp: 1, hover: true, speed: 0.4 };
  }
};

// ---------------------------------------------------------------- world

export class World3D {
  constructor(cfg, canvas) {
    this.cfg = cfg;
    this.canvas = canvas;
    this.oriented = false;
    this.fallback = false;
    this.monsters = [];
    this.clusters = [];
    this.onEvent = null;
    this.floorHeight = Number(localStorage.getItem(FLOOR_KEY)) || cfg.defaultCameraHeight;
    this.calibrated = !!localStorage.getItem(FLOOR_KEY);
    this._orient = null;
    this._orientBuf = []; // recent samples, for video-latency compensation
    this.angularSpeed = 0; // degrees per second, smoothed
    this._onOrient = e => {
      if (e.alpha == null || e.beta == null || e.gamma == null) return;
      const s = { alpha: e.alpha, beta: e.beta, gamma: e.gamma, t: performance.now() };
      this._orientBuf.push(s);
      if (this._orientBuf.length > 40) this._orientBuf.shift();
      this._orient = s;
      this.oriented = true;
    };
    this._ready = false;
  }

  /** Call inside a tap (iOS motion permission). */
  async enableOrientation() {
    try {
      if (typeof DeviceOrientationEvent !== "undefined" && typeof DeviceOrientationEvent.requestPermission === "function") {
        if ((await DeviceOrientationEvent.requestPermission()) !== "granted") return false;
      }
      window.addEventListener("deviceorientation", this._onOrient, true);
      return true;
    } catch {
      return false;
    }
  }

  _init() {
    if (this._ready) return;
    this._ready = true;
    const r = this.renderer = new THREE.WebGLRenderer({ canvas: this.canvas, alpha: true, antialias: true, powerPreference: "high-performance" });
    r.setPixelRatio(Math.min(2, window.devicePixelRatio || 1));
    r.shadowMap.enabled = true;
    r.shadowMap.type = THREE.PCFSoftShadowMap;
    r.outputColorSpace = THREE.SRGBColorSpace;
    r.toneMapping = THREE.ACESFilmicToneMapping;
    r.toneMappingExposure = 1.05;
    r.setClearColor(0x000000, 0);

    const scene = this.scene = new THREE.Scene();
    const pmrem = new THREE.PMREMGenerator(r);
    scene.environment = pmrem.fromScene(new THREE.RoomEnvironment(), 0.04).texture;

    this.camera = new THREE.PerspectiveCamera(this.cfg.cameraVfovDeg, 1, 0.05, 80);
    this.hemi = new THREE.HemisphereLight(0xffffff, 0x5a5048, 0.7);
    scene.add(this.hemi);
    const sun = this.sun = new THREE.DirectionalLight(0xffffff, 1.6);
    sun.position.set(3, 7, 2);
    sun.castShadow = true;
    sun.shadow.mapSize.set(1024, 1024);
    Object.assign(sun.shadow.camera, { left: -10, right: 10, top: 10, bottom: -10, near: 0.5, far: 30 });
    sun.shadow.bias = -0.0008;
    sun.shadow.radius = 4;
    scene.add(sun, sun.target);

    const catcher = new THREE.Mesh(new THREE.PlaneGeometry(60, 60), new THREE.ShadowMaterial({ opacity: 0.32 }));
    catcher.rotation.x = -Math.PI / 2;
    catcher.receiveShadow = true;
    scene.add(catcher);
    this.catcher = catcher;
    // dark mode: a flashlight that moves with the camera (off until setDark(true))
    const d = this.cfg.dark;
    this.torch = new THREE.SpotLight(0xfff4e0, 0, d.spot.distance, 0.5, d.spot.penumbra, 1.2);
    this.torchTarget = new THREE.Object3D();
    scene.add(this.torch, this.torchTarget);
    this.torch.target = this.torchTarget;
    this.dark = false;
    this.brightness = null;   // camera picture brightness 0..1, measured once a second
    this.orbs = [];
    this.attacks = false;

    this.root = new THREE.Group();
    scene.add(this.root);
    this.gun = new ViewGun(this.gunCanvas || document.createElement("canvas"));
    this.matteLayer = new MatteLayer(scene);
    if (this._gunWanted) this.gun.visible = true;
    this.raycaster = new THREE.Raycaster();
    this._q = new THREE.Quaternion();
    this._lightCanvas = Object.assign(document.createElement("canvas"), { width: 16, height: 16 });
    this._lastLight = 0;
    this.setDark(this.dark);
  }

  /** Dark mode on/off: dimmer world, a flashlight spot, lighter contact shadows. */
  setDark(on) {
    this.dark = !!on;
    if (!this._ready) return;
    const d = this.cfg.dark;
    this.torch.intensity = this.dark ? d.spot.intensity : 0;
    this.catcher.material.opacity = 0.32 * (this.dark ? d.shadowOpacity : 1);
    this._lastLight = 0; // re-apply the light levels now
  }

  /** The flashlight cone follows the screen point (x, y) (the aim marker, or the centre). */
  aimTorch(x, y, radiusFrac) {
    if (!this.dark || !this._ready) return;
    this.torch.position.copy(this.camera.position);
    const dir = this.rayDir ? this.rayDir(x, y) : null;
    const v = dir || new THREE.Vector3(0, 0, -1).applyQuaternion(this.camera.quaternion);
    this.torchTarget.position.copy(this.camera.position).addScaledVector(v, 3);
    // cone as wide as the flashlight circle on screen
    this.torch.angle = Math.atan(radiusFrac * 2 * Math.tan(THREE.MathUtils.degToRad(this.camera.fov) / 2));
  }

  stop() {
    window.removeEventListener("deviceorientation", this._onOrient, true);
  }

  // ---- orientation → camera rotation (same math as three.js DeviceOrientationControls)
  /** Orientation sample closest to time t (falls back to the latest). */
  _sampleAt(t) {
    const buf = this._orientBuf;
    for (let i = buf.length - 1; i >= 0; i--) if (buf[i].t <= t) return buf[i];
    return buf[0] || this._orient;
  }

  _deviceQuaternion(out, sample) {
    const e = sample || this._orient;
    const deg = Math.PI / 180;
    const euler = new THREE.Euler(e.beta * deg, e.alpha * deg, -e.gamma * deg, "YXZ");
    out.setFromEuler(euler);
    out.multiply(new THREE.Quaternion(-Math.sqrt(0.5), 0, 0, Math.sqrt(0.5)));
    const orient = ((screen.orientation && screen.orientation.angle) || window.orientation || 0) * deg;
    out.multiply(new THREE.Quaternion().setFromAxisAngle(new THREE.Vector3(0, 0, 1), -orient));
    return out;
  }

  /** Current camera pitch in degrees (negative = looking down). */
  pitchDeg() {
    const fwd = new THREE.Vector3(0, 0, -1).applyQuaternion(this.camera.quaternion);
    return Math.asin(Math.max(-1, Math.min(1, fwd.y))) * 180 / Math.PI;
  }

  /** Current camera rotation (for stabilising labels between face detections). */
  getQuaternion() {
    return this._ready && this.oriented ? this.camera.quaternion.clone() : null;
  }

  /**
   * Where a screen point seen with camera rotation `q` appears now (after the phone turned).
   * Returns {x, y}; unchanged if there is no gyroscope.
   */
  reproject(x, y, q) {
    if (!q || !this._ready || !this.oriented || !this._w) return { x, y };
    const cam = this._tmpCam || (this._tmpCam = this.camera.clone());
    cam.fov = this.camera.fov; cam.aspect = this.camera.aspect; cam.updateProjectionMatrix();
    cam.position.copy(this.camera.position);
    cam.quaternion.copy(q);
    cam.updateMatrixWorld(true);
    const p = new THREE.Vector3((x / this._w) * 2 - 1, -(y / this._h) * 2 + 1, 0.5).unproject(cam);
    const dir = p.sub(cam.position).normalize();
    const s = this._toScreen(this.camera.position.clone().addScaledVector(dir, 5));
    return { x: s.x, y: s.y };
  }

  /** Direction (degrees) of a screen point in the room: {yaw, pitch}. */
  dirAt(x, y) {
    if (!this._ready || !this._w) return null;
    this.camera.updateMatrixWorld(true);
    const p = new THREE.Vector3((x / this._w) * 2 - 1, -(y / this._h) * 2 + 1, 0.5).unproject(this.camera).sub(this.camera.position).normalize();
    return { yaw: (Math.atan2(p.x, -p.z) * 180) / Math.PI, pitch: (Math.asin(p.y) * 180) / Math.PI };
  }

  yawAt(x, y) {
    const d = this.dirAt(x, y);
    return d ? d.yaw : null;
  }

  /** Camera height above the floor (meters). */
  setFloorHeight(h, save = false) {
    this.floorHeight = Math.min(2.0, Math.max(0.4, h));
    if (this.camera) this.camera.position.y = this.floorHeight;
    if (save) { localStorage.setItem(FLOOR_KEY, String(this.floorHeight)); this.calibrated = true; }
    return this.floorHeight;
  }

  /** Shows a green circle + grid on the virtual floor (used while calibrating). */
  showGrid(on) {
    this._init();
    if (!this._grid) {
      const g = new THREE.Group();
      const green = 0x40ff90;
      const lines = [];
      for (let i = -4; i <= 4; i++) {
        lines.push(new THREE.Vector3(i * 0.25, 0, -1), new THREE.Vector3(i * 0.25, 0, 1));
        lines.push(new THREE.Vector3(-1, 0, i * 0.25), new THREE.Vector3(1, 0, i * 0.25));
      }
      g.add(new THREE.LineSegments(new THREE.BufferGeometry().setFromPoints(lines), new THREE.LineBasicMaterial({ color: green, transparent: true, opacity: 0.55 })));
      const disc = new THREE.Mesh(new THREE.CircleGeometry(0.5, 48), new THREE.MeshBasicMaterial({ color: green, transparent: true, opacity: 0.22, side: THREE.DoubleSide, depthWrite: false }));
      const ring = new THREE.Mesh(new THREE.RingGeometry(0.47, 0.52, 64), new THREE.MeshBasicMaterial({ color: green, transparent: true, opacity: 0.95, side: THREE.DoubleSide, depthWrite: false }));
      const dot = new THREE.Mesh(new THREE.CircleGeometry(0.05, 24), new THREE.MeshBasicMaterial({ color: 0xffffff, side: THREE.DoubleSide }));
      for (const m of [disc, ring, dot]) { m.rotation.x = -Math.PI / 2; g.add(m); }
      this._grid = g;
      this.scene.add(g);
    }
    this._grid.visible = on;
    this.gridOn = on;
  }

  /** Build the world around the current viewing direction. */
  generate(fallback) {
    this._init();
    this.fallback = fallback;
    this.camera.position.set(0, this.floorHeight, 0);
    if (this.oriented) this._deviceQuaternion(this.camera.quaternion);
    else this.camera.quaternion.setFromEuler(new THREE.Euler(-0.2, 0, 0, "YXZ"));
    for (const c of this.clusters) this.root.remove(c.group);
    for (const m of this.monsters) this.root.remove(m.group);
    this.clusters = [];
    this.monsters = [];
    this.matteLayer.clear();
    for (const p of this.props || []) this.root.remove(p.group);
    this.props = [];
    for (const o of this.orbs) this.scene.remove(o.group);
    this.orbs = [];

    const fwd = new THREE.Vector3(0, 0, -1).applyQuaternion(this.camera.quaternion);
    this.baseYaw = Math.atan2(fwd.x, -fwd.z);
    // Props are no longer scattered at start: they appear only on floor the depth scan confirmed (placeProp).
    const count = fallback ? 2 : 0;
    const kinds = [...CLUSTERS].sort(() => Math.random() - 0.5);
    while (kinds.length < count) kinds.push(pick(CLUSTERS));
    kinds.slice(0, count).forEach((make, i) => {
      // First cluster slightly off-center in front of the player, the rest spread around.
      const yaw = fallback ? this.baseYaw + (i === 0 ? -0.22 : 0.22)
        : i === 0 ? this.baseYaw + (Math.random() < 0.5 ? -1 : 1) * rand(0.12, 0.22)
        : this.baseYaw + (i / count) * TAU + rand(-0.3, 0.3);
      const dist = i === 0 ? rand(2.6, 3.4) : rand(2.4, 4.2);
      const group = new THREE.Group();
      make().forEach((obj, k) => {
        obj.position.add(new THREE.Vector3(k === 0 ? 0 : rand(-1, 1) * 0.9, 0, k === 0 ? 0 : rand(-0.6, 0.6)));
        group.add(obj);
      });
      group.position.set(Math.sin(yaw) * dist, 0, -Math.cos(yaw) * dist);
      group.rotation.y = Math.random() * TAU;
      this.root.add(group);
      this.clusters.push({ group, fade: 1, materials: collectMaterials(group) });
    });
    // Monsters are added by the game (monster bank), see spawnMonster().
    this.nextSpawnAt = Infinity;
    this.nextGrowlAt = performance.now() + 4000;
  }

  /** Debug: all props and monsters in a row in front of the camera (for visual review). */
  showcase() {
    this.generate(true);
    for (const c of this.clusters) this.root.remove(c.group);
    for (const m of this.monsters) this.root.remove(m.group);
    this.clusters = []; this.monsters = [];
    const makers = [makeFern, makeGlowFlowers, makeMushrooms, makeCrystals, makeRocks, makeCrate, makeBarrel, makePipes];
    makers.forEach((mk, i) => {
      const g = mk();
      g.position.set((i % 2 - 0.5) * 1.0, 0, -2.6 - Math.floor(i / 2) * 1.3);
      this.root.add(g);
      this.clusters.push({ group: g, fade: 1, materials: collectMaterials(g) });
    });
    Object.keys(MONSTERS).forEach((k, i) => {
      this._spawnMonster(0, k);
      const m = this.monsters[i];
      m.homeYaw = (i - 1) * 0.3; m.dist = 3.4; m.born = -1e9;
    });
    this.nextSpawnAt = Infinity;
  }

  /** Monsters from the player's own bank (loot monsters don't count). */
  aliveCount() {
    return this.monsters.filter(m => !m.dying && !m.loot).length;
  }

  /** The current camera as a View (for the scene model). */
  view(q = null) {
    return this._ready && this._w ? View.of(this.camera, this._w, this._h, q) : null;
  }

  /** Size of a monster kind: {height, botY, topY, radius, hover} (measured once per kind). */
  thingSpec(kind) {
    this._specs ||= {};
    if (!this._specs[kind]) {
      const m = MONSTERS[kind]();
      const bb = new THREE.Box3().setFromObject(m.group);
      this._specs[kind] = { kind, botY: bb.min.y, topY: bb.max.y, height: bb.max.y - bb.min.y, radius: m.radius, hover: !!m.hover };
    }
    return this._specs[kind];
  }

  /**
   * Adds one monster at a place the scene model validated. Returns false when no place is good enough:
   * then nothing appears (the game tries again later). Without a gyroscope it stands in front (no hiding).
   */
  spawnMonster(first = false, loot = null) {
    const kinds = [...new Set(["puffer", "jelly", "slime", "imp"].sort(() => Math.random() - 0.5))];
    if (this.fallback || !this.oriented || !this.sceneModel) {
      this._spawnMonster(this._currentYaw() + rand(-0.2, 0.2), kinds[0], null, loot);
      return true;
    }
    const view = this.view(), now = performance.now();
    if (!view) return false;
    let best = null;
    for (const kind of kinds) {
      const spot = this.sceneModel.requestSpot(this.thingSpec(kind), view, now, { avoid: this.monsters.map(m => m.spot).filter(Boolean) });
      if (spot && (!best || spot.score > best.spot.score)) best = { kind, spot };
    }
    if (!best) best = this._crateCover(kinds, view, now);
    if (!best) return false;
    this._spawnMonster(0, best.kind, best.spot, loot);
    return true;
  }

  /**
   * No real furniture to hide behind: put a virtual crate on floor a depth scan confirmed, and the monster behind
   * it. Both are virtual, so the hiding is exact. The monster's visible part must still have room behind it.
   */
  _crateCover(kinds, view, now) {
    if (!this.sceneModel.scans.length) return null;
    const make = pick([makeCrate, makeBarrel]);
    const spec = this.propSpec(make);
    const avoid = [...(this.props || []).map(p => p.spot), ...this.monsters.map(m => m.spot)].filter(Boolean);
    const cover = this.sceneModel.requestSpot(spec, view, now, { openOnly: true, allowOpen: true, avoid });
    if (!cover) return null;
    for (const kind of kinds) {
      const t = this.thingSpec(kind);
      if (t.height < spec.height * 1.3) continue; // must stick out over the crate
      const spot = { ...cover, id: cover.id + "m", pose: "crate", dist: cover.dist + spec.radius + t.radius + 0.15, at: now };
      const res = this.sceneModel.check(spot, t, view, now);
      if (!res.ok) continue;
      const g = spec.group;
      g.position.copy(this.sceneModel.position(cover, spec));
      g.lookAt(this.camera.position.x, 0, this.camera.position.z);
      shade(g);
      this.root.add(g);
      (this.props ||= []).push({ group: g, spot: cover, born: now, materials: collectMaterials(g) });
      return { kind, spot: { ...spot, score: res.score } };
    }
    return null;
  }

  _currentYaw() {
    if (!this._ready) return this.baseYaw || 0;
    const fwd = new THREE.Vector3(0, 0, -1).applyQuaternion(this.camera.quaternion);
    return Math.atan2(fwd.x, -fwd.z);
  }

  _spawnMonster(yaw, forcedKind, spot = null, loot = null) {
    // (yaw is used only without a spot: fallback mode with no gyroscope)
    // Floating monsters are more common: they look right even if the floor height is slightly off.
    const kind = forcedKind || pick(["puffer", "puffer", "jelly", "jelly", "slime", "slime", "imp"]);
    const m = MONSTERS[kind]();
    m.kind = kind;
    m.id = Math.random().toString(36).slice(2);
    m.yaw = yaw;
    m.homeYaw = yaw;
    m.phase = Math.random() * 10;
    m.hurtAt = -1e9;
    m.dying = 0;
    m.nextTeleport = performance.now() + rand(6000, 12000);
    m.nextGaze = 0;
    m.gazeOffset = 0;
    m.baseY = m.body.position.y;
    m.hoverY = m.body.position.y;
    m.puffColor = m.mats[0]?.color ? "#" + m.mats[0].color.getHexString() : "#ffffff";
    m.dist = rand(2.6, 4.2);
    m.rise = 0;
    m.spec = this.thingSpec(kind);
    m.spot = spot;
    m.nextShot = performance.now() + rand(...this.cfg.monsterFirstShotMs);
    if (loot) this.setLoot(m, loot.id, loot.points);
    m.shadowMesh = contactShadow(m.radius * 1.1);
    m.group.add(m.shadowMesh);
    shade(m.group);
    m.group.traverse(o => { if (o.isMesh) o.userData.monster = m; });
    for (const mat of m.mats) { mat.userData.baseE = mat.emissive.clone(); mat.userData.baseI = mat.emissiveIntensity; }
    m.group.scale.setScalar(0.01);
    m.born = performance.now();
    this.root.add(m.group);
    this.monsters.push(m);
  }

  /** First-person pistol at the bottom of the screen. */
  showGun(on) {
    this._gunWanted = on;
    if (this.gun) this.gun.visible = on;
  }

  resize(w, h, videoW, videoH) {
    if (!this._ready) return;
    this.renderer.setSize(w, h, false);
    // Visible vertical field of view of the camera image after object-fit: cover.
    const videoAspect = videoW && videoH ? videoW / videoH : 9 / 16;
    const screenAspect = w / h;
    let fov = this.cfg.cameraVfovDeg;
    if (screenAspect > videoAspect) {
      const t = Math.tan((fov * Math.PI) / 360) * (videoAspect / screenAspect);
      fov = (Math.atan(t) * 360) / Math.PI;
    }
    this.camera.fov = fov;
    this.camera.aspect = screenAspect;
    this.camera.updateProjectionMatrix();
    this.gun.resize(w, h);
    this._w = w; this._h = h;
  }

  /** Lighting follows the camera image (very light "light estimation"). */
  _estimateLight(video, now) {
    if (!video || !video.videoWidth || now - this._lastLight < 1000) return;
    this._lastLight = now;
    const g = this._lightCanvas.getContext("2d", { willReadFrequently: true });
    g.drawImage(video, 0, 0, 16, 16);
    const d = g.getImageData(0, 0, 16, 16).data;
    let r = 0, gg = 0, b = 0;
    for (let i = 0; i < d.length; i += 4) { r += d[i]; gg += d[i + 1]; b += d[i + 2]; }
    const n = d.length / 4;
    r /= n * 255; gg /= n * 255; b /= n * 255;
    const lum = 0.299 * r + 0.587 * gg + 0.114 * b;
    this.brightness = lum;
    const tint = new THREE.Color(r, gg, b).lerp(new THREE.Color(1, 1, 1), 0.65);
    const k = this.dark ? this.cfg.dark.worldLight : 1; // the virtual world lives in the same darkness
    this.hemi.color.copy(tint);
    this.hemi.intensity = (0.35 + lum * 1.0) * k;
    this.sun.intensity = (0.6 + lum * 1.8) * k;
    this.scene.environmentIntensity = k;
    this.renderer.toneMappingExposure = 0.8 + lum * 0.6;
    this.gun.setLight(tint, lum * (this.dark ? this.cfg.dark.gunLight : 1));
  }

  /** `avoid`: screen rects of people; props behind them fade out. */
  render(now, video, avoid = []) {
    if (!this._ready) return;
    const t = now / 1000;
    if (this.oriented && this._orient) {
      const prev = this.camera.quaternion.clone();
      this._deviceQuaternion(this._q, this._sampleAt(now - this.cfg.videoLatencyMs));
      this.camera.quaternion.slerp(this._q, 0.85);
      const dt = Math.max(1, now - (this._lastRender || now - 16));
      const deg = (prev.angleTo(this.camera.quaternion) * 180) / Math.PI;
      this.angularSpeed += ((deg / dt) * 1000 - this.angularSpeed) * 0.3;
    }
    this._lastRender = now;
    this.camera.position.y = this.floorHeight;
    this._estimateLight(video, now);

    // props
    for (const c of this.clusters) {
      c.group.traverse(o => o.userData.animate && o.userData.animate(t));
      const s = this._toScreen(c.group.position.clone().setY(0.4));
      const blocked = s.visible && avoid.some(r => s.x > r.x - 40 && s.x < r.x + r.w + 40 && s.y > r.y && s.y < r.y + r.h + 80);
      c.fade += ((blocked ? 0.2 : 1) - c.fade) * 0.15;
      for (const m of c.materials) {
        const base = m.userData.baseOpacity ?? 1;
        m.transparent = c.fade < 0.99 || base < 1 || !!m.map && m.map === textures().contact;
        m.opacity = c.fade * base;
      }
    }

    // real things in front of virtual ones
    const view = this.oriented && this.sceneModel ? this.view() : null;
    if (view) {
      this.sceneModel._camPos = this.camera.position;
      this.matteLayer.sync(this.sceneModel.mattes(view, now));
    }
    this._updateProps(view, now, t);
    // monsters: one whose hiding place is no longer trusted is not drawn, and leaves after a while
    for (const m of [...this.monsters]) {
      if (view && m.spot && !m.dying) {
        const alive = this.sceneModel.spotAlive(m.spot, view, now);
        m.group.visible = alive;
        if (alive) m.lostSince = 0;
        else if (!m.lostSince) m.lostSince = now;
        else if (now - m.lostSince > this.cfg.scene.spotLostMs) { this._remove(m); continue; }
      }
      this._monsterAI(m, now);
      this._animateMonster(m, now, t);
    }
    this._updateOrbs(now);
    if (now > this.nextGrowlAt && this.monsters.length) {
      this.nextGrowlAt = now + rand(6000, 12000);
      const m = pick(this.monsters);
      const s = this._toScreen(m.group.position);
      this.onEvent?.("growl", { pan: Math.max(-1, Math.min(1, (s.x - this._w / 2) / (this._w / 2))) });
    }
    if (this.gridOn && this._grid) {
      // Put the circle where the centre of the screen meets the virtual floor (or 2.5 m ahead).
      const fwd = new THREE.Vector3(0, 0, -1).applyQuaternion(this.camera.quaternion);
      let dist = 2.5;
      if (fwd.y < -0.05) dist = Math.min(6, Math.max(0.8, this.floorHeight / -fwd.y * Math.hypot(fwd.x, fwd.z)));
      const flat = new THREE.Vector3(fwd.x, 0, fwd.z);
      if (flat.lengthSq() < 1e-4) flat.set(0, 0, -1);
      flat.normalize().multiplyScalar(dist);
      this._grid.position.set(flat.x, 0.01, flat.z);
    }
    this._updatePuffs(now);
    this.renderer.render(this.scene, this.camera);
    if (this.gun.visible) this.gun.update(now, this.oriented ? this.camera.quaternion : null);
    this.gun.render();
  }

  _animateMonster(m, now, t) {
    const appear = Math.min(1, (now - m.born) / 450);
    // Monsters stand still on their spot and occasionally teleport (no sliding over the floor).
    if (!m.dying && now > m.nextTeleport && !m.charging) {
      m.teleportAt = now;
      m.nextTeleport = now + rand(7000, 14000);
      const view = this.view();
      const spot = m.spot && view && this.sceneModel
        ? this.sceneModel.requestSpot(m.spec, view, now, { avoid: this.monsters.map(x => x.spot).filter(Boolean) }) : null;
      if (spot) {
        this._puff(m.group.position.clone().setY(m.height * 0.5), m.puffColor);
        m.spot = spot;
        this.onEvent?.("teleport", {});
      }
    }
    // behind cover: mostly hidden, comes up to shoot
    const riseTarget = m.charging || now - (m.lastShot || -1e9) < 700 || m.dying ? 1 : 0;
    m.rise += (riseTarget - m.rise) * 0.12;
    if (m.spot) {
      this.sceneModel._camPos = this.camera.position;
      m.group.position.copy(this.sceneModel.position(m.spot, m.spec, m.spot.pose === "side" ? m.rise : 0));
      if (m.spot.pose === "over") m.group.position.y += m.rise * this.cfg.spot.overLift;
      m.dist = m.spot.dist;
      m.yaw = Math.atan2(m.group.position.x, -m.group.position.z);
    } else m.group.position.set(Math.sin(m.yaw) * m.dist, 0, -Math.cos(m.yaw) * m.dist);
    const x = m.group.position.x, z = m.group.position.z;
    // Turn towards a gaze target: mostly the player, sometimes look around.
    if (now > m.nextGaze) {
      m.nextGaze = now + rand(1500, 4000);
      m.gazeOffset = Math.random() < 0.55 ? 0 : rand(-1.2, 1.2);
    }
    const targetYaw = Math.atan2(-x, -z) + m.gazeOffset;
    m.group.rotation.y += (targetYaw - m.group.rotation.y) * 0.06;
    if (m.hover) m.body.position.y = m.hoverY + Math.sin(t * 2 + m.phase) * 0.08;
    else if (m.hop) {
      const h = Math.abs(Math.sin(t * 2.4 + m.phase));
      m.body.position.y = m.baseY + h * m.hop;
      m.body.scale.set(1 + (1 - h) * 0.08, 1 - (1 - h) * 0.1, 1 + (1 - h) * 0.08);
    }
    if (m.limbs) for (const l of m.limbs) {
      l.arm.rotation.x = Math.sin(t * 2.5 + m.phase + l.s) * 0.5;
      l.leg.rotation.x = 0;
    }
    if (m.tentacles) m.tentacles.forEach((tt, i) => { tt.rotation.x = Math.sin(t * 2 + i) * 0.25; tt.rotation.z = Math.cos(t * 1.7 + i) * 0.2; });
    // eyes: follow the player when looking at him, otherwise straight ahead
    for (const e of m.eyes) {
      if (m.gazeOffset === 0) e.lookAt(this.camera.position);
      else e.rotation.set(0, 0, 0);
    }
    const hurt = now - m.hurtAt < 200;
    const charge = m.charging ? Math.min(1, (now - m.charging) / this.cfg.monsterChargeMs) : 0;
    for (const mat of m.mats) {
      if (hurt) { mat.emissive.set("#ff2020"); mat.emissiveIntensity = 1.2; }
      else if (charge) { mat.emissive.set(ORB_COLOR); mat.emissiveIntensity = 0.3 + charge * (0.8 + Math.sin(now / 40) * 0.3); }
      else { mat.emissive.copy(mat.userData.baseE); mat.emissiveIntensity = mat.userData.baseI; }
    }
    if (m.lootMesh) { m.lootMesh.rotation.y = t * 1.5; m.lootMesh.position.y = m.height + 0.12 + Math.sin(t * 3) * 0.03; }
    let s = appear;
    const sinceTp = now - (m.teleportAt || -1e9);
    if (sinceTp < 400) s *= Math.min(1, sinceTp / 400);
    if (m.dying) {
      const k = (now - m.dying) / 450;
      s = Math.max(0.001, 1 - k);
      m.group.rotation.y += k * 6;
      if (k >= 1) { this.root.remove(m.group); this.monsters = this.monsters.filter(x => x !== m); return; }
    }
    m.group.scale.setScalar(Math.max(0.001, s * (1 + charge * 0.12)));
  }

  /** Small particle puff (teleport / death). */
  _puff(pos, color = "#ffffff") {
    const n = 26;
    const geo = new THREE.BufferGeometry();
    const p = new Float32Array(n * 3), v = [];
    for (let i = 0; i < n; i++) {
      p.set([pos.x, pos.y, pos.z], i * 3);
      v.push(new THREE.Vector3(rand(-1, 1), rand(-0.2, 1.2), rand(-1, 1)).normalize().multiplyScalar(rand(0.6, 1.6)));
    }
    geo.setAttribute("position", new THREE.BufferAttribute(p, 3));
    const pts = new THREE.Points(geo, new THREE.PointsMaterial({ color, size: 0.09, transparent: true, opacity: 0.9, depthWrite: false }));
    pts.userData = { v, born: performance.now() };
    this.scene.add(pts);
    (this._puffs ||= []).push(pts);
  }

  _updatePuffs(now) {
    if (!this._puffs) return;
    for (const pts of [...this._puffs]) {
      const age = (now - pts.userData.born) / 700;
      if (age >= 1) { this.scene.remove(pts); this._puffs = this._puffs.filter(x => x !== pts); continue; }
      const a = pts.geometry.attributes.position;
      pts.userData.v.forEach((v, i) => { a.setXYZ(i, a.getX(i) + v.x * 0.016, a.getY(i) + v.y * 0.016, a.getZ(i) + v.z * 0.016); });
      a.needsUpdate = true;
      pts.material.opacity = 0.9 * (1 - age);
    }
  }

  _toScreen(v) {
    const p = v.clone().project(this.camera);
    return { x: (p.x + 1) / 2 * this._w, y: (1 - p.y) / 2 * this._h, visible: p.z < 1 && p.z > -1 };
  }

  // ------------------------------------------------------------------ cover

  /** World direction of a screen point, as seen with camera rotation q. */
  rayDir(x, y, q) { return this._rayDir(x, y, q); }

  _rayDir(x, y, q) {
    const cam = this._tmpCam || (this._tmpCam = this.camera.clone());
    cam.fov = this.camera.fov; cam.aspect = this.camera.aspect; cam.updateProjectionMatrix();
    cam.position.copy(this.camera.position);
    cam.quaternion.copy(q || this.camera.quaternion);
    cam.updateMatrixWorld(true);
    return new THREE.Vector3((x / this._w) * 2 - 1, -(y / this._h) * 2 + 1, 0.5).unproject(cam).sub(cam.position).normalize();
  }

  // ------------------------------------------------------------------ monsters shooting back

  _monsterAI(m, now) {
    if (m.dying || now - m.born < 1500 || !m.group.visible) { m.charging = 0; return; }
    if (!this.attacks) { m.charging = 0; m.nextShot = Math.max(m.nextShot, now + 2000); return; }
    const fwd = new THREE.Vector3(0, 0, -1).applyQuaternion(this.camera.quaternion);
    const to = m.group.position.clone().setY(m.height * 0.5).sub(this.camera.position).normalize();
    const inView = fwd.angleTo(to) < (this.cfg.monsterSightDeg * Math.PI) / 180;
    if (!m.charging) {
      // only monsters you are looking at shoot: they "see" you; first shot soon after you see them
      if (!inView) { m.nextShot = Math.max(m.nextShot, now + rand(1200, 2600)); return; }
      if (now > m.nextShot && this.orbs.length < this.cfg.maxOrbs) {
        m.charging = now;
        this.onEvent?.("monsterCharge", { pan: this._pan(m.group.position) });
      }
    } else if (now - m.charging > this.cfg.monsterChargeMs) {
      this._launchOrb(m, now);
      m.charging = 0;
      m.lastShot = now;
      m.nextShot = now + rand(...this.cfg.monsterShotMs);
    }
  }

  // ------------------------------------------------------------------ props on real floor

  propSpec(make) {
    const g = make();
    const bb = new THREE.Box3().setFromObject(g);
    const r = Math.max(bb.max.x - bb.min.x, bb.max.z - bb.min.z) / 2;
    return { botY: Math.max(0, bb.min.y), topY: bb.max.y, height: bb.max.y - Math.max(0, bb.min.y), radius: Math.max(0.15, r), hover: false, group: g };
  }

  /** Places one small prop on floor that a depth scan confirmed. Returns true if placed. */
  placeProp(now) {
    const view = this.view();
    if (!view || !this.sceneModel || this.fallback) return false;
    this.props ||= [];
    const make = pick([makeFern, makeGlowFlowers, makeMushrooms, makeCrystals, makeRocks, makeMushrooms, makeGlowFlowers]);
    const spec = this.propSpec(make);
    const avoid = [...this.props.map(p => p.spot), ...this.monsters.map(m => m.spot)].filter(Boolean);
    const spot = this.sceneModel.requestSpot(spec, view, now, { openOnly: true, allowOpen: true, avoid });
    if (!spot) return false;
    const g = spec.group;
    g.position.copy(this.sceneModel.position(spot, spec));
    g.rotation.y = Math.random() * TAU;
    shade(g);
    this.root.add(g);
    this.props.push({ group: g, spot, born: now, materials: collectMaterials(g) });
    return true;
  }

  _updateProps(view, now, t) {
    for (const p of [...(this.props || [])]) {
      p.group.traverse(o => o.userData.animate && o.userData.animate(t));
      const alive = view ? this.sceneModel.spotAlive(p.spot, view, now) : true;
      const s = Math.min(1, (now - p.born) / 500) * (alive ? 1 : 0);
      p.group.scale.setScalar(Math.max(0.001, s));
      if (!alive) { this.root.remove(p.group); this.props = this.props.filter(x => x !== p); }
    }
  }

  /** A monster leaves quietly (its hiding place is gone); the bank will place a new one. */
  _remove(m) {
    this._puff(m.group.position.clone().setY(m.height * 0.5), m.puffColor);
    this.root.remove(m.group);
    this.monsters = this.monsters.filter(x => x !== m);
  }

  /**
   * Re-check monsters against the newest detections: a monster whose cover no longer hides it properly
   * (failed twice in a row while on screen) moves to another place, or leaves.
   */
  revalidate(now) {
    const view = this.view();
    if (!view || !this.sceneModel) return;
    this.sceneModel._camPos = this.camera.position;
    for (const m of this.monsters) {
      if (!m.spot || m.dying || m.charging) continue;
      const res = this.sceneModel.check(m.spot, m.spec, view, now);
      if (res.ok || res.reason === "not on screen" || res.reason === "behind the camera") { m.failCount = 0; continue; }
      m.failCount = (m.failCount || 0) + 1;
      if (m.failCount < 2) continue;
      m.failCount = 0;
      const spot = this.sceneModel.requestSpot(m.spec, view, now, { avoid: this.monsters.map(x => x.spot).filter(Boolean) });
      if (spot) { this._puff(m.group.position.clone().setY(m.height * 0.5), m.puffColor); m.spot = spot; }
      else this._remove(m);
    }
  }

  /** Give the player a moment (after coming back to life). */
  delayShots(ms) {
    const now = performance.now();
    for (const m of this.monsters) { m.charging = 0; m.nextShot = Math.max(m.nextShot, now + ms + rand(0, 3000)); }
  }

  _pan(pos) {
    const s = this._toScreen(pos);
    return Math.max(-1, Math.min(1, (s.x - this._w / 2) / (this._w / 2)));
  }

  _launchOrb(m, now) {
    const start = m.group.position.clone();
    start.y += (m.hover ? m.hoverY : m.height * 0.6);
    const miss = Math.random() < this.cfg.orbMissChance;
    const end = this.camera.position.clone();
    if (miss) {
      const right = new THREE.Vector3(1, 0, 0).applyQuaternion(this.camera.quaternion);
      end.addScaledVector(right, (Math.random() < 0.5 ? -1 : 1) * rand(0.5, 0.8)).add(new THREE.Vector3(0, rand(-0.2, 0.3), 0));
    } else end.y -= 0.08;
    // energy ball: hot core, swirling flare, soft glow (all additive sprites, no flat discs)
    const g = new THREE.Group();
    const mk = (tex, color, size, opacity = 1) => {
      const sp = new THREE.Sprite(new THREE.SpriteMaterial({ map: tex, color, blending: THREE.AdditiveBlending, depthWrite: false, transparent: true, opacity }));
      sp.scale.setScalar(size);
      g.add(sp);
      return sp;
    };
    const glow = mk(orbTexture(), ORB_COLOR, 0.5, 0.75);
    const flare = mk(flareTexture(), ORB_COLOR, 0.34, 0.9);
    mk(coreTexture(), "#ffffff", 0.16);
    g.position.copy(start);
    this.scene.add(g);
    const trail = [];
    for (let i = 0; i < 7; i++) {
      const sp = new THREE.Sprite(new THREE.SpriteMaterial({ map: orbTexture(), color: ORB_COLOR, blending: THREE.AdditiveBlending, depthWrite: false, transparent: true, opacity: 0 }));
      sp.scale.setScalar(0.26 * (1 - i / 8));
      this.scene.add(sp);
      trail.push(sp);
    }
    const dur = (start.distanceTo(end) / this.cfg.orbSpeed) * 1000;
    const o = { id: Math.random().toString(36).slice(2), group: g, glow, flare, start, end, born: now, dur, miss, trail, hist: [], monster: m };
    this.orbs.push(o);
    this._puff(start, ORB_COLOR);
    this.onEvent?.("monsterShot", { pan: this._pan(start) });
  }

  _removeOrb(o) {
    this.scene.remove(o.group);
    for (const sp of o.trail) this.scene.remove(sp);
    this.orbs = this.orbs.filter(x => x !== o);
  }

  _updateOrbs(now) {
    for (const o of [...this.orbs]) {
      const p = Math.min(1, (now - o.born) / o.dur);
      const pos = o.start.clone().lerp(o.end, p);
      pos.y += Math.sin(p * Math.PI) * 0.22;
      o.group.position.copy(pos);
      o.glow.scale.setScalar(0.5 + Math.sin(now / 45) * 0.07);
      o.flare.material.rotation = now / 120;
      o.hist.unshift(pos.clone());
      if (o.hist.length > 14) o.hist.pop();
      o.trail.forEach((sp, i) => {
        const h = o.hist[Math.min(o.hist.length - 1, i * 2 + 1)];
        sp.position.copy(h);
        sp.material.opacity = 0.6 * (1 - i / o.trail.length);
      });
      if (p >= 1) {
        this._removeOrb(o);
        if (!o.miss && this.attacks) this.onEvent?.("playerHit", { pan: this._pan(o.start), monster: o.monster });
        else this.onEvent?.("orbMiss", { pan: this._pan(o.start) });
      }
    }
  }

  /** A monster shot under a screen point (they can be shot down), or null. */
  orbAt(x, y) {
    let best = null, bd = Infinity;
    for (const o of this.orbs) {
      const s = this._toScreen(o.group.position);
      if (!s.visible) continue;
      const d = o.group.position.distanceTo(this.camera.position);
      const r = Math.max(44, (0.3 / d) * (this._h / (2 * Math.tan((this.camera.fov * Math.PI) / 360))));
      const dd = Math.hypot(s.x - x, s.y - y);
      if (dd < r && dd < bd) { bd = dd; best = { orb: o, x: s.x, y: s.y }; }
    }
    return best;
  }

  destroyOrb(o) {
    if (!this.orbs.includes(o)) return;
    this._puff(o.group.position.clone(), ORB_COLOR);
    this._removeOrb(o);
  }

  // ------------------------------------------------------------------ loot

  /** The monster carries stolen points: a gold bag spins over its head. */
  setLoot(m, id, points) {
    m.loot = { id, points };
    m.hp = Math.max(m.hp, 2);
    if (m.lootMesh) return;
    const bag = new THREE.Group();
    const gold = new THREE.MeshStandardMaterial({ color: 0xffc23a, metalness: 0.9, roughness: 0.25, emissive: 0x553300, emissiveIntensity: 0.4 });
    const sack = new THREE.Mesh(new THREE.SphereGeometry(0.1, 20, 16), gold);
    sack.scale.set(1, 0.9, 1);
    const neck = new THREE.Mesh(new THREE.CylinderGeometry(0.03, 0.05, 0.06, 12), gold);
    neck.position.y = 0.1;
    const knot = new THREE.Mesh(new THREE.TorusGeometry(0.04, 0.012, 8, 16), new THREE.MeshStandardMaterial({ color: 0x8a1c1c, roughness: 0.6 }));
    knot.position.y = 0.13; knot.rotation.x = Math.PI / 2;
    bag.add(sack, neck, knot);
    m.lootMesh = bag;
    m.group.add(bag);
  }

  hasLoot(id) {
    return this.monsters.some(m => m.loot && m.loot.id === id && !m.dying);
  }

  lootMonsters() {
    return this.monsters.filter(m => m.loot && !m.dying);
  }

  screenOf(m) {
    return this._toScreen(m.group.position.clone().setY(m.group.position.y + m.height + 0.3));
  }

  /** Monster under a screen point (raycast), or null. */
  monsterAt(x, y) {
    if (!this._ready || !this.monsters.length) return null;
    this.raycaster.setFromCamera(new THREE.Vector2((x / this._w) * 2 - 1, -(y / this._h) * 2 + 1), this.camera);
    const blockers = this.clusters.map(c => c.group);
    const hits = this.raycaster.intersectObjects([...this.monsters.filter(m => !m.dying && m.group.visible).map(m => m.group), ...blockers], true);
    // the first thing on the line must be the monster (not the sofa / crate it hides behind)
    const m = hits.length ? hits[0].object.userData.monster : null;
    if (!m) return null;
    const s = this._toScreen(m.group.position.clone().setY(m.height * 0.55));
    m.screen = { cx: s.x, cy: s.y };
    return m;
  }

  /** Damage a monster: {killed, pan, x, y} (screen position for effects). */
  damage(m, now, amount = 1) {
    m.hp -= amount;
    m.hurtAt = now;
    const s = this._toScreen(m.group.position.clone().setY(m.height * 0.55));
    const pan = Math.max(-1, Math.min(1, (s.x - this._w / 2) / (this._w / 2)));
    if (m.hp <= 1e-6 && !m.dying) {
      m.dying = now;
      this._puff(m.group.position.clone().setY(m.height * 0.5), m.puffColor);
      this.lastKillYaw = m.yaw;
      return { killed: true, pan, x: s.x, y: s.y, loot: m.loot || null };
    }
    return { killed: false, pan, x: s.x, y: s.y };
  }
}

const ORB_COLOR = "#ff3d6e";
function angDiff(a, b) { return Math.atan2(Math.sin(b - a), Math.cos(b - a)); }

let _orbTex = null;
function orbTexture() {
  if (_orbTex) return _orbTex;
  const c = document.createElement("canvas");
  c.width = c.height = 128;
  const g = c.getContext("2d");
  const grad = g.createRadialGradient(64, 64, 0, 64, 64, 64);
  grad.addColorStop(0, "rgba(255,255,255,1)");
  grad.addColorStop(0.2, "rgba(255,255,255,0.85)");
  grad.addColorStop(0.5, "rgba(255,255,255,0.3)");
  grad.addColorStop(1, "rgba(255,255,255,0)");
  g.fillStyle = grad;
  g.fillRect(0, 0, 128, 128);
  _orbTex = new THREE.CanvasTexture(c);
  _orbTex.colorSpace = THREE.SRGBColorSpace;
  return _orbTex;
}

let _coreTex = null, _flareTex = null;
function coreTexture() {
  if (_coreTex) return _coreTex;
  const c = document.createElement("canvas");
  c.width = c.height = 128;
  const g = c.getContext("2d");
  const grad = g.createRadialGradient(64, 64, 0, 64, 64, 64);
  grad.addColorStop(0, "rgba(255,255,255,1)");
  grad.addColorStop(0.35, "rgba(255,230,240,0.95)");
  grad.addColorStop(0.6, "rgba(255,120,170,0.5)");
  grad.addColorStop(1, "rgba(255,60,120,0)");
  g.fillStyle = grad;
  g.fillRect(0, 0, 128, 128);
  _coreTex = new THREE.CanvasTexture(c);
  _coreTex.colorSpace = THREE.SRGBColorSpace;
  return _coreTex;
}
function flareTexture() {
  if (_flareTex) return _flareTex;
  const c = document.createElement("canvas");
  c.width = c.height = 128;
  const g = c.getContext("2d");
  g.translate(64, 64);
  // curved energy arms
  for (let i = 0; i < 5; i++) {
    g.rotate((Math.PI * 2) / 5);
    const grad = g.createLinearGradient(0, 0, 60, 0);
    grad.addColorStop(0, "rgba(255,255,255,0.9)");
    grad.addColorStop(1, "rgba(255,255,255,0)");
    g.strokeStyle = grad;
    g.lineWidth = 6;
    g.beginPath(); g.moveTo(0, 0); g.quadraticCurveTo(30, 18, 60, 6); g.stroke();
  }
  _flareTex = new THREE.CanvasTexture(c);
  _flareTex.colorSpace = THREE.SRGBColorSpace;
  return _flareTex;
}

function collectMaterials(group) {
  const set = new Set();
  group.traverse(o => {
    if (!o.isMesh) return;
    const mats = Array.isArray(o.material) ? o.material : [o.material];
    for (const m of mats) {
      if (m.userData.baseOpacity === undefined) m.userData.baseOpacity = m.opacity;
      set.add(m);
    }
  });
  return [...set];
}
