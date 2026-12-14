// First-person laser rifle drawn over the camera image: a compact bullpup with a light shell, a glowing energy
// cell and barrel rings (an original design from simple shapes and generated surface maps — no outside models,
// no hands: v19, the owner found the modelled hands bad). Its own camera keeps it at the bottom right.
// It moves with the phone: it lags behind turns, stays partly level when the phone rolls, rises and dips with
// the phone's tilt, kicks on a shot, bobs while walking; a charge bar and pulsing rings show the power.
import * as THREE from "../vendor/three.bundle.js";
import { metalNormal, stippleNormal, fabricNormal, rubberNormal, wearMap, reticleTexture, glowTexture } from "./render/surface-maps.js";


function roundedShape(points, r) {
  // polygon with softly rounded corners
  const s = new THREE.Shape();
  const n = points.length;
  for (let i = 0; i < n; i++) {
    const p = points[i], a = points[(i + n - 1) % n], b = points[(i + 1) % n];
    const da = Math.hypot(a[0] - p[0], a[1] - p[1]), db = Math.hypot(b[0] - p[0], b[1] - p[1]);
    const ra = Math.min(r, da / 2), rb = Math.min(r, db / 2);
    const p1 = [p[0] + (a[0] - p[0]) / da * ra, p[1] + (a[1] - p[1]) / da * ra];
    const p2 = [p[0] + (b[0] - p[0]) / db * rb, p[1] + (b[1] - p[1]) / db * rb];
    if (i === 0) s.moveTo(p1[0], p1[1]); else s.lineTo(p1[0], p1[1]);
    s.quadraticCurveTo(p[0], p[1], p2[0], p2[1]);
  }
  s.closePath();
  return s;
}

/** Side profile (x forward, y up) extruded sideways (z), centred on z = 0, with bevelled edges. */
function profile(points, width, mat, { r = 0.004, bevel = 0.002 } = {}) {
  const g = new THREE.ExtrudeGeometry(roundedShape(points, r), {
    depth: width - 2 * bevel, bevelEnabled: true, bevelThickness: bevel, bevelSize: bevel, bevelSegments: 2, curveSegments: 5
  });
  g.translate(0, 0, -(width - 2 * bevel) / 2);
  // planar UVs from the side, in meters × 8, so surface maps keep the same scale on every part
  const p = g.attributes.position, uv = g.attributes.uv;
  for (let i = 0; i < p.count; i++) uv.setXY(i, p.getX(i) * 8 + p.getZ(i) * 8, p.getY(i) * 8);
  return new THREE.Mesh(g, mat);
}

function box(w, h, d, mat, x, y, z) {
  const m = new THREE.Mesh(new THREE.BoxGeometry(w, h, d), mat);
  m.position.set(x, y, z);
  return m;
}

/** A cylinder along x (forward). */
function rod(r1, r2, x0, x1, mat, y = 0, z = 0, seg = 20) {
  const m = new THREE.Mesh(new THREE.CylinderGeometry(r2, r1, x1 - x0, seg), mat);
  m.rotation.z = -Math.PI / 2;
  m.position.set((x0 + x1) / 2, y, z);
  return m;
}

const V = (x, y, z) => new THREE.Vector3(x, y, z);

export class ViewGun {
  /** Draws on its own canvas, above everything in the world (also above real furniture hiding monsters). */
  constructor(canvas) {
    this.visible = false;
    this.canvas = canvas;
    const r = this.renderer = new THREE.WebGLRenderer({ canvas, alpha: true, antialias: true });
    r.setPixelRatio(Math.min(2, window.devicePixelRatio || 1));
    r.outputColorSpace = THREE.SRGBColorSpace;
    r.toneMapping = THREE.ACESFilmicToneMapping;
    r.toneMappingExposure = 0.95;
    r.setClearColor(0x000000, 0);
    this.scene = new THREE.Scene();
    this.scene.environment = new THREE.PMREMGenerator(r).fromScene(new THREE.RoomEnvironment(), 0.04).texture;
    this.scene.environmentIntensity = 0.45;
    this.camera = new THREE.PerspectiveCamera(55, 1, 0.01, 5);
    this.hemi = new THREE.HemisphereLight(0xdfe8ff, 0x2a2622, 0.5);
    const key = new THREE.DirectionalLight(0xffe8d0, 2.0);   // warm, from the upper right
    key.position.set(0.9, 1.3, 0.5);
    const rim = new THREE.DirectionalLight(0x9fc0ff, 0.9);   // cold, from ahead: a thin bright edge along the top
    rim.position.set(-0.5, 0.8, -1.4);
    this.scene.add(this.hemi, key, rim);

    this.shotAt = -1e9;
    this.shotPower = 1;
    this.charge = 0;
    this.chargeTarget = 0;
    this.lock = null;
    this.stepPhase = 0;
    this.stepEnergy = 0;
    this.swayX = 0; this.swayY = 0;
    this._lastQ = null;
    this._build();
  }

  _materials() {
    const metalN = metalNormal(), stipN = stippleNormal(), fabN = fabricNormal(), rubN = rubberNormal(), wear = wearMap();
    const n = (map, s) => ({ normalMap: map, normalScale: new THREE.Vector2(s, s) });
    return {
      gunmetal: new THREE.MeshStandardMaterial({ color: 0x24272b, metalness: 0.75, roughness: 0.55, roughnessMap: wear, ...n(metalN, 0.45) }),
      steel: new THREE.MeshStandardMaterial({ color: 0x6b727a, metalness: 1, roughness: 0.32, roughnessMap: wear, ...n(metalN, 0.25) }),
      darkSteel: new THREE.MeshStandardMaterial({ color: 0x131416, metalness: 0.85, roughness: 0.5, roughnessMap: wear, ...n(metalN, 0.3) }),
      cerakote: new THREE.MeshStandardMaterial({ color: 0x2c323a, metalness: 0.35, roughness: 0.68, roughnessMap: wear, ...n(metalN, 0.5) }),
      polymer: new THREE.MeshStandardMaterial({ color: 0x18191b, metalness: 0.05, roughness: 0.78, ...n(stipN, 0.7) }),
      hole: new THREE.MeshStandardMaterial({ color: 0x050506, metalness: 0.2, roughness: 0.9 }),
      glove: new THREE.MeshStandardMaterial({ color: 0x2a2826, metalness: 0, roughness: 0.92, ...n(fabN, 0.7) }),
      palm: new THREE.MeshStandardMaterial({ color: 0x3a3631, metalness: 0, roughness: 0.8, ...n(stipN, 0.5) }),
      armour: new THREE.MeshStandardMaterial({ color: 0x1a1a1a, metalness: 0.1, roughness: 0.55, ...n(rubN, 0.8) }),
      sleeve: new THREE.MeshStandardMaterial({ color: 0x3d4434, metalness: 0, roughness: 0.95, ...n(fabN, 1) }),
      glass: new THREE.MeshStandardMaterial({ color: 0x6fa8a0, metalness: 0.9, roughness: 0.05, transparent: true, opacity: 0.18 }),
      led: new THREE.MeshStandardMaterial({ color: 0x111111, emissive: 0x29d8ff, emissiveIntensity: 2.2 }),
      ledOff: new THREE.MeshStandardMaterial({ color: 0x0b0e10, emissive: 0x0a2a33, emissiveIntensity: 0.6, roughness: 0.4 })
    };
  }

  _build() {
    const M = this.M = this._materials();
    const shell = this.shellMat = new THREE.MeshPhysicalMaterial({ color: 0xd9dde2, metalness: 0.1, roughness: 0.32, clearcoat: 0.6, clearcoatRoughness: 0.25,
      roughnessMap: M.gunmetal.roughnessMap });
    const shellDark = new THREE.MeshPhysicalMaterial({ color: 0x2a2e34, metalness: 0.3, roughness: 0.45, clearcoat: 0.4, clearcoatRoughness: 0.3 });
    const accent = new THREE.MeshStandardMaterial({ color: 0xff6a1a, metalness: 0.2, roughness: 0.45 });
    this.energyMat = new THREE.MeshStandardMaterial({ color: 0x0a1a20, emissive: 0x29d8ff, emissiveIntensity: 2.4, roughness: 0.3 });
    const clear = new THREE.MeshPhysicalMaterial({ color: 0xbfe9ff, metalness: 0, roughness: 0.05, transparent: true, opacity: 0.28, clearcoat: 1 });
    const gun = this.gun = new THREE.Group(); // x forward, y up, z = right side

    // --- body: a compact bullpup laser rifle. Dark core with a light shell over the top and sides
    gun.add(profile([[-0.17, -0.02], [0.24, -0.02], [0.26, 0.0], [0.26, 0.034], [-0.17, 0.034]], 0.056, shellDark, { r: 0.012, bevel: 0.004 }));
    const top = profile([[-0.18, 0.026], [0.2, 0.026], [0.27, 0.036], [0.27, 0.05], [0.18, 0.074], [-0.13, 0.08], [-0.18, 0.064]], 0.062, shell, { r: 0.02, bevel: 0.008 });
    gun.add(top);
    // rear stock block (behind the grip) and the cheek rest
    gun.add(profile([[-0.36, -0.06], [-0.17, -0.06], [-0.17, 0.05], [-0.3, 0.05], [-0.36, 0.02]], 0.05, shellDark, { r: 0.015, bevel: 0.005 }));
    gun.add(profile([[-0.34, 0.045], [-0.18, 0.045], [-0.18, 0.064], [-0.32, 0.06]], 0.054, shell, { r: 0.01, bevel: 0.004 }));
    // panel lines and an orange stripe on the light shell (both sides)
    for (const side of [-1, 1]) {
      gun.add(box(0.26, 0.0012, 0.001, shellDark, 0.03, 0.058, side * 0.0389));
      gun.add(box(0.0012, 0.022, 0.001, shellDark, 0.16, 0.047, side * 0.0389));
      gun.add(box(0.12, 0.005, 0.002, accent, 0.05, 0.034, side * 0.0392));
    }

    // --- energy cell on both sides: a glowing core inside clear glass, with a charge bar in front of it
    this.chargeBars = [];
    for (const side of [-1, 1]) {
      const core = new THREE.Mesh(new THREE.CapsuleGeometry(0.0075, 0.1, 6, 16), this.energyMat);
      core.rotation.z = Math.PI / 2;
      core.position.set(-0.07, 0.01, side * 0.03);
      const glass = new THREE.Mesh(new THREE.CapsuleGeometry(0.012, 0.1, 6, 16), clear);
      glass.rotation.z = Math.PI / 2;
      glass.position.copy(core.position);
      gun.add(core, glass);
      for (const dx of [-0.065, 0.065]) {
        const cap = new THREE.Mesh(new THREE.CylinderGeometry(0.014, 0.014, 0.008, 20), M.steel);
        cap.rotation.z = Math.PI / 2;
        cap.position.set(-0.07 + dx, 0.01, side * 0.03);
        gun.add(cap);
      }
      gun.add(box(0.13, 0.008, 0.002, M.ledOff, 0.13, 0.012, side * 0.0295));
      const bar = box(0.13, 0.008, 0.002, M.led, 0.13, 0.012, side * 0.0305);
      bar.geometry.translate(0.065, 0, 0);
      bar.position.x = 0.065;
      this.chargeBars.push(bar);
      gun.add(bar);
    }

    // --- grip and trigger (under the middle), magazine-less: the cell is the ammunition
    gun.add(profile([[0.02, -0.018], [0.06, -0.018], [0.045, -0.13], [0.002, -0.126]], 0.032, M.polymer, { r: 0.012, bevel: 0.004 }));
    gun.add(profile([[0.06, -0.02], [0.13, -0.02], [0.13, -0.05], [0.07, -0.05], [0.07, -0.042], [0.122, -0.042], [0.122, -0.028], [0.06, -0.028]], 0.012, shellDark, { r: 0.003, bevel: 0.001 }));
    const trigger = profile([[0, 0], [0.007, 0], [0.004, -0.018], [-0.002, -0.017]], 0.006, M.steel, { r: 0.002, bevel: 0.0008 });
    trigger.position.set(0.08, -0.02, 0);
    gun.add(trigger);

    // --- barrel: a shroud with cooling fins and three glowing rings, then the emitter
    const pts = [];
    for (let i = 0; i <= 24; i++) {
      const x = i / 24;
      pts.push(new THREE.Vector2(0.021 + (i % 3 === 1 ? 0.0035 : 0), x * 0.2));
    }
    const shroud = new THREE.Mesh(new THREE.LatheGeometry(pts, 28), M.gunmetal);
    shroud.rotation.z = -Math.PI / 2;
    shroud.position.set(0.26, 0.02, 0);
    gun.add(shroud);
    this.rings = [];
    for (let i = 0; i < 3; i++) {
      const ring = new THREE.Mesh(new THREE.TorusGeometry(0.0235, 0.0028, 10, 32), this.energyMat);
      ring.rotation.y = Math.PI / 2;
      ring.position.set(0.3 + i * 0.05, 0.02, 0);
      this.rings.push(ring);
      gun.add(ring);
    }
    gun.add(rod(0.026, 0.02, 0.46, 0.5, shellDark, 0.02, 0, 28));
    const emitter = new THREE.Mesh(new THREE.TorusGeometry(0.016, 0.004, 12, 32), this.energyMat);
    emitter.rotation.y = Math.PI / 2;
    emitter.position.set(0.502, 0.02, 0);
    gun.add(emitter);
    gun.add(rod(0.012, 0.012, 0.49, 0.5, M.hole, 0.02, 0, 20));
    this.muzzle = new THREE.Object3D();
    this.muzzle.position.set(0.51, 0.02, 0);
    gun.add(this.muzzle);

    // --- holographic sight: a slim frame with the reticle
    gun.add(box(0.06, 0.008, 0.022, shellDark, 0.08, 0.084, 0));
    const frame = new THREE.Mesh(new THREE.TorusGeometry(0.022, 0.003, 10, 40), shellDark);
    frame.rotation.y = Math.PI / 2;
    frame.position.set(0.1, 0.113, 0);
    frame.scale.set(1, 0.8, 1);
    gun.add(frame);
    gun.add(box(0.008, 0.024, 0.006, shellDark, 0.1, 0.095, 0));
    this.reticleMat = new THREE.SpriteMaterial({ map: reticleTexture(), color: 0xff3040, blending: THREE.AdditiveBlending, depthWrite: false, transparent: true });
    this.reticle = new THREE.Sprite(this.reticleMat);
    this.reticle.position.set(0.1, 0.113, 0);
    this.reticle.scale.set(0.022, 0.022, 1);
    gun.add(this.reticle);
    // status light at the back
    this.statusLed = box(0.006, 0.006, 0.002, M.led, -0.12, 0.06, 0.0395);
    gun.add(this.statusLed);

    // --- muzzle flash (white-hot core tinted by the shot colour) and its light
    this.flashMat = new THREE.SpriteMaterial({ map: glowTexture(), color: 0x9fe8ff, blending: THREE.AdditiveBlending, depthWrite: false, transparent: true, opacity: 0 });
    this.flash = new THREE.Sprite(this.flashMat);
    this.flash.position.copy(this.muzzle.position).add(V(0.02, 0, 0));
    gun.add(this.flash);
    this.flashLight = new THREE.PointLight(0x9fe8ff, 0, 0.9);
    this.flashLight.position.copy(this.muzzle.position);
    gun.add(this.flashLight);

    // forward (+x) → into the screen (−z)
    gun.rotation.y = Math.PI / 2;
    this.base = new THREE.Euler(0.02, 0.3, 0.12); // muzzle toward the centre, showing the left side
    this.holder = new THREE.Group();
    this.holder.add(gun);
    this.scene.add(this.holder);
    this.rest = new THREE.Vector3(0.065, -0.155, -0.52); // far enough that the gun leaves room to play
  }

  resize(w, h) {
    this.renderer.setSize(w, h, false);
    this.camera.aspect = w / h;
    // keep the gun the same size on wide screens
    this.camera.fov = w / h > 0.75 ? 40 : 55;
    this.camera.updateProjectionMatrix();
  }

  setLight(hemiColor, intensity) {
    this.hemi.color.copy(hemiColor).lerp(new THREE.Color(0xdfe8ff), 0.5);
    this.hemi.intensity = 0.4 + intensity * 0.6;
  }

  /** A shot: kick, flash and light, stronger with power (0..1). */
  fire(now, power = 1) { this.shotAt = now; this.shotPower = power; }
  /** 0..1 (charge-and-swipe power), or a boolean. */
  setCharge(v) { this.chargeTarget = typeof v === "number" ? v : v ? 1 : 0; }
  /** Turn a little toward the aim marker: x, y in −1..1 of the half screen. */
  setAim(x, y) { this.aimX = x; this.aimY = y; }
  setLock(lock) { this.lock = lock; }
  step() { this.stepEnergy = Math.min(1, this.stepEnergy + 0.5); }

  /** cameraQ: the world camera rotation, used for sway (the gun lags a bit behind turns). */
  update(now, cameraQ) {
    const dt = Math.min(0.1, (now - (this._t || now)) / 1000);
    this._t = now;
    const t = now / 1000;

    if (cameraQ) {
      if (this._lastQ) {
        const d = this._lastQ.clone().invert().multiply(cameraQ);
        const e = new THREE.Euler().setFromQuaternion(d, "YXZ");
        this.swayX += (-e.y * 0.35 - this.swayX) * 0.2;
        this.swayY += (-e.x * 0.35 - this.swayY) * 0.2;
      }
      this._lastQ = (this._lastQ || new THREE.Quaternion()).copy(cameraQ);
      // how the phone is held: tilt up/down and roll (smoothed, so the gun has some weight)
      const pose = new THREE.Euler().setFromQuaternion(cameraQ, "YXZ");
      const k = 1 - Math.pow(0.002, dt);
      this.pitch = (this.pitch ?? pose.x) + (pose.x - (this.pitch ?? pose.x)) * k;
      this.roll = (this.roll ?? pose.z) + (pose.z - (this.roll ?? pose.z)) * k;
    }
    this.swayX *= 0.9; this.swayY *= 0.9;

    this.stepEnergy *= Math.pow(0.25, dt);
    this.stepPhase += dt * 9 * (0.3 + this.stepEnergy);
    const walk = this.stepEnergy;
    const breathe = Math.sin(t * 1.6) * 0.0015;

    // recoil: fast kick back and up, slower return; stronger shots kick more
    const since = (now - this.shotAt) / 1000;
    const kick = since < 0 ? 0 : since < 0.04 ? since / 0.04 : Math.max(0, 1 - (since - 0.04) / 0.3);
    const k = kick * kick * (0.5 + 0.5 * this.shotPower);
    this.charge += (this.chargeTarget - this.charge) * 0.2;

    const hd = this.holder;
    // phone tilted up: the gun rises a little and points up; tilted down: it sinks. Rolled: it stays partly level.
    const tilt = Math.max(-0.6, Math.min(0.6, (this.pitch || 0)));
    const roll = Math.max(-0.8, Math.min(0.8, this.roll || 0));
    hd.position.set(
      this.rest.x + Math.sin(this.stepPhase) * 0.006 * walk + this.swayX * 0.08 + roll * 0.02,
      this.rest.y + breathe - Math.abs(Math.cos(this.stepPhase)) * 0.005 * walk + this.swayY * 0.08 - this.charge * 0.004 + tilt * 0.035,
      this.rest.z + k * 0.05
    );
    this._ax = (this._ax || 0) + ((this.aimX || 0) - (this._ax || 0)) * 0.2;
    this._ay = (this._ay || 0) + ((this.aimY || 0) - (this._ay || 0)) * 0.2;
    hd.rotation.set(this.base.x + k * 0.12 + this.swayY * 0.5 - this._ay * 0.1 + tilt * 0.12,
      this.base.y + this.swayX * 0.6 - this._ax * 0.14,
      this.base.z + Math.sin(this.stepPhase * 0.5) * 0.015 * walk + this.charge * 0.02 - roll * 0.35);

    const flash = since >= 0 && since < 0.09 ? 1 - since / 0.09 : 0;
    this.flashMat.opacity = flash;
    this.flashMat.rotation = this.shotAt * 0.37;
    this.flash.scale.setScalar(0.05 + flash * (0.08 + 0.08 * this.shotPower));
    this.flashLight.intensity = flash * (2 + 4 * this.shotPower);

    const lockColor = this.lock === "good" ? 0x57ff7a : this.lock === "bad" ? 0xff3b4f : 0x29d8ff;
    this.M.led.emissive.setHex(lockColor);
    this.reticleMat.color.setHex(this.lock === "good" ? 0x57ff7a : 0xff3040);
    for (const b of this.chargeBars) b.scale.x = Math.max(0.001, this.charge);
    this.energyMat.emissiveIntensity = 1.6 + this.charge * 2.5 + flash * 4;
    this.rings.forEach((r, i) => { r.scale.setScalar(1 + 0.12 * Math.max(0, Math.sin(t * 8 - i * 1.2)) * this.charge); });
    this.M.led.emissiveIntensity = 2 + this.charge * 2 + (this.charge > 0.97 ? Math.sin(t * 30) * 0.8 : 0);
  }

  /** Where the muzzle is on screen (pixels), for the laser start. */
  muzzleScreen(w, h) {
    this.scene.updateMatrixWorld(true);
    const v = new THREE.Vector3();
    this.muzzle.getWorldPosition(v);
    v.project(this.camera);
    return { x: (v.x + 1) / 2 * w, y: (1 - v.y) / 2 * h };
  }

  render() {
    if (!this.visible) {
      if (this._drawn) { this.renderer.clear(); this._drawn = false; }
      return;
    }
    this.renderer.render(this.scene, this.camera);
    this._drawn = true;
  }
}
