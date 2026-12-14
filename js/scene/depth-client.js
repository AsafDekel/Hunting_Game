// Runs depth scans in a worker and turns them into Scan objects (meters + floor) for the scene model.
import { fitScan, frameView } from "./depth-fit.js";

export class DepthScanner {
  constructor(cfg) {
    this.cfg = cfg;
    this.worker = null;
    this.ready = false;
    this.busy = false;
    this.disabled = !cfg.scan.enabled;
    this.provider = null;
    this.times = [];
    this.lastAt = -1e9;
    this._id = 0;
    this._pending = new Map();
    this._canvas = null;
  }

  /** Loads the model in the background; never throws (depth is optional). */
  async start() {
    if (this.worker || this.disabled) return;
    try {
      this.worker = new Worker(new URL("../depth-worker.js", import.meta.url), { type: "module" });
      await new Promise((resolve, reject) => {
        this.worker.onmessage = e => {
          const m = e.data;
          if (m.type === "ready") { this.provider = m.provider; resolve(); }
          else if (m.type === "result") { this._pending.get(m.id)?.(m); this._pending.delete(m.id); }
          else if (m.type === "error") { if (m.id) { this._pending.get(m.id)?.(null); this._pending.delete(m.id); } else reject(new Error(m.error)); }
        };
        this.worker.onerror = e => reject(new Error(e.message || "depth worker failed"));
        this.worker.postMessage({ type: "init", tryWebGPU: this.cfg.scan.tryWebGPU, wasmPaths: new URL("../../vendor/ort/", import.meta.url).href,
          modelUrl: new URL("../../models/depth_anything_v2_vits_q8.onnx", import.meta.url).href });
      });
      this.ready = true;
    } catch (e) {
      console.warn("depth off:", e.message);
      this.disabled = true;
    }
  }

  /** Should a scan be taken now? dirs: forward vectors of recent scans. */
  wants(now, steadyForMs, forward, recentScans) {
    const c = this.cfg.scan;
    if (!this.ready || this.busy || this.disabled) return false;
    if (now - this.lastAt < c.minIntervalMs || steadyForMs < c.steadyMs) return false;
    const minCos = Math.cos((c.newDirectionDeg * Math.PI) / 180);
    return !recentScans.some(s => now - s.at < c.freshMs && s.forward.dot(forward) > minCos);
  }

  /** Scan the current video frame (seen with camera rotation q from camera position pos). Resolves to a Scan or null. */
  async scan(video, pos, q, now, exclude = null) {
    if (!this.ready || this.busy || !video.videoWidth) return null;
    this.busy = true;
    this.lastAt = now;
    try {
      const W = 252, H = 448;
      const c = this._canvas || (this._canvas = Object.assign(document.createElement("canvas"), { width: W, height: H }));
      const g = c.getContext("2d", { willReadFrequently: true });
      g.drawImage(video, 0, 0, W, H);
      const rgba = g.getImageData(0, 0, W, H).data;
      const id = ++this._id;
      const res = await new Promise(resolve => {
        this._pending.set(id, resolve);
        this.worker.postMessage({ type: "run", id, rgba }, [rgba.buffer]);
      });
      if (!res) return null;
      this.times.push(res.ms);
      if (this.times.length > 6) this.times.shift();
      const med = [...this.times].sort((a, b) => a - b)[this.times.length >> 1];
      if (this.times.length >= 2 && med > this.cfg.scan.disableAboveMs) { this.disabled = true; console.warn("depth too slow:", med); }
      const view = frameView(pos, q, this.cfg, W, H, video.videoWidth / video.videoHeight);
      const scan = fitScan(res.depth, W, H, view, this.cfg.scan, Math.random, performance.now(), exclude ? (x, y) => exclude(view, x, y) : null);
      if (scan) scan.ms = res.ms;
      return scan;
    } finally {
      this.busy = false;
    }
  }

  medianMs() {
    if (!this.times.length) return null;
    return Math.round([...this.times].sort((a, b) => a - b)[this.times.length >> 1]);
  }
}
