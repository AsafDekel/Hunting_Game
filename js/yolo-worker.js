// People, screens and furniture (YOLOv8n-seg, COCO) in a background thread.
// Input: a 640×640 letterboxed RGBA frame. Output: boxes in that 640×640 space, and for furniture
// also a silhouette mask (so monsters can hide behind the real sofa, cut along its real outline).
// Note: YOLOv8 (Ultralytics) is AGPL-3.0 licensed — fine for a prototype, check before publishing.
// v27: runs on the phone's graphics chip (WebGPU) when it works — on the owner's iPhone 0.12 s a frame instead of
// 0.32 s on the processor (WASM) — and falls back to WASM otherwise.
let ort = null, provider = "wasm";

const SIZE = 640;
const KEEP = { 0: "person", 62: "tv", 63: "laptop", 67: "cell phone", 56: "chair", 57: "couch", 58: "potted plant", 59: "bed", 60: "dining table" };
const CLASSES = Object.keys(KEEP).map(Number);
let session = null;

function iou(a, b) {
  const x1 = Math.max(a.x, b.x), y1 = Math.max(a.y, b.y);
  const x2 = Math.min(a.x + a.w, b.x + b.w), y2 = Math.min(a.y + a.h, b.y + b.h);
  const inter = Math.max(0, x2 - x1) * Math.max(0, y2 - y1);
  return inter / (a.w * a.h + b.w * b.h - inter || 1);
}

const MASK_LABELS = new Set(["person", "chair", "couch", "potted plant", "bed", "dining table"]);
const ROWS = 116; // 4 box + 80 classes + 32 mask coefficients

function postprocess(out, minScore) {
  // out: [1, 116, 8400] → rows 0..3 = cx, cy, w, h; rows 4..83 = class scores; 84..115 = mask coefficients
  const n = out.length / ROWS;
  const found = [];
  for (let i = 0; i < n; i++) {
    let best = 0, cls = -1;
    for (const c of CLASSES) {
      const s = out[(4 + c) * n + i];
      if (s > best) { best = s; cls = c; }
    }
    if (best < minScore) continue;
    const cx = out[i], cy = out[n + i], w = out[2 * n + i], h = out[3 * n + i];
    found.push({ label: KEEP[cls], score: best, x: cx - w / 2, y: cy - h / 2, w, h, i });
  }
  found.sort((a, b) => b.score - a.score);
  const kept = [];
  for (const d of found) if (!kept.some(k => k.label === d.label && iou(k, d) > 0.45)) kept.push(d);
  return kept.slice(0, 20);
}

/** Mask of one detection, only inside its box, on the 160×160 grid (4 px of the 640 input per cell). */
function maskOf(out, n, protos, d) {
  const G = 160, S = 4;
  const gx0 = Math.max(0, Math.floor(d.x / S)), gy0 = Math.max(0, Math.floor(d.y / S));
  const gx1 = Math.min(G, Math.ceil((d.x + d.w) / S)), gy1 = Math.min(G, Math.ceil((d.y + d.h) / S));
  const w = gx1 - gx0, h = gy1 - gy0;
  if (w < 2 || h < 2) return null;
  const coef = new Float32Array(32);
  for (let k = 0; k < 32; k++) coef[k] = out[(84 + k) * n + d.i];
  const data = new Uint8ClampedArray(w * h);
  for (let y = 0; y < h; y++) for (let x = 0; x < w; x++) {
    const p = (gy0 + y) * G + gx0 + x;
    let v = 0;
    for (let k = 0; k < 32; k++) v += coef[k] * protos[k * G * G + p];
    data[y * w + x] = 255 / (1 + Math.exp(-v));
  }
  return { x: gx0 * S, y: gy0 * S, w: w * S, h: h * S, gw: w, gh: h, data };
}

self.onmessage = async e => {
  const msg = e.data;
  try {
    if (msg.type === "init") {
      for (const name of msg.tryWebGPU && self.navigator?.gpu ? ["webgpu", "wasm"] : ["wasm"]) {
        try {
          const mod = name === "webgpu" ? await import("../vendor/ort/ort.webgpu.min.mjs") : await import("../vendor/ort/ort.wasm.min.mjs");
          mod.env.wasm.wasmPaths = msg.wasmPaths;
          mod.env.wasm.numThreads = 1;
          const s = await mod.InferenceSession.create(msg.modelUrl, { executionProviders: [name], enableCpuMemArena: false, enableMemPattern: false } /* lower peak memory: iPhone kills heavy tabs */);
          // one real run: a graphics chip that says yes can still fail on first use
          await s.run({ [s.inputNames[0]]: new mod.Tensor("float32", new Float32Array(3 * SIZE * SIZE), [1, 3, SIZE, SIZE]) });
          ort = mod; session = s; provider = name;
          break;
        } catch (err) { /* try the next one */ }
      }
      if (!session) throw new Error("person model could not start");
      self.postMessage({ type: "ready", provider });
    } else if (msg.type === "run") {
      const rgba = msg.rgba, N = SIZE * SIZE;
      const t = new Float32Array(3 * N);
      for (let i = 0; i < N; i++) {
        t[i] = rgba[i * 4] / 255;
        t[N + i] = rgba[i * 4 + 1] / 255;
        t[2 * N + i] = rgba[i * 4 + 2] / 255;
      }
      const t0 = performance.now();
      const out = await session.run({ [session.inputNames[0]]: new ort.Tensor("float32", t, [1, 3, SIZE, SIZE]) });
      const ms = performance.now() - t0;
      const boxes = out[session.outputNames[0]].data;
      const protos = session.outputNames[1] ? out[session.outputNames[1]].data : null;
      const dets = postprocess(boxes, msg.minScore);
      const transfer = [];
      let masks = 0;
      for (const d of dets) {
        if (protos && MASK_LABELS.has(d.label) && d.score >= msg.maskMinScore && masks < 6) {
          d.mask = maskOf(boxes, boxes.length / ROWS, protos, d);
          if (d.mask) { transfer.push(d.mask.data.buffer); masks++; }
        }
        delete d.i;
      }
      self.postMessage({ type: "result", id: msg.id, detections: dets, ms, provider }, transfer);
    }
  } catch (err) {
    self.postMessage({ type: "error", id: msg.id, error: String((err && err.message) || err) });
  }
};
