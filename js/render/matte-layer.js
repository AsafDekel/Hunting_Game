// Invisible shapes in the 3D scene that hide virtual things behind real ones.
// Each matte is a flat quad at the real object's distance, textured with its silhouette; it writes depth but
// no colour, so whatever virtual is behind it is simply not drawn and the camera video shows through untouched.
import * as THREE from "../../vendor/three.bundle.js";

const VERT = `varying vec2 vUv; void main() { vUv = uv; gl_Position = projectionMatrix * modelViewMatrix * vec4(position, 1.0); }`;
const FRAG = `
uniform sampler2D mask; varying vec2 vUv;
void main() {
  float a = smoothstep(0.40, 0.60, texture2D(mask, vUv).r);
  if (a < 0.5) discard;
  gl_FragColor = vec4(0.0);
}`;

export class MatteLayer {
  constructor(scene) {
    this.group = new THREE.Group();
    this.group.renderOrder = -10;
    scene.add(this.group);
    this.items = new Map(); // id → {mesh, version}
  }

  /** mattes: [{id, mask: {view, box, gw, gh, data, version}, dist}] — the full current list. */
  sync(mattes) {
    const keep = new Set();
    for (const m of mattes) {
      keep.add(m.id);
      const cur = this.items.get(m.id);
      if (cur && cur.version === m.mask.version && Math.abs(cur.dist - m.dist) < 0.02) continue;
      if (cur) this._dispose(cur);
      this.items.set(m.id, this._build(m));
    }
    for (const [id, it] of this.items) if (!keep.has(id)) { this._dispose(it); this.items.delete(id); }
  }

  clear() { this.sync([]); }

  _build(m) {
    const { view, box, gw, gh, data } = m.mask;
    const c = view.dirOf(box.x + box.w / 2, box.y + box.h / 2);
    const corner = (x, y) => {
      const r = view.dirOf(x, y);
      return view.pos.clone().addScaledVector(r, m.dist / Math.max(0.05, r.dot(c)));
    };
    // top-left, top-right, bottom-left, bottom-right; uv v = 0 at the top (row 0 of the mask)
    const pts = [corner(box.x, box.y), corner(box.x + box.w, box.y), corner(box.x, box.y + box.h), corner(box.x + box.w, box.y + box.h)];
    const geo = new THREE.BufferGeometry();
    geo.setAttribute("position", new THREE.Float32BufferAttribute(pts.flatMap(p => [p.x, p.y, p.z]), 3));
    geo.setAttribute("uv", new THREE.Float32BufferAttribute([0, 0, 1, 0, 0, 1, 1, 1], 2));
    geo.setIndex([0, 2, 1, 1, 2, 3]);
    const tex = new THREE.DataTexture(new Uint8Array(data), gw, gh, THREE.RedFormat, THREE.UnsignedByteType);
    tex.magFilter = tex.minFilter = THREE.LinearFilter;
    tex.flipY = false;
    tex.unpackAlignment = 1;
    tex.needsUpdate = true;
    const mat = new THREE.ShaderMaterial({ uniforms: { mask: { value: tex } }, vertexShader: VERT, fragmentShader: FRAG,
      colorWrite: false, depthWrite: true, depthTest: true, side: THREE.DoubleSide });
    const mesh = new THREE.Mesh(geo, mat);
    mesh.renderOrder = -10;
    mesh.frustumCulled = false;
    this.group.add(mesh);
    return { mesh, tex, version: m.mask.version, dist: m.dist };
  }

  _dispose(it) {
    this.group.remove(it.mesh);
    it.mesh.geometry.dispose();
    it.mesh.material.dispose();
    it.tex.dispose();
  }
}
