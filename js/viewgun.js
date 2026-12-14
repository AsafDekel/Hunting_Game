// First-person "Doom style" pistol drawn over the camera image.
// An original plasma pistol built from simple shapes (no outside models), with its own camera,
// so it always stays at the bottom of the screen. Kick, muzzle flash, sway and walking bob.
import * as THREE from "../vendor/three.bundle.js";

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

function extrude(points, depth, r, bevel, mat) {
  const g = new THREE.ExtrudeGeometry(roundedShape(points, r), {
    depth, bevelEnabled: true, bevelThickness: bevel, bevelSize: bevel, bevelSegments: 3, curveSegments: 6
  });
  g.translate(0, 0, -depth / 2);
  return new THREE.Mesh(g, mat);
}

function glowTexture() {
  const c = document.createElement("canvas");
  c.width = c.height = 128;
  const g = c.getContext("2d");
  const grad = g.createRadialGradient(64, 64, 0, 64, 64, 64);
  grad.addColorStop(0, "rgba(255,255,255,1)");
  grad.addColorStop(0.25, "rgba(255,230,150,0.9)");
  grad.addColorStop(0.6, "rgba(255,140,40,0.35)");
  grad.addColorStop(1, "rgba(255,100,0,0)");
  g.fillStyle = grad;
  g.fillRect(0, 0, 128, 128);
  // a few spikes
  g.globalCompositeOperation = "lighter";
  g.strokeStyle = "rgba(255,220,140,0.6)";
  g.lineWidth = 5;
  for (let i = 0; i < 6; i++) {
    const a = (i / 6) * Math.PI * 2 + 0.3;
    g.beginPath(); g.moveTo(64, 64); g.lineTo(64 + Math.cos(a) * 60, 64 + Math.sin(a) * 60); g.stroke();
  }
  const t = new THREE.CanvasTexture(c);
  t.colorSpace = THREE.SRGBColorSpace;
  return t;
}

export class ViewGun {
  /** Draws on its own canvas, above everything in the world (also above real furniture hiding monsters). */
  constructor(canvas) {
    this.visible = false;
    this.canvas = canvas;
    const r = this.renderer = new THREE.WebGLRenderer({ canvas, alpha: true, antialias: true });
    r.setPixelRatio(Math.min(2, window.devicePixelRatio || 1));
    r.outputColorSpace = THREE.SRGBColorSpace;
    r.toneMapping = THREE.ACESFilmicToneMapping;
    r.toneMappingExposure = 1.05;
    r.setClearColor(0x000000, 0);
    this.scene = new THREE.Scene();
    this.scene.environment = new THREE.PMREMGenerator(r).fromScene(new THREE.RoomEnvironment(), 0.04).texture;
    this.camera = new THREE.PerspectiveCamera(55, 1, 0.01, 5);
    this.hemi = new THREE.HemisphereLight(0xffffff, 0x404048, 0.9);
    const key = new THREE.DirectionalLight(0xffffff, 1.6);
    key.position.set(0.6, 1, 0.8);
    this.scene.add(this.hemi, key);

    this.shotAt = -1e9;
    this.charge = 0;
    this.chargeTarget = 0;
    this.lock = null;
    this.bob = 0;
    this.stepPhase = 0;
    this.stepEnergy = 0;
    this.swayX = 0; this.swayY = 0;
    this._lastQ = null;
    this._build();
  }

  _build() {
    const slideMat = new THREE.MeshStandardMaterial({ color: 0x2b2f36, metalness: 0.85, roughness: 0.32 });
    const frameMat = new THREE.MeshStandardMaterial({ color: 0x3a4150, metalness: 0.2, roughness: 0.65 });
    const accentMat = new THREE.MeshStandardMaterial({ color: 0xff7a1a, metalness: 0.3, roughness: 0.45 });
    const steel = new THREE.MeshStandardMaterial({ color: 0x9aa3ad, metalness: 1, roughness: 0.25 });
    this.glowMat = new THREE.MeshStandardMaterial({ color: 0x0b2a33, emissive: 0x29d8ff, emissiveIntensity: 1.2, roughness: 0.3 });
    this.sightMat = new THREE.MeshStandardMaterial({ color: 0x113311, emissive: 0x57ff7a, emissiveIntensity: 2 });

    const gun = this.gun = new THREE.Group();
    // Profile in the x (forward) / y (up) plane, extruded sideways.
    const slide = extrude([[0, 0], [0.205, 0], [0.21, 0.026], [0.19, 0.034], [0.02, 0.034], [0, 0.028]], 0.024, 0.006, 0.003, slideMat);
    // cooling cuts on the slide
    for (let i = 0; i < 5; i++) {
      const cut = new THREE.Mesh(new THREE.BoxGeometry(0.004, 0.02, 0.031), frameMat);
      cut.position.set(0.025 + i * 0.009, 0.019, 0);
      slide.add(cut);
    }
    const frame = extrude([[0.0, 0.002], [0.175, 0.002], [0.175, -0.014], [0.08, -0.017], [0.062, -0.112], [0.012, -0.112], [0.018, -0.03], [0, -0.016]], 0.022, 0.008, 0.003, frameMat);
    // grip texture stripes + orange accents
    for (let i = 0; i < 6; i++) {
      const st = new THREE.Mesh(new THREE.BoxGeometry(0.035, 0.003, 0.03), slideMat);
      st.position.set(0.035 + i * 0.0025, -0.04 - i * 0.012, 0);
      st.rotation.z = -0.3;
      frame.add(st);
    }
    const stripe = new THREE.Mesh(new THREE.BoxGeometry(0.14, 0.004, 0.0315), accentMat);
    stripe.position.set(0.1, -0.006, 0);
    frame.add(stripe);

    const guard = new THREE.Mesh(new THREE.TorusGeometry(0.019, 0.0035, 8, 20, Math.PI), frameMat);
    guard.rotation.z = Math.PI;
    guard.position.set(0.1, -0.017, 0);
    const trigger = new THREE.Mesh(new THREE.BoxGeometry(0.004, 0.018, 0.006), steel);
    trigger.position.set(0.096, -0.025, 0);
    trigger.rotation.z = 0.25;

    const barrel = new THREE.Mesh(new THREE.CylinderGeometry(0.0085, 0.0085, 0.03, 20), steel);
    barrel.rotation.z = Math.PI / 2;
    barrel.position.set(0.22, 0.017, 0);
    const muzzle = new THREE.Mesh(new THREE.TorusGeometry(0.0095, 0.0025, 10, 24), this.glowMat);
    muzzle.rotation.y = Math.PI / 2;
    muzzle.position.set(0.235, 0.017, 0);

    // energy cell along the top + side windows
    const cell = new THREE.Mesh(new THREE.CapsuleGeometry(0.0035, 0.11, 4, 12), this.glowMat);
    cell.rotation.z = Math.PI / 2;
    cell.position.set(0.11, 0.0375, 0);
    const cellRail = new THREE.Mesh(new THREE.BoxGeometry(0.125, 0.004, 0.012), slideMat);
    cellRail.position.set(0.11, 0.035, 0);
    for (const side of [-1, 1]) {
      const win = new THREE.Mesh(new THREE.BoxGeometry(0.05, 0.007, 0.002), this.glowMat);
      win.position.set(0.14, 0.012, side * 0.0155);
      gun.add(win);
    }

    // sights (front one glows: easy to aim with)
    const rear = new THREE.Group();
    for (const side of [-1, 1]) {
      const post = new THREE.Mesh(new THREE.BoxGeometry(0.008, 0.009, 0.004), slideMat);
      post.position.set(0.012, 0.041, side * 0.006);
      rear.add(post);
    }
    const front = new THREE.Mesh(new THREE.BoxGeometry(0.006, 0.01, 0.003), slideMat);
    front.position.set(0.198, 0.04, 0);
    const dot = new THREE.Mesh(new THREE.SphereGeometry(0.0022, 10, 8), this.sightMat);
    dot.position.set(0.196, 0.045, 0);

    gun.add(slide, frame, guard, trigger, barrel, muzzle, cellRail, cell, rear, front, dot);
    gun.add(this._buildHand());
    this.slide = slide;

    // muzzle flash
    this.flash = new THREE.Sprite(new THREE.SpriteMaterial({
      map: glowTexture(), blending: THREE.AdditiveBlending, depthWrite: false, transparent: true, opacity: 0
    }));
    this.flash.position.set(0.25, 0.017, 0);
    this.flash.scale.set(0.09, 0.09, 1);
    gun.add(this.flash);
    this.flashLight = new THREE.PointLight(0xffb060, 0, 0.6);
    this.flashLight.position.set(0.25, 0.02, 0);
    gun.add(this.flashLight);

    // forward (+x) → into the screen (−z)
    gun.rotation.y = Math.PI / 2;
    this.base = new THREE.Euler(-0.08, 0.16, -0.12); // pointing a bit to the centre, tilted to show its side
    this.holder = new THREE.Group();
    this.holder.add(gun);
    this.scene.add(this.holder);
    this.rest = new THREE.Vector3(0.045, -0.082, -0.3);
  }

  /** Gloved right hand around the grip, and a sleeve going out of the screen. */
  _buildHand() {
    const glove = new THREE.MeshStandardMaterial({ color: 0x2b2724, roughness: 0.85, metalness: 0.05 });
    const pad = new THREE.MeshStandardMaterial({ color: 0x45403a, roughness: 0.7 });
    const sleeveMat = new THREE.MeshStandardMaterial({ color: 0x4f5c3b, roughness: 0.9 });
    const hand = new THREE.Group();
    const tilt = new THREE.Group();
    tilt.position.set(0.04, -0.065, 0);
    tilt.rotation.z = -0.19; // grip angle
    hand.add(tilt);

    // back of the hand on the right side of the grip
    const back = extrude([[-0.03, -0.04], [0.035, -0.04], [0.04, 0.03], [-0.02, 0.042], [-0.038, 0.01]], 0.012, 0.012, 0.006, glove);
    back.position.set(0, 0, 0.021);
    tilt.add(back);
    // fingers wrapped around the front of the grip
    for (let i = 0; i < 4; i++) {
      const f = new THREE.Mesh(new THREE.CapsuleGeometry(0.0085, 0.03, 4, 10), glove);
      f.rotation.x = Math.PI / 2;
      f.position.set(0.034, 0.02 - i * 0.019, 0.004);
      tilt.add(f);
      const k = new THREE.Mesh(new THREE.SphereGeometry(0.0075, 10, 8), pad);
      k.position.set(0.03, 0.02 - i * 0.019, 0.025);
      tilt.add(k);
    }
    // thumb along the left side, under the slide
    const thumb = new THREE.Mesh(new THREE.CapsuleGeometry(0.008, 0.045, 4, 10), glove);
    thumb.rotation.z = Math.PI / 2 - 0.25;
    thumb.position.set(0.03, 0.03, -0.024);
    tilt.add(thumb);
    // wrist + sleeve towards the player
    const wrist = new THREE.Mesh(new THREE.CylinderGeometry(0.026, 0.03, 0.06, 16), glove);
    wrist.position.set(-0.03, -0.05, 0.012);
    wrist.rotation.z = 0.9;
    tilt.add(wrist);
    const sleeve = new THREE.Mesh(new THREE.CylinderGeometry(0.036, 0.045, 0.22, 18), sleeveMat);
    sleeve.position.set(-0.11, -0.11, 0.02);
    sleeve.rotation.z = 0.9;
    tilt.add(sleeve);
    const cuff = new THREE.Mesh(new THREE.TorusGeometry(0.034, 0.007, 8, 20), sleeveMat);
    cuff.position.set(-0.052, -0.066, 0.016);
    cuff.rotation.set(Math.PI / 2, 0, 0.9 - Math.PI / 2);
    tilt.add(cuff);
    return hand;
  }

  resize(w, h) {
    this.renderer.setSize(w, h, false);
    this.camera.aspect = w / h;
    // keep the gun the same size on wide screens
    this.camera.fov = w / h > 0.75 ? 40 : 55;
    this.camera.updateProjectionMatrix();
  }

  setLight(hemiColor, intensity) {
    this.hemi.color.copy(hemiColor);
    this.hemi.intensity = 0.5 + intensity * 0.6;
  }

  fire(now) { this.shotAt = now; }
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

    // recoil: fast kick back and up, slower return
    const since = (now - this.shotAt) / 1000;
    const kick = since < 0 ? 0 : since < 0.05 ? since / 0.05 : Math.max(0, 1 - (since - 0.05) / 0.28);
    const k = kick * kick;
    this.charge += (this.chargeTarget - this.charge) * 0.15;

    const h = this.holder;
    h.position.set(
      this.rest.x + Math.sin(this.stepPhase) * 0.006 * walk + this.swayX * 0.08,
      this.rest.y + breathe - Math.abs(Math.cos(this.stepPhase)) * 0.005 * walk + this.swayY * 0.08 - this.charge * 0.004,
      this.rest.z + k * 0.035
    );
    this._ax = (this._ax || 0) + ((this.aimX || 0) - (this._ax || 0)) * 0.2;
    this._ay = (this._ay || 0) + ((this.aimY || 0) - (this._ay || 0)) * 0.2;
    h.rotation.set(this.base.x + k * 0.32 + this.swayY * 0.5 - this._ay * 0.14, this.base.y + this.swayX * 0.6 - this._ax * 0.21, this.base.z + Math.sin(this.stepPhase * 0.5) * 0.015 * walk);
    this.slide.position.x = -k * 0.022;

    const flash = since >= 0 && since < 0.07 ? 1 - since / 0.07 : 0;
    this.flash.material.opacity = flash;
    this.flash.material.rotation = this.shotAt * 0.37;
    this.flash.scale.setScalar(0.06 + flash * 0.07);
    this.flashLight.intensity = flash * 3;

    const lockColor = this.lock === "good" ? 0x57ff7a : this.lock === "bad" ? 0xff3b4f : 0x29d8ff;
    this.glowMat.emissive.setHex(lockColor);
    this.glowMat.emissiveIntensity = 1 + this.charge * 2.5 + Math.sin(t * 6) * 0.15 * this.charge;
    this.sightMat.emissive.setHex(this.lock === "bad" ? 0xff3b4f : 0x57ff7a);
  }

  /** Where the muzzle is on screen (pixels), for the bullet start. */
  muzzleScreen(w, h) {
    this.scene.updateMatrixWorld(true);
    const v = new THREE.Vector3();
    this.flash.getWorldPosition(v);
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
