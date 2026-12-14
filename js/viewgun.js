// First-person rifle drawn over the camera image, held by two gloved hands (an original design built from
// simple shapes and generated surface maps — no outside models). It has its own camera, so it always stays at
// the bottom right of the screen. Kick, muzzle flash, sway, walking bob, a charge bar on its side, and a
// holographic sight whose reticle shows the lock colour.
import * as THREE from "../vendor/three.bundle.js";
import { metalNormal, stippleNormal, fabricNormal, rubberNormal, wearMap, reticleTexture, glowTexture } from "./render/surface-maps.js";

const UP = new THREE.Vector3(0, 1, 0);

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

/** A rounded limb piece between two points. */
function limb(a, b, r, mat) {
  const d = new THREE.Vector3().subVectors(b, a);
  const m = new THREE.Mesh(new THREE.CapsuleGeometry(r, Math.max(0.001, d.length()), 4, 12), mat);
  m.position.copy(a).addScaledVector(d, 0.5);
  m.quaternion.setFromUnitVectors(UP, d.normalize());
  return m;
}

/** A tapered piece (wrist, forearm, sleeve) between two points. */
function taper(a, b, ra, rb, mat, seg = 18) {
  const d = new THREE.Vector3().subVectors(b, a);
  const m = new THREE.Mesh(new THREE.CylinderGeometry(rb, ra, d.length(), seg, 1), mat);
  m.position.copy(a).addScaledVector(d, 0.5);
  m.quaternion.setFromUnitVectors(UP, d.normalize());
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
    const gun = this.gun = new THREE.Group(); // built with x forward, y up, z = right side

    // --- receiver
    const upper = profile([[-0.13, 0], [0.175, 0], [0.175, 0.052], [0.16, 0.064], [-0.11, 0.064], [-0.13, 0.05]], 0.052, M.gunmetal, { r: 0.006, bevel: 0.003 });
    const lower = profile([[-0.12, -0.034], [0.03, -0.034], [0.045, -0.046], [0.11, -0.046], [0.12, 0], [-0.13, 0]], 0.047, M.cerakote, { r: 0.005 });
    gun.add(upper, lower);
    for (const side of [-1, 1]) {
      const panel = profile([[-0.1, 0.008], [0.14, 0.008], [0.15, 0.046], [-0.09, 0.046]], 0.004, M.cerakote, { r: 0.004, bevel: 0.001 });
      panel.position.z = side * 0.026;
      gun.add(panel);
      for (const [x0, x1, y] of [[-0.12, 0.17, 0.003], [-0.12, 0.11, -0.022]]) gun.add(box(x1 - x0, 0.0016, 0.002, M.hole, (x0 + x1) / 2, y, side * 0.0262));
    }
    // ejection port (right side), forward assist, pins and screws
    gun.add(box(0.07, 0.018, 0.004, M.hole, 0.02, 0.04, 0.0285));
    gun.add(box(0.064, 0.012, 0.004, M.steel, 0.02, 0.04, 0.0275));
    gun.add(rod(0.007, 0.007, -0.03, 0.0, M.darkSteel, 0.05, 0.03, 14));
    for (const [x, y] of [[-0.09, -0.018], [0.06, -0.02], [0.12, 0.03], [-0.06, 0.03]]) {
      for (const side of [-1, 1]) {
        const pin = new THREE.Mesh(new THREE.CylinderGeometry(0.0042, 0.0042, 0.004, 14), M.steel);
        pin.rotation.x = Math.PI / 2;
        pin.position.set(x, y, side * 0.0255);
        gun.add(pin);
      }
    }
    // charging handle (moves on a shot)
    this.bolt = box(0.03, 0.008, 0.064, M.darkSteel, -0.11, 0.058, 0);
    gun.add(this.bolt);

    // --- charge bar on the right side: lights up while you hold
    this.chargeLeds = [];
    const plate = box(0.1, 0.016, 0.003, M.darkSteel, 0.075, 0.016, 0.0295);
    gun.add(plate);
    gun.add(box(0.1, 0.016, 0.003, M.darkSteel, 0.075, 0.016, -0.0295));
    for (let i = 0; i < 8; i++) {
      for (const side of [-1, 1]) {      // both sides: whichever one the camera sees
        const l = box(0.009, 0.008, 0.002, M.ledOff, 0.033 + i * 0.012, 0.016, side * 0.0315);
        this.chargeLeds.push(l);
        gun.add(l);
      }
    }
    this.statusLed = box(0.006, 0.006, 0.002, M.led, 0.142, 0.016, 0.0315);
    gun.add(this.statusLed);

    // --- magazine (curved, ribbed) and magwell
    const mag = profile([[0.035, -0.04], [0.1, -0.04], [0.112, -0.11], [0.13, -0.2], [0.068, -0.212], [0.052, -0.115]], 0.03, M.polymer, { r: 0.006 });
    gun.add(mag);
    for (let i = 0; i < 4; i++) {
      const rib = profile([[0, 0], [0.058, 0], [0.058, 0.004], [0, 0.004]], 0.032, M.polymer, { r: 0.0015, bevel: 0.001 });
      rib.position.set(0.05 + i * 0.006, -0.08 - i * 0.03, 0);
      rib.rotation.z = -0.16;
      gun.add(rib);
    }

    // --- pistol grip and trigger
    gun.add(profile([[-0.082, -0.03], [-0.04, -0.03], [-0.058, -0.16], [-0.1, -0.155], [-0.098, -0.1]], 0.034, M.polymer, { r: 0.008 }));
    const guard = profile([[-0.04, -0.034], [0.04, -0.034], [0.04, -0.06], [-0.035, -0.06], [-0.035, -0.054], [0.032, -0.054], [0.032, -0.04], [-0.04, -0.04]], 0.012, M.cerakote, { r: 0.002, bevel: 0.001 });
    gun.add(guard);
    const trigger = profile([[0, 0], [0.007, 0], [0.004, -0.02], [-0.002, -0.019]], 0.006, M.steel, { r: 0.002, bevel: 0.0008 });
    trigger.position.set(-0.006, -0.034, 0);
    gun.add(trigger);

    // --- handguard: octagonal tube with long vent slots on the sides and the bottom
    const hg = rod(0.036, 0.036, 0.17, 0.5, M.cerakote, 0.03, 0, 8);
    hg.rotation.x = Math.PI / 8;
    gun.add(hg);
    gun.add(rod(0.038, 0.038, 0.17, 0.19, M.gunmetal, 0.03, 0, 8)); // barrel nut collar
    for (let i = 0; i < 6; i++) {
      for (const side of [-1, 1]) {
        const slot = new THREE.Mesh(new THREE.CapsuleGeometry(0.004, 0.028, 3, 8), M.hole);
        slot.rotation.z = Math.PI / 2;
        slot.position.set(0.215 + i * 0.045, 0.03, side * 0.0335);
        gun.add(slot);
      }
      const bottom = new THREE.Mesh(new THREE.CapsuleGeometry(0.0035, 0.022, 3, 8), M.hole);
      bottom.rotation.z = Math.PI / 2;
      bottom.position.set(0.22 + i * 0.045, -0.0035, 0);
      gun.add(bottom);
    }

    // --- top rail with teeth (one instanced mesh)
    gun.add(box(0.33, 0.008, 0.024, M.gunmetal, 0.055, 0.068, 0));   // receiver part only: the hand holds the handguard top
    const teeth = new THREE.InstancedMesh(new THREE.BoxGeometry(0.0055, 0.006, 0.026), M.gunmetal, 32);
    const mtx = new THREE.Matrix4();
    for (let i = 0; i < 32; i++) teeth.setMatrixAt(i, mtx.makeTranslation(-0.105 + i * 0.0102, 0.075, 0));
    gun.add(box(0.012, 0.012, 0.02, M.gunmetal, 0.48, 0.07, 0));      // small front sight post
    gun.add(teeth);

    // --- barrel, gas block, muzzle brake with ports
    gun.add(rod(0.0115, 0.0105, 0.5, 0.64, M.darkSteel, 0.03));
    gun.add(box(0.03, 0.03, 0.028, M.gunmetal, 0.525, 0.035, 0));
    gun.add(rod(0.0175, 0.0175, 0.64, 0.71, M.darkSteel, 0.03, 0, 24));
    for (let i = 0; i < 3; i++) for (const side of [-1, 1]) gun.add(box(0.008, 0.02, 0.006, M.hole, 0.655 + i * 0.016, 0.03, side * 0.0155));
    gun.add(rod(0.0185, 0.0185, 0.706, 0.712, M.steel, 0.03, 0, 24));
    this.muzzle = new THREE.Object3D();
    this.muzzle.position.set(0.72, 0.03, 0);
    gun.add(this.muzzle);

    // --- buffer tube toward the shoulder (mostly behind the camera)
    gun.add(rod(0.016, 0.016, -0.32, -0.13, M.darkSteel, 0.035));

    // --- holographic sight on the rail
    const sight = new THREE.Group();
    sight.add(box(0.09, 0.016, 0.036, M.gunmetal, 0.04, 0.086, 0));      // base
    for (const side of [-1, 1]) sight.add(profile([[0, 0], [0.085, 0], [0.078, 0.05], [0.01, 0.05]], 0.005, M.gunmetal, { r: 0.006, bevel: 0.001 }).translateX(-0.003).translateY(0.094).translateZ(side * 0.019));
    sight.add(box(0.085, 0.005, 0.043, M.gunmetal, 0.04, 0.146, 0));      // roof
    sight.add(box(0.012, 0.01, 0.03, M.darkSteel, 0.012, 0.102, 0));      // battery cap
    const glass = new THREE.Mesh(new THREE.PlaneGeometry(0.034, 0.044), M.glass);
    glass.rotation.y = -Math.PI / 2;
    glass.position.set(0.07, 0.122, 0);
    sight.add(glass);
    this.reticleMat = new THREE.SpriteMaterial({ map: reticleTexture(), color: 0xff3040, blending: THREE.AdditiveBlending, depthWrite: false, transparent: true });
    this.reticle = new THREE.Sprite(this.reticleMat);
    this.reticle.position.set(0.069, 0.122, 0);
    this.reticle.scale.set(0.022, 0.022, 1);
    sight.add(this.reticle);
    gun.add(sight);

    gun.add(this.supportHand = this._supportHand(M));
    gun.add(this.gripHand = this._gripHand(M));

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
    this.base = new THREE.Euler(0.0, 0.2, 0.1); // muzzle toward the centre
    this.holder = new THREE.Group();
    this.holder.add(gun);
    this.scene.add(this.holder);
    this.rest = new THREE.Vector3(0.1, -0.155, -0.58); // far enough that the rifle leaves room to play
  }

  /** One finger as three bending pieces: from the knuckle, curling `curl` radians per joint around `axis`. */
  _finger(group, start, dir, axis, lengths, r, curl, M, armour = true) {
    let p = start.clone();
    const d = dir.clone().normalize();
    lengths.forEach((len, i) => {
      const q = p.clone().addScaledVector(d, len);
      group.add(limb(p, q, r * (1 - i * 0.08), M.glove));
      if (i === 0 && armour) {
        const plate = limb(p.clone().addScaledVector(d, len * 0.25), p.clone().addScaledVector(d, len * 0.75), r * 0.75, M.armour);
        plate.position.addScaledVector(new THREE.Vector3().crossVectors(axis, d).normalize(), r * 0.45);
        group.add(plate);
      }
      p = q;
      d.applyAxisAngle(axis, curl);
    });
  }

  /** Left hand on the handguard, overhand: palm and back of the hand on the left side (toward the camera),
   * fingers curled over the top, thumb underneath; forearm toward the lower left. */
  _supportHand(M) {
    const h = new THREE.Group();
    const cy = 0.03, R = 0.036;            // handguard axis height and radius
    const at = (x, ang, rad) => V(x, cy + Math.sin(ang) * rad, Math.cos(ang) * rad); // a point around the handguard
    const X = 0.27;                         // middle of the hand along the gun
    const pa = Math.PI - 0.15;              // the left side, a little low
    const back = new THREE.Mesh(new THREE.SphereGeometry(0.042, 24, 16), M.glove);
    back.scale.set(1.25, 1.0, 0.45);        // flat side against the handguard
    back.position.copy(at(X, pa, R + 0.016));
    back.rotation.x = -(pa - Math.PI);
    h.add(back);
    // knuckle armour along the top edge of the back of the hand
    const knuckles = limb(at(X - 0.036, pa - 0.55, R + 0.022), at(X + 0.036, pa - 0.55, R + 0.022), 0.009, M.armour);
    h.add(knuckles);
    // four fingers from the top-left, curled over the top of the handguard toward the right
    const axis = V(1, 0, 0);
    [-0.034, -0.011, 0.012, 0.033].forEach((off, i) => {
      const a0 = pa - 0.5;
      const lens = i === 3 ? [0.024, 0.017, 0.014] : [0.029, 0.021, 0.016];
      // against the circle's direction: a positive turn about x keeps the finger on the handguard
      this._finger(h, at(X + off, a0, R + 0.011), V(0, -Math.cos(a0), Math.sin(a0)), axis, lens, 0.0112, 0.78, M);
    });
    // thumb underneath, pointing forward
    this._finger(h, at(X - 0.02, -2.0, R + 0.011), V(1, -0.05, 0.1), V(0, 0, 1), [0.034, 0.027], 0.0118, 0.08, M, false);
    // narrow wrist, cuff and sleeve going back and down to the lower left (out of the screen)
    const wrist = at(X - 0.04, pa + 0.25, R + 0.03);
    const elbow = V(-0.2, -0.32, -0.42);
    const cuffA = wrist.clone().lerp(elbow, 0.14), cuffB = wrist.clone().lerp(elbow, 0.18);
    h.add(taper(wrist, cuffB, 0.022, 0.033, M.glove));
    h.add(taper(cuffA, cuffB, 0.037, 0.038, M.armour));
    h.add(taper(cuffB, elbow, 0.043, 0.07, M.sleeve));
    return h;
  }

  /** Right hand on the pistol grip, index finger along the trigger guard, sleeve toward the lower right. */
  _gripHand(M) {
    const h = new THREE.Group();
    const back = new THREE.Mesh(new THREE.SphereGeometry(0.042, 24, 16), M.glove);  // back of the hand, right of the grip
    back.scale.set(0.95, 1.1, 0.42);
    back.position.set(-0.075, -0.075, 0.03);
    back.rotation.z = -0.2;
    h.add(back);
    for (let i = 0; i < 3; i++) {
      this._finger(h, V(-0.05, -0.07 - i * 0.022, 0.028), V(0.1, 0, -1), V(0, 1, 0), [0.024, 0.018, 0.014], 0.009, 0.55, M);
    }
    this._finger(h, V(-0.05, -0.045, 0.028), V(1, 0.02, -0.15), V(0, 1, 0), [0.03, 0.022, 0.016], 0.0085, -0.1, M); // index on the guard
    this._finger(h, V(-0.07, -0.02, -0.025), V(1, 0.1, 0.1), V(0, 0, 1), [0.028, 0.022], 0.0095, -0.1, M, false); // thumb
    h.add(taper(V(-0.11, -0.07, 0.04), V(-0.22, -0.16, 0.1), 0.027, 0.034, M.glove));
    h.add(taper(V(-0.2, -0.15, 0.09), V(-0.45, -0.3, 0.2), 0.044, 0.062, M.sleeve));
    return h;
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
    hd.position.set(
      this.rest.x + Math.sin(this.stepPhase) * 0.006 * walk + this.swayX * 0.08,
      this.rest.y + breathe - Math.abs(Math.cos(this.stepPhase)) * 0.005 * walk + this.swayY * 0.08 - this.charge * 0.004,
      this.rest.z + k * 0.05
    );
    this._ax = (this._ax || 0) + ((this.aimX || 0) - (this._ax || 0)) * 0.2;
    this._ay = (this._ay || 0) + ((this.aimY || 0) - (this._ay || 0)) * 0.2;
    hd.rotation.set(this.base.x + k * 0.12 + this.swayY * 0.5 - this._ay * 0.1,
      this.base.y + this.swayX * 0.6 - this._ax * 0.14,
      this.base.z + Math.sin(this.stepPhase * 0.5) * 0.015 * walk + this.charge * 0.02);
    this.bolt.position.x = -0.11 - k * 0.03;

    const flash = since >= 0 && since < 0.09 ? 1 - since / 0.09 : 0;
    this.flashMat.opacity = flash;
    this.flashMat.rotation = this.shotAt * 0.37;
    this.flash.scale.setScalar(0.05 + flash * (0.08 + 0.08 * this.shotPower));
    this.flashLight.intensity = flash * (2 + 4 * this.shotPower);

    const lockColor = this.lock === "good" ? 0x57ff7a : this.lock === "bad" ? 0xff3b4f : 0x29d8ff;
    this.M.led.emissive.setHex(lockColor);
    this.reticleMat.color.setHex(this.lock === "good" ? 0x57ff7a : 0xff3040);
    const lit = Math.round(this.charge * this.chargeLeds.length / 2) * 2;
    this.chargeLeds.forEach((l, i) => { l.material = i < lit ? this.M.led : this.M.ledOff; });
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
